/**
 * Run the ledger's approved moves on Yahoo. Only rows in status `submitted` are touched (Kyle's
 * Approve tap, or the planner in auto mode, put them there). Each one ends `confirmed` with what the
 * re-read showed, or `failed` with the reason, or stays approved (`held`) when Yahoo would not show a
 * page it needs before anything was posted; nothing is retried blindly and nothing is ever marked done
 * without the platform showing it.
 */
import { type ActionType, WAIVER_CLAIM_NOTE, WAIVER_CLAIM_SETTLE_MS, executionPolicy, isWaiverClaimNote, kyleApproved, pacificStamp } from "@fa/core";
import { type Action, type Db, type LeagueSettings, LeaseLostError, actionEvents, actions, databaseNow, history, isPaused, leagues, openExceptions, raiseException, recordNote, reportWriteAfterEnd, settingsInForce, snapshots, transition } from "@fa/db";
import type { PlayerIndex } from "@fa/players";
import type { Ruleset, SlotAssignment } from "@fa/rules";
import { and, desc, eq, gt, gte, inArray, sql } from "drizzle-orm";
import { LoginRequiredError, NotPostedError, PageUnavailableError, ProviderUnavailableError, type YahooBrowser } from "./browser";
import { setLineup } from "./lineup";
import { latestImport, fetchTeamPage, rosterFromTeamPage } from "./roster";
import { parseTeamPage } from "./team-page";
import { describeOwnEdits } from "./lineup-merge";
import { normalizeSlot } from "./roster-form";
import { proposeTrade, respondTrade } from "./trades";
import { addDrop, type TransactionKind } from "./transactions";
import { teamPageUrl, type YahooLeagueRef } from "./urls";
import { NOT_VERIFIED_REASON, REAL_PAGE_VERIFIED, type RealPageVerified } from "./verified";

export const EXECUTABLE_TYPES: ReadonlySet<ActionType> = new Set(["set_lineup", "add", "drop", "add_drop", "waiver_claim", "trade_propose", "trade_respond"]);

/** Payload of a trade row: the other team and the two sides in canonical ids (the planner's shape). */
export interface TradePayload {
  team: number;
  give: string[];
  get: string[];
  /** trade_respond only. */
  decision?: "accept" | "reject";
  /** trade_propose only. */
  note?: string;
}

/** True when the row reached `submitted` through Kyle himself (approval link, Slack button), not the planner. */
export async function approvedByKyle(db: Db, actionId: string): Promise<boolean> {
  // The one check every executor shares (@fa/core `kyleApproved`, audit Dec 22 H-03).
  return kyleApproved(await history(db, actionId));
}

/**
 * The players the latest plan marked valuable (docs/PLAN-SUMMARY.md: dropping a valuable player always needs
 * Kyle's approval). Read from the newest `plan` snapshot for the league; empty when there is none.
 */
