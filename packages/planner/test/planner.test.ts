import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ImportedPlayer } from "@fa/connector-manual";
import type { EcrRow, TeamGameView } from "@fa/ingest";
import { PlayerIndex, type FantasyPosition } from "@fa/players";
import { hasErrors, requireRuleset, validateLineup } from "@fa/rules";
import type { TradeIdea } from "@fa/decisions";
import { SIMULATED_DRAWS, describeIdeas, describeIncoming, describeOffer, matchesNote, describePickups, describePlan, describePlayoffs, gradeIncomingOffers, keepHeldLineup, keepPreviousSlots, lineupPayload, localInstant, makeForecaster, nextWaiverAlert, gradeOffer, planWeek, playoffHorizon, playoffOdds, playoffWeights, restOfSeason, tradeContext, tradeDeadlinePassed, tradeIdeas, tradeIdeasSnapshot, valuationOptions, type LiveFit } from "../src/index";
import { evaluateScan } from "../src/scans";
import { gradeTrade, optimizeLineup } from "@fa/decisions";
import { freeAgentCandidates } from "../src/market";
import { idempotencyKey } from "@fa/core";

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const fit = JSON.parse(readFileSync(`${root}fixtures/models/nfl-v1.json`, "utf8")) as LiveFit;

const kick = (iso: string) => new Date(iso);
const game = (team: string, opponent: string, kickoff: string, implied = 23): TeamGameView => ({
  team: team as never, opponent: opponent as never, home: true, kickoff: kick(kickoff), gameId: `2026_06_${opponent}_${team}`, impliedTotal: implied, favoredBy: 0, total: 46, final: false,
});
const teamGames = new Map<string, TeamGameView>();
for (const [t, o, k, imp] of [["BUF", "LA", "2026-10-15T00:15:00Z", 28], ["LA", "BUF", "2026-10-15T00:15:00Z", 24], ["DET", "KC", "2026-10-18T17:00:00Z", 26], ["KC", "DET", "2026-10-18T17:00:00Z", 25], ["NYJ", "MIA", "2026-10-18T17:00:00Z", 20], ["MIA", "NYJ", "2026-10-18T17:00:00Z", 20], ["SEA", "ARI", "2026-10-18T20:25:00Z", 22], ["ARI", "SEA", "2026-10-18T20:25:00Z", 22]] as const) {
  teamGames.set(`2026|6|${t}`, game(t, o, k, imp));
}
// CIN is on a bye: no game.

const mk = (id: string, name: string, position: FantasyPosition, team: string, slot: string, status?: string): ImportedPlayer => ({
  id, name, positions: [position], position, team, slot, status, bye: false, matchedVia: "test",
});
const mine: ImportedPlayer[] = [
  mk("qb1", "Josh Allen", "QB", "BUF", "QB"),
  mk("rb1", "Jahmyr Gibbs", "RB", "DET", "RB"), mk("rb2", "Breece Hall", "RB", "NYJ", "RB"),
  mk("wr1", "Amon-Ra St. Brown", "WR", "DET", "WR"), mk("wr2", "Garrett Wilson", "WR", "NYJ", "WR", "O"),
  mk("te1", "Sam LaPorta", "TE", "DET", "TE"), mk("wr3", "Puka Nacua", "WR", "LA", "W/T"), mk("rb3", "Kenneth Walker", "RB", "SEA", "W/R"),
  mk("k1", "Tyler Bass", "K", "BUF", "K"), mk("DEF:CIN", "CIN D/ST", "DEF", "CIN", "DEF"),
  mk("wr4", "Marvin Harrison", "WR", "ARI", "BN"), mk("wr5", "Tee Higgins", "WR", "CIN", "BN"), mk("te2", "Trey McBride", "TE", "ARI", "BN"),
  mk("rb4", "Zach Charbonnet", "RB", "SEA", "BN"), mk("qb2", "Matthew Stafford", "QB", "LA", "BN"), mk("DEF:NYJ", "NYJ D/ST", "DEF", "NYJ", "BN"),
];
const theirs: ImportedPlayer[] = [
  mk("oqb", "Jared Goff", "QB", "DET", "QB"), mk("orb1", "Isiah Pacheco", "RB", "KC", "RB"), mk("orb2", "De'Von Achane", "RB", "MIA", "RB"),
  mk("owr1", "Tyreek Hill", "WR", "MIA", "WR"), mk("owr2", "Rashee Rice", "WR", "KC", "WR"), mk("ote", "Travis Kelce", "TE", "KC", "TE"),
  mk("owr3", "Jaylen Waddle", "WR", "MIA", "W/T"), mk("orb3", "Kyren Williams", "RB", "LA", "W/R"), mk("ok", "Harrison Butker", "K", "KC", "K"), mk("DEF:DET", "DET D/ST", "DEF", "DET", "DEF"),
];
const ecr = (fantasyprosId: string, name: string, position: FantasyPosition, team: string, rank: number): EcrRow => ({ scrapeDate: "2026-10-09", fantasyprosId, name, position, team: team as never, ecr: rank });
const ecrRows: EcrRow[] = [
  ecr("1", "Josh Allen", "QB", "BUF", 1), ecr("2", "Jared Goff", "QB", "DET", 8), ecr("3", "Matthew Stafford", "QB", "LA", 14),
  ecr("4", "Jahmyr Gibbs", "RB", "DET", 2), ecr("5", "Breece Hall", "RB", "NYJ", 9), ecr("6", "Kenneth Walker", "RB", "SEA", 15), ecr("7", "Zach Charbonnet", "RB", "SEA", 45),
  ecr("8", "Isiah Pacheco", "RB", "KC", 12), ecr("9", "De'Von Achane", "RB", "MIA", 6), ecr("10", "Kyren Williams", "RB", "LA", 7),
  ecr("11", "Amon-Ra St. Brown", "WR", "DET", 3), ecr("12", "Garrett Wilson", "WR", "NYJ", 10), ecr("13", "Puka Nacua", "WR", "LA", 5), ecr("14", "Marvin Harrison", "WR", "ARI", 20),
  ecr("15", "Tyreek Hill", "WR", "MIA", 4), ecr("16", "Rashee Rice", "WR", "KC", 12), ecr("17", "Jaylen Waddle", "WR", "MIA", 18),
  ecr("18", "Sam LaPorta", "TE", "DET", 3), ecr("19", "Trey McBride", "TE", "ARI", 2), ecr("20", "Travis Kelce", "TE", "KC", 4),
  ecr("21", "Tyler Bass", "K", "BUF", 4), ecr("22", "Harrison Butker", "K", "KC", 2), ecr("23", "Jason Myers", "K", "SEA", 9),
  ecr("30", "New York Jets", "DEF", "NYJ", 5), ecr("31", "Detroit Lions", "DEF", "DET", 3), ecr("32", "Miami Dolphins", "DEF", "MIA", 9), ecr("33", "Cincinnati Bengals", "DEF", "CIN", 12),
];
const rosters = new Map([[6, mine], [4, theirs]]);
const base = {
  leagueId: "hypeseason", ruleset, fit, index: new PlayerIndex([{ id: "k-myers", name: "Jason Myers", position: "K", team: "SEA" }]), period: { season: 2026, week: 6 }, rosters, myTeam: 6, opponentTeam: 4,
  factsThisSeason: [], factsLastSeason: [], ecr: ecrRows, injuries: [], teamGames, draws: 2000,
};

describe("planWeek", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  const plan = planWeek({ ...base, now });

  it("produces a legal lineup and a reproducible simulation", () => {
    const roster = mine.map((p) => ({ id: p.id, positions: p.positions, status: p.status }));
    expect(hasErrors(validateLineup(ruleset, roster, plan.lineup))).toBe(false);
    const again = planWeek({ ...base, now });
    expect(again.myTotal).toEqual(plan.myTotal);
    expect(again.winProbability).toBe(plan.winProbability);
    expect(plan.winProbability).toBeGreaterThan(0.3);
    expect(plan.winProbability).toBeLessThan(0.9);
  });
  it("benches the Out receiver and the bye-week defense, and starts the bench defense", () => {
    const slot = Object.fromEntries(plan.lineup.map((a) => [a.playerId, a.slot]));
    expect(plan.forecasts.wr2!.pPlay).toBe(0);
    expect(slot.wr2).toBe("BN");
    expect(plan.forecasts["DEF:CIN"]!.onBye).toBe(true);
    expect(plan.forecasts["DEF:CIN"]!.expected).toBe(0);
    expect(slot["DEF:NYJ"]).toBe("DEF");
    expect(plan.forecasts.wr5!.expected).toBe(0); // Higgins on the CIN bye
  });
  it("uses the market: a higher implied total lifts the forecast", () => {
    const hi = planWeek({ ...base, now, teamGames: new Map([...teamGames, ["2026|6|BUF", game("BUF", "LA", "2026-10-15T00:15:00Z", 32)]]) });
    expect(hi.forecasts.qb1!.expected).toBeGreaterThan(plan.forecasts.qb1!.expected);
  });
  it("caps an unranked player below the consensus page", () => {
    const unranked = planWeek({ ...base, now, ecr: ecrRows.filter((r) => r.name !== "Zach Charbonnet") });
    expect(unranked.forecasts.rb4!.rank).toBeUndefined();
    // Without a rank he cannot project above the last RB on the page (Walker, rank 15).
    expect(unranked.forecasts.rb4!.meanIfPlays).toBeLessThanOrEqual(unranked.forecasts.rb3!.meanIfPlays + 0.01);
    expect(unranked.forecasts.rb4!.pPlay).toBeLessThanOrEqual(plan.forecasts.rb4!.pPlay); // deep tier without a rank
  });
  it("records intents only for real changes and streams when the edge is clear", () => {
    expect(plan.intents.some((i) => i.type === "set_lineup")).toBe(true);
    const k = plan.streaming.find((s) => s.position === "K")!;
    expect(k.best?.name).toBe("Jason Myers"); // the only K free agent
    expect(typeof k.recommend).toBe("boolean");
    expect(describePlan(plan)).toContain("Week 6 plan");
  });
  it("honours owner preferences: no pickups at hidden positions, no drop of a protected player", () => {
    const hidden = planWeek({ ...base, now, preferences: { hiddenPickupPositions: ["K"] } });
    expect(hidden.streaming.find((s) => s.position === "K")).toBeUndefined();
    expect(hidden.streaming.find((s) => s.position === "DEF")).toBeDefined();
    expect(hidden.notes).toContain("No pickup suggestions at K (owner preference).");
    const k = plan.streaming.find((s) => s.position === "K")!;
    const forced = planWeek({ ...base, now, streamingThreshold: -100, preferences: { protectedPlayerIds: [k.current!.id] } });
    expect(forced.streaming.find((s) => s.position === "K")!.recommend).toBe(true);
    expect(forced.intents.filter((i) => i.type === "add_drop" && (i.payload as { drop?: string }).drop === k.current!.id)).toEqual([]);
    expect(forced.notes.some((n) => /K stream skipped: Tyler Bass is protected/.test(n))).toBe(true);
    const open = planWeek({ ...base, now, streamingThreshold: -100 });
    expect(open.intents.some((i) => i.type === "add_drop" && (i.payload as { drop?: string }).drop === k.current!.id)).toBe(true);
  });
  it("locks players whose game has kicked off", () => {
    const later = planWeek({ ...base, now: new Date("2026-10-15T01:00:00Z") }); // after BUF-LA kickoff
    expect(later.forecasts.qb1!.locked).toBe(true);
    expect(later.forecasts.rb1!.locked).toBe(false);
    const slot = Object.fromEntries(later.lineup.map((a) => [a.playerId, a.slot]));
    expect(slot.qb1).toBe("QB");
  });
});

