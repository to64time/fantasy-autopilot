/**
 * The Hawks' free-agent lists (Kyle, Oct 28 2026): "Help now" by this season's lineup points into an open spot,
 * "Stash for 2029-30" by the compete season's projected value, the CBA's routes (two-way, G-League claim, standard
 * contract) with what is open, the league fee per $1M at the Hawks' payroll, and the drafted post.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { requireRuleset, taxBill } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { type FreeAgentInput, type HawksRosterState, STASH_MAX_AGE, draftSigningPost, freeAgentLists } from "../src/nba";

const ruleset = requireRuleset(JSON.parse(readFileSync(join(__dirname, "../../../leagues/hawks/ruleset.v1.json"), "utf8")));
const lineup = { starters: 6, benchWeight: 0.3, acceptGain: 40, considerLoss: 40 };

/** Thirteen main-roster players (ROS 1300 down to 100) and four G-League prospects. */
function state(over: Partial<HawksRosterState> = {}): HawksRosterState {
  const main = Array.from({ length: 13 }, (_, i) => ({ id: `m${i}`, name: `Main ${i}`, values: [1300 - i * 100, 1200, 1100, 1000, 900], main: true }));
  const minors = Array.from({ length: 4 }, (_, i) => ({ id: `g${i}`, name: `Prospect ${i}`, values: [0, 200, 400, 600, 800], main: false }));
  return { assets: [...main, ...minors], main: { used: 13, max: 15 }, twoWay: { used: 0, max: 3 }, gLeague: { used: 4, max: 10, budget: 100_000 }, cap: { payroll: 199_446_757, bae: { remaining: 5_477_000, status: "ELIGIBLE · 2026-27" }, mle: { remaining: 0 } }, ...over };
}
const fa = (id: string, ros: number, seasons: number[], over: Partial<FreeAgentInput> = {}): FreeAgentInput => ({ id, name: id, positions: ["G"], ros, perGame: ros / 40, seasons, age: 22, nbaGames: { games: 30, complete: true }, ...over });
const opts = { currentSeason: 2027, competeSeason: 2030, starterLine: 1450, gamesLeft: 72, seasons: 5, decay: 0.9, date: "2026-10-28", cap: ruleset.cap, gLeagueClaimsInSeason: true, lineup };

describe("help now", () => {
  it("ranks by lineup points a game into an open spot; a bench add counts 0.3; would start when he beats the sixth", () => {
    const free = [fa("bench", 300, [300, 300, 300, 300, 300]), fa("starter", 1000, [1000, 900, 800, 700, 600], { age: 30 }), fa("none", 0, [0, 0, 0, 0, 0])];
    const l = freeAgentLists(free, state(), opts);
    expect(l.helpNow.map((p) => p.id)).toEqual(["starter", "bench"]);
    expect(l.helpNow[1]!.nowGain).toBeCloseTo((0.3 * 300) / 72, 2);
    expect(l.helpNow[0]!.wouldStart).toBe(true); // 1000 > the sixth best (800)
    expect(l.helpNow[1]!.wouldStart).toBe(false);
    expect(l.considered).toBe(3);
  });

  it("with a full main roster each add replaces the weakest, and says so", () => {
    const full = state({ main: { used: 15, max: 15 } });
    const l = freeAgentLists([fa("x", 500, [500, 500, 500, 500, 500])], full, opts);
    expect(l.helpNow[0]).toMatchObject({ replaces: "Main 12" });
    expect(l.helpNow[0]!.nowGain).toBeCloseTo((0.3 * (500 - 100)) / 72, 2);
    expect(l.notes[0]).toMatch(/main roster is full/);
    expect(l.helpNow[0]!.routes.find((r) => r.route === "standard")!.open).toBe("check");
  });

  it("never replaces a player on IR, who is outside the 15 (audit BUG-096)", () => {
    const base = state({ main: { used: 15, max: 15 } });
    // An injured star on IR, out for now (ROS 0): the weakest of the active players is still the one replaced.
    const withIr = { ...base, assets: [...base.assets, { id: "star", name: "Injured Star", values: [0, 1500, 1500, 1400, 1300], main: true, ir: true }] };
    const below = freeAgentLists([fa("meh", 50, [50, 50, 50, 50, 50])], withIr, opts);
    expect(below.helpNow).toEqual([]); // worse than every active player: no help now
    const better = freeAgentLists([fa("x", 500, [500, 500, 500, 500, 500])], withIr, opts);
    expect(better.helpNow[0]).toMatchObject({ replaces: "Main 12" });
  });
});

