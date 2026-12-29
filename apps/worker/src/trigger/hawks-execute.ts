/**
 * Runs the Hawks' approved lineups on Fantrax. `hawks-execute-now` the moment Kyle taps Approve (the alert's wake token,
 * lib/wake.ts), and every 15 minutes, 9 AM - 7 PM Pacific, as the fallback; one run at a time across both (a shared
 * concurrency limit), so two never post the same row. Each `submitted` set_lineup row
 * for the Hawks goes through `setLineup` (preview, execute, re-read) in a Browserless browser holding Kyle's cookie
 * (never directly from Trigger.dev: lib/browserless.ts); it ends `confirmed` with what the re-read showed, or `failed`
 * with the reason. A row whose day is over, or whose approval expired, is not run. A browser opens only for a row that
 * passed every check, so a run with nothing approved costs no Browserless time. Nothing is retried blindly: a failed row
 * stays failed and the next plan proposes afresh. Every move a run settles (confirmed or failed) is one push to Kyle;
 * for a lineup the `auto` level submitted, the confirmed push is "lineup changed" with the gain and the plan's text.
 * Of two approved lineups for one day only the newest approval runs (audit BUG-056). A stop it raises (sign-in, setup,
 * the ladder) is pushed when raised, and approved rows held by open exceptions get the held push once a day (BUG-005).
 */
import { concurrencyLimit, idempotencyKeys, logger, schedules, task, tasks } from "@trigger.dev/sdk";
import { type FantraxClient, FantraxBrowserUnavailableError, setLineup } from "@fa/connector-fantrax";
import { executionPolicy, mayRunSubmitted, pacificStamp } from "@fa/core";
import { type Db, type LeagueSettings, WROTE_AFTER_END, actions, expireLapsed, expireStaleByHand, failStuckReads, histories, leagues, openPostgres, isPaused, raiseException, reportWriteAfterEnd, resolveOpenExceptions, transition } from "@fa/db";
import { easternDay } from "@fa/ingest";
import type { SlotAssignment } from "@fa/rules";
import { and, eq } from "drizzle-orm";
import { env } from "../lib/env";
import { type FantraxSession, archiveFantraxRoster, fantraxSignInStop, hawksConfig, lineupExceptions, openFantrax } from "../lib/hawks";
import { AUTO_ACTOR } from "../lib/auto";
import { withHeartbeat } from "../lib/watchdog";
import { HAWKS_READ, startStaleReads } from "../lib/hawks-reads";
import type { hawksRead } from "./hawks-read";
import { heldPushOncePerDay, notePushed } from "../lib/alerts";
import { BROWSER_UNAVAILABLE, EXECUTOR_BROWSER_NOTICE } from "../lib/hawks-skip";
import { EXECUTE_NOW_PRIORITY, HAWKS_EXCEPTIONS_PATH, HAWKS_EXECUTE_NOW, HAWKS_LEAGUE_ID, noticeOnce, notifyHawks } from "./hawks-daily";
import type { hawksDaily } from "./hawks-daily";
import { FODS_ROW_ROOM_MS, SLACK_SEND_ROOM_MS, passBudget } from "../lib/pass-budget";
import { executeGleagueSubmitted, gleagueOutcomePush, rowPlayers, submittedGleague } from "../lib/hawks-gleague";
import { openFods } from "../lib/hawks-reads";
import { type FodsSignInNotice, fodsSessionState } from "../lib/fods-session";
import { executePickupsSubmitted, pickupOutcomePush, submittedPickups } from "../lib/hawks-pickups";
import { checkedHawksSender, pitchOutcomeWords, sendSubmittedPitches } from "../lib/pitch-send";
import { slackConfig } from "../lib/hawks-slack";
import { hawksMessageCheck } from "../lib/pitch-checks";
import { GWINNETT, notifyTradeAgent, sendBaseballPitches } from "../lib/baseball-trades";
import { autopilotPolicy } from "../lib/autopilot";
import { executeGwinnettSubmitted, gwinnettOutcomePush, submittedGwinnett } from "../lib/gwinnett";
import { notifyGwinnett as notifyGwinnettLineup } from "./gwinnett-lineup";
import { BASEBALL_MOVES_TASK, baseballMoveOutcomePush, executeBaseballSubmitted, notifyGwinnett, startBaseballMovesIfDue, submittedBaseballMoves } from "../lib/baseball-moves";
import type { baseballMoves } from "./baseball-moves";
import { BASEBALL_RIVALS_TASK, startBaseballRivalsIfDue } from "../lib/baseball-rivals";
import type { baseballRivals } from "./baseball-rivals";
import { BASEBALL_BID_WATCH_TASK } from "../lib/baseball-bid-watch";
import { startBidWatchIfDue } from "../lib/baseball-bid-watch-pass";
import type { baseballBidWatch } from "./baseball-bid-watch";
import { BASEBALL_NEWS_TASK, startBaseballNewsIfDue } from "../lib/baseball-news";
import type { baseballNews } from "./baseball-news";

export interface HawksExecuteReport {
  considered: number;
  /**
   * `posted`: whether the lineup was sent to Fantrax (on a failed row: sent but not seen on the re-read; on a confirmed
   * one, false when Fantrax already had it). `auto`: the row was submitted
   * by the `auto` level, not by Kyle's Approve; then `date`, `gain` and `planText` (the plan's own text) go in the push.
   */
  results: Array<{ actionId: string; outcome: "confirmed" | "failed" | "skipped"; note: string; posted?: boolean; /** Sent, and the re-read shows nothing changed (audit X-07): no hold. */ unchanged?: boolean; auto?: boolean; date?: string; gain?: number; planText?: string }>;
  /**
   * Exceptions this pass raised; `push` when Kyle must hear it now (a sign-in or setup stop, the ladder): each holds every
   * Hawks lineup until resolved, and used to be raised in silence (audit BUG-005). `created` is false for one already open.
   */
  raised: Array<{ id: string; kind: string; created: boolean; push?: { title: string; body: string } }>;
  /** The open exceptions that held approved rows this pass (empty when nothing was held by one): the held push. */
  blocking: Array<{ id: string; kind: string; message: string }>;
}

