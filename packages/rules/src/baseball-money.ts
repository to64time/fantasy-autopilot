/**
 * Gwinnett's money ceiling, read from one place (audit H-14): `leagues/baseball/offseason-2027.json`, which holds the
 * league's luxury tax line by season with its CBA source (`money.taxLine`) and the amount Kyle allows over it with his
 * decision (`budget.overMax`). Five other files still carry their own copy of the two numbers for their own readers
 * (offseason-moves, deadline-2027, lineups, rivals, report); `packages/rules/test/baseball-money.test.ts` fails when
 * any of them disagrees with this one, so a change to the ceiling cannot leave a tool spending against the old number.
 * A pure reader: the caller reads the file.
 */
export const GWINNETT_MONEY_SOURCE = "leagues/baseball/offseason-2027.json";

export interface GwinnettMoney {
  season: number;
  /** The league's luxury tax line for the season, dollars. */
  taxLine: number;
  /** What Kyle allows over the line, dollars. */
  overMax: number;
  /** His spending ceiling: the line plus what he allows over it. */
  ceiling: number;
  taxLineSource?: string;
  overMaxDecided?: string;
}

const dollars = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** The line and the allowance for a season from the offseason plan file's content; throws when either is not written. */
export function gwinnettMoney(offseasonPlan: unknown, season: number): GwinnettMoney {
  const plan = offseasonPlan as { money?: { taxLine?: Record<string, unknown>; taxLineSource?: unknown }; budget?: { overMax?: unknown; decided?: unknown } } | null;
  const lines = plan?.money?.taxLine;
  const taxLine = lines?.[String(season)] ?? lines?.later;
  if (!dollars(taxLine) || taxLine <= 0) throw new Error(`${GWINNETT_MONEY_SOURCE}: money.taxLine has no line for ${season}`);
  const overMax = plan?.budget?.overMax;
  if (!dollars(overMax)) throw new Error(`${GWINNETT_MONEY_SOURCE}: budget.overMax must be dollars`);
  return {
    season,
    taxLine,
    overMax,
    ceiling: taxLine + overMax,
    ...(typeof plan?.money?.taxLineSource === "string" ? { taxLineSource: plan.money.taxLineSource } : {}),
    ...(typeof plan?.budget?.decided === "string" ? { overMaxDecided: plan.budget.decided } : {}),
  };
}
