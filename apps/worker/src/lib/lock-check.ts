/**
 * The lock check (Kyle, Oct 29 2026, after the Week 8 T-90's Approve never reached the ledger): 30 minutes before each
 * kickoff slot the T-90 ran for, the week's newest lineup row is looked at once more, and Kyle hears about it unless it
 * is saved: still waiting for his Approve (a fresh alert with Approve / Reject, the link good until the lock), approved
 * but not saved yet (the executor has not run it: whether the PC loop is on), or failed (make it by hand). A saved,
 * rejected or expired lineup, or a week without one, says nothing.
 *
 * Nov 22 2026 (Kyle: "Warn me right away", after his 9:30 AM Approve waited for a PC loop that had been off since the
 * night before and the 10:11 AM pass found the slot locked): the "still waiting" push says when the PC loop has not
 * run for EXECUTOR_STALE_MINUTES (an Approve saves nothing until it is back), and a second, final check 10 minutes
 * before the lock (`final`) pushes only a lineup that is still waiting or approved but not saved.
 */
import { idempotencyKey, periodKey } from "@fa/core";
import { type Db, actionByKey, history, snapshots } from "@fa/db";
import { and, desc, eq, gte } from "drizzle-orm";
import { executorLastPass } from "./auto";

export { LOCK_CHECK_LEAD_MINUTES as LOCK_CHECK_MINUTES, FINAL_LOCK_CHECK_LEAD_MINUTES as FINAL_LOCK_CHECK_MINUTES } from "./bookings";
/** The PC loop passes every few minutes (and within seconds of an Approve): this long without a pass, it is off. */
export const EXECUTOR_STALE_MINUTES = 20;

/**
 * The inbox row of one booked lock check (audit BUG-074): from its league, lock and whether it is the final check, so
 * the platform's second attempt (`maxAttempts: 2`) reuses the first's row instead of adding a second that rings too.
 */
export function lockCheckNoticeId(booking: { leagueId: string; lockAt: string; final?: boolean }): string {
  return `lock-check-${booking.leagueId}-${new Date(booking.lockAt).getTime()}-${booking.final ? "final" : "first"}`;
}

export type LockCheck =
  | { kind: "quiet"; actionId?: string; status?: string }
  | { kind: "no-plan" }
  | { kind: "awaiting"; actionId: string; summary: string; lastPass?: Date }
  | { kind: "approved-unsaved"; actionId: string; summary: string; lastPass?: Date }
  | { kind: "failed"; actionId: string; summary: string; note: string };

/**
 * The slot's lineup as the lock check sees it: the newest plan the T-90 recorded for the week since `since` (its
 * run's time, give or take), and that plan's lineup move's ledger row, found by its idempotency key (a later plan
 * proposing the same lineup reuses the row; its latest revision when the move was made again after an earlier row of it
 * ended). No plan since then: `no-plan` (the run did not happen). A plan without a
 * lineup move: quiet, the lineup on Yahoo is already the best one.
 */