/**
 * The events that put a row in `submitted` (Kyle's Approve, the `auto` level): real transitions only. A note on a
 * submitted row (`recordNote`, from = to = submitted) is no approval: counted as one, it would make an older row look
 * newest (the Yahoo executor's audit BUG-160, latent here while this executor writes no such notes).
 */
function submissions<E extends { fromStatus: string | null; toStatus: string }>(events: readonly E[]): E[] {
  return events.filter((e) => e.toStatus === "submitted" && e.fromStatus !== "submitted");
}

export async function executeHawksSubmitted(
  db: Db,
  deps: {
    client: () => FantraxClient;
    now?: Date;
    warn?: (message: string, data: Record<string, unknown>) => void;
    /** Starts a fresh Hawks plan now, once per row (audit BUG-064); true when it started. */
    replan?: (actionId: string) => Promise<boolean>;
  },
): Promise<HawksExecuteReport> {
  const now = deps.now ?? new Date();
  const today = easternDay(now);
  const actor = "executor:fantrax";
  const report: HawksExecuteReport = { considered: 0, results: [], raised: [], blocking: [] };
  const [league] = await db.select().from(leagues).where(eq(leagues.id, HAWKS_LEAGUE_ID));
  if (!league) return report;
  const settings = (league.settings ?? {}) as LeagueSettings;
  // A FODS move's unconfirmed write holds the FODS moves, not the lineups (audit X-08).
  const blocking = await lineupExceptions(db, HAWKS_LEAGUE_ID);
  const submitted = await db.select().from(actions).where(and(eq(actions.leagueId, HAWKS_LEAGUE_ID), eq(actions.status, "submitted"), eq(actions.type, "set_lineup"))).orderBy(actions.createdAt);
  // In approval order: when each row was submitted (Kyle's Approve or the `auto` level), its creation as the tie-break.
  // Every row's history in one query (audit H-05): the order here, and who submitted each row below.
  const hist = await histories(db, submitted.map((a) => a.id));
  const approvedAt = new Map(submitted.map((a) => [a.id, (submissions(hist.get(a.id) ?? []).at(-1)?.at ?? a.createdAt).getTime()] as const));
  const approvalTime = (a: (typeof submitted)[number]) => approvedAt.get(a.id)!;
  const queue = [...submitted].sort((a, b) => approvalTime(a) - approvalTime(b) || a.createdAt.getTime() - b.createdAt.getTime());
  const { ruleset } = hawksConfig();
  let client: FantraxClient | undefined;
  // The writer here saves on Fantrax only (audit X-13): once the registry has the league on another site (the move to
  // FODS), a save here would land on a lineup that no longer counts and still read back as confirmed. So every approved
  // row ends failed, unsent, and Kyle is told once, until a session wires the FODS writer (its player ids need the
  // Fantrax-to-FODS crosswalk). The date of the move is a question for Memphis.
  if (league.platform !== "fantrax") {
    const site = league.platform === "fods" ? "FODS" : league.platform;
    const message = `The Hawks' league is on ${site} in the registry, but the Hawks' lineup writer saves only on Fantrax: approved lineups are not run, so nothing is saved anywhere. Set the lineup on ${site} by hand; a chat on the repo wires the ${site} writer before lineups run again.`;
    for (const a of queue) {
      report.considered++;
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note: `not run: ${message}` });
      report.results.push({ actionId: a.id, outcome: r.ok ? "failed" : "skipped", note: `not run: the league is on ${site}, the writer saves on Fantrax only` });
    }
    if (queue.length) {
      const raised = await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, kind: "lineup-platform", message, blocks: false });
      report.raised.push({ id: raised.id, kind: "lineup-platform", created: raised.created, push: { title: `Hawks: lineups are on ${site}, the writer is not`, body: message } });
    }
    return report;
  }
  for (const a of queue) {
    report.considered++;
    const skip = (note: string) => report.results.push({ actionId: a.id, outcome: "skipped", note });
    if (blocking.length) {
      skip(`open exception(s) block automation: ${blocking.map((e) => e.kind).join(", ")}`);
      if (!report.blocking.length) report.blocking = blocking.map((e) => ({ id: e.id, kind: e.kind, message: e.message }));
      continue;
    }
    if (await isPaused(db, HAWKS_LEAGUE_ID, "set_lineup")) {
      skip("paused");
      continue;
    }
    if (executionPolicy(settings.automation?.set_lineup) === "never") {
      // The row ends here, failed with the reason (audit BUG-014's rule, here for the Hawks): left approved behind a
      // blocking exception it would hold every Hawks lineup and come back after each resolve. Informational only.
      const message = `An approved Hawks lineup was not run: the automation level for lineups is ${settings.automation?.set_lineup ?? "unset"}. Nothing was posted; raise the level on Settings if lineups should run.`;
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note: `not run: ${message}` });
      const raised = await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, actionId: a.id, kind: "ladder", message, blocks: false });
      report.raised.push({ id: raised.id, kind: "ladder", created: raised.created, push: { title: "Hawks: an approved lineup was not run", body: message } });
      report.results.push({ actionId: a.id, outcome: r.ok ? "failed" : "skipped", note: `not run: ${message}` });
      continue;
    }
    // A lineup the `auto` level submitted itself runs only while the level is still `auto`: once Kyle lowers lineups to
    // Approve, a row still waiting (Browserless down, an exception since resolved) is closed unsent instead of being
    // saved without his tap (audit BUG-100; the Yahoo executor's BUG-044 rule). After approval only Kyle's own step
    // counts, whoever else submitted it (@fa/core `mayRunSubmitted`, audit Dec 22 H-03).
    const level = settings.automation?.set_lineup;
    if (!mayRunSubmitted(level, hist.get(a.id) ?? [])) {
      const by = submissions(hist.get(a.id) ?? []).at(-1)?.actor;
      const note = `not run: level now ${level}, which needs Kyle's own Approve; this lineup was submitted ${by === AUTO_ACTOR ? "automatically while the level was auto" : `by ${by ?? "nobody on record"}, not Kyle`}. Nothing was posted; the next plan asks for his Approve`;
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note });
      report.results.push({ actionId: a.id, outcome: r.ok ? "failed" : "skipped", note });
      continue;
    }
    const rowDay = a.periodKey.slice(-10);
    if (rowDay < today) {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "expired", actor, note: `approved for ${rowDay}; it is ${today}: not run` });
      skip(r.ok ? `expired: ${rowDay} is over` : `stale day ${rowDay}, could not expire (${r.reason})`);
      continue;
    }
    // An approved lineup with a newer approved one for the same day (the 9 AM row still waiting when Browserless was
    // down, then the 3 PM row submitted): the newest approval is the lineup wanted now, whoever approved it, so the older
    // one is closed unsent instead of posting first (two writes, two pushes, and the stale lineup left in place when
    // the newer one fails). Audit BUG-056; the Yahoo executor does the same (audit BUG-001).
    const newer = queue.filter((b) => b.id !== a.id && b.periodKey === a.periodKey && (approvalTime(b) > approvalTime(a) || (approvalTime(b) === approvalTime(a) && b.createdAt > a.createdAt))).at(-1);
    if (newer) {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "expired", actor, note: `superseded by a newer approved lineup for ${rowDay} (${newer.id}): not run` });
      skip(r.ok ? `superseded by ${newer.id}` : `superseded by ${newer.id}, could not expire (${r.reason})`);
      continue;
    }
    const payload = a.payload as { lineup?: SlotAssignment[]; fantraxPeriod?: number; teamId?: string; moves?: Array<{ playerId: string; name: string; tipoff?: string }>; lockMarks?: "ignored" };
    // A plan's row expires at its earliest moved player's tip-off (hawks-daily): that is the tip-off check below, move
    // by move, once the lineup was approved in time (audit BUG-064). Any other expiry still ends the row.
    const tips = (payload.moves ?? []).flatMap((m) => (m.tipoff ? [Date.parse(m.tipoff)] : [])).filter((t) => Number.isFinite(t));
    const expiryIsTipoff = !!a.approvalExpiresAt && tips.length > 0 && a.approvalExpiresAt.getTime() === Math.min(...tips);
    if (a.approvalExpiresAt && a.approvalExpiresAt < now && !expiryIsTipoff) {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note: `approval expired at ${pacificStamp(a.approvalExpiresAt)} before execution` });
      report.results.push({ actionId: a.id, outcome: r.ok ? "failed" : "skipped", note: "approval expired before execution" });
      continue;
    }
    const started = (payload.moves ?? []).filter((m) => m.tipoff && Date.parse(m.tipoff) <= now.getTime());
    if (started.length) {
      // Fantrax locks a player at his game's tip-off; a move for him now would be refused or, worse, applied to tomorrow.
      // The row is one lineup, its moves made for each other (a bench move often makes room for a start), so it is not
      // sent in part. With moves for games still ahead, a fresh plan runs now: it sees the started players locked and
      // plans the rest (audit BUG-064: after the day's last plan, those later moves were lost, and the note promised a
      // next plan that was not booked).
      const ahead = (payload.moves ?? []).filter((m) => !started.includes(m));
      const replanned = ahead.length && deps.replan ? await deps.replan(a.id).catch((e: unknown) => ((deps.warn ?? ((m, d) => logger.warn(m, d)))("hawks execute: the re-plan did not start", { actionId: a.id, error: (e as Error).message }), false)) : false;
      const next = replanned ? `; a new plan runs now for the games still ahead (${ahead.map((m) => m.name).join(", ")})` : ahead.length ? `; the moves for later games (${ahead.map((m) => m.name).join(", ")}) were not saved either: set them on Fantrax yourself if they matter` : "";
      const note = `game already started for ${started.map((m) => m.name).join(", ")}: the lineup is locked by the schedule; nothing was sent${next}`;
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note });
      report.results.push({ actionId: a.id, outcome: r.ok ? "failed" : "skipped", note });
      continue;
    }
    if (!Array.isArray(payload.lineup) || !payload.lineup.length) {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note: "payload has no lineup" });
      report.results.push({ actionId: a.id, outcome: r.ok ? "failed" : "skipped", note: "payload has no lineup" });
      continue;
    }
    // Re-read the row right before Fantrax is touched: Kyle may have cancelled it (or another pass finished it) since this
    // pass read the queue.
    const [fresh] = await db.select({ status: actions.status }).from(actions).where(eq(actions.id, a.id));
    if (fresh?.status !== "submitted") {
      skip(`no longer approved (now ${fresh?.status ?? "missing"}); not run`);
      continue;
    }
    let result;
    const reads: Array<{ phase: "before" | "after"; data: unknown }> = [];
    // Both reads on record: the roster as Fantrax showed it before the change and after (a game-day read may hold the
    // first locked rows). Written after the row's transition, and a failure only logged: the save Fantrax confirmed is
    // recorded whatever the archive does (audit BUG-188: an archive error left a posted, re-read save `submitted`).
    const archiveReads = async () => {
      try {
        for (const r of reads) await archiveFantraxRoster(db, { data: r.data, date: rowDay, now: new Date(), teamId: payload.teamId ?? "", read: r.phase === "before" ? "execute-before" : "execute-after", actionId: a.id });
      } catch (e) {
        (deps.warn ?? ((m, d) => logger.warn(m, d)))("hawks execute: the Fantrax reads were not archived; the save stands", { actionId: a.id, error: (e as Error).message.slice(0, 300) });
      }
    };
    try {
      client ??= deps.client();
      // A plan that did not believe Fantrax's lock marks: neither does the save; a started game was refused above, and
      // Fantrax's preview decides the rest (audit BUG-038).
      result = await setLineup(client, { ruleset, lineup: payload.lineup.filter((x) => x.slot !== "IR"), period: payload.fantraxPeriod, teamId: league.platformTeamId ?? undefined, ...(payload.lockMarks === "ignored" ? { ignoreLockMarks: true } : {}), onRead: (phase, data) => reads.push({ phase, data }) });
    } catch (e) {
      if (e instanceof FantraxBrowserUnavailableError) {
        // Nothing was changed on Fantrax (no browser, or Fantrax busy / the browser dropping on the read or the preview,
        // audit BUG-115), so the row stays approved for the next run.
        skip(`Browserless unavailable, nothing sent; the move stays approved for the next run (${e.message})`);
        // Told once per outage (audit R-01: the executor skipped with no push and no notice). Never blocking: the row
        // stays approved and the next pass tries again; a save that goes through closes it.
        const raised = await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, actionId: a.id, kind: BROWSER_UNAVAILABLE, dedupeOn: EXECUTOR_BROWSER_NOTICE, message: `${EXECUTOR_BROWSER_NOTICE} (${e.message.slice(0, 200)}). The lineup stays approved and each pass tries again.`, blocks: false });
        report.raised.push({ id: raised.id, kind: BROWSER_UNAVAILABLE, created: raised.created, push: { title: "Hawks: a lineup save is waiting on Browserless", body: `Your approved Hawks lineup for ${rowDay} was not saved: Browserless could not open a browser, or Fantrax answered busy. Nothing was sent. Each pass tries again (every 15 minutes), and this notice closes when a save goes through. If tip-off is close, set it on Fantrax yourself.` } });
        break;
      }
      const stop = fantraxSignInStop(e, "executor");
      if (!stop) throw e;
      const raised = await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, actionId: a.id, kind: stop.kind, message: stop.message });
      // Kyle hears it (audit BUG-005): the row only stays approved, which says nothing, and the stop holds every Hawks run.
      report.raised.push({ id: raised.id, kind: stop.kind, created: raised.created, push: { title: stop.title, body: `${stop.body} Your approved lineup stays approved and is saved once the jobs resume.` } });
      skip(stop.skipped === "no-cookie" ? "no Fantrax cookie" : stop.skipped === "no-browser" ? "no Browserless token" : stop.skipped === "bot-check" ? "a bot check on Fantrax" : "login required");
      break;
    }
    // Who submitted it: the `auto` level's push says what changed and why (Kyle saw no alert before it).
    const auto = (hist.get(a.id) ?? []).some((e) => e.toStatus === "submitted" && e.actor === AUTO_ACTOR);
    const explanation = (a.explanation ?? {}) as { expected?: number; currentExpected?: number; text?: string };
    const about = auto ? { auto, date: rowDay, gain: (explanation.expected ?? 0) - (explanation.currentExpected ?? 0), planText: explanation.text } : {};
    if (result.outcome === "confirmed") {
      await resolveOpenExceptions(db, HAWKS_LEAGUE_ID, BROWSER_UNAVAILABLE, "a later Fantrax save went through (closed by itself)").catch(() => undefined);
      const warned = result.warnings?.length ? `; Fantrax also said: ${result.warnings.join("; ")}`.slice(0, 500) : "";
      const note = result.posted ? `confirmed from the re-read: ${result.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join(", ")}${warned}` : "already in place on Fantrax (nothing posted)";
      const platformRef = `fantrax period ${result.period} @ ${result.verifiedAt.toISOString()}`;
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor, note, platformRef });
      await archiveReads();
      if (!r.ok && result.posted) {
        // The row ended while the save was under way (his Reject, an expiry) and Fantrax took it (audit B-06).
        const ended = r.reason === "status-mismatch" ? (r.current ?? "gone") : r.reason;
        const message = `A Hawks lineup for ${rowDay} was saved on Fantrax although its row was ${ended} while it was being saved (${note}). The ledger keeps "${ended}"; set the lineup back on Fantrax if you did not want it.`;
        const told = await reportWriteAfterEnd(db, { leagueId: HAWKS_LEAGUE_ID, actionId: a.id, actor, note: message, platformRef }).catch(() => undefined);
        if (told?.exceptionId) report.raised.push({ id: told.exceptionId, kind: WROTE_AFTER_END, created: !!told.created, push: { title: `Hawks: a lineup was saved although ${ended === "cancelled" ? "you cancelled it" : `it had ${ended}`}`, body: message } });
      }
      report.results.push({ actionId: a.id, outcome: r.ok ? "confirmed" : "skipped", note, posted: result.posted, ...about });
      continue;
    }
    const note = `${result.reason}${result.detail ? ` ${JSON.stringify(result.detail).slice(0, 300)}` : ""}`;
    const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note });
    await archiveReads();
    // Sent, and the re-read shows the lineup as it was (audit X-07: the answer lost, or Fantrax refused it): nothing
    // changed on Fantrax, so nothing is held; the next plan run reads Fantrax and saves again.
    const unchanged = result.posted && result.unchanged === true;
    if (result.posted && !unchanged) {
      // Its push is the row's own ("lineup not confirmed", outcomePushes), which names the exception.
      const raised = await raiseException(db, { leagueId: HAWKS_LEAGUE_ID, actionId: a.id, kind: "unverified-write", message: `A lineup was posted to Fantrax but could not be confirmed: ${note}. Check the roster page before anything else runs.` });
      report.raised.push({ id: raised.id, kind: "unverified-write", created: raised.created });
    }
    report.results.push({ actionId: a.id, outcome: r.ok ? "failed" : "skipped", note, posted: result.posted, ...(unchanged ? { unchanged } : {}), ...about });
  }
  return report;
}

