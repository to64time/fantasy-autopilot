/**
 * The fee after a trade (Kyle, Dec 3 2026: "Fee after a trade", "Trade + FODS", "Push + 12h-left nudge"; ruleset
 * provision `fee-increase-payment`; the rule in `@fa/planner` fee-due.ts). Each fee owed is one by-hand `contract` row
 * on Kyle's to-do (payload `{ fee: <key> }`, Done / Skip), made once (the ledger's idempotency key):
 *
 * - the hourly Slack read (`tradeFeeDues`): each of Kyle's trades in the site's feed whose 48 hours have not run out and
 *   that adds fee;
 * - each FODS salary read (`fodsFeeCheck`, nightly, the Cap tab's button, a refresh): a payroll rise with no trade of his
 *   behind it; and every open fee row FODS now shows paid is confirmed (its read is the platform's word).
 *
 * The pushes (`sendFeePushes`, after either): one when a fee comes due, and one more 12 hours before a trade's deadline
 * if the row is still open. A push is noted only once delivered, so one that fails is tried at the next run. Reads only:
 * nothing is paid or posted.
 */
import { readFileSync } from "node:fs";
import { type FodsCapPage, type FodsRostersPage } from "@fa/connector-fods";
import { type Db, type NoticeGroup, actionEvents, actions, recordIntent, recordNote, snapshots, transition } from "@fa/db";
import { nbaSeasonOfDay } from "@fa/models";
import { type FeeDue, type FeePush, type FeeRead, type FeeTrade, type LeagueTalk, type SalaryOf, FEE_NUDGE_MS, FEE_WINDOW_MS, feeDuePush, feePaid, feeTodo, fodsPayroll, fodsRise, offerTime, pacificDay, playerNameKey, tradeFees } from "@fa/planner";
import { type Cap, money, requireRuleset } from "@fa/rules";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { repoFile } from "./env";
import { feedTrades } from "./hawks-refresh";
import { LEAGUE_TALK_KIND } from "./hawks-slack";

const HAWKS = "hawks";
export const FEE_ACTOR = "fees";
/**
 * How a fee push is filed: the decisions group, which rings (app and Slack) unless Kyle switches it off. Kyle asked for
 * a push and a nudge (Dec 3 2026: "Push + 12h-left nudge"); filed as a reminder, the default inbox-only group, neither
 * rang on Dec 3-4 (the Jackson and Boston fees reached the inbox only).
 */
export const FEE_NOTICE: { group: NoticeGroup; kind: string } = { group: "decision", kind: "hawks-fee" };
/** On a row whose first push has not reached Kyle yet; `FEE_PUSHED` once it has. */
export const FEE_PUSH_DUE = "fee push due";
export const FEE_PUSHED = "fee pushed";
export const FEE_NUDGED = "fee nudge pushed";
/** FODS reads looked at: enough to find the one before a trade two days old. */
const READS = 8;

/** The Hawks' cap block, from the ruleset file (a few KB; not the model fits `hawksConfig` loads). */
export function hawksCap(): Cap {
  const cap = requireRuleset(JSON.parse(readFileSync(repoFile("leagues/hawks/ruleset.v1.json"), "utf8"))).cap;
  if (!cap) throw new Error("leagues/hawks/ruleset.v1.json has no cap block");
  return cap;
}

