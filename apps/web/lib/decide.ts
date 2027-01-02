/**
 * Approve / Reject / Done / Skip / Cancel from the site (BUILD-QUEUE item 4): the same ledger step as the alert links
 * (`applyDecision`, `@fa/core` APPROVAL_TRANSITIONS) with actor `kyle:site`, which the executors count as Kyle's own
 * approval (a valuable player's drop, a trade send). An Approve starts the executor at once when the move's alert
 * stored a wake token (the Hawks); otherwise it runs at the executor's next pass (the PC loop checks every 15 s).
 *
 * The ladder in force decides which buttons a move gets (audit BUG-012): Approve only for a type an executor may run
 * (`canRunType`), Done / Skip (made by hand) otherwise. An Approve of a type off the ladder is refused here too: it used
 * to put the row in `submitted`, where the executor's ladder check stopped it and held the whole league.
 */
import { type ActionType, type ApprovalDecision, executionPolicy, needsSecondTap, nflSeasonAt } from "@fa/core";
import { type Db, type LeagueSettings, UNDO_DONE_HOURS, actions, applyDecision, leagues, settingsInForce, transition, undoDone } from "@fa/db";
import { eq, inArray } from "drizzle-orm";
import { statusLabel, when } from "./format";
import { afterApproveText } from "./holds";
import { wakeExecutors } from "./wake";

export const SITE_ACTOR = "kyle:site";
export const SITE_DECISIONS = ["approve", "reject", "done"] as const satisfies readonly ApprovalDecision[];

export function isSiteDecision(x: string): x is ApprovalDecision {
  return (SITE_DECISIONS as readonly string[]).includes(x);
}

/** Whether the ladder in force lets an executor run this type after an Approve (recommend, approve or auto). */
export function canRunType(settings: Pick<LeagueSettings, "automation">, type: string): boolean {
  return executionPolicy(settings.automation?.[type as ActionType]) !== "never";
}

/** Each league's ladder in force, as `canRunType` for the pages that show decision buttons. */
export async function ladderCheck(db: Db, leagueIds: readonly string[]): Promise<(leagueId: string, type: string) => boolean> {
  const byLeague = new Map<string, Pick<LeagueSettings, "automation">>();
  // Read together (audit P-08): one league after another was a round trip each on every page with the to-do.
  await Promise.all([...new Set(leagueIds)].map(async (id) => void byLeague.set(id, (await settingsInForce(db, id)).settings)));
  return (leagueId, type) => canRunType(byLeague.get(leagueId) ?? {}, type);
}

/**
 * Why an Approve of this row is refused, or nothing when it may go ahead (audit BUG-012, BUG-148, BUG-198): its approval
 * ran out (the Hawks' lineup after the first tip-off), or the ladder in force no longer lets an executor run its type.
 * Either way the executor would fail it, so the row stays as it is, for Done, Skip or the period's expiry. And an NFL
 * row of a season already over (audit BUG-056 of Dec 27 2026: a 2026 week-16 lineup still waiting was approvable into
 * 2027, and the executor then ran it against the new season). Only a row still waiting is checked: the ledger reports any
 * other as already handled.
 */
export function approveRefusal(row: { type: string; status: string; approvalExpiresAt: Date | null; periodKey?: string; sport?: string | null }, settings: Pick<LeagueSettings, "automation">, now: Date): string | undefined {
  if (row.status !== "proposed" && row.status !== "awaiting_approval") return undefined;
  const byHand = "Make it on the platform yourself and tap Done, or Skip it.";
  const nflSeason = row.sport === "nfl" ? /^(\d{4})-w\d{2}$/.exec(row.periodKey ?? "")?.[1] : undefined;
  if (nflSeason && Number(nflSeason) < nflSeasonAt(now)) return `Not approved: this move is for the ${nflSeason} season, which is over, so no executor would make it. Skip it.`;
  if (row.approvalExpiresAt && row.approvalExpiresAt.getTime() <= now.getTime()) return `Not approved: the time to approve this move ran out (${when(row.approvalExpiresAt, now)}), so no executor would make it. ${byHand}`;
  if (!canRunType(settings, row.type)) return `Not approved: this kind of move is not on the ladder (level ${settings.automation?.[row.type as ActionType] ?? "unset"}), so no executor would make it. ${byHand}`;
  return undefined;
}

/**
 * The one pre-check before a decision reaches the ledger, for the site's buttons, the alert's link and Slack's button
 * (audit BUG-198: the link and Slack used to skip it, answered "Recorded: approve", and the executor then failed the
 * row): an Approve goes ahead only for the moves `approveRefusal` passes. Every other decision, and a move that does not
 * exist (the ledger says so), passes untouched.
 */
export async function screenDecision(db: Db, actionIds: readonly string[], decision: ApprovalDecision, now: Date): Promise<{ allowed: string[]; refused: Array<{ actionId: string; text: string }> }> {
  const ids = [...new Set(actionIds)];
  if (decision !== "approve" || !ids.length) return { allowed: ids, refused: [] };
  const rows = await db
    .select({ id: actions.id, leagueId: actions.leagueId, type: actions.type, status: actions.status, approvalExpiresAt: actions.approvalExpiresAt, periodKey: actions.periodKey, sport: leagues.sport })
    .from(actions)
    .leftJoin(leagues, eq(leagues.id, actions.leagueId))
    .where(inArray(actions.id, ids));
  const settings = new Map<string, LeagueSettings>();
  for (const leagueId of new Set(rows.map((r) => r.leagueId))) settings.set(leagueId, (await settingsInForce(db, leagueId)).settings);
  const allowed: string[] = [];
  const refused: Array<{ actionId: string; text: string }> = [];
  for (const id of ids) {
    const row = rows.find((r) => r.id === id);
    const text = row ? approveRefusal(row, settings.get(row.leagueId) ?? {}, now) : undefined;
    if (text) refused.push({ actionId: id, text });
    else allowed.push(id);
  }
  return { allowed, refused };
}

