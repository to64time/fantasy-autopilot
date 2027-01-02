/**
 * The Hawks' daily plan on Fantrax: 9 AM and 3 PM Pacific (Kyle, Oct 21 2026), booked each morning by
 * `daily-planner` as delayed runs (a free-plan schedule fires up to an hour late: lib/bookings.ts), and 30 minutes
 * before my first tip-off (Kyle, Oct 24), booked by these runs themselves (`hawksPreTipBooking`). Reads the live roster through a
 * Browserless browser holding Kyle's session cookie (never directly from Trigger.dev: lib/browserless.ts), all of its
 * Fantrax reads in one connection before the slow source downloads, builds the availability-baseline plan, records a `set_lineup` intent for the day in the ledger
 * (idempotent: the same wanted lineup on the same day is one row), and in recommend mode alerts Kyle with Approve /
 * Reject. Approve puts the row in `submitted` and starts `hawks-execute-now` at once (the wake token stored with the
 * alert, lib/wake.ts; the quarter-hour `hawks-execute` pass is the fallback), which runs it through Fantrax and
 * confirms from a re-read. At automation level `auto` (Kyle, Oct 24 2026) there is no Approve: the run submits the
 * row itself and starts `hawks-execute-now`, whose push lists what changed; the best lineup wins even over Kyle's own
 * edits that day (his choice).
 * Observe mode records only. A login bounce raises an exception and an informational alert: Kyle refreshes the cookie.
 * An illegal plan raises one and pushes too, and a run held by open exceptions sends the held push, once per exception
 * per Pacific day (audit BUG-005: the lineups used to stop in silence).
 */
import { idempotencyKeys, logger, task, tasks } from "@trigger.dev/sdk";
import { FantraxBrowserUnavailableError, type FantraxRoster, type MatchupPeriod, TeamRosterUnsupportedError, fetchMatchupPeriods, fetchTeamRosterInfo, matchupPeriodFor } from "@fa/connector-fantrax";
import { type AutomationLevel, executionPolicy, periodKey } from "@fa/core";
import { easternDay, saveSnapshot } from "@fa/ingest";
import { localParts } from "@fa/planner";
import { decideAndRecord } from "../lib/autopilot";
import { type Db, type LeagueSettings, type NoticeGroup, actions, leagues, openPostgres, isPaused, raiseException, recordIntent, resolveOpenExceptions, snapshots, transition } from "@fa/db";
import { composeAlert } from "@fa/notify";
import { and, asc, eq } from "drizzle-orm";
import { heldPushOncePerDay, notePushed, secondTapFor, splitByPolicy } from "../lib/alerts";
import { autoSubmit } from "../lib/auto";
import { hawksPreTipBooking } from "../lib/bookings";
import { env } from "../lib/env";
import { push } from "../lib/push";
import { loadJobLeagues } from "../lib/registry";
import { armWakeup } from "../lib/wake";
import type { hawksExecuteNow } from "./hawks-execute";
import { type FantraxSession, type HawksDayPlan, type HawksMatchup, archiveFantraxRoster, archiveNbaSnapshots, describeHawksPlan, lineupExceptions, fantraxSignInStop, fantraxTagSince, illegalPlanPush, loadEspnLiveInjuries, hawksConfig, hawksMatchup, loadHawksRosterInfo, loadHawksSources, noInjuryData, openFantrax, planHawksDay, preTipTipoffs, rosterInjuries, saveSourceCopies, sourceProblems, supersedeOpenLineups, unmatchedNotices } from "../lib/hawks";
import { hawksDpeFlags } from "../lib/hawks-dpe";
import { WRONG_TEAM_NOTICE, checkedOpponentIds, fallbackNote, fallbackOpponentRoster, wrongTeamStop } from "../lib/hawks-opponent";
import { contractReminders, frontOfficeConfig, nbaNewsPushes, newsInRosterData } from "../lib/hawks-contracts";
import { latestFinish, tankGameFor } from "../lib/hawks-tank";
import { freeAgentPush } from "../lib/hawks-free-agents";
import { brainstormDigest } from "../lib/hawks-brainstorm";
import { pushWaitingPitches } from "../lib/pitch-send";
import { armReadToken } from "../lib/hawks-reads";
import { HEARTBEAT_KIND, recordHeartbeat, withHeartbeat } from "../lib/watchdog";
import { BROWSER_NOTICE_START, BROWSER_UNAVAILABLE, FANTRAX_AGENT_KIND, FANTRAX_AGENT_NOTICE, browserSkip, browserSkipsToday, fantraxAgentNotice } from "../lib/hawks-skip";

export const HAWKS_LEAGUE_ID = "hawks";
export const FANTRAX_ROSTER_URL = "https://www.fantrax.com/fantasy/league/42tulb4qmo1jpsta/team/roster";
/** The task an Approve tap starts (hawks-execute.ts); its id lives here so the alert and the executor agree on it. */
export const HAWKS_EXECUTE_NOW = "hawks-execute-now";
/**
 * The queue priority of a run that saves (audit R-14): a lineup save the plan submitted itself, and a move Kyle just
 * approved. One Browserless browser at a time is deliberate (the unit budget, one cookie, FODS politeness), so a save
 * waits in the same slot as the long reads (`hawks-read` up to 12 minutes, the nightly sweep, the baseball desk).
 * Trigger.dev's `priority` is a head start in seconds: with an hour, a save goes ahead of every read queued in the
 * hour before it. It cannot interrupt the read already running.
 */
export const EXECUTE_NOW_PRIORITY = 3_600;
/** The start of the notice that Fantrax's roster read looks changed (audit D-10): it is kept once by it. */
export const FANTRAX_SHAPE_NOTICE = "Fantrax's roster read does not look like Fantrax's";
/** The start of every illegal-plan message: one open at a time (audit O-03). */
export const ILLEGAL_PLAN_NOTICE = "The Hawks plan for";
/** The start of the roster-limit notice's message (audit O-03). */
export const ROSTER_LIMIT_NOTICE = "The Hawks roster is over a limit no lineup change can fix";
/** Where a push about an exception that holds the Hawks opens: the site's Exceptions page. */
export const HAWKS_EXCEPTIONS_PATH = "/exceptions";

/**
 * Close the open "stale sources" notices when this run found nothing wrong: no source problem, and fewer than two
 * missing box-score days (the line where one is raised). Returns how many closed.
 */
export async function closeStaleSourcesIfClear(db: Db, input: { problems: readonly string[]; staleGameDays: readonly string[]; date: string }): Promise<number> {
  if (input.problems.length || input.staleGameDays.length >= 2) return 0;
  return resolveOpenExceptions(db, HAWKS_LEAGUE_ID, "stale-sources", `the ${input.date} run found the sources whole again (closed by itself)`);
}