describe("restOfSeason", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  it("forecasts each remaining week: this week's status and lines, later weeks healthy, byes from the schedule", () => {
    const ros = restOfSeason({ ...base, now });
    expect(ros.weeks).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14]);
    const wilson = ros.players.get("wr2")!; // Out this week
    expect(wilson.weekly[0]).toBe(0);
    expect(wilson.weekly[1]).toBeGreaterThan(0);
    expect(wilson.total).toBeCloseTo(wilson.weekly.reduce((a, b) => a + b, 0), 6);
    const cin = ros.players.get("DEF:CIN")!; // bye this week
    expect(cin.weekly[0]).toBe(0);
    expect(cin.weekly[1]).toBeGreaterThan(0);
    // BUF has the highest implied total this week: Allen's week 6 beats his line-less later weeks.
    const allen = ros.players.get("qb1")!;
    expect(allen.weekly[0]).toBeGreaterThan(allen.weekly[1]!);
    expect(allen.weekly[1]).toBeCloseTo(allen.weekly[2]!, 6);
    expect(ros.players.has("oqb")).toBe(true); // every roster, not only mine
    expect(restOfSeason({ ...base, now }, { throughWeek: 17 }).weeks).toHaveLength(12);
    expect(restOfSeason({ ...base, now }, { extra: [{ id: "fa-k", name: "Jason Myers", position: "K", team: "SEA" }] }).players.get("fa-k")!.total).toBeGreaterThan(0);
  });
  it("a player unranked this week keeps his most recent earlier rank for later weeks, and this week's forecast is unchanged", () => {
    // Tee Higgins (CIN, bye this week) is on no weekly page; two earlier scrapes rank him, the newer one counts.
    const prior: EcrRow[] = [
      { scrapeDate: "2026-09-25", fantasyprosId: "40", name: "Tee Higgins", position: "WR", team: "CIN" as never, ecr: 30 },
      { scrapeDate: "2026-10-02", fantasyprosId: "40", name: "Tee Higgins", position: "WR", team: "CIN" as never, ecr: 8 },
      { scrapeDate: "2026-10-02", fantasyprosId: "11", name: "Amon-Ra St. Brown", position: "WR", team: "DET" as never, ecr: 40 }, // ranked this week (3): the prior row is ignored
    ];
    const without = restOfSeason({ ...base, now });
    const withPrior = restOfSeason({ ...base, now, priorEcr: prior });
    const h0 = without.players.get("wr5")!;
    const h1 = withPrior.players.get("wr5")!;
    expect(h0.weekly[0]).toBe(0); // bye
    expect(h1.weekly[0]).toBe(0);
    expect(h1.weekly[1]).toBeGreaterThan(h0.weekly[1]! * 2); // capped at the page's depth before, a WR8 now
    expect(withPrior.players.get("wr1")!.total).toBeCloseTo(without.players.get("wr1")!.total, 6);
    expect(withPrior.notes.some((n) => /Unranked this week .*Tee Higgins/.test(n))).toBe(true);
    const fc = makeForecaster({ ...base, now, priorEcr: prior });
    expect(fc.forecastFor(mine.find((p) => p.id === "wr5")!, 7).priorRank).toEqual({ ecr: 8, scrapeDate: "2026-10-02" });
    expect(fc.forecastFor(mine.find((p) => p.id === "wr5")!, 6).priorRank).toBeUndefined();
    expect(fc.forecastFor(mine.find((p) => p.id === "wr5")!, 6).rank).toBeUndefined();
    // The plan itself (this week) does not change, but Higgins is now valuable: a WR8 a fortnight ago.
    const a = planWeek({ ...base, now });
    const b = planWeek({ ...base, now, priorEcr: prior });
    expect(b.lineup).toEqual(a.lineup);
    expect(b.myTotal).toEqual(a.myTotal);
    expect(a.valuable?.find((v) => v.id === "wr5")?.reason ?? "").not.toMatch(/ranked WR/);
    expect(b.valuable?.find((v) => v.id === "wr5")?.reason).toBe("ranked WR8 on the 2026-10-02 weekly page: startable within the last month");
    expect(b.valuable?.some((v) => v.id === "wr4" && /ranked/.test(v.reason))).toBe(false); // ranked this week only: the margin rule decides
    // An old scrape says nothing: outside the month it does not count.
    const stale = prior.map((r) => ({ ...r, scrapeDate: "2026-08-20" }));
    expect(planWeek({ ...base, now, priorEcr: stale }).valuable?.find((v) => v.id === "wr5")?.reason ?? "").not.toMatch(/ranked WR/);
  });
});

describe("trades", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  it("values every roster through the last regular-season week, with this week's bye at zero and the schedule's unknown weeks as game weeks", () => {
    const ctx = tradeContext({ ...base, now });
    expect(ctx.weeks).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14]);
    const cin = ctx.players.get(6)!.find((p) => p.id === "DEF:CIN")!;
    expect(cin.weekly[0]).toBe(0);
    expect(cin.weekly[1]).toBeGreaterThan(0);
    const allen = ctx.players.get(6)!.find((p) => p.id === "qb1")!;
    expect(allen.weekly.every((v) => v > 0)).toBe(true);
    expect(tradeContext({ ...base, now }, { throughWeek: 17 }).weeks).toHaveLength(12);
  });
  it("grades an offer with names on both sides and refuses to give a protected player", () => {
    const g = gradeOffer({ ...base, now }, { team: 4, give: ["wr2"], get: ["owr1"] });
    expect(g.giveNames).toEqual(["Garrett Wilson"]);
    expect(g.getNames).toEqual(["Tyreek Hill"]);
    expect(g.grade.mine.delta).toBeGreaterThan(0);
    expect(describeOffer(g)).toMatch(/Trade with team 4: give Garrett Wilson; get Tyreek Hill/);
    const blocked = gradeOffer({ ...base, now, preferences: { protectedPlayerIds: ["wr2"] } }, { team: 4, give: ["wr2"], get: ["owr1"] });
    expect(blocked.grade.verdict).toBe("reject");
    expect(blocked.grade.issues[0]).toMatch(/Garrett Wilson is protected/);
    expect(gradeOffer({ ...base, now }, { team: 9, give: ["wr2"], get: ["x"] }).grade.issues).toContain("team 9 has no imported roster");
  });
  it("stores a snapshot the site can grade from: every team's values, the ruleset, the protected ids and the ideas", () => {
    const snap = tradeIdeasSnapshot({ ...base, now, preferences: { protectedPlayerIds: ["qb1"] } }, { now, limit: 3 });
    expect(snap).toMatchObject({ leagueId: "hypeseason", periodKey: "2026-w06", myTeam: 6, protectedPlayerIds: ["qb1"], generatedAt: now.toISOString() });
    expect(Object.keys(snap.teams).sort()).toEqual(["4", "6"]);
    expect(snap.teams["6"]!.find((p) => p.id === "qb1")!.weekly).toHaveLength(9);
    expect(snap.ruleset.leagueId).toBe(base.ruleset.leagueId);
    expect(snap.ideas.length).toBeLessThanOrEqual(3);
    expect(snap.ideas.every((i) => i.offer.give[0] !== "qb1")).toBe(true);
    expect(describeIdeas(snap)).toMatch(snap.ideas.length ? /^Trade ideas \(weeks 6-14\):\n  team 4:/ : /none clear the bar/);
  });
  it("proposes nothing after the league's trade deadline (Nov 28), and still stores every team's values (audit, Dec 1 2026)", () => {
    expect(base.ruleset.trades.deadline).toBe("2026-11-28");
    // The deadline's own day still counts, in Pacific time: Nov 28 11 PM PST is Nov 29 in UTC.
    expect(tradeDeadlinePassed(base.ruleset, new Date("2026-11-29T07:00:00Z"))).toBeUndefined();
    expect(tradeDeadlinePassed(base.ruleset, new Date("2026-11-29T08:30:00Z"))).toBe("2026-11-28");
    const after = new Date("2026-12-01T14:25:00Z");
    const snap = tradeIdeasSnapshot({ ...base, now: after }, { now: after, limit: 3 });
    expect(snap.ideas).toEqual([]);
    expect(snap.notes).toContain("No trade ideas: the league's trade deadline was 2026-11-28 (the ruleset's trades.deadline).");
    expect(Object.keys(snap.teams).sort()).toEqual(["4", "6"]);
    expect(tradeIdeas({ ...base, now: after }).ideas).toEqual([]);
    // A snapshot stored before the deadline still lists ideas: the trade-watch scan raises none of them after it.
    const before = tradeIdeasSnapshot({ ...base, now }, { now, limit: 3 });
    const scan = (at: Date) => evaluateScan("trade-watch", { minGain: -100 }, { leagueId: "hypeseason", now: at, tz: "America/Los_Angeles", tradeIdeas: before });
    expect(scan(after)).toEqual([]);
    if (before.ideas.length) expect(scan(now).length).toBeGreaterThan(0);
  });
  it("v1.3: values by the seeded availability simulation, reproducibly, and the snapshot grades an offer exactly as the live path did", () => {
    const ctx = tradeContext({ ...base, now });
    expect(ctx.valuation).toEqual({ kind: "simulated", draws: SIMULATED_DRAWS, seedKey: `hypeseason|2026|6|${base.fit.version}`, firstWeek: 6 });
    expect(ctx.notes.some((n) => /availability draws per week \(common random numbers, seed hypeseason\|2026\|6\|/.test(n))).toBe(true);
    expect(tradeContext({ ...base, now }, { valuation: "expected" }).valuation).toMatchObject({ kind: "expected", draws: 0 });
    const offer = { team: 4, give: ["wr2"], get: ["owr1"] };
    const a = gradeOffer({ ...base, now }, offer), b = gradeOffer({ ...base, now }, offer);
    expect(a.grade).toEqual(b.grade);
    // The simulation and the expectation agree on the sign of a clear upgrade but not on the number.
    const e = gradeOffer({ ...base, now }, offer, { valuation: "expected" });
    expect(e.grade.mine.delta).toBeGreaterThan(0);
    expect(a.grade.mine.delta).toBeGreaterThan(0);
    expect(a.grade.mine.before).not.toBeCloseTo(e.grade.mine.before, 6);
    // What the Trades page does: grade from the stored teams, weights and valuation with no live data.
    const snap = tradeIdeasSnapshot({ ...base, now }, { now, limit: 3 });
    expect(snap.valuation).toEqual(ctx.valuation);
    expect(snap.teams["6"]!.every((p) => p.sim && p.sim.pPlay.length === 9)).toBe(true);
    const fromSnapshot = gradeTrade(snap.ruleset, snap.teams["6"]!, snap.teams["4"]!, { give: offer.give, get: offer.get }, { protectedIds: snap.protectedPlayerIds, weeksEquivalent: snap.weeksEquivalent, ...valuationOptions(snap.valuation, snap.weights) });
    expect(fromSnapshot).toEqual(a.grade);
    // Every idea the snapshot lists was graded under the same valuation: re-grading one reproduces its numbers.
    for (const idea of snap.ideas) {
      const again = gradeTrade(snap.ruleset, snap.teams["6"]!, snap.teams[String(idea.team)]!, idea.offer, { protectedIds: snap.protectedPlayerIds, weeksEquivalent: snap.weeksEquivalent, ...valuationOptions(snap.valuation, snap.weights) });
      expect(again.mine.delta).toBeCloseTo(idea.grade.mine.delta, 9);
      expect(again.theirs.delta).toBeCloseTo(idea.grade.theirs.delta, 9);
    }
  });
  it("lists one-for-one ideas against every other roster that clear the bar for me and do not hurt them", () => {
    const r = tradeIdeas({ ...base, now }, { limit: 5 });
    expect(r.weeks[0]).toBe(6);
    for (const i of r.ideas) {
      expect(i.team).toBe(4);
      expect(i.grade.mine.perWeek).toBeGreaterThanOrEqual(1.5);
      expect(i.grade.theirs.perWeek).toBeGreaterThanOrEqual(0);
    }
  });
  it("proposes both shapes in one list, the snapshot carries `shape`, and a declined two-for-one is never proposed again", () => {
    // Their tight end is gone and a bench receiver added: one of my tight ends fills the hole (one-for-one), my depth pairs
    // fill it and more (two-for-one), and their top receiver upgrades my lineup either way.
    // The shapes are mechanics of proposeTrades, tested on the v1.3 valuation (no hazard block): under v1.4 the hazard
    // makes my two bench players worth more to me, and on this synthetic roster no two-for-one clears the bar.
    const bench = mk("owr4", "DK Metcalf", "WR", "SEA", "BN");
    const v13 = { ...base.fit, persistence: { ...base.fit.persistence!, hazard: undefined } };
    const holes = { ...base, now, fit: v13, rosters: new Map([[6, mine], [4, [...theirs.filter((p) => p.id !== "ote"), bench]]]), ecr: [...ecrRows, ecr("40", "DK Metcalf", "WR", "SEA", 25)] };
    const r = tradeIdeas(holes, { limit: 50 });
    const pairs = r.ideas.filter((i) => i.shape === "2-for-1");
    expect(pairs.length).toBeGreaterThan(0);
    expect(r.ideas.some((i) => i.shape === "1-for-1")).toBe(true);
    for (const i of pairs) {
      expect(i.offer.give).toHaveLength(2);
      expect(i.giveNames).toHaveLength(2);
      expect(i.grade.mine.perWeek).toBeGreaterThanOrEqual(1.5);
      expect(i.grade.theirs.perWeek).toBeGreaterThanOrEqual(0);
    }
    const scores = r.ideas.map((i) => i.grade.mine.perWeek + i.grade.theirs.perWeek);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    const snap = tradeIdeasSnapshot(holes, { now, limit: 50 });
    expect(snap.ideas.map((i) => i.shape)).toEqual(r.ideas.map((i) => i.shape));
    expect(JSON.parse(JSON.stringify(snap)).ideas.every((i: { shape?: string }) => i.shape === "1-for-1" || i.shape === "2-for-1")).toBe(true);
    const text = describeIdeas(snap, 50);
    const first = pairs[0]!;
    expect(text).toContain(`${first.giveNames.join(" + ")} for ${first.getNames.join(" + ")} (2-for-1)`);
    // Declined by name, in the other order: never proposed again; the other ideas stay.
    const prefs = { declinedTrades: [{ team: 4, give: [...first.giveNames].reverse(), get: first.getNames, date: "2026-10-14" }] };
    const again = tradeIdeas({ ...holes, preferences: prefs }, { limit: 50 });
    const same = (i: TradeIdea) => i.offer.get[0] === first.offer.get[0] && i.offer.give.length === 2 && first.offer.give.every((g) => i.offer.give.includes(g));
    expect(r.ideas.some(same)).toBe(true);
    expect(again.ideas.some(same)).toBe(false);
    expect(again.ideas.length).toBe(r.ideas.length - 1);
    expect(again.notes.at(-1)).toMatch(/1 trade idea\(s\) left out/);
    expect(tradeIdeasSnapshot({ ...holes, preferences: prefs }, { now, limit: 50 }).ideas.some(same)).toBe(false);
    // The halves are different trades: declining the pair leaves a one-for-one of either player alone.
    expect(matchesNote(prefs.declinedTrades[0]!, { team: 4, give: [first.offer.give[0]!], get: first.offer.get }, (id) => [...mine, ...theirs].find((p) => p.id === id)?.name)).toBe(false);
  });
});

