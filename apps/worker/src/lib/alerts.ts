/**
 * Which alert a move gets, by the league's ramp-up ladder (leagues.settings.automation, written from
 * leagues.json by pnpm db:seed). A move the PC executor may run (recommend / approve / auto) is alerted with
 * Approve / Reject and waits in `awaiting_approval`; Approve puts it in `submitted` and the executor runs it. A
 * move the ladder does not allow is alerted with Open Yahoo / Done / Skip and waits in `alerted`.
 */
import { executionPolicy, needsSecondTap } from "@fa/core";
import { playersUrl, teamPageUrl } from "@fa/connector-yahoo";
import { type Db, type LeagueSettings, actions, leagues, raiseException, resolveOpenExceptions, snapshots } from "@fa/db";
import { type FreshnessResult, saveSnapshot } from "@fa/ingest";
import { pacificDay } from "@fa/planner";
import { and, eq, inArray } from "drizzle-orm";

/** The moves at automation level `auto`: the planner submits them itself, with a push instead of an Approve alert. */
export function autoMoves<A extends { type: string }>(actions: readonly A[], settings: LeagueSettings): A[] {
  return actions.filter((a) => executionPolicy(settings.automation?.[a.type as keyof NonNullable<LeagueSettings["automation"]>]) === "auto");
}

/**
 * Whether an Approve alert for these moves asks "Yes, send it" first (audit U-09; Kyle's card Dec 24 2026, "Add a second
 * tap"): any of them a kind that cannot be taken back (`@fa/core` needsSecondTap), read from the ledger by id. A read that
 * fails asks twice: one extra tap is the safe side.
 */
export async function secondTapFor(db: Db, actionIds: ReadonlyArray<string | undefined>): Promise<boolean> {
  const ids = [...new Set(actionIds.filter((id): id is string => !!id))];
  if (!ids.length) return false;
  try {
    const rows = await db.select({ type: actions.type }).from(actions).where(inArray(actions.id, ids));
    return rows.length < ids.length || rows.some((r) => needsSecondTap(r.type));
  } catch {
    return true;
  }
}

/**
 * The Yahoo pages a push opens, from the league's own row (`platformLeagueId`, written from leagues.json by Set up
 * database; audit BUG-049 of Dec 27 2026: the plan and lock-check pushes named 751011, the 2026 league, whatever the
 * row said). Undefined when the row names no Yahoo league: no button rather than a button to last season's league.
 */
export async function yahooLinks(db: Db, leagueId: string, team: number): Promise<{ team: string; players: string } | undefined> {
  const [row] = await db.select({ platform: leagues.platform, platformLeagueId: leagues.platformLeagueId }).from(leagues).where(eq(leagues.id, leagueId));
  if (!row || row.platform !== "yahoo" || !row.platformLeagueId) return undefined;
  const ref = { leagueId: row.platformLeagueId };
  return { team: teamPageUrl(ref, team), players: playersUrl(ref) };
}

/** Alerted moves grouped by what the ladder lets the executor do with them: Approve/Reject for executable ones, Done/Skip for the rest. */
export function splitByPolicy<A extends { type: string }>(actions: readonly A[], settings: LeagueSettings): Array<{ mode: "approve" | "manual"; actions: A[] }> {
  const approve = actions.filter((a) => executionPolicy(settings.automation?.[a.type as keyof NonNullable<LeagueSettings["automation"]>]) !== "never");
  const manual = actions.filter((a) => !approve.includes(a));
  const out: Array<{ mode: "approve" | "manual"; actions: A[] }> = [];
  if (approve.length) out.push({ mode: "approve", actions: approve });
  if (manual.length) out.push({ mode: "manual", actions: manual });
  return out;
}

/**
 * The push when open exceptions hold a league's run (Oct 29 2026: the Week 8 T-90's failed alert held HypeSeason, and
 * nothing said so): which run, what holds it, and where to clear it. While they are open no move is proposed and no
 * approved move is saved, by either executor.
 */
export function heldPush(leagueId: string, reason: string, blocking: ReadonlyArray<{ kind: string; message: string }>): { title: string; body: string } {
  const cut = (m: string) => (m.length > 160 ? `${m.slice(0, 159)}…` : m);
  const lines = blocking.map((e) => `• ${e.kind}: ${cut(e.message)}`);
  return {
    title: `${leagueId}: ${reason} held, nothing proposed`,
    body: `${blocking.length === 1 ? "An open exception holds" : `${blocking.length} open exceptions hold`} every move:\n${lines.join("\n")}\nResolve ${blocking.length === 1 ? "it" : "them"} on the site's Exceptions page; until then no lineup is proposed and no approved move is saved.`,
  };
}

/** Snapshots noting which exceptions Kyle has already been pushed about on a Pacific day (`periodKey` = the day). */
export const HELD_PUSHED_KIND = "held-pushed";

/** The exception ids already pushed about today for this league. */
async function pushedToday(db: Db, leagueId: string, day: string): Promise<Set<string>> {
  const rows = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, HELD_PUSHED_KIND), eq(snapshots.periodKey, day)));
  return new Set(rows.flatMap((r) => (r.payload as { ids?: string[] }).ids ?? []));
}