/** The start of the lineup step's failure notice (audit B-04): one open at a time, once a day at most after a clear. */
export const LINEUP_STEP_NOTICE = "The Hawks executor's lineup step failed";

/** The notice for a lineup step that threw (audit B-04): non-blocking, with one push. */
export function lineupStepNotice(error: string, now: Date): { kind: string; message: string; dedupeOn: string; dedupeSince: Date; title: string; body: string } {
  return {
    kind: "executor-error",
    message: `${LINEUP_STEP_NOTICE}: ${error}`,
    dedupeOn: LINEUP_STEP_NOTICE,
    dedupeSince: new Date(now.getTime() - 86_400_000),
    title: "Hawks: the lineup step failed",
    body: `The quarter-hour pass could not run the approved Hawks lineup (${error.slice(0, 200)}). It stays approved and the next pass tries again, reading Fantrax first; the G-League moves, pickups, Gwinnett's moves and the approved sends still ran. If it keeps happening, a chat on this repo should look at the hawks-execute runs on Trigger.dev.`,
  };
}

/** What Kyle hears after a run: one push per move it confirmed or failed (a skipped row stays approved and says nothing). */
export function outcomePushes(report: Pick<HawksExecuteReport, "considered" | "results"> & Partial<HawksExecuteReport>): Array<{ title: string; body: string; actionId: string }> {
  return report.results.flatMap((r) => outcomePush(r).map((p) => ({ ...p, actionId: r.actionId })));
}

