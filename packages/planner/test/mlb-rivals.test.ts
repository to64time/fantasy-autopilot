/**
 * The NL East rival tracker (`mlb/rivals.ts`; docs/BASEBALL-RIVALS.md): the free-agent pool (an expired contract is a
 * free agent, a rostered player never is), the tenders still ahead, a rival's best response inside its room, the race
 * after Gwinnett's bid plan with a rebuilding rival never counted as the threat, the counters (the contested players,
 * the threat without its first target, its bid ceiling, the trade agent's offers to division teams), the log's signings
 * and releases applied between roster reads, and the push only when something changed.
 */
import { describe, expect, it } from "vitest";
import type { BaseballActivity, BaseballDeskRead, BaseballRosterPage, BaseballRosterPlayer, ContractCell } from "../src/mlb/desk";
import { type RivalTracker, type RivalsConfig, bestResponse, buildRivalTracker, freeAgentPool, namedIn, parseRivalsConfig, rolloverName, teamEntries, tenderEstimate } from "../src/mlb/rivals";
import type { MlbValue, MlbValuesFile } from "../src/mlb/strength";

const REPL = { C: 1.7, "1B": 1.8, "2B": 1.9, SS: 1.9, "3B": 2.0, OF: 2.0, UT: 2.0, SP: 8.3, RP: 1.9 };
const H = (name: string, elig: string[], par: number, valueM?: number): MlbValue => ({ name, elig: [...elig, "UT"], hit: [par + 100 * 2.0, 100], ...(valueM !== undefined ? { valueM } : {}) });
const P = (name: string, role: "SP" | "RP", par: number, valueM?: number): MlbValue => ({ name, elig: [role], pitchPar: par, ...(valueM !== undefined ? { valueM } : {}) });

const values: MlbValuesFile = {
  season: 2027,
  modelDate: "2026-12-11",
  model: "test",
  sources: {},
  replacement: REPL,
  players: {
    // Gwinnett
    "g-1": H("Gee Short", ["SS"], 60, 10),
    "g-2": P("Gee Ace", "SP", 80, 15),
    "g-3": H("Gee Leaving", ["OF"], 70, 12), // contract ends: a free agent
    "g-4": H("Gee Control", ["C"], 20, 4), // TC
    // Jacksonville (competes)
    "j-1": H("Jay Slugger", ["1B"], 150, 30),
    "j-2": P("Jay Arm", "SP", 90, 18),
    "j-3": H("Jay Arb", ["OF"], 40, 10), // ARB3: 0.6 x $10M = $6M, kept
    "j-4": H("Jay Cheap Arb", ["3B"], 1, 0.5), // ARB1 worth $0.5M < the minimum: not kept
    // Syracuse (rebuilds), poor but rich
    "s-1": H("Sy Kid", ["2B"], 30, 3),
    // Elsewhere
    "o-1": H("Other Star", ["SS"], 120, 25),
    // Free agents with ids (nobody's)
    "f-1": H("Free Shortstop", ["SS"], 90, 20),
    "f-2": P("Free Starter", "SP", 100, 24),
    "f-3": H("Free Corner", ["3B"], 50, 8),
  },
  freeAgents: {
    "named outfielder": H("Named Outfielder", ["OF"], 60, 9),
    "carlos perez": H("Carlos Perez", ["OF"], 2, 0.3),
    "carlos perez sanchez": H("Carlos Perez Sanchez", ["2B"], 45, 7),
  },
};

const player = (id: string, name: string, contract: Record<string, ContractCell>, status = "active"): BaseballRosterPlayer => ({ id, name, milb: false, positions: [], status, statusText: status, section: status, contract });
const team = (name: string, players: BaseballRosterPlayer[], payroll: number, extra: Partial<BaseballRosterPage> = {}): BaseballRosterPage => ({
  team: name,
  teamId: `${name}-id`,
  counts: { "40-Man": { n: 30, max: 40 } },
  financials: { "Total Payroll": { "2027": payroll, "2028": payroll * 0.8 }, "Luxury Tax Limit": { "2027": 244_000_000 } },
  years: ["2027", "2028"],
  players,
  deadCap: [],
  sections: [],
  ...extra,
});

const ME = "Gwinnett Stripers";
const JAX = "Jacksonville Jumbo Shrimp";
const SYR = "Syracuse Mets";
const teams = (): BaseballRosterPage[] => [
  team(ME, [player("g-1", "Gee Short", { "2027": 5_000_000 }), player("g-2", "Gee Ace", { "2027": 20_000_000 }), player("g-3", "Gee Leaving", { "2027": "UFA" }), player("g-4", "Gee Control", { "2027": "TC" })], 220_000_000),
  team(JAX, [player("j-1", "Jay Slugger", { "2027": 20_000_000 }), player("j-2", "Jay Arm", { "2027": 15_000_000 }), player("j-3", "Jay Arb", { "2027": "ARB3" }), player("j-4", "Jay Cheap Arb", { "2027": "ARB1" })], 210_000_000, { owner: "Michael", counts: { "40-Man": { n: 39, max: 40 } } }),
  team(SYR, [player("s-1", "Sy Kid", { "2027": "TC" })], 50_000_000),
  team("Durham Bulls", [player("o-1", "Other Star", { "2027": 30_000_000 })], 150_000_000),
];

