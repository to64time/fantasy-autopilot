/**
 * Item E: the point-in-time source log every plan carries, the Tuesday grade of Yahoo and FantasyPros beside ours,
 * the counting rule, the walk-forward FantasyPros map and the seeded bootstrap behind the verdict.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseTeamPage, rosterFromTeamPage } from "@fa/connector-yahoo";
import { parseCsv, parseGames, parseWeeklyEcr, teamGames } from "@fa/ingest";
import type { PlayerWeekFact } from "@fa/models";
import { type FantasyPosition, fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import { type Plan, type SourceGrade, type SourceLogEntry, describeGrade, fitFpMap, gradePlan, gradeSources, planWeek, sourceTable, summarizeSourceGrades, type LiveFit } from "../src/index";

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const fit = JSON.parse(readFileSync(`${root}fixtures/models/nfl-v1.json`, "utf8")) as LiveFit;
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const games = parseGames(parseCsv(readFileSync(`${root}fixtures/ingest/games-2026-w01-w06.csv`, "utf8")));
const tg = teamGames(games.filter((g) => g.season === 2026));
const ecr = parseWeeklyEcr(parseCsv(readFileSync(`${root}fixtures/ingest/fp-weekly-2026-10-10.csv`, "utf8")));
const page = parseTeamPage(readFileSync(`${root}fixtures/hypeseason/yahoo/team-6-w05.html`, "utf8"));
const snap = rosterFromTeamPage({ leagueId: "hypeseason", period: { season: 2026, week: 5 }, rows: page.rows, ruleset, index });
const byName = (name: string) => snap.players.find((p) => p.name === name)!;

// Saturday Oct 10 after the Thursday game (TB @ DAL, Oct 8 20:15 ET), the rosters read an hour earlier.
const now = new Date("2026-10-10T18:00:00Z");
const rosterImport = { fetchedAt: new Date("2026-10-10T17:00:00Z"), periodKey: "2026-w05" };
const base = {
  leagueId: "hypeseason", ruleset, fit, index, period: { season: 2026, week: 5 }, now, rosters: new Map([[6, snap.players]]), myTeam: 6,
  factsThisSeason: [] as PlayerWeekFact[], factsLastSeason: [] as PlayerWeekFact[], ecr, injuries: [], teamGames: tg, draws: 500, rosterImport,
};

/** A box-score row worth `points` under the league's rules (1 per 20 rushing yards; kickers 1 per PAT; defenses 1 per sack, 25 points allowed = 0). */
const fact = (id: string, position: FantasyPosition, points: number, week = 5): PlayerWeekFact => {
  const stats: Record<string, number> = position === "K" ? { pat_made: points } : position === "DEF" ? { def_sack: points, def_pts_allowed: 25 } : { rush_yd: points * 20 };
  return { season: 2026, week, id, name: id, position, team: "BUF", stats, played: true };
};
const pointsOf = (f: PlayerWeekFact) => scoreStatLine(ruleset, f.position, f.stats).total;

describe("the source log on a plan built from the real Week 5 page", () => {
  expect(snap.ok).toBe(true);
  const plan = planWeek(base);
  const log = plan.sourceLog!;
  const entry = (name: string) => log.entries.find((e) => e.playerId === byName(name).id)!;

  it("carries the run time, the import's time and week, and one entry per rostered player", () => {
    expect(log.generatedAt).toBe(now.toISOString());
    expect(log.import).toEqual({ fetchedAt: "2026-10-10T17:00:00.000Z", periodKey: "2026-w05" });
    expect(log.entries).toHaveLength(snap.players.length);
    for (const e of log.entries) {
      expect(e.team).toBe(6);
      expect(e.ours).toBeGreaterThanOrEqual(0);
      expect(e.slot).toBe(snap.players.find((p) => p.id === e.playerId)!.slot);
    }
  });
  it("takes Yahoo's number from the import, kept on the played row, 0 on a bye", () => {
    expect(entry("Emeka Egbuka")).toMatchObject({ yahoo: 6.47, locked: true, slot: "W/R", kickoff: "2026-10-09T00:15:00.000Z" });
    expect(entry("Jacoby Brissett")).toMatchObject({ yahoo: 16.42, locked: false, status: "" });
    expect(entry("Ashton Jeanty")).toMatchObject({ yahoo: 9.2, status: "Q" });
    for (const name of ["Chuba Hubbard", "Rashee Rice", "Xavier Worthy"]) expect(entry(name)).toMatchObject({ onBye: true, yahoo: 0, ours: 0 });
    expect(entry("Chuba Hubbard").kickoff).toBeUndefined();
  });
  it("takes FantasyPros' r2p_pts from this week's page where the player is ranked", () => {
    expect(entry("Kyren Williams").fantasypros).toBe(18.4);
    expect(entry("Spencer Shrader").fantasypros).toBe(8.1);
    expect(log.entries.find((e) => e.playerId === "DEF:CIN")!.fantasypros).toBe(9.6);
    expect(entry("Jacoby Brissett").fantasypros).toBeDefined();
  });
  it("is the same log on the same inputs", () => {
    expect(planWeek(base).sourceLog).toEqual(log);
  });
  it("has no import block when the plan input carries none", () => {
    const { rosterImport: _r, ...without } = base;
    expect(planWeek(without).sourceLog!.import).toBeUndefined();
  });
});

