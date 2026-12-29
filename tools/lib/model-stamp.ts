/**
 * Do the baseball model's two fixtures and the deadline plan's price come from one model run (audit B-15)?
 * `pnpm mlb:values` and `pnpm mlb:dynasty` are separate commands and `leagues/baseball/deadline-2027.json` carries the
 * price per point as a typed number, so one can be rebuilt while the others stay: on Dec 17 2026 the values file was
 * from that day's model and the dynasty file and the price from Dec 11's ($177,858 a point against $158,018). Each
 * build tool calls this after it writes and prints what is out of step; it changes nothing itself.
 */
export interface ModelStampInput {
  /** `fixtures/models/mlb-values-<season>.json`, when it is there. */
  values?: { modelDate?: string } | undefined;
  /** `fixtures/models/mlb-dynasty-<season>.json`, when it is there. */
  dynasty?: { modelDate?: string; pricePerPar?: number } | undefined;
  /** `value.pricePerPar` of `leagues/baseball/deadline-<season>.json`: the price the plan's offers use. */
  deadlinePrice?: number | undefined;
  /** `price_per_par` of the model's summary the tool has just read. */
  summaryPrice?: number | undefined;
  /** `fixtures/models/mlb-money-<season>.json`, when it is there (audit BUG-072: priced $157,555 against $157,683). */
  money?: { pricePerPar?: number; modelDate?: string } | undefined;
}

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const differ = (a: number, b: number) => Math.round(a) !== Math.round(b);

/** One sentence per thing out of step; an empty list when the files agree (or are not there to compare). */
export function modelStampProblems(i: ModelStampInput): string[] {
  const out: string[] = [];
  const v = i.values?.modelDate;
  const d = i.dynasty?.modelDate;
  if (v && d && v !== d) {
    const older = v < d ? "values" : "dynasty";
    out.push(`the values file is from the model of ${v} and the dynasty file from ${d}: rebuild the ${older} file (pnpm mlb:${older}) so both come from one run`);
  }
  const price = i.dynasty?.pricePerPar;
  if (price !== undefined && i.deadlinePrice !== undefined && differ(price, i.deadlinePrice)) {
    out.push(`the deadline plan prices a point at ${usd(i.deadlinePrice)} (its config, value.pricePerPar) and the dynasty file at ${usd(price)}: the plan's offers use the config's figure`);
  }
  if (i.summaryPrice !== undefined && i.deadlinePrice !== undefined && differ(i.summaryPrice, i.deadlinePrice)) {
    out.push(`the model's summary prices a point at ${usd(i.summaryPrice)} and the deadline plan's config at ${usd(i.deadlinePrice)}`);
  }
  if (i.summaryPrice !== undefined && price !== undefined && differ(i.summaryPrice, price)) {
    out.push(`the model's summary prices a point at ${usd(i.summaryPrice)} and the dynasty file at ${usd(price)}: run pnpm mlb:dynasty`);
  }
  const money = i.money?.pricePerPar;
  if (i.summaryPrice !== undefined && money !== undefined && differ(i.summaryPrice, money)) {
    out.push(`the model's summary prices a point at ${usd(i.summaryPrice)} and the money plan's file at ${usd(money)}${i.money?.modelDate ? ` (its run of ${i.money.modelDate})` : ""}: run fa-mlb money on the same tables and commit its fixture`);
  }
  return out;
}

/**
 * The prospect board's run against the values run (audit BUG-023): one sentence when the two summaries price a point
 * differently, or when the board's summary is missing; undefined when they agree.
 */
export function prospectPriceProblem(valuesPrice: number | undefined, prospectsPrice: number | undefined, prospectsSummary: string): string | undefined {
  if (valuesPrice === undefined) return undefined;
  if (prospectsPrice === undefined) return `the prospect board's summary (${prospectsSummary}) has no price per point, so its run cannot be checked against the values run's ${usd(valuesPrice)}`;
  if (differ(valuesPrice, prospectsPrice)) return `the prospect board prices a point at ${usd(prospectsPrice)} (${prospectsSummary}) and the values run at ${usd(valuesPrice)}: they are two model runs`;
  return undefined;
}

/** A JSON file's contents, or undefined when it is missing or unreadable (a check never stops a build). */
export function readJsonIfThere<T>(path: string, read: (p: string) => string): T | undefined {
  try {
    return JSON.parse(read(path)) as T;
  } catch {
    return undefined;
  }
}
