/**
 * The Hawks' salary cap, from the ruleset's `cap` block (the CBA, page-cited): which band a payroll sits in, the league
 * fee it owes, the room under each line, and whether a trade's salaries match for each team. Grade only: every cap move
 * is Kyle's own, posted on WordPress (CLAUDE.md). Each verdict names its rule and page; what the CBA leaves open comes
 * back as "unclear" with the provision to ask about, never as a guess.
 */
import type { Cap, Ruleset } from "./schema";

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
}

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
  /** Every pick the team owns, when known (the Hawks', from FODS's My Team): the Stepien check needs it. */
  ownedPicks?: DraftPick[];
  /** Players on the main roster before the trade (IR and G-League outside), when known. */
  mainRoster?: number;
}

export type CapVerdict = "legal" | "illegal" | "unclear" | "unknown";

export interface CapFinding {
  level: "illegal" | "unclear" | "unknown" | "note";
  team?: string;
  text: string;
  cite?: string;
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
}

export interface TradeCheck {
  verdict: CapVerdict;
  sides: [SideCheck, SideCheck];
  findings: CapFinding[];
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

function checkSide(rs: Ruleset, cap: Cap, side: CapTradeSide, incoming: readonly CapContract[], from: string, findings: CapFinding[]): SideCheck {
  const inMatching = (c: CapContract) => cap.twoWaysInMatching.value || !c.twoWay;
  const out = side.gives.filter(inMatching);
  const inc = incoming.filter(inMatching);
  const base = { team: side.team, matchOut: sum(out), matchIn: sum(inc) };
  const twoWays = [...side.gives, ...incoming].filter((c) => c.twoWay);
  if (twoWays.length && !cap.twoWaysInMatching.value) findings.push({ level: "note", team: side.team, text: `${names(twoWays)}: two-way contract${twoWays.length > 1 ? "s" : ""}, left out of salary matching`, cite: cite(cap.twoWaysInMatching) });
  // G-League contracts, both ways alike (audit BUG-063: an incoming one was added to the payroll after the trade while an
  // outgoing one was never taken off). FODS's payroll leaves the G-League unit out, so the payroll after the trade does
  // too, each way, and the open point is noted for whichever direction moves one (provision g-league-salaries).
  const gLeagueOut = side.gives.filter((c) => c.gLeague && !c.twoWay);
  if (gLeagueOut.length) findings.push({ level: "note", team: side.team, text: `${names(gLeagueOut)} ${gLeagueOut.length > 1 ? "are" : "is"} in the G-League unit, which FODS leaves out of payroll; whether those salaries count is not written (provision g-league-salaries)` });
  const gLeagueIn = incoming.filter((c) => c.gLeague && !c.twoWay);
  if (gLeagueIn.length) findings.push({ level: "note", team: side.team, text: `${names(gLeagueIn)} ${gLeagueIn.length > 1 ? "come" : "comes"} from a G-League unit, which FODS leaves out of payroll, so ${side.team}'s payroll after the trade leaves ${gLeagueIn.length > 1 ? "them" : "him"} out; whether those salaries count is not written (provision g-league-salaries)` });
  const unknown = [...out, ...inc].filter((c) => c.salary === undefined);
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
  const onPayroll = (c: CapContract) => !c.twoWay && !c.gLeague;
  const payrollAfter = side.payroll - sum(side.gives.filter(onPayroll)) + sum(incoming.filter(onPayroll));
  const bandBefore = capBand(cap, side.payroll);
  const band = capBand(cap, cap.bandAfterTrade.value ? payrollAfter : side.payroll);
  let r = bandRule(cap, band, out, inc);
  // The open provision must not decide a verdict (audit BUG-095): G-League salaries are left out of the payroll (FODS's
  // reading) yet counted for matching here. When the matching verdict would differ with them left out too, the answer
  // is the commissioner's, as for apron2-one-for-many.
  const gLeagueMatched = [...out, ...inc].filter((c) => c.gLeague && !c.twoWay);
  if (gLeagueMatched.length) {
    const without = bandRule(cap, band, out.filter((c) => !c.gLeague), inc.filter((c) => !c.gLeague));
    if (without.verdict !== r.verdict) {
      r = { ...r, verdict: "unclear", rule: `${names(gLeagueMatched)} ${gLeagueMatched.length > 1 ? "are" : "is"} in a G-League unit: counting ${gLeagueMatched.length > 1 ? "those salaries" : "that salary"} for matching the trade is ${r.verdict} (${r.rule}); left out, as FODS leaves ${gLeagueMatched.length > 1 ? "them" : "it"} out of payroll, it is ${without.verdict} (${without.rule}). Whether G-League salaries count is not written (ask the commissioner: provision g-league-salaries)` };
    }
  }
  if (r.verdict !== "legal") findings.push({ level: r.verdict, team: side.team, text: `${side.team}: ${r.rule}`, cite: r.cite });
  const other = cap.bandAfterTrade.value ? bandBefore : capBand(cap, payrollAfter);
  if (other !== band) {
    const alt = bandRule(cap, other, out, inc);
    if (alt.verdict !== r.verdict) findings.push({ level: "note", team: side.team, text: `${side.team}: judged on the payroll ${cap.bandAfterTrade.value ? "before" : "after"} the trade (${CAP_BAND_LABEL[other]}) it would be ${alt.verdict}: ${alt.rule} (provision trade-band-basis)`, cite: cite(cap.bandAfterTrade) });
  }
  if (r.verdict === "illegal" && r.excess && r.excess > 0) {
    const most = cap.withholdMaxShare.value * sum(inc);
    if (r.excess <= most) findings.push({ level: "note", team: side.team, text: `${side.team} would fit if ${from} withheld at least ${money(r.excess)} of the incoming year-1 salary (up to ${Math.round(cap.withholdMaxShare.value * 100)}% of a player's); how withheld salary counts on each side is not written (provision withheld-salary)`, cite: cite(cap.withholdMaxShare) });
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
  return { ...base, verdict: r.verdict, payrollBefore: side.payroll, payrollAfter, bandBefore, band, allowedIn: r.allowedIn, rule: r.rule, cite: r.cite };
}

const pickKey = (p: DraftPick) => `${p.year}|${p.round}|${p.from}`;
export const pickLabel = (p: DraftPick) => `${p.year} ${p.round === 1 ? "1st" : "2nd"} (${p.from})`;

/** Consecutive draft pairs inside the tradeable horizon with no 1st-round pick (the Stepien rule, Pg. 5). */
export function stepienGaps(cap: Cap, owned: readonly DraftPick[]): Array<[number, number]> {
  const first = Number(cap.season.slice(0, 4)) + 1;
  const last = Number(cap.season.slice(0, 4)) + cap.picks.yearsOut;
  const has = new Set(owned.filter((p) => p.round === 1).map((p) => p.year));
  const gaps: Array<[number, number]> = [];
  for (let y = first; y < last; y++) if (!has.has(y) && !has.has(y + 1)) gaps.push([y, y + 1]);
  return gaps;
}

function checkPicks(cap: Cap, side: CapTradeSide, getsPicks: readonly DraftPick[], band: CapBand | undefined, findings: CapFinding[], date: string): void {
  const start = Number(cap.season.slice(0, 4));
  const gives = side.givesPicks ?? [];
  // The season's draft has no fixed date (announced each offseason, CBA Pg. 11): from June 1 of its year until the cap
  // season is rolled by hand, it may already have been held, so the horizon may be one draft later than the season says.
  // What turns on that is unknown, never illegal (audit, Nov 24).
  const nextDraft = start + 1;
  const draftMayBeHeld = date >= `${nextDraft}-06-01`;
  const mayBeHeld = `the ${nextDraft} draft may already have been held (the cap season is still ${cap.season}): checked again once it is rolled`;
  // Each pick once, for the team sending it: the other side's check reads the same pick as its own gives (audit BUG-220).
  for (const p of gives) {
    if (p.year > start + cap.picks.yearsOut) {
      const oneLater = draftMayBeHeld && p.year === start + cap.picks.yearsOut + 1;
      findings.push({ level: oneLater ? "unknown" : "illegal", team: side.team, text: `${pickLabel(p)} is more than ${cap.picks.yearsOut} drafts out${oneLater ? `, unless ${mayBeHeld}` : ""}`, cite: cite(cap.picks) });
    }
  }
  const frozen = start + cap.apron2FrozenPickYearsOut.value;
  if (band === "apron2") for (const p of gives.filter((g) => g.year === frozen)) findings.push({ level: "illegal", team: side.team, text: `${side.team} is within apron #2 after the trade, so its ${frozen} picks are frozen: ${pickLabel(p)} cannot go`, cite: cite(cap.apron2FrozenPickYearsOut) });
  if (!cap.picks.stepien || !gives.some((p) => p.round === 1)) return;
  if (!side.ownedPicks) {
    findings.push({ level: "unknown", team: side.team, text: `${side.team}'s picks are not read, so the Stepien rule is not checked for the 1st-round pick${gives.filter((p) => p.round === 1).length > 1 ? "s" : ""} it sends`, cite: cite(cap.picks) });
    return;
  }
  const gone = new Set(gives.map(pickKey));
  const after = [...side.ownedPicks.filter((p) => !gone.has(pickKey(p))), ...getsPicks];
  const before = new Set(stepienGaps(cap, side.ownedPicks).map((g) => g[0]));
  for (const [a, b] of stepienGaps(cap, after)) {
    if (before.has(a)) continue;
    if (draftMayBeHeld && a === nextDraft) findings.push({ level: "unknown", team: side.team, text: `${side.team} would own no 1st-round pick in ${a} or ${b} (Stepien rule), but ${mayBeHeld}`, cite: cite(cap.picks) });
    else findings.push({ level: "illegal", team: side.team, text: `${side.team} would own no 1st-round pick in ${a} or ${b} (Stepien rule)`, cite: cite(cap.picks) });
  }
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
  if (rs.trades.deadline && date > rs.trades.deadline) findings.push({ level: "illegal", text: `after the trade deadline (${rs.trades.deadline})`, cite: rs.trades.source.locator });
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
  const sa = checkSide(rs, cap, a, b.gives, b.team, findings);
  const sb = checkSide(rs, cap, b, a.gives, a.team, findings);
  checkPicks(cap, a, b.givesPicks ?? [], sa.band, findings, input.date);
  checkPicks(cap, b, a.givesPicks ?? [], sb.band, findings, input.date);
  const verdict = worst([sa.verdict, sb.verdict, ...findings.filter((f) => f.level !== "note").map((f) => f.level as CapVerdict)]);
  return { verdict, sides: [sa, sb], findings };
}