export async function runHawksDaily(opts: { reason: string; date?: string } = { reason: "scheduled" }) {
  const { db, close } = openPostgres(env.databaseUrl());
  try {
    const league = (await loadJobLeagues(db, { warn: (m, d) => logger.warn(m, d) })).find((l) => l.id === HAWKS_LEAGUE_ID);
    if (!league) return { skipped: "no hawks league in the league registry" };
    // The contracts board's reminders (Kyle, Oct 28 2026: push + to-do 14 and 3 days before), whatever the lineup does.
    try {
      const r = await contractReminders(db, { now: new Date(), notify: (p) => notifyHawks(db, { group: "reminder", kind: "contract-deadline", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 86_400_000) }) });
      if (r.created || r.pushes || r.expired || r.cancelled) logger.info("contract reminders", r);
      // A push no channel took is tried again at the next run (audit BUG-059).
      if (r.failed) logger.warn("contract reminder push not delivered; the next run tries again", { errors: r.errors });
    } catch (e) {
      logger.warn("contract reminders failed", { error: (e as Error).message });
    }
    // A free agent who would start (Kyle, Oct 28 2026): one push per player, from last night's lists.
    try {
      if (frontOfficeConfig().freeAgents?.push === "would-start") {
        const r = await freeAgentPush(db, { now: new Date(), notify: (p) => notifyHawks(db, { group: "intel", kind: "free-agent", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 86_400_000) }) });
        if (r.pushed.length) logger.info("free agents pushed", { ids: r.pushed });
      }
    } catch (e) {
      logger.warn("free-agent push failed", { error: (e as Error).message });
    }
    // The Monday trade digest (Kyle, Oct 31 2026): the best brainstorm ideas per tag, once, from the 9 AM PT run on.
    try {
      const r = await brainstormDigest(db, { now: new Date(), rules: frontOfficeConfig().trades, notify: (p) => notifyHawks(db, { group: "intel", kind: "trade-digest", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 7 * 86_400_000) }) });
      if (r.sent) logger.info("trade digest sent");
    } catch (e) {
      logger.warn("trade digest failed", { error: (e as Error).message });
    }
    // Last night's trade pitches (Kyle, Dec 6 2026: "One tap per pitch"): one push each with Approve / Reject; his tap
    // starts the send at once (the wake token), the quarter-hour pass is the fallback.
    try {
      const r = await pushWaitingPitches(db, {
        now: new Date(),
        arm: (actionId, expiresAt) => armWakeup(db, { actionId, taskId: HAWKS_EXECUTE_NOW, expiresAt, warn: (m, d) => logger.warn(m, d) }),
        notify: (p) => notifyHawks(db, { group: "decision", kind: "trade-pitch", title: p.title, body: p.body, mode: "approve", actionId: p.actionId, ...(p.expiresAt ? { expiresAt: p.expiresAt } : {}), priority: 3 }),
      });
      if (r.pushed.length || r.errors.length) logger.info("trade pitches pushed", r);
    } catch (e) {
      logger.warn("trade pitch pushes failed", { error: (e as Error).message });
    }
    if (await isPaused(db, HAWKS_LEAGUE_ID, "set_lineup")) return { skipped: "paused" };
    // A FODS move's unconfirmed write holds the FODS moves, not the lineups (audit X-08).
    const blocking = await lineupExceptions(db, HAWKS_LEAGUE_ID);
    const heldPush = (list: ReadonlyArray<{ id: string; kind: string; message: string }>) =>
      heldPushOncePerDay(db, { leagueId: HAWKS_LEAGUE_ID, label: "Hawks", reason: opts.reason, blocking: list, now: new Date(), send: (p) => notifyHawks(db, { ...p, group: "warning", kind: "hawks-held", mode: "info", priority: 4, path: HAWKS_EXCEPTIONS_PATH }) });
    // A hold by an illegal plan alone is re-checked (audit O-03): the run reads Fantrax and plans again, and closes it
    // itself once the plan is legal; still illegal, the plan's own path below holds and says it, once a day.
    const illegalOnly = blocking.length > 0 && blocking.every((e) => e.kind === "illegal-plan");
    if (blocking.length && league.mode !== "observe" && !illegalOnly) {
      // Never silently (audit BUG-005: a stale Fantrax cookie or an illegal plan stopped the auto lineups for days and
      // nobody knew): the held push, once per exception per Pacific day (three plan runs a day would be a flood).
      const held = await heldPush(blocking);
      if (held.error) logger.error("hawks held push failed; the next skipped run tries again", { error: held.error });
      return { skipped: "exceptions", kinds: blocking.map((e) => e.kind), pushed: held.pushed };
    }
    if (illegalOnly) logger.info("held by an illegal plan: planning again to check it", { open: blocking.length });

    const now = new Date();
    const date = opts.date ?? easternDay(now);
    const season = env.nbaSeason(now);
    // An NBA_SEASON left on last season would plan an empty schedule all year (audit BUG-098): said once, on the to-do.
    const mismatch = env.nbaSeasonMismatch(now);
    if (mismatch) {
      const raised = await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, kind: "season-mismatch", message: mismatch, blocks: false });
      if (raised.created) await notifyHawks(db, { group: "warning", kind: "season-mismatch", mode: "info", priority: 4, path: HAWKS_EXCEPTIONS_PATH, title: "Hawks: NBA_SEASON is not this season", body: mismatch }).catch((e: unknown) => logger.error("season-mismatch push failed", { error: (e as Error).message }));
    }
    // The site's start token for reads (trade partners, salaries), refreshed here and nightly by hawks-cap.
    await armReadToken(db, { now, warn: (m, d) => logger.warn(m, d) });
    const { ruleset, aliases, fit, crosswalk, dynastyFit } = hawksConfig();
    // The NBA files first (audit R-08): one that fails stops the run before a Browserless unit is spent, and the
    // schedule, rosters, injury file and depth charts fall back to their copies in the database (said on the plan).
    const sources = await loadHawksSources(season, { dynasty: ruleset, fallback: { db } });
    sources.ruleset = ruleset;
    if (sources.dynastyError) logger.warn("dynasty values skipped", { error: sources.dynastyError });
    if (sources.fallbacks) logger.warn("NBA files that did not download", { fallbacks: sources.fallbacks });
    // Every Fantrax read of the run in one Browserless connection (billed by the 30 s).
    let roster: FantraxRoster;
    // A period has two head-to-head opponents (audit BUG-154): the first is `matchup`, the rest `moreMatchups`. Each
    // is read live; a read Fantrax answers with another team (or that fails) falls back to the newest verified roster
    // of that team on record (lib/hawks-opponent.ts), after the session closes.
    const opponents: Array<{ id: string; roster?: FantraxRoster; rosterNote?: string; error?: unknown }> = [];
    let opponentProblem: string | undefined;
    let periods: MatchupPeriod[] | { error: unknown } | undefined;
    // The Hawks' own Fantrax team (the registry's platformTeamId): a plan read answering another team is caught by it.
    const [registered] = await db.select({ teamId: leagues.platformTeamId }).from(leagues).where(eq(leagues.id, HAWKS_LEAGUE_ID));
    const myTeamId = registered?.teamId ?? undefined;
    let fx: FantraxSession | undefined;
    try {
      fx = openFantrax();
      const read = await loadHawksRosterInfo(fx.client);
      roster = read.roster;
      // The raw response on record: the lock heuristic and the parser's blind spots are checked from it, not from a capture.
      await archiveFantraxRoster(db, { data: read.data, date, now, teamId: roster.teamId, read: "plan" });
      // Another team's read (audit B-03): nothing is planned, recorded or pushed from it (not even its news), one notice.
      const wrong = wrongTeamStop(roster, myTeamId, date);
      if (wrong) {
        await fx.close();
        fx = undefined;
        logger.warn("hawks plan read answered another team: nothing planned", { got: roster.teamId, myTeamId });
        await noticeOnce(db, { kind: "fantrax-wrong-team", message: wrong.message, dedupeOn: WRONG_TEAM_NOTICE, title: wrong.title, body: wrong.body });
        return { skipped: "wrong-team", got: roster.teamId };
      }
      // Real-NBA bad news about his players (Kyle, Nov 22 2026: "Bad news only"), from this read's news lines.
      try {
        const n = await nbaNewsPushes(db, { now, players: newsInRosterData(read.data), notify: (p) => notifyHawks(db, { group: "intel", kind: "nba-contract-news", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(Date.now() + 2 * 86_400_000) }) });
        if (n.pushed || n.failed) logger.info("real-NBA contract news", n);
      } catch (e) {
        logger.error("real-NBA contract news failed", { error: (e as Error).message });
      }
      // Fantrax's own matchup window (getStandings lists the periods); without it the odds assume today + tomorrow.
      try {
        periods = await fetchMatchupPeriods(fx.client, season - 1);
      } catch (e) {
        periods = { error: e };
      }
      // Who Kyle plays: his own read's opponents (the read is his team, checked above), each another team of the league.
      const checked = checkedOpponentIds(roster, myTeamId);
      const ids = checked.ids;
      if (checked.dropped.length) {
        logger.warn("hawks opponent ids dropped", { dropped: checked.dropped, kept: ids });
        if (!ids.length) opponentProblem = `Fantrax listed no other team as the opponent (${checked.dropped.join(", ")})`;
      }
      // The opponent's roster through the teamId parameter, trusted only when the response names him.
      for (const id of ids) {
        try {
          const theirs = await fetchTeamRosterInfo(fx.client, id);
          await archiveFantraxRoster(db, { data: theirs.data, date, now, teamId: theirs.roster.teamId, read: "opponent" });
          opponents.push({ id, roster: theirs.roster });
        } catch (e) {
          opponents.push({ id, error: e });
        }
      }
    } catch (e) {
      if (e instanceof FantraxBrowserUnavailableError) {
        // Nothing was sent; informational, so it holds nothing and the next run simply tries again.
        logger.warn("hawks plan skipped: Browserless unavailable", { error: e.message });
        // The notice is one for the whole outage (its message carries no error text, so a second skip finds it open); the
        // push is decided by lib/hawks-skip.ts (audit R-01): the first skip of each day, and a pre-tip run's last try.
        const raised = await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, kind: BROWSER_UNAVAILABLE, dedupeOn: BROWSER_NOTICE_START, message: `Browserless could not open a browser for the Hawks planner, or Fantrax answered busy (${(e as Error).message.slice(0, 200)}), so a plan run was skipped. If it keeps happening, check the Browserless account (docs/SETUP.md §8).`, blocks: false });
        const skip = browserSkip({ leagueId: HAWKS_LEAGUE_ID, reason: opts.reason, date, created: raised.created, skipsToday: await browserSkipsToday(db, HAWKS_LEAGUE_ID, "hawks-daily", now, env.timezone()).catch(() => 0), now });
        if (skip.retry) {
          try {
            await tasks.trigger<typeof hawksDaily>("hawks-daily", { reason: skip.retry.reason, ...(opts.date ? { date: opts.date } : {}) }, { delay: skip.retry.at, idempotencyKey: await idempotencyKeys.create(skip.retry.idempotencyKey, { scope: "global" }) });
            await recordHeartbeat(db, { task: "hawks-daily-booking", leagueId: HAWKS_LEAGUE_ID, now, tz: env.timezone(), booked: [{ league: HAWKS_LEAGUE_ID, task: "hawks-daily", at: skip.retry.at.toISOString(), reason: skip.retry.reason }] }, { warn: (m, d) => logger.warn(m, d) });
          } catch (e2) {
            logger.warn("hawks plan retry not booked", { error: (e2 as Error).message });
          }
        }
        if (skip.push) await notifyHawks(db, { group: "warning", kind: BROWSER_UNAVAILABLE, path: HAWKS_EXCEPTIONS_PATH, title: skip.push.title, body: skip.push.body, mode: "info", priority: 4 });
        return { skipped: BROWSER_UNAVAILABLE };
      }
      const stop = fantraxSignInStop(e, "planner");
      if (!stop) throw e;
      const raised = await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, kind: stop.kind, message: stop.message });
      // Noted as heard once delivered, so today's held pushes do not repeat it (audit BUG-005).
      try {
        await notifyHawks(db, { group: "warning", kind: stop.kind, title: stop.title, body: stop.body, mode: "info", priority: 4 });
        await notePushed(db, HAWKS_LEAGUE_ID, [raised.id], new Date());
      } catch (err) {
        logger.error("hawks sign-in push failed; the next skipped run's held push says it", { error: (err as Error).message });
      }
      return { skipped: stop.skipped };
    } finally {
      await fx?.close();
    }
    if (fx) logger.info("fantrax reads", { connections: fx.connections() });
    // The read went through: the "Browserless unavailable" notice closes itself, so the next outage is news again
    // (audit R-01: nothing closed it, and every later skip found it open and said nothing).
    await resolveOpenExceptions(db, HAWKS_LEAGUE_ID, BROWSER_UNAVAILABLE, "a later Fantrax read went through (closed by itself)").catch((e: unknown) => logger.warn("browser-unavailable notice not closed", { error: (e as Error).message }));
    // The browser's user agent (audit X-14): unset, Fantrax sees headless Chrome. One notice that holds nothing.
    try {
      const agent = fantraxAgentNotice(env.fantraxUserAgent());
      if (agent) await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, kind: FANTRAX_AGENT_KIND, dedupeOn: FANTRAX_AGENT_NOTICE, message: agent, blocks: false });
      else await resolveOpenExceptions(db, HAWKS_LEAGUE_ID, FANTRAX_AGENT_KIND, "FANTRAX_USER_AGENT is set (closed by itself)");
    } catch (e) {
      logger.warn("user agent notice failed", { error: (e as Error).message });
    }
    if (myTeamId) await resolveOpenExceptions(db, HAWKS_LEAGUE_ID, "fantrax-wrong-team", `the ${date} run's read named the Hawks again (closed by itself)`).catch((e: unknown) => logger.warn("fantrax-wrong-team close failed", { error: (e as Error).message }));
    for (const o of opponents) {
      if (o.roster) continue;
      // Fantrax ignored the teamId (answered another team) or the read failed: the newest verified roster on record.
      const why = o.error instanceof TeamRosterUnsupportedError ? `Fantrax's live read answered team ${o.error.got} instead` : `Fantrax's live read failed: ${((o.error as Error)?.message ?? String(o.error)).slice(0, 120)}`;
      try {
        const f = await fallbackOpponentRoster(db, { teamId: o.id, now });
        if (f) {
          o.roster = f.roster;
          o.rosterNote = fallbackNote(f, why);
          logger.warn("hawks opponent roster from the fallback", { opponentId: o.id, source: f.source, readAt: f.readAt.toISOString(), why });
        }
      } catch (e) {
        logger.warn("hawks opponent fallback failed", { opponentId: o.id, error: (e as Error).message });
      }
    }
    const archived = await archiveNbaSnapshots(db, sources, now);
    if (archived.injuries || archived.depth) logger.info("archived ESPN snapshots", archived);
    try {
      const copies = await saveSourceCopies(db, sources, now);
      if (copies.schedule || copies.rosters) logger.info("saved the schedule and rosters copies", copies);
    } catch (e) {
      logger.warn("schedule and rosters copies not saved", { error: (e as Error).message });
    }
    // Late injury news (Kyle, Oct 24 2026: both, newest wins): ESPN's live list, read through Browserless after the
    // Fantrax session closed (the free plan's two browsers), and since when Fantrax has shown each tag. Either one
    // failing leaves the daily file / no tag history: the plan still goes out.
    const live = await loadEspnLiveInjuries({ now });
    if (live.live) sources.liveInjuries = live.live;
    else logger.warn("ESPN live injuries not used; the daily file stands", { error: live.error });
    await saveSnapshot(db, { leagueId: HAWKS_LEAGUE_ID, source: "espn", kind: "nba-injuries-live", periodKey: date, fetchedAt: now, payload: live.record });
    // No injury data at all (the file and its copy missing, the live list not read): no lineup, as before audit R-08.
    const noInjuries = noInjuryData(sources);
    if (noInjuries) throw new Error(noInjuries);
    // Sources that came back empty or old (audit BUG-094): on the to-do and pushed once a day; the plan still goes out.
    const problems = sourceProblems(sources, date, now);
    if (problems.length) {
      const raised = await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, kind: "stale-sources", message: `Hawks ${date}: ${problems.join("; ")}`, blocks: false });
      if (raised.created) {
        await notifyHawks(db, { group: "warning", kind: "stale-sources", mode: "info", priority: 4, path: HAWKS_EXCEPTIONS_PATH, title: "Hawks: the NBA data looks wrong", body: `${problems.map((p) => `• ${p}`).join("\n")}\nToday's plan may be missing games, minutes or injuries; check the lineup on Fantrax.` }).catch(
          (e: unknown) => logger.error("stale-sources push failed", { error: (e as Error).message }),
        );
      }
    }
    let tags: Awaited<ReturnType<typeof fantraxTagSince>> | undefined;
    try {
      tags = await fantraxTagSince(db, roster.teamId, now);
    } catch (e) {
      logger.warn("Fantrax tag history not read", { error: (e as Error).message });
    }
    const day = planHawksDay({ ruleset, roster, sources, date, aliases, fit, crosswalk, now, fantraxTagSince: tags?.since, ...(tags?.from ? { fantraxTagsFrom: tags.from } : {}), dynastyFit });
    // Fantrax's read that does not look like Fantrax's (audit D-10): planned on ESPN's schedule, said once (and again
    // at most once a day after Kyle clears it); the notice closes itself once a run believes the read again.
    if (day.fantraxProblems?.length) {
      await noticeOnce(db, { kind: "fantrax-shape", message: `${FANTRAX_SHAPE_NOTICE}: ${day.fantraxProblems.join("; ")}`, dedupeOn: FANTRAX_SHAPE_NOTICE, dedupeSince: new Date(now.getTime() - 86_400_000), title: "Hawks: Fantrax's roster page looks changed", body: `${day.fantraxProblems.map((p) => `• ${p}`).join("\n")}\nThe lineup was planned from ESPN's schedule instead; a move Fantrax will not take fails at its preview and says so. A chat on this repo should check the Fantrax parser (docs/fantrax-survey.md).` });
    } else {
      await resolveOpenExceptions(db, HAWKS_LEAGUE_ID, "fantrax-shape", `the ${date} run believed Fantrax's read again (closed by itself)`).catch((e: unknown) => logger.warn("fantrax-shape close failed", { error: (e as Error).message }));
    }
    // A healed player left in an IR slot (audit D-12): said once each (a fortnight apart at most); never moved, his
    // activation is Kyle's. The notices close themselves once no one is in that state.
    for (const h of day.healthyOnIr ?? []) {
      const lead = `${h.name} is on the Hawks' IR with no injury report`;
      await noticeOnce(db, { kind: "ir-healthy", message: `${lead} on ESPN or Fantrax (${h.why})`, dedupeOn: lead, dedupeSince: new Date(now.getTime() - 14 * 86_400_000), title: `Hawks: ${h.name} looks healthy on IR`, body: `${h.name} is in an IR slot on Fantrax, but neither ESPN nor Fantrax lists an injury, and ${h.why}. The lineup never moves anyone off IR, so he is not started; Fantrax's IR rule makes the roster illegal 3 lineup periods after his tag goes. Activating him is a roster move, yours on Fantrax.` });
    }
    if (!day.healthyOnIr?.length) await resolveOpenExceptions(db, HAWKS_LEAGUE_ID, "ir-healthy", `the ${date} run found no healthy player on IR (closed by itself)`).catch((e: unknown) => logger.warn("ir-healthy close failed", { error: (e as Error).message }));
    // A player no ESPN name matches is worth 0 every day (audit D-02): said once each, on the to-do, a week apart at most.
    for (const n of unmatchedNotices(roster, day.unmatched)) {
      await noticeOnce(db, { kind: "unmatched-player", message: n.message, dedupeOn: n.dedupeOn, dedupeSince: new Date(now.getTime() - 7 * 86_400_000), title: n.title, body: n.body });
    }
    // The DPE flag (Kyle, Dec 5 2026: "Flag + use once approved"): one push when a player of his is out for the season.
    try {
      const r = await hawksDpeFlags(db, { now, today: date, ruleset, players: rosterInjuries(roster, sources, { crosswalk, aliases }), notify: (p) => notifyHawks(db, { group: "intel", kind: "dpe-flag", title: p.title, body: p.body, mode: "info", path: p.path, expiresAt: new Date(now.getTime() + 7 * 86_400_000) }) });
      if (r.flagged.length) logger.info("DPE flagged", r);
    } catch (e) {
      logger.warn("DPE flag skipped", { error: (e as Error).message });
    }
    if (opponents.length || opponentProblem) {
      let matchupPeriod: MatchupPeriod | undefined;
      if (periods && "error" in periods) logger.warn("matchup periods not read; today + tomorrow assumed", { error: (periods.error as Error).message });
      else if (periods) {
        matchupPeriod = matchupPeriodFor(periods, date);
        if (!matchupPeriod) logger.warn("no Fantrax matchup period covers today", { date });
      }
      const odds: HawksMatchup[] = [];
      for (const o of opponents) {
        if (!o.roster) {
          logger.warn("hawks matchup skipped", { opponentId: o.id, error: (o.error as Error)?.message });
          continue;
        }
        try {
          odds.push(hawksMatchup(roster, o.roster, sources, fit, date, { crosswalk, aliases, period: matchupPeriod, now, tagSince: tags?.since, tagsFrom: tags?.from, ...(o.rosterNote ? { rosterNote: o.rosterNote } : {}) }));
        } catch (e) {
          logger.warn("hawks matchup skipped", { opponentId: o.id, error: (e as Error).message });
        }
      }
      if (odds.length) {
        day.matchup = odds[0];
        if (odds.length > 1) day.moreMatchups = odds.slice(1);
        // Said with the odds when Kyle's side came from the archive (this run's read answered another team).
        if (opponentProblem) day.matchup = { ...odds[0]!, rosterNote: [opponentProblem, odds[0]!.rosterNote].filter(Boolean).join("; ") };
      } else {
        const first = opponents[0]?.error;
        day.matchupNote = opponentProblem ?? (first instanceof TeamRosterUnsupportedError ? "Fantrax answered another team for the opponent's roster, and no read of that team from the last three days is on record (docs/fantrax-survey.md)" : `could not read the opponent's roster: ${(first as Error)?.message ?? "unknown error"}`);
        logger.warn("hawks matchup skipped", { opponentIds: opponents.map((o) => o.id), note: day.matchupNote });
      }
      // The game for the tank (Kyle, Dec 10 2026, the tank tracker): last night's finish odds split on this matchup's
      // result, one line in the plan's text when it matters. Words only; a failure costs nothing.
      if (day.matchup) {
        try {
          const g = tankGameFor(await latestFinish(db), { date, opponentTeamId: day.matchup.opponentTeamId, opponentName: day.matchup.opponentName, ...(day.matchup.period !== undefined ? { period: day.matchup.period } : {}), pWin: day.matchup.pWin }, frontOfficeConfig().tank?.alerts.rivalMin);
          if (g) day.tankGame = g;
        } catch (e) {
          logger.warn("tank game skipped", { error: (e as Error).message });
        }
      }
      day.text = describeHawksPlan(day);
    }
    logger.info("hawks plan", { date, text: day.text, moves: day.plan.moves.length, lockCheck: day.lockCheck.verdict });
    // Fantrax's displayed period against the planned day (audit H-01): logged and kept on the plan for a week of runs
    // before a mismatch refuses anything (what Fantrax's stamps mean is unverified).
    if (day.periodCheck?.contains) logger.info("fantrax period vs the planned day", { ...day.periodCheck, period: day.fantraxPeriod });
    else if (day.periodCheck) logger.warn("fantrax period vs the planned day: outside", { ...day.periodCheck, period: day.fantraxPeriod });
    // The day's plan for the site (Home → Hawks card), moves or not; one row per run.
    await saveSnapshot(db, { leagueId: HAWKS_LEAGUE_ID, source: "planner:hawks", kind: "hawks-plan", periodKey: date, fetchedAt: now, payload: hawksPlanSnapshot(day) });
    // One more run 30 minutes before the first tip-off among the players who could start (late injury news; audit R-14),
    // or again the one an earlier run of the day booked (one a day).
    const booked = await bookedPreTip(db, now, env.timezone()).catch((e: unknown) => {
      logger.warn("earlier pre-tip booking not read", { error: (e as Error).message });
      return undefined;
    });
    const preTip = hawksPreTipBooking(preTipTipoffs(day.players), now, env.timezone(), HAWKS_LEAGUE_ID, booked ? { booked } : {});
    if (preTip) {
      try {
        const idempotencyKey = await idempotencyKeys.create(preTip.idempotencyKey, { scope: "global" });
        await tasks.trigger<typeof hawksDaily>("hawks-daily", { reason: preTip.reason }, { delay: preTip.at, idempotencyKey });
      } catch (e) {
        logger.warn("hawks pre-tip run not booked", { at: preTip.at.toISOString(), error: (e as Error).message });
      }
      // On record for the watchdog whether or not the booking went through: a pre-tip run that does not finish (it saves
      // the lineup on late injury news) is told like the planner's own bookings (audit, Dec 1 2026).
      await recordHeartbeat(db, { task: "hawks-daily-booking", leagueId: HAWKS_LEAGUE_ID, now, tz: env.timezone(), booked: [{ league: HAWKS_LEAGUE_ID, task: "hawks-daily", at: preTip.at.toISOString(), reason: preTip.reason }] }, { warn: (m, d) => logger.warn(m, d) });
    }

    // The notice closes itself once a run finds the sources whole again (Dec 6 2026: the Dec 4 one stayed open after the
    // box scores caught up, until Kyle pressed Resolve).
    const cleared = await closeStaleSourcesIfClear(db, { problems, staleGameDays: day.sourcesAsOf.staleGameDays, date });
    if (cleared) logger.info("stale-sources closed: the sources are whole again", { cleared });
    if (day.sourcesAsOf.staleGameDays.length >= 2) {
      // Informational: the plan still goes out (Kyle sees the STALE line), but the gap is on record for the System page.
      await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, kind: "stale-sources", message: `sportsdataverse box scores stop at ${day.sourcesAsOf.boxThrough ?? "?"}; ${day.sourcesAsOf.staleGameDays.length} completed game days are missing (${day.sourcesAsOf.staleGameDays.join(", ")}). The projections for ${date} have not seen them.`, blocks: false });
    }
    const errors = day.plan.violations.filter((v) => v.severity === "error");
    if (errors.length && !day.rosterLimit) {
      const message = `${ILLEGAL_PLAN_NOTICE} ${date} breaks the rules: ${errors.map((v) => v.message).join("; ")}`;
      // One open at a time (audit O-03: held runs now plan again, and a new day's message would open a second).
      const raised = await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, kind: "illegal-plan", message, dedupeOn: ILLEGAL_PLAN_NOTICE });
      // It holds every Hawks lineup until resolved: Kyle hears it now (audit BUG-005), and the held push once a day after.
      if (raised.created) {
        try {
          await notifyHawks(db, { ...illegalPlanPush(date, errors.map((v) => v.message)), group: "warning", kind: "illegal-plan", mode: "info", priority: 4, path: HAWKS_EXCEPTIONS_PATH });
          await notePushed(db, HAWKS_LEAGUE_ID, [raised.id], now);
        } catch (err) {
          logger.error("hawks illegal-plan push failed; the next skipped run's held push says it", { error: (err as Error).message });
        }
      } else if (league.mode !== "observe") {
        const held = await heldPush([{ id: raised.id, kind: "illegal-plan", message }]);
        if (held.error) logger.error("hawks held push failed; the next skipped run tries again", { error: held.error });
      }
      return { skipped: "illegal-plan", errors };
    }
    // Legal again (or only a count a roster move fixes): an illegal-plan hold closes itself.
    const unheld = await resolveOpenExceptions(db, HAWKS_LEAGUE_ID, "illegal-plan", `the ${date} run's plan is legal${day.rosterLimit ? " but for a roster count" : ""} (closed by itself)`).catch((e: unknown) => {
      logger.warn("illegal-plan close failed", { error: (e as Error).message });
      return 0;
    });
    if (unheld) logger.info("illegal-plan closed: the plan is legal again", { closed: unheld });
    // A count no lineup change can fix (audit O-03): the best lineup of the others is saved, and Kyle hears it once a day.
    if (day.rosterLimit) {
      await noticeOnce(db, { kind: "roster-limit", message: `${ROSTER_LIMIT_NOTICE}: ${day.rosterLimit.join("; ")}`, dedupeOn: ROSTER_LIMIT_NOTICE, dedupeSince: new Date(now.getTime() - 86_400_000), title: "Hawks: the roster is over its limit", body: `${day.rosterLimit.map((m) => `• ${m}`).join("\n")}\nOnly a roster move fixes it: a drop, or IR for an injured player (yours to make on Fantrax). The best lineup of the others is still saved; Fantrax may refuse it until then, and the save says so.` });
    } else {
      await resolveOpenExceptions(db, HAWKS_LEAGUE_ID, "roster-limit", `the ${date} run found the roster within its limits (closed by itself)`).catch((e: unknown) => logger.warn("roster-limit close failed", { error: (e as Error).message }));
    }
    if (!day.plan.moves.length) {
      // Fantrax already shows the best lineup: the day's earlier rows (the 9 AM one still waiting on Approve, or approved
      // and not run yet) are closed, so the executor never saves a stale lineup over it (audit BUG-187).
      const clock = new Intl.DateTimeFormat("en-US", { timeZone: env.timezone(), hour: "numeric", minute: "2-digit" }).format(now);
      const closed = await closeLineupsAlreadyBest(db, { periodKey: periodKey({ season, date }), note: `the ${clock} plan found the lineup already best on Fantrax (${opts.reason})` });
      return { date, moves: 0, text: day.text, ...(closed.cancelled.length || closed.expired.length ? { closed } : {}) };
    }

    // The ledger row: the full wanted lineup (main roster), keyed by the day.
    const period = { season, date };
    const earliestTip = day.plan.moves.map((m) => day.players.find((p) => p.id === m.playerId)?.tipoff).filter((t): t is Date => !!t).sort((a, b) => a.getTime() - b.getTime())[0];
    const recorded = await recordIntent(db, {
      leagueId: HAWKS_LEAGUE_ID,
      period,
      type: "set_lineup",
      payload: {
        lineup: day.plan.lineup,
        fantraxPeriod: day.fantraxPeriod,
        teamId: day.teamId,
        // The moved players and their tip-offs: the executor refuses a move once the game has started (docs/fantrax-survey.md: lock at tip-off).
        moves: day.plan.moves.map((m) => ({ playerId: m.playerId, name: m.name, tipoff: day.players.find((p) => p.id === m.playerId)?.tipoff?.toISOString() })),
        // Planned with Fantrax's lock marks not believed (audit D-10): the save does not believe them either, and
        // Fantrax's preview decides (audit BUG-038). Only then, so a normal day's row keeps its key.
        ...(day.lockMarksIgnored ? { lockMarks: "ignored" as const } : {}),
      },
      actor: "planner:hawks",
      explanation: { moves: day.plan.moves, expected: day.plan.expected, currentExpected: day.plan.currentExpected, text: day.text, sourcesAsOf: day.sourcesAsOf, reason: opts.reason },
      approvalExpiresAt: earliestTip ?? new Date(now.getTime() + 10 * 3_600_000),
      // The plan has moves only when Fantrax, read live by this run, differs from the wanted lineup: so a row of the same
      // lineup that ended (saved then reverted on Fantrax, failed, expired, closed by the system) is made again as a new
      // revision, which the run submits or alerts like any new lineup (audit BUG-004: the 3 PM and pre-tip runs used to
      // find the dead row and do nothing, silently).
      reopenTerminal: hawksLineupReopen(league.mode),
    });
    const action = recorded.action;
    // A new lineup for a day that already has an open row (the 3 PM re-check after injury news) supersedes the older
    // rows, so Kyle cannot approve a stale one. Only open statuses; a confirmed morning lineup stays on record.
    const superseded = recorded.created ? await supersedeOpenLineups(db, action.periodKey, action.id, `superseded by ${action.id}: the ${date} plan changed (${opts.reason ?? "re-check"})`) : [];
    if (league.mode !== "recommend") return { date, moves: day.plan.moves.length, actionId: action.id, created: recorded.created, alerted: false, superseded };
    const [row] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, HAWKS_LEAGUE_ID));
    const settings = (row?.settings ?? {}) as LeagueSettings;
    // The level first (audit BUG-232): a row the 9 AM run alerted while lineups were at recommend is submitted at `auto`.
    const step = lineupStep({ created: recorded.created, status: action.status }, settings.automation?.set_lineup);
    if (step === "none") {
      // The 3 PM run found the same lineup the 9 AM run already alerted (or Kyle already decided): nothing to send.
      return { date, moves: day.plan.moves.length, actionId: action.id, created: false, status: action.status, alerted: false };
    }
    if (step === "auto") {
      // The tier in leagues/autopilot.json is a record only here (audit H-02; its "why" line says so): the ladder decides.
      // Phase 0 of the autopilot: the lineup's verdict is journaled beside what the ladder does (no change in behaviour
      // until the gate: every auto lineup reads "act" in the journal).
      await decideAndRecord(db, { leagueId: HAWKS_LEAGUE_ID, kind: "set_lineup", subject: `Hawks ${date}: ${day.plan.moves.length} lineup move${day.plan.moves.length === 1 ? "" : "s"} (+${(day.plan.expected - day.plan.currentExpected).toFixed(1)})` }, { source: "hawks-daily", now, actionType: "set_lineup", actionId: action.id, warn: (m, d) => logger.warn(m, d) }).catch((e) =>
        logger.warn("autopilot decide failed", { error: e instanceof Error ? e.message : String(e) }),
      );
      const auto = await autoSubmit(db, action.id, {
        start: async (id) => tasks.trigger<typeof hawksExecuteNow>(HAWKS_EXECUTE_NOW, { actionIds: [id] }, { idempotencyKey: await idempotencyKeys.create(`auto-${id}`, { scope: "global" }), priority: EXECUTE_NOW_PRIORITY }),
        reason: opts.reason,
        warn: (m, d) => logger.warn(m, d),
      });
      return { date, moves: day.plan.moves.length, actionId: action.id, created: recorded.created, alerted: false, mode: "auto", ...auto, superseded };
    }
    const [group] = splitByPolicy([{ ...action, type: "set_lineup" }], settings);
    const mode = group?.mode ?? "manual";
    await transition(db, { actionId: action.id, from: "proposed", to: mode === "approve" ? "awaiting_approval" : "alerted", actor: "notifier", note: opts.reason });
    // Stored before the alert goes out, so a tap the moment it arrives already finds it: Approve starts the executor now.
    if (mode === "approve") await armWakeup(db, { actionId: action.id, taskId: HAWKS_EXECUTE_NOW, expiresAt: action.approvalExpiresAt ?? new Date(now.getTime() + 10 * 3_600_000), warn: (m, d) => logger.warn(m, d) });
    const gain = day.plan.expected - day.plan.currentExpected;
    await notifyHawks(db, {
      group: "decision",
      kind: "hawks-lineup",
      title: `Hawks ${date}: ${day.plan.moves.length} move${day.plan.moves.length > 1 ? "s" : ""} (+${gain.toFixed(1)})${mode === "approve" ? "" : " (by hand)"}`,
      body: day.text,
      mode,
      actionId: action.id,
      expiresAt: action.approvalExpiresAt ?? new Date(now.getTime() + 10 * 3_600_000),
    });
    return { date, moves: day.plan.moves.length, actionId: action.id, created: recorded.created, alerted: true, mode, superseded };
  } finally {
    await close();
  }
}