export async function valuablePlayerIds(db: Db, leagueId: string): Promise<Map<string, string>> {
  // The one field, picked in the database: every pass ran this, and the whole plan is about 100 KB (audit, Dec 1 2026).
  const rows = await db.select({ valuable: sql<unknown>`${snapshots.payload} -> 'valuable'` }).from(snapshots).where(and(eq(snapshots.kind, "plan"), eq(snapshots.leagueId, leagueId))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const raw = rows[0]?.valuable;
  const valuable = (typeof raw === "string" ? JSON.parse(raw) : raw) as Array<{ id: string; name: string; reason: string }> | null | undefined;
  return new Map((Array.isArray(valuable) ? valuable : []).map((v) => [v.id, `${v.name}: ${v.reason}`]));
}

/** Sending a trade (a proposal, or accepting an offer) always needs Kyle's own approval, whatever the ladder says. */
function sendsATrade(a: Action): boolean {
  if (a.type === "trade_propose") return true;
  return a.type === "trade_respond" && (a.payload as TradePayload).decision === "accept";
}

export interface ExecuteInput {
  leagueId: string;
  ref: YahooLeagueRef;
  season: number;
  ruleset: Ruleset;
  index: PlayerIndex;
  now?: Date;
  actor?: string;
  /** The week the executor is running in: a submitted row from an earlier week is expired, never posted. */
  currentWeek?: number;
  /** Called before each move touches the platform (the executor renews its lease here); a throw stops the run first. */
  beforeMove?: () => Promise<void>;
  /** Called again right before each save is sent (the executor renews its lease); a throw stops the run, nothing sent. */
  beforePost?: () => Promise<void>;
  /** Called before a ledger write that ends a move without touching the platform (expired, over the hold limit). */
  beforeWrite?: () => Promise<void>;
  /** Filled as the moves run (a fresh one when absent), so a caller still has the results when the run stops early. */
  report?: ExecuteReport;
  /**
   * Tests only: which writes count as verified on a real page. The executors never pass it, so the table in
   * `verified.ts` decides (audit R-07, H-10, H-20).
   */
  realPageVerified?: RealPageVerified;
}

/**
 * confirmed: the re-read shows it. failed: refused before posting, or posted and not confirmed (the note then starts
 * with "posted"). skipped: not run (blocked, paused, finished elsewhere). held: Yahoo would not show a page the move
 * needs; nothing posted, still approved for the next pass.
 */
export type ExecuteOutcome = "confirmed" | "failed" | "skipped" | "held";

export interface ExecuteReport {
  considered: number;
  results: Array<{ actionId: string; type: ActionType; outcome: ExecuteOutcome; note: string }>;
}

/** The pass reached its `deadline` before a move or a save: the moves not yet run stay approved for the next pass. */
export class OutOfTimeError extends Error {
  constructor() {
    super("the pass ran out of time before its next move; the moves not yet run stay approved");
    this.name = "OutOfTimeError";
  }
}

/** A held move is tried again no sooner than this after its last hold (on either executor). */
export const HOLD_RETRY_MS = 10 * 60_000;
/**
 * A held move fails, with nothing posted, once it has been held HOLD_MIN_TRIES times over at least HOLD_LIMIT_MS: Yahoo
 * has refused the pages it needs for an hour, so it is no longer the move Kyle approved for that moment (and the retries
 * cost Browserless units). Counting tries as well as time means a move held once and then blocked for hours by
 * something else (an exception, a pause) is tried again like any approved move, not failed untried.
 */
export const HOLD_LIMIT_MS = 60 * 60_000;
export const HOLD_MIN_TRIES = 3;

/**
 * Where a held move stands (its `held` ledger notes): how many holds, when it may be tried again, whether it is over
 * the limit. `now` is the database's clock (the notes' own), unless a test passes one.
 */
export async function holdState(db: Db, actionId: string, now?: Date): Promise<{ holds: number; lastNote?: string; lastHoldAt?: Date; retryAt?: Date; overLimit: boolean }> {
  const holds = (await history(db, actionId)).filter((e) => (e.data as { held?: unknown } | null)?.held === true);
  if (!holds.length) return { holds: 0, overLimit: false };
  const at = now ?? (await databaseNow(db));
  const last = holds[holds.length - 1]!;
  const retryAt = new Date(last.at.getTime() + HOLD_RETRY_MS);
  const overLimit = holds.length >= HOLD_MIN_TRIES && at.getTime() - holds[0]!.at.getTime() >= HOLD_LIMIT_MS;
  return { holds: holds.length, lastNote: last.note ?? undefined, lastHoldAt: last.at, retryAt: retryAt > at ? retryAt : undefined, overLimit };
}

/** Errors that stop the whole pass, with every move not yet run still approved; any other error before a save holds one move. */
function stopsThePass(e: unknown): boolean {
  return e instanceof LoginRequiredError || e instanceof ProviderUnavailableError || e instanceof LeaseLostError || e instanceof OutOfTimeError;
}

/** A row's season and week from its period key ("2026-w12"). */
function seasonWeekOf(periodKey: string): { season: number; week: number } | undefined {
  const m = periodKey.match(/^(\d{4})-w(\d{2})$/);
  return m ? { season: Number(m[1]), week: Number(m[2]) } : undefined;
}

export async function executeSubmitted(db: Db, browser: YahooBrowser, input: ExecuteInput): Promise<ExecuteReport> {
  const now = input.now ?? new Date();
  /** The pass's clock as time goes by (`now` when the pass began, plus the time since). */
  const started = Date.now();
  const clockNow = () => new Date(now.getTime() + (Date.now() - started));
  const actor = input.actor ?? "executor:yahoo";
  const report: ExecuteReport = input.report ?? { considered: 0, results: [] };
  /** Exceptions this pass raised about one row (a guardrail): they stop that row, not the rest of this pass. */
  const guardrails = new Set<string>();
  const verified = input.realPageVerified ?? REAL_PAGE_VERIFIED;
  const [league] = await db.select().from(leagues).where(eq(leagues.id, input.leagueId));
  if (!league) throw new Error(`League ${input.leagueId} is not in the database`);
  // The levels in force: after the league's first confirmed lineup save, its after-first-save block applies.
  const { settings } = await settingsInForce(db, input.leagueId, (league.settings ?? {}) as LeagueSettings);
  const valuable = await valuablePlayerIds(db, input.leagueId);
  const blocking = await openExceptions(db, input.leagueId);
  const submittedRows = await db.select().from(actions).where(and(eq(actions.leagueId, input.leagueId), eq(actions.status, "submitted"))).orderBy(actions.createdAt);
  // When each move was approved (its latest step to `submitted`; the row's creation when the history has none). Only a
  // real step counts: a note written on a submitted row (a hold, a trade's sending mark) stays `submitted -> submitted`
  // and is no approval, or an older held lineup would look newer than the one Kyle approved after it (audit BUG-160).
  const approvedAt = new Map(
    await Promise.all(submittedRows.map(async (a) => [a.id, (await history(db, a.id)).filter((e) => e.toStatus === "submitted" && e.fromStatus !== "submitted").at(-1)?.at ?? a.createdAt] as const)),
  );
  const approvalTime = (a: Action) => approvedAt.get(a.id)!.getTime();
  const rows = [...submittedRows].sort((a, b) => approvalTime(a) - approvalTime(b) || a.createdAt.getTime() - b.createdAt.getTime());
  // Moves never held go first (in approval order), then held ones: a move Yahoo keeps refusing never stands in front of
  // a fresh one (a lineup behind two stuck pickups would otherwise wait out their hour).
  const clock = input.now ?? (await databaseNow(db));
  const holds = new Map(await Promise.all(rows.map(async (a) => [a.id, await holdState(db, a.id, clock)] as const)));
  const queue = [...rows.filter((a) => !holds.get(a.id)!.holds), ...rows.filter((a) => holds.get(a.id)!.holds)];
  /**
   * Whether a row passes the checks that would close it unsent in this pass (the ladder, its approval's expiry, Kyle's own
   * Approve where its level needs it, the hold limit): a row that fails one is never the lineup that replaces an older one.
   */
  const wouldRun = async (b: Action): Promise<boolean> => {
    const lvl = settings.automation?.[b.type];
    if (executionPolicy(lvl) === "never") return false;
    if (b.approvalExpiresAt && b.approvalExpiresAt < now) return false;
    if (executionPolicy(lvl) === "after-approval" && !(await approvedByKyle(db, b.id))) return false;
    return !holds.get(b.id)!.overLimit;
  };
  /** Moves held in a row this pass: after two, Yahoo is refusing pages generally and the rest wait for the next pass. */
  let heldInARow = 0;
  for (const a of queue) {
    report.considered++;
    const skip = (note: string) => report.results.push({ actionId: a.id, type: a.type, outcome: "skipped", note });
    if (blocking.length) {
      skip(`open exception(s) block automation: ${blocking.map((e) => e.kind).join(", ")}`);
      continue;
    }
    if (await isPaused(db, input.leagueId, a.type)) {
      skip("paused");
      continue;
    }
    // A guardrail stop (audit BUG-014): the move is not made, so its row ends `failed` with the reason (nothing posted;
    // the outcome push says "an approved move was not made") and the exception only informs (`blocks: false`). It used to
    // leave the row `submitted` behind a blocking exception, so every later pass raised it again and held the league.
    const stop = async (kind: string, message: string, reason: string) => {
      await input.beforeWrite?.();
      guardrails.add((await raiseException(db, { leagueId: input.leagueId, actionId: a.id, kind, message, blocks: false })).id);
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note: `not run: ${reason}; nothing was posted` });
      report.results.push({ actionId: a.id, type: a.type, outcome: r.ok ? "failed" : "skipped", note: r.ok ? reason : `${reason} (the row could not be closed: ${r.reason})` });
    };
    const level = settings.automation?.[a.type];
    if (executionPolicy(level) === "never") {
      await stop("ladder", `${a.type} was approved in the ledger but the league's automation level for it is ${level ?? "unset"}, so it was not made (marked failed). Raise the level and approve it again, or make it on Yahoo by hand.`, "ladder forbids execution at this automation level");
      continue;
    }
    // A row from an earlier season is over whatever its week (audit BUG-056 of Dec 27 2026: week 12 of 2026 against week 3
    // of 2027 compared 12 < 3 and ran as week 12 of the new season); in this season, an earlier week is over.
    const row = seasonWeekOf(a.periodKey);
    const pastSeason = !!row && row.season < input.season;
    if (row && (pastSeason || (input.currentWeek !== undefined && row.season === input.season && row.week < input.currentWeek))) {
      await input.beforeWrite?.();
      const over = pastSeason ? `the ${row.season} season is over` : `week ${row.week} is over`;
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "expired", actor, note: pastSeason ? `approved for ${a.periodKey}, the executor is in the ${input.season} season: not run` : `approved for week ${row.week}, the executor is in week ${input.currentWeek}: not run` });
      report.results.push({ actionId: a.id, type: a.type, outcome: "skipped", note: r.ok ? `expired: ${over}` : `stale ${a.periodKey}, could not expire (${r.reason})` });
      continue;
    }
    // An approved lineup with a newer approved one for the same week (the Sunday plan, then a T-90 run, both approved
    // while no executor was on; or one held while the next was approved): the newest approval is the lineup wanted now,
    // whoever approved it, so the older one is closed unsent. Each lineup is saved as its own plan's changes on top of
    // Yahoo's lineup, so running both would keep the older plan's changes as if Kyle had made them (audit BUG-001).
    // Only a newer lineup this pass would run (now, or after its hold wait) replaces it: one the checks below close unsent
    // (its approval expired, its level needs Kyle's own Approve, held over the limit) leaves the older one to run
    // (audit BUG-191).
    let newer: Action | undefined;
    if (a.type === "set_lineup") {
      const later = rows.filter((b) => b.id !== a.id && b.type === "set_lineup" && b.periodKey === a.periodKey && (approvalTime(b) > approvalTime(a) || (approvalTime(b) === approvalTime(a) && b.createdAt > a.createdAt)));
      for (const b of later.reverse()) {
        if (await wouldRun(b)) {
          newer = b;
          break;
        }
      }
    }
    if (newer) {
      await input.beforeWrite?.();
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "expired", actor, note: `superseded by a newer approved lineup for the week (${newer.id}): not run` });
      report.results.push({ actionId: a.id, type: a.type, outcome: "skipped", note: r.ok ? `superseded by ${newer.id}` : `superseded by ${newer.id}, could not expire (${r.reason})` });
      continue;
    }
    if (a.approvalExpiresAt && a.approvalExpiresAt < now) {
      await input.beforeWrite?.();
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note: `approval expired at ${pacificStamp(a.approvalExpiresAt)} before execution` });
      report.results.push({ actionId: a.id, type: a.type, outcome: r.ok ? "failed" : "skipped", note: "approval expired before execution" });
      continue;
    }
    const drop = (a.payload as { drop?: unknown }).drop;
    if (typeof drop === "string" && settings.protectedPlayerIds?.includes(drop)) {
      await stop("protected-player", `${a.type} would drop protected player ${drop}; the system never drops a protected player, so it was not made (marked failed).`, "would drop a protected player");
      continue;
    }
    if (typeof drop === "string" && valuable.has(drop) && !(await approvedByKyle(db, a.id))) {
      await stop("approval-required", `${a.type} would drop a valuable player (${valuable.get(drop)}) without Kyle's own approval; dropping a valuable player always needs it, so it was not made (marked failed). Approve the next alert of it, or make it on Yahoo by hand.`, "dropping a valuable player needs Kyle's own approval");
      continue;
    }
    const give = (a.payload as { give?: unknown }).give;
    const protectedGive = Array.isArray(give) ? give.filter((id): id is string => typeof id === "string" && !!settings.protectedPlayerIds?.includes(id)) : [];
    if (protectedGive.length && sendsATrade(a)) {
      await stop("protected-player", `${a.type} would trade away protected player ${protectedGive.join(", ")}; the system never offers a protected player, so it was not made (marked failed).`, "would trade away a protected player");
      continue;
    }
    if (sendsATrade(a) && !(await approvedByKyle(db, a.id))) {
      await stop("approval-required", `${a.type} reached the queue without Kyle's own approval; sending a trade always needs it, so it was not made (marked failed). Approve the next alert of it, or make it on Yahoo by hand.`, "a trade is only sent after Kyle's own approval");
      continue;
    }
    // A type the ladder puts behind Approve runs only on Kyle's own Approve: a row the planner submitted itself while the
    // level was `auto` waits for his tap once the level is lowered (audit BUG-044), as a trade always does.
    if (executionPolicy(level) === "after-approval" && !(await approvedByKyle(db, a.id))) {
      await stop("approval-required", `${a.type} reached the queue without Kyle's own Approve (submitted automatically while its level was auto); its level is now ${level}, which needs his Approve, so it was not made (marked failed). Approve the next alert of it, or make it on Yahoo by hand.`, `level ${level} needs Kyle's own approval; this move was not approved by him`);
      continue;
    }
    if (!EXECUTABLE_TYPES.has(a.type)) {
      await stop("unsupported-action", `The Yahoo executor cannot run ${a.type} yet, so it was not made (marked failed); make it on Yahoo by hand.`, `${a.type} is not executable yet`);
      continue;
    }
    // A kind whose pages have only met HTML written by hand is never posted, whatever the ladder says (audit H-10).
    if (!verified.kinds.has(a.type)) {
      await stop("not-verified", `${a.type} was approved, but the Yahoo pages it posts to were never checked on a real page (no capture in real-page.test.ts), so it was not made (marked failed); make it on Yahoo by hand.`, `${a.type} is ${NOT_VERIFIED_REASON}`);
      continue;
    }
    const week = row?.week;
    if (week === undefined) {
      skip(`period ${a.periodKey} has no week`);
      continue;
    }
    const held = holds.get(a.id)!;
    if (held.overLimit) {
      await input.beforeWrite?.();
      const note = `held for over an hour: Yahoo would not show a page this move needs (${held.holds} tries; last: ${held.lastNote ?? "?"}). Nothing was posted; make it on Yahoo by hand if you still want it.`.slice(0, 2000);
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note });
      report.results.push({ actionId: a.id, type: a.type, outcome: r.ok ? "failed" : "skipped", note });
      continue;
    }
    if (held.retryAt) {
      skip(`held (Yahoo would not show a page it needs); next try after ${pacificStamp(held.retryAt)}`);
      continue;
    }
    if (heldInARow >= 2) {
      skip("not tried: Yahoo would not show pages to the last two moves; the next pass tries again");
      continue;
    }
    // Just before the platform is touched: the row must still be approved and nothing may have blocked automation since
    // the queue was read (another executor's result, or this pass's own unverified write; not a guardrail raised for
    // another row, which only stops that row in this pass, as before). Checked before the hook (so a move finished
    // elsewhere costs no fresh connection), again after it (the hook can wait on the network), and once more right
    // before the save is sent (the move's page loads can take a while).
    const whyNot = async (): Promise<string | undefined> => {
      const [fresh] = await db.select({ status: actions.status }).from(actions).where(eq(actions.id, a.id));
      if (fresh?.status !== "submitted") return `no longer approved (now ${fresh?.status ?? "missing"}); not run`;
      const blockedNow = (await openExceptions(db, input.leagueId)).filter((e) => !guardrails.has(e.id));
      if (blockedNow.length) return `open exception(s) block automation: ${blockedNow.map((e) => e.kind).join(", ")}`;
      // A pause, a lowered level or an approval that ran out since the pass read them (audit BUG-192): the move stays
      // approved and the next pass closes it with the reason (or runs it once the pause is lifted).
      if (await isPaused(db, input.leagueId, a.type)) return "paused";
      const levelNow = (await settingsInForce(db, input.leagueId)).settings.automation?.[a.type];
      if (executionPolicy(levelNow) === "never") return `the automation level for ${a.type} is now ${levelNow ?? "unset"}; not run`;
      if (executionPolicy(levelNow) === "after-approval" && !(await approvedByKyle(db, a.id))) return `the level for ${a.type} is now ${levelNow}, which needs Kyle's own Approve; not run`;
      if (a.approvalExpiresAt && a.approvalExpiresAt < clockNow()) return `approval expired at ${pacificStamp(a.approvalExpiresAt)} before the save; not run`;
      return undefined;
    };
    const stillToRun = async (): Promise<boolean> => {
      const why = await whyNot();
      if (why) skip(why);
      return !why;
    };
    if (!(await stillToRun())) continue;
    await input.beforeMove?.();
    if (!(await stillToRun())) continue;
    const beforePost = async () => {
      await input.beforePost?.();
      const why = await whyNot();
      if (why) throw new NotRunError(why);
    };
    // Whether this move sent anything: every error from a save counts, except a NotPostedError (it never left).
    const sent = { any: false };
    const moveBrowser: YahooBrowser = {
      get: (u) => browser.get(u),
      post: async (u, b) => {
        try {
          const r = await browser.post(u, b);
          sent.any = true;
          return r;
        } catch (e) {
          if (!(e instanceof NotPostedError)) sent.any = true;
          throw e;
        }
      },
    };
    let outcome: { outcome: ExecuteOutcome; note: string };
    try {
      outcome = a.type === "set_lineup"
        ? await runOne(db, moveBrowser, input, a, week, actor, beforePost)
        : a.type === "trade_propose" || a.type === "trade_respond"
          ? await runTrade(db, moveBrowser, input, a, week, actor, settings, beforePost)
          : await runTransaction(db, moveBrowser, input, a, week, actor, settings, beforePost, verified);
    } catch (e) {
      if (sent.any) {
        // The connectors catch what can go wrong after a save; this backs them up: a move that sent something is never
        // left approved for a second try. Failed, with an unverified-write, as any save the re-read could not confirm.
        const message = (e as Error).message;
        const note = `posted, then stopped on an unexpected error before the re-read confirmed it: ${message}`.slice(0, 2000);
        const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note });
        await raiseException(db, { leagueId: input.leagueId, actionId: a.id, kind: "unverified-write", message: `A ${a.type} was posted to Yahoo but stopped on an unexpected error before it was confirmed: ${message}. Check the team page before anything else runs.`.slice(0, 2000) });
        report.results.push({ actionId: a.id, type: a.type, outcome: r.ok ? "failed" : "skipped", note });
        heldInARow = 0;
        continue;
      }
      // Nothing was sent. A sign-in page, a browser that is gone, a lost lease or the deadline stops the whole pass; a
      // move finished or blocked elsewhere is skipped; anything else (a page Yahoo would not show, or an unexpected error
      // such as a parser meeting a page it does not know) holds this one move, bounded by the hold limit, and the moves
      // behind it still run.
      if (stopsThePass(e)) throw e;
      if (e instanceof NotRunError) {
        skip(e.message);
        continue;
      }
      const why = e instanceof PageUnavailableError ? e.message : `unexpected error before anything was saved: ${(e as Error).message}`;
      await recordNote(db, { actionId: a.id, status: "submitted", actor, note: `held: ${why}`.slice(0, 2000), data: { held: true } });
      outcome = { outcome: "held", note: `nothing posted, still approved: ${why}`.slice(0, 2000) };
    }
    heldInARow = outcome.outcome === "held" ? heldInARow + 1 : 0;
    report.results.push({ actionId: a.id, type: a.type, ...outcome });
  }
  return report;
}