/** The refused moves of a screened Approve in a line: the reason, or how many and each distinct reason. */
export function refusedText(refused: ReadonlyArray<{ text: string }>): string {
  if (!refused.length) return "";
  const reasons = [...new Set(refused.map((r) => r.text))].join(" ");
  return refused.length === 1 ? reasons : `${refused.length} moves not approved. ${reasons}`;
}

/**
 * The answer to an Approve of a move that asks twice (audit U-09) when the post did not come from "Yes, send it": a page
 * opened before the second tap shipped, or a form that skipped it. Nothing is sent and the row stays waiting.
 */
export const SECOND_TAP_MISSING = "Not sent yet: this move can't be taken back, so Approve asks twice. Tap Approve, then Yes, send it.";

/**
 * One decision from the site's buttons. `confirmed` is the second tap's "Yes, send it" (`confirm=yes`): an Approve of
 * a move that cannot be taken back (`@fa/core` needsSecondTap) goes ahead only with it (audit U-09; Kyle's card Dec 24
 * 2026, "Add a second tap").
 */
export async function decideFromSite(db: Db, input: { actionId: string; decision: ApprovalDecision; now?: Date; confirmed?: boolean }, deps: { wake?: typeof wakeExecutors } = {}): Promise<{ ok: boolean; text: string }> {
  const [row] = await db.select({ id: actions.id, leagueId: actions.leagueId, type: actions.type, status: actions.status, approvalExpiresAt: actions.approvalExpiresAt }).from(actions).where(eq(actions.id, input.actionId));
  if (!row) return { ok: false, text: "That move no longer exists." };
  const waiting = row.status === "proposed" || row.status === "awaiting_approval";
  // An approval that ran out or a type off the ladder: refused here, the row stays as it is (audit BUG-012, BUG-148).
  if (input.decision === "approve") {
    const { refused } = await screenDecision(db, [row.id], "approve", input.now ?? new Date());
    if (refused[0]) return { ok: false, text: refused[0].text };
    if (waiting && needsSecondTap(row.type) && !input.confirmed) return { ok: false, text: SECOND_TAP_MISSING };
  }
  if (waiting && input.decision === "done") {
    // Made by hand from the site: the row becomes a by-hand move first (the only status Done takes), then done.
    const t = await transition(db, { actionId: row.id, from: row.status, to: "alerted", actor: SITE_ACTOR, note: "made by hand: marked done on the site" });
    if (!t.ok) return { ok: false, text: `That move was already handled: it is ${statusLabel(t.reason === "status-mismatch" ? (t.current ?? "unknown") : "unknown")}.` };
  }
  const r = await applyDecision(db, { actionIds: [input.actionId], decision: input.decision, actor: SITE_ACTOR });
  const o = r.outcomes[0];
  if (!o || o.reason === "not-found") return { ok: false, text: "That move no longer exists." };
  if (!o.ok) return { ok: false, text: `That move was already handled: it is ${statusLabel(o.status ?? "unknown")}.` };
  if (o.status === "submitted") {
    const wake = await (deps.wake ?? wakeExecutors)(db, [o.actionId]);
    // What holds it first (audit U-01: Stop, a pause or a blocking exception), then the wake line and the PC loop warning.
    return { ok: true, text: `Approved.${await afterApproveText(db, [o.actionId], wake.woken, input.now ?? new Date())}` };
  }
  if (o.status === "reported_done") return { ok: true, text: `Marked done: you made it yourself.${DONE_UNDO_HINT}` };
  // Withdrawing an approved move (audit BUG-014): the executors re-read the row right before each save.
  if (row.status === "submitted") return { ok: true, text: "Cancelled: the approved move will not be made. (If an executor was saving it at that very moment, check the platform.)" };
  return { ok: true, text: "Rejected: it will not be made." };
}

/**
 * The line every Done answer ends with (audit U-08): a Done tapped by mistake can be taken back for a day. The site's
 * own answer carries an Undo button too (`decideMove`, components/Flash.tsx).
 */
export const DONE_UNDO_HINT = ` Tapped it by mistake? You can undo it within ${UNDO_DONE_HOURS} hours on the move's page on the site.`;

/**
 * Undo from the site (audit U-08; Kyle's card Dec 22 2026, "Undo for 24 hours"): his own Done, tapped in the last
 * day, is taken back, and the by-hand card is on the to-do again (`@fa/db` undoDone). Anything else is refused with
 * the reason, and the row stays as it is.
 */
export async function undoDoneFromSite(db: Db, input: { actionId: string; now?: Date }): Promise<{ ok: boolean; text: string }> {
  const now = input.now ?? new Date();
  const r = await undoDone(db, { actionId: input.actionId, actor: SITE_ACTOR, now, note: "Done undone on the site: not made after all, back on the to-do" });
  if (r.ok) return { ok: true, text: "Undone: it is back on your to-do, not made yet." };
  if (r.reason === "not-found") return { ok: false, text: "That move no longer exists." };
  if (r.reason === "not-kyles") return { ok: false, text: "Not undone: only a Done you tapped yourself can be undone." };
  if (r.reason === "too-late") return { ok: false, text: `Not undone: Undo is open for ${UNDO_DONE_HOURS} hours after your Done, and you tapped it ${when(r.doneAt, now)}.` };
  if (r.status === "alerted") return { ok: false, text: "Nothing to undo: it is already on your to-do, not made yet." };
  return { ok: false, text: `Nothing to undo: it is ${statusLabel(r.status ?? "unknown")}.` };
}