/** FODS's salary reads of the Hawks, newest first, as the fee rule counts them. */
export async function feeReads(db: Db, cap: Cap, limit = READS): Promise<FeeRead[]> {
  const rows = await db
    .select({ at: snapshots.fetchedAt, page: sql<Pick<FodsCapPage, "payroll" | "space" | "paidUpTo" | "needBilling"> | null>`jsonb_build_object('payroll', ${snapshots.payload}->'page'->'payroll', 'space', ${snapshots.payload}->'page'->'space', 'paidUpTo', ${snapshots.payload}->'page'->'paidUpTo', 'needBilling', ${snapshots.payload}->'page'->'needBilling')` })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, "fods-my-team")))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(limit);
  const out: FeeRead[] = [];
  for (const r of rows) {
    const p: Partial<Pick<FodsCapPage, "payroll" | "space" | "paidUpTo" | "needBilling">> = r.page ?? {};
    const payroll = fodsPayroll({ ...(typeof p.payroll === "number" ? { payroll: p.payroll } : {}), ...(p.space ? { space: p.space } : {}) }, cap);
    if (payroll === undefined) continue;
    out.push({ at: r.at.toISOString(), payroll, ...(typeof p.paidUpTo === "number" ? { paidUpTo: p.paidUpTo } : {}), ...(typeof p.needBilling === "boolean" ? { needBilling: p.needBilling } : {}) });
  }
  return out;
}

/**
 * Each player's salary this season from FODS's newest League Index (every team) and Kyle's newest My Team: a G-League
 * contract is `null` (off the payroll); a name two players share with different salaries is unknown (never guessed).
 */
export async function feeSalaries(db: Db): Promise<SalaryOf> {
  const [rosters] = await db.select({ page: sql<FodsRostersPage | null>`${snapshots.payload}->'page'` }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, "fods-rosters"), sql`${snapshots.payload} ? 'page'`)).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const [mine] = await db.select({ units: sql<FodsCapPage["units"] | null>`${snapshots.payload}->'page'->'units'` }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, "fods-my-team"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const seen = new Map<string, number | null | "conflict">();
  const add = (name: string, salary: number | null | undefined, unit: string | undefined) => {
    const v = unit === "g-league" ? null : typeof salary === "number" ? salary : undefined;
    if (v === undefined) return;
    const k = playerNameKey(name);
    const had = seen.get(k);
    seen.set(k, had === undefined || had === v ? v : "conflict");
  };
  for (const u of mine?.units ?? []) for (const c of u.contracts) add(c.name, c.salary, c.unit);
  for (const t of rosters?.page?.teams ?? []) for (const c of t.contracts) add(c.name, c.salary, c.unit);
  return (name) => {
    const v = seen.get(playerNameKey(name));
    return v === "conflict" ? undefined : v;
  };
}

type FeeRow = { id: string; status: string; explanation: unknown; payload: unknown };
const dueOf = (r: Pick<FeeRow, "explanation">) => (r.explanation as { fee?: FeeDue } | null)?.fee;

/** The open fee rows (on Kyle's to-do). */
async function openFeeRows(db: Db): Promise<FeeRow[]> {
  const rows = await db
    .select({ id: actions.id, status: actions.status, explanation: actions.explanation, payload: actions.payload })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "contract"), eq(actions.status, "alerted"), sql`${actions.payload} ? 'fee'`));
  return rows.filter((r) => !!dueOf(r));
}

/** A fee owed onto Kyle's to-do, once (its key: the trade's feed post, or FODS's read). Returns whether it is new. */
export async function recordFeeRow(db: Db, due: FeeDue): Promise<boolean> {
  const day = pacificDay(new Date(due.at));
  const recorded = await recordIntent(db, {
    leagueId: HAWKS,
    period: { season: nbaSeasonOfDay(day), date: day },
    type: "contract",
    payload: { fee: due.key },
    actor: FEE_ACTOR,
    note: due.source === "trade" ? "a trade of Kyle's added league fee" : "FODS showed the payroll up",
    explanation: { ...feeTodo(due), fee: due },
  });
  if (!recorded.created) return false;
  await transition(db, { actionId: recorded.action.id, from: "proposed", to: "alerted", actor: FEE_ACTOR, note: "on Kyle's to-do (by hand: pay, then Done)" });
  await recordNote(db, { actionId: recorded.action.id, status: "alerted", actor: FEE_ACTOR, note: FEE_PUSH_DUE });
  return true;
}

