/**
 * The fee after a trade (Kyle, Dec 3 2026: "Fee after a trade", "Trade + FODS", "Push + 12h-left nudge"). The league
 * bills the fee over the soft cap; an in-season payroll increase must be paid or the move is undone (CBA Pg. 2,
 * Billing), and a trade whose salary increase is not paid within 48 hours is reversed (Pg. 6, (B)). Ruleset provision
 * `fee-increase-payment`.
 *
 * - **Kyle's trade in the site's feed** (#woj-bombs): his payroll after it is FODS's count at the last salary read
 *   before the trade, plus his earlier trades since that read, minus the salaries he sent, plus those he took back
 *   (`tradeFees`; each player's salary from FODS, a G-League contract counting nothing, a player FODS does not show
 *   named and counted as $0). The fee is per tier (`taxBill`, provision `tax-method`, the system's reading). A trade
 *   that adds fee is owed within 48 hours of its feed post, which comes once both teams accepted.
 * - **A FODS salary read** that shows the payroll up since the read before, with no trade of Kyle's in the feed between
 *   them (a signing, a claim, a call-up; `fodsRise`): owed too, with no deadline written (Pg. 2 gives none).
 * - **Paid** when FODS shows it (`feePaid`: "Need Billing" NO on a read that shows the rise, or "Paid Up To" at least the payroll after), or when
 *   Kyle taps Done on the to-do.
 *
 * Pure. The worker keeps the to-do rows and sends the pushes (`apps/worker/src/lib/hawks-fees.ts`).
 */
import { type Cap, feesUnpaid, money, taxBill } from "@fa/rules";
import { offerTime, teamShortName } from "./trade-offers";

/** CBA Pg. 6, (B): "payment is not made within 48 hours for any increases in salary". */
export const FEE_WINDOW_MS = 48 * 3_600_000;
/** The second push (Kyle: "Push + 12h-left nudge"): this long before the deadline, if it is still unpaid. */
export const FEE_NUDGE_MS = 12 * 3_600_000;

/** One FODS salary read of the Hawks: when, the payroll as FODS counts it, and what it shows paid. */
export interface FeeRead {
  at: string;
  payroll: number;
  paidUpTo?: number;
  needBilling?: boolean;
}

/** A feed trade (`feedTrades` in the worker): each team with the players it sent (picks left out). */
export interface FeeTrade {
  postId: string;
  at: string;
  line: string;
  teams: ReadonlyArray<{ teamId: string; name: string; sent: readonly string[] }>;
}

/** A player's salary this season: a number, `null` for a G-League contract (off the payroll), `undefined` if not found. */
export type SalaryOf = (name: string) => number | null | undefined;

export interface FeePlayer {
  name: string;
  salary: number;
  /** A G-League contract: nothing on the payroll. */
  gLeague?: true;
}

