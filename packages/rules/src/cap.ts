/**
 * The Hawks' salary cap, from the ruleset's `cap` block (the CBA, page-cited): which band a payroll sits in, the league
 * fee it owes, the room under each line, and whether a trade's salaries match for each team. Grade only: every cap move
 * is Kyle's own, posted on WordPress (CLAUDE.md). Each verdict names its rule and page; what the CBA leaves open comes
 * back as "unclear" with the provision to ask about, never as a guess.
 */
import type { Cap, Ruleset } from "./schema";
import { checkPickTerm, pickTermLabel, pickTermOutcomes, pickTermPicks, type PickTerm } from "./picks";

export type CapBand = "below-floor" | "under-cap" | "over-cap" | "tax" | "apron1" | "apron2";

export const CAP_BAND_LABEL: Record<CapBand, string> = {
  "below-floor": "below the floor",
  "under-cap": "under the soft cap",
  "over-cap": "over the soft cap",
  tax: "in the luxury tax",
  apron1: "within apron #1",
  apron2: "within apron #2",
};

/** "$12.6M": millions with up to three decimals, trailing zeros dropped. */
export function money(dollars: number): string {
  const m = (Math.abs(dollars) / 1e6).toFixed(3).replace(/\.?0+$/, "");
  return `${dollars < 0 ? "-" : ""}$${m}M`;
}

const round2 = (x: number) => Math.round(x * 100) / 100;
/** Whole dollars, for G-League cash: "$1,000". */
const dollars = (x: number) => `$${Math.round(x).toLocaleString("en-US")}`;
const cite = (c: { source: { locator?: string } }) => c.source.locator ?? "";

export function capBand(cap: Cap, payroll: number): CapBand {
  const b = cap.bands;
  if (payroll > b.apron2) return "apron2";
  if (payroll > b.apron1) return "apron1";
  if (payroll > b.luxuryTax) return "tax";
  if (payroll > b.softCap) return "over-cap";
  if (payroll >= b.floor) return "under-cap";
  return "below-floor";
}

export interface TaxTierLine {
  above: number;
  upTo: number | null;
  perMillion: number;
  /** Payroll dollars inside this tier. */
  dollarsIn: number;
  fee: number;
}

/** The league fee over the soft cap: each tier's rate per $1M on the part of the payroll inside it (provision tax-method). */
export function taxBill(cap: Cap, payroll: number): { fee: number; tiers: TaxTierLine[] } {
  const tiers = cap.tax.tiers.map((t, i) => {
    const upTo = cap.tax.tiers[i + 1]?.above ?? null;
    const dollarsIn = Math.max(0, Math.min(payroll, upTo ?? Number.POSITIVE_INFINITY) - t.above);
    return { above: t.above, upTo, perMillion: t.perMillion, dollarsIn, fee: (dollarsIn / 1e6) * t.perMillion };
  });
  return { fee: round2(tiers.reduce((s, t) => s + t.fee, 0)), tiers: tiers.map((t) => ({ ...t, fee: round2(t.fee) })) };
}

export type CapLineId = "floor" | "softCap" | "luxuryTax" | "apron1" | "apron2";
export const CAP_LINE_LABEL: Record<CapLineId, string> = { floor: "Floor", softCap: "Soft cap", luxuryTax: "Luxury tax", apron1: "Apron #1", apron2: "Apron #2" };

export interface CapSheet {
  season: string;
  payroll: number;
  band: CapBand;
  fee: number;
  tiers: TaxTierLine[];
  /** Each line and the room under it (negative = over it). */
  lines: Array<{ id: CapLineId; label: string; at: number; room: number }>;
  cite: string;
}

export function capSheet(cap: Cap, payroll: number): CapSheet {
  const { fee, tiers } = taxBill(cap, payroll);
  const ids: CapLineId[] = ["floor", "softCap", "luxuryTax", "apron1", "apron2"];
  return {
    season: cap.season,
    payroll,
    band: capBand(cap, payroll),
    fee,
    tiers,
    lines: ids.map((id) => ({ id, label: CAP_LINE_LABEL[id], at: cap.bands[id], room: cap.bands[id] - payroll })),
    cite: `${cite(cap.bands)}; ${cite(cap.tax)}`,
  };
}

export interface CapContract {
  id: string;
  name: string;
  /** This season's (year-1) salary; undefined = not known (not matched to the salary source). */
  salary?: number;
  twoWay?: boolean;
  /** In the team's G-League unit (FODS leaves those out of payroll: provision g-league-salaries). */
  gLeague?: boolean;
  /** On injured reserve (outside the 15). */
  ir?: boolean;
  /**
   * Year-1 salary the sending team keeps when it trades him (CBA Pg. 5: up to 50%). On the league's books it stays on the
   * sender's payroll as this season's dead money, the receiver carries the rest of this season and later seasons go whole
   * (FODS's cap tables, Nov 21 2026). The salary matching counts only the part that moves (the commissioner, Dec 7 2026:
   * `cap.withheldMatching`); a ruleset without that ruling judges both readings (`WithholdReading`).
   */
  withheld?: number;
  /** The last season of his contract ("2026-27"), when known: the DPE takes only an expiring one (Pg. 10). */
  through?: string;
  /**
   * A sign-and-trade (Pg. 5-6): his new contract's first-year salary, which the matching and the receiver's books use;
   * `salary` stays what leaves the sender's books (his cap hold). `offerSheetFrom`: an RFA who signed with that team
   * goes only to it (the Deni Avdija rule).
   */
  signAndTrade?: { salary: number; offerSheetFrom?: string };
}

/**
 * The two readings of provision withheld-salary for the matching: `full`, each contract's whole year-1 salary counts on
 * both sides (the kept salary moves only the payrolls, and so the band each team is judged in); `reduced`, the kept part
 * counts for neither side (the sender matches on what leaves its books, the receiver on what it takes on).
 */
export type WithholdReading = "full" | "reduced";
export const WITHHOLD_READINGS: readonly WithholdReading[] = ["full", "reduced"];
export const WITHHOLD_READING_LABEL: Record<WithholdReading, string> = { full: "on the full salaries", reduced: "on the salaries that move" };

/** The readings a cap judges: the commissioner's one when ruled (`cap.withheldMatching`), else both. */
export const withholdReadings = (cap: Cap): readonly WithholdReading[] => (cap.withheldMatching ? [cap.withheldMatching.value] : WITHHOLD_READINGS);

export interface DraftPick {
  year: number;
  round: 1 | 2;
  /** The original team's code, e.g. "ATL". */
  from: string;
}

export interface CapTradeSide {
  team: string;
  /** Payroll before the trade (FODS's figure); undefined = not known. */
  payroll?: number;
  gives: CapContract[];
  givesPicks?: DraftPick[];
  /**
   * Protected picks and swaps the team sends (`picks.ts`): a protected pick conveys one of its chain's picks, a swap gives
   * the other team the better of the two picks of one draft. Checked on their own and against both teams' pick lists.
   */
  givesTerms?: PickTerm[];
  /**
   * Every pick the team owns, when known (the Hawks', from FODS's My Team): the Stepien check needs it, and a pick the
   * team sends must be in it (audit B-43). Left out when not read (an empty list means the team owns no pick).
   */
  ownedPicks?: DraftPick[];
  /** When that list was read, for the text of a refusal ("Dec 17"): a stale list would wrongly block a pick. */
  ownedPicksAsOf?: string;
  /** Players on the main roster before the trade (IR and G-League outside), when known. */
  mainRoster?: number;
  /**
   * The full mid-level as a trade exception (Pg. 9): its unused part, and whether that is read (the Hawks', FODS's My
   * Team) or assumed whole (any other team: FODS shows a team's MLE only on its own page; the check names the condition).
   */
  mle?: { unused: number; known: boolean };
  /** An approved Disabled Player Exception not yet used (Pg. 10): its amount and the player it is for. */
  dpe?: { amount: number; player: string };
  /** G-League cash sent as a consideration (Pg. 6); moves no payroll. */
  cash?: number;
  /** The team's G-League budget left, when known (FODS's My Team). */
  cashBudget?: number;
}