/**
 * What a recommend-mode run does with the day's lineup row: `auto` submits it (a new row, one still proposed, or one
 * still waiting on Approve from before lineups moved to `auto`, which `autoSubmit` takes: audit BUG-232), `alert` sends
 * it to Kyle, `none` leaves a row already alerted or decided as it is.
 */
export function lineupStep(row: { created: boolean; status: string }, level: AutomationLevel | undefined): "auto" | "alert" | "none" {
  const auto = executionPolicy(level) === "auto";
  if (row.created || row.status === "proposed") return auto ? "auto" : "alert";
  return auto && row.status === "awaiting_approval" ? "auto" : "none";
}

/**
 * A plan that finds the lineup already best on Fantrax closes the day's earlier lineup rows (audit BUG-187): those still
 * waiting on Kyle are cancelled, approved ones not run yet are expired unsent (the executor re-reads a row's status
 * right before it touches Fantrax). A confirmed row stays on record.
 */
export async function closeLineupsAlreadyBest(db: Db, input: { periodKey: string; note: string }): Promise<{ cancelled: string[]; expired: string[] }> {
  const cancelled = await supersedeOpenLineups(db, input.periodKey, "", input.note);
  const approved = await db
    .select({ id: actions.id })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS_LEAGUE_ID), eq(actions.type, "set_lineup"), eq(actions.periodKey, input.periodKey), eq(actions.status, "submitted")));
  const expired: string[] = [];
  for (const a of approved) {
    const r = await transition(db, { actionId: a.id, from: "submitted", to: "expired", actor: "planner:hawks", note: `${input.note}: not run` });
    if (r.ok) expired.push(a.id);
  }
  return { cancelled, expired };
}