function outcomePush(r: HawksExecuteReport["results"][number]): Array<{ title: string; body: string }> {
  const changes = `Fantrax ${r.note.startsWith("already") ? "already had it" : "confirmed it on a re-read"}: ${r.note.replace(/^confirmed from the re-read: /, "")}.`;
  // Nothing posted (Fantrax already had it): no change and no gain to claim (audit BUG-076).
  if (r.outcome === "confirmed" && r.auto && r.posted === false) return [{ title: `Hawks ${r.date}: lineup already set`, body: r.planText ? `${changes}\n\n${r.planText}` : changes }];
  if (r.outcome === "confirmed" && r.auto) return [{ title: `Hawks ${r.date}: lineup changed (+${(r.gain ?? 0).toFixed(1)})`, body: r.planText ? `${changes}\n\n${r.planText}` : changes }];
  if (r.outcome === "confirmed") return [{ title: "Hawks: lineup saved", body: changes }];
  if (r.outcome === "failed" && r.posted && r.unchanged) return [{ title: "Hawks: lineup not saved", body: `Fantrax did not take it, and its roster shows the lineup as it was (${r.note}). Nothing is held: the next run reads Fantrax and saves again.` }];
  // Worded from the save's own reason (audit U-05): a re-read that failed, showed part of it, or another team or period.
  if (r.outcome === "failed" && r.posted) return [{ title: "Hawks: lineup not confirmed", body: `It was sent to Fantrax and could not be confirmed: ${r.note}. Check the roster page; nothing else runs until the exception on the site is resolved.` }];
  if (r.outcome === "failed") return [{ title: "Hawks: lineup not saved", body: `Nothing was changed on Fantrax: ${r.note}.` }];
  return [];
}

