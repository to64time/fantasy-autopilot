/**
 * How the study tools combine a new result with ones already on disk, as pure functions (the tools themselves read
 * downloaded data and cannot be run in a test).
 */

/** The gate options a roster-study run records (`RosterStudyReport.options`). */
export interface RunGateOptions<V extends string = string> {
  biasRule?: "pooled" | "per-season" | "none";
  against?: V;
  candidates?: V[];
}

/**
 * The gate options of a merged roster study (audit BUG-143): the runs' own `--bias-rule` / `--against` /
 * `--candidates`, unless the merge names one itself. `backtest:roster:merge` used to fall back to "pooled" and the
 * ladder gate, so merging the depth study's runs (`--against V2 --bias-rule none`) printed a different gate from theirs.
 * Runs that disagree stop the merge unless the flag settles it.
 */
export function mergedGateOptions<V extends string>(runs: readonly RunGateOptions<V>[], flags: RunGateOptions<V> = {}): { biasRule: "pooled" | "per-season" | "none"; against?: V; candidates?: V[] } {
  const one = <T>(name: string, of: (r: RunGateOptions<V>) => T | undefined, dflt: T): T => {
    const seen = [...new Map(runs.map((r) => [JSON.stringify(of(r) ?? dflt), of(r) ?? dflt])).values()];
    if (seen.length > 1) throw new Error(`the runs disagree on ${name} (${seen.map((x) => JSON.stringify(x ?? null)).join(" vs ")}): pass it to the merge, or merge runs of one study`);
    return seen.length ? seen[0]! : dflt;
  };
  const biasRule = flags.biasRule ?? one<"pooled" | "per-season" | "none">("--bias-rule", (r) => r.biasRule, "pooled");
  const against = flags.against ?? one<V | undefined>("--against", (r) => r.against, undefined);
  const candidates = flags.candidates?.length ? flags.candidates : one<V[] | undefined>("--candidates", (r) => r.candidates, undefined);
  return { biasRule, ...(against ? { against } : {}), ...(candidates?.length ? { candidates } : {}) };
}

/** Blocks (season, first week) that appear more than once across the merged runs: each would count twice in the pooled metrics. */
export function repeatedBlocks(blocks: readonly { season: number; W0: number }[]): string[] {
  const n = new Map<string, number>();
  for (const b of blocks) n.set(`${b.season} W${b.W0}`, (n.get(`${b.season} W${b.W0}`) ?? 0) + 1);
  return [...n].filter(([, c]) => c > 1).map(([k, c]) => `${k} (${c}×)`);
}

/**
 * Study A's block in docs/backtest/nba-layers.json (audit BUG-144). A fresh run carries its own date and fit;
 * `--skip-matchups` copies the previous block with the date and fit it ran under (its own, or the old report's
 * top-level ones for a block written before blocks were stamped), never the new run's.
 */
export function layersStudyA<A extends object>(
  previous: { ranAt?: string; fit?: string; studyA?: (A & { ranAt?: string; fit?: string }) | null },
  fresh: A | undefined,
  now: { ranAt: string; fit: string },
): (A & { ranAt?: string; fit?: string }) | undefined {
  if (fresh) return { ...fresh, ranAt: now.ranAt, fit: now.fit };
  const old = previous.studyA;
  if (!old) return undefined;
  const ranAt = old.ranAt ?? previous.ranAt;
  const fit = old.fit ?? previous.fit;
  return { ...old, ...(ranAt !== undefined ? { ranAt } : {}), ...(fit !== undefined ? { fit } : {}) };
}
