import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { EcrRow, TeamGameView } from "@fa/ingest";
import type { PlayerWeekFact } from "@fa/models";
import { PlayerIndex } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { type BlockResult, type Loaded, type SeasonData, ROSTER_SHAPE, TEAMS, atmflTable, computeMetrics, curveTable, dealLeague, evaluateGate, lastSeasonCurve, levelHeldTable, planInputAt, selectCandidate, studyPool, teamAt } from "../src/index";
import type { LiveFit } from "../src/run";

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const fit = JSON.parse(readFileSync(`${root}fixtures/models/nfl-v1.json`, "utf8")) as LiveFit;

const TEAMS_NFL = ["BUF", "LA", "DET", "KC", "NYJ", "MIA", "SEA", "ARI"] as const;
const POS = ["QB", "RB", "WR", "TE", "K"] as const;

/** A synthetic season: 8 NFL teams, 14 weeks, every week a page of 5 × 16 skill players + 8 defenses, lines on every game. */
function season(year: number): SeasonData {
  const teamGames = new Map<string, TeamGameView>();
  const weeks = Array.from({ length: 14 }, (_, i) => i + 1);
  for (const w of weeks) {
    for (let i = 0; i < TEAMS_NFL.length; i += 2) {
      const [h, a] = [TEAMS_NFL[i]!, TEAMS_NFL[i + 1]!];
      if (w === 7 && h === "BUF") continue; // a bye
      const base = { kickoff: new Date(Date.UTC(year, 8, 7 + 7 * (w - 1), 17)), gameId: `${year}_${String(w).padStart(2, "0")}_${a}_${h}`, total: 46, final: w < 14 };
      teamGames.set(`${year}|${w}|${h}`, { ...base, team: h as never, opponent: a as never, home: true, impliedTotal: 24, favoredBy: 2, pointsAllowed: 20 });
      teamGames.set(`${year}|${w}|${a}`, { ...base, team: a as never, opponent: h as never, home: false, impliedTotal: 22, favoredBy: -2, pointsAllowed: 24 });
    }
  }
  const facts: PlayerWeekFact[] = [];
  const ecr: SeasonData["ecr"] = new Map();
  let n = 0;
  const players: Array<{ id: string; name: string; position: (typeof POS)[number]; team: string; rank: number }> = [];
  for (const pos of POS) for (let r = 1; r <= 2 * TEAMS_NFL.length; r++) players.push({ id: `p${++n}`, name: `Player ${n}`, position: pos, team: TEAMS_NFL[(r - 1) % TEAMS_NFL.length]!, rank: r });
  for (const w of weeks) {
    const page = new Map<string, EcrRow & { id: string }>();
    for (const p of players) {
      page.set(p.id, { id: p.id, scrapeDate: `${year}-09-${String(w).padStart(2, "0")}`, fantasyprosId: String(1000 + n), name: p.name, position: p.position, team: p.team as never, ecr: p.rank });
      if (teamGames.has(`${year}|${w}|${p.team}`)) facts.push({ season: year, week: w, id: p.id, name: p.name, position: p.position, team: p.team as never, stats: { rec: 4, rec_yd: 50 }, played: true });
    }
    for (const t of TEAMS_NFL) page.set(`DEF:${t}`, { id: `DEF:${t}`, scrapeDate: `${year}-09-${String(w).padStart(2, "0")}`, fantasyprosId: "", name: `${t} D/ST`, position: "DEF", team: t as never, ecr: TEAMS_NFL.indexOf(t) + 1 });
    ecr.set(w, page);
  }
  const byWeek = new Map<number, Map<string, PlayerWeekFact>>();
  const byPlayer = new Map<string, PlayerWeekFact[]>();
  for (const f of facts) {
    if (!byWeek.has(f.week)) byWeek.set(f.week, new Map());
    byWeek.get(f.week)!.set(f.id, f);
    if (!byPlayer.has(f.id)) byPlayer.set(f.id, []);
    byPlayer.get(f.id)!.push(f);
  }
  return { season: year, facts, byWeek, byPlayer, expected: [], expectedByPlayer: new Map(), injuries: [], rosters: new Map(), ecr, ros: new Map(), espn: new Map(), teamGames, weeks };
}
const data: Loaded = { ruleset, index: new PlayerIndex([]), games: [], seasons: new Map([[2022, season(2022)], [2023, season(2023)]]) };

