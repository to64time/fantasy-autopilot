import { readFileSync } from "node:fs";
import { join } from "node:path";
import { requireRuleset } from "@fa/rules";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type CheckPiece, type DynastyAsset, type LeagueTeamInput, TIMELINE_DECAY, timelineWeights, brainstormSalaryCheck, conditionLine, draftTradePost, fodsThrough, gradeNbaDynastyTrade, ideaSalaryCheck, leagueIdeas, mleUnread, myFodsBook, leagueMap, leagueScaleRank, pickTimelineNote } from "../src/nba";

const ruleset = requireRuleset(JSON.parse(readFileSync(join(__dirname, "../../../leagues/hawks/ruleset.v1.json"), "utf8")));
const asset = (id: string, values: number[]): DynastyAsset => ({ id, name: id, kind: "player", values });
const player = (id: string, positions: string[], status: LeagueTeamInput["players"][number]["status"] = "active", age?: number) => ({ id, name: id, positions, status, ...(age !== undefined ? { age } : {}) });

/** A team of eight: values scaled by `now` this season and `trend` for each later season. */
function team(i: number, now: number, trend: number, opts: { noCenter?: boolean } = {}): LeagueTeamInput {
  const assets: DynastyAsset[] = [];
  const players = [];
  for (let k = 0; k < 8; k++) {
    const id = `t${i}p${k}`;
    const base = now * (1 - k * 0.08);
    assets.push(asset(id, [base, base * trend, base * trend ** 2, base * trend ** 3, base * trend ** 4]));
    players.push(player(id, k === 0 && !opts.noCenter ? ["C"] : k % 2 ? ["G"] : ["F"], "active", 22 + k));
  }
  return { teamId: `team${i}`, name: `Team ${i}`, players, assets };
}