describe("playoffOdds", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  // A 4-team league: 6 and 4 have rosters; 1 and 2 are league-average stand-ins.
  const schedule: Record<string, Array<[number, number]>> = {};
  for (let w = 6; w <= 14; w++) schedule[String(w)] = w % 2 === 0 ? [[6, 4], [1, 2]] : [[6, 1], [4, 2]];
  const standings = { "6": { wins: 4, losses: 1, ties: 0, pointsFor: 520 }, "4": { wins: 3, losses: 2, ties: 0, pointsFor: 480 }, "1": { wins: 1, losses: 4, ties: 0, pointsFor: 400 }, "2": { wins: 2, losses: 3, ties: 0, pointsFor: 450 } };
  it("is deterministic, sums seeds to the playoff spots, and favours the team with the better record", () => {
    const a = playoffOdds({ ...base, now }, { schedule, standings, draws: 1500 });
    const b = playoffOdds({ ...base, now }, { schedule, standings, draws: 1500 });
    expect(a).toEqual(b);
    expect(a.weeks).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14]);
    expect(a.spots).toBe(6); // the ruleset's playoff size, bigger than this toy league: everyone is in
    expect(a.teams.every((t) => t.playoff === 1)).toBe(true);
    const tight = playoffOdds({ ...base, now, ruleset: { ...base.ruleset, playoffs: { teams: 2, weeks: [15, 16, 17], source: base.ruleset.playoffs!.source } } }, { schedule, standings, draws: 1500 });
    expect(tight.spots).toBe(2);
    const total = tight.teams.reduce((s, t) => s + t.playoff, 0);
    expect(total).toBeCloseTo(2, 6);
    const me = tight.teams.find((t) => t.team === 6)!;
    expect(me.playoff).toBeGreaterThan(tight.teams.find((t) => t.team === 1)!.playoff);
    expect(me.record).toEqual(standings["6"]);
    expect(tight.mine.ifWinThisWeek!).toBeGreaterThan(tight.mine.ifLoseThisWeek!);
    expect(tight.notes.some((n) => /No imported roster for team\(s\) 1, 2/.test(n))).toBe(true);
    expect(describePlayoffs(tight)).toMatch(/^Playoff odds \(weeks 6-14, 2 spots\): me \d+%/);
  });
  it("plays the bracket out: a chance of a game in each playoff week, the top seeds off in the first round, one champion", () => {
    const tight = playoffOdds({ ...base, now, ruleset: { ...base.ruleset, playoffs: { teams: 3, weeks: [15, 16], source: base.ruleset.playoffs!.source } } }, { schedule, standings, draws: 1500 });
    expect(tight.playoffWeeks).toEqual([15, 16]);
    // 3 spots in a 4-slot bracket: the top seed sits out week 15, so at most two teams play it and everyone alive plays week 16.
    const playing15 = tight.teams.reduce((a, t) => a + t.playing[0]!, 0);
    const playing16 = tight.teams.reduce((a, t) => a + t.playing[1]!, 0);
    expect(playing15).toBeCloseTo(2, 6);
    expect(playing16).toBeCloseTo(2, 6);
    expect(tight.teams.reduce((a, t) => a + t.champion, 0)).toBeCloseTo(1, 6);
    const me = tight.teams.find((t) => t.team === 6)!;
    expect(me.playing[1]!).toBeLessThanOrEqual(me.playoff + 1e-9);
    expect(me.champion).toBeLessThanOrEqual(me.playing[1]! + 1e-9);
    expect(tight.mine.playing).toEqual(me.playing);
    expect(tight.notes.some((n) => /top 1 seed off in week 15/.test(n))).toBe(true);
    expect(describePlayoffs(tight)).toMatch(/playing in wk15 \d+%, wk16 \d+%; title \d+%/);
    const weights = playoffWeights(tight);
    for (let w = 6; w <= 14; w++) expect(weights[w]).toBe(1);
    expect(weights[15]).toBe(me.playing[0]);
    expect(weights[16]).toBe(me.playing[1]);
    expect(playoffHorizon(tight)).toBe(16);
  });
  it("weights the playoff weeks in the rest-of-season values by my chance of playing them", () => {
    const odds = playoffOdds({ ...base, now }, { schedule, standings, draws: 1000 });
    const plain = restOfSeason({ ...base, now }, { throughWeek: 17 });
    const weighted = restOfSeason({ ...base, now }, { playoffs: odds });
    expect(weighted.weeks).toEqual(plain.weeks);
    expect(weighted.weights.slice(0, 9)).toEqual(Array(9).fill(1));
    expect(weighted.weights.slice(9)).toEqual(odds.mine.playing);
    expect(weighted.weeksEquivalent).toBeCloseTo(9 + odds.mine.playing.reduce((a, b) => a + b, 0), 9);
    const id = mine[0]!.id;
    const a = plain.players.get(id)!, b = weighted.players.get(id)!;
    for (let i = 0; i < 9; i++) expect(b.weekly[i]).toBeCloseTo(a.weekly[i]!, 9);
    for (let i = 9; i < 12; i++) expect(b.weekly[i]).toBeCloseTo(a.weekly[i]! * odds.mine.playing[i - 9]!, 9);
    expect(weighted.notes.some((n) => /Playoff weeks weighted by my chance of playing them: wk15/.test(n))).toBe(true);
    const ctx = tradeContext({ ...base, now }, { playoffs: odds });
    expect(ctx.weeksEquivalent).toBeCloseTo(weighted.weeksEquivalent, 9);
    const snap = tradeIdeasSnapshot({ ...base, now }, { now, playoffs: odds, limit: 2 });
    expect(snap.weights).toEqual(weighted.weights);
    expect(snap.weeksEquivalent).toBeCloseTo(weighted.weeksEquivalent, 9);
  });
  it("marks valuable players, flags a move that drops one, never counts K/DEF as valuable, and suggests playoff stashes with distinct drops", () => {
    const plan = planWeek({ ...base, now, schedule, standings, draws: 1000 });
    expect(plan.valuable).toBeDefined();
    expect(plan.valuable!.length).toBeGreaterThan(0);
    const starters = new Set(plan.lineup.filter((a) => a.slot !== "BN" && a.slot !== "IR").map((a) => a.playerId));
    for (const v of plan.valuable!) {
      expect(["K", "DEF"]).not.toContain(v.position);
      if (starters.has(v.id)) expect(v.reason).toMatch(/starts in this week's best lineup|protected|pts over/);
    }
    for (const i of plan.intents) {
      const drop = (i.payload as { drop?: string }).drop;
      const hit = plan.valuable!.find((v) => v.id === drop);
      if (hit) expect(i.approval).toMatch(new RegExp(`drops a valuable player: ${hit.name}`));
      else expect(i.approval).toBeUndefined();
    }
    const drops = (plan.stashes ?? []).map((s) => s.drop.id);
    expect(new Set(drops).size).toBe(drops.length);
    for (const st of plan.stashes ?? []) {
      expect(st.gain).toBeGreaterThanOrEqual(8);
      expect(plan.intents.some((i) => (i.payload as { add?: string }).add === st.add.id)).toBe(true);
      expect(plan.valuable!.some((v) => v.id === st.drop.id)).toBe(false);
    }
    const text = describePlan(plan);
    expect(text).toMatch(/Valuable \(a drop always needs your approval\)/);
    const margins = planWeek({ ...base, now, schedule, standings, draws: 1000, preferences: { valuableMargin: 1000, stashMargin: 1000 } });
    expect(margins.valuable!.every((v) => /starts|protected/.test(v.reason))).toBe(true);
    expect(margins.stashes ?? []).toEqual([]);
  });
  it("rides along in the plan when a schedule is given, and starts everyone 0-0-0 without standings", () => {
    const plan = planWeek({ ...base, now, schedule, draws: 1000 });
    expect(plan.playoffs).toBeDefined();
    expect(plan.playoffs!.teams.find((t) => t.team === 6)!.record).toEqual({ wins: 0, losses: 0, ties: 0, pointsFor: 0 });
    // Week 6: five weeks played, so a missing record is said, not passed off as "no standings yet" (Nov 4 2026: every
    // live import read no record, and the Week 9 plan said only "No standings yet").
    expect(plan.notes).toContain("No records read from the league's team pages: every team starts 0-0-0, so the 5 week(s) already played count for nothing in these odds.");
    expect(planWeek({ ...base, now, period: { season: 2026, week: 1 }, schedule, draws: 200 }).notes).toContain("No standings yet: every team starts 0-0-0.");
    expect(describePlan(plan)).toMatch(/Playoff odds/);
    expect(planWeek({ ...base, now }).playoffs).toBeUndefined();
  });
  it("says when a record is missing or does not cover the weeks played, and stays quiet when every record does", () => {
    const full = { "6": { wins: 4, losses: 1, ties: 0, pointsFor: 520 }, "4": { wins: 3, losses: 2, ties: 0, pointsFor: 480 }, "1": { wins: 1, losses: 4, ties: 0, pointsFor: 400 }, "2": { wins: 2, losses: 3, ties: 0, pointsFor: 450 } };
    const quiet = planWeek({ ...base, now, schedule, standings: full, draws: 200 });
    expect(quiet.notes.filter((n) => /record|standings/i.test(n))).toEqual([]);
    const { "2": _two, ...three } = full;
    const behind = { ...three, "1": { wins: 1, losses: 3, ties: 0, pointsFor: 330 } };
    const notes = planWeek({ ...base, now, schedule, standings: behind, draws: 200 }).notes;
    expect(notes).toContain("No record read for team(s) 2: they start 0-0-0.");
    expect(notes).toContain("The records of team(s) 1 do not cover the 5 week(s) played (a roster read from before a week's games were final?): the odds use them as read.");
  });
});