/** Thrown by a move's `beforePost` check when the row was finished elsewhere or automation was blocked meanwhile. */
class NotRunError extends Error {}

/** The note a trade row gets right before each send (`data: { sending: true }`; audit BUG-043). */
export const TRADE_SENDING_NOTE = "sending to Yahoo (if no outcome follows, the next pass confirms the trade from its first read before sending anything)";

async function runOne(db: Db, browser: YahooBrowser, input: ExecuteInput, a: Action, week: number, actor: string, beforePost: () => Promise<void>): Promise<{ outcome: "confirmed" | "failed" | "skipped"; note: string }> {
  const payload = a.payload as { lineup?: SlotAssignment[] };
  if (!Array.isArray(payload.lineup)) {
    const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note: "payload has no lineup" });
    return { outcome: r.ok ? "failed" : "skipped", note: "payload has no lineup" };
  }
  // A planner row carries out only its own changes, on top of Yahoo's lineup now (Kyle's edits since the plan's read
  // stay); a row with no plan behind it (Kyle's own lineup from the site) saves the whole lineup.
  const base = await planBase(db, a);
  const result = await setLineup(browser, { ref: input.ref, leagueId: input.leagueId, period: { season: input.season, week }, ruleset: input.ruleset, index: input.index, lineup: payload.lineup, base, beforePost });
  if (result.outcome === "confirmed") {
    const kept = result.kept?.length ? describeOwnEdits(result.kept, (id) => result.names?.[id] ?? id).replace(/^ Your own changes/, " Kept your own changes") : "";
    const note = (result.posted ? `saved and re-read: ${result.moves.map((m) => `${m.key} ${m.from}->${m.to}`).join(", ")}` : "already set on Yahoo (re-read matched, nothing posted)") + kept;
    // The lineup Yahoo showed when it confirmed this save (`after`): the next lineup of the week built on an older read is
    // merged against it (planBase; audit BUG-181).
    // `changed`: the players this row itself set out to move (its payload against its own base), so the next row
    // takes only those from `after` and still sees Kyle's own edits as his (audit, Dec 1 2026). Absent for his own
    // whole-lineup save, which is the base as a whole.
    const baseSlot = base ? new Map(base.map((x) => [x.playerId, normalizeSlot(x.slot)])) : undefined;
    const changed = baseSlot ? payload.lineup.filter((x) => baseSlot.get(x.playerId) !== normalizeSlot(x.slot)).map((x) => x.playerId) : undefined;
    const platformRef = `${result.url} @ ${result.verifiedAt.toISOString()}`;
    const r = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor, note, platformRef, data: { after: result.after, ...(changed ? { changed } : {}) } });
    if (r.ok) return { outcome: "confirmed", note };
    // The row ended while the save was under way and Yahoo took it (audit B-06): the ledger says so, on the ended row.
    if (result.posted) await reportWriteAfterEnd(db, { leagueId: input.leagueId, actionId: a.id, actor, note: `A lineup was saved on Yahoo although its row had ended while it was being saved (${r.reason === "status-mismatch" ? r.current : r.reason}): ${note}. Set it back on Yahoo if you did not want it.`, platformRef }).catch(() => undefined);
    return { outcome: "skipped", note: `Yahoo shows the lineup, but the ledger row was no longer submitted (${r.reason})` };
  }
  const note = failureNote(result);
  const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note });
  if (result.posted) {
    await raiseException(db, { leagueId: input.leagueId, actionId: a.id, kind: "unverified-write", message: `A lineup save was posted to Yahoo but the re-read did not confirm it: ${result.reason}. Check the team page before anything else runs.` });
  }
  return { outcome: r.ok ? "failed" : "skipped", note };
}