/**
 * What Kyle hears about a pass that stopped (audit BUG-005): each exception it opened that needs his hand (the stop's
 * own push, once, when it was raised), then, while open exceptions hold approved rows, the held push at most once per
 * exception per Pacific day (this pass runs every 15 minutes). A push is noted only once delivered.
 */
export async function exceptionPushes(db: Db, report: HawksExecuteReport, deps: { now: Date; send: (p: { title: string; body: string }) => Promise<unknown>; warn?: (message: string, data: Record<string, unknown>) => void }): Promise<{ pushed: number }> {
  let pushed = 0;
  for (const x of report.raised) {
    if (!x.created || !x.push) continue;
    try {
      await deps.send(x.push);
      await notePushed(db, HAWKS_LEAGUE_ID, [x.id], deps.now);
      pushed++;
    } catch (e) {
      deps.warn?.("hawks execute: exception push failed; the held push says it later", { kind: x.kind, error: (e as Error).message });
    }
  }
  const held = await heldPushOncePerDay(db, { leagueId: HAWKS_LEAGUE_ID, label: "Hawks", reason: "your approved lineup", blocking: report.blocking, now: deps.now, send: deps.send });
  if (held.error) deps.warn?.("hawks execute: held push failed; the next pass tries again", { error: held.error });
  return { pushed: pushed + (held.pushed ? 1 : 0) };
}

/** Passes started one after another for work a pass had no time left for, at most. */
export const MAX_CONTINUED = 2;

/** The pass to start for what one pass left over (audit R-15), or nothing once `MAX_CONTINUED` have run in a row. */
export function continuation(leftOver: readonly string[], continued: number): { payload: { actionIds: string[]; continued: number }; key: (now: Date) => string } | undefined {
  if (!leftOver.length || continued >= MAX_CONTINUED) return undefined;
  // One a minute at most, whoever asks.
  return { payload: { actionIds: [], continued: continued + 1 }, key: (now) => `hawks-execute-continue-${now.toISOString().slice(0, 16)}` };
}

/** One executor at a time for the Hawks, shared by the scheduled pass and the runs an Approve tap starts. */
export const hawksExecutorLimit = concurrencyLimit({ name: "hawks-executor", total: 1 });