/**
 * When a Hawks plan records again a lineup whose row ended (audit BUG-004): in recommend mode, any ended row (saved and
 * then reverted on Fantrax, failed, expired, closed by the system), since the plan has moves only when Fantrax, read live
 * by the same run, still differs; never a lineup Kyle rejected himself (`@fa/db` rejectedByKyle), never in observe mode.
 */
export function hawksLineupReopen(mode: string): (existing: { status: string }, ending: { actor: string } | undefined) => boolean {
  return (existing, ending) => mode === "recommend" && !(existing.status === "cancelled" && /^kyle\b/i.test(ending?.actor ?? ""));
}

/**
 * A notice that holds nothing (`blocks: false`): on the site's to-do, and pushed once when it opens. Never fails the run.
 */
/**
 * The pre-tip run an earlier Hawks run booked today (Pacific), from its booking heartbeat (audit R-14): the first of
 * the day stands, so the later runs book that one again rather than another.
 */
export async function bookedPreTip(db: Db, now: Date, tz: string): Promise<Date | undefined> {
  const rows = await db
    .select({ payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.kind, HEARTBEAT_KIND), eq(snapshots.source, "worker:hawks-daily-booking"), eq(snapshots.leagueId, HAWKS_LEAGUE_ID), eq(snapshots.periodKey, localParts(now, tz).date)))
    .orderBy(asc(snapshots.fetchedAt))
    .limit(1);
  const at = (rows[0]?.payload as { booked?: Array<{ task?: string; at?: string }> } | undefined)?.booked?.find((b) => b.task === "hawks-daily")?.at;
  const d = at ? new Date(at) : undefined;
  return d && !Number.isNaN(d.getTime()) ? d : undefined;
}

