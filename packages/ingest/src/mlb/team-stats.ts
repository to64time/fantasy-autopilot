/**
 * Each club's batting this season against left- and right-handed pitchers (MLB's Stats API team splits, one request
 * for all 30): the opponents' offense in the pitching plan's start values (docs/BASEBALL-PITCHING.md,
 * studies/PREREG-pitching-matchups-v1.md). The counts are the ones the matchup study counted from the pitch store, so
 * the same formula gives the same feature in season.
 */

export const BAT_COUNT_KEYS = ["pa", "k", "ubb", "ibb", "hbp", "b1", "b2", "b3", "hr", "sf", "sh", "ci"] as const;
export type BatCountKey = (typeof BAT_COUNT_KEYS)[number];
export type BatCounts = Record<BatCountKey, number>;

export const ZERO_COUNTS: Readonly<BatCounts> = Object.freeze(Object.fromEntries(BAT_COUNT_KEYS.map((k) => [k, 0])) as BatCounts);

/** The 30 clubs' batting vs left (vl) and right (vr), one season, regular season. */
export function mlbTeamSplitsUrl(season: number): string {
  return `https://statsapi.mlb.com/api/v1/teams/stats?season=${season}&sportIds=1&group=hitting&stats=statSplits&sitCodes=vl,vr&gameType=R&limit=100`;
}

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : typeof x === "string" && x.trim() !== "" && Number.isFinite(Number(x)) ? Number(x) : 0);
const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : undefined);

/** One split's stat block → the counts (singles = hits less extra-base hits; unintentional walks = walks less intentional). */
export function batCountsFromStat(st: Record<string, unknown>): BatCounts {
  const h = num(st.hits);
  const b2 = num(st.doubles);
  const b3 = num(st.triples);
  const hr = num(st.homeRuns);
  const bb = num(st.baseOnBalls);
  const ibb = num(st.intentionalWalks);
  return {
    pa: num(st.plateAppearances),
    k: num(st.strikeOuts),
    ubb: Math.max(0, bb - ibb),
    ibb,
    hbp: num(st.hitByPitch),
    b1: Math.max(0, h - b2 - b3 - hr),
    b2,
    b3,
    hr,
    sf: num(st.sacFlies),
    sh: num(st.sacBunts),
    ci: num(st.catchersInterference),
  };
}

export function addCounts(a: BatCounts, b: BatCounts, w = 1): BatCounts {
  return Object.fromEntries(BAT_COUNT_KEYS.map((k) => [k, a[k] + w * b[k]])) as BatCounts;
}

/** The answer → each club's counts against left-handed (L) and right-handed (R) pitchers. Throws on another answer. */
export function parseMlbTeamSplits(json: unknown): Map<number, { L: BatCounts; R: BatCounts }> {
  const stats = obj(json)?.stats;
  if (!Array.isArray(stats)) throw new Error("not an MLB team stats answer (no stats)");
  const out = new Map<number, { L: BatCounts; R: BatCounts }>();
  for (const block of stats) {
    for (const sp of (obj(block)?.splits as unknown[] | undefined) ?? []) {
      const split = obj(sp);
      const team = num(obj(split?.team)?.id);
      const code = String(obj(split?.split)?.code ?? "");
      const st = obj(split?.stat);
      if (!team || !st || (code !== "vl" && code !== "vr")) continue;
      const t = out.get(team) ?? { L: { ...ZERO_COUNTS }, R: { ...ZERO_COUNTS } };
      t[code === "vl" ? "L" : "R"] = batCountsFromStat(st);
      out.set(team, t);
    }
  }
  return out;
}