async function runHawksExecute(reason: string, continued = 0): Promise<HawksExecuteReport> {
  // The pass's time (audit R-15): a section, and each row in it, starts only while the time left covers it. What is
  // not started stays approved, and one more pass is started for it at the end (lib/pass-budget.ts).
  const budget = passBudget();
  const { db, close } = openPostgres(env.databaseUrl());
  // A FODS sign-in that stopped a section of the pass: the reads' own push, once, when its exception is new (R-05).
  const pushFodsSignIn = async (results: ReadonlyArray<{ fodsSignIn?: FodsSignInNotice }>) => {
    for (const r of results) {
      if (!r.fodsSignIn?.created) continue;
      await notifyHawks(db, { group: "warning", kind: "fods-login-required", path: HAWKS_EXCEPTIONS_PATH, title: r.fodsSignIn.title, body: r.fodsSignIn.body, mode: "info" }).catch((e: unknown) => logger.warn("fods sign-in push failed", { error: (e as Error).message }));
    }
  };
  let fx: FantraxSession | undefined;
  try {
    // Asks Kyle did not approve in time are closed first (audit B-02: they stayed `awaiting_approval` for good and were
    // read as live). Every league's rows but lineups: the Hawks' lineup rows end with their day (`expirePastLineups`),
    // and a lineup expired here before a later run of the day would be asked again by that run. Never fails the pass.
    try {
      const lapsed = await expireLapsed(db, new Date(), { exceptTypes: ["set_lineup"] });
      if (lapsed.length) logger.info("expired asks not approved in time", { reason, expired: lapsed });
    } catch (e) {
      logger.warn("hawks execute: the sweep of lapsed asks failed", { error: (e as Error).message });
    }
    // By-hand reminders nobody answered in a week clear themselves (Kyle, Dec 21 2026), every league's; contract
    // deadlines and fee rows keep their own rule (`BY_HAND_KEPT_PAYLOAD_KEYS`); a drafted signing clears like the rest. Never fails the pass.
    try {
      const stale = await expireStaleByHand(db, new Date());
      if (stale.length) logger.info("expired by-hand reminders older than a week", { reason, expired: stale });
    } catch (e) {
      logger.warn("hawks execute: the sweep of old by-hand reminders failed", { error: (e as Error).message });
    }
    // The lineup step has its own catch like every section after it (audit B-04): an unexpected error (a database
    // error, say) is logged and said once, and the G-League moves, pickups, Gwinnett's moves and the approved sends
    // still run. The lineup stays approved; the next pass reads Fantrax first, so nothing is sent twice.
    let report: HawksExecuteReport = { considered: 0, results: [], raised: [], blocking: [] };
    try {
      report = await executeHawksSubmitted(db, {
        client: () => (fx ??= openFantrax({ allowWrites: true })).client,
        // One re-plan per row whose first game started before it ran (audit BUG-064).
        replan: async (actionId) => {
          await tasks.trigger<typeof hawksDaily>("hawks-daily", { reason: "re-plan: a lineup's first game started before it was saved" }, { idempotencyKey: await idempotencyKeys.create(`hawks-replan-${actionId}`, { scope: "global" }) });
          return true;
        },
      });
      if (report.considered) logger.info("hawks execute", { reason, ...report, browserlessConnections: fx?.connections() ?? 0 });
      for (const p of outcomePushes(report)) {
        try {
          await notifyHawks(db, { ...p, group: "outcome", kind: "hawks-lineup-outcome", mode: "info", priority: 3 });
        } catch (e) {
          logger.warn("hawks execute: push failed", { title: p.title, error: (e as Error).message });
        }
      }
      // A stop the pass ran into, or open exceptions holding approved rows: never silently (audit BUG-005).
      try {
        await exceptionPushes(db, report, { now: new Date(), send: (p) => notifyHawks(db, { ...p, group: "warning", kind: "hawks-execute-held", mode: "info", priority: 4, path: HAWKS_EXCEPTIONS_PATH }), warn: (m, d) => logger.error(m, d) });
      } catch (e) {
        logger.error("hawks execute: exception pushes not sent", { error: (e as Error).message });
      }
    } catch (e) {
      const error = ((e as Error)?.message ?? String(e)).slice(0, 300);
      logger.error("hawks execute: the lineup step failed; the rest of the pass goes on", { reason, error });
      await noticeOnce(db, lineupStepNotice(error, new Date()));
    }
    // The approved G-League bids, two-way switches (Kyle, Dec 6 2026) and drops (Dec 7 2026), on FODS in a Browserless
    // browser opened for those three writes only, and only when a row waits (no Browserless time otherwise). Never fails the lineup pass.
    try {
      if ((await submittedGleague(db)).length && budget.start("the G-League moves", FODS_ROW_ROOM_MS)) {
        let fods: ReturnType<typeof openFods> | undefined;
        // Read before each section: a login an earlier section's browser had refused is on hold for this one (R-05).
        const state = await fodsSessionState(db, { warn: (m, d) => logger.warn(m, d ?? {}) });
        try {
          const results = await executeGleagueSubmitted(db, { browser: () => (fods ??= openFods({ writes: ["gleague-bid", "two-way", "gleague-waive"], state })), canStart: () => budget.start("the G-League moves", FODS_ROW_ROOM_MS) });
          await pushFodsSignIn(results);
          logger.info("hawks g-league execute", { reason, results, browserlessConnections: fods?.connections ?? 0 });
          const players = await rowPlayers(db, results.map((r) => r.actionId));
          for (const r of results) {
            const p = gleagueOutcomePush(r, players.get(r.actionId) ?? "a player");
            if (p) await notifyHawks(db, { ...p, group: "outcome", kind: "hawks-gleague-outcome", mode: "info", priority: 3 }).catch((e: unknown) => logger.warn("g-league outcome push failed", { error: (e as Error).message }));
          }
        } finally {
          await fods?.close();
        }
      }
    } catch (e) {
      logger.error("hawks g-league execute failed; the rows stay approved", { error: (e as Error).message });
    }
    // Approved free-agent offers (Kyle, Dec 7 2026: "Auto NBA waivers"): each sent on FODS in a Browserless browser
    // opened for the offer form only, confirmed from My Offers. Never fails the pass.
    // Gwinnett (baseball): approved roster moves (IL, call-ups, activations) and any approved lineup left for today
    // (lib/gwinnett.ts; Kyle's card Dec 11 2026, "Lineups auto, pickups on Approve").
    try {
      const rows = await submittedGwinnett(db);
      if (rows.length && budget.start("Gwinnett's roster moves", FODS_ROW_ROOM_MS)) {
        let fods: ReturnType<typeof openFods> | undefined;
        // Read before each section: a login an earlier section's browser had refused is on hold for this one (R-05).
        const state = await fodsSessionState(db, { warn: (m, d) => logger.warn(m, d ?? {}) });
        try {
          const results = await executeGwinnettSubmitted(db, { browser: () => (fods ??= openFods({ writes: ["baseball-lineup", "baseball-roster-move"], state })), canStart: () => budget.start("Gwinnett's roster moves", FODS_ROW_ROOM_MS) });
          await pushFodsSignIn(results);
          logger.info("gwinnett execute", { reason, results, browserlessConnections: fods?.connections ?? 0 });
          const subject = new Map(rows.map((a) => [a.id, String((a.explanation as { summary?: string } | null)?.summary ?? "move made")]));
          for (const r of results) {
            const p = gwinnettOutcomePush(r, subject.get(r.actionId) ?? "move made");
            if (p) await notifyGwinnettLineup(db, { ...p, kind: "gwinnett-outcome", mode: "info", priority: 3 }).catch((e: unknown) => logger.warn("gwinnett outcome push failed", { error: (e as Error).message }));
          }
        } finally {
          await fods?.close();
        }
      }
    } catch (e) {
      logger.error("gwinnett execute failed; the rows stay approved", { error: (e as Error).message });
    }
    try {
      if ((await submittedPickups(db)).length && budget.start("the free-agent offers", FODS_ROW_ROOM_MS)) {
        let fods: ReturnType<typeof openFods> | undefined;
        // Read before each section: a login an earlier section's browser had refused is on hold for this one (R-05).
        const state = await fodsSessionState(db, { warn: (m, d) => logger.warn(m, d ?? {}) });
        try {
          const results = await executePickupsSubmitted(db, { browser: () => (fods ??= openFods({ writes: ["fa-offer"], state })), canStart: () => budget.start("the free-agent offers", FODS_ROW_ROOM_MS) });
          await pushFodsSignIn(results);
          logger.info("hawks pickups execute", { reason, results, browserlessConnections: fods?.connections ?? 0 });
          const players = await rowPlayers(db, results.map((r) => r.actionId));
          for (const r of results) {
            const p = pickupOutcomePush(r, players.get(r.actionId) ?? "a player");
            if (p) await notifyHawks(db, { ...p, group: "outcome", kind: "hawks-pickups-outcome", mode: "info", priority: 3 }).catch((e: unknown) => logger.warn("pickup outcome push failed", { error: (e as Error).message }));
          }
        } finally {
          await fods?.close();
        }
      }
    } catch (e) {
      logger.error("hawks pickups execute failed; the rows stay approved", { error: (e as Error).message });
    }
    // Gwinnett's approved bids and restructure (Kyle, Dec 11 2026: "Offseason autopilot", each on his Approve): on FODS's
    // baseball pages in a Browserless browser opened for those two writes only, confirmed from the re-read. Never fails the pass.
    try {
      if ((await submittedBaseballMoves(db)).length && budget.start("Gwinnett's bids", FODS_ROW_ROOM_MS)) {
        let fods: ReturnType<typeof openFods> | undefined;
        // Read before each section: a login an earlier section's browser had refused is on hold for this one (R-05).
        const state = await fodsSessionState(db, { warn: (m, d) => logger.warn(m, d ?? {}) });
        try {
          const results = await executeBaseballSubmitted(db, { browser: () => (fods ??= openFods({ writes: ["baseball-bid", "baseball-restructure"], state })), canStart: () => budget.start("Gwinnett's bids", FODS_ROW_ROOM_MS) });
          await pushFodsSignIn(results);
          logger.info("gwinnett moves execute", { reason, results, browserlessConnections: fods?.connections ?? 0 });
          for (const r of results) {
            const p = baseballMoveOutcomePush(r);
            if (p) await notifyGwinnett(db, { ...p, group: "outcome", kind: "baseball-moves-outcome", mode: "info", actionId: r.actionId, priority: 3 }, { warn: (m, d) => logger.warn(m, d) }).catch((e: unknown) => logger.warn("gwinnett outcome push failed", { error: (e as Error).message }));
          }
        } finally {
          await fods?.close();
        }
      }
    } catch (e) {
      logger.error("gwinnett moves execute failed; the rows stay approved", { error: (e as Error).message });
    }
    // The morning's Gwinnett moves run, once today's desk read is in (its own task: the desk's read, then the market).
    try {
      const started = await startBaseballMovesIfDue(db, new Date(), async (key) => tasks.trigger<typeof baseballMoves>(BASEBALL_MOVES_TASK, { reason: "after the desk's read" }, { idempotencyKey: await idempotencyKeys.create(key, { scope: "global" }) }));
      if (started) logger.info("started the gwinnett moves run", { key: started });
    } catch (e) {
      logger.warn("gwinnett moves run not started", { error: (e as Error).message });
    }
    // The rival bid watch's passes between mornings (Kyle, Dec 16 2026: "lets do all of them"): at its Pacific slots, only
    // while one of the bid plan's targets or a Gwinnett bid is in a live auction, after the morning's moves run (its own
    // task, about one Browserless unit; lib/baseball-bid-watch-pass.ts).
    try {
      const started = await startBidWatchIfDue(db, new Date(), async (key, slot) => tasks.trigger<typeof baseballBidWatch>(BASEBALL_BID_WATCH_TASK, { slot, reason: "a watch slot" }, { idempotencyKey: await idempotencyKeys.create(key, { scope: "global" }) }));
      if (started) logger.info("started a bid watch pass", { key: started });
    } catch (e) {
      logger.warn("bid watch pass not started", { error: (e as Error).message });
    }
    // The NL East rival tracker (Kyle, Dec 16 2026: "lets start all of these"), once today's desk read is in: no site, no
    // Browserless unit, its own task (lib/baseball-rivals.ts).
    try {
      const started = await startBaseballRivalsIfDue(db, new Date(), async (key) => tasks.trigger<typeof baseballRivals>(BASEBALL_RIVALS_TASK, { reason: "after the desk's read" }, { idempotencyKey: await idempotencyKeys.create(key, { scope: "global" }) }));
      if (started) logger.info("started the nl east rival tracker", { key: started });
    } catch (e) {
      logger.warn("nl east rival tracker not started", { error: (e as Error).message });
    }
    // Gwinnett's news watch (Kyle, Dec 16 2026: "lets do all of them"; docs/BASEBALL-NEWS.md): the morning's read once
    // the desk's is in (or from 11 AM), the afternoon's in MLB's season; one Browserless connection each, its own task.
    try {
      const started = await startBaseballNewsIfDue(db, new Date(), async (key, slot) => tasks.trigger<typeof baseballNews>(BASEBALL_NEWS_TASK, { reason: "the executor's pass", slot }, { idempotencyKey: await idempotencyKeys.create(key, { scope: "global" }) }));
      if (started) logger.info("started gwinnett's news read", { key: started });
    } catch (e) {
      logger.warn("gwinnett's news read not started", { error: (e as Error).message });
    }
    // Approved trade pitches (Kyle, Dec 6 2026: "i want you to send them but not say sent using claude"; "One tap per
    // pitch"): each sent once from his Slack with the send token, re-read before it reads confirmed. Never fails the pass.
    try {
      const token = env.slackSendToken();
      const quiet = autopilotPolicy().leagues[HAWKS_LEAGUE_ID]?.limits.quietHoursPT;
      let sent: Awaited<ReturnType<typeof sendSubmittedPitches>> = [];
      if (budget.start("the Hawks' approved messages", SLACK_SEND_ROOM_MS)) {
        // Whose token, first (audit H-06): a token for another workspace sends nothing, and the rows wait with the reason.
        const slack = slackConfig();
        const checked = await checkedHawksSender(db, token, { ...(slack.workspaceId ? { workspaceId: slack.workspaceId } : {}), ...(slack.notWorkspaces ? { notWorkspaces: slack.notWorkspaces } : {}) });
        // The last check from the stored reads (audit X-12): a named player gone, or the DM answered since the draft.
        const check = hawksMessageCheck(db, (m, d) => logger.warn(m, d));
        sent = await sendSubmittedPitches(db, checked.sender, new Date(), { ...(quiet ? { quietHoursPT: quiet } : {}), ...(checked.noSender ? { noSender: checked.noSender } : {}), ...(checked.workspace ? { workspace: checked.workspace } : {}), check });
      }
      if (sent.length) logger.info("trade pitches", { reason, sent });
      for (const r of sent) {
        if (r.outcome === "skipped") continue;
        await notifyHawks(db, { group: "outcome", kind: "trade-pitch-outcome", mode: "info", priority: 3, actionId: r.actionId, title: `${r.ask ? "Questions to the commissioner" : r.reply ? "Reply" : "Trade pitch"} ${pitchOutcomeWords(r)}`, body: r.note }).catch((e: unknown) => logger.warn("pitch outcome push failed", { error: (e as Error).message }));
      }
    } catch (e) {
      logger.error("trade pitch send failed; approved pitches stay approved", { error: (e as Error).message });
    }
    // Gwinnett's approved pitches (the baseball trade agent; Kyle, Dec 11 2026, his card "Slack DM as you"): sent once
    // from his AAA Slack with the baseball send token (lib/baseball-trades.ts). Never fails the pass.
    try {
      const quiet = autopilotPolicy().leagues[GWINNETT]?.limits.quietHoursPT;
      const sent = budget.start("Gwinnett's approved pitches", SLACK_SEND_ROOM_MS) ? await sendBaseballPitches(db, { now: new Date(), token: env.slackBaseballSendToken(), ...(quiet ? { quietHoursPT: quiet } : {}) }) : [];
      if (sent.length) logger.info("gwinnett trade pitches", { reason, sent });
      for (const r of sent) {
        if (r.outcome === "skipped") continue;
        await notifyTradeAgent(db, { kind: "baseball-trade-pitch-outcome", mode: "info", actionId: r.actionId, title: `Gwinnett trade pitch ${pitchOutcomeWords(r)}`, body: r.note, noticeId: `baseball-trade-pitch-outcome-${r.actionId}`, warn: (m, d) => logger.warn(m, d) }).catch((e: unknown) => logger.warn("gwinnett pitch outcome push failed", { error: (e as Error).message }));
      }
    } catch (e) {
      logger.error("gwinnett trade pitch send failed; approved pitches stay approved", { error: (e as Error).message });
    }
    // Reads the site asked for but could not start (no token, or the start failed): started from here.
    try {
      await failStuckReads(db);
      const started = await startStaleReads(db, async (id) => tasks.trigger<typeof hawksRead>(HAWKS_READ, { requestId: id }, { idempotencyKey: await idempotencyKeys.create(`read-${id}`, { scope: "global" }) }));
      if (started.length) logger.info("started waiting reads", { started });
    } catch (e) {
      logger.warn("hawks execute: waiting reads not started", { error: (e as Error).message });
    }
    // What this pass did not start for want of time: one more pass now, rather than at the next quarter hour (or, after
    // 7:45 PM PT, in the morning). At most `MAX_CONTINUED` in a row, so a pass that keeps running long cannot loop.
    if (budget.leftOver.length) {
      logger.warn("hawks execute: near the time limit; left for the next pass", { reason, leftOver: budget.leftOver, continued });
      const next = continuation(budget.leftOver, continued);
      if (next) {
        try {
          await tasks.trigger<typeof hawksExecuteNow>(HAWKS_EXECUTE_NOW, next.payload, { idempotencyKey: await idempotencyKeys.create(next.key(new Date()), { scope: "global" }), priority: EXECUTE_NOW_PRIORITY });
        } catch (e) {
          logger.warn("hawks execute: the next pass was not started; the scheduled pass takes it", { error: (e as Error).message });
        }
      }
    }
    return report;
  } finally {
    await fx?.close();
    await close();
  }
}