const config = (over: Partial<RivalsConfig> = {}): RivalsConfig => ({
  ...parseRivalsConfig({ directions: { [JAX]: { direction: "compete" }, [SYR]: { direction: "rebuild", source: "Slack" } } }, { myTeam: { id: `${ME}-id`, name: ME }, league: "AAA", division: { name: "NL East", teams: [JAX, ME, SYR] } }, { taxLine: 244_000_000, overMax: 20_000_000 }),
  minFreeAgentPar: 3,
  ...over,
});

const READ = "2026-12-13T16:43:00.000Z";
const rollover = (team: string, name: string): BaseballActivity => ({ at: "2026-12-12T10:25:00.000Z", type: "Dropped Player", league: "AAA", team, details: `${name} released to free agency at the 2027 season rollover (contract expired for 2027)` });
const desk = (extra: Partial<BaseballDeskRead> = {}): BaseballDeskRead => ({ readAt: "2026-12-16T16:43:00.000Z", activity: [rollover(ME, "Gee Leaving")], bids: [], tradeBlock: [], missed: [], ...extra });

const build = (over: Partial<Parameters<typeof buildRivalTracker>[0]> = {}) =>
  buildRivalTracker({ now: new Date("2026-12-16T19:00:00Z"), config: config(), values, rosters: { readAt: READ, teams: teams() }, desk: desk(), plan: [{ player: "Free Corner", role: "primary", years: 2, aav: 9_000_000 }], ...over });

describe("the free-agent pool", () => {
  it("has every valued player on no 2027 roster, an expired contract included, priced at the market's share", () => {
    const pool = freeAgentPool(values, teams(), { season: 2027, minPar: 3, marketFactor: 0.62, minSalary: 780_000, former: new Map([["gee leaving", ME]]) });
    const names = pool.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(["Free Shortstop", "Free Starter", "Free Corner", "Gee Leaving", "Named Outfielder", "Carlos Perez Sanchez"]));
    expect(names).not.toContain("Other Star");
    expect(names).not.toContain("Carlos Perez"); // under the 3-PAR floor
    const fs = pool.find((f) => f.name === "Free Shortstop")!;
    expect(fs.price).toBeCloseTo(0.62 * 20e6);
    expect(pool.find((f) => f.name === "Gee Leaving")!.former).toBe(ME);
  });

  it("drops a player signed in the log since the roster read, and one a roster holds by name", () => {
    const withNamed = [...teams(), team("Iowa Cubs", [player("zz-new", "Named Outfielder", { "2027": 1_000_000 })], 1)];
    const pool = freeAgentPool(values, withNamed, { season: 2027, minPar: 3, marketFactor: 0.62, minSalary: 780_000, signedSince: new Set(["free starter"]) });
    expect(pool.map((f) => f.name)).not.toContain("Named Outfielder");
    expect(pool.map((f) => f.name)).not.toContain("Free Starter");
  });
});

describe("the tenders ahead", () => {
  it("counts team control at the minimum and arbitration at the model's share when the player is worth it", () => {
    const jax = teams().find((t) => t.team === JAX)!;
    const t = tenderEstimate(jax, values, 2027, config());
    expect(t).toEqual({ tc: 0, arb: 1, cost: 6_000_000 });
    const me = tenderEstimate(teams().find((x) => x.team === ME)!, values, 2027, config());
    expect(me).toEqual({ tc: 1, arb: 0, cost: 780_000 });
  });
});

describe("a rival's best response", () => {
  it("signs the biggest gains it can afford and re-prices after each", () => {
    const jax = teams().find((t) => t.team === JAX)!;
    const entries = teamEntries(jax, values, 2027);
    const pool = freeAgentPool(values, teams(), { season: 2027, minPar: 3, marketFactor: 0.62, minSalary: 780_000 });
    const r = bestResponse(entries, pool, 28_000_000, 6, REPL);
    expect(r.spent).toBeLessThanOrEqual(28_000_000);
    expect(new Set(r.signings.map((s) => s.name)).size).toBe(r.signings.length);
    // At least as good as the best single signing it can afford.
    const single = Math.max(...pool.filter((f) => f.price <= 28_000_000).map((f) => bestResponse(entries, [f], 28_000_000, 1, REPL).total));
    expect(r.total).toBeGreaterThanOrEqual(single);
    // A second outfielder is priced against the lineup with the first in it.
    const two = bestResponse(entries, pool.filter((f) => ["Named Outfielder", "Gee Leaving"].includes(f.name)), 100e6, 2, REPL);
    expect(two.signings[1]!.gain).toBeLessThanOrEqual(two.signings[0]!.gain);
    expect(r.total).toBeCloseTo(r.start + r.signings.reduce((s, x) => s + x.gain, 0));
    const broke = bestResponse(entries, pool, 0, 6, REPL);
    expect(broke.signings).toEqual([]);
    expect(broke.total).toBe(broke.start);
  });
});