describe("gradeSources on the Week 5 plan with hand-made box scores", () => {
  const plan = planWeek(base);
  const facts = snap.players.filter((p) => !p.bye).map((p, i) => fact(p.id, p.position, 4 + (i % 5) * 3));
  const grade = gradeSources({ ruleset, plans: [plan], facts, myTeam: 6, expectedTeams: 12 });

  it("scores the paired non-bye players whose kickoff the run preceded (the Thursday player is left out)", () => {
    expect(grade.eligible).toBe(13); // 16 rostered − 3 on a bye
    expect(grade.noRunBeforeKickoff).toBe(1); // Egbuka kicked off before the Saturday run
    expect(grade.scored).toBe(12);
    expect(grade.yahooCoverage).toBe(1);
    expect(grade.metrics.ours.n).toBe(12);
    expect(grade.metrics.yahoo.n).toBe(12);
    expect(grade.metrics.fantasypros.n).toBeGreaterThan(0);
    expect(grade.metrics.fantasypros.n).toBeLessThanOrEqual(12);
    expect(grade.fpMapped).toBe(false);
    expect(grade.missingFacts).toBe(0);
  });
  it("computes MAE, bias and RMSE from the log and the facts", () => {
    const actual = new Map(facts.map((f) => [f.id, pointsOf(f)]));
    const egbuka = byName("Emeka Egbuka").id;
    const rows = plan.sourceLog!.entries.filter((e) => !e.onBye && e.playerId !== egbuka);
    const mae = (v: (e: SourceLogEntry) => number) => rows.reduce((t, e) => t + Math.abs(actual.get(e.playerId)! - v(e)), 0) / rows.length;
    expect(grade.metrics.ours.mae).toBeCloseTo(mae((e) => e.ours), 10);
    expect(grade.metrics.yahoo.mae).toBeCloseTo(mae((e) => e.yahoo!), 10);
    expect(grade.metrics.blend.mae).toBeCloseTo(mae((e) => (e.ours + e.yahoo!) / 2), 10);
    expect(grade.metrics.blend21.mae).toBeCloseTo(mae((e) => (2 * e.ours + e.yahoo!) / 3), 10);
    expect(grade.metrics.yahoo.bias).toBeCloseTo(rows.reduce((t, e) => t + (actual.get(e.playerId)! - e.yahoo!), 0) / rows.length, 10);
    expect(grade.metrics.yahoo.rmse).toBeGreaterThanOrEqual(grade.metrics.yahoo.mae);
  });
  it("splits my starters from my roster, by status and by Yahoo age at kickoff", () => {
    expect(grade.splits.myRoster.ours.n).toBe(12);
    expect(grade.splits.myStarters.ours.n).toBe(9); // 10 starters minus the Thursday player
    expect(grade.splits.allRosters).toEqual(grade.metrics);
    expect(grade.byStatus.Q!.yahoo.n).toBe(3); // Jeanty, Chase, Caleb Williams
    expect(grade.byStatus.healthy!.yahoo.n).toBe(9);
    // The import at 17:00Z Saturday; Sunday 13:00 ET = 17:00Z is 24 h later, Monday night more than 48 h.
    expect(grade.byYahooAge["24-48h"]!.yahoo.n).toBe(10);
    expect(grade.byYahooAge[">=48h"]!.yahoo.n).toBe(2); // Kyren Williams, Khalil Shakir (Monday)
    expect(grade.medianYahooAgeHours).toBeGreaterThan(24);
    expect(grade.medianYahooAgeHours).toBeLessThan(48);
  });
  it("does not count a week with one roster, and says why", () => {
    expect(grade.counted).toBe(false);
    expect(grade.countReasons).toEqual(["1 of 12 rosters"]);
    expect(grade.sameWeekImport).toBe(true);
  });
  it("grades the lineup each source picks against hindsight", () => {
    expect(grade.teamWeeks).toBe(1);
    for (const s of ["ours", "yahoo", "fantasypros", "blend", "blend21"] as const) {
      expect(grade.regret[s]).toBeGreaterThanOrEqual(0);
      expect(grade.regret[s]).toBeLessThanOrEqual(grade.hindsightMean);
    }
  });
  it("rides along on gradePlan and describeGrade", () => {
    const g = gradePlan(ruleset, plan, facts, undefined, { expectedTeams: 12 });
    expect(g.sources).toBeDefined();
    expect(g.sources!.metrics).toEqual(grade.metrics);
    expect(g.sources!.summary!.verdict).toBe("undecided");
    const text = describeGrade(g);
    expect(text).toMatch(/Sources \(12 player-weeks, 1 rosters\): MAE ours \d+\.\d\d · Yahoo \d+\.\d\d/);
    expect(text).toContain("not counted: 1 of 12 rosters");
    expect(sourceTable([g.sources!])).toContain("| 2026-w05 | live, not counted | 12 | 100% |");
  });
});