describe("waivers", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  it("books the next alert in the league's time zone, today if the time has not passed, else next week", () => {
    const tz = "America/Los_Angeles";
    expect(localInstant("2026-10-13", "18:00", tz).toISOString()).toBe("2026-10-14T01:00:00.000Z"); // PDT
    expect(localInstant("2026-12-15", "18:00", tz).toISOString()).toBe("2026-12-16T02:00:00.000Z"); // PST
    // Tue Oct 13 2026, 10:00 Pacific: the alert is that evening.
    expect(nextWaiverAlert(new Date("2026-10-13T17:00:00Z"), { day: "Tue", time: "18:00" }, tz).toISOString()).toBe("2026-10-14T01:00:00.000Z");
    // Tue Oct 13 2026, 19:00 Pacific: it has passed, so next Tuesday.
    expect(nextWaiverAlert(new Date("2026-10-14T02:00:00Z"), { day: "Tue", time: "18:00" }, tz).toISOString()).toBe("2026-10-21T01:00:00.000Z");
    // Wed Oct 14: next Tuesday.
    expect(nextWaiverAlert(now, { day: "Tue", time: "18:00" }, tz).toISOString()).toBe("2026-10-21T01:00:00.000Z");
  });
  it("describes the plan's pickups with the waiver priority and the clear rule, and says so when there are none", () => {
    const plan = planWeek({ ...base, now, streamingThreshold: -100 });
    const text = describePickups(plan, { waiverPriority: 9, clearDays: 2 });
    expect(text).toMatch(/^• K: add Jason Myers/m);
    expect(text).toContain("(waiver priority 9th; dropped players clear after 2 days)");
    expect(text).toMatch(/A pickup for the rest of the season becomes a claim when the player is on waivers/);
    const none = describePickups({ ...plan, intents: plan.intents.filter((i) => i.type === "set_lineup") });
    expect(none).toMatch(/^No pickups recommended this week\./);
  });
});

describe("incoming trade offers", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  const offers = [
    { id: "lose", otherTeam: 4, give: ["wr1"], get: ["ok"] },
    { id: "gain", otherTeam: 4, give: ["wr2"], get: ["owr1"] },
    { id: "noteam", give: ["wr2"], get: ["owr1"] },
    { id: "unresolved", otherTeam: 4, give: ["wr2"], get: [], unresolved: ["424242"] },
  ];
  it("rejects a clearly losing offer, follows the grade on the rest, and holds what cannot be graded", () => {
    const r = gradeIncomingOffers({ ...base, now, tradeOffers: offers });
    expect(r.offers.map((o) => o.offer.id)).toEqual(["lose", "gain", "noteam", "unresolved"]);
    expect(r.offers[0]).toMatchObject({ decision: "reject" });
    expect(r.offers[0]!.graded!.grade.verdict).toBe("reject");
    const gain = gradeOffer({ ...base, now }, { team: 4, give: ["wr2"], get: ["owr1"] }).grade.verdict;
    expect(r.offers[1]!.decision).toBe(gain === "accept" ? "accept" : undefined);
    expect(r.offers[2]).toMatchObject({ hold: expect.stringMatching(/which team sent it/) });
    expect(r.offers[2]!.graded).toBeUndefined();
    expect(r.offers[3]).toMatchObject({ hold: expect.stringMatching(/did not resolve/) });
    expect(r.offers[3]!.graded).toBeUndefined();
    const intents = r.intents.filter((i) => i.type === "trade_respond");
    expect(intents[0]).toMatchObject({ payload: { team: 4, give: ["wr1"], get: ["ok"], decision: "reject" }, summary: expect.stringMatching(/^Reject offer from team 4: give Amon-Ra St. Brown; get Harrison Butker/) });
    expect(intents).toHaveLength(gain === "accept" ? 2 : 1);
    expect(r.notes[0]).toMatch(/4 trade offer\(s\) pending/);
    const text = describeIncoming(r.offers);
    expect(text).toMatch(/^Trade offers pending \(4\):\n  team 4: give Amon-Ra St. Brown; get Harrison Butker → REJECT/);
    expect(text).toMatch(/team \?: HOLD/);
  });
  it("rides along in the plan and its alert text, and is absent without offers", () => {
    const plan = planWeek({ ...base, now, tradeOffers: offers.slice(0, 1) });
    expect(plan.tradeOffers).toHaveLength(1);
    expect(plan.intents.some((i) => i.type === "trade_respond")).toBe(true);
    expect(describePlan(plan)).toMatch(/Trade offers pending \(1\)/);
    expect(planWeek({ ...base, now }).tradeOffers).toBeUndefined();
  });
});

describe("owner trade notes", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  const names: Record<string, string> = { wr2: "Garrett Wilson", owr1: "Tyreek Hill" };
  const nameOf = (id: string) => names[id];
  it("matches a note by team and players, by name or id, in any order, and nothing looser", () => {
    const trade = { team: 4, give: ["wr2"], get: ["owr1"] };
    expect(matchesNote({ team: 4, give: ["garrett wilson"], get: ["Tyreek Hill"] }, trade, nameOf)).toBe(true);
    expect(matchesNote({ give: ["wr2"], get: ["owr1"] }, trade, nameOf)).toBe(true);
    expect(matchesNote({ team: 5, give: ["wr2"], get: ["owr1"] }, trade, nameOf)).toBe(false);
    expect(matchesNote({ team: 4, give: ["wr2"], get: ["owr1", "ok"] }, trade, nameOf)).toBe(false);
    expect(matchesNote({ team: 4, give: ["Someone Else"], get: ["owr1"] }, trade, nameOf)).toBe(false);
    expect(matchesNote({ team: 4, give: ["wr2", "wr2"], get: ["owr1"] }, { ...trade, give: ["wr2", "wr3"] }, nameOf)).toBe(false);
  });
  it("rejects an offer that was declined before without grading it, and marks one that is already pending", () => {
    const prefs = { declinedTrades: [{ team: 4, give: ["Garrett Wilson"], get: ["Tyreek Hill"], date: "2026-10-01", note: "no thanks" }], pendingTrades: [{ team: 4, give: ["Amon-Ra St. Brown"], get: ["Harrison Butker"] }] };
    const offers = [
      { id: "again", otherTeam: 4, give: ["wr2"], get: ["owr1"], names },
      { id: "sent", otherTeam: 4, give: ["wr1"], get: ["ok"], names: { wr1: "Amon-Ra St. Brown", ok: "Harrison Butker" } },
    ];
    const r = gradeIncomingOffers({ ...base, now, preferences: prefs, tradeOffers: offers });
    expect(r.offers[0]).toMatchObject({ decision: "reject", matched: { kind: "declined" }, hold: expect.stringMatching(/declined before on 2026-10-01/) });
    expect(r.offers[0]!.graded).toBeUndefined();
    expect(r.intents[0]).toMatchObject({ type: "trade_respond", payload: { team: 4, give: ["wr2"], get: ["owr1"], decision: "reject" }, summary: expect.stringMatching(/declined before on 2026-10-01: no thanks/) });
    expect(r.offers[1]).toMatchObject({ decision: "reject", matched: { kind: "pending" } });
    expect(r.offers[1]!.graded).toBeDefined();
    expect(describeIncoming(r.offers)).toMatch(/team 4: REJECT — offer from team 4/);
  });
  it("leaves declined and pending ideas out of the proposals and says so", () => {
    // A fixture with tradable ideas (audit BUG-036: on the plain base roster none clear the bar, so this test returned at
    // once and checked nothing): their tight end gone and a bench receiver added, on the v1.3 valuation, as above.
    const bench = mk("owr4", "DK Metcalf", "WR", "SEA", "BN");
    const v13 = { ...base.fit, persistence: { ...base.fit.persistence!, hazard: undefined } };
    const input = { ...base, now, fit: v13, rosters: new Map([[6, mine], [4, [...theirs.filter((p) => p.id !== "ote"), bench]]]), ecr: [...ecrRows, ecr("40", "DK Metcalf", "WR", "SEA", 25)] };
    const all = tradeIdeas(input, { limit: 5 });
    expect(all.ideas.length).toBeGreaterThan(1);
    const [first, second] = all.ideas as [TradeIdea, TradeIdea];
    const same = (a: TradeIdea) => (i: TradeIdea) => i.team === a.team && i.offer.give.join() === a.offer.give.join() && i.offer.get.join() === a.offer.get.join();
    // One declined, one already pending: both left out, the rest kept, and the notes count them.
    const prefs = { declinedTrades: [{ team: first.team, give: first.giveNames, get: first.getNames }], pendingTrades: [{ team: second.team, give: second.giveNames, get: second.getNames }] };
    const r = tradeIdeas({ ...input, preferences: prefs }, { limit: 5 });
    expect(r.ideas.some(same(first))).toBe(false);
    expect(r.ideas.some(same(second))).toBe(false);
    expect(r.ideas.length).toBeGreaterThan(0);
    expect(r.notes.at(-1)).toMatch(/2 trade idea\(s\) left out/);
    const snap = tradeIdeasSnapshot({ ...input, preferences: prefs }, { now, limit: 3 });
    expect(snap.ideas.some(same(first))).toBe(false);
    expect(snap.ideas.some(same(second))).toBe(false);
    expect(snap.ideas.map((i) => i.offer)).toEqual(r.ideas.slice(0, 3).map((i) => i.offer));
  });
});