const isLineup = (x: unknown): x is SlotAssignment[] => Array.isArray(x) && x.length > 0 && x.every((y) => typeof y?.playerId === "string" && typeof y?.slot === "string");

/**
 * The lineup a planner row was built from: its plan snapshot's `previousLineup` (the roster read the plan saw), found
 * through the row's provenance. Undefined for a row without a plan behind it.
 *
 * Unless an executor saved another lineup of the same week after that read (audit BUG-090): two alerts from plans on
 * one read both stay approvable, and with the PC's 15-second wake the first Approve is saved before the second tap.
 * Merged against its own (older) read, the second row took the first save for Kyle's own edits and kept it, so the
 * newest approval lost. Its base is then the lineup Yahoo showed when the newest such save was confirmed (the re-read
 * stored on its confirming event): only Kyle's real edits since are kept. Not that save's payload (audit BUG-181): the
 * save was itself merged, so its payload is not Yahoo's lineup after it (a player missing from it would read as moved on
 * Yahoo and refuse the whole save). A save confirmed without a stored re-read (Kyle's own move, confirmed by a roster
 * import, or one from before Nov 2026) is no base: the plan's own read stands.
 */
export async function planBase(db: Db, a: Pick<Action, "provenance"> & Partial<Pick<Action, "id" | "leagueId" | "periodKey">>): Promise<SlotAssignment[] | undefined> {
  const ids = a.provenance?.snapshotIds ?? [];
  if (!ids.length) return undefined;
  const rows = await db.select({ kind: snapshots.kind, payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(inArray(snapshots.id, ids));
  for (const r of rows) {
    if (r.kind !== "plan") continue;
    const payload = r.payload as { previousLineup?: unknown; rosterReadAt?: unknown } | null;
    const prev = payload?.previousLineup;
    if (!isLineup(prev)) continue;
    if (!a.id || !a.leagueId || !a.periodKey) return prev;
    // The plan's roster read (recorded since Nov 2026); older snapshots fall back to the plan's own time.
    const readAt = typeof payload?.rosterReadAt === "string" && !Number.isNaN(Date.parse(payload.rosterReadAt)) ? new Date(payload.rosterReadAt) : r.fetchedAt;
    const saves = await db
      .select({ id: actions.id, data: actionEvents.data, at: actionEvents.at })
      .from(actionEvents)
      .innerJoin(actions, eq(actionEvents.actionId, actions.id))
      .where(and(eq(actions.leagueId, a.leagueId), eq(actions.type, "set_lineup"), eq(actions.periodKey, a.periodKey), eq(actionEvents.toStatus, "confirmed"), gt(actionEvents.at, readAt)))
      .orderBy(desc(actionEvents.at));
    const reread = (x: { data: unknown }) => (x.data as { after?: unknown } | null)?.after;
    const newer = saves.find((x) => x.id !== a.id && isLineup(reread(x)));
    if (!newer) return prev;
    const after = reread(newer) as SlotAssignment[];
    // The earlier save's own changes only, laid over this plan's read: everything else in `after` that differs from the
    // read is Kyle's own edit on Yahoo, and taking `after` whole made this row put his players back without a word
    // (audit, Dec 1 2026). A save with no `changed` list (his own lineup from the site, or one from before this) is the
    // base as a whole, as before.
    const changed = (newer.data as { changed?: unknown } | null)?.changed;
    if (!Array.isArray(changed) || !changed.every((c) => typeof c === "string")) return after;
    const moved = new Set(changed as string[]);
    const afterSlot = new Map(after.map((x) => [x.playerId, x.slot]));
    return prev.map((x) => (moved.has(x.playerId) && afterSlot.has(x.playerId) ? { slot: afterSlot.get(x.playerId)!, playerId: x.playerId } : x));
  }
  return undefined;
}

async function runTransaction(db: Db, browser: YahooBrowser, input: ExecuteInput, a: Action, week: number, actor: string, settings: LeagueSettings, beforePost: () => Promise<void>, verified: RealPageVerified): Promise<{ outcome: "confirmed" | "failed" | "skipped"; note: string }> {
  const payload = a.payload as { add?: string | null; drop?: string | null; slot?: string };
  const kind = a.type as TransactionKind;
  // The planner's expected gain says what the move is for: a stream (this week only) is never filed as a claim.
  const expected = (a.explanation as { expected?: { gainThisWeek?: number; gainRos?: number } } | null)?.expected;
  const thisWeekOnly = expected?.gainThisWeek !== undefined && expected.gainRos === undefined;
  // The claims our other moves filed within the waiver period, read once (audit H-11). The players they claimed: a
  // claim Yahoo shows pending for one of them is that move's, so it never confirms this row as already placed (audit
  // BUG-043). Their drops: dropping one of those players now would void that claim.
  const otherClaims = await recentClaims(db, input.leagueId, a.id);
  const claimedByOtherMoves = otherClaims.map((p) => p.add).filter((id): id is string => !!id);
  const pendingClaimDrops = otherClaims.filter((p): p is { add: string; drop: string } => !!p.add && !!p.drop);
  const result = await addDrop(browser, {
    ref: input.ref, leagueId: input.leagueId, period: { season: input.season, week }, ruleset: input.ruleset, index: input.index,
    kind, add: payload.add ?? undefined, drop: payload.drop ?? undefined, protectedPlayerIds: settings.protectedPlayerIds,
    claimIfOnWaivers: !thisWeekOnly, pendingClaimDrops, claimedByOtherMoves, beforePost, trustPendingClaims: verified.pendingClaims,
    // A drop alone: the size of my roster at the latest import, so a page cut short never reads as "already dropped".
    ...(kind === "drop" ? { expectedRosterSize: (await latestImport(db, input.leagueId))?.rosters[String(input.ref.team)]?.length } : {}),
  });
  if (result.outcome === "confirmed") {
    // Not posted: the first read already showed the move (an earlier save of it cut off before its ledger write, or made
    // by hand). Confirmed from that read; "nothing posted" in the note is what the push reads (audit BUG-043).
    const already = result.posted ? "" : "; already on Yahoo before any save (an earlier save of this move, or made by hand), nothing posted";
    // A claim already pending for the player (nothing posted): which player it drops is not on the page, so this row's
    // drop is never named as its own (audit BUG-190).
    const note = result.claim && result.alreadyPending
      ? `${WAIVER_CLAIM_NOTE} for ${result.added}: a claim for him is already pending on Yahoo (an earlier save of this move, or made by hand); its drop was not checked${payload.drop ? ` (this move would drop ${payload.drop})` : ""}; pending until Yahoo runs waivers; nothing posted`
      : result.claim
        ? `${WAIVER_CLAIM_NOTE} for ${result.added}${result.dropped ? ` (dropping ${result.dropped})` : ""}; pending until Yahoo runs waivers${already}`
        : `${result.added ? `added ${result.added}` : ""}${result.added && result.dropped ? ", " : ""}${result.dropped ? `dropped ${result.dropped}` : ""}${already || "; re-read shows it"}`;
    // A stream says where the added player starts (audit BUG-030): Kyle approved "add X, start him at K", and Yahoo puts
    // an added player on the bench, so the slot would score nothing. Only after an add Yahoo shows (never a claim).
    // The add is confirmed first, from its own re-read (audit BUG-091: a stopping error in the start step used to fail a
    // confirmed add with a blocking unverified-write); the start's outcome is a note on the confirmed row.
    const r = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor, note: note.slice(0, 2000), platformRef: `${result.url} @ ${result.verifiedAt.toISOString()}` });
    // The start is a lineup save, so it passes what a lineup row passes (audit B-35): no pause on `set_lineup`, and a
    // `set_lineup` level that lets an executor save (behind Approve, Kyle's own tap on this row is the approval: the
    // card he approved said "add X, start him at K"). Otherwise the add stands and he is left on the bench, with a note.
    const startBlocked = async (): Promise<string | undefined> => {
      if (await isPaused(db, input.leagueId, "set_lineup")) return "lineups are paused";
      const lineupLevel = (await settingsInForce(db, input.leagueId)).settings.automation?.set_lineup;
      if (executionPolicy(lineupLevel) === "never") return `the automation level for lineups is ${lineupLevel ?? "unset"}`;
      if (executionPolicy(lineupLevel) === "after-approval" && !(await approvedByKyle(db, a.id))) return `the level for lineups is ${lineupLevel}, which needs Kyle's own Approve`;
      return undefined;
    };
    // The start's own check before its save: the lease and the deadline as for any save, the row still confirmed, and
    // the lineup checks again (a pause set while the page loaded).
    const startBeforePost = async () => {
      await input.beforePost?.();
      const [fresh] = await db.select({ status: actions.status }).from(actions).where(eq(actions.id, a.id));
      if (fresh?.status !== "confirmed") throw new NotRunError(`the add's row is now ${fresh?.status ?? "missing"}`);
      const why = await startBlocked();
      if (why) throw new NotRunError(why);
    };
    const wantsStart = r.ok && !result.claim && payload.add && payload.slot;
    const blockedStart = wantsStart ? await startBlocked() : undefined;
    const started: { note: string; unverified?: boolean } | undefined = !wantsStart ? undefined : blockedStart ? { note: `not started at ${payload.slot}: ${blockedStart}; nothing was saved` } : await startAdded(browser, input, week, payload.add!, payload.slot!, startBeforePost);
    const fullNote = `${note}${started ? `; ${started.note}` : ""}`.slice(0, 2000);
    if (started) await recordNote(db, { actionId: a.id, status: "confirmed", actor, note: started.note.slice(0, 2000) }).catch(() => undefined);
    if (started?.unverified) {
      await raiseException(db, { leagueId: input.leagueId, actionId: a.id, kind: "unverified-write", message: `After the ${a.type}, starting the added player at ${payload.slot} was posted but the re-read did not confirm it: ${started.note}. Check the team page before anything else runs.`.slice(0, 2000) });
    }
    if (r.ok) return { outcome: "confirmed", note: fullNote };
    // The row ended while the save was under way and Yahoo took it (audit B-06): the ledger says so, on the ended row.
    if (result.posted) await reportWriteAfterEnd(db, { leagueId: input.leagueId, actionId: a.id, actor, note: `A ${a.type} went through on Yahoo although its row had ended while it was being sent (${r.reason === "status-mismatch" ? r.current : r.reason}): ${note}. Undo it on Yahoo if you did not want it.`, platformRef: `${result.url} @ ${result.verifiedAt.toISOString()}` }).catch(() => undefined);
    return { outcome: "skipped", note: `Yahoo shows the transaction, but the ledger row was no longer submitted (${r.reason})` };
  }
  const note = failureNote(result);
  const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note });
  if (result.posted) {
    await raiseException(db, { leagueId: input.leagueId, actionId: a.id, kind: "unverified-write", message: `A ${a.type} was posted to Yahoo but the re-read did not confirm it: ${result.reason}. Check the team page before anything else runs.` });
  }
  return { outcome: r.ok ? "failed" : "skipped", note };
}

