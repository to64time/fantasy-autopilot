/**
 * What a waiver does to the books, by the assistant commissioner's ruling of Nov 30 2026 (ruleset provision
 * `waivers-dead-money`): the whole remaining contract stays as dead money; the later seasons, options included, may be
 * pulled forward into the current season at the waiver, or stretched through the player's agent over up to five
 * seasons (CBA Pg. 10), evenly. Follow-up answers the same evening: the pull-forward can be made until the end of the
 * regular season, and in the offseason it lands in the new season. Arithmetic only: every waiver is a cap move Kyle
 * makes himself.
 */
import { type CapBand, capBand, taxBill } from "./cap";
import type { Cap, Ruleset } from "./schema";

export const WAIVER_PROVISION = "waivers-dead-money";
/** A season's cell on a cap table that is not salary owed under the contract. */
const NOT_OWED = new Set(["cap-hold", "ufa-year", "qualifying-offer", "qo-extended"]);
const round2 = (x: number) => Math.round(x * 100) / 100;

/** "2026-27" → "2027-28". */
export function nextSeason(season: string, by = 1): string {
  const start = Number(season.slice(0, 4)) + by;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** The ruling as the ruleset holds it; undefined when this ruleset does not carry it (then nothing is worked out). */
export function waiverRuling(rs: Pick<Ruleset, "provisions">): { summary: string; cite: string } | undefined {
  const p = rs.provisions.find((x) => x.id === WAIVER_PROVISION);
  return p ? { summary: p.summary, cite: p.source.locator ?? p.source.source } : undefined;
}

export interface WaiverContract {
  name: string;
  years: ReadonlyArray<{ season: string; salary: number | null; kind?: string }>;
}

export interface WaiverRow {
  name: string;
  /** This season's salary: dead money this season whatever the waiver. */
  thisSeason: number;
  /** The seasons after this one still owed (options counted; cap holds and qualifying offers are not). */
  later: Array<{ season: string; salary: number }>;
  laterTotal: number;
  /** Every later season pulled into this one. */
  pullForward: { payroll: number; band: CapBand; feeAdded: number; shedForNoFee: number };
  /** The later money spread evenly (the league's process), if the agent agrees to five seasons. */
  stretch: { seasons: number; perSeason: number; from: string; through: string };
  /** Waived next offseason instead: the seasons after next pulled into next (ruled Nov 30 2026). */
  nextOffseason?: { season: string; dead: number; pulled: number };
}

/** One row per contract that owes salary after this season; `payroll` is the team's payroll today. */
export function waiverRows(cap: Cap, payroll: number, contracts: readonly WaiverContract[]): WaiverRow[] {
  const feeNow = taxBill(cap, payroll).fee;
  const firstTier = cap.tax.tiers[0]?.above ?? cap.bands.softCap;
  const rows: WaiverRow[] = [];
  for (const c of contracts) {
    const now = c.years.find((y) => y.season === cap.season);
    if (!now || now.salary === null || (now.kind && NOT_OWED.has(now.kind))) continue;
    const later = c.years.filter((y) => y.season > cap.season && y.salary !== null && !(y.kind && NOT_OWED.has(y.kind))).map((y) => ({ season: y.season, salary: y.salary! }));
    if (!later.length) continue;
    const laterTotal = later.reduce((s, y) => s + y.salary, 0);
    const after = payroll + laterTotal;
    const next = nextSeason(cap.season);
    rows.push({
      name: c.name,
      thisSeason: now.salary,
      later,
      laterTotal,
      pullForward: {
        payroll: after,
        band: capBand(cap, after),
        feeAdded: round2(taxBill(cap, after).fee - feeNow),
        shedForNoFee: Math.max(0, after - Math.max(payroll, firstTier)),
      },
      stretch: { seasons: 5, perSeason: Math.round(laterTotal / 5), from: next, through: nextSeason(cap.season, 5) },
      ...(later.length >= 2 ? { nextOffseason: { season: next, dead: laterTotal, pulled: laterTotal - (later.find((y) => y.season === next)?.salary ?? 0) } } : {}),
    });
  }
  return rows;
}

/** The league fee on the payroll above what FODS shows as paid ("Paid Up To"); 0 when paid up. */
export function feesUnpaid(cap: Cap, payroll: number, paidUpTo: number): number {
  return Math.max(0, round2(taxBill(cap, payroll).fee - taxBill(cap, paidUpTo).fee));
}