/** Several fees in one push: each one's lines, the rest as for one. */
export function feePushOf(dues: readonly FeeDue[], nudge: boolean): FeePush {
  if (dues.length === 1) return feeDuePush(dues[0]!, { nudge });
  const total = dues.reduce((s, d) => s + d.feeAdded, 0);
  const one = dues.map((d) => feeDuePush(d, { nudge }));
  return {
    title: nudge ? `Hawks: about 12 hours left to pay the fees for ${dues.length} trades` : `Hawks: about $${total.toFixed(2)} more in league fees after ${dues.length} moves`,
    body: one.map((p, i) => `${i + 1}. ${p.body.split("\n").slice(0, -1).join("\n")}`).join("\n\n") + `\n\n${one[0]!.body.split("\n").slice(-1)[0]}`,
    path: one[0]!.path,
  };
}

/**
 * The fee pushes due now: the first for each row noted `FEE_PUSH_DUE` and not pushed yet; the nudge for each trade row
 * 12 hours or less before its deadline (not past it), pushed once. One push for the firsts, one for the nudges.
 */
export async function sendFeePushes(db: Db, now: Date, notify: ((p: FeePush) => Promise<void>) | undefined): Promise<{ pushed: number; failed: string[] }> {
  const rows = await openFeeRows(db);
  if (!rows.length || !notify) return { pushed: 0, failed: [] };
  const notes = await db.select({ actionId: actionEvents.actionId, note: actionEvents.note }).from(actionEvents).where(and(inArray(actionEvents.actionId, rows.map((r) => r.id)), inArray(actionEvents.note, [FEE_PUSH_DUE, FEE_PUSHED, FEE_NUDGED])));
  const has = (id: string, note: string) => notes.some((n) => n.actionId === id && n.note === note);
  const firsts = rows.filter((r) => has(r.id, FEE_PUSH_DUE) && !has(r.id, FEE_PUSHED));
  const nudges = rows.filter((r) => {
    const d = dueOf(r)!;
    if (!d.deadline || has(r.id, FEE_NUDGED) || firsts.includes(r)) return false;
    const left = Date.parse(d.deadline) - now.getTime();
    return left > 0 && left <= FEE_NUDGE_MS;
  });
  let pushed = 0;
  const failed: string[] = [];
  for (const [group, nudge, note] of [[firsts, false, FEE_PUSHED], [nudges, true, FEE_NUDGED]] as const) {
    if (!group.length) continue;
    try {
      await notify(feePushOf(group.map((r) => dueOf(r)!), nudge));
    } catch (e) {
      failed.push(`${nudge ? "nudge" : "fee"}: ${(e as Error).message}`);
      continue;
    }
    pushed++;
    for (const r of group) await recordNote(db, { actionId: r.id, status: "alerted", actor: FEE_ACTOR, note });
  }
  return { pushed, failed };
}