export async function noticeOnce(db: Db, n: { kind: string; message: string; title: string; body: string; dedupeOn?: string; dedupeSince?: Date }): Promise<{ created: boolean }> {
  try {
    const raised = await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, kind: n.kind, message: n.message, blocks: false, ...(n.dedupeOn !== undefined ? { dedupeOn: n.dedupeOn } : {}), ...(n.dedupeSince ? { dedupeSince: n.dedupeSince } : {}) });
    if (raised.created) await notifyHawks(db, { group: "warning", kind: n.kind, mode: "info", priority: 4, path: HAWKS_EXCEPTIONS_PATH, title: n.title, body: n.body });
    return { created: raised.created };
  } catch (e) {
    logger.error(`hawks ${n.kind} notice failed`, { error: (e as Error).message });
    return { created: false };
  }
}

/**
 * One Hawks push, through the inbox (`push`): its group and kind, and the site page a tap opens (`path`; without one, a
 * move's history page, else Fantrax's roster page). A decision is due when its buttons expire.
 */
export async function notifyHawks(
  db: Db,
  a: { group: NoticeGroup; kind: string; path?: string; title: string; body: string; mode: "approve" | "manual" | "info"; actionId?: string; expiresAt?: Date; priority?: 1 | 2 | 3 | 4 | 5 },
) {
  const path = a.path ?? (a.actionId ? `/l/${HAWKS_LEAGUE_ID}/activity/${a.actionId}` : undefined);
  const expiresAt = a.expiresAt ?? new Date(Date.now() + 6 * 3_600_000);
  const alert = composeAlert({
    title: a.title,
    body: a.body,
    actionId: a.actionId,
    mode: a.mode,
    // A move that cannot be taken back asks "Yes, send it" on its Approve (audit U-09).
    secondTap: a.mode === "approve" && (await secondTapFor(db, [a.actionId])),
    platformUrl: a.path ? `${env.approvalBaseUrl()}${a.path}` : FANTRAX_ROSTER_URL,
    platformLabel: a.path ? "Open the site" : "Open Fantrax",
    approvalBaseUrl: env.approvalBaseUrl(),
    secret: env.approvalSecret(),
    expiresAt,
    ntfyTopic: env.ntfyTopic(),
    priority: a.priority,
  });
  alert.ntfy.tags = ["basketball"];
  const notice = { leagueId: HAWKS_LEAGUE_ID, group: a.group, kind: a.kind, ...(path ? { path } : {}), ...(a.actionId ? { actionId: a.actionId } : {}), ...(a.mode === "info" ? {} : { dueBy: expiresAt }) };
  await push(db, notice, alert, { warn: (m, d) => logger.warn(m, d) });
}