/** Note exceptions Kyle was just pushed about (the push that raised them), so the day's held push does not repeat them. */
export async function notePushed(db: Db, leagueId: string, ids: readonly string[], now: Date): Promise<void> {
  if (!ids.length) return;
  await saveSnapshot(db, { leagueId, source: "worker", kind: HELD_PUSHED_KIND, periodKey: pacificDay(now), fetchedAt: now, payload: { ids: [...ids] } });
}

/**
 * The held push for a run that open exceptions skipped, at most once per exception per Pacific day (audit BUG-005: the
 * Hawks' runs and executor passes were skipped in silence; three plan runs a day and an executor pass every quarter
 * hour would make one per run a flood). Sent when any blocking exception has not been pushed about today, listing them
 * all; noted only once a channel took it, so a failed push is tried again at the next skipped run.
 */
export async function heldPushOncePerDay(
  db: Db,
  input: { leagueId: string; label: string; reason: string; blocking: ReadonlyArray<{ id: string; kind: string; message: string }>; now: Date; send: (p: { title: string; body: string }) => Promise<unknown> },
): Promise<{ pushed: boolean; error?: string }> {
  if (!input.blocking.length) return { pushed: false };
  const done = await pushedToday(db, input.leagueId, pacificDay(input.now));
  const fresh = input.blocking.filter((e) => !done.has(e.id));
  if (!fresh.length) return { pushed: false };
  try {
    await input.send(heldPush(input.label, input.reason, input.blocking));
  } catch (e) {
    return { pushed: false, error: (e as Error).message };
  }
  await notePushed(db, input.leagueId, fresh.map((e) => e.id), input.now);
  return { pushed: true };
}

const dataTime = (d: Date, tz: string) => `${new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d)} PT`;

/**
 * What a run held by stale inputs says (audit BUG-023): the exception's message names each stale source by its data's
 * own time in Pacific (stable while the source stays put, so one open exception per stale spell), the push says which
 * run held and what Kyle can do.
 */
export function stalePush(leagueId: string, reason: string, r: FreshnessResult, tz: string, roster?: { periodKey: string; season: number }): { title: string; body: string; message: string } {
  // A roster read from an earlier season (audit BUG-067): the new season has not been read yet, so "start the PC loop" is
  // not the advice; the executors read its first week by themselves.
  const lastSeason = !!roster && /^\d{4}-w\d{2}$/.test(roster.periodKey) && Number(roster.periodKey.slice(0, 4)) < roster.season;
  const rosterLine = lastSeason
    ? `The newest roster read is last season's (${roster!.periodKey}): no roster read this season yet. The PC loop and the cloud read before each plan read the new season's first week by themselves; if this repeats, check that one of them runs and Yahoo is signed in (docs/RULES-IN-DETAIL.md → New NFL season checklist). `
    : "The rosters were last read from Yahoo then: no executor has run since. Start the PC loop (or the cloud browser) so Yahoo is read again. ";
  const lines = r.stale.map((s) => s.otherPeriod ? `${s.source}: the page is for another week (${s.otherPeriod})` : `${s.source}: data from ${dataTime(s.asOf ?? s.fetchedAt, tz)}${s.basis === "scrape-date" ? " (scrape date)" : s.basis === "last-modified" ? " (last update upstream)" : ""}, older than its ${s.limitHours}h limit`);
  return {
    title: `${leagueId}: ${reason} held, data stale`,
    body: `${lines.map((l) => `• ${l}`).join("\n")}\nNothing is proposed from stale data. ${r.stale.some((s) => s.source === "yahooRosterImport") ? rosterLine : ""}If a kickoff is near, set the lineup on Yahoo yourself; the next run plans again once the source updates.`,
    message: lines.join("; "),
  };
}

/**
 * A run whose inputs are stale holds (the gate's rule: never act on stale data), and Kyle hears it at every run it
 * holds. The exception is informational (`blocks: false`): `openExceptions` ignores a `blocks` scope, so the blocking
 * one raised before held every later run and approved move of the league with no push, even once the data was fresh.
 */
export async function holdOnStale(
  db: Db,
  input: { leagueId: string; reason: string; mode: "observe" | "recommend"; fresh: FreshnessResult; tz: string; send: (p: { title: string; body: string }) => Promise<unknown>; warn?: (message: string, data: Record<string, unknown>) => void; roster?: { periodKey: string; season: number } },
): Promise<{ message: string; pushed: boolean }> {
  const p = stalePush(input.leagueId, input.reason, input.fresh, input.tz, input.roster);
  await raiseException(db, { leagueId: input.leagueId, kind: "stale-data", message: p.message, blocks: false });
  if (input.mode === "observe") return { message: p.message, pushed: false };
  try {
    await input.send({ title: p.title, body: p.body });
    return { message: p.message, pushed: true };
  } catch (e) {
    input.warn?.("stale-data push failed", { error: (e as Error).message });
    return { message: p.message, pushed: false };
  }
}

/** Fresh inputs again: the league's open stale-data exceptions are resolved; returns how many. */
export function clearStale(db: Db, leagueId: string, now: Date): Promise<number> {
  return resolveOpenExceptions(db, leagueId, "stale-data", `inputs fresh again at ${now.toISOString()}`);
}