export async function lineupAtLock(db: Db, input: { leagueId: string; season: number; week: number; since: Date }): Promise<LockCheck> {
  const period = { season: input.season, week: input.week };
  const [plan] = await db
    .select({ payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, input.leagueId), eq(snapshots.kind, "plan"), eq(snapshots.periodKey, periodKey(period)), gte(snapshots.fetchedAt, input.since)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  if (!plan) return { kind: "no-plan" };
  const intent = ((plan.payload as { intents?: Array<{ type: string; payload: unknown; summary: string }> }).intents ?? []).find((i) => i.type === "set_lineup");
  if (!intent) return { kind: "quiet" };
  // The move's current row: its latest revision (a lineup made again after an earlier row of it ended is a new row under
  // `<key>:r<n>`, audit BUG-004), so a failed first try never hides the live one.
  const row = await actionByKey(db, idempotencyKey({ leagueId: input.leagueId, period, type: "set_lineup", payload: intent.payload }));
  if (!row) return { kind: "no-plan" };
  const summary = intent.summary || `Week ${input.week} lineup`;
  if (row.status === "awaiting_approval" || row.status === "proposed") {
    const lastPass = await executorLastPass(db, input.leagueId);
    return { kind: "awaiting", actionId: row.id, summary, ...(lastPass ? { lastPass } : {}) };
  }
  if (row.status === "submitted") return { kind: "approved-unsaved", actionId: row.id, summary, lastPass: await executorLastPass(db, input.leagueId) };
  if (row.status === "failed") {
    const last = (await history(db, row.id)).at(-1);
    return { kind: "failed", actionId: row.id, summary, note: last?.note ?? "failed" };
  }
  return { kind: "quiet", actionId: row.id, status: row.status };
}

const clock = (d: Date, tz: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
const dayClock = (d: Date, tz: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", minute: "2-digit" }).format(d);

/** How long ago, in words: "45 minutes", "14 hours", "3 days". */
function agoWords(from: Date, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - from.getTime()) / 60_000));
  return minutes < 120 ? `${minutes} minutes` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} hours` : `${Math.round(minutes / 1440)} days`;
}

/**
 * Who can save an Approve, in one sentence, when that is in doubt; empty when the PC loop ran lately, or the cloud
 * browser saves the moves (YAHOO_CLOUD=run) and can act. With the cloud on, the PC off and the cloud's session unusable
 * (`cloudCannot`, lib/dispatch.ts `cloudCannotAct`) nothing can save it; with the cloud usable and the PC off the
 * final check says the cloud's save takes a few minutes, so an Approve at the last minute can land after the lock
 * (audit X-02: the push 10 minutes before a kickoff said neither).
 */
export function executorOffLine(lastPass: Date | undefined, now: Date, tz: string, opts: { cloud?: boolean; cloudCannot?: string; final?: boolean } = {}): string {
  const pcOff = !lastPass || now.getTime() - lastPass.getTime() > EXECUTOR_STALE_MINUTES * 60_000;
  if (opts.cloud) {
    if (!pcOff) return "";
    if (opts.cloudCannot) return `Nothing can save an Approve right now: your PC loop is off and ${opts.cloudCannot}. Set the lineup on Yahoo yourself.`;
    return opts.final ? "Your PC loop is off, so the cloud browser saves an Approve, which takes a few minutes: approve now, or set the lineup on Yahoo yourself if the lock is closer than that." : "";
  }
  if (!lastPass) return "No executor pass is on record: an Approve saves nothing until the PC loop runs. Start it, or set the lineup on Yahoo yourself.";
  if (!pcOff) return "";
  return `Your PC loop last ran ${agoWords(lastPass, now)} ago (${dayClock(lastPass, tz)}): an Approve saves nothing until it runs again. Start it, or set the lineup on Yahoo yourself.`;
}

/**
 * What the lock check pushes; undefined when it stays quiet. `mode: "approve"` carries Approve / Reject buttons. Open
 * exceptions that hold the league (`blocking`) come first: while one is open nothing is proposed or saved, so an
 * Approve alone would not help.
 */
export function lockCheckPush(
  check: LockCheck,
  ctx: { week: number; lockAt: Date; slot: string; now: Date; tz: string; blocking?: ReadonlyArray<{ kind: string; message: string }>; final?: boolean; cloud?: boolean; cloudCannot?: string },
): { title: string; body: string; mode: "approve" | "info"; actionId?: string } | undefined {
  const locks = `Locks at ${clock(ctx.lockAt, ctx.tz)} (${ctx.slot}).`;
  const what = `Week ${ctx.week} lineup`;
  const blocking = ctx.blocking ?? [];
  const settled = check.kind === "quiet";
  // The final check speaks only for a lineup that can still be saved in time: waiting for Approve or approved.
  if (ctx.final && check.kind !== "awaiting" && check.kind !== "approved-unsaved") return undefined;
  const lead = ctx.final ? `${Math.max(1, Math.round((ctx.lockAt.getTime() - ctx.now.getTime()) / 60_000))} minutes to lock: ` : "";
  if (blocking.length && !settled) {
    const lines = blocking.map((e) => `• ${e.kind}: ${e.message.length > 160 ? `${e.message.slice(0, 159)}…` : e.message}`);
    const first = check.kind === "no-plan" ? "No lineup plan ran for this kickoff" : check.summary;
    return { title: `Held: the ${what} will not be saved`, body: `${first}\n${locks} ${blocking.length === 1 ? "An open exception holds" : "Open exceptions hold"} every move:\n${lines.join("\n")}\nResolve on the site's Exceptions page, then approve on the to-do.`, mode: "info" };
  }
  if (check.kind === "no-plan") {
    return { title: `No lineup plan ran: ${what}`, body: `The T-90 plan for ${ctx.slot} recorded nothing. ${locks} Check the lineup on Yahoo yourself; the site's System page shows the jobs.`, mode: "info" };
  }
  if (check.kind === "awaiting") {
    const off = executorOffLine(check.lastPass, ctx.now, ctx.tz, { cloud: ctx.cloud, cloudCannot: ctx.cloudCannot, final: ctx.final });
    return { title: `${lead}Still waiting for your Approve: ${what}`, body: `${check.summary}\n${locks} Approve here, or on the site's to-do.${off ? `\n${off}` : ""}`, mode: "approve", actionId: check.actionId };
  }
  if (check.kind === "approved-unsaved") {
    const off = executorOffLine(check.lastPass, ctx.now, ctx.tz, { cloud: ctx.cloud, cloudCannot: ctx.cloudCannot, final: ctx.final });
    const seen = off || (check.lastPass ? `The executor last ran at ${clock(check.lastPass, ctx.tz)}: check that the PC loop is running, or make it on Yahoo by hand.` : "");
    return { title: `${lead}Approved but not saved yet: ${what}`, body: `${check.summary}\n${locks} ${seen}`.trimEnd(), mode: "info" };
  }
  if (check.kind === "failed") {
    return { title: `Not saved: ${what}`, body: `${check.summary}: ${check.note}\n${locks} Nothing was saved; make it on Yahoo by hand if you still want it.`, mode: "info" };
  }
  return undefined;
}