/** What a player's expectation was made of, stored per player so a plan can be checked later (audit BUG-158). */
function planParts(p: HawksDayPlan["players"][number]): { pPlay?: number; perGame?: number; minutes?: number; tipoff?: string } {
  return { ...(p.pPlay !== undefined ? { pPlay: p.pPlay } : {}), ...(p.perGame !== undefined ? { perGame: p.perGame } : {}), ...(p.minutes !== undefined ? { minutes: p.minutes } : {}), ...(p.tipoff ? { tipoff: p.tipoff.toISOString() } : {}) };
}

/** What the site shows for the day: the lineup, the moves, the model, the sources' freshness. */
export function hawksPlanSnapshot(day: HawksDayPlan): Record<string, unknown> {
  return {
    date: day.date,
    teamId: day.teamId,
    fantraxPeriod: day.fantraxPeriod,
    record: day.record,
    rank: day.rank,
    teams: day.teams,
    roster: day.roster,
    model: day.model,
    games: day.games.length,
    expected: day.plan.expected,
    currentExpected: day.plan.currentExpected,
    moves: day.plan.moves,
    starters: day.plan.starters.map((s) => ({ slot: s.slot, id: s.player.id, athleteId: s.player.athleteId, name: s.player.name, positions: s.player.positions, currentSlot: s.player.currentSlot, expected: s.player.expected, note: s.player.note, ...planParts(s.player) })),
    bench: day.players.filter((p) => !day.plan.starters.some((s) => s.player.id === p.id)).map((p) => ({ id: p.id, athleteId: p.athleteId, name: p.name, positions: p.positions, slot: p.currentSlot, expected: p.expected, note: p.note, ...planParts(p) })),
    emptyValueSlots: day.plan.emptyValueSlots,
    ros: day.ros,
    dynasty: day.dynasty,
    matchup: day.matchup,
    ...(day.moreMatchups?.length ? { moreMatchups: day.moreMatchups } : {}),
    matchupNote: day.matchupNote,
    ...(day.tankGame ? { tankGame: day.tankGame } : {}),
    lockCheck: day.lockCheck,
    ...(day.fantraxProblems?.length ? { fantraxProblems: day.fantraxProblems } : {}),
    ...(day.periodCheck ? { periodCheck: day.periodCheck } : {}),
    unmatched: day.unmatched,
    sourcesAsOf: day.sourcesAsOf,
    text: day.text,
  };
}

/** A run skipped for Browserless is not a healthy run on the heartbeat (audit R-01); the skip told Kyle itself. */
export const hawksSkipBeat = (out: unknown): { ok?: boolean; error?: string; told?: boolean } =>
  out && typeof out === "object" && (out as { skipped?: unknown }).skipped === BROWSER_UNAVAILABLE ? { ok: false, error: "Browserless unavailable: the run was skipped", told: true } : {};

export const hawksDaily = task({
  id: "hawks-daily",
  // 9 AM and 3 PM Pacific (Kyle, Oct 21 2026), the morning plan and the afternoon re-check before the 4 PM PT
  // tip-offs: booked by daily-planner (hawksPlanBookings). A run started by hand plans today.
  // The heartbeat after each run that returns is the watchdog's (lib/watchdog.ts, audit BUG-080).
  run: async (payload: { reason: string; date?: string }) =>
    withHeartbeat({ task: "hawks-daily", leagueId: HAWKS_LEAGUE_ID, reason: payload.reason, databaseUrl: env.databaseUrl(), tz: env.timezone(), warn: (m, d) => logger.warn(m, d), beat: hawksSkipBeat }, () => runHawksDaily(payload)),
});