/** Synthetic league: 12 rosters of 11 players with every source's number, one plan run per call. */
const POS: Array<[FantasyPosition, string]> = [["QB", "QB"], ["RB", "RB"], ["RB", "RB"], ["WR", "WR"], ["WR", "WR"], ["TE", "TE"], ["WR", "W/T"], ["RB", "W/R"], ["K", "K"], ["DEF", "DEF"], ["RB", "BN"]];
const SUNDAY = new Date("2026-10-11T17:00:00Z");
const THURSDAY = new Date("2026-10-09T00:15:00Z");
interface Synth {
  generatedAt: string;
  importAt?: string;
  importKey?: string;
  teams?: number;
  yahooShare?: number;
  thursdayOurs?: number;
  value?: (team: number, i: number) => { ours: number; yahoo: number; fantasypros?: number };
}
function synthPlan(o: Synth): Plan {
  const entries: SourceLogEntry[] = [];
  const teams = o.teams ?? 12;
  let k = 0;
  for (let t = 1; t <= teams; t++) {
    POS.forEach(([position, slot], i) => {
      const v = o.value?.(t, i) ?? { ours: 10 + i, yahoo: 10 + i + (t % 3) - 1, fantasypros: 2 * (10 + i) };
      const thursday = t === 1 && i === 0;
      const withYahoo = o.yahooShare === undefined || k++ % 10 < o.yahooShare * 10;
      entries.push({
        playerId: `t${t}p${i}`, name: `T${t} P${i}`, position, nflTeam: thursday ? "TB" : "BUF", team: t, slot, status: i === 1 ? "Q" : "", onBye: false,
        kickoff: (thursday ? THURSDAY : SUNDAY).toISOString(), locked: false, ours: thursday && o.thursdayOurs !== undefined ? o.thursdayOurs : v.ours,
        ...(withYahoo ? { yahoo: v.yahoo } : {}), ...(v.fantasypros !== undefined ? { fantasypros: v.fantasypros } : {}),
      });
    });
  }
  const mine = entries.filter((e) => e.team === 6);
  return {
    leagueId: "hypeseason", period: { season: 2026, week: 5 }, periodKey: "2026-w05", modelVersion: "v1", seed: 1, generatedAt: o.generatedAt,
    forecasts: {}, lineup: mine.map((e) => ({ slot: e.slot, playerId: e.playerId })), previousLineup: [], changes: [], myTotal: { mean: 0, sd: 0, p10: 0, p50: 0, p90: 0 },
    streaming: [], scratches: [], intents: [], notes: [],
    sourceLog: { generatedAt: o.generatedAt, ...(o.importAt ? { import: { fetchedAt: o.importAt, periodKey: o.importKey ?? "2026-w05" } } : {}), entries },
  };
}
/** Every synthetic player scores his "ours" number plus a team-dependent wobble. */
const synthFacts = (plan: Plan, actual: (e: SourceLogEntry) => number): PlayerWeekFact[] => plan.sourceLog!.entries.map((e) => fact(e.playerId, e.position, Math.max(0, Math.round(actual(e)))));
const FRIDAY = "2026-10-09T20:00:00Z";