describe("stash for 2029-30", () => {
  it("only the young, by their 2029-30 value, marked against the starter line", () => {
    const free = [fa("old", 900, [900, 1500, 1600, 1700, 1700], { age: STASH_MAX_AGE + 1 }), fa("kid", 100, [100, 600, 1100, 1500, 1700], { age: 20 }), fa("other", 200, [200, 500, 800, 1000, 1100], { age: 23 })];
    const l = freeAgentLists(free, state(), opts);
    expect(l.stash.map((p) => [p.id, p.competeValue, p.aboveLine])).toEqual([["kid", 1500, true], ["other", 1000, false]]);
    expect(l.stash[0]!.best).toBe("g-league");
    expect(l.stash[0]!.windowGain).toBeGreaterThan(0);
  });

  it("counts the window gain by Kyle's trade weights when given (Nov 5 2026), as the trade grades do", () => {
    const free = [fa("kid", 100, [100, 600, 1100, 1500, 1700], { age: 20 })];
    const byDecay = freeAgentLists(free, state(), opts).stash[0]!.windowGain;
    // The decay's own weights are the decay.
    expect(freeAgentLists(free, state(), { ...opts, weights: [1, 0.9, 0.81, 0.729, 0.6561] }).stash[0]!.windowGain).toBe(byDecay);
    // Kyle's weights lean on the later seasons, where this prospect's value is: a bigger gain a game.
    const byKyle = freeAgentLists(free, state(), { ...opts, weights: [0.5, 0.7, 0.9, 1.0, 1.0] }).stash[0]!.windowGain;
    expect(byKyle).toBeGreaterThan(byDecay);
    expect(() => freeAgentLists(free, state(), { ...opts, weights: [1, 1] })).toThrow(/2 trade weights for a 5-season window/);
  });
});

describe("the routes (CBA Pg. 3-4, 7-8)", () => {
  it("two-way and G-League need fewer than 82 NBA games and are never sure (drafted in this league is not known); standard shows the money", () => {
    const [p] = freeAgentLists([fa("p", 400, [400, 400, 400, 400, 400])], state(), opts).helpNow;
    const r = Object.fromEntries(p!.routes.map((x) => [x.route, x]));
    expect(r["two-way"]).toMatchObject({ open: "check" });
    expect(r["two-way"]!.text).toContain("3 of 3 two-way slots open");
    expect(r["g-league"]!.text).toContain("6 G-League spots open; budget $0.10M");
    expect(r.standard!.open).toBe("yes");
    expect(r.standard!.text).toContain("the BAE up to $5.48M");
    const perM = Math.round((taxBill(ruleset.cap!, 199_446_757 + 1e6).fee - taxBill(ruleset.cap!, 199_446_757).fee) * 100) / 100;
    expect(r.standard!.text).toContain(`about $${perM.toFixed(2)} in league fees per $1M`);
    expect(r.standard!.text).toContain("over $0.98M crosses the luxury tax line");
    expect(p!.best).toBe("two-way");
  });

  it("closed: 82+ games, after Jan 1, full slots, claims off; unknown career totals are checks", () => {
    const vet = freeAgentLists([fa("vet", 400, [400, 400, 400, 400, 400], { nbaGames: { games: 300, complete: false } })], state(), opts).helpNow[0]!;
    expect(vet.routes.filter((x) => x.open === "no").map((x) => x.route)).toEqual(["two-way", "g-league"]);
    expect(vet.best).toBe("standard");
    const partial = freeAgentLists([fa("p", 400, [400, 400, 400, 400, 400], { nbaGames: { games: 40, complete: false } })], state(), opts).helpNow[0]!;
    expect(partial.routes[0]!.text).toContain("check his career total is under 82");
    const late = freeAgentLists([fa("p", 400, [400, 400, 400, 400, 400])], state(), { ...opts, date: "2027-01-02" }).helpNow[0]!;
    expect(late.routes[0]).toMatchObject({ open: "no", text: "two-way: closed after Jan 1" });
    // Jan 1 is the last day to announce one (CBA Pg. 3; calendar.json): still a check that day (audit BUG-060).
    const lastDay = freeAgentLists([fa("p", 400, [400, 400, 400, 400, 400])], state(), { ...opts, date: "2027-01-01" }).helpNow[0]!;
    expect(lastDay.routes[0]).toMatchObject({ route: "two-way", open: "check" });
    expect(lastDay.routes[0]!.text).toContain("announce by Jan 1");
    const noClaims = freeAgentLists([fa("p", 400, [400, 400, 400, 400, 400])], state({ twoWay: { used: 3, max: 3 } }), { ...opts, gLeagueClaimsInSeason: false }).helpNow[0]!;
    expect(noClaims.routes.slice(0, 2).map((x) => x.open)).toEqual(["no", "no"]);
    const noCap = freeAgentLists([fa("p", 400, [400, 400, 400, 400, 400])], state({ cap: undefined }), opts);
    expect(noCap.helpNow[0]!.routes[2]!.text).toContain("FODS's cap figures not read yet");
    expect(noCap.feePerMillion).toBeUndefined();
  });

  it("drafts the post for the route Kyle picks", () => {
    const [p] = freeAgentLists([fa("Young Guard", 100, [100, 600, 1100, 1500, 1700], { nbaTeam: "MEM" })], state(), opts).stash;
    expect(draftSigningPost(p!, "Atlanta Hawks", "g-league")).toMatch(/^G-League claim: Atlanta Hawks bid \$1,000 on Young Guard\nYoung Guard \(MEM\), age 22/);
    expect(draftSigningPost(p!, "Atlanta Hawks", "two-way")).toContain("two-way contract ($1.50M year 1");
    expect(draftSigningPost(p!, "Atlanta Hawks", "standard")).toContain("Signing method declared as the CBA asks");
  });
});