describe("planInputAt", () => {
  it("shows the planner only what week W0's Friday knew: lines for W0, none later; facts through W0−1; the W0 page and the earlier scrapes", () => {
    const input = planInputAt(data, 2023, 6, fit);
    expect(input.period).toEqual({ season: 2023, week: 6 });
    for (const [key, g] of input.teamGames) {
      const w = Number(key.split("|")[1]);
      if (w > 6) {
        expect(g.impliedTotal).toBeUndefined();
        expect(g.favoredBy).toBeUndefined();
        expect(g.total).toBeUndefined();
        expect(g.pointsAllowed).toBeUndefined();
        expect(g.final).toBe(false);
      } else expect(g.impliedTotal).toBeDefined();
    }
    expect(input.teamGames.has("2023|7|BUF")).toBe(false); // the bye is still a bye
    expect(input.teamGames.has("2023|8|BUF")).toBe(true);
    expect(Math.max(...input.factsThisSeason.map((f) => f.week))).toBe(5);
    expect(input.factsLastSeason.every((f) => f.season === 2022)).toBe(true);
    expect(new Set(input.ecr.map((r) => r.scrapeDate))).toEqual(new Set(["2023-09-06"]));
    expect(input.ecr.every((r) => r.fantasyprosId === "")).toBe(true); // resolved by name against the rosters, never the 2026 crosswalk
    expect(Math.max(...input.priorEcr!.map((r) => Number(r.scrapeDate.slice(-2))))).toBe(5);
    expect(input.now.getTime()).toBeLessThan(input.teamGames.get("2023|6|BUF")!.kickoff!.getTime());
    expect(teamAt(data.seasons.get(2023)!, data.seasons.get(2022), "p1", 6)).toBe("BUF");
  });
  it("deals 12 rosters from the union of the two pages, identically for the same seed", () => {
    const pool = studyPool(data, 2023, 6);
    expect(pool.length).toBe(POS.length * 2 * TEAMS_NFL.length + TEAMS_NFL.length);
    const league = dealLeague("s", pool, () => undefined);
    expect(league).toHaveLength(TEAMS);
    for (const r of league) {
      const counts: Record<string, number> = {};
      for (const p of r) counts[p.position] = (counts[p.position] ?? 0) + 1;
      // The synthetic pool is thinner than the league wants (16 per position): every roster gets what the pool has.
      for (const pos of Object.keys(ROSTER_SHAPE)) expect(counts[pos] ?? 0).toBeLessThanOrEqual(ROSTER_SHAPE[pos as never]);
    }
    expect(dealLeague("s", pool, () => undefined)).toEqual(league);
    expect(dealLeague("t", pool, () => undefined)).not.toEqual(league);
    const ids = league.flat().map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("A0's replica: the last season's empirical curve for the untagged, flat rules for the tagged", () => {
    const curve = lastSeasonCurve(data.seasons.get(2022)!);
    expect(curve.byPosition.RB![0]).toBe(1); // everyone played every game in the synthetic season
    const weeks = [6, 7, 8, 9];
    const base = new Map([["x", { name: "x", position: "RB" as const, weekly: [1, 1, 1, 1], total: 4, availability: 1, meanIfPlays: [10, 10, 10, 10], pPlay: [0.99, 0, 0.99, 0.99] }]]);
    const q = atmflTable(base, () => ({ reported: "Q", onIr: false, position: "RB" }), curve, weeks).get("x")!;
    expect(q.pPlay).toEqual([0.85, 0, 1, 1]);
    const o = atmflTable(base, () => ({ reported: "O", onIr: false, position: "RB" }), curve, weeks).get("x")!;
    expect(o.pPlay[0]).toBe(0);
    expect(o.pPlay[2]).toBeCloseTo(0.7 * (1 - 0.36), 9);
    const ir = atmflTable(base, () => ({ reported: "O", onIr: true, position: "RB" }), curve, weeks).get("x")!;
    expect(ir.pPlay).toEqual([0, 0, 0, 0.6]);
    expect(ir.weekly).toEqual([0, 0, 0, 6]);
  });
});

describe("the depth study's tables", () => {
  const weeks4 = { weekly: [10, 10, 0, 10], total: 30, availability: 1, meanIfPlays: [10, 10, 10, 10], pPlay: [0.95, 0.993, 0, 0.993] };
  it("curveTable changes only the untagged, non-IR players' later-week P(play), scaled by the tier as forecastFor does", () => {
    const curve = { horizon: 2, byPosition: { RB: [0.9, 0.8] } } as never;
    const base = new Map([
      ["healthy", { name: "h", position: "RB" as const, ...weeks4 }],
      ["deep", { name: "d", position: "RB" as const, ...weeks4, pPlay: [0.9, 0.9, 0, 0.9] }],
      ["q", { name: "q", position: "RB" as const, ...weeks4, pPlay: [0.6, 0.8, 0, 0.993] }],
      ["wr", { name: "w", position: "WR" as const, ...weeks4 }],
    ]);
    const status = (id: string) => ({ reported: id === "q" ? "Q" : "", onIr: false, position: (id === "wr" ? "WR" : "RB") as never });
    const out = curveTable(base, status, curve, 0.993);
    expect(out.get("healthy")!.pPlay[0]).toBe(0.95); // this week untouched
    expect(out.get("healthy")!.pPlay[1]).toBeCloseTo(0.9, 9); // k = 1
    expect(out.get("healthy")!.pPlay[2]).toBe(0); // bye stays a bye
    expect(out.get("healthy")!.pPlay[3]).toBeCloseTo(0.8, 9); // k = 3 clamps to the horizon
    expect(out.get("healthy")!.weekly[1]).toBeCloseTo(9, 9);
    expect(out.get("deep")!.pPlay[1]).toBeCloseTo((0.9 * 0.9) / 0.993, 9); // the tier scaling
    expect(out.get("q")).toBe(base.get("q")); // tagged: the fitted persistence stays
    expect(out.get("wr")).toBe(base.get("wr")); // no curve for the position
  });
  it("levelHeldTable scales later-week means per position so the pool's expected points equal the base's, this week untouched", () => {
    const base = new Map([
      ["a", { name: "a", position: "RB" as const, ...weeks4 }],
      ["b", { name: "b", position: "RB" as const, ...weeks4, meanIfPlays: [20, 20, 20, 20] }],
      ["w", { name: "w", position: "WR" as const, ...weeks4 }],
    ]);
    const hazard = new Map([...base].map(([id, v]) => [id, { ...v, pPlay: [0.95, 0.8, 0, 0.5] }]));
    const { table, factors } = levelHeldTable(base, hazard, [{ id: "a", position: "RB" }, { id: "b", position: "RB" }, { id: "w", position: "WR" }]);
    expect(factors.RB![1]).toBeCloseTo(0.993 / 0.8, 9);
    expect(factors.RB![3]).toBeCloseTo(0.993 / 0.5, 9);
    expect(factors.RB![0]).toBe(1);
    expect(factors.RB![2]).toBe(1); // a bye week: both sums are 0
    const pool = (t: Map<string, { meanIfPlays: number[]; pPlay: number[] }>, pos: string[], i: number) => pos.reduce((acc, id) => acc + t.get(id)!.meanIfPlays[i]! * t.get(id)!.pPlay[i]!, 0);
    for (const i of [1, 3]) expect(pool(table, ["a", "b"], i)).toBeCloseTo(pool(base, ["a", "b"], i), 9);
    expect(table.get("a")!.meanIfPlays[0]).toBe(10);
    expect(table.get("a")!.pPlay).toEqual([0.95, 0.8, 0, 0.5]); // availability is the hazard's
    expect(table.get("b")!.meanIfPlays[1]! / table.get("a")!.meanIfPlays[1]!).toBeCloseTo(2, 9); // ranking within the position unchanged
    expect(table.get("w")!.meanIfPlays[1]).toBeCloseTo(10 * (0.993 / 0.8), 9);
  });
});

describe("metrics and the gate", () => {
  const block = (season: number, scale: number): BlockResult => {
    const rosters = Array.from({ length: 6 }, (_, i) => ({ season, W0: 6, deal: 0, team: i, pred: { V0: 100 + 10 * i, V1: 95 + 9.5 * i * scale }, T: 90 + 9 * i, hindsight: 100 + 10 * i }));
    const swaps = Array.from({ length: 12 }, (_, i) => ({ season, W0: 6, deal: 0, kind: (i % 2 ? "depth" : "starter") as "depth" | "starter", side: "A" as const, rb2: false, pred: { V0: i - 6 + (i % 3), V1: (i - 6) * scale }, realized: i - 6 }));
    const marginals = [{ season, W0: 6, deal: 0, team: 0, players: [1, 2, 3, 4].map((k) => ({ id: `p${k}`, position: "RB" as const, pred: { V0: 5 - k, V1: (5 - k) * scale }, realized: 5 - k })) }];
    const depth = [{ season, W0: 6, deal: 0, team: 0, pred: { V0: 10, V1: 20 * scale }, realized: 25 }];
    return { season, W0: 6, weeks: [6, 7, 8], poolSize: 50, rosters, swaps, marginals, depth, m6: [], notes: [], seconds: 0 };
  };
  it("computes M1-M5 and judges a step that is closer to the realized numbers as shipping", () => {
    const blocks = [block(2023, 1), block(2024, 1), block(2025, 1)];
    const pooled = computeMetrics(blocks, ["V0", "V1"]);
    expect(pooled.valuations.V1!.M2.all.mae).toBeLessThan(pooled.valuations.V0!.M2.all.mae);
    expect(pooled.valuations.V1!.M2.all.mae).toBeCloseTo(0, 9);
    expect(pooled.valuations.V1!.M4.spearman).toBeCloseTo(1, 9);
    expect(pooled.valuations.V1!.M4.dropRegret).toBe(0);
    expect(pooled.valuations.V1!.M5.mae).toBe(5);
    expect(pooled.M3["V1|V0"]).toBeDefined();
    const perSeason = Object.fromEntries(blocks.map((b) => [String(b.season), computeMetrics([b], ["V0", "V1"])]));
    const gate = evaluateGate(pooled, perSeason, ["V0", "V1"]);
    expect(gate).toHaveLength(1);
    expect(gate[0]!.step).toBe("V1");
    expect(gate[0]!.G1.pass).toBe(true);
    expect(gate[0]!.G3.pass).toBe(true);
    expect(gate[0]!.pass).toBe(gate[0]!.G2.pass);
  });
  it("a step that is worse on the swap gain in one season does not ship", () => {
    const blocks = [block(2023, 1), block(2024, 1), block(2025, 3)];
    const pooled = computeMetrics(blocks, ["V0", "V1"]);
    const perSeason = Object.fromEntries(blocks.map((b) => [String(b.season), computeMetrics([b], ["V0", "V1"])]));
    const gate = evaluateGate(pooled, perSeason, ["V0", "V1"]);
    expect(gate[0]!.G1.pass).toBe(false);
    expect(gate[0]!.pass).toBe(false);
  });
  it("the depth study judges every candidate against the baseline, ignores the level with bias-rule none, and selects by pooled swap MAE with the preference order on ties", () => {
    // V2 = the baseline (off by a constant), V2h exact, V2hn exact but with a broken level, V2l worse in one season.
    const mk = (season: number, lWorse: number): BlockResult => {
      const b = block(season, 1);
      const re = (x: Partial<Record<string, number>>, f: (v: number) => Record<string, number>) => ({ ...x, ...f(x.V0!) }) as never;
      return {
        ...b,
        rosters: b.rosters.map((r) => ({ ...r, pred: { V2: r.T * 1.05, V2h: r.T, V2hn: r.T * 1.5, V2l: r.T } })),
        swaps: b.swaps.map((s, i) => ({ ...s, pred: { V2: s.realized + 1, V2h: s.realized, V2hn: s.realized, V2l: s.realized + (i % 2 ? lWorse : 0) } })),
        marginals: b.marginals.map((m) => ({ ...m, players: m.players.map((p) => ({ ...p, pred: re(p.pred, () => ({ V2: p.realized, V2h: p.realized, V2hn: p.realized, V2l: p.realized })) })) })),
        depth: b.depth.map((d) => ({ ...d, pred: { V2: 15, V2h: 25, V2hn: 25, V2l: 25 }, realizedBy: { absence: 15, bye: 5, forecast: 5, absenceWeeks: 1, weeks: 3 } })),
      };
    };
    const blocks = [mk(2023, 0), mk(2024, 0), mk(2025, 3)];
    const vals = ["V2", "V2h", "V2hn", "V2l"] as const;
    const pooled = computeMetrics(blocks, [...vals]);
    const perSeason = Object.fromEntries(blocks.map((b) => [String(b.season), computeMetrics([b], [...vals])]));
    const gate = evaluateGate(pooled, perSeason, [...vals], "none", { against: "V2" });
    expect(gate.map((g) => `${g.step}>${g.against}`)).toEqual(["V2h>V2", "V2hn>V2", "V2l>V2"]);
    expect(gate[0]!.G1.pass).toBe(true);
    expect(gate[0]!.G3.pass).toBe(true);
    expect(gate[1]!.G3.pass).toBe(true); // |bias| 0.5 vs 0.05: reported, not gated
    expect(gate[1]!.G3.bias[0]).toBeCloseTo(0.5, 9);
    expect(gate[2]!.G1.pass).toBe(false); // worse in 2025
    const perSeasonRule = evaluateGate(pooled, perSeason, [...vals], "per-season", { against: "V2" });
    expect(perSeasonRule[1]!.G3.pass).toBe(false);
    // Selection: V2h and V2hn tie on MAE (both 0) → the earlier in the preference order.
    const passing = gate.map((g) => ({ ...g, pass: g.step !== "V2l" }));
    expect(selectCandidate(passing, pooled)).toBe("V2h");
    expect(selectCandidate(passing.filter((g) => g.step !== "V2h"), pooled)).toBe("V2hn");
    expect(selectCandidate(gate.map((g) => ({ ...g, pass: false })), pooled)).toBeUndefined();
    // D1: shares of the realized depth value.
    expect(pooled.M7!.absence).toBeCloseTo(0.6, 9);
    expect(pooled.M7!.bye).toBeCloseTo(0.2, 9);
    expect(pooled.M7!.forecast).toBeCloseTo(0.2, 9);
    expect(pooled.M7!.absenceWeekShare).toBeCloseTo(1 / 3, 9);
  });
});

describe("re-scoring the swap samples (level-invariant payoff, verdict band)", () => {
  it("matchedBand reproduces the baseline's accept and reject shares on the candidate's own scale", async () => {
    const { matchedBand, verdictAt, quantile } = await import("../src/rescore");
    const base = Array.from({ length: 200 }, (_, i) => (i - 100) / 20); // −5 .. +4.95
    const accept = base.filter((x) => x >= 1.5).length / base.length;
    const reject = base.filter((x) => x <= -2).length / base.length;
    const cand = base.map((x) => 0.9 * x - 0.4); // a lower level: fewer accepts, more rejects at the live band
    const band = matchedBand(cand, { accept, reject });
    expect(cand.filter((x) => verdictAt(x, band) === "accept").length / cand.length).toBeCloseTo(accept, 9);
    expect(cand.filter((x) => verdictAt(x, band) === "reject").length / cand.length).toBeCloseTo(reject, 9);
    expect(band.accept).toBeLessThan(1.5); // the lower level needs a lower bar to accept the same share
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(matchedBand([1, 2, 3], { accept: 0, reject: 0 })).toEqual({ accept: Number.POSITIVE_INFINITY, reject: Number.NEGATIVE_INFINITY });
  });
  it("rescore: a candidate that is the baseline scaled down has zero matched-rate payoff and a positive live-band payoff deficit", async () => {
    const { rescore } = await import("../src/rescore");
    const mk = (season: number): BlockResult => {
      const swaps = Array.from({ length: 40 }, (_, i) => {
        const realized = (i - 20) / 5 + (i % 3) - 1;
        const v2 = (i - 20) / 5;
        return { season, W0: 6, deal: 0, kind: "starter" as const, side: "A" as const, rb2: false, pred: { V2: v2, V2h: 0.8 * v2 }, realized };
      });
      const rosters = [{ season, W0: 6, deal: 0, team: 0, pred: { V2: 100, V2h: 80 }, T: 100, hindsight: 110 }];
      return { season, W0: 6, weeks: [6, 7], poolSize: 50, rosters, swaps, marginals: [], depth: [], m6: [], notes: [], seconds: 0 };
    };
    const r = rescore([mk(2023), mk(2024), mk(2025)], "V2", ["V2h"]);
    for (const s of r.seasons) {
      expect(s.candidates.V2h!.M3q.discordant).toBe(0); // same ordering, matched rates: identical verdicts
      expect(s.candidates.V2h!.scale).toBeCloseTo(1.25, 9);
      expect(s.candidates.V2h!.M3s.discordant).toBe(0); // rescaled by the level, the live band agrees too
    }
    expect(r.pooled.V2h!.G2q.pass).toBe(true);
    expect(r.bands.pooled!.V2!.reduce((a, b) => a + b.n, 0)).toBe(120);
    expect(r.calibration.pooled!.V2!.slope).toBeCloseTo(1, 1);
  });
});