describe("injury persistence in the rest-of-season forecast", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  it("carries an Out status into the next weeks instead of assuming health, and gives an IR player nothing for the minimum stay", () => {
    expect(fit.persistence).toBeDefined();
    const ros = restOfSeason({ ...base, now });
    const wilson = ros.players.get("wr2")!; // listed O this week
    const healthy = restOfSeason({ ...base, now, rosters: new Map([[6, mine.map((p) => (p.id === "wr2" ? { ...p, status: undefined } : p))], [4, theirs]]) }).players.get("wr2")!;
    expect(wilson.weekly[0]).toBe(0);
    expect(wilson.weekly[1]).toBeGreaterThan(0);
    expect(wilson.weekly[1]).toBeLessThan(healthy.weekly[1]! * 0.7);
    expect(wilson.weekly[6]).toBeLessThan(healthy.weekly[6]!);
    expect(wilson.weekly[6]).toBeGreaterThan(wilson.weekly[1]!);
    expect(ros.notes.some((n) => /return curves/.test(n))).toBe(true);
  });
  it("gives an IR player the fitted return curve for the games he has missed, and the designated-for-return curve on an IR-R tag", () => {
    const ir = fit.persistence!.ir!;
    const scale = 1 / fit.playRates.start[""];
    const healthy = restOfSeason({ ...base, now, rosters: new Map([[6, mine.map((p) => (p.id === "wr2" ? { ...p, status: undefined } : p))], [4, theirs]]) }).players.get("wr2")!;
    const withStatus = (status: string) => restOfSeason({ ...base, now, rosters: new Map([[6, mine.map((p) => (p.id === "wr2" ? { ...p, status, slot: "IR" } : p))], [4, theirs]]) }).players.get("wr2")!;
    // No box scores and no earlier games in the test schedule: zero games missed so far -> the "0-1" curve.
    const onIr = withStatus("IR");
    expect(onIr.weekly[0]).toBe(0);
    for (let k = 1; k <= 6; k++) expect(onIr.weekly[k]).toBeCloseTo(healthy.weekly[k]! * ir.byMissed["0-1"][k - 1]! * scale, 6);
    expect(onIr.weekly[1]).toBeLessThan(onIr.weekly[5]!);
    const designated = withStatus("IR-R");
    for (let k = 1; k <= 3; k++) expect(designated.weekly[k]).toBeCloseTo(healthy.weekly[k]! * ir.designated[k - 1]! * scale, 6);
    expect(designated.weekly[1]).toBeGreaterThan(onIr.weekly[1]!);
    expect(restOfSeason({ ...base, now }).notes.some((n) => /IR through the fitted return curve/.test(n))).toBe(true);
  });
});

describe("market view (PlanInput.market)", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  const row = (id: string, name: string, position: string, preRank: number, curRank: number) => ({ id, name, position, yahooId: id, owner: "x", fanPts: 0, preRank, curRank, pctRostered: 100, via: "test" });
  const market = {
    season: 2026, week: 6, fetchedAt: "2026-10-13T00:00:00.000Z", source: "atmfl-psv", unresolved: [],
    rows: [
      row("qb1", "Josh Allen", "QB", 5, 1), row("oqb", "Jared Goff", "QB", 30, 40), row("qb2", "Matthew Stafford", "QB", 60, 70),
      row("rb1", "Jahmyr Gibbs", "RB", 2, 3), row("rb2", "Breece Hall", "RB", 12, 20), row("rb3", "Kenneth Walker", "RB", 25, 24), row("rb4", "Zach Charbonnet", "RB", 90, 95),
      row("orb1", "Isiah Pacheco", "RB", 15, 50), row("orb2", "De'Von Achane", "RB", 8, 6), row("orb3", "Kyren Williams", "RB", 9, 10),
      row("wr1", "Amon-Ra St. Brown", "WR", 4, 5), row("wr2", "Garrett Wilson", "WR", 14, 120), row("wr3", "Puka Nacua", "WR", 6, 7), row("wr4", "Marvin Harrison", "WR", 22, 30), row("wr5", "Tee Higgins", "WR", 20, 35),
      row("owr1", "Tyreek Hill", "WR", 3, 4), row("owr2", "Rashee Rice", "WR", 18, 15), row("owr3", "Jaylen Waddle", "WR", 24, 26),
      row("te1", "Sam LaPorta", "TE", 40, 45), row("te2", "Trey McBride", "TE", 35, 33),
    ],
  };
  it("prices every rostered offensive player, carries the market into the ideas and the snapshot, and changes nothing without one", () => {
    const ctx = tradeContext({ ...base, now, market });
    expect(ctx.market).toBeDefined();
    const m = ctx.market!;
    expect(m.params.version).toBe("market-v1");
    expect(m.source).toMatchObject({ source: "atmfl-psv", week: 6, ranked: 20, unranked: 1 }); // Travis Kelce is rostered but not on the market list
    expect(m.replacement.get("K")).toBeUndefined();
    expect(m.replacement.get("QB")).toBeUndefined(); // no free-agent QB on this page: replacement 0 at QB
    for (const p of [...mine, ...theirs]) {
      const v = m.players.get(p.id);
      if (p.position === "K" || p.position === "DEF") expect(v).toBeUndefined();
      else {
        expect(v).toBeDefined();
        expect(v!.market).toBeGreaterThanOrEqual(0);
        expect(v!.ownValue).toBeGreaterThanOrEqual(0);
      }
    }
    expect(m.players.get("ote")!.prePosRank).toBeUndefined();
    expect(m.players.get("ote")!.market).toBeCloseTo(0.8 * m.players.get("ote")!.ownValue, 9);
    expect(m.players.get("qb1")!.curPosRank).toBe(1);
    expect(m.notes.join(" ")).toMatch(/current rank weight 0\.70 after 5 week/);
    const withMarket = tradeIdeas({ ...base, now, market }, { limit: 5 });
    const plain = tradeIdeas({ ...base, now }, { limit: 5 });
    expect("market" in plain).toBe(false);
    expect(plain.ideas.every((i) => !("acceptance" in i) && !("tags" in i))).toBe(true);
    expect(withMarket.market?.players["rb1"]).toBeDefined();
    for (const i of withMarket.ideas) {
      expect(i.acceptance!.pAccept).toBeGreaterThan(0);
      expect(i.acceptance!.pAccept).toBeLessThan(1);
      expect(i.acceptance!.marketGive).toBeCloseTo(i.offer.give.reduce((a, id) => a + withMarket.market!.players[id]!.market, 0), 9);
      expect(i.tags).not.toContain("veto-risk");
    }
    for (let k = 1; k < withMarket.ideas.length; k++) expect(withMarket.ideas[k - 1]!.acceptance!.ev).toBeGreaterThanOrEqual(withMarket.ideas[k]!.acceptance!.ev);
    const snap = tradeIdeasSnapshot({ ...base, now, market }, { now, limit: 3 });
    expect(snap.market).toMatchObject({ version: "market-v1", source: "atmfl-psv", week: 6 });
    expect(Object.keys(snap.market!.players).length).toBe(21);
    expect(describeIdeas(snap)).toMatch(snap.ideas.length ? /P\(accept\) \d+%/ : /none clear the bar/);
    const plainSnap = tradeIdeasSnapshot({ ...base, now }, { now, limit: 3 });
    expect("market" in plainSnap).toBe(false);
    expect(JSON.stringify(plainSnap.ideas)).toBe(JSON.stringify(tradeIdeasSnapshot({ ...base, now, market: undefined }, { now, limit: 3 }).ideas));
  });
});