/** An exception a side's matching rests on: the mid-level or the DPE, the salary it takes and whether its room is read. */
export interface TradeException {
  kind: "mle" | "dpe";
  amount: number;
  players: string[];
  known: boolean;
}

export type CapVerdict = "legal" | "illegal" | "unclear" | "unknown";

export interface CapFinding {
  level: "illegal" | "unclear" | "unknown" | "note";
  team?: string;
  text: string;
  cite?: string;
  /**
   * "withholding": the least-to-keep summary, which `TradeCheck.withholding` carries in full (a page shows one of them).
   * "exception": the mid-level or DPE a side's verdict leans on (its condition, when another team's MLE is not read).
   * "reversal": the 48-hour note every check carries (Pg. 6).
   */
  about?: "withholding" | "exception" | "reversal";
  /**
   * The verdict holds only if this is so: another team's mid-level, never read, must be unused (Kyle, Dec 5 2026:
   * "Legal if MLE unused", and he confirms with that team before sending). Whatever carries a "legal" on to a pitch or
   * an accept carries this text with it (audit D-16).
   */
  condition?: true;
}

export interface SideCheck {
  team: string;
  verdict: CapVerdict;
  payrollBefore?: number;
  payrollAfter?: number;
  bandBefore?: CapBand;
  band?: CapBand;
  /** Salary counted for matching (two-ways out). */
  matchOut: number;
  matchIn: number;
  /** The most incoming salary the rule allows, when the rule is a share. */
  allowedIn?: number;
  /** The rule applied, in plain words. */
  rule: string;
  cite?: string;
  /** The league fee on the payroll before and after the trade, at this season's tiers. */
  feeBefore?: number;
  feeAfter?: number;
  /** Year-1 salary this team keeps on what it sends, and the other team keeps on what this team gets. */
  keeps?: number;
  keptByOther?: number;
  /** Both readings of provision withheld-salary, when the trade withholds salary on either side. */
  readings?: Record<WithholdReading, ReadingCheck>;
  /** The exception the matching rests on (Pg. 9-10), when it needs one. */
  exception?: TradeException;
}

/** One side's salary matching under one reading of provision withheld-salary. */
export interface ReadingCheck {
  verdict: "legal" | "illegal" | "unclear";
  rule: string;
  matchOut: number;
  matchIn: number;
  allowedIn?: number;
}

/**
 * The least year-1 salary `keeper` would have to keep on what it sends for `fits`'s matching to pass, under one reading
 * of provision withheld-salary (CBA Pg. 5: up to 50% of a player's), with both teams' payroll, band and league fee after.
 * `amount` 0: that reading fits with nothing kept. No `amount`: nothing up to the CBA's share fits (`why`).
 */
export interface WithholdFit {
  keeper: string;
  fits: string;
  reading: WithholdReading;
  amount?: number;
  /** Who the amount is kept on (one player when one is enough, else the largest salaries first). */
  on?: Array<{ id: string; name: string; amount: number }>;
  after?: Array<{ team: string; payroll: number; band: CapBand; fee: number }>;
  /** The trade's matching at that amount: legal, or unclear on another open point. */
  verdict?: "legal" | "unclear";
  why?: string;
}

export interface TradeCheck {
  verdict: CapVerdict;
  sides: [SideCheck, SideCheck];
  findings: CapFinding[];
  /** For a team whose matching fails with nothing kept: the least the other team would have to keep, each reading. */
  withholding?: WithholdFit[];
}

const SEVERITY: Record<CapVerdict, number> = { legal: 0, unknown: 1, unclear: 2, illegal: 3 };
const worst = (vs: readonly CapVerdict[]): CapVerdict => vs.reduce<CapVerdict>((w, v) => (SEVERITY[v] > SEVERITY[w] ? v : w), "legal");
const sum = (cs: readonly CapContract[]) => cs.reduce((s, c) => s + (c.salary ?? 0), 0);
const names = (cs: readonly CapContract[]) => cs.map((c) => c.name).join(", ");

/** Within apron #2, can every incoming contract be paired with its own outgoing one of at least its salary? */
export function pairsOneForOne(out: readonly number[], inc: readonly number[]): boolean {
  if (inc.length > out.length) return false;
  const o = [...out].sort((a, b) => b - a);
  const i = [...inc].sort((a, b) => b - a);
  // Nested neighbourhoods: pairing the k-th largest with the k-th largest is a matching whenever one exists.
  return i.every((v, k) => o[k]! >= v);
}

/** Could the incoming contracts be split among the outgoing ones, each outgoing covering the sum it takes (one-for-many)? */
export function coversOneForMany(out: readonly number[], inc: readonly number[]): boolean {
  if (inc.length > 8 || out.length > 8) return false;
  const left = [...out];
  const items = [...inc].sort((a, b) => b - a);
  const place = (k: number): boolean => {
    if (k === items.length) return true;
    for (let j = 0; j < left.length; j++) {
      if (left[j]! >= items[k]!) {
        left[j]! -= items[k]!;
        if (place(k + 1)) return true;
        left[j]! += items[k]!;
      }
    }
    return false;
  };
  return place(0);
}

interface RuleResult {
  verdict: "legal" | "illegal" | "unclear";
  rule: string;
  cite: string;
  allowedIn?: number;
  /** Incoming salary over the allowance (for the withholding hint). */
  excess?: number;
  exception?: TradeException;
}

/** What a contract counts for in matching and on the receiver's books: a sign-and-trade's new salary, else his salary. */
const matchSalary = (c: CapContract) => c.signAndTrade?.salary ?? c.salary;
const sumMatch = (cs: readonly CapContract[]) => cs.reduce((s, c) => s + (matchSalary(c) ?? 0), 0);
const UNDER_TAX: ReadonlySet<CapBand> = new Set(["below-floor", "under-cap", "over-cap"]);

/** Every way to put each incoming contract either under the exception or with the outgoing salary (at most 2^12). */
function splits<T>(items: readonly T[]): Array<{ m: T[]; rest: T[] }> {
  const n = Math.min(items.length, 12);
  const out: Array<{ m: T[]; rest: T[] }> = [];
  for (let mask = 1; mask < 1 << n; mask++) {
    const m: T[] = [];
    const rest: T[] = [];
    items.forEach((x, i) => ((i < n && mask & (1 << i)) ? m : rest).push(x));
    out.push({ m, rest });
  }
  return out;
}

/**
 * When the band's rule fails: the full mid-level as a trade exception (Pg. 9; a team under the tax line, the incoming
 * players it takes fitting under its unused part, the rest matched by outgoing salary when the trade may be parsed), else
 * an approved DPE (Pg. 10; one expiring contract below it, alone). Never both: neither is aggregated with another tool.
 */