describe("the counting rule", () => {
  const good = synthPlan({ generatedAt: "2026-10-10T18:00:00Z", importAt: FRIDAY });
  const facts = synthFacts(good, (e) => e.ours + 1);
  it("counts a week with all rosters, Yahoo everywhere, a same-week import under 48 h old", () => {
    const g = gradeSources({ ruleset, plans: [good], facts, expectedTeams: 12 });
    expect(g).toMatchObject({ teams: 12, eligible: 132, scored: 131, noRunBeforeKickoff: 1, yahooCoverage: 1, sameWeekImport: true, counted: true, countReasons: [] });
    expect(g.medianYahooAgeHours).toBeCloseTo(45, 5);
    expect(g.teamWeeks).toBe(12);
  });
  it("infers my team from the plan's lineup", () => {
    const g = gradeSources({ ruleset, plans: [good], facts, expectedTeams: 12 });
    expect(g.splits.myRoster.ours.n).toBe(11);
    expect(g.splits.myStarters.ours.n).toBe(10);
  });
  it("refuses a missing roster, thin Yahoo coverage, another week's import and a stale import", () => {
    expect(gradeSources({ ruleset, plans: [synthPlan({ generatedAt: "2026-10-10T18:00:00Z", importAt: FRIDAY, teams: 11 })], facts, expectedTeams: 12 }).countReasons).toEqual(["11 of 12 rosters"]);
    const thin = gradeSources({ ruleset, plans: [synthPlan({ generatedAt: "2026-10-10T18:00:00Z", importAt: FRIDAY, yahooShare: 0.8 })], facts, expectedTeams: 12 });
    expect(thin.countReasons).toEqual(["Yahoo coverage 80% < 90%"]);
    expect(thin.scored).toBeLessThan(thin.eligible);
    // A run whose import was read for another week never speaks for this one: nothing is scored from it.
    const other = gradeSources({ ruleset, plans: [synthPlan({ generatedAt: "2026-10-10T18:00:00Z", importAt: FRIDAY, importKey: "2026-w04" })], facts, expectedTeams: 12 });
    expect(other.countReasons).toEqual(["no run before kickoff", "0 of 12 rosters", "Yahoo coverage 0% < 90%", "import from another week", "Yahoo age unknown"]);
    expect(other).toMatchObject({ scored: 0, eligible: 132, noRunBeforeKickoff: 132, otherWeekRuns: 1 });
    const stale = gradeSources({ ruleset, plans: [synthPlan({ generatedAt: "2026-10-10T18:00:00Z", importAt: "2026-10-08T12:00:00Z" })], facts, expectedTeams: 12 });
    expect(stale.countReasons).toEqual(["median Yahoo age 77 h > 48 h"]);
    expect(gradeSources({ ruleset, plans: [synthPlan({ generatedAt: "2026-10-10T18:00:00Z" })], facts, expectedTeams: 12 }).countReasons).toEqual(["no run before kickoff", "0 of 12 rosters", "Yahoo coverage 0% < 90%", "import from another week", "Yahoo age unknown"]);
  });
  it("never counts seeded evidence, but scores it without the import-before-kickoff requirement", () => {
    const retro = synthPlan({ generatedAt: "2026-10-08T12:00:00Z", importAt: "2026-10-13T12:00:00Z" });
    expect(gradeSources({ ruleset, plans: [retro], facts, expectedTeams: 12, provenance: "atmfl-retro" }).scored).toBe(0);
    const g = gradeSources({ ruleset, plans: [retro], facts, expectedTeams: 12, provenance: "atmfl-retro", waiveImportTiming: true });
    expect(g.provenance).toBe("atmfl-retro");
    expect(g.scored).toBe(132);
    expect(g.counted).toBe(false);
    expect(g.countReasons[0]).toBe("seeded (atmfl-retro)");
  });
});