describe("Kyle's own lineup holds for the week (Oct 27 2026)", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  const best = planWeek({ ...base, now });
  // Kyle's lineup: his own picks at W/R (Charbonnet) and WR (Harrison), plus the Out receiver and the bye defense.
  const kyle = best.lineup.map((a) => ({ ...a }));
  const put = (id: string, slot: string) => {
    const there = kyle.find((a) => a.slot === slot && a.playerId !== id && slot !== "BN");
    const me = kyle.find((a) => a.playerId === id)!;
    if (there) there.slot = me.slot;
    me.slot = slot;
  };
  // McBride at TE and LaPorta at W/T: the plan keeps LaPorta at TE where Yahoo has him (audit BUG-067), Kyle does not.
  put("te2", "TE");
  put("rb4", best.lineup.find((a) => a.playerId === "rb3")?.slot ?? "W/R");
  put("wr2", "WR");
  put("DEF:CIN", "DEF");
  const held = { actionId: "a-kyle", lineup: kyle, at: new Date("2026-10-13T20:00:00Z") };
  const plan = planWeek({ ...base, now, heldLineup: held });
  const slot = Object.fromEntries(plan.lineup.map((a) => [a.playerId, a.slot]));

  it("keeps his choices and swaps only the starters ruled out (out, bye), in one lineup move", () => {
    expect(slot.rb4).toBe(kyle.find((a) => a.playerId === "rb4")!.slot);
    expect(slot.wr2).toBe("BN");
    expect(slot["DEF:CIN"]).toBe("BN");
    expect(slot["DEF:NYJ"]).toBe("DEF");
    expect(plan.held?.swaps.map((w) => [w.outName, w.slot, w.inName])).toEqual(expect.arrayContaining([["Garrett Wilson", "WR", expect.any(String)], ["CIN D/ST", "DEF", "NYJ D/ST"]]));
    const lineups = plan.intents.filter((i) => i.type === "set_lineup");
    expect(lineups).toHaveLength(1);
    expect(lineups[0]!.summary).toMatch(/^Keep your lineup; /);
    const roster = mine.map((p) => ({ id: p.id, positions: p.positions, status: p.status }));
    expect(hasErrors(validateLineup(ruleset, roster, plan.lineup))).toBe(false);
  });

  it("says when the plan's own best would project more, and never moves anyone else", () => {
    expect(plan.held!.bestExpected).toBeGreaterThanOrEqual(plan.held!.heldExpected);
    expect(plan.notes.some((n) => n.startsWith("Your lineup (set on the site 2026-10-13) holds for week 6"))).toBe(true);
    const moved = plan.lineup.filter((a) => kyle.find((k) => k.playerId === a.playerId)!.slot !== a.slot).map((a) => a.playerId);
    const swapped = plan.held!.swaps.flatMap((w) => [w.out, w.in]).filter(Boolean);
    expect(moved.every((id) => swapped.includes(id))).toBe(true);
  });

  it("is built on Yahoo's lineup: a locked player stays where Yahoo has him, and a newer read keeps Kyle's later edits (audit BUG-029)", () => {
    const yahoo = new Map(mine.map((p) => [p.id, p.slot]));
    const differs = kyle.filter((a) => a.slot !== yahoo.get(a.playerId) && a.slot !== "BN" && yahoo.get(a.playerId) === "BN");
    expect(differs.length).toBeGreaterThan(0);
    const x = differs[0]!.playerId;
    const fc = (id: string, locked = false) => ({ ...(best.forecasts[id] ?? best.forecasts[mine[0]!.id]!), locked });
    // X is locked: Yahoo has him on the bench, so he stays there, whatever Kyle's site lineup said.
    const lockedX = keepHeldLineup(ruleset, mine, kyle, (id) => fc(id, id === x));
    expect(lockedX.lineup.find((a) => a.playerId === x)!.slot).toBe("BN");
    // Read older than the save of Kyle's site lineup: his picks hold. Read newer than the save: Yahoo's slots are his
    // later edits and stay.
    const older = keepHeldLineup(ruleset, mine, kyle, (id) => fc(id), { savedAt: held.at, readAt: new Date(held.at.getTime() - 3_600_000) });
    expect(older.lineup.find((a) => a.playerId === x)!.slot).toBe(differs[0]!.slot);
    const newer = keepHeldLineup(ruleset, mine, kyle, (id) => fc(id), { savedAt: held.at, readAt: new Date(held.at.getTime() + 3_600_000) });
    for (const p of mine) if (!newer.swaps.some((w) => w.out === p.id || w.in === p.id)) expect(newer.lineup.find((a) => a.playerId === p.id)!.slot).toBe(p.slot === "IR+" ? "IR" : p.slot);
    // Not saved yet (still `submitted`, no `savedAt`): Yahoo shows the old lineup, so a newer read keeps Kyle's slots
    // (audit BUG-086), in `planWeek` too.
    const unsaved = keepHeldLineup(ruleset, mine, kyle, (id) => fc(id), { readAt: new Date(held.at.getTime() + 3_600_000) });
    expect(unsaved.lineup).toEqual(older.lineup);
    const waiting = planWeek({ ...base, now, heldLineup: held, rosterImport: { fetchedAt: new Date(held.at.getTime() + 3_600_000), periodKey: "2026-W06" } });
    expect(waiting.lineup).toEqual(plan.lineup);
    const savedThenRead = planWeek({ ...base, now, heldLineup: { ...held, savedAt: new Date(held.at.getTime() + 60_000) }, rosterImport: { fetchedAt: new Date(held.at.getTime() + 3_600_000), periodKey: "2026-W06" } });
    expect(savedThenRead.lineup.find((a) => a.playerId === x)!.slot).toBe("BN");
    // Nobody on the bench can take his TE slot, so the held lineup falls back to Yahoo's own (legal) lineup.
    for (const p of mine) if (!lockedX.swaps.some((w) => w.out === p.id || w.in === p.id)) expect(lockedX.lineup.find((a) => a.playerId === p.id)!.slot).toBe(p.slot === "IR+" ? "IR" : p.slot);
    for (const l of [lockedX.lineup, older.lineup, newer.lineup]) expect(hasErrors(validateLineup(ruleset, mine.map((p) => ({ id: p.id, positions: p.positions, status: p.status })), l))).toBe(false);
  });

  it("with nobody ruled out, the plan adds no lineup move of its own", () => {
    const fine = best.lineup.map((a) => ({ ...a }));
    const p = planWeek({ ...base, now, heldLineup: { ...held, lineup: fine } });
    expect(p.held?.swaps).toEqual([]);
    expect(p.intents.filter((i) => i.type === "set_lineup")).toEqual([]);
  });

  it("lists free agents for the site's picker: offense by rest of season, K / DEF by this week, nobody rostered", () => {
    const fa = best.freeAgents ?? [];
    const rostered = new Set([...rosters.values()].flat().map((p) => p.id));
    expect(fa.length).toBeGreaterThan(0);
    expect(fa.some((f) => rostered.has(f.id))).toBe(false);
    expect(fa.some((f) => f.position === "K" && f.name === "Jason Myers")).toBe(true);
    for (const f of fa.filter((x) => x.position === "K" || x.position === "DEF")) expect(f.ros).toBe(0);
  });
});

describe("today's NFL team, not the crosswalk's (audit BUG-006)", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  // The crosswalk still has both free agents on CIN (on a bye this week); this week's FantasyPros rows have them moved.
  const stale = new PlayerIndex([
    { id: "k-myers", name: "Jason Myers", position: "K", team: "CIN" },
    { id: "fa-wr", name: "Zay Flowers", position: "WR", team: "CIN" },
  ]);
  const input = { ...base, now, index: stale, ecr: [...ecrRows, ecr("41", "Zay Flowers", "WR", "KC", 30)] };

  it("free agents take the team from this week's FantasyPros row: their game, kickoff and no bye", () => {
    const plan = planWeek(input);
    expect(plan.forecasts["k-myers"]).toMatchObject({ team: "SEA", onBye: false, kickoff: new Date("2026-10-18T20:25:00Z") });
    expect(plan.forecasts["k-myers"]!.expected).toBeGreaterThan(0);
    expect(plan.streaming.find((s) => s.position === "K")!.best).toMatchObject({ id: "k-myers" });
    expect(plan.freeAgents?.find((f) => f.id === "k-myers")?.team).toBe("SEA");
    expect(plan.freeAgents?.find((f) => f.id === "fa-wr")?.team).toBe("KC");
    expect(freeAgentCandidates(input).find((f) => f.id === "fa-wr")?.team).toBe("KC");
    const ros = restOfSeason(input, { extra: freeAgentCandidates(input) });
    expect(ros.players.get("fa-wr")!.weekly[0]).toBeGreaterThan(0); // KC plays this week; CIN does not
  });

  it("a rostered player keeps the roster's team (Yahoo's label); without one, this week's row, then the crosswalk", () => {
    const fc = makeForecaster(input);
    // The roster says BUF: that wins even over a FantasyPros row saying otherwise.
    const moved = makeForecaster({ ...input, ecr: ecrRows.map((r) => (r.name === "Josh Allen" ? { ...r, team: "NYJ" as never } : r)) });
    expect(moved.forecastFor(mine[0]!, 6).team).toBe("BUF");
    // No roster team: this week's FantasyPros row, not the crosswalk's CIN.
    expect(fc.forecastFor({ id: "k-myers", name: "Jason Myers", position: "K" }, 6)).toMatchObject({ team: "SEA", onBye: false });
    // Neither: the crosswalk.
    expect(makeForecaster({ ...input, ecr: ecrRows.filter((r) => r.name !== "Jason Myers") }).forecastFor({ id: "k-myers", name: "Jason Myers", position: "K" }, 6)).toMatchObject({ team: "CIN", onBye: true });
  });
});