function withExceptions(cap: Cap, side: CapTradeSide, band: CapBand, out: readonly CapContract[], inc: readonly CapContract[], r: RuleResult): RuleResult {
  if (r.verdict !== "illegal") return r;
  const rule = cap.mleTradeException;
  if (rule && side.mle && side.mle.unused > 0 && UNDER_TAX.has(band)) {
    const room = side.mle.unused;
    const ways = splits(inc.filter((c) => (c.salary ?? 0) > 0))
      .filter((w) => sum(w.m) <= room && (rule.value.parse || w.rest.length === 0))
      .map((w) => ({ ...w, r: bandRule(cap, band, out, w.rest) }))
      .filter((w) => w.r.verdict === "legal")
      .sort((x, y) => sum(x.m) - sum(y.m));
    const w = ways[0];
    if (w) {
      const used = sum(w.m);
      const left = side.mle.known ? `${money(room)} unused` : `if ${money(used)} of it is unused`;
      const text = w.rest.length
        ? `parsed in two (Pg. 9 Simultaneous Trades): ${names(w.rest)} matched by outgoing salary (${w.r.rule}); ${names(w.m)} (${money(used)}) under its mid-level as a trade exception (${left})`
        : `${names(w.m)} (${money(used)}) under its mid-level as a trade exception (${left}), no salary matched`;
      return { verdict: "legal", rule: text, cite: cite(rule), exception: { kind: "mle", amount: used, players: w.m.map((c) => c.name), known: side.mle.known } };
    }
  }
  if (cap.dpe && side.dpe) {
    const dpe = side.dpe;
    let unclear: RuleResult | undefined;
    for (const c of [...inc].filter((x) => (x.salary ?? 0) < dpe.amount).sort((x, y) => (y.salary ?? 0) - (x.salary ?? 0))) {
      const rest = inc.filter((x) => x !== c);
      const restRule = rest.length ? bandRule(cap, band, out, rest) : undefined;
      if (restRule && restRule.verdict !== "legal") continue;
      const exception: TradeException = { kind: "dpe", amount: c.salary ?? 0, players: [c.name], known: true };
      const head = `${c.name} (${money(c.salary ?? 0)}) under the DPE for ${dpe.player} (${money(dpe.amount)})`;
      if (c.through === undefined) {
        unclear ??= { verdict: "unclear", rule: `${head}, if his contract expires this season (the DPE takes only an expiring one; his contract's end is not known here)`, cite: cite(cap.dpe), exception };
        continue;
      }
      if (c.through !== cap.season) continue;
      if (restRule) {
        unclear ??= { verdict: "unclear", rule: `${head}, with ${names(rest)} matched by outgoing salary (${restRule.rule}): the CBA writes the parsing for the mid-level, not the DPE (ask the commissioner)`, cite: cite(cap.dpe), exception };
        continue;
      }
      return { verdict: "legal", rule: `${head}: an expiring contract below it, one player, no salary matched`, cite: cite(cap.dpe), exception };
    }
    if (unclear) return unclear;
  }
  return r;
}

function bandRule(cap: Cap, band: CapBand, out: readonly CapContract[], inc: readonly CapContract[]): RuleResult {
  const matchOut = sum(out);
  const matchIn = sum(inc);
  if ((band === "under-cap" || band === "below-floor") && cap.underCapRoom.value) {
    return { verdict: "legal", rule: `under the soft cap after the trade, so its room takes ${money(matchIn)} in`, cite: cite(cap.underCapRoom) };
  }
  if (band === "apron2" && cap.apron2NoAggregation.value) {
    if (matchIn > matchOut) return { verdict: "illegal", rule: `within apron #2 it may take back no more than it sends: ${money(matchIn)} in for ${money(matchOut)} out`, cite: cite(cap.apron2NoAggregation), allowedIn: matchOut, excess: matchIn - matchOut };
    const o = out.map((c) => c.salary ?? 0);
    const i = inc.map((c) => c.salary ?? 0);
    if (pairsOneForOne(o, i)) return { verdict: "legal", rule: `within apron #2: each incoming contract is covered by its own outgoing one (${money(matchIn)} in for ${money(matchOut)} out)`, cite: cite(cap.apron2NoAggregation), allowedIn: matchOut };
    if (coversOneForMany(o, i)) return { verdict: "unclear", rule: `within apron #2: one outgoing contract would cover several incoming ones; the CBA does not say whether that counts as aggregation (ask the commissioner: provision apron2-one-for-many)`, cite: cite(cap.apron2NoAggregation), allowedIn: matchOut };
    return { verdict: "illegal", rule: `within apron #2 salaries cannot be aggregated: ${names(inc)} cannot each be covered by a single outgoing contract`, cite: cite(cap.apron2NoAggregation), allowedIn: matchOut };
  }
  if (band === "apron1" || band === "apron2") {
    const allowed = cap.apron1Share.value * matchOut;
    const pct = Math.round(cap.apron1Share.value * 100);
    return { verdict: matchIn <= allowed ? "legal" : "illegal", rule: `within apron #${band === "apron2" ? 2 : 1}: up to ${pct}% of outgoing, ${money(allowed)} for ${money(matchOut)} out; takes ${money(matchIn)}`, cite: cite(cap.apron1Share), allowedIn: allowed, excess: Math.max(0, matchIn - allowed) };
  }
  const { share, plus } = cap.match.value;
  const allowed = share * matchOut + plus;
  return { verdict: matchIn <= allowed ? "legal" : "illegal", rule: `${Math.round(share * 100)}% + ${money(plus)} of outgoing: up to ${money(allowed)} for ${money(matchOut)} out; takes ${money(matchIn)}`, cite: cite(cap.match), allowedIn: allowed, excess: Math.max(0, matchIn - allowed) };
}

/** On FODS's payroll: two-way and G-League contracts are not (provision g-league-salaries). */
const onPayroll = (c: CapContract) => !c.twoWay && !c.gLeague;
/** What the sender keeps of a contract: only a payroll contract's withholding moves a payroll. */
const keptOf = (c: CapContract) => (onPayroll(c) && c.withheld !== undefined && c.withheld > 0 ? c.withheld : 0);
const sumKept = (cs: readonly CapContract[]) => cs.reduce((s, c) => s + keptOf(c), 0);

/** A side's matching under one reading, its payroll after (the league's books) and the band it is judged in. */
interface Judged {
  r: RuleResult;
  payrollAfter: number;
  bandBefore: CapBand;
  band: CapBand;
  matchOut: number;
  matchIn: number;
  /** The verdict on the other band basis, when that band differs (provision trade-band-basis). */
  alt?: { band: CapBand; r: RuleResult };
}

/** `side.payroll` and every salary must be known. */
function judge(cap: Cap, side: CapTradeSide, incoming: readonly CapContract[], reading: WithholdReading): Judged {
  const inMatching = (c: CapContract) => cap.twoWaysInMatching.value || !c.twoWay;
  const fig = (c: CapContract): CapContract => ({ ...c, salary: (matchSalary(c) ?? 0) - (reading === "reduced" ? keptOf(c) : 0) });
  const out = side.gives.filter(inMatching).map(fig);
  const inc = incoming.filter(inMatching).map(fig);
  // The league's books (provision withheld-salary): what the sender keeps stays on its payroll this season. A
  // sign-and-trade leaves the sender's books at his hold and joins the receiver's at his new salary.
  const payrollAfter = side.payroll! - sum(side.gives.filter(onPayroll)) + sumKept(side.gives) + sumMatch(incoming.filter(onPayroll)) - sumKept(incoming);
  const bandBefore = capBand(cap, side.payroll!);
  const band = capBand(cap, cap.bandAfterTrade.value ? payrollAfter : side.payroll!);
  const ruleIn = (b: CapBand, o: readonly CapContract[], i: readonly CapContract[]) => withExceptions(cap, side, b, o, i, bandRule(cap, b, o, i));
  let r = ruleIn(band, out, inc);
  // The open provision must not decide a verdict (audit BUG-095): G-League salaries are left out of the payroll (FODS's
  // reading) yet counted for matching here. When the matching verdict would differ with them left out too, the answer
  // is the commissioner's, as for apron2-one-for-many.
  const gLeagueMatched = [...out, ...inc].filter((c) => c.gLeague && !c.twoWay);
  if (gLeagueMatched.length) {
    const without = ruleIn(band, out.filter((c) => !c.gLeague), inc.filter((c) => !c.gLeague));
    if (without.verdict !== r.verdict) {
      r = { ...r, verdict: "unclear", rule: `${names(gLeagueMatched)} ${gLeagueMatched.length > 1 ? "are" : "is"} in a G-League unit: counting ${gLeagueMatched.length > 1 ? "those salaries" : "that salary"} for matching the trade is ${r.verdict} (${r.rule}); left out, as FODS leaves ${gLeagueMatched.length > 1 ? "them" : "it"} out of payroll, it is ${without.verdict} (${without.rule}). Whether G-League salaries count is not written (ask the commissioner: provision g-league-salaries)` };
    }
  }
  const other = cap.bandAfterTrade.value ? bandBefore : capBand(cap, payrollAfter);
  return { r, payrollAfter, bandBefore, band, matchOut: sum(out), matchIn: sum(inc), ...(other !== band ? { alt: { band: other, r: ruleIn(other, out, inc) } } : {}) };
}