describe("the per-player latest-run-before-kickoff rule", () => {
  const early = synthPlan({ generatedAt: "2026-10-08T12:00:00Z", importAt: "2026-10-08T10:00:00Z", thursdayOurs: 30 });
  const late = synthPlan({ generatedAt: "2026-10-10T18:00:00Z", importAt: FRIDAY, thursdayOurs: 99 });
  const facts = synthFacts(late, (e) => e.ours);
  it("takes the Thursday player from the earlier run and everyone else from the later one", () => {
    const g = gradeSources({ ruleset, plans: [late, early], facts, expectedTeams: 12 });
    expect(g.runs).toBe(2);
    expect(g.scored).toBe(132);
    expect(g.noRunBeforeKickoff).toBe(0);
    // Everyone scores his "ours" from the late run: ours is exact except the Thursday player, valued 30 in the run used.
    const thursdayActual = pointsOf(facts.find((f) => f.id === "t1p0")!);
    expect(g.metrics.ours.mae * 132).toBeCloseTo(Math.abs(thursdayActual - 30), 6);
    expect(g.counted).toBe(true);
  });
  it("leaves out players whose game is not final when told which are", () => {
    const g = gradeSources({ ruleset, plans: [late], facts, expectedTeams: 12, finalTeams: new Set(["BUF"]) });
    expect(g.unfinished).toBe(1); // the Thursday player's team (TB) is not in the set
    expect(g.scored).toBe(131);
    expect(g.eligible).toBe(131);
    expect(g.noRunBeforeKickoff).toBe(0);
  });
  it("takes nobody from a run whose import was read for another week, so a player dropped after it does not void the week", () => {
    // Tuesday's run opens the week on last week's import; a player on it is dropped before the next run (he is absent there).
    const tuesday = synthPlan({ generatedAt: "2026-10-07T01:00:00Z", importAt: "2026-10-07T00:30:00Z", importKey: "2026-w04" });
    tuesday.sourceLog!.entries.push({ ...tuesday.sourceLog!.entries[5]!, playerId: "dropped", name: "Dropped" });
    const g = gradeSources({ ruleset, plans: [late, early, tuesday], facts, expectedTeams: 12 });
    expect(g).toMatchObject({ runs: 3, scored: 132, sameWeekImport: true, counted: true, countReasons: [], otherWeekRuns: 1 });
    expect(g.eligible).toBe(133);
    expect(g.noRunBeforeKickoff).toBe(1);
  });
  it("skips a run whose import came after the kickoff", () => {
    const lateImport = synthPlan({ generatedAt: "2026-10-08T12:00:00Z", importAt: "2026-10-09T06:00:00Z", thursdayOurs: 30 });
    const g = gradeSources({ ruleset, plans: [lateImport, late], facts, expectedTeams: 12 });
    expect(g.noRunBeforeKickoff).toBe(1);
    expect(g.scored).toBe(131);
  });
});

describe("the lineup regret per source", () => {
  it("charges the source whose lineup leaves points on the bench", () => {
    // Ours ranks the bench RB (i = 10) below the W/R RB (i = 7); Yahoo the other way round; the bench RB scores more.
    const plan = synthPlan({ generatedAt: "2026-10-10T18:00:00Z", importAt: FRIDAY, value: (_t, i) => ({ ours: i === 10 ? 5 : 10 + i, yahoo: i === 10 ? 30 : 10 + i }) });
    const facts = synthFacts(plan, (e) => (e.playerId.endsWith("p10") ? 25 : 10));
    const g = gradeSources({ ruleset, plans: [plan], facts, expectedTeams: 12 });
    expect(g.regret.yahoo).toBe(0);
    expect(g.regret.ours).toBe(15);
    expect(g.regret.blend).toBe(0); // (5 + 30) / 2 = 17.5 beats the 17 of the W/R back
    expect(g.hindsightMean).toBe(9 * 10 + 25);
  });
});