export const hawksExecute = schedules.task({
  id: "hawks-execute",
  cron: { pattern: "*/15 9-19 * * *", timezone: "America/Los_Angeles" },
  concurrency: hawksExecutorLimit,
  // It saves lineups: never retried by the platform (rule 4; a throw mid-save waits for the next pass, which re-reads
  // Fantrax first), like `hawks-execute-now` (audit BUG-182: it inherited trigger.config.ts's two attempts).
  retry: { maxAttempts: 1 },
  run: async () => executorBeat("scheduled", () => runHawksExecute("scheduled")),
});

/** Started by the approval endpoint with the move's wake token: the same pass, now. Never retried by the platform (rule 4). */
export const hawksExecuteNow = task({
  id: HAWKS_EXECUTE_NOW,
  concurrency: hawksExecutorLimit,
  retry: { maxAttempts: 1 },
  run: async (payload: { actionIds?: string[]; continued?: number }) => {
    const reason = payload?.continued ? `continued (${payload.continued})` : `approved ${(payload?.actionIds ?? []).join(", ")}`.trim();
    return executorBeat(reason, () => runHawksExecute(reason, payload?.continued ?? 0));
  },
});

/**
 * Each pass that returns records a heartbeat (audit BUG-046): a pass the platform kills (a timeout, a crash) records
 * none and writes nothing else, so the watchdog watches what such passes leave behind, a lineup still approved and not
 * run (`stuckLineupGaps`).
 */
function executorBeat(reason: string, run: () => Promise<HawksExecuteReport>): Promise<HawksExecuteReport> {
  return withHeartbeat({ task: "hawks-execute", leagueId: HAWKS_LEAGUE_ID, reason, databaseUrl: env.databaseUrl(), tz: env.timezone(), warn: (m, d) => logger.warn(m, d), beat: (r) => ({ outcome: `${r.considered} lineup(s) considered, ${r.results.filter((x) => x.outcome === "confirmed").length} confirmed` }) }, run);
}