describe("the tracker", () => {
  it("ranks the division, adds the bid plan and measures it against the competing rival, not the rebuilding one", () => {
    const t = build();
    expect(t.teams.map((d) => d.team)).toEqual([JAX, ME, SYR]);
    expect(t.race!.leader).toBe(JAX);
    expect(t.race!.myPos).toBe(2);
    const me = t.teams.find((d) => d.me)!;
    const jax = t.teams.find((d) => d.team === JAX)!;
    expect(t.race!.gap).toBeCloseTo(jax.strength.total - me.strength.total);
    expect(t.race!.plan!.adds.map((a) => a.name)).toEqual(["Free Corner"]);
    expect(t.race!.plan!.total).toBeGreaterThan(me.strength.total);
    // Syracuse could buy more (its room is far bigger), but it is rebuilding: Jacksonville is the threat.
    const syr = t.teams.find((d) => d.team === SYR)!;
    expect(syr.reach!.total).toBeGreaterThan(syr.strength.total);
    expect(t.race!.threat!.team).toBe(JAX);
    expect(t.race!.margin).toBeCloseTo(t.race!.plan!.total - jax.reach!.total);
    // Jacksonville: $244M − $210M payroll − the $6M arbitration tender = $28M to spend.
    expect(jax.money.roomAfterTenders).toBe(28_000_000);
    expect(jax.reach!.budget).toBe(28_000_000);
    expect(jax.bidCeiling!.find((b) => b.years === 1)!.points).toBeCloseTo(56);
    expect(jax.bidCeiling!.find((b) => b.years === 5)!.points).toBeCloseTo(168);
    // Gwinnett's money: the line plus $20M, less the payroll and the tenders.
    expect(me.money.ceiling).toBe(264_000_000);
    expect(me.money.toCeiling).toBe(264_000_000 - 220_000_000 - 780_000);
    expect(me.lost).toEqual([{ name: "Gee Leaving", par: 70 }]);
  });

  it("lists the free agents worth the most to both, and what the threat can do without its first target", () => {
    const t = build();
    expect(t.contested.length).toBeGreaterThan(0);
    expect(t.contested[0]!.rival).toBe(JAX);
    expect(t.contested.every((c) => c.gainMe >= 1 && c.gainRival >= 1)).toBe(true);
    const sorted = [...t.contested].sort((a, b) => b.swing - a.swing);
    expect(t.contested).toEqual(sorted);
    expect(t.contested.find((c) => c.name === "Free Corner")?.inPlan ?? true).toBe(true);
    const first = t.teams.find((d) => d.team === JAX)!.reach!.signings[0]!;
    expect(t.race!.without!.player).toBe(first.name);
    expect(t.race!.without!.signings.map((s) => s.name)).not.toContain(first.name);
    const counters = t.sections.find((s) => s.id === "counters")!.lines.join("\n");
    expect(counters).toContain(`Without ${first.name}`);
    expect(counters).toContain("1 open 40-man spot");
  });

  it("checks the trade agent's offers to division teams: a gift to the competing rival is held, one to a rebuilding team is safe", () => {
    const offers = [
      { key: "jax", team: JAX, give: [{ name: "Gee Short", fodsId: "g-1" }], get: [], lineupPar2027: -60 },
      { key: "syr", team: SYR, give: [{ name: "Gee Short", fodsId: "g-1" }], get: [], lineupPar2027: -60 },
    ];
    const t = build({ offers });
    expect(t.guard.find((g) => g.key === "jax")!.threat).toBe(true);
    expect(t.guard.find((g) => g.key === "syr")!.threat).toBe(false);
    expect(t.guard.find((g) => g.key === "syr")!.rivalGain).toBeGreaterThan(0);
    const counters = t.sections.find((s) => s.id === "counters")!.lines.join("\n");
    expect(counters).toContain("Hold this trade pitch: Jacksonville Jumbo Shrimp");
    expect(counters).toContain("safe for the race");
  });

  it("applies a rival's signing and release from the log after its roster read, and takes the signing out of the pool", () => {
    const activity = [
      rollover(ME, "Gee Leaving"),
      { at: "2026-12-15T02:00:00.000Z", type: "Free Agent Signing", league: "AAA", team: JAX, details: "Jacksonville Jumbo Shrimp signed Free Shortstop (3 years, $15,000,000)" },
      { at: "2026-12-15T03:00:00.000Z", type: "Dropped Player", league: "AAA", team: JAX, details: "Jay Arm released to free agency" },
    ];
    const before = build();
    const t = build({ desk: desk({ activity }), previous: before });
    const jax = t.teams.find((d) => d.team === JAX)!;
    expect(jax.applied).toEqual(["Free Shortstop in (Dec 14)", "Jay Arm out (Dec 14)"]);
    expect(t.contested.map((c) => c.name)).not.toContain("Free Shortstop");
    expect(t.moves.map((m) => m.player)).toEqual(["Free Shortstop", "Jay Arm"]);
    expect(t.matters.some((m) => m.startsWith(`${JAX}: `))).toBe(true);
    expect(t.push!.title).toMatch(/^NL East rivals: \d+ changes?$/);
  });

  it("pushes a rival leading the bidding on a planned player, and nothing when nothing changed", () => {
    const first = build();
    expect(first.push!.title).toBe("NL East rival tracker is on");
    const quiet = build({ previous: first });
    expect(quiet.matters).toEqual([]);
    expect(quiet.push).toBeUndefined();
    const bids = [{ cells: { Player: "Free Corner", "High Bidder": JAX, "Bid Points": "20.00", Years: "2", AAV: "$5,555,556" } }];
    const t = build({ desk: desk({ bids }), previous: quiet as RivalTracker });
    expect(t.teams.find((d) => d.team === JAX)!.bids[0]).toMatchObject({ player: "Free Corner", points: 20, years: 2 });
    expect(t.matters.join("\n")).toContain("Jacksonville Jumbo Shrimp leads the bidding on Free Corner (in your plan)");
  });

  it("says so when it has no values or no rosters", () => {
    const { values: _v, ...rest } = { values };
    void _v;
    const t = buildRivalTracker({ now: new Date(), config: config(), ...rest, values: undefined, rosters: { readAt: READ, teams: teams() } });
    expect(t.sections[0]!.lines[0]).toContain("No rival read today");
    expect(t.push).toBeUndefined();
  });
});