describe("the walk-forward FantasyPros map", () => {
  const plan = synthPlan({ generatedAt: "2026-10-10T18:00:00Z", importAt: FRIDAY });
  const facts = synthFacts(plan, (e) => e.ours);
  const stats = (n: number, f: (x: number) => number, from = 1) => {
    const s = { n: 0, sx: 0, sy: 0, sxx: 0, sxy: 0 };
    for (let i = 0; i < n; i++) {
      const x = from + i, y = f(x);
      s.n++; s.sx += x; s.sy += y; s.sxx += x * x; s.sxy += x * y;
    }
    return s;
  };
  const prior = (week: number, counted: boolean, fpStats: SourceGrade["fpStats"]): SourceGrade => ({ ...gradeSources({ ruleset, plans: [{ ...plan, period: { season: 2026, week }, periodKey: `2026-w0${week}` }], facts, expectedTeams: 12 }), week, periodKey: `2026-w0${week}`, counted, fpStats });

  it("is identity on the first week and fitted per position from earlier counted weeks after it", () => {
    expect(fitFpMap([], 5)).toBeUndefined();
    const g0 = gradeSources({ ruleset, plans: [plan], facts, expectedTeams: 12 });
    expect(g0.fpMapped).toBe(false);
    const wr = stats(25, (x) => 2 + 0.5 * x);
    const map = fitFpMap([prior(3, true, { WR: wr })], 5)!;
    expect(map.WR!.a).toBeCloseTo(2, 8);
    expect(map.WR!.b).toBeCloseTo(0.5, 8);
    expect(map.WR!.n).toBe(25);
    // Positions without enough rows take the pooled fit, which here is the WR fit itself.
    expect(map.RB).toEqual(map.WR);
    expect(map.QB).toEqual(map.WR);
  });
  it("uses only counted weeks before the graded one, and applies the map to the week's FantasyPros numbers", () => {
    const wr = stats(25, (x) => 2 + 0.5 * x);
    expect(fitFpMap([prior(3, false, { WR: wr })], 5)).toBeUndefined();
    expect(fitFpMap([prior(5, true, { WR: wr })], 5)).toBeUndefined();
    expect(fitFpMap([prior(6, true, { WR: wr })], 5)).toBeUndefined();
    const g = gradeSources({ ruleset, plans: [plan], facts, expectedTeams: 12, priorGrades: [prior(3, true, { WR: wr })] });
    expect(g.fpMapped).toBe(true);
    expect(g.fpMap!.WR).toMatchObject({ a: expect.closeTo(2, 8), b: expect.closeTo(0.5, 8) });
    // FantasyPros carries 2 × ours; mapped to 2 + 0.5 × that = ours + 2, so its MAE against actual (= ours) is 2.
    expect(g.metrics.fantasypros.mae).toBeCloseTo(2, 8);
    expect(g.oursOnFp.n).toBe(g.metrics.fantasypros.n);
    // Two counted weeks with the same relation give the same map.
    const two = fitFpMap([prior(2, true, { WR: stats(25, (x) => 2 + 0.5 * x) }), prior(3, true, { WR: stats(30, (x) => 2 + 0.5 * x, 40) })], 5)!;
    expect(two.WR!.b).toBeCloseTo(0.5, 8);
    expect(two.WR!.n).toBe(55);
  });
});