describe("audit fixes: the NFL plan (Nov 2 2026)", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  const isStarter = (slot: string) => slot !== "BN" && slot !== "IR";
  const rosterOf = (ps: readonly ImportedPlayer[]) => ps.map((p) => ({ id: p.id, positions: p.positions, status: p.status }));
  // A 4-team league through week 14 (as in the playoff odds above); 6 and 4 have rosters.
  const schedule: Record<string, Array<[number, number]>> = {};
  for (let w = 1; w <= 14; w++) schedule[String(w)] = w % 2 === 0 ? [[6, 4], [1, 2]] : [[6, 1], [4, 2]];
  const standings = { "6": { wins: 4, losses: 1, ties: 0, pointsFor: 520 }, "4": { wins: 3, losses: 2, ties: 0, pointsFor: 480 }, "1": { wins: 1, losses: 4, ties: 0, pointsFor: 400 }, "2": { wins: 2, losses: 3, ties: 0, pointsFor: 450 } };
  const rs4 = { ...base.ruleset, playoffs: { teams: 4, weeks: [15, 16], source: base.ruleset.playoffs!.source } };
  // Week 16 plays week 6's games again (CIN still off), so the rostered teams have a game this week.
  const games16 = new Map(teamGames);
  for (const [k, g] of teamGames) games16.set(`2026|16|${k.split("|")[2]}`, { ...g, kickoff: new Date("2026-12-20T18:00:00Z"), gameId: g.gameId.replace("_06_", "_16_") });
  const wk16 = { ...base, now: new Date("2026-12-16T12:00:00Z"), ruleset: rs4, period: { season: 2026, week: 16 }, teamGames: games16 };

  it("BUG-030: a K / DEF stream names the slot the added player starts in; the plan's lineup stays on today's roster", () => {
    const open = planWeek({ ...base, now, streamingThreshold: -100 });
    const k = open.intents.find((i) => i.type === "add_drop" && (i.payload as { position?: string }).position === "K")!;
    expect(k.payload).toEqual({ add: "k-myers", drop: "k1", position: "K", slot: "K" });
    expect(k.summary).toMatch(/^K: add Jason Myers, drop Tyler Bass, start him at K \(\+/);
    const def = open.intents.find((i) => i.type === "add_drop" && (i.payload as { position?: string }).position === "DEF")!;
    expect(def.payload).toMatchObject({ drop: open.lineup.find((a) => a.slot === "DEF")!.playerId, position: "DEF", slot: "DEF" });
    // The lineup and any lineup move name only players on the roster, legally (the added player is not on it yet).
    const ids = new Set(mine.map((p) => p.id));
    expect(open.lineup.every((a) => ids.has(a.playerId))).toBe(true);
    expect(hasErrors(validateLineup(ruleset, rosterOf(mine), open.lineup))).toBe(false);
    for (const i of open.intents.filter((x) => x.type === "set_lineup")) expect((i.payload as { lineup: Array<{ playerId: string }> }).lineup.every((a) => ids.has(a.playerId))).toBe(true);
  });

  it("BUG-031: in a playoff week the bracket starts at this week's round; the earlier weeks leave the weights", () => {
    const o = playoffOdds(wk16, { schedule, standings, draws: 1000 });
    expect(o.weeks).toEqual([]);
    expect(o.playoffWeeks).toEqual([16]);
    // Who is alive is not in the inputs: each seeded team's final is weighted 1 given it is alive, its title odds too.
    for (const t of o.teams) {
      expect(t.playing).toEqual([1]);
      expect(t.champion).toBeGreaterThan(0);
      expect(t.champion).toBeLessThan(1);
    }
    expect(playoffWeights(o)).toEqual({ 16: 1 });
    expect(o.notes.some((n) => /Week 16 is round 2 of the playoffs and the inputs do not say who is still alive/.test(n))).toBe(true);
    expect(describePlayoffs(o)).toMatch(/^Playoff odds \(final standings, 4 spots\)/);
    const ros = restOfSeason(wk16, { playoffs: o });
    expect(ros.weeks).toEqual([16]);
    expect(ros.weights).toEqual([1]);
    expect(o.aliveUnknown).toBe(true);
    // Nothing reads the bracket (audit BUG-087): without `playoffAlive` the plan proposes no stash and says why.
    const unknown = planWeek({ ...wk16, schedule, standings, draws: 500 });
    expect(unknown.stashes).toEqual([]);
    expect(unknown.notes.some((n) => /^No playoff stashes: week 16 is after round 1 of the playoffs and the roster read does not say who is still alive/.test(n))).toBe(true);
    expect(playoffOdds(wk16, { schedule, standings, draws: 200, alive: [6, 4] }).aliveUnknown).toBeUndefined();
    // Week 15 still plays the whole bracket from the seeds.
    expect(playoffOdds({ ...wk16, period: { season: 2026, week: 15 } }, { schedule, standings, draws: 500 }).playoffWeeks).toEqual([15, 16]);
  });

  it("BUG-031: with the bracket known only the teams alive play on; an eliminated team gets no weight and no stashes", () => {
    const alive = playoffOdds(wk16, { schedule, standings, draws: 1000, alive: [6, 4] });
    const of = (t: number) => alive.teams.find((x) => x.team === t)!;
    expect(of(6).playing).toEqual([1]);
    expect(of(4).playing).toEqual([1]);
    expect(of(1).playing).toEqual([0]);
    expect(of(2).champion).toBe(0);
    expect(of(6).champion + of(4).champion).toBeCloseTo(1, 9);
    expect(alive.notes.some((n) => /the bracket starts here with the teams still alive \(6, 4\)/.test(n))).toBe(true);
    const out = planWeek({ ...wk16, schedule, standings, draws: 500, playoffAlive: [4, 2] });
    expect(out.playoffs!.mine.playing).toEqual([0]);
    expect(out.stashes).toEqual([]);
    expect(out.notes).toContain("No playoff stashes: no playoff game left for my team.");
    // The audit of Dec 1 2026: the plan says the week does not count, and a free agent's "this week" is his own
    // forecast, not the playoff-weighted 0.
    expect(out.rosWeeksEquivalent).toBe(0);
    expect(out.notes.some((n) => /^No fantasy week left counts for you by the playoff odds/.test(n))).toBe(true);
    const offense = (out.freeAgents ?? []).filter((f) => f.position !== "K" && f.position !== "DEF");
    expect(offense.every((f) => f.ros === 0)).toBe(true);
    if (offense.length) expect(offense.some((f) => f.week > 0)).toBe(true);
    // A counting week says nothing of the kind.
    expect(planWeek({ ...wk16, schedule, standings, draws: 500, playoffAlive: [6, 4] }).notes.some((n) => /does not count for you|No fantasy week left/.test(n))).toBe(false);
  });

  it("BUG-032: the other side of a trade is valued in its own playoff weeks and divided by its own week-equivalents", () => {
    const tight = { ...base, now, ruleset: { ...base.ruleset, playoffs: { teams: 2, weeks: [15, 16, 17], source: base.ruleset.playoffs!.source } } };
    const odds = playoffOdds(tight, { schedule, standings, draws: 1000 });
    const t4 = odds.teams.find((t) => t.team === 4)!;
    expect(t4.playing).not.toEqual(odds.mine.playing);
    const ctx = tradeContext(tight, { playoffs: odds });
    expect(ctx.teamWeights!.get(4)!.weights).toEqual([...Array(9).fill(1), ...t4.playing]);
    expect(ctx.teamWeights!.get(6)!.weights).toEqual(ctx.weights);
    // Every player carries his unweighted expectation; weekly is it times my weights.
    for (const p of ctx.players.get(4)!) p.weekly.forEach((x, i) => expect(x).toBeCloseTo(p.base![i]! * ctx.weights[i]!, 12));
    const offer = { team: 4, give: ["wr2"], get: ["owr1"] };
    const g = gradeOffer(tight, offer, { playoffs: odds }, ctx);
    expect(g.grade.theirs.perWeek).toBeCloseTo(g.grade.theirs.delta / ctx.teamWeights!.get(4)!.weeksEquivalent, 9);
    // My side is what it was; theirs is no longer on my weights.
    const onMine = gradeTrade(tight.ruleset, ctx.players.get(6)!, ctx.players.get(4)!, offer, { weeksEquivalent: ctx.weeksEquivalent, ...valuationOptions(ctx.valuation, ctx.weights) });
    expect(onMine.mine).toEqual(g.grade.mine);
    expect(Math.abs(onMine.theirs.delta - g.grade.theirs.delta)).toBeGreaterThan(1e-6);
    // The snapshot carries every team's weights, and the site's grade with them equals the live one.
    const snap = tradeIdeasSnapshot(tight, { now, playoffs: odds, limit: 3 });
    expect(snap.teamWeights!["4"]).toEqual(ctx.teamWeights!.get(4));
    const fromSnap = gradeTrade(snap.ruleset, snap.teams["6"]!, snap.teams["4"]!, offer, { protectedIds: snap.protectedPlayerIds, weeksEquivalent: snap.weeksEquivalent, theirs: snap.teamWeights!["4"], ...valuationOptions(snap.valuation, snap.weights) });
    expect(fromSnap).toEqual(g.grade);
    for (const idea of snap.ideas) {
      const again = gradeTrade(snap.ruleset, snap.teams["6"]!, snap.teams[String(idea.team)]!, idea.offer, { protectedIds: snap.protectedPlayerIds, weeksEquivalent: snap.weeksEquivalent, theirs: snap.teamWeights![String(idea.team)], ...valuationOptions(snap.valuation, snap.weights) });
      expect(again.theirs.delta).toBeCloseTo(idea.grade.theirs.delta, 9);
    }
    // Without playoff odds nothing changes: no team weights, no base, none in the snapshot.
    const plain = tradeContext(tight);
    expect(plain.teamWeights).toBeUndefined();
    expect(plain.players.get(4)!.every((p) => p.base === undefined)).toBe(true);
    expect(tradeIdeasSnapshot(tight, { now, limit: 1 }).teamWeights).toBeUndefined();
  });

  it("BUG-064: only IR-R is designated for return; PUP-R / NFI-R take the plain reserve curve, PUP-P / NFI-A are out", () => {
    const withStatus = (status: string) => restOfSeason({ ...base, now, rosters: new Map([[6, mine.map((p) => (p.id === "wr2" ? { ...p, status, slot: "IR" } : p))], [4, theirs]]) }).players.get("wr2")!;
    const ir = withStatus("IR"), designated = withStatus("IR-R");
    expect(designated.weekly[1]).toBeGreaterThan(ir.weekly[1]!);
    for (const s of ["PUP-R", "NFI-R", "PUP-P", "NFI-A", "PUP", "NFI"]) expect(withStatus(s).weekly).toEqual(ir.weekly);
    // PUP-P read as healthy this week before: now out.
    const plan = planWeek({ ...base, now, rosters: new Map([[6, mine.map((p) => (p.id === "wr1" ? { ...p, status: "PUP-P" } : p))], [4, theirs]]) });
    expect(plan.forecasts.wr1!.pPlay).toBe(0);
    expect(plan.forecasts.wr1!.status).toBe("O");
  });

  it("BUG-065: once a starter's game has started the win probability is labeled pre-game", () => {
    expect(planWeek({ ...base, now }).matchupInProgress).toBeUndefined();
    const during = planWeek({ ...base, now: new Date("2026-10-15T01:00:00Z") }); // BUF-LA under way
    const mineStarted = during.lineup.filter((a) => isStarter(a.slot) && during.forecasts[a.playerId]!.locked).length;
    expect(mineStarted).toBeGreaterThan(0);
    expect(during.matchupInProgress).toMatchObject({ mine: mineStarted });
    expect(during.notes.some((n) => /the win probability is the pre-game one and does not count points already scored/.test(n))).toBe(true);
    expect(describePlan(during)).toMatch(/win \d+% \(pre-game: games under way, points so far not counted\)/);
  });

  it("BUG-067: the same lineup is the same move whatever order the roster read lists the players in", () => {
    const a = planWeek({ ...base, now });
    const b = planWeek({ ...base, now, rosters: new Map([[6, [...mine].reverse()], [4, theirs]]) });
    const la = a.intents.find((i) => i.type === "set_lineup")!, lb = b.intents.find((i) => i.type === "set_lineup")!;
    expect(lb.payload).toEqual(la.payload);
    const key = (payload: unknown) => idempotencyKey({ leagueId: "hypeseason", period: base.period, type: "set_lineup", payload });
    expect(key(lb.payload)).toBe(key(la.payload));
    const ids = (la.payload as { lineup: Array<{ playerId: string }> }).lineup.map((x) => x.playerId);
    expect(ids).toEqual([...ids].sort());
    expect(lineupPayload([{ slot: "WR", playerId: "b" }, { slot: "QB", playerId: "a" }])).toEqual({ lineup: [{ slot: "QB", playerId: "a" }, { slot: "WR", playerId: "b" }] });
  });

  it("BUG-067: a pure flex permutation of the same starters is no change and asks for no Approve", () => {
    const best = planWeek({ ...base, now });
    const yahoo = mine.map((p) => ({ ...p, slot: best.lineup.find((a) => a.playerId === p.id)!.slot }));
    const previous = yahoo.map((p) => ({ slot: p.slot, playerId: p.id }));
    // The optimizer alone trades LaPorta and McBride between TE and W/T: the same starters, worth the same.
    const valued = yahoo.map((p) => ({ id: p.id, positions: p.positions, status: p.status, value: best.forecasts[p.id]!.expected }));
    const raw = optimizeLineup(ruleset, valued, { previous });
    const moved = raw.lineup.filter((a) => previous.find((x) => x.playerId === a.playerId)!.slot !== a.slot);
    expect(moved.length).toBeGreaterThan(0);
    expect(moved.every((a) => isStarter(a.slot) && isStarter(previous.find((x) => x.playerId === a.playerId)!.slot))).toBe(true);
    expect(keepPreviousSlots(ruleset, valued, raw.lineup, previous)).toEqual(previous);
    const p = planWeek({ ...base, now, rosters: new Map([[6, yahoo], [4, theirs]]) });
    expect(p.changes).toEqual([]);
    expect(p.intents.filter((i) => i.type === "set_lineup")).toEqual([]);
    expect(p.lineup).toEqual(previous);
    // A locked starter never moves: the others keep what they can, the same players start, and the lineup stays legal.
    const te2 = raw.lineup.find((a) => a.playerId === "te2")!;
    const locked = keepPreviousSlots(ruleset, valued.map((v) => (v.id === "te2" ? { ...v, locked: true } : v)), raw.lineup, previous);
    expect(locked.find((a) => a.playerId === "te2")!.slot).toBe(te2.slot);
    expect(new Set(locked.filter((a) => isStarter(a.slot)).map((a) => a.playerId))).toEqual(new Set(raw.starters.map((a) => a.playerId)));
    expect(hasErrors(validateLineup(ruleset, rosterOf(yahoo), locked))).toBe(false);
  });

  it("BUG-068: a stash never drops or adds a player whose game has started", () => {
    const jsn = ecr("50", "Jaxon Smith-Njigba", "WR", "SEA", 2);
    const index = new PlayerIndex([{ id: "k-myers", name: "Jason Myers", position: "K", team: "SEA" }, { id: "wr-jsn", name: "Jaxon Smith-Njigba", position: "WR", team: "SEA" }]);
    const input = { ...base, index, ecr: [...ecrRows, jsn], schedule, standings, draws: 500 };
    const early = planWeek({ ...input, now });
    expect(early.stashes!.some((st) => st.add.id === "wr-jsn")).toBe(true);
    // SEA-ARI under way: Smith-Njigba is locked, as is every SEA or ARI player of mine.
    const late = planWeek({ ...input, now: new Date("2026-10-18T21:00:00Z") });
    expect(late.playoffs!.mine.playoff).toBeGreaterThanOrEqual(0.25); // the stash gate is open: the lock alone keeps him out
    expect(late.forecasts.wr1!.locked).toBe(true);
    expect(late.stashes!.some((st) => st.add.id === "wr-jsn")).toBe(false);
    for (const st of late.stashes ?? []) expect(late.forecasts[st.drop.id]!.locked).toBe(false);
    expect(late.intents.some((i) => (i.payload as { add?: string }).add === "wr-jsn")).toBe(false);
  });

  it("BUG-070: an offer the data cannot grade is Kyle's call, never a reject", () => {
    const offers = [
      { id: "ghost", otherTeam: 4, give: ["wr4"], get: ["nobody"], names: { nobody: "Ghost Player" } },
      { id: "prot", otherTeam: 4, give: ["wr1"], get: ["ok"] }, // clearly losing, and it asks for a protected player
    ];
    const r = gradeIncomingOffers({ ...base, now, tradeOffers: offers, preferences: { protectedPlayerIds: ["wr1"] } });
    expect(r.intents).toEqual([]);
    expect(r.offers[0]!.decision).toBeUndefined();
    expect(r.offers[0]!.graded).toBeDefined();
    expect(r.offers[0]!.hold).toMatch(/Ghost Player is not on their roster at the last import; your call/);
    expect(r.offers[1]!.decision).toBeUndefined();
    expect(r.offers[1]!.hold).toMatch(/it asks for Amon-Ra St. Brown, who is protected; your call/);
    expect(describeIncoming(r.offers)).toMatch(/team 4: give Marvin Harrison; get Ghost Player → YOUR CALL/);
    // Unprotected, the same losing offer is still rejected.
    expect(gradeIncomingOffers({ ...base, now, tradeOffers: offers.slice(1) }).intents[0]).toMatchObject({ type: "trade_respond", payload: { decision: "reject" } });
  });

  it("BUG-133: the same offer read with its players in another order is the same answer (the same ledger key)", () => {
    const one = gradeIncomingOffers({ ...base, now, tradeOffers: [{ id: "o", otherTeam: 4, give: ["wr1", "wr4"], get: ["ok"] }] });
    const other = gradeIncomingOffers({ ...base, now, tradeOffers: [{ id: "o", otherTeam: 4, give: ["wr4", "wr1"], get: ["ok"] }] });
    expect(one.intents).toHaveLength(1);
    expect(other.intents[0]!.payload).toEqual(one.intents[0]!.payload);
    const key = (payload: unknown) => idempotencyKey({ leagueId: "hypeseason", period: base.period, type: "trade_respond", payload });
    expect(key(other.intents[0]!.payload)).toBe(key(one.intents[0]!.payload));
  });
});

