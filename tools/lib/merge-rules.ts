/**
 * A study's final rules from the rules it adopted (audit B-59): each adopted rule is the defaults with a few values
 * tuned, so the final rules are the defaults with every tuned value, merged field by field. Two adopted rules that tune
 * one field to different values have no final rules: the study stops and says which field, rather than let the last one
 * win and measure rules nobody chose.
 */
type Leaf = number | string | boolean;
type RuleBlock = { [key: string]: Leaf | RuleBlock };

export class RuleMergeError extends Error {
  constructor(readonly field: string, readonly values: readonly Leaf[]) {
    super(`two adopted rules disagree on ${field} (${values.join(" and ")}): choose one before the final measurement`);
    this.name = "RuleMergeError";
  }
}

const isBlock = (v: unknown): v is RuleBlock => typeof v === "object" && v !== null && !Array.isArray(v);

export function mergeAdoptedRules<T extends object>(defaults: T, adopted: readonly T[]): T {
  const tuned = new Map<string, Leaf>();
  const walk = (base: RuleBlock, rule: RuleBlock, out: RuleBlock, path: string) => {
    for (const key of Object.keys(base)) {
      const at = path ? `${path}.${key}` : key;
      const b = base[key]!;
      const r = rule[key];
      if (isBlock(b)) {
        if (isBlock(r) && r !== b) walk(b, r, out[key] as RuleBlock, at);
        continue;
      }
      if (r === undefined || isBlock(r) || r === b) continue;
      if (tuned.has(at) && tuned.get(at) !== r) throw new RuleMergeError(at, [tuned.get(at)!, r]);
      tuned.set(at, r);
      out[key] = r;
    }
  };
  const out = structuredClone(defaults) as unknown as RuleBlock;
  for (const rule of adopted) walk(defaults as unknown as RuleBlock, rule as unknown as RuleBlock, out, "");
  return out as unknown as T;
}