export interface FeeDue {
  /** "trade:<feed post id>" or "fods:<read time>". */
  key: string;
  source: "trade" | "fods";
  /** The trade's feed post, or the FODS read that showed the rise. */
  at: string;
  /** The trade in plain words, or what FODS showed. */
  line: string;
  /** The other team(s) of the trade. */
  partners?: string[];
  payrollBefore: number;
  payrollAfter: number;
  feeBefore: number;
  feeAfter: number;
  feeAdded: number;
  /** What FODS showed paid at its newest read, and the fee left unpaid on the payroll after (estimated when unknown). */
  paidUpTo?: number;
  unpaid: number;
  /** The trade's: 48 hours after its feed post. */
  deadline?: string;
  out: FeePlayer[];
  in: FeePlayer[];
  /** Players FODS did not show: counted as $0, so the payroll after is low by their salaries. */
  unknown: string[];
  /** The read the figures start from. */
  basis: string;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/**
 * The payroll as FODS counts it: from its own space to the luxury-tax line (else apron #1, the soft cap, apron #2), else
 * the active unit's total. They can differ (Wed Dec 2 2026: space said $201,578,270, the unit's total $204,908,100), and
 * FODS's space figures are the league's count.
 */
export function fodsPayroll(page: { payroll?: number; space?: { softCap?: number; luxuryTax?: number; apron1?: number; apron2?: number } }, cap: Cap): number | undefined {
  const s = page.space ?? {};
  if (s.luxuryTax !== undefined) return cap.bands.luxuryTax - s.luxuryTax;
  if (s.apron1 !== undefined) return cap.bands.apron1 - s.apron1;
  if (s.softCap !== undefined) return cap.bands.softCap - s.softCap;
  if (s.apron2 !== undefined) return cap.bands.apron2 - s.apron2;
  return page.payroll;
}

const isMine = (t: FeeTrade, myTeamId: string) => t.teams.some((x) => x.teamId === myTeamId);

function players(names: readonly string[], salaryOf: SalaryOf, unknown: string[]): FeePlayer[] {
  return names.map((name) => {
    const s = salaryOf(name);
    if (s === undefined) {
      unknown.push(name);
      return { name, salary: 0 };
    }
    return s === null ? { name, salary: 0, gLeague: true as const } : { name, salary: s };
  });
}

/**
 * Each of Kyle's trades in `trades` with its payroll before and after and the fee it adds, oldest first. `reads` are
 * FODS's salary reads (any order); a trade with no read before it is left out (nothing to start from).
 */
export function tradeFees(input: { trades: readonly FeeTrade[]; myTeamId: string; cap: Cap; reads: readonly FeeRead[]; salaryOf: SalaryOf }): FeeDue[] {
  const reads = [...input.reads].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const newest = reads[reads.length - 1];
  const mine = input.trades.filter((t) => isMine(t, input.myTeamId)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const out: FeeDue[] = [];
  const deltas = new Map<string, number>();
  for (const t of mine) {
    const at = Date.parse(t.at);
    const base = [...reads].reverse().find((r) => Date.parse(r.at) < at);
    if (!base) continue;
    // Kyle's earlier trades after that read are not in its payroll yet.
    const since = mine.filter((x) => Date.parse(x.at) > Date.parse(base.at) && Date.parse(x.at) < at).reduce((s, x) => s + (deltas.get(x.postId) ?? 0), 0);
    const unknown: string[] = [];
    const sent = players(t.teams.find((x) => x.teamId === input.myTeamId)?.sent ?? [], input.salaryOf, unknown);
    const took = players(t.teams.filter((x) => x.teamId !== input.myTeamId).flatMap((x) => x.sent), input.salaryOf, unknown);
    const delta = took.reduce((s, p) => s + p.salary, 0) - sent.reduce((s, p) => s + p.salary, 0);
    deltas.set(t.postId, delta);
    const before = base.payroll + since;
    const after = before + delta;
    const feeBefore = taxBill(input.cap, before).fee;
    const feeAfter = taxBill(input.cap, after).fee;
    const paidUpTo = newest?.paidUpTo;
    out.push({
      key: `trade:${t.postId}`,
      source: "trade",
      at: t.at,
      line: t.line,
      partners: t.teams.filter((x) => x.teamId !== input.myTeamId).map((x) => x.name),
      payrollBefore: before,
      payrollAfter: after,
      feeBefore,
      feeAfter,
      feeAdded: round2(feeAfter - feeBefore),
      ...(paidUpTo !== undefined ? { paidUpTo } : {}),
      unpaid: paidUpTo !== undefined ? feesUnpaid(input.cap, after, paidUpTo) : round2(Math.max(0, feeAfter - feeBefore)),
      deadline: new Date(at + FEE_WINDOW_MS).toISOString(),
      out: sent,
      in: took,
      unknown,
      basis: `FODS's salary read of ${offerTime(base.at)}${since ? " and your trades since" : ""}`,
    });
  }
  return out;
}

/**
 * A FODS read that shows the payroll up since the read before, adding fee, with no trade of Kyle's in the feed between
 * the two reads (his trade's own reminder covers that rise).
 */
export function fodsRise(input: { prev: FeeRead; next: FeeRead; cap: Cap; trades: readonly FeeTrade[]; myTeamId?: string }): FeeDue | undefined {
  const { prev, next, cap } = input;
  if (next.payroll <= prev.payroll) return undefined;
  const from = Date.parse(prev.at);
  const to = Date.parse(next.at);
  if (input.myTeamId && input.trades.some((t) => isMine(t, input.myTeamId!) && Date.parse(t.at) > from && Date.parse(t.at) <= to)) return undefined;
  const feeBefore = taxBill(cap, prev.payroll).fee;
  const feeAfter = taxBill(cap, next.payroll).fee;
  const feeAdded = round2(feeAfter - feeBefore);
  if (feeAdded <= 0) return undefined;
  return {
    key: `fods:${next.at}`,
    source: "fods",
    at: next.at,
    line: `FODS shows your payroll up ${money(next.payroll - prev.payroll)} since its read of ${offerTime(prev.at)} (a signing, a claim or a call-up)`,
    payrollBefore: prev.payroll,
    payrollAfter: next.payroll,
    feeBefore,
    feeAfter,
    feeAdded,
    ...(next.paidUpTo !== undefined ? { paidUpTo: next.paidUpTo } : {}),
    unpaid: next.paidUpTo !== undefined ? feesUnpaid(cap, next.payroll, next.paidUpTo) : feeAdded,
    out: [],
    in: [],
    unknown: [],
    basis: `FODS's salary reads of ${offerTime(prev.at)} and ${offerTime(next.at)}`,
  };
}

/**
 * FODS shows the fee paid, on a read after the fee came due: "Paid Up To" covering the payroll after, or "Need Billing"
 * NO on a read whose payroll already shows the rise (audit BUG-065: NO on a read FODS took before it recorded the trade
 * only says the old payroll is paid). "Shows the rise": at least halfway from the payroll before to the payroll after,
 * so a salary FODS has a little off (or a player counted $0 here) does not keep a paid fee open.
 */
export function feePaid(due: Pick<FeeDue, "at" | "payrollAfter"> & Partial<Pick<FeeDue, "payrollBefore">>, read: FeeRead, cap: Cap): boolean {
  if (Date.parse(read.at) <= Date.parse(due.at)) return false;
  if (read.needBilling === false && read.payroll >= feeRiseShownAt(due)) return true;
  return read.paidUpTo !== undefined && feesUnpaid(cap, due.payrollAfter, read.paidUpTo) === 0;
}

/** The payroll from which a FODS read shows a fee row's rise (`feePaid`): halfway up, or the payroll after with no before. */
function feeRiseShownAt(due: Pick<FeeDue, "payrollAfter"> & Partial<Pick<FeeDue, "payrollBefore">>): number {
  return due.payrollBefore !== undefined && due.payrollBefore < due.payrollAfter ? (due.payrollBefore + due.payrollAfter) / 2 : due.payrollAfter;
}

const dollars = (x: number) => `$${x.toFixed(2)}`;

function playersText(due: FeeDue): string {
  const list = (ps: readonly FeePlayer[]) => ps.map((p) => `${p.name} ${p.gLeague ? "(G-League contract, $0)" : due.unknown.includes(p.name) ? "(not on FODS, counted $0)" : money(p.salary)}`).join(", ");
  const parts = [due.out.length ? `${list(due.out)} out` : "", due.in.length ? `${list(due.in)} in` : ""].filter(Boolean);
  return parts.length ? ` (${parts.join("; ")})` : "";
}

/** "the Boston trade" / "the payroll rise on FODS". */
export function feeWhat(due: Pick<FeeDue, "source" | "partners">): string {
  if (due.source === "fods") return "the payroll rise on FODS";
  const names = (due.partners ?? []).map((n) => teamShortName(n));
  return names.length ? `the ${names.join(" + ")} trade` : "your trade";
}

/** The to-do's line for a fee row. */
export function feeTodo(due: FeeDue): { summary: string; todo: string } {
  const by = due.deadline ? ` by ${offerTime(due.deadline)}` : "";
  return {
    summary: `Pay about ${dollars(due.feeAdded)} in league fees for ${feeWhat(due)}${by}`,
    todo: `Pay the league the fee increase${by}, then tap Done. FODS showing it paid clears this too.${due.unpaid > due.feeAdded + 0.005 ? ` FODS shows about ${dollars(due.unpaid)} unpaid in all.` : ""}`,
  };
}

export interface FeePush {
  title: string;
  body: string;
  path: string;
}

/** The push when a fee comes due, or the 12-hours-left nudge (`nudge`). */
export function feeDuePush(due: FeeDue, opts: { nudge?: boolean; league?: string } = {}): FeePush {
  const what = feeWhat(due);
  const title = opts.nudge
    ? `Hawks: about 12 hours left to pay the fee for ${what}`
    : `Hawks: about ${dollars(due.feeAdded)} more in league fees after ${what}${due.deadline ? `, pay by ${offerTime(due.deadline)}` : ""}`;
  const lines: string[] = [];
  lines.push(due.source === "trade" ? `${due.line} (${offerTime(due.at)}).` : `${due.line}.`);
  lines.push(`Payroll ${money(due.payrollBefore)} → ${money(due.payrollAfter)}${playersText(due)}: the fee goes from ${dollars(due.feeBefore)} to ${dollars(due.feeAfter)}, about ${dollars(due.feeAdded)} more (from ${due.basis}).`);
  if (due.unknown.length) lines.push(`Not on FODS: ${due.unknown.join(", ")}, counted as $0, so the real figure is higher.`);
  if (due.paidUpTo !== undefined) lines.push(`FODS shows paid up to ${money(due.paidUpTo)}: about ${dollars(due.unpaid)} unpaid in all.`);
  lines.push(
    due.deadline
      ? `Pay by ${offerTime(due.deadline)}, 48 hours after it posted: CBA Pg. 6 (B) reverses a trade whose salary increase is not paid within 48 hours.`
      : "CBA Pg. 2: an in-season payroll increase must be paid or the move is undone (no time is written).",
  );
  lines.push("On your to-do: tap Done once it is paid (FODS showing it paid clears it too). The fee per tier is the system's reading (tax-method, a commissioner question).");
  return { title, body: lines.join("\n"), path: `/l/${opts.league ?? "hawks"}/cap` };
}