const readingOf = (j: Judged): ReadingCheck => ({ verdict: j.r.verdict, rule: j.r.rule, matchOut: j.matchOut, matchIn: j.matchIn, ...(j.r.allowedIn !== undefined ? { allowedIn: j.r.allowedIn } : {}) });

function checkSide(rs: Ruleset, cap: Cap, side: CapTradeSide, incoming: readonly CapContract[], withholds: boolean, findings: CapFinding[]): SideCheck {
  const inMatching = (c: CapContract) => cap.twoWaysInMatching.value || !c.twoWay;
  const out = side.gives.filter(inMatching);
  const inc = incoming.filter(inMatching);
  const base = { team: side.team, matchOut: sumMatch(out), matchIn: sumMatch(inc) };
  const twoWays = [...side.gives, ...incoming].filter((c) => c.twoWay);
  if (twoWays.length && !cap.twoWaysInMatching.value) findings.push({ level: "note", team: side.team, text: `${names(twoWays)}: two-way contract${twoWays.length > 1 ? "s" : ""}, left out of salary matching`, cite: cite(cap.twoWaysInMatching) });
  // G-League contracts, both ways alike (audit BUG-063: an incoming one was added to the payroll after the trade while an
  // outgoing one was never taken off). FODS's payroll leaves the G-League unit out, so the payroll after the trade does
  // too, each way, and the open point is noted for whichever direction moves one (provision g-league-salaries).
  const gLeagueOut = side.gives.filter((c) => c.gLeague && !c.twoWay);
  if (gLeagueOut.length) findings.push({ level: "note", team: side.team, text: `${names(gLeagueOut)} ${gLeagueOut.length > 1 ? "are" : "is"} in the G-League unit, which FODS leaves out of payroll; whether those salaries count is not written (provision g-league-salaries)` });
  const gLeagueIn = incoming.filter((c) => c.gLeague && !c.twoWay);
  if (gLeagueIn.length) findings.push({ level: "note", team: side.team, text: `${names(gLeagueIn)} ${gLeagueIn.length > 1 ? "come" : "comes"} from a G-League unit, which FODS leaves out of payroll, so ${side.team}'s payroll after the trade leaves ${gLeagueIn.length > 1 ? "them" : "him"} out; whether those salaries count is not written (provision g-league-salaries)` });
  const unknown = [...out, ...inc].filter((c) => matchSalary(c) === undefined);
  if (unknown.length) {
    const text = `salary not known for ${names(unknown)}`;
    findings.push({ level: "unknown", team: side.team, text });
    return { ...base, verdict: "unknown", rule: text };
  }
  if (side.payroll === undefined) {
    const text = `${side.team}'s payroll is not known`;
    findings.push({ level: "unknown", team: side.team, text });
    return { ...base, verdict: "unknown", rule: text };
  }
  // With salary withheld on either side: the commissioner's reading when ruled (Dec 7 2026: "only part that moves"),
  // else both readings (provision withheld-salary): the same verdict stands; two different ones are the
  // commissioner's to settle, never a guess. Payrolls and bands are the same on either reading.
  const ruled = withholds && cap.withheldMatching ? cap.withheldMatching.value : undefined;
  const full = judge(cap, side, incoming, ruled ?? "full");
  const reduced = withholds && !ruled ? judge(cap, side, incoming, "reduced") : undefined;
  let verdict: SideCheck["verdict"] = full.r.verdict;
  let rule = ruled ? `matching ${WITHHOLD_READING_LABEL[ruled]} (the commissioner's ruling): ${full.r.rule}` : full.r.rule;
  if (reduced) {
    if (reduced.r.verdict !== full.r.verdict) verdict = "unclear";
    if (reduced.r.rule !== full.r.rule) rule = `matching ${WITHHOLD_READING_LABEL.full}, ${full.r.verdict}: ${full.r.rule}; ${WITHHOLD_READING_LABEL.reduced}, ${reduced.r.verdict}: ${reduced.r.rule}${verdict === "unclear" && full.r.verdict !== "unclear" && reduced.r.verdict !== "unclear" ? ". Which figure the matching uses when salary is withheld is not written (ask the commissioner: provision withheld-salary)" : ""}`;
  }
  const cited = full.r.cite;
  if (verdict !== "legal") findings.push({ level: verdict, team: side.team, text: `${side.team}: ${rule}`, cite: cited });
  // The mid-level's room is read only for the Hawks: for another team the check is legal on a named condition (Kyle,
  // Dec 5 2026: "Legal if MLE unused").
  const exception = full.r.exception ?? reduced?.r.exception;
  if (exception?.kind === "mle" && cap.mleTradeException) {
    findings.push({
      level: "note",
      team: side.team,
      text: exception.known
        ? `${side.team} takes ${exception.players.join(", ")} under its mid-level as a trade exception (${money(exception.amount)}): that much of it can no longer sign free agents (Pg. 9)`
        : `${side.team}: legal if its mid-level has at least ${money(exception.amount)} unused, used as a trade exception for ${exception.players.join(", ")} (FODS shows a team's MLE only on its own My Team page${cap.mleAmount ? `; the full MLE is ${money(cap.mleAmount.value)}` : ""}). Confirm with ${side.team} before sending; used this way it cannot sign free agents (Pg. 9)`,
      cite: cite(cap.mleTradeException),
      about: "exception",
      ...(exception.known ? {} : { condition: true as const }),
    });
  } else if (exception?.kind === "dpe" && cap.dpe && verdict === "legal") {
    findings.push({ level: "note", team: side.team, text: `${side.team} takes ${exception.players.join(", ")} under its DPE (${money(exception.amount)}): the DPE is then used (Pg. 10)`, cite: cite(cap.dpe), about: "exception" });
  }
  // Sign-and-trades (Pg. 5-6): the receiver ends below apron #1; a sender above apron #2 takes no salary back; an RFA
  // who signed with another team goes only to it.
  const st = cap.signAndTrade;
  const sAndTIn = incoming.filter((c) => c.signAndTrade);
  const sAndTOut = side.gives.filter((c) => c.signAndTrade);
  if (st && (sAndTIn.length || sAndTOut.length)) {
    const where = cite(st);
    // Over, not at: the CBA's Salary Bands table puts apron1 itself in the tax band and starts Tax Apron #1 one dollar
    // above it, as `capBand` reads it (audit BUG-010).
    if (sAndTIn.length && full.payrollAfter > cap.bands.apron1) {
      verdict = "illegal";
      findings.push({ level: "illegal", team: side.team, text: `${side.team} would end at ${money(full.payrollAfter)}, over apron #1 (${money(cap.bands.apron1)}): a team cannot take ${names(sAndTIn)} by sign-and-trade if it would leave them over the first apron`, cite: where });
    }
    for (const c of sAndTIn.filter((x) => x.signAndTrade!.offerSheetFrom && x.signAndTrade!.offerSheetFrom !== side.team)) {
      verdict = "illegal";
      findings.push({ level: "illegal", team: side.team, text: `${c.name} signed with ${c.signAndTrade!.offerSheetFrom} as an RFA: he can only be traded to them (the Deni Avdija rule)`, cite: where });
    }
    const salaryBack = sumMatch(incoming.filter(onPayroll));
    if (sAndTOut.length && full.bandBefore === "apron2" && salaryBack > 0) {
      verdict = "illegal";
      findings.push({ level: "illegal", team: side.team, text: `${side.team} is above apron #2: it may send ${names(sAndTOut)} out by sign-and-trade but take no salary back (${money(salaryBack)} would come back)`, cite: where });
    }
    for (const c of sAndTOut) findings.push({ level: "note", team: side.team, text: `${c.name}: a sign-and-trade, matched on his new contract (${money(c.signAndTrade!.salary)} in its first year)${c.salary !== undefined ? `; his ${money(c.salary)} hold leaves ${side.team}'s books` : ""}. It is signed through his agent, the trade partner and a commissioner, in the offseason: judged here on the payrolls given`, cite: where });
  }
  for (const [label, j] of [["", full], ...(reduced ? [[`, matching ${WITHHOLD_READING_LABEL.reduced}`, reduced] as const] : [])] as const) {
    if (j.alt && j.alt.r.verdict !== j.r.verdict) findings.push({ level: "note", team: side.team, text: `${side.team}: judged on the payroll ${cap.bandAfterTrade.value ? "before" : "after"} the trade (${CAP_BAND_LABEL[j.alt.band]})${label} it would be ${j.alt.r.verdict}: ${j.alt.r.rule} (provision trade-band-basis)`, cite: cite(cap.bandAfterTrade) });
  }
  if (side.mainRoster !== undefined) {
    const max = rs.roster.starters.reduce((s, x) => s + x.count, 0) + rs.roster.bench;
    const after = side.mainRoster - side.gives.filter((c) => !c.gLeague && !c.ir && !c.twoWay).length + incoming.filter((c) => !c.gLeague && !c.ir && !c.twoWay).length;
    if (after > max) findings.push({ level: "note", team: side.team, text: `${side.team} would have ${after} on the main roster (max ${max}): a corresponding move has to be posted with the trade, or it is reversed (Pg. 6 (A))`, cite: rs.roster.source.locator });
    else {
      // Two-ways are counted in their own unit, as FODS shows them; the CBA's "Maximum: 15 players (includes two-ways)"
      // may count them toward the 15 too. Not guessed: said when it is what would put the team over (audit, Nov 24).
      const twoWaysIn = incoming.filter((c) => c.twoWay && !c.ir).length - side.gives.filter((c) => c.twoWay && !c.ir).length;
      if (twoWaysIn > 0 && after + twoWaysIn > max) {
        findings.push({ level: "note", team: side.team, text: `${side.team} would have ${after} on the main roster, ${after + twoWaysIn} if the two-way contract${twoWaysIn > 1 ? "s" : ""} it takes count toward the 15 (the CBA says "includes two-ways"; FODS keeps two-ways in their own unit): ask the commissioner (provision two-ways-main-roster)`, cite: rs.roster.source.locator });
      }
    }
  }
  const keeps = sumKept(side.gives);
  const keptByOther = sumKept(incoming);
  return {
    ...base,
    // On the commissioner's reading the matched figures are the salaries that move.
    ...(ruled ? { matchOut: full.matchOut, matchIn: full.matchIn } : {}),
    verdict,
    payrollBefore: side.payroll,
    payrollAfter: full.payrollAfter,
    bandBefore: full.bandBefore,
    band: full.band,
    ...(full.r.allowedIn !== undefined ? { allowedIn: full.r.allowedIn } : {}),
    rule,
    cite: cited,
    feeBefore: taxBill(cap, side.payroll).fee,
    feeAfter: taxBill(cap, full.payrollAfter).fee,
    ...(keeps ? { keeps } : {}),
    ...(keptByOther ? { keptByOther } : {}),
    ...(reduced ? { readings: { full: readingOf(full), reduced: readingOf(reduced) } } : {}),
    ...(exception ? { exception } : {}),
  };
}

/**
 * The least `keeper` would have to keep on what it sends for `receiver`'s matching to stop failing, under one reading:
 * each payroll player it sends alone (up to the CBA's share of his year-1 salary), the least of those; when none is
 * enough alone, the largest salaries first. Whatever `keeper` already keeps is set aside: this is the least from nothing.
 * More kept only lowers what `receiver` takes on and its payroll (a band no stricter), and only raises `keeper`'s payroll
 * and, on the reduced figures, lowers what it sends: so the least that fits `receiver` is found by halving, and if
 * `keeper` fails there it fails at any more.
 */
function leastToKeep(cap: Cap, keeper: CapTradeSide, receiver: CapTradeSide, reading: WithholdReading): WithholdFit {
  const share = cap.withholdMaxShare.value;
  const head = { keeper: keeper.team, fits: receiver.team, reading };
  const bare = keeper.gives.map(({ withheld: _w, ...c }) => c as CapContract);
  // A sign-and-trade goes on a new contract; its `salary` is the hold leaving the books, so keeping half of it is no
  // offer (Dec 5 2026: Kuzma signed at $20M was shown "keep at least $14.186M", half his $35M hold). Not searched.
  const players = bare.filter((c) => onPayroll(c) && !c.signAndTrade && (c.salary ?? 0) > 0).sort((x, y) => y.salary! - x.salary!);
  const withKept = (amounts: ReadonlyMap<string, number>): CapTradeSide => ({ ...keeper, gives: bare.map((c) => (amounts.get(c.id) ? { ...c, withheld: amounts.get(c.id)! } : c)) });
  const receiverAt = (k: CapTradeSide) => judge(cap, receiver, k.gives, reading);
  const fitsAt = (k: CapTradeSide) => receiverAt(k).r.verdict !== "illegal";
  const capOf = (c: CapContract) => Math.floor(share * c.salary!);
  // A plan spreads a total over its players, each up to its cap, in order.
  const spread = (plan: readonly CapContract[], total: number) => {
    const m = new Map<string, number>();
    let left = total;
    for (const c of plan) {
      const x = Math.min(left, capOf(c));
      if (x > 0) m.set(c.id, x);
      left -= x;
    }
    return m;
  };
  if (fitsAt(withKept(new Map()))) return { ...head, amount: 0, on: [], ...afterAt(cap, withKept(new Map()), receiver, reading) };
  const least = (plan: readonly CapContract[]): number | undefined => {
    const most = plan.reduce((t, c) => t + capOf(c), 0);
    if (most <= 0 || !fitsAt(withKept(spread(plan, most)))) return undefined;
    let lo = 0;
    let hi = most;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (fitsAt(withKept(spread(plan, mid)))) hi = mid;
      else lo = mid;
    }
    // Rounded up to $1,000, as it would be posted; never past the most the plan may keep.
    return Math.min(most, Math.ceil(hi / 1000) * 1000);
  };
  let best: { plan: CapContract[]; amount: number } | undefined;
  for (const p of players) {
    const a = least([p]);
    if (a !== undefined && (!best || a < best.amount)) best = { plan: [p], amount: a };
  }
  if (!best && players.length > 1) {
    const a = least(players);
    if (a !== undefined) best = { plan: players, amount: a };
  }
  const pct = Math.round(share * 100);
  if (!best) {
    const atMost = withKept(spread(players, players.reduce((t, c) => t + capOf(c), 0)));
    const r = players.length ? receiverAt(atMost).r : undefined;
    const whose = `${players.map((c) => `${c.name}'s`).join(" and ")} year-1 salar${players.length > 1 ? "ies" : "y"}`;
    const signed = bare.filter((c) => c.signAndTrade);
    const none = signed.length ? `${keeper.team} sends no salary on its payroll to keep but by sign-and-trade (${names(signed)}: a new contract, not withheld here)` : `${keeper.team} sends no salary on its payroll to keep`;
    return { ...head, why: players.length ? `nothing up to ${pct}% of ${whose} fits ${receiver.team}: keeping the most, ${r!.rule}` : none };
  }
  const k = withKept(spread(best.plan, best.amount));
  const own = judge(cap, k, receiver.gives, reading).r;
  if (own.verdict === "illegal") return { ...head, why: `keeping ${money(best.amount)} would make ${keeper.team}'s own matching fail: ${own.rule}` };
  const on = [...spread(best.plan, best.amount)].map(([id, amount]) => ({ id, name: bare.find((c) => c.id === id)!.name, amount }));
  return { ...head, amount: best.amount, on, ...afterAt(cap, k, receiver, reading) };
}

function afterAt(cap: Cap, keeper: CapTradeSide, receiver: CapTradeSide, reading: WithholdReading): Pick<WithholdFit, "after" | "verdict"> {
  const jk = judge(cap, keeper, receiver.gives, reading);
  const jr = judge(cap, receiver, keeper.gives, reading);
  const row = (team: string, j: Judged) => ({ team, payroll: j.payrollAfter, band: capBand(cap, j.payrollAfter), fee: taxBill(cap, j.payrollAfter).fee });
  return { after: [row(keeper.team, jk), row(receiver.team, jr)], verdict: jk.r.verdict === "legal" && jr.r.verdict === "legal" ? "legal" : "unclear" };
}

/** The finding for one keeper's fits: the least to keep on each reading, plainly, and the open provision. */
function fitText(fits: readonly WithholdFit[], cap: Cap): string {
  const f0 = fits[0]!;
  const parts = fits.map((f) => {
    const how = WITHHOLD_READING_LABEL[f.reading];
    if (f.amount === undefined) return `matching ${how}, no: ${f.why}`;
    if (f.amount === 0) return `matching ${how}, it fits with nothing kept`;
    const mine = f.after!.find((x) => x.team === f.keeper)!;
    const theirs = f.after!.find((x) => x.team === f.fits)!;
    const on = f.on!.length === 1 ? `${money(f.amount)} of ${f.on![0]!.name}` : `${money(f.amount)} (${f.on!.map((o) => `${money(o.amount)} of ${o.name}`).join(", ")})`;
    return `matching ${how}, ${f.keeper} would have to keep at least ${on}: ${f.fits} ${money(theirs.payroll)} after (${CAP_BAND_LABEL[theirs.band]}), ${f.keeper} ${money(mine.payroll)} (fee $${mine.fee.toFixed(2)})${f.verdict === "unclear" ? ", still unclear on another open point" : ""}`;
  });
  const how = cap.withheldMatching ? `Matching counts only ${cap.withheldMatching.value === "reduced" ? "the part that moves" : "the full salaries"} (the commissioner's ruling)` : "How withheld salary counts in the matching is not written (provision withheld-salary)";
  return `${f0.fits} would fit if ${f0.keeper} withheld year-1 salary (up to ${Math.round(cap.withholdMaxShare.value * 100)}% of a player's): ${parts.join("; ")}. ${how}`;
}

const pickKey = (p: DraftPick) => `${p.year}|${p.round}|${p.from}`;
export const pickLabel = (p: DraftPick) => `${p.year} ${p.round === 1 ? "1st" : "2nd"} (${p.from})`;

/**
 * The drafts the Stepien rule looks at: the cap season's next draft through `yearsOut` drafts out. Given the day
 * ("YYYY-MM-DD"), from June 1 of the next draft's year (the draft has no fixed date, CBA Pg. 11, and is held in late
 * June) that draft is taken as held until the cap season is rolled by hand: the horizon starts a draft later and runs
 * one draft further (audit BUG-058 of Dec 27: after the 2027 draft a team missing only its 2028 1st showed a gap
 * "2027-2028", and 2034 was never looked at). `checkTradeSalary` keeps both readings and calls what turns on the
 * draft's date unknown.
 */
export function stepienHorizon(cap: Cap, date?: string): { first: number; last: number; shifted: boolean } {
  const start = Number(cap.season.slice(0, 4));
  const shifted = date !== undefined && date >= `${start + 1}-06-01`;
  const by = shifted ? 1 : 0;
  return { first: start + 1 + by, last: start + cap.picks.yearsOut + by, shifted };
}

/**
 * Consecutive draft pairs inside the tradeable horizon with no 1st-round pick (the Stepien rule, Pg. 5); with the day,
 * the horizon of `stepienHorizon` (a draft later from June 1 of the next draft's year).
 */
export function stepienGaps(cap: Cap, owned: readonly DraftPick[], date?: string): Array<[number, number]> {
  const { first, last } = stepienHorizon(cap, date);
  return gapsIn(owned, first, last);
}

function gapsIn(owned: readonly DraftPick[], first: number, last: number): Array<[number, number]> {
  const has = new Set(owned.filter((p) => p.round === 1).map((p) => p.year));
  const gaps: Array<[number, number]> = [];
  for (let y = first; y < last; y++) if (!has.has(y) && !has.has(y + 1)) gaps.push([y, y + 1]);
  return gaps;
}

function checkPicks(cap: Cap, side: CapTradeSide, getsPicks: readonly DraftPick[], band: CapBand | undefined, findings: CapFinding[], date: string, terms: { sends: readonly PickTerm[]; gets: readonly PickTerm[] } = { sends: [], gets: [] }): void {
  const start = Number(cap.season.slice(0, 4));
  const plain = side.givesPicks ?? [];
  // Every pick the team might part with: the plain ones and each pick a protected pick's chain or a swap names (one
  // of a chain conveys, a swap's pick conveys if it is the better). Each is the team's to send, inside the horizon.
  const termPicks = terms.sends.flatMap(pickTermPicks);
  const gives = [...plain, ...termPicks];
  const swapsGot = terms.gets.filter((t): t is Extract<PickTerm, { kind: "swap" }> => t.kind === "swap");
  // A pick sent twice (plain and in a term, or in two terms) is no trade (a swap on a swap is not built here).
  const counts = new Map<string, number>();
  for (const p of gives) counts.set(pickKey(p), (counts.get(pickKey(p)) ?? 0) + 1);
  for (const [k, n] of counts) if (n > 1) findings.push({ level: "illegal", team: side.team, text: `${side.team} sends ${pickLabel(gives.find((g) => pickKey(g) === k)!)} twice (plain or in more than one protection or swap)` });
  // The season's draft has no fixed date (announced each offseason, CBA Pg. 11): from June 1 of its year until the cap
  // season is rolled by hand, it may already have been held, so the horizon may be one draft later than the season says.
  // What turns on that is unknown, never illegal (audit, Nov 24).
  const nextDraft = start + 1;
  const draftMayBeHeld = date >= `${nextDraft}-06-01`;
  const mayBeHeld = `the ${nextDraft} draft may already have been held (the cap season is still ${cap.season}): checked again once it is rolled`;
  // Each pick once, for the team sending it: the other side's check reads the same pick as its own gives (audit BUG-220).
  // A swap's other pick is the receiver's own, checked here on the receiver's side.
  for (const p of [...gives, ...swapsGot.map((t) => t.with)]) {
    if (p.year > start + cap.picks.yearsOut) {
      const oneLater = draftMayBeHeld && p.year === start + cap.picks.yearsOut + 1;
      findings.push({ level: oneLater ? "unknown" : "illegal", team: side.team, text: `${pickLabel(p)} is more than ${cap.picks.yearsOut} drafts out${oneLater ? `, unless ${mayBeHeld}` : ""}`, cite: cite(cap.picks) });
    }
    // A pick from a draft already held is no pick (audit B-43): the cap season's own draft year and every one before it
    // were held before the season began. The next draft has no date in the ruleset or the calendar, so from June 1 of
    // its year it is unknown, never a guess.
    if (p.year <= start) findings.push({ level: "illegal", team: side.team, text: `${pickLabel(p)}: the ${p.year} draft has already been held (the cap season is ${cap.season})`, cite: cite(cap.picks) });
    else if (draftMayBeHeld && p.year === nextDraft) findings.push({ level: "unknown", team: side.team, text: `${pickLabel(p)}: ${mayBeHeld}`, cite: cite(cap.picks) });
  }
  const frozen = start + cap.apron2FrozenPickYearsOut.value;
  if (band === "apron2") {
    for (const p of gives.filter((g) => g.year === frozen)) findings.push({ level: "illegal", team: side.team, text: `${side.team} is within apron #2 after the trade, so its ${frozen} picks are frozen: ${pickLabel(p)} cannot go`, cite: cite(cap.apron2FrozenPickYearsOut) });
  }
  const firsts = [...plain.filter((p) => p.round === 1), ...terms.sends.filter((t) => t.kind === "protected").flatMap(pickTermPicks).filter((p) => p.round === 1)];
  const mustOwn = [...gives, ...swapsGot.map((t) => t.with)];
  if (!side.ownedPicks) {
    if (cap.picks.stepien && firsts.length) findings.push({ level: "unknown", team: side.team, text: `${side.team}'s picks are not read, so the Stepien rule is not checked for the 1st-round pick${firsts.length > 1 ? "s" : ""} it sends`, cite: cite(cap.picks) });
    // Ownership cannot be told without the list (audit B-43): unknown, never legal on a pick nobody checked.
    if (mustOwn.length) findings.push({ level: "unknown", team: side.team, text: `${side.team}'s picks are not read, so it is not checked that it still owns ${uniq(mustOwn).map(pickLabel).join(", ")}` });
    return;
  }
  // A pick the team does not hold cannot go (audit B-43). The list is only as fresh as its read, so the text names it.
  const owned = new Set(side.ownedPicks.map(pickKey));
  const asOf = side.ownedPicksAsOf ? ` read ${side.ownedPicksAsOf}` : "";
  for (const p of uniq(mustOwn).filter((g) => !owned.has(pickKey(g)))) findings.push({ level: "illegal", team: side.team, text: `${side.team} does not own ${pickLabel(p)} by its pick list${asOf}: traded away already, or the list is out of date` });
  const protectedSent = terms.sends.filter((t) => t.kind === "protected");
  const protectedGot = terms.gets.filter((t) => t.kind === "protected");
  if (!cap.picks.stepien || !firsts.length) return;
  // The Stepien rule on every way the protections can resolve: a protected pick conveys one pick of its chain, or
  // nothing. A gap on every way is illegal; on some ways only, the rule's reading of an unresolved protection is the
  // commissioner's (provision pick-protection-open-points).
  const ways = (ts: readonly PickTerm[]): DraftPick[][] => ts.reduce<DraftPick[][]>((acc, t) => acc.flatMap((a) => pickTermOutcomes(t).map((o) => [...a, ...o])), [[]]);
  const sentWays = ways(protectedSent);
  const gotWays = ways(protectedGot);
  // Both readings of the next draft at once from June 1 (audit BUG-058): the horizon runs one draft further, and a gap
  // that exists only on one reading (starting at the next draft: before it is held; ending one draft past the cap
  // season's horizon: after) is unknown, never illegal.
  const horizonEnd = start + cap.picks.yearsOut + (draftMayBeHeld ? 1 : 0);
  const gapsOf = (picks: readonly DraftPick[]) => gapsIn(picks, start + 1, horizonEnd);
  const lastPairIfHeld = start + cap.picks.yearsOut;
  const before = new Set(gapsOf(side.ownedPicks).map((g) => g[0]));
  const plainGone = new Set(plain.map(pickKey));
  const gapsOn: Array<Set<number>> = [];
  const pairs = new Map<number, number>();
  for (const sent of sentWays) {
    for (const got of gotWays) {
      const gone = new Set([...plainGone, ...sent.map(pickKey)]);
      const after = [...side.ownedPicks.filter((p) => !gone.has(pickKey(p))), ...getsPicks, ...got];
      const gaps = new Set<number>();
      for (const [a, b] of gapsOf(after)) {
        if (before.has(a)) continue;
        gaps.add(a);
        pairs.set(a, b);
      }
      gapsOn.push(gaps);
    }
  }
  const everyWay = [...(gapsOn[0] ?? [])].filter((a) => gapsOn.every((g) => g.has(a)));
  const someWays = [...new Set(gapsOn.flatMap((g) => [...g]))].filter((a) => !everyWay.includes(a)).sort((x, y) => x - y);
  for (const a of everyWay) {
    const b = pairs.get(a)!;
    if (draftMayBeHeld && a === nextDraft) findings.push({ level: "unknown", team: side.team, text: `${side.team} would own no 1st-round pick in ${a} or ${b} (Stepien rule), but ${mayBeHeld}`, cite: cite(cap.picks) });
    else if (draftMayBeHeld && a === lastPairIfHeld) findings.push({ level: "unknown", team: side.team, text: `${side.team} would own no 1st-round pick in ${a} or ${b} (Stepien rule) once the ${nextDraft} draft is held, and ${mayBeHeld}`, cite: cite(cap.picks) });
    else findings.push({ level: "illegal", team: side.team, text: `${side.team} would own no 1st-round pick in ${a} or ${b} (Stepien rule)`, cite: cite(cap.picks) });
  }
  const named = [...protectedSent, ...protectedGot].map(pickTermLabel).join("; ");
  for (const a of someWays) {
    findings.push({ level: "unknown", team: side.team, text: `${side.team} would own no 1st-round pick in ${a} or ${pairs.get(a)!} on some ways ${named} can resolve: how the Stepien rule counts a protected pick before it resolves is not written (provision pick-protection-open-points)`, cite: cite(cap.picks) });
  }
}

const uniq = (ps: readonly DraftPick[]): DraftPick[] => [...new Map(ps.map((p) => [pickKey(p), p])).values()];

/** The term checks of both sides' protected picks and swaps (`picks.ts`), each for the team sending it. */
function checkTerms(cap: Cap, side: CapTradeSide, findings: CapFinding[]): void {
  for (const t of side.givesTerms ?? []) findings.push(...checkPickTerm(cap, t, side.team));
}

/** A real calendar day written "YYYY-MM-DD" (the checks compare dates as strings). */
function isIsoDay(d: unknown): d is string {
  if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
}

/**
 * What the check cannot work with (audit B-40): a date that is not a real "YYYY-MM-DD" day, or a salary, payroll or
 * exception amount that is not a finite number of dollars at or above 0. Comparisons with NaN are all false, so such an
 * input would land in the lowest band and read as legal; the answer is "cannot tell", never a guess.
 */
function badInputs(input: { date: string; a: CapTradeSide; b: CapTradeSide }): string[] {
  const bad: string[] = [];
  const amount = (v: number | undefined) => v === undefined || (typeof v === "number" && Number.isFinite(v) && v >= 0);
  if (!isIsoDay(input.date)) bad.push(`the trade's date "${String(input.date)}" is not a YYYY-MM-DD day`);
  for (const s of [input.a, input.b]) {
    if (!amount(s.payroll)) bad.push(`${s.team}'s payroll is not a dollar amount (${String(s.payroll)})`);
    for (const c of s.gives) {
      if (!amount(c.salary)) bad.push(`${c.name}'s salary is not a dollar amount (${String(c.salary)})`);
      if (c.signAndTrade && !amount(c.signAndTrade.salary)) bad.push(`${c.name}'s sign-and-trade salary is not a dollar amount (${String(c.signAndTrade.salary)})`);
    }
    if (s.mle && !amount(s.mle.unused)) bad.push(`${s.team}'s mid-level room is not a dollar amount (${String(s.mle.unused)})`);
    if (s.dpe && !amount(s.dpe.amount)) bad.push(`${s.team}'s Disabled Player Exception is not a dollar amount (${String(s.dpe.amount)})`);
    if (!amount(s.cashBudget)) bad.push(`${s.team}'s G-League budget is not a dollar amount (${String(s.cashBudget)})`);
  }
  return bad;
}

/**
 * Do the trade's salaries (and picks) work for both teams under the CBA? `a` receives what `b` gives and the other way
 * round. `date` is the Eastern day the trade would be made (the deadline and the Nov 15 rule).
 */
export function checkTradeSalary(rs: Ruleset, input: { date: string; a: CapTradeSide; b: CapTradeSide }): TradeCheck {
  const cap = rs.cap;
  if (!cap) throw new Error(`Ruleset ${rs.leagueId} has no cap block`);
  const findings: CapFinding[] = [];
  const { a, b, date } = input;
  const bad = badInputs(input);
  if (bad.length) {
    const text = `not checked: ${bad.join("; ")}`;
    const side = (s: CapTradeSide): SideCheck => ({ team: s.team, verdict: "unknown", matchOut: 0, matchIn: 0, rule: text });
    return { verdict: "unknown", sides: [side(a), side(b)], findings: [{ level: "unknown", text }] };
  }
  // The deadline is one season's (audit B-41). Once the ruleset says trading has reopened, the deadline no longer
  // refuses; once the season it belongs to has ended and no reopening date is written, the answer is the
  // commissioner's, never "illegal" for good. Either way this ruleset's cap numbers are still the old season's.
  const reopens = rs.trades.reopens;
  const ends = rs.trades.seasonEnds;
  if (rs.trades.deadline && date > rs.trades.deadline) {
    if (reopens && date >= reopens.date) findings.push({ level: "unclear", text: `trading reopened on ${reopens.date}, after the ${cap.season} deadline (${rs.trades.deadline}): the cap numbers here are still ${cap.season}'s until the ruleset is rolled`, cite: reopens.source.locator });
    else if (!reopens && ends && date > ends.date) findings.push({ level: "unclear", text: `after the ${cap.season} season's end (${ends.date}): the ruleset has no reopening date, so whether trading is open again is not known, and the cap numbers here are still ${cap.season}'s`, cite: ends.source.locator });
    else findings.push({ level: "illegal", text: `after the trade deadline (${rs.trades.deadline})${reopens ? `; trading reopens ${reopens.date}` : ""}`, cite: rs.trades.source.locator });
  }
  // Two sources, two deadlines (audit BUG-081): between them the answer is the commissioner's, never "legal".
  const earlier = rs.trades.disputedEarlierDeadline;
  if (earlier && date > earlier.date && (!rs.trades.deadline || date <= rs.trades.deadline)) {
    findings.push({
      level: "unclear",
      text: `after ${earlier.source.source}'s trade deadline (${earlier.date}) but not the CBA's (${rs.trades.deadline ?? "none"}): which governs is the commissioner's call (provision ${earlier.provision})`,
      cite: earlier.source.locator,
    });
  }
  const from = `${cap.season.slice(0, 4)}-${cap.offseasonSignedTradeableFrom.value}`;
  if (date < from) findings.push({ level: "note", text: `players signed or extended this offseason cannot be traded before ${from}; signing dates are not read, so check anyone who signed or extended since the summer`, cite: cite(cap.offseasonSignedTradeableFrom) });
  // Withheld salary (CBA Pg. 5): up to the share of a player's year-1 salary, on a contract on the payroll.
  const pct = Math.round(cap.withholdMaxShare.value * 100);
  for (const s of [a, b]) {
    for (const c of s.gives.filter((x) => x.withheld !== undefined && x.withheld !== 0)) {
      const w = c.withheld!;
      if (!(w > 0) || !Number.isFinite(w)) throw new Error(`${c.name}: a withheld salary must be a positive amount (got ${w})`);
      if (!onPayroll(c)) findings.push({ level: "note", team: s.team, text: `${c.name}: a ${c.twoWay ? "two-way" : "G-League"} contract is off FODS's payroll, so keeping part of it changes nothing here` });
      else if (c.salary !== undefined && w > cap.withholdMaxShare.value * c.salary) findings.push({ level: "illegal", team: s.team, text: `${s.team} would keep ${money(w)} of ${c.name}'s ${money(c.salary)}: more than ${pct}% of his year-1 salary`, cite: cite(cap.withholdMaxShare) });
      else if (c.salary !== undefined) findings.push({ level: "note", team: s.team, text: `${s.team} keeps ${money(w)} of ${c.name}'s ${money(c.salary)} year-1 salary: it stays on ${s.team}'s payroll as dead money this season, the rest goes with him, and his later seasons go whole (the league's books, FODS cap tables of Nov 21 2026)`, cite: cite(cap.withholdMaxShare) });
    }
  }
  // G-League cash (Pg. 6): at least the minimum, within the team's budget when known; it moves no payroll.
  const cashRule = cap.gLeagueCashMin;
  for (const [s, other] of [[a, b], [b, a]] as const) {
    const cash = s.cash ?? 0;
    if (cash < 0 || !Number.isFinite(cash)) throw new Error(`${s.team}: G-League cash must be a positive amount (got ${cash})`);
    const noCash = cap.gLeagueCashTradeable?.value === false;
    if (cash > 0 && noCash) findings.push({ level: "illegal", team: s.team, text: `${s.team} sends ${dollars(cash)} of G-League cash: G-League cash is no trade asset in this league`, cite: cite(cap.gLeagueCashTradeable!) });
    else if (cash > 0 && cashRule && cash < cashRule.value) findings.push({ level: "illegal", team: s.team, text: `${s.team} sends ${dollars(cash)} of G-League cash: at least ${dollars(cashRule.value)}`, cite: cite(cashRule) });
    else if (cash > 0 && s.cashBudget !== undefined && cash > s.cashBudget) findings.push({ level: "illegal", team: s.team, text: `${s.team} sends ${dollars(cash)} of G-League cash, more than its ${dollars(s.cashBudget)} G-League budget`, ...(cashRule ? { cite: cite(cashRule) } : {}) });
    else if (cash > 0) findings.push({ level: "note", team: s.team, text: `${s.team} sends ${dollars(cash)} of G-League cash: a consideration that moves no payroll`, ...(cashRule ? { cite: cite(cashRule) } : {}) });
    const sendsNothing = !s.gives.length && !(s.givesPicks ?? []).length && !(s.givesTerms ?? []).length && cash <= 0;
    if (sendsNothing && !noCash && (other.gives.length || (other.givesPicks ?? []).length || (other.givesTerms ?? []).length) && cashRule) findings.push({ level: "note", team: s.team, text: `${s.team} sends nothing: to take a contract without sending an asset, the CBA's way is at least ${dollars(cashRule.value)} of G-League cash`, cite: cite(cashRule) });
  }
  const withholds = [...a.gives, ...b.gives].some((c) => keptOf(c) > 0);
  const sa = checkSide(rs, cap, a, b.gives, withholds, findings);
  const sb = checkSide(rs, cap, b, a.gives, withholds, findings);
  checkTerms(cap, a, findings);
  checkTerms(cap, b, findings);
  checkPicks(cap, a, b.givesPicks ?? [], sa.band, findings, input.date, { sends: a.givesTerms ?? [], gets: b.givesTerms ?? [] });
  checkPicks(cap, b, a.givesPicks ?? [], sb.band, findings, input.date, { sends: b.givesTerms ?? [], gets: a.givesTerms ?? [] });
  // The least to keep (Kyle's pick, Dec 3 2026: "lets start with a"): for a team whose matching fails, under either
  // reading, with the other team keeping nothing, what the other team would have to keep under each reading.
  const withholding: WithholdFit[] = [];
  if (sa.verdict !== "unknown" && sb.verdict !== "unknown") {
    for (const [keeper, receiver] of [[b, a], [a, b]] as const) {
      const bare: CapTradeSide = { ...keeper, gives: keeper.gives.map(({ withheld: _w, ...c }) => c as CapContract) };
      const fails = withholdReadings(cap).some((rd) => judge(cap, receiver, bare.gives, rd).r.verdict === "illegal");
      if (!fails) continue;
      const fits = withholdReadings(cap).map((rd) => leastToKeep(cap, keeper, receiver, rd));
      withholding.push(...fits);
      findings.push({ level: "note", team: receiver.team, text: fitText(fits, cap), cite: cite(cap.withholdMaxShare), about: "withholding" });
    }
  }
  // The reversal (Pg. 6; Kyle, Dec 5 2026: "Note only"): a note on every check, never a verdict; a fee the trade raises
  // is named, since an unpaid increase is one of the reasons.
  if (cap.reversal) {
    const hours = cap.reversal.value.hours;
    const rises = [sa, sb].filter((x) => x.feeBefore !== undefined && x.feeAfter !== undefined && x.feeAfter > x.feeBefore + 0.005).map((x) => `${x.team}'s league fee rises about $${(x.feeAfter! - x.feeBefore!).toFixed(2)}: pay it within ${hours} hours`);
    findings.push({ level: "note", text: `Once both teams accept on Fantrax or WordPress the trade is final, but the commissioners reverse it within ${hours} hours if ${cap.reversal.value.reasons.join("; or if ")}${rises.length ? `. ${rises.join("; ")}` : ""}`, cite: cite(cap.reversal), about: "reversal" });
  }
  const verdict = worst([sa.verdict, sb.verdict, ...findings.filter((f) => f.level !== "note").map((f) => f.level as CapVerdict)]);
  return { verdict, sides: [sa, sb], findings, ...(withholding.length ? { withholding } : {}) };
}