describe("audit fixes: the NFL plan (Nov 24 2026)", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  const injury = (gsisId: string, status: "" | "Q" | "D" | "O") => ({ season: 2026, week: 6, gsisId, team: "", position: "", name: "", status, practice: "unknown" as const });
  const withStatus = (id: string, status: string) => mine.map((p) => (p.id === id ? { ...p, status } : p));

  it("BUG-161: a blank injury-report row is no information, and the more severe of the report and Yahoo wins", () => {
    // Garrett Wilson is "O" on Yahoo; a practice-report row with no game designation must not clear him.
    const blank = planWeek({ ...base, now, injuries: [injury("wr2", "")] });
    expect(blank.forecasts.wr2!.status).toBe("O");
    expect(blank.forecasts.wr2!.pPlay).toBe(0);
    expect(blank.lineup.find((a) => a.playerId === "wr2")!.slot).toBe("BN");
    // A "Q" row does not beat a later Yahoo "O" either.
    expect(planWeek({ ...base, now, injuries: [injury("wr2", "Q")] }).forecasts.wr2!.pPlay).toBe(0);
    // Yahoo's reserve tags always count: a "Q" row and Yahoo "IR" is out this week, and later weeks take the IR curve.
    const irInput = { ...base, now, rosters: new Map([[6, withStatus("wr1", "IR")], [4, theirs]]), injuries: [injury("wr1", "Q")] };
    const ir = planWeek(irInput);
    expect(ir.forecasts.wr1!.status).toBe("O");
    expect(ir.forecasts.wr1!.pPlay).toBe(0);
    const irNoRow = restOfSeason({ ...irInput, injuries: [] }).players.get("wr1")!;
    expect(restOfSeason(irInput).players.get("wr1")!.weekly).toEqual(irNoRow.weekly);
    // The report still counts when it is the more severe: an "O" row over Yahoo "Q", a "D" row over a healthy Yahoo.
    const qOnYahoo = planWeek({ ...base, now, rosters: new Map([[6, withStatus("wr1", "Q")], [4, theirs]]), injuries: [injury("wr1", "O")] });
    expect(qOnYahoo.forecasts.wr1!.status).toBe("O");
    expect(planWeek({ ...base, now, injuries: [injury("wr1", "D")] }).forecasts.wr1!.status).toBe("D");
    // No row: Yahoo's status as before.
    expect(planWeek({ ...base, now, rosters: new Map([[6, withStatus("wr1", "Q")], [4, theirs]]) }).forecasts.wr1!.status).toBe("Q");
  });

  it("BUG-169: an offer that leaves my roster over the limit is Kyle's call (a drop is needed first), never an accept", () => {
    // A full 16-man roster: give one, get two.
    const offer = { team: 4, give: ["wr5"], get: ["orb2", "orb3"] };
    const graded = gradeOffer({ ...base, now }, offer).grade;
    expect(graded.mine.overCapacity).toBe(1);
    expect(graded.verdict).toBe("accept"); // the grade alone would accept it, valuing a 17-man roster
    const r = gradeIncomingOffers({ ...base, now, tradeOffers: [{ id: "over", otherTeam: 4, ...offer }] });
    expect(r.intents).toEqual([]);
    expect(r.offers[0]!.decision).toBeUndefined();
    expect(r.offers[0]!.graded).toBeDefined();
    expect(r.offers[0]!.hold).toMatch(/^offer from team 4: I would be 1 over the roster limit; a drop is needed first; your call/);
    expect(describeIncoming(r.offers)).toMatch(/give Tee Higgins; get De'Von Achane, Kyren Williams → YOUR CALL/);
    // A clearly losing over-limit offer is still rejected: the over-limit roster is the most my side can be worth.
    const losing = gradeIncomingOffers({ ...base, now, tradeOffers: [{ id: "lose", otherTeam: 4, give: ["wr1"], get: ["ok", "DEF:DET"] }] });
    expect(losing.offers[0]!.graded!.grade.mine.overCapacity).toBe(1);
    expect(losing.intents[0]).toMatchObject({ type: "trade_respond", payload: { decision: "reject" } });
  });

  it("BUG-194: on a full roster a pickup for an empty K slot drops my weakest droppable bench player, else it is a note", () => {
    // The kicker swapped for an unranked receiver: 16 of 16, no K. A ranked free-agent receiver makes him replaceable
    // (not valuable); every other bench player is valuable in this league (no free agent at RB / QB / TE).
    const noKicker = mine.map((p) => (p.id === "k1" ? mk("wr6", "Deep Receiver", "WR", "ARI", "BN") : p));
    const withFa = {
      ...base, now, rosters: new Map([[6, noKicker], [4, theirs]]),
      index: new PlayerIndex([{ id: "k-myers", name: "Jason Myers", position: "K", team: "SEA" }, { id: "wr-fa", name: "Free Receiver", position: "WR", team: "SEA" }]),
      ecr: [...ecrRows, ecr("60", "Free Receiver", "WR", "SEA", 30)],
    };
    const full = planWeek(withFa);
    expect(full.valuable!.some((v) => v.id === "wr5" || v.id === "wr6")).toBe(false);
    expect(full.streaming.find((s) => s.position === "K")).toMatchObject({ recommend: true, best: { id: "k-myers" } });
    const k = full.intents.filter((i) => (i.payload as { add?: string }).add === "k-myers");
    expect(k).toHaveLength(1);
    expect(k[0]).toMatchObject({ type: "add_drop", payload: { add: "k-myers", drop: "wr5", position: "K", slot: "K" } });
    // Higgins (unranked and on a bye this week) is worth less than Deep Receiver: the weakest goes.
    const value = (id: string) => full.rosterValues!.find((v) => v.id === id)!.value;
    expect(value("wr5")).toBeLessThan(value("wr6"));
    expect(k[0]!.summary).toMatch(/^K: add Jason Myers, drop Tee Higgins \(the roster is full: my weakest droppable bench player\), start him at K \(\+/);
    expect(k[0]!.approval).toBeUndefined();
    expect(full.intents.some((i) => (i.payload as { drop?: string | null }).drop === null)).toBe(false);
    // Nobody droppable (no free agent ranked at any offensive position: every bench player is valuable): no intent, a note.
    const guarded = planWeek({ ...base, now, rosters: new Map([[6, noKicker], [4, theirs]]) });
    expect(guarded.valuable!.some((v) => v.id === "wr5")).toBe(true);
    expect(guarded.streaming.find((s) => s.position === "K")!.recommend).toBe(true);
    expect(guarded.intents.some((i) => (i.payload as { add?: string }).add === "k-myers")).toBe(false);
    expect(guarded.notes).toContain("K pickup skipped: the roster is full and the plan may drop nobody (starters, protected and valuable players, K / DEF and players whose game has started are kept); add Jason Myers yourself with a drop.");
    // With a spot open the add needs no drop, as before.
    const open = planWeek({ ...base, now, rosters: new Map([[6, mine.filter((p) => p.id !== "k1")], [4, theirs]]) });
    expect(open.intents.find((i) => (i.payload as { add?: string }).add === "k-myers")).toMatchObject({ type: "add", payload: { add: "k-myers", drop: null, position: "K", slot: "K" } });
  });

  it("BUG-196: the day Kyle set his lineup on the site is the Pacific day, not UTC's", () => {
    const lineup = planWeek({ ...base, now }).lineup;
    // Tue Oct 13 7:30 PM PDT is already Wed Oct 14 in UTC.
    const evening = planWeek({ ...base, now, heldLineup: { actionId: "a-kyle", lineup, at: new Date("2026-10-14T02:30:00Z") } });
    expect(evening.notes.find((n) => n.startsWith("Your lineup"))).toMatch(/^Your lineup \(set on the site 2026-10-13\) holds for week 6/);
    const morning = planWeek({ ...base, now, heldLineup: { actionId: "a-kyle", lineup, at: new Date("2026-10-13T16:00:00Z") } });
    expect(morning.notes.find((n) => n.startsWith("Your lineup"))).toMatch(/^Your lineup \(set on the site 2026-10-13\)/);
  });
});