/**
 * Move a just-added player from the bench into the slot his stream was for: the page's lineup as it is now with that
 * one change, saved through `setLineup` with the page as its base (so nothing else moves, and a locked player or a slot
 * still taken saves nothing). Never throws for a failed start: the add stands either way, and the note says what happened.
 */
async function startAdded(browser: YahooBrowser, input: ExecuteInput, week: number, playerId: string, slot: string, beforePost: () => Promise<void>): Promise<{ note: string; unverified?: boolean }> {
  const period = { season: input.season, week };
  try {
    const page = await fetchTeamPage(browser, teamPageUrl(input.ref, input.ref.team, week));
    const current = rosterFromTeamPage({ leagueId: input.leagueId, period, rows: parseTeamPage(page.html).rows, ruleset: input.ruleset, index: input.index }).lineup;
    if (!current.some((x) => x.playerId === playerId)) return { note: `not started at ${slot}: the re-read does not list him` };
    if (normalizeSlot(current.find((x) => x.playerId === playerId)!.slot) === normalizeSlot(slot)) return { note: `already at ${slot}` };
    const wanted = current.map((x) => (x.playerId === playerId ? { slot, playerId } : x));
    const r = await setLineup(browser, { ref: input.ref, leagueId: input.leagueId, period, ruleset: input.ruleset, index: input.index, lineup: wanted, base: current, beforePost });
    if (r.outcome === "confirmed") return { note: `started at ${slot} (saved and re-read)` };
    return { note: `not started at ${slot}: ${r.reason}`, unverified: r.posted };
  } catch (e) {
    // Never thrown on (audit BUG-091): the add is already confirmed. A sign-in page, a lost lease or the deadline stops
    // the pass at the next move; here it only means he was not started.
    return { note: `not started at ${slot}: ${(e as Error).message}` };
  }
}