describe("reading the log", () => {
  it("names the rollover's player and the longest known name in a line", () => {
    expect(rolloverName({ details: "J.P. Crawford released to free agency at the 2027 season rollover (contract expired for 2027)" })).toBe("J.P. Crawford");
    const index = new Map(Object.entries(values.freeAgents!));
    expect(namedIn("Reno signed Carlos Perez Sanchez to a 1-year deal", index).map((v) => v.name)).toEqual(["Carlos Perez Sanchez"]);
    expect(namedIn("Reno signed Carlos Perez and Named Outfielder", index).map((v) => v.name).sort()).toEqual(["Carlos Perez", "Named Outfielder"]);
  });

  it("needs the desk's team and division, and keeps the defaults otherwise", () => {
    expect(() => parseRivalsConfig({}, {})).toThrow(/myTeam/);
    const desk = { myTeam: { id: "x", name: ME }, division: { name: "NL East", teams: [ME] } };
    const c = parseRivalsConfig({ marketFactor: 1, taxLine: 244_000_000, myOverMax: 20_000_000 }, desk);
    expect(c.marketFactor).toBe(1);
    expect(c.multipliers["5"]).toBe(1.2);
    expect(c.myOverMax).toBe(20_000_000);
  });

  it("takes the tax line and the allowance from the one source over the file's copy, and has no default for either (audit H-14)", () => {
    const desk = { myTeam: { id: "x", name: ME }, division: { name: "NL East", teams: [ME] } };
    const fromSource = parseRivalsConfig({ taxLine: 1, myOverMax: 2 }, desk, { taxLine: 250_000_000, overMax: 10_000_000 });
    expect([fromSource.taxLine, fromSource.myOverMax]).toEqual([250_000_000, 10_000_000]);
    const fromCopy = parseRivalsConfig({ taxLine: 244_000_000, myOverMax: 0 }, desk);
    expect([fromCopy.taxLine, fromCopy.myOverMax]).toEqual([244_000_000, 0]);
    expect(() => parseRivalsConfig({ myOverMax: 20_000_000 }, desk)).toThrow(/needs the tax line/);
    expect(() => parseRivalsConfig({ taxLine: 244_000_000 }, desk)).toThrow(/needs Kyle's allowance/);
    expect(() => parseRivalsConfig({ taxLine: "244", myOverMax: 20_000_000 }, desk)).toThrow(/needs the tax line/);
  });
});