describe("summarizeSourceGrades", () => {
  /** A counted week with the given pooled numbers (metrics shaped like gradeSources writes them). */
  const fake = (week: number, o: { ours: number; yahoo: number; blend?: number; regretOurs: number; regretBlend: number; counted?: boolean; qOurs?: number; qYahoo?: number }): SourceGrade => {
    const m = (mae: number, bias = 0) => ({ n: 100, mae, bias, rmse: mae * 1.3, spearman: 0.5 });
    const blend = o.blend ?? (o.ours + o.yahoo) / 2;
    const metrics = { ours: m(o.ours), yahoo: m(o.yahoo), fantasypros: m(o.ours + 0.1), blend: m(blend), blend21: m((2 * o.ours + o.yahoo) / 3) };
    return {
      periodKey: `2026-w${String(week).padStart(2, "0")}`, season: 2026, week, runs: 1, teams: 12, eligible: 100, scored: 100, yahooCoverage: 1, fpCoverage: 1, noRunBeforeKickoff: 0, unfinished: 0, missingFacts: 0,
      medianYahooAgeHours: 20, sameWeekImport: true, counted: o.counted ?? true, countReasons: [], fpMapped: false, fpStats: {},
      metrics, oursOnFp: m(o.ours), byPosition: { ours: { WR: m(o.ours) }, yahoo: { WR: m(o.yahoo) }, fantasypros: {}, blend: { WR: m(blend) }, blend21: {} },
      splits: { myStarters: metrics, myRoster: metrics, allRosters: metrics },
      byStatus: { Q: { ...metrics, ours: m(o.ours, o.qOurs ?? 0), yahoo: m(o.yahoo, o.qYahoo ?? 0) } },
      byYahooAge: { "<24h": metrics },
      regret: { ours: o.regretOurs, yahoo: o.regretOurs + 1, fantasypros: o.regretOurs, blend: o.regretBlend, blend21: o.regretBlend }, hindsightMean: 120, teamWeeks: 12,
    };
  };
  const eight = Array.from({ length: 8 }, (_, i) => fake(i + 1, { ours: 5 + 0.05 * i, yahoo: 5.2 + 0.05 * i, regretOurs: 8 + 0.1 * i, regretBlend: 7.2 + 0.1 * i, qOurs: 0.1, qYahoo: 0.9 }));

  it("is deterministic for a seed and pools the counted weeks only", () => {
    const a = summarizeSourceGrades(eight);
    const b = summarizeSourceGrades(eight);
    expect(a).toEqual(b);
    expect(a.countedWeeks).toBe(8);
    expect(a.pooled.ours.n).toBe(800);
    expect(a.pooled.ours.mae).toBeCloseTo(5.175, 8);
    expect(a.regretVsOurs.blend.mean).toBeCloseTo(-0.8, 8);
    expect(a.regretVsOurs.blend.ci90[0]).toBeLessThanOrEqual(a.regretVsOurs.blend.mean);
    expect(a.regretVsOurs.blend.ci90[1]).toBeGreaterThanOrEqual(a.regretVsOurs.blend.mean);
    expect(a.questionable).toEqual({ n: 800, ours: expect.closeTo(0.1, 8), yahoo: expect.closeTo(0.9, 8) });
    expect(a.yahooByAge["<24h"]!.n).toBe(800);
    expect(a.fantasypros.maeDiff).toBeCloseTo(0.1, 8);
    const other = summarizeSourceGrades(eight, { seed: 7 });
    expect(other.verdict).toBe(a.verdict);
    expect(other.regretVsOurs.blend.mean).toBe(a.regretVsOurs.blend.mean);
    const withUncounted = summarizeSourceGrades([...eight, fake(9, { ours: 9, yahoo: 9, regretOurs: 20, regretBlend: 20, counted: false })]);
    expect(withUncounted.pooled.ours.n).toBe(800);
    expect(withUncounted.countedWeeks).toBe(8);
    expect(summarizeSourceGrades([...eight.slice(0, 7), fake(8, { ours: 5, yahoo: 5, regretOurs: 8, regretBlend: 8, counted: false })], { includeUncounted: true }).weeks).toBe(8);
  });
  it("adopts the blend when its regret is below ours with the interval below zero", () => {
    const s = summarizeSourceGrades(eight);
    expect(s.verdict).toBe("adopt");
    expect(s.verdictText).toMatch(/^adopt the 50\/50 blend: regret -0\.80/);
  });
  it("is undecided before eight counted weeks, keeps ours on a wash, kills on a clearly worse Yahoo", () => {
    expect(summarizeSourceGrades(eight.slice(0, 7)).verdict).toBe("undecided");
    expect(summarizeSourceGrades(eight.slice(0, 7)).verdictText).toBe("undecided: 7 of 8 counted weeks");
    const wash = Array.from({ length: 8 }, (_, i) => fake(i + 1, { ours: 5, yahoo: 5.1, blend: 5.02, regretOurs: 8, regretBlend: 8 + (i % 2 ? 0.3 : -0.3) }));
    expect(summarizeSourceGrades(wash).verdict).toBe("keep");
    const tieButBetterMae = Array.from({ length: 8 }, (_, i) => fake(i + 1, { ours: 5, yahoo: 4.8, blend: 4.85, regretOurs: 8, regretBlend: 8 + (i % 2 ? 0.1 : -0.1) }));
    expect(summarizeSourceGrades(tieButBetterMae).verdict).toBe("adopt");
    const bad = Array.from({ length: 8 }, (_, i) => fake(i + 1, { ours: 5, yahoo: 5.6 + 0.02 * i, regretOurs: 8, regretBlend: 8.5 }));
    const k = summarizeSourceGrades(bad);
    expect(k.verdict).toBe("kill");
    expect(k.maeVsOurs.yahoo.ci90[0]).toBeGreaterThan(0.5);
  });
});