describe("the league map", () => {
  const teams = Array.from({ length: 30 }, (_, i) => team(i, 1000 - i * 20, i < 15 ? 0.8 : 1.05, { noCenter: i === 3 }));
  const map = leagueMap(teams, { decay: 0.9, seasons: 5, lineup: { starters: 6, benchWeight: 0.3, acceptGain: 40, considerLoss: 40 } });

  it("classes the top 10 this season as contenders, the bottom 10 as rebuilders, the rest the middle", () => {
    expect(map.filter((t) => t.timeline === "contender").map((t) => t.teamId)).toEqual(teams.slice(0, 10).map((t) => t.teamId));
    expect(map.filter((t) => t.timeline === "rebuilder").map((t) => t.teamId)).toEqual(teams.slice(20).map((t) => t.teamId));
    expect(map[0]).toMatchObject({ nowRank: 1, roster: { main: 8, ir: 0, minors: 0 } });
    // Rising young teams rank better later than now.
    const riser = map.find((t) => t.teamId === "team20")!;
    expect(riser.laterRank).toBeLessThan(riser.nowRank);
    expect(map[0]!.top).toHaveLength(3);
    expect(map[0]!.ageTop8).toBeCloseTo(25.5, 5);
  });

  it("names a slot a need when the team's best players for it rank in the league's bottom 8", () => {
    expect(map.find((t) => t.teamId === "team3")!.needs).toContain("C");
    expect(map[0]!.needs).toEqual([]);
  });

  it("with no games left, ranks by next season, never by input order (audit BUG-097)", () => {
    // Season over: every rest-of-season value 0. Listed best-first by this season's old order, but next season the
    // last fifteen (rising, trend 1.05) are the stronger ones.
    const over = teams.map((t) => ({ ...t, assets: t.assets.map((a) => ({ ...a, values: [0, ...a.values.slice(1)] })) }));
    const m = leagueMap(over, { decay: 0.9, seasons: 5, lineup: { starters: 6, benchWeight: 0.3, acceptGain: 40, considerLoss: 40 } });
    const contenders = m.filter((t) => t.timeline === "contender").map((t) => t.teamId);
    expect(contenders).not.toEqual(teams.slice(0, 10).map((t) => t.teamId));
    const nextOf = (id: string) => over.find((t) => t.teamId === id)!.assets.reduce((s, a) => s + a.values[1]!, 0);
    const byNext = [...over].sort((a, b) => nextOf(b.teamId) - nextOf(a.teamId)).slice(0, 10).map((t) => t.teamId);
    expect(new Set(contenders)).toEqual(new Set(byNext));
  });

  it("a map of 25 teams in a 30-team league marks itself partial and keeps the 30-team cuts (audit BUG-131)", () => {
    const lineup = { starters: 6, benchWeight: 0.3, acceptGain: 40, considerLoss: 40 };
    const read = teams.slice(0, 25).map((t) => ({ ...t, picks: [{ year: 2027, round: 1 as const, from: t.teamId.toUpperCase(), fromTeamId: t.teamId }] }));
    const ranks: Array<number | undefined> = [];
    const m = leagueMap(read, { decay: 0.9, seasons: 5, lineup, leagueSize: 30, pickValues: (_p, rank) => (ranks.push(rank), [0, 0, 0, 0, 0]) });
    expect(m.every((t) => t.partial?.read === 25 && t.partial.of === 30)).toBe(true);
    // The ranks shown stay the ranks among the teams read ...
    expect(m.map((t) => t.nowRank)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    // ... but the worst team read prices its pick as the 30th of 30 (the last bucket of five), not the 25th.
    expect(ranks[0]).toBe(1);
    expect(ranks[24]).toBe(30);
    expect(leagueScaleRank(25, m[0]!.partial)).toBe(30);
    expect(leagueScaleRank(8, m[0]!.partial)).toBe(10);
    expect(leagueScaleRank(9, m[0]!.partial)).toBe(11);
    // The cuts are the 30-team ones on that scale: the top 10 of 30 and the bottom 10 of 30.
    expect(m.filter((t) => t.timeline === "contender")).toHaveLength(8);
    expect(m.filter((t) => t.timeline === "rebuilder").map((t) => t.nowRank)).toEqual([18, 19, 20, 21, 22, 23, 24, 25]);
    // A full map, or one given no league size, is not partial and ranks as before.
    expect(map.every((t) => t.partial === undefined)).toBe(true);
    expect(leagueMap(teams, { decay: 0.9, seasons: 5, lineup, leagueSize: 30 }).map((t) => t.timeline)).toEqual(map.map((t) => t.timeline));
    expect(leagueMap(read, { decay: 0.9, seasons: 5, lineup }).every((t) => t.partial === undefined)).toBe(true);
    expect(leagueScaleRank(25, undefined)).toBe(25);
  });
});

describe("trade ideas", () => {
  const lineup = { starters: 2, benchWeight: 0.3, acceptGain: 40, considerLoss: 40 };
  it("the fast search equals the full dynasty grade on the same trade, on random rosters", () => {
    const values = fc.array(fc.integer({ min: 0, max: 2000 }), { minLength: 3, maxLength: 3 });
    fc.assert(
      fc.property(fc.array(values, { minLength: 3, maxLength: 6 }), fc.array(values, { minLength: 3, maxLength: 6 }), fc.integer({ min: 0, max: 82 }), (mine, theirs, gamesLeft) => {
        const me = mine.map((v, i) => asset(`m${i}`, v));
        const them = theirs.map((v, i) => asset(`o${i}`, v));
        const ideas = leagueIdeas({ assets: me }, [{ teamId: "x", name: "X", timeline: "contender", assets: them }], { seasons: 3, decay: 0.9, gamesLeft, minGain: Number.NEGATIVE_INFINITY, perTeam: 1000, lineup });
        for (const idea of ideas.slice(0, 20)) {
          const g = gradeNbaDynastyTrade({ roster: me, gives: idea.give }, { roster: them, gives: idea.get }, { seasons: [1, 2, 3], weights: [1, 0.9, 0.81], gamesLeft, lineup });
          // Rounded to whole points; the two sums run in a different order, so a .5 may round either way.
          idea.meBySeason.forEach((v, s) => expect(Math.abs(v - g.my.bySeason[s]!.delta)).toBeLessThanOrEqual(0.5 + 1e-6));
          idea.themBySeason.forEach((v, s) => expect(Math.abs(v - g.their.bySeason[s]!.delta)).toBeLessThanOrEqual(0.5 + 1e-6));
          if (gamesLeft + 0.9 * 82 + 0.81 * 82 > 0) expect(idea.mePerGame).toBeCloseTo(g.my.perGame, 1);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("with Kyle's trade weights (Oct 31 2026) my side equals the full grade by those weights, and today's equals ×0.9", () => {
    const values = fc.array(fc.integer({ min: 0, max: 2000 }), { minLength: 5, maxLength: 5 });
    const weights = [0.5, 0.7, 0.9, 1, 1];
    const today = [1, 0.9, 0.81, 0.729, 0.6561];
    fc.assert(
      fc.property(fc.array(values, { minLength: 3, maxLength: 5 }), fc.array(values, { minLength: 3, maxLength: 5 }), fc.integer({ min: 1, max: 82 }), (mine, theirs, gamesLeft) => {
        const me = mine.map((v, i) => asset(`m${i}`, v));
        const them = theirs.map((v, i) => asset(`o${i}`, v));
        const ideas = leagueIdeas({ assets: me }, [{ teamId: "x", name: "X", timeline: "middle", assets: them }], { seasons: 5, decay: 0.9, weights, gamesLeft, minGain: Number.NEGATIVE_INFINITY, perTeam: 1000, lineup });
        for (const idea of ideas.slice(0, 15)) {
          const seasons = [1, 2, 3, 4, 5];
          const g = gradeNbaDynastyTrade({ roster: me, gives: idea.give }, { roster: them, gives: idea.get }, { seasons, weights, gamesLeft, lineup });
          const t = gradeNbaDynastyTrade({ roster: me, gives: idea.give }, { roster: them, gives: idea.get }, { seasons, weights: today, gamesLeft, lineup });
          expect(idea.mePerGame).toBeCloseTo(g.my.perGame, 1);
          expect(idea.mePerGameToday).toBeCloseTo(t.my.perGame, 1);
        }
      }),
      { numRuns: 100 },
    );
    // Without the weights nothing changes: no "today" field, my side by ×decay as before.
    const plain = leagueIdeas({ assets: [asset("a", [900, 900, 900, 900, 900])] }, [{ teamId: "x", name: "X", timeline: "rebuilder", assets: [asset("b", [100, 600, 1200, 1500, 1600])] }], { seasons: 5, decay: 0.9, gamesLeft: 70, minGain: Number.NEGATIVE_INFINITY, lineup });
    expect(plain.every((i) => i.mePerGameToday === undefined)).toBe(true);
  });

  it("with the currency rule (Kyle, Nov 5 2026) their side equals the full grade's: rising young players at the league's window", () => {
    const values = fc.array(fc.integer({ min: 0, max: 2000 }), { minLength: 5, maxLength: 5 });
    const weights = [0.5, 0.7, 0.9, 1, 1];
    const league = [1, 0.9, 0.81, 0.729, 0.6561];
    const contender = [1, 0.5, 0.25, 0.125, 0.0625];
    fc.assert(
      fc.property(fc.array(values, { minLength: 3, maxLength: 5 }), fc.array(values, { minLength: 3, maxLength: 5 }), fc.integer({ min: 1, max: 82 }), fc.integer({ min: 0, max: 31 }), (mine, theirs, gamesLeft, mask) => {
        const me = mine.map((v, i) => asset(`m${i}`, v));
        const them = theirs.map((v, i) => asset(`o${i}`, v));
        // Any player may be currency on either side, by the mask's bits.
        const curIds = new Set([...me, ...them].filter((_, i) => (mask >> (i % 5)) & 1).map((a) => a.id));
        const isCurrency = (a: DynastyAsset) => curIds.has(a.id);
        const ideas = leagueIdeas({ assets: me }, [{ teamId: "x", name: "X", timeline: "contender", assets: them }], { seasons: 5, decay: 0.9, weights, gamesLeft, minGain: Number.NEGATIVE_INFINITY, perTeam: 1000, lineup, currency: { isCurrency } });
        const plain = leagueIdeas({ assets: me }, [{ teamId: "x", name: "X", timeline: "contender", assets: them }], { seasons: 5, decay: 0.9, weights, gamesLeft, minGain: Number.NEGATIVE_INFINITY, perTeam: 1000, lineup });
        for (const idea of ideas.slice(0, 15)) {
          const g = gradeNbaDynastyTrade({ roster: me, gives: idea.give }, { roster: them, gives: idea.get }, { seasons: [1, 2, 3, 4, 5], weights, gamesLeft, lineup, theirs: { weights: contender, currency: { isCurrency, weights: league } } });
          expect(idea.themPerGame).toBeCloseTo(g.their.perGame, 1);
          expect(idea.mePerGame).toBeCloseTo(g.my.perGame, 1);
          // A trade with no currency in it reads the same as without the rule.
          if (![...idea.give, ...idea.get].some((id) => curIds.has(id))) {
            const p = plain.find((x) => x.give.join() === idea.give.join() && x.get.join() === idea.get.join());
            if (p) expect(p.themPerGame).toBe(idea.themPerGame);
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it("the compete weights turn a youth-for-vet swap the old window called a loss into a gain", () => {
    const me = [asset("vet", [1500, 1100, 700, 300, 100]), asset("depth", [300, 300, 300, 300, 300])];
    const them = [asset("kid", [400, 900, 1400, 1700, 1800]), asset("star", [1700, 1600, 1500, 1400, 1300])];
    const base = { seasons: 5, decay: 0.9, gamesLeft: 75, minGain: Number.NEGATIVE_INFINITY, lineup };
    const old = leagueIdeas({ assets: me }, [{ teamId: "c", name: "C", timeline: "contender", assets: them }], base).find((i) => i.give.join() === "vet" && i.get.join() === "kid")!;
    const now = leagueIdeas({ assets: me }, [{ teamId: "c", name: "C", timeline: "contender", assets: them }], { ...base, weights: [0.5, 0.7, 0.9, 1, 1] }).find((i) => i.give.join() === "vet" && i.get.join() === "kid")!;
    expect(now.mePerGame).toBeGreaterThan(old.mePerGame);
    expect(now.mePerGameToday).toBeCloseTo(old.mePerGame, 2);
  });

  it("a contender takes an aging star for youth that a rebuilder would refuse; my gain clears the bar", () => {
    const me = [asset("vet", [1800, 1100, 700, 400, 200]), asset("depth", [400, 400, 400, 400, 400])];
    const them = [asset("kid", [900, 1300, 1600, 1800, 1900]), asset("star", [1700, 1600, 1500, 1400, 1300])];
    const opts = { seasons: 5, decay: 0.9, gamesLeft: 75, lineup };
    const contender = leagueIdeas({ assets: me }, [{ teamId: "c", name: "Contender", timeline: "contender", assets: them }], opts);
    const rebuilder = leagueIdeas({ assets: me }, [{ teamId: "r", name: "Rebuilder", timeline: "rebuilder", assets: them }], opts);
    const vetForKid = (l: typeof contender) => l.find((i) => i.give.join() === "vet" && i.get.join() === "kid");
    expect(vetForKid(contender)).toMatchObject({ shape: "1-for-1", timeline: "contender" });
    expect(vetForKid(contender)!.mePerGame).toBeGreaterThanOrEqual(0.5);
    expect(vetForKid(contender)!.themPerGame).toBeGreaterThanOrEqual(0);
    expect(vetForKid(rebuilder)).toBeUndefined();
    expect(TIMELINE_DECAY.contender).toBeLessThan(TIMELINE_DECAY.rebuilder);
  });

  it("keeps a few per team with different targets, and drops what the salary check calls illegal", () => {
    const me = [asset("a", [100, 100, 100, 100, 100]), asset("b", [90, 90, 90, 90, 90]), asset("c", [80, 80, 80, 80, 80])];
    const them = [asset("x", [500, 500, 500, 500, 500]), asset("y", [400, 400, 400, 400, 400]), asset("z", [300, 300, 300, 300, 300]), asset("w", [200, 200, 200, 200, 200])];
    // Their side never loses on a "rebuilder" window here only if they get more; force every trade through with a salary hook.
    const all = leagueIdeas({ assets: me }, [{ teamId: "t", name: "T", timeline: "middle", assets: them }], { seasons: 5, decay: 0.9, gamesLeft: 75, minGain: Number.NEGATIVE_INFINITY, perTeam: 2, lineup });
    expect(all.length).toBeLessThanOrEqual(2);
    const gets = all.flatMap((i) => i.get);
    expect(new Set(gets).size).toBe(gets.length);
    const vetoed = leagueIdeas({ assets: me }, [{ teamId: "t", name: "T", timeline: "middle", assets: them }], { seasons: 5, decay: 0.9, gamesLeft: 75, minGain: Number.NEGATIVE_INFINITY, perTeam: 2, lineup, salary: () => ({ verdict: "illegal", note: "over the apron" }) });
    expect(vetoed).toEqual([]);
    expect(all.every((i) => i.salary.verdict === "unchecked")).toBe(true);
  });

  it("the contracts board's sell list: each team keeps its best idea selling one beyond the cap, and those ideas lead", () => {
    const me = [asset("vetB", [1800, 1100, 700, 400, 200]), asset("vetA", [1500, 900, 500, 300, 100]), asset("depth", [400, 400, 400, 400, 400])];
    const them = [asset("kid1", [900, 1300, 1600, 1800, 1900]), asset("kid2", [600, 900, 1100, 1200, 1300]), asset("star", [1700, 1600, 1500, 1400, 1300])];
    const opts = { seasons: 5, decay: 0.9, gamesLeft: 75, minGain: Number.NEGATIVE_INFINITY, perTeam: 1, lineup };
    const teams = [{ teamId: "t", name: "T", timeline: "contender" as const, assets: them }];
    const plain = leagueIdeas({ assets: me }, teams, opts);
    expect(plain.map((i) => `${i.give.join("+")} for ${i.get.join("+")}`)).toEqual(["vetB+depth for kid1+kid2"]);
    const led = leagueIdeas({ assets: me }, teams, { ...opts, sell: ["vetA"] });
    expect(led.map((i) => `${i.give.join("+")} for ${i.get.join("+")}`)).toEqual(["vetB+vetA for star", "vetB+depth for kid1+kid2"]);
    expect(led[0]!.sells).toEqual(["vetA"]);
    expect(led[1]!.sells).toBeUndefined();
  });

  describe("salary weighed (Kyle, Nov 22 2026: every season by weight, at the going rate)", () => {
    const M = 1_000_000;
    const weights = [0.5, 0.7, 0.9, 1, 1];
    const base = { seasons: 5, decay: 0.9, weights, gamesLeft: 41, minGain: Number.NEGATIVE_INFINITY, perTeam: 1000, lineup };

    it("costs each season's salary change at the rate, this season's at its games left, weighted like the points", () => {
      const salary: Record<string, number[]> = { a: [10 * M, 10 * M, 0, 0, 0], b: [20 * M, 20 * M, 20 * M, 20 * M, 20 * M] };
      // b for a, worse for me (minGain off): their side must not lose for an idea to be listed.
      const ideas = leagueIdeas({ assets: [asset("a", [900, 900, 900, 900, 900])] }, [{ teamId: "x", name: "X", timeline: "middle", assets: [asset("b", [800, 800, 800, 800, 800])] }], { ...base, salaryCost: { salary: (id) => salary[id], perPoint: 15_000, rank: false } });
      const idea = ideas.find((i) => i.give.join() === "a" && i.get.join() === "b")!;
      expect(idea.salaryBySeason).toEqual([10 * M, 10 * M, 20 * M, 20 * M, 20 * M]);
      // By hand: points 10M × 41/82 / 15k = 333.3, then 666.7, 1333.3 × 3; weighted 0.5 / 0.7 / 0.9 / 1 / 1 = 4,500, over
      // the window's games 0.5 × 41 + 0.7 × 82 + 0.9 × 82 + 82 + 82 = 315.7: 14.25 a game.
      expect(idea.salaryPerGame).toBe(14.25);
      expect(idea.mePerGameNet).toBeCloseTo(idea.mePerGame - 14.25, 1);
      expect(idea.salaryUnknown).toBeUndefined();
    });

    it("in shadow the same ideas are found as without it; ranked by the net, the cheaper player comes first", () => {
      // A contender wants my vet now; I want either of their risers. The pricier one scores more points.
      const me = [asset("vet", [1600, 1200, 800, 400, 200]), asset("depth", [200, 200, 200, 200, 200])];
      const them = [asset("cheap", [700, 1000, 1200, 1300, 1300]), asset("pricey", [800, 1100, 1300, 1400, 1400])];
      const salary: Record<string, number[]> = { vet: Array(5).fill(25 * M), depth: Array(5).fill(2 * M), cheap: Array(5).fill(3 * M), pricey: Array(5).fill(45 * M) };
      const teams = [{ teamId: "t", name: "T", timeline: "contender" as const, assets: them }];
      const opts = { ...base, perTeam: 1, minGain: 0 };
      const plain = leagueIdeas({ assets: me }, teams, opts);
      const shadow = leagueIdeas({ assets: me }, teams, { ...opts, salaryCost: { salary: (id) => salary[id], perPoint: 15_000, rank: false } });
      const ranked = leagueIdeas({ assets: me }, teams, { ...opts, salaryCost: { salary: (id) => salary[id], perPoint: 15_000, rank: true } });
      const what = (l: typeof plain) => l.map((i) => `${i.give.join("+")} for ${i.get.join("+")}`);
      expect(what(shadow)).toEqual(what(plain));
      expect(shadow.every((i) => i.salaryPerGame !== undefined && i.mePerGameNet !== undefined)).toBe(true);
      expect(plain.every((i) => i.salaryPerGame === undefined)).toBe(true);
      expect(what(plain)[0]).toBe("vet for pricey");
      expect(what(ranked)[0]).toBe("vet for cheap");
      expect(ranked[0]!.mePerGameNet!).toBeGreaterThanOrEqual(0);
    });

    it("names a player whose salary is not known, and counts him as none; no rate, no cost", () => {
      const salary: Record<string, number[]> = { a: [5 * M, 5 * M, 5 * M, 5 * M, 5 * M] };
      const teams = [{ teamId: "x", name: "X", timeline: "middle" as const, assets: [asset("b", [800, 800, 800, 800, 800])] }];
      const me = [asset("a", [900, 900, 900, 900, 900])];
      const [idea] = leagueIdeas({ assets: me }, teams, { ...base, salaryCost: { salary: (id) => salary[id], perPoint: 15_000, rank: false } });
      expect(idea!.salaryUnknown).toEqual(["b"]);
      expect(idea!.salaryBySeason).toEqual(Array(5).fill(-5 * M));
      expect(idea!.salaryPerGame!).toBeLessThan(0);
      const [none] = leagueIdeas({ assets: me }, teams, { ...base, salaryCost: { salary: (id) => salary[id], perPoint: 0, rank: true } });
      expect(none!.salaryPerGame).toBeUndefined();
    });
  });

  it("never offers an untouchable, by name as front-office.json spells it (audit BUG-028)", () => {
    const pet: DynastyAsset = { id: "fx-pet", name: "Darryn Peterson", kind: "player", values: [1300, 1500, 1700, 1600, 1500] };
    const me = [pet, asset("vet", [1500, 900, 500, 300, 100]), asset("depth", [400, 400, 400, 400, 400])];
    const them = [asset("kid1", [900, 1300, 1600, 1800, 1900]), asset("kid2", [600, 900, 1100, 1200, 1300]), asset("star", [1700, 1700, 1700, 1700, 1700])];
    const opts = { seasons: 5, decay: 0.9, gamesLeft: 75, minGain: Number.NEGATIVE_INFINITY, perTeam: 1000, lineup };
    const teams = [{ teamId: "t", name: "T", timeline: "contender" as const, assets: them }];
    const rules = JSON.parse(readFileSync(join(__dirname, "../../../leagues/hawks/front-office.json"), "utf8")).trades as { untouchable: string[] };
    expect(rules.untouchable).toContain("Darryn Peterson");
    // Without the rule the search does offer him; with it, no idea gives him, and the others stay.
    expect(leagueIdeas({ assets: me }, teams, opts).some((i) => i.give.includes("fx-pet"))).toBe(true);
    const ideas = leagueIdeas({ assets: me }, teams, { ...opts, untouchable: rules.untouchable });
    expect(ideas.length).toBeGreaterThan(0);
    expect(ideas.some((i) => i.give.includes("fx-pet") || i.giveNames.includes("Darryn Peterson"))).toBe(false);
    expect(leagueIdeas({ assets: me }, teams, { ...opts, untouchable: ["darryn peterson"] }).some((i) => i.give.includes("fx-pet"))).toBe(false);
  });
});

describe("the salary check and the drafted post", () => {
  it("is unchecked until both sides' salaries are read; then the CBA's check decides", () => {
    const give = [{ id: "1", name: "Jordan Poole" }];
    const get = [{ id: "2", name: "Kyle Kuzma" }];
    expect(ideaSalaryCheck(ruleset, "2026-11-20", undefined, undefined, give, get).verdict).toBe("unchecked");
    const me = { team: "Atlanta Hawks", payroll: 199_446_757, contracts: [{ name: "Jordan Poole", salary: 30_235_957, unit: "active" }], mainRoster: 13 };
    const them = { team: "Boston Celtics", payroll: 150_000_000, contracts: [{ name: "Kyle Kuzma", salary: 35_000_000, unit: "active" }], mainRoster: 13 };
    expect(ideaSalaryCheck(ruleset, "2026-11-20", me, undefined, give, get).verdict).toBe("unchecked");
    expect(ideaSalaryCheck(ruleset, "2026-11-20", me, them, give, get).verdict).toBe("legal");
    // After the deadline the CBA says no.
    expect(ideaSalaryCheck(ruleset, "2027-01-16", me, them, give, get).verdict).toBe("illegal");
  });

  it("the brainstorm's check runs the Stepien rule from the picks alone when a side's salaries are not read (audit BUG-123)", () => {
    const first = (year: number): CheckPiece => ({ id: `pick:${year}|1|ATL`, name: `${year} 1st (ATL)`, kind: "pick", pick: { year, round: 1, from: "ATL" } });
    const owned = [2027, 2028, 2029, 2030, 2031, 2032, 2033].map((year) => ({ year, round: 1 as const, from: "ATL" }));
    const me = { team: "Atlanta Hawks", payroll: 150_000_000, contracts: [{ name: "Jordan Poole", salary: 30_235_957, unit: "active" }], mainRoster: 13, ownedPicks: owned };
    const get: CheckPiece[] = [{ id: "2", name: "Kyle Kuzma", kind: "player" }];
    // Three consecutive firsts out, their salaries unread: no first in 2027 or 2028 is illegal whatever the salaries.
    const three = brainstormSalaryCheck(ruleset, "2026-11-20", me, undefined, [first(2027), first(2028), first(2029)], get);
    expect(three.verdict).toBe("illegal");
    expect(three.note).toMatch(/Atlanta Hawks would own no 1st-round pick in 2027 or 2028 \(Stepien rule/);
    expect(three.note).toMatch(/salaries unchecked/);
    // One first out leaves a first every other year: still unchecked, as before.
    expect(brainstormSalaryCheck(ruleset, "2026-11-20", me, undefined, [first(2028)], get)).toEqual({ verdict: "unchecked", note: "their salaries are not read yet (FODS's Rosters page)" });
    // My own salaries unread, my picks known: the same rule.
    expect(brainstormSalaryCheck(ruleset, "2026-11-20", { team: "Atlanta Hawks", contracts: [], ownedPicks: owned }, undefined, [first(2027), first(2028)], get).verdict).toBe("illegal");
    // Their side, from their picks alone (a book with no contracts read).
    const theirs = { team: "Boston Celtics", contracts: [], ownedPicks: [2027, 2028, 2029, 2030, 2031, 2032, 2033].map((year) => ({ year, round: 1 as const, from: "BOS" })) };
    const bos = (year: number): CheckPiece => ({ id: `pick:${year}|1|BOS`, name: `${year} 1st (BOS)`, kind: "pick", pick: { year, round: 1, from: "BOS" } });
    const theirBreak = brainstormSalaryCheck(ruleset, "2026-11-20", me, theirs, [{ id: "1", name: "Jordan Poole", kind: "player" }], [bos(2030), bos(2031)]);
    expect(theirBreak.verdict).toBe("illegal");
    expect(theirBreak.note).toMatch(/Boston Celtics would own no 1st-round pick in 2030 or 2031/);
    // Picks not known at all: unchecked, never guessed.
    expect(brainstormSalaryCheck(ruleset, "2026-11-20", { ...me, ownedPicks: undefined }, undefined, [first(2027), first(2028)], get).verdict).toBe("unchecked");
  });

  it("the brainstorm's check keeps salary through the check's own field and hands back the least to keep (build A, Dec 3 2026)", () => {
    // The Lakers' Achiuwa offer: 110% fails with nothing kept; $3.42M of Achiuwa drops them under apron #1 (the old
    // excess on 110% asked $4.902M).
    const me = { team: "Atlanta Hawks", payroll: 201_578_270, contracts: [{ name: "Precious Achiuwa", salary: 15_044_000, unit: "active" }] };
    const lakers = { team: "Los Angeles Lakers", payroll: 205_445_073, contracts: [{ name: "Svi Mykhailiuk", salary: 5_000_000, unit: "active" }, { name: "DeAndre Jordan", salary: 2_449_421, unit: "active" }, { name: "Alex Reese", salary: 1_770_540, unit: "active" }] };
    const give: CheckPiece[] = [{ id: "a", name: "Precious Achiuwa", kind: "player" }];
    const get: CheckPiece[] = lakers.contracts.map((c, i) => ({ id: `l${i}`, name: c.name, kind: "player" as const }));
    const none = brainstormSalaryCheck(ruleset, "2026-12-03", me, lakers, give, get);
    expect(none.verdict).toBe("illegal");
    expect(none.keep).toEqual({ id: "a", amount: 3_420_000 });
    expect(none.excess).toBeCloseTo(15_044_000 - 1.1 * 9_219_961, 0);
    // Kept: matching counts only the salaries that move (the commissioner, Dec 7 2026), and on them it fits.
    const kept = brainstormSalaryCheck(ruleset, "2026-12-03", me, lakers, give, get, { id: "a", amount: 3_420_000 });
    expect(kept.verdict).toBe("legal");
  });

  it("another team's mid-level is taken as unused: a trade that needs it is legal on that named condition (Kyle, Dec 5 2026)", () => {
    // A $12M player for a 2nd: Boston, over the cap and under the tax after, takes him under its full mid-level ($15.044M).
    const me = { team: "Atlanta Hawks", payroll: 201_578_270, contracts: [{ name: "Role Player", salary: 12_000_000, unit: "active" }] };
    const them = { team: "Boston Celtics", payroll: 180_000_000, contracts: [{ name: "Jaylen Brown", salary: 53_000_000, unit: "active" }], ownedPicks: [{ year: 2029, round: 2 as const, from: "BOS" }] };
    const give: CheckPiece[] = [{ id: "r", name: "Role Player", kind: "player" }];
    const pick: CheckPiece[] = [{ id: "pick:2029|2|BOS", name: "2029 2nd (BOS)", kind: "pick", pick: { year: 2029, round: 2, from: "BOS" } }];
    const r = brainstormSalaryCheck(ruleset, "2026-12-10", me, them, give, pick);
    expect(r.verdict).toBe("legal");
    expect(r.note).toMatch(/^Boston Celtics: legal if its mid-level has at least \$12M unused/);
    // The condition travels with the verdict, so the pitch and the accept say it (audit D-16).
    expect(r.condition).toMatch(/^Boston Celtics: legal if its mid-level has at least \$12M unused.*Confirm with Boston Celtics before sending/);
    expect(conditionLine(r.condition!)).toMatch(/^Before you approve: this is legal only on a condition the system cannot see\. Boston Celtics: legal if/);
    expect(brainstormSalaryCheck(ruleset, "2026-12-10", me, { ...them, mle: { unused: 15_044_000, known: true } }, give, pick).condition).toBeUndefined();
    // Their book saying it is used up: illegal.
    expect(brainstormSalaryCheck(ruleset, "2026-12-10", me, { ...them, mle: { unused: 0, known: true } }, give, pick).verdict).toBe("illegal");
    // The ideas' check reads the same.
    expect(ideaSalaryCheck(ruleset, "2026-12-10", me, them, [{ id: "r", name: "Role Player" }], []).note).toMatch(/legal if its mid-level/);
    expect(ideaSalaryCheck(ruleset, "2026-12-10", me, them, [{ id: "r", name: "Role Player" }], []).condition).toMatch(/legal if its mid-level/);
    // A legal trade's note is never the reversal line every check carries.
    const plain = ideaSalaryCheck(ruleset, "2026-11-20", { team: "Atlanta Hawks", payroll: 199_446_757, contracts: [{ name: "Jordan Poole", salary: 30_235_957, unit: "active" }] }, { team: "Boston Celtics", payroll: 150_000_000, contracts: [{ name: "Kyle Kuzma", salary: 35_000_000, unit: "active" }] }, [{ id: "1", name: "Jordan Poole" }], [{ id: "2", name: "Kyle Kuzma" }]);
    expect(plain.verdict).toBe("legal");
    expect(plain.note ?? "").not.toMatch(/^Once both teams accept/);
  });

  it("my book from FODS's My Team: each deal's end, the mid-level as FODS shows it, the G-League budget, an approved DPE", () => {
    const years = (...xs: Array<[string, number | null, string?]>) => xs.map(([season, salary, kind]) => ({ season, salary, ...(kind ? { kind } : {}) }));
    const page = {
      units: [{ contracts: [
        { name: "Ben Simmons", salary: 5_390_700, unit: "ir", years: years(["2026-27", 5_390_700], ["2027-28", 7_000_000, "cap-hold"]) },
        { name: "Jordan Poole", salary: 30_235_957, unit: "active", years: years(["2026-27", 30_235_957], ["2027-28", 32_000_000, "player-option"], ["2028-29", null]) },
      ] }],
      mle: { used: 15_044_000, remaining: 0, status: "TPMLE" },
      gLeagueBudget: 100_000,
    };
    const book = myFodsBook(page, { team: "Atlanta Hawks", payroll: 201_578_270, mainRoster: 14, dpe: { player: "Ben Simmons", amount: 2_695_350 } });
    expect(book.contracts).toEqual([
      { name: "Ben Simmons", salary: 5_390_700, unit: "ir", through: "2026-27" },
      { name: "Jordan Poole", salary: 30_235_957, unit: "active", through: "2027-28" },
    ]);
    // The taxpayer MLE is never a trade exception (Pg. 9).
    expect(book.mle).toBeUndefined();
    expect(book.cashBudget).toBe(100_000);
    expect(book.dpe).toEqual({ player: "Ben Simmons", amount: 2_695_350 });
    expect(myFodsBook({ ...page, mle: { remaining: 9_000_000 } }, { team: "Atlanta Hawks", payroll: 180_000_000 }).mle).toEqual({ unused: 9_000_000, known: true });
    expect(fodsThrough(years(["2026-27", 1], ["2027-28", 2, "qualifying-offer"]))).toBe("2026-27");
    expect(mleUnread(ruleset)).toEqual({ unused: 15_044_000, known: false });
  });

  it("drafts the WordPress post with both sides and the reasoning, for Kyle to edit and post", () => {
    const post = draftTradePost({ teamId: "t", teamName: "Boston Celtics", timeline: "contender", give: ["1"], get: ["2"], giveNames: ["Kyle Kuzma"], getNames: ["Darryn Peterson"], shape: "1-for-1", mePerGame: 2.4, themPerGame: 0.3, meBySeason: [], themBySeason: [], salary: { verdict: "unchecked" } }, "Atlanta Hawks");
    expect(post).toContain("Atlanta Hawks receive: Darryn Peterson");
    expect(post).toContain("Boston Celtics receive: Kyle Kuzma");
    expect(post).toMatch(/help for a contender now/);
    expect(post).toMatch(/then post on WordPress/);
  });
});

describe("the teams' picks on the map (Kyle, Oct 28 2026)", () => {
  const pickValues = (p: { year: number; round: 1 | 2 }) => (p.round === 1 ? [0, 600, 800, 900, 900] : [0, 150, 200, 200, 200]).map((v, i) => (i >= p.year - 2026 ? v : 0));
  const stepien = (picks: ReadonlyArray<{ year: number; round: 1 | 2 }>) => {
    const has = new Set(picks.filter((p) => p.round === 1).map((p) => p.year));
    const gaps: Array<[number, number]> = [];
    for (let y = 2027; y < 2033; y++) if (!has.has(y) && !has.has(y + 1)) gaps.push([y, y + 1]);
    return gaps;
  };
  const rich = { ...team(0, 300, 1), picks: [{ year: 2027, round: 1 as const, from: "ATL" }, { year: 2027, round: 1 as const, from: "CLE" }, { year: 2028, round: 1 as const, from: "ATL" }, { year: 2029, round: 2 as const, from: "MIA" }] };
  const poor = { ...team(1, 1000, 1), picks: [{ year: 2028, round: 2 as const, from: "BOS" }] };
  const unread = team(2, 500, 1);
  const map = leagueMap([rich, poor, unread], { decay: 0.9, seasons: 5, pickValues, stepien });

  it("counts and values each team's picks, ranks them, finds the Stepien gaps, and lets a pick be the best asset", () => {
    const r = map.find((t) => t.teamId === "team0")!;
    expect(r.picks).toMatchObject({ firsts: 3, seconds: 1, valueRank: 1 });
    // 2027 1sts from their rookie season: 600 × 0.9 + 800 × 0.81 + 900 × 0.729 + 900 × 0.6561 = 2,434.59 each; the 2028 1st 1,894.59; the 2029 2nd 277.02.
    expect(r.picks!.value).toBe(Math.round(2 * 2434.59 + 1894.59 + 277.02));
    expect(r.picks!.stepienGaps).toEqual([[2029, 2030], [2030, 2031], [2031, 2032], [2032, 2033]]);
    expect(r.picks!.byYear).toEqual([{ year: 2027, firsts: ["ATL", "CLE"], seconds: [] }, { year: 2028, firsts: ["ATL"], seconds: [] }, { year: 2029, firsts: [], seconds: ["MIA"] }]);
    // A 300-point roster (1,229 over the window for its best player): a 2027 1st (2,435) is the best asset.
    expect(r.top[0]).toMatchObject({ kind: "pick", name: "2027 1st (ATL)" });
    const p = map.find((t) => t.teamId === "team1")!;
    expect(p.picks).toMatchObject({ firsts: 0, seconds: 1, valueRank: 2 });
    expect(p.top[0]!.kind).toBeUndefined();
    expect(map.find((t) => t.teamId === "team2")!.picks).toBeUndefined();
  });

  it("reads the later seasons and the picks by Kyle's trade weights when given (Nov 5 2026); the timeline stays this season's", () => {
    const kyle = [0.5, 0.7, 0.9, 1.0, 1.0];
    const byKyle = leagueMap([rich, poor, unread], { decay: 0.9, seasons: 5, weights: kyle, pickValues, stepien });
    const r = byKyle.find((t) => t.teamId === "team0")!;
    const each = (p: (typeof rich.picks)[number]) => pickValues(p).reduce((s, v, i) => s + v * kyle[i]!, 0);
    expect(r.picks!.value).toBe(Math.round(rich.picks.reduce((s, p) => s + each(p), 0)));
    expect(r.picks!.value).not.toBe(map.find((t) => t.teamId === "team0")!.picks!.value);
    expect(r.later).toBeCloseTo(r.bySeason.slice(1).reduce((s, v, i) => s + v * kyle[i + 1]!, 0), 6);
    expect(byKyle.map((t) => [t.teamId, t.nowRank, t.timeline])).toEqual(map.map((t) => [t.teamId, t.nowRank, t.timeline]));
    // The decay's own weights give the decay's map.
    expect(leagueMap([rich, poor, unread], { decay: 0.9, seasons: 5, weights: [1, 0.9, 0.81, 0.729, 0.6561], pickValues, stepien }).map((t) => t.picks?.value)).toEqual(map.map((t) => t.picks?.value));
    expect(() => leagueMap([rich], { decay: 0.9, seasons: 5, weights: [1, 1] })).toThrow(/2 trade weights for a 5-season window/);
  });

  it("says what a pick's original team's timeline means, without touching the value", () => {
    expect(pickTimelineNote("rebuilder", "WSH")).toBe("WSH is rebuilding: likely a lottery pick");
    expect(pickTimelineNote("contender", "CLE")).toBe("CLE is contending: likely a late pick");
    expect(pickTimelineNote("middle", "MIA")).toBe("MIA is mid-table: lottery or playoff pick, either way");
    expect(pickTimelineNote(undefined, "XYZ")).toBe("XYZ's timeline is not known");
  });
});

describe("a rebuilder's window (Kyle, Nov 5 2026: \"0.5 this season\")", () => {
  it("counts this season at half, later seasons × 0.9 a season; contenders and the middle unchanged", () => {
    expect(timelineWeights("rebuilder", 5)).toEqual([0.5, 0.9, 0.81, 0.9 ** 3, 0.9 ** 4]);
    expect(timelineWeights("contender", 3)).toEqual([1, 0.5, 0.25]);
    expect(timelineWeights("middle", 2)).toEqual([1, 0.8]);
  });
  it("makes an old vet worth less to a rebuilder in the League tab's ideas, by the same rule as the full grade", () => {
    const lineup = { starters: 2, benchWeight: 0.3, acceptGain: 40, considerLoss: 40 };
    // The only trade on offer: they give a bench player for the vet, a gain for them either way, smaller with this
    // season at half (zero-valued players are never offered).
    const me = [asset("vet", [1500, 900, 500, 200, 0])];
    const them = [asset("c", [100, 100, 100, 100, 100]), asset("z1", [0, 0, 0, 0, 0]), asset("z2", [0, 0, 0, 0, 0])];
    const idea = leagueIdeas({ assets: me }, [{ teamId: "r", name: "R", timeline: "rebuilder", assets: them }], { seasons: 5, decay: 0.9, gamesLeft: 72, minGain: Number.NEGATIVE_INFINITY, perTeam: 100, lineup }).find((i) => i.give.join() === "vet" && i.get.join() === "c")!;
    const g = gradeNbaDynastyTrade({ roster: me, gives: ["vet"] }, { roster: them, gives: ["c"] }, { seasons: [1, 2, 3, 4, 5], weights: [1, 0.9, 0.81, 0.729, 0.6561], gamesLeft: 72, lineup, theirs: { weights: timelineWeights("rebuilder", 5) } });
    expect(idea.themPerGame).toBeCloseTo(g.their.perGame, 1);
    const full = gradeNbaDynastyTrade({ roster: me, gives: ["vet"] }, { roster: them, gives: ["c"] }, { seasons: [1, 2, 3, 4, 5], weights: [1, 0.9, 0.81, 0.729, 0.6561], gamesLeft: 72, lineup, theirs: { weights: [1, 0.9, 0.81, 0.729, 0.6561] } });
    // Per game over their own window: this season's big gain counts half, so the vet is worth less a game to them.
    expect(g.their.perGame).toBeGreaterThan(0);
    expect(g.their.perGame).toBeLessThan(full.their.perGame);
  });
});