/** Kyle's Fantrax team id, as the nightly league map recorded it (the feed's trades name teams by it). */
async function myHawksTeamId(db: Db): Promise<string | undefined> {
  const [row] = await db.select({ id: sql<string | null>`${snapshots.payload}->>'myTeamId'` }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, "hawks-league"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row?.id ?? undefined;
}

/** Kyle's feed trades as the fee rule reads them. */
function myFeedTrades(talk: Pick<LeagueTalk, "teams">): FeeTrade[] {
  return feedTrades(talk).map((t) => ({ postId: t.postId, at: t.at, line: t.line, teams: t.teams }));
}

/**
 * The hourly Slack read's step: each of Kyle's trades in the feed whose 48 hours have not run out and that adds fee goes
 * on his to-do, then the pushes due (a new fee, a nudge; also on a read with no new talk). Never throws: the Slack read
 * stands without it.
 */
export async function tradeFeeDues(db: Db, deps: { now: Date; talk?: Pick<LeagueTalk, "teams">; myTeamId?: string; cap?: Cap; notify?: (p: FeePush) => Promise<void> }): Promise<string> {
  try {
    const { now } = deps;
    const myTeamId = deps.talk ? (deps.myTeamId ?? (await myHawksTeamId(db))) : undefined;
    let made: FeeDue[] = [];
    if (deps.talk && myTeamId) {
      const trades = myFeedTrades(deps.talk);
      if (trades.some((t) => t.teams.some((x) => x.teamId === myTeamId) && Date.parse(t.at) + FEE_WINDOW_MS > now.getTime())) {
        const cap = deps.cap ?? hawksCap();
        const dues = tradeFees({ trades, myTeamId, cap, reads: await feeReads(db, cap), salaryOf: await feeSalaries(db) });
        for (const d of dues.filter((x) => x.feeAdded > 0 && x.unpaid > 0 && Date.parse(x.deadline!) > now.getTime())) if (await recordFeeRow(db, d)) made.push(d);
      }
    }
    const p = await sendFeePushes(db, now, deps.notify);
    return [made.length ? `fees owed: ${made.map((d) => `$${d.feeAdded.toFixed(2)} (${d.line})`).join("; ")}` : "", p.pushed ? `${p.pushed} fee push(es)` : "", p.failed.length ? `fee push failed: ${p.failed.join("; ")}` : ""].filter(Boolean).join("; ") || "no fee owed";
  } catch (e) {
    return `fee check failed: ${(e as Error).message}`;
  }
}

/**
 * After a FODS salary read: every open fee row FODS shows paid is confirmed; a payroll rise since the read before with
 * no trade of Kyle's in the feed between goes on his to-do; then the pushes due. Never throws: the read stands.
 */
export async function fodsFeeCheck(db: Db, deps: { now: Date; cap?: Cap; notify?: (p: FeePush) => Promise<void> }): Promise<string> {
  try {
    const cap = deps.cap ?? hawksCap();
    const [next, prev] = await feeReads(db, cap, 2);
    if (!next) return "no FODS read for the fees";
    const parts: string[] = [];
    let paid = 0;
    for (const r of await openFeeRows(db)) {
      const due = dueOf(r)!;
      if (!feePaid(due, next, cap)) continue;
      const shows = next.needBilling === false ? "Need Billing: NO" : `Paid Up To ${money(next.paidUpTo!)}`;
      const t = await transition(db, { actionId: r.id, from: "alerted", to: "confirmed", actor: FEE_ACTOR, note: `FODS shows it paid (${shows}) at its read of ${offerTime(next.at)}`, platformRef: `fods:my-team:${next.at}` });
      if (t.ok) paid++;
    }
    if (paid) parts.push(`${paid} fee(s) shown paid on FODS`);
    if (prev) {
      const [talkRow] = await db.select({ teams: sql<LeagueTalk["teams"] | null>`${snapshots.payload}->'teams'` }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, LEAGUE_TALK_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1);
      const trades = talkRow?.teams ? myFeedTrades({ teams: talkRow.teams }) : [];
      const myTeamId = await myHawksTeamId(db);
      const rise = fodsRise({ prev, next, cap, trades, ...(myTeamId ? { myTeamId } : {}) });
      // FODS already shows it paid (the commissioner moved "Paid Up To" with it, or Need Billing is NO): nothing owed.
      if (rise && rise.unpaid > 0 && next.needBilling !== false && (await recordFeeRow(db, rise))) parts.push(`fee owed: $${rise.feeAdded.toFixed(2)} (${rise.line})`);
    }
    const p = await sendFeePushes(db, deps.now, deps.notify);
    if (p.pushed) parts.push(`${p.pushed} fee push(es)`);
    if (p.failed.length) parts.push(`fee push failed: ${p.failed.join("; ")}`);
    return parts.join("; ") || "no fee change";
  } catch (e) {
    return `fee check failed: ${(e as Error).message}`;
  }
}