/** A failed move's ledger note; it starts with "posted" exactly when something was sent to Yahoo. */
function failureNote(result: { posted: boolean; reason: string; detail?: unknown }): string {
  const reason = result.posted && /^posted\b/.test(result.reason) ? result.reason : `${result.posted ? "posted, " : ""}${result.reason}`;
  return `${reason}${result.detail ? ` ${JSON.stringify(result.detail)}` : ""}`.slice(0, 2000);
}

/** The claims this system placed within the waiver period (other rows than `except`): the payload of each. */
async function recentClaims(db: Db, leagueId: string, except: string): Promise<Array<{ add?: string | null; drop?: string | null }>> {
  const since = new Date(Date.now() - WAIVER_CLAIM_SETTLE_MS);
  const rows = await db
    .select({ id: actions.id, payload: actions.payload, note: actionEvents.note })
    .from(actionEvents)
    .innerJoin(actions, eq(actionEvents.actionId, actions.id))
    .where(and(eq(actions.leagueId, leagueId), eq(actionEvents.toStatus, "confirmed"), gte(actionEvents.at, since)));
  return rows.filter((r) => r.id !== except && isWaiverClaimNote(r.note)).map((r) => r.payload as { add?: string | null; drop?: string | null });
}

async function runTrade(db: Db, browser: YahooBrowser, input: ExecuteInput, a: Action, week: number, actor: string, settings: LeagueSettings, beforePost: () => Promise<void>): Promise<{ outcome: "confirmed" | "failed" | "skipped"; note: string }> {
  const payload = a.payload as Partial<TradePayload>;
  const bad = typeof payload.team !== "number" || !Array.isArray(payload.give) || !Array.isArray(payload.get)
    ? "payload needs team, give and get"
    : a.type === "trade_respond" && payload.decision !== "accept" && payload.decision !== "reject"
      ? "payload needs a decision of accept or reject"
      : undefined;
  if (bad) {
    const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note: bad });
    return { outcome: r.ok ? "failed" : "skipped", note: bad };
  }
  const sides = { team: payload.team!, give: payload.give!, get: payload.get! };
  // A trade row is marked right before each send (audit BUG-043). A mark with no outcome after it is a send whose run
  // ended before its ledger write (the PC slept or was killed after the post): the connector then judges its first read
  // as that send's re-read, so a trade that went through is confirmed instead of failed, and never sent twice.
  // The latest mark counts: a send that provably never left clears it (`sending: false`, audit BUG-088).
  const lastMark = (await history(db, a.id)).map((e) => (e.data as { sending?: unknown } | null)?.sending).filter((x): x is boolean => typeof x === "boolean").at(-1);
  const earlierSend = lastMark === true;
  const markedBeforePost = async () => {
    await beforePost();
    if (!(await recordNote(db, { actionId: a.id, status: "submitted", actor, note: TRADE_SENDING_NOTE, data: { sending: true } }))) {
      throw new NotRunError("no longer approved; not run");
    }
  };
  const common = { ref: input.ref, leagueId: input.leagueId, period: { season: input.season, week }, ruleset: input.ruleset, index: input.index, protectedPlayerIds: settings.protectedPlayerIds, beforePost: markedBeforePost, earlierSend };
  let result;
  try {
    result = a.type === "trade_propose"
      ? await proposeTrade(browser, { ...common, ...sides, note: payload.note })
      : await respondTrade(browser, { ...common, ...sides, decision: payload.decision! });
  } catch (e) {
    // A save that never left (a stale form after the PC slept, a closed tab): the mark is cleared, so the next pass
    // sends as usual instead of judging its first read as this send's re-read (audit BUG-088).
    if (e instanceof NotPostedError) {
      await recordNote(db, { actionId: a.id, status: "submitted", actor, note: `the send did not leave (${e.message}); nothing was posted`, data: { sending: false } }).catch(() => undefined);
    }
    throw e;
  }
  if (result.outcome === "confirmed") {
    const what = result.what === "proposed" ? `proposal to team ${sides.team} (give ${sides.give.join(", ")}; get ${sides.get.join(", ")})` : `offer from team ${sides.team} ${result.what}`;
    const note = !result.posted
      ? `${what}${result.what === "proposed" ? " confirmed" : ""}: ${result.note ?? "already on Yahoo before any send; nothing posted"}`
      : result.what === "proposed"
        ? `proposal to team ${sides.team} sent (give ${sides.give.join(", ")}; get ${sides.get.join(", ")}); the re-read lists it as pending`
        : `${what}${result.rosterChanged ? "; the re-read already shows the new players" : result.note ? `; ${result.note}` : "; the re-read no longer lists it (a league review period may follow)"}`;
    const r = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor, note, platformRef: `${result.url} @ ${result.verifiedAt.toISOString()}` });
    if (r.ok) return { outcome: "confirmed", note };
    return { outcome: "skipped", note: `Yahoo shows the trade answer, but the ledger row was no longer submitted (${r.reason})` };
  }
  const note = failureNote(result);
  const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor, note });
  if (result.posted) {
    await raiseException(db, { leagueId: input.leagueId, actionId: a.id, kind: "unverified-write", message: `A ${a.type} was posted to Yahoo but the re-read did not confirm it: ${result.reason}. Check the team page before anything else runs.` });
  }
  return { outcome: r.ok ? "failed" : "skipped", note };
}
