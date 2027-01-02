/**
 * Gwinnett's 2027 trade deadline plan (`mlb/deadline.ts`; docs/BASEBALL-DEADLINE.md): the deadline date (FODS's
 * calendar wins over the working date), the phases, the posture from the standings (buy within one luck-width of a
 * playoff spot, sell beyond two on every route late in the season, hold between, ties counted half, a table of ties
 * read as no race), the buy offers (a rental for prospects and salary that ends this year, the lineup better, never a
 * core player or a salary dump, under Kyle's ceiling) and the sell offers, the trade agent's sheet with the day's pitches
 * first, and the rules file itself.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { BaseballRosterPage, BaseballRosterPlayer, BaseballStandings, BaseballStandingsRow, ContractCell } from "../src/mlb/desk";
import {
  type Asset,
  type DeadlineConfig,
  type DeadlineInput,
  type MlbDynastyFile,
  buildDeadlinePlan,
  ceilingCardDate,
  coreOf,
  deadlineOf,
  deadlineSheetOffers,
  gamesBehind,
  parseDeadlineConfig,
  phaseOf,
  racesOf,
  withDeadlinePitches,
} from "../src/mlb/deadline";
import type { MlbValue, MlbValuesFile } from "../src/mlb/strength";
import { parseTradeSheet } from "../src/mlb/trade-agent";

const root = resolve(import.meta.dirname, "../../..");
const repoJson = (p: string) => JSON.parse(readFileSync(resolve(root, p), "utf8")) as unknown;
const ME = "Gwinnett Stripers";
const JAX = "Jacksonville Jumbo Shrimp";
const SYR = "Syracuse Mets";
const NL_EAST = ["Lehigh Valley IronPigs", SYR, JAX, ME, "Rochester Red Wings"];
const desk = { myTeam: { id: "gw-id", name: ME }, division: { name: "NL East", teams: NL_EAST } };
const realConfig = () => parseDeadlineConfig(repoJson("leagues/baseball/deadline-2027.json"), desk);
const at = (day: string) => new Date(`${day}T17:00:00Z`); // 9 or 10 AM Pacific

describe("the rules file", () => {
  it("parses, with the working dates, Kyle's $30M over the line and the realism floors", () => {
    const c = realConfig();
    expect(c.season).toBe(2027);
    expect(c.dates.deadline).toBe("2027-07-14");
    expect(c.dates.openingDay).toBe("2027-03-24");
    expect(c.money.taxLine + c.money.overMax).toBe(274_000_000);
    expect(c.money.pickPenaltyOver).toBe(40_000_000);
    expect(c.realism.noFutureDumps).toBe(true);
    expect(c.myTeam.name).toBe(ME);
    expect(() => parseDeadlineConfig(repoJson("leagues/baseball/deadline-2027.json"), {})).toThrow(/myTeam/);
  });

  it("the money line names Kyle's latest card on the ceiling, never the one it replaced", () => {
    expect(ceilingCardDate(realConfig().money.overMaxDecided)).toBe("Dec 16 2026");
    expect(ceilingCardDate("Kyle's card, Thu Dec 10 2026 8:32 PM PST")).toBe("Dec 10 2026");
    expect(ceilingCardDate(undefined)).toBeNull();
    const money = buildDeadlinePlan(input("2027-06-20", 200_000_000)).sections.find((x) => x.id === "money")!.lines.join(" ");
    expect(money).toMatch(/\+ \$30M: his card, Dec 16 2026\)/);
    expect(money).not.toMatch(/Dec 10/);
  });
});

describe("Kyle's kept players (audit B-14)", () => {
  const asset = (name: string, compete: number): Asset => ({ id: name, name, team: ME, par: 10, valueM: 5, prospectM: 0, dyn: [0, 0, compete, 0, 0, 0], age: 28, rental: false, yearsAfter: 1, salary: 1e6, minors: false, active: true, onForty: true, rights: false, counts: true });
  // Six players with a better compete reading than DL Hall: he is the seventh, outside the top six.
  const assets = [...["A", "B", "C", "D", "E", "F"].map((n, i) => asset(`Player ${n}`, 100 - i)), asset("DL Hall", 10)];

  it("joins the offseason plan's keep list to the core: DL Hall ranked seventh is still never sendable", () => {
    const withKeep = parseDeadlineConfig({ ...(repoJson("leagues/baseball/deadline-2027.json") as object), core: { ...realConfig().core, named: [], keep: undefined } }, desk, repoJson("leagues/baseball/offseason-2027.json"));
    expect(withKeep.core.named).toEqual([]);
    expect(withKeep.core.keep).toContain("DL Hall");
    expect(withKeep.core.topCompete).toBe(6);
    const core = coreOf(assets, withKeep, []);
    expect(core.get("DL Hall")).toMatch(/kept by Kyle/);
    expect(assets.filter((a) => !core.has(a.id))).toEqual([]);
    // Without the list he would be sendable: the gap the audit found.
    const without = coreOf(assets, { ...withKeep, core: { ...withKeep.core, keep: [] } }, []);
    expect(without.has("DL Hall")).toBe(false);
    // The offseason plan unread: no config, so no offers are built on a missing list.
    expect(() => parseDeadlineConfig(repoJson("leagues/baseball/deadline-2027.json"), desk, {})).toThrow(/offseason plan/);
    // The file as it stands: the list rides in beside the named core.
    expect(parseDeadlineConfig(repoJson("leagues/baseball/deadline-2027.json"), desk, repoJson("leagues/baseball/offseason-2027.json")).core.keep).toEqual(["DL Hall"]);
  });

  it("takes the offseason plan's pitcher roles: Nick Martinez counts as a starter only (Justin, Dec 29 2026, answer 4)", () => {
    const rules = repoJson("leagues/baseball/deadline-2027.json");
    const offseason = repoJson("leagues/baseball/offseason-2027.json") as { bidStrategy: Record<string, unknown> };
    expect(parseDeadlineConfig(rules, desk, offseason).pitcherRoles).toEqual([{ player: "Nick Martinez", role: "SP" }]);
    // No offseason plan given (the old preview): no roles, FODS's lists stand.
    expect(realConfig().pitcherRoles).toBeUndefined();
    // A role that is neither SP nor RP is a broken plan: it throws, never a guess.
    const bad = { ...offseason, bidStrategy: { ...offseason.bidStrategy, pitcherRoles: [{ player: "Nick Martinez", role: "SP/RP" }] } };
    expect(() => parseDeadlineConfig(rules, desk, bad)).toThrow(/offseason plan: bidStrategy\.pitcherRoles/);
  });
});

describe("the deadline and its phases", () => {
  const c = realConfig();
  it("takes FODS's calendar for the season over the working date", () => {
    expect(deadlineOf(c, undefined)).toMatchObject({ date: "2027-07-14", source: "plan" });
    const cal = [
      { year: 2026, dates: [{ date: "Wed, Jul 15", event: "Trade Deadline", when: "past" }] },
      { year: 2027, dates: [{ date: "Fri, Jul 30", event: "Trade Deadline", when: "in 225 days" }] },
    ];
    expect(deadlineOf(c, cal)).toMatchObject({ date: "2027-07-30", source: "fods" });
    expect(deadlineOf(c, [{ year: 2027, dates: [], empty: "No dates set for 2027 yet." }])).toMatchObject({ source: "plan" });
  });
  it("walks preview, early, scout, deal, last call, closed and over", () => {
    const d = "2027-07-14";
    expect(phaseOf("2026-12-16", c, d)).toBe("preview");
    expect(phaseOf("2027-04-10", c, d)).toBe("early");
    expect(phaseOf("2027-06-01", c, d)).toBe("scout");
    expect(phaseOf("2027-06-20", c, d)).toBe("deal");
    expect(phaseOf("2027-07-10", c, d)).toBe("lastCall");
    expect(phaseOf("2027-07-14", c, d)).toBe("lastCall");
    expect(phaseOf("2027-07-15", c, d)).toBe("closed");
    expect(phaseOf("2027-10-01", c, d)).toBe("over");
  });
});

/* ------------------------------------------------------------ the race ------------------------------------------------------------ */

const row = (team: string, league: string, division: string, w: number, l: number, t?: number): BaseballStandingsRow => ({ team, league, division, w, l, ...(t !== undefined ? { t } : {}) });
/** A National League of three divisions; Gwinnett's record and Jacksonville's set, the rest spread around .500. */
function standings(gw: [number, number], jax: [number, number], others = 0.5): BaseballStandings {
  const nl = "National League";
  const g = gw[0] + gw[1];
  const mid = (i: number) => {
    const w = Math.round(g * (others + (i % 5) * 0.01 - 0.02));
    return [w, g - w] as const;
  };
  const rows: BaseballStandingsRow[] = [row(ME, nl, "East", ...gw), row(JAX, nl, "East", ...jax), row(SYR, nl, "East", ...mid(1)), row("Lehigh Valley IronPigs", nl, "East", ...mid(2)), row("Rochester Red Wings", nl, "East", ...mid(3))];
  ["Central", "West"].forEach((div, k) => {
    for (let i = 0; i < 5; i++) rows.push(row(`${div} ${i}`, nl, div, ...mid(i + k)));
  });
  return { season: 2027, settled: 999, rows };
}

/** An American League where `team` trails far behind: a seller by the same rule. */
const american = (team: string, rec: [number, number]): BaseballStandingsRow[] => [
  row(team, "American League", "East", ...rec),
  ...["East", "Central", "West"].flatMap((div) => [0, 1, 2, 3].map((i) => row(`AL ${div} ${i}`, "American League", div, rec[0] + rec[1] - 40 - i, 40 + i))),
];

describe("the posture", () => {
  const c = realConfig();
  it("buys within one luck-width of the nearest way in", () => {
    const r = racesOf(standings([46, 39], [48, 37]), c).find((x) => x.team === ME)!;
    expect(r.left).toBe(77);
    expect(r.divGb).toBe(2);
    expect(r.posture).toBe("buy");
  });
  it("sells beyond two on every route with 75 or fewer games left, holds between", () => {
    const sell = racesOf(standings([30, 70], [65, 35]), c).find((x) => x.team === ME)!;
    expect(sell.left).toBe(62);
    expect(sell.posture).toBe("sell");
    // The same gap with 90 games left: too early to sell.
    const early = racesOf(standings([22, 50], [47, 25]), c).find((x) => x.team === ME)!;
    expect(early.left).toBe(90);
    expect(early.posture).toBe("hold");
  });
  it("holds before 50 games and counts a tie as half a win", () => {
    expect(racesOf(standings([20, 10], [10, 20]), c).find((x) => x.team === ME)!.posture).toBe("hold");
    expect(gamesBehind({ w: 50, l: 40, t: 4 }, { w: 52, l: 38, t: 0 })).toBe(2);
  });
});

/* ------------------------------------------------------------ the deals ------------------------------------------------------------ */

const REPL = { C: 1.7, "1B": 1.8, "2B": 1.9, SS: 1.9, "3B": 2.0, OF: 2.0, UT: 2.0, SP: 8.3, RP: 1.9 };
const H = (name: string, elig: string[], par: number, valueM: number): MlbValue => ({ name, elig: [...elig, "UT"], hit: [par + 150 * 2.0, 150], valueM });
const prospect = (name: string, valueM: number): MlbValue => ({ name, elig: [], prospect: { valueM, level: "AA", age: 21 } });
const P = (id: string, name: string, contract: Record<string, ContractCell>, status = "active"): BaseballRosterPlayer => ({ id, name, milb: status === "minors", positions: [], status, statusText: status, section: status, contract });
const team = (name: string, players: BaseballRosterPlayer[], payroll: number): BaseballRosterPage => ({
  team: name,
  teamId: `${name}-id`,
  counts: {},
  financials: { "Total Payroll": { "2027": payroll }, "Luxury Tax Limit": { "2027": 244_000_000 } },
  years: ["2027"],
  players,
  deadCap: [],
  sections: [],
});

/**
 * Gwinnett: a full lineup but a weak OF3 and a weak C, a core star, a long bad deal (a dump), a rental with salary that
 * ends this year, and three prospects. Norfolk rebuilds and has a rental outfielder; Iowa competes.
 */
function league(payroll: number) {
  const players: Record<string, MlbValue> = {
    "g-star": H("Gee Star", ["SS"], 160, 30),
    "g-1b": H("Gee First", ["1B"], 60, 11),
    "g-2b": H("Gee Second", ["2B"], 50, 9),
    "g-3b": H("Gee Third", ["3B"], 50, 9),
    "g-c": H("Gee Catcher", ["C"], 10, 2),
    "g-of1": H("Gee Out One", ["OF"], 60, 11),
    "g-of2": H("Gee Out Two", ["OF"], 55, 10),
    "g-of3": H("Gee Out Three", ["OF"], 5, 1),
    "g-ut": H("Gee Utility", ["1B", "3B"], 30, 5),
    "g-old": H("Gee Old Deal", ["OF"], 8, 1.5), // $25M to 2030: a dump
    "g-exp": H("Gee Expiring", ["2B"], 6, 1.1), // $13M, ends with 2027: salary back
    // The farm's top three are core; the next three can go.
    "g-p1": prospect("Gee Prospect One", 12),
    "g-p2": prospect("Gee Prospect Two", 10),
    "g-p3": prospect("Gee Prospect Three", 9),
    "g-p4": prospect("Gee Prospect Four", 8),
    "g-p5": prospect("Gee Prospect Five", 5),
    "g-p6": prospect("Gee Prospect Six", 4.5),
    "n-of": H("Nor Rental Bat", ["OF"], 90, 16),
    "n-kid": H("Nor Kid", ["SS"], 20, 4),
    "i-of": H("Iowa Bat", ["OF"], 40, 7),
    "i-p1": prospect("Iowa Prospect One", 8),
    "i-p2": prospect("Iowa Prospect Two", 6),
    "i-p3": prospect("Iowa Prospect Three", 5),
    "i-p4": prospect("Iowa Prospect Four", 4),
    "i-p5": prospect("Iowa Prospect Five", 3.5),
  };
  const values: MlbValuesFile = { season: 2027, modelDate: "2026-12-11", model: "test", sources: {}, replacement: REPL, players };
  const dyn = (age: number, s27: number, compete: number, retool: number, rebuild: number, talent: number) => [age, s27, compete, retool, rebuild, talent] as MlbDynastyFile["players"][string];
  const dynasty: MlbDynastyFile = {
    season: 2027,
    modelDate: "2026-12-11",
    model: "test",
    source: "test",
    pricePerPar: 177_858,
    weights: { compete: [1, 0.6, 0.35, 0.2, 0.1], retool: [0.7, 0.8, 0.7, 0.5, 0.3], rebuild: [0.3, 0.6, 0.9, 1, 0.8] },
    columns: [],
    players: {
      "g-star": dyn(25, 25, 60, 70, 75, 90),
      "g-1b": dyn(30, 5, 9, 10, 9, 25),
      "g-2b": dyn(31, 4, 6, 7, 6, 20),
      "g-3b": dyn(31, 4, 6, 7, 6, 20),
      "g-c": dyn(33, 1, 1, 1, 1, 3),
      "g-of1": dyn(30, 5, 9, 10, 9, 25),
      "g-of2": dyn(30, 5, 8, 9, 8, 24),
      "g-of3": dyn(34, 0.2, 0.2, 0.1, 0.06, 1),
      "g-ut": dyn(32, 2, 3, 3, 2, 8),
      "g-old": dyn(35, -18.75, -40, -30, -25, 5),
      "g-exp": dyn(34, -6, -6, -4.2, -1.8, 1),
      "n-of": dyn(31, 6, 6, 4.2, 1.8, 40),
      "n-kid": dyn(23, 3, 8, 12, 15, 14),
      "i-of": dyn(29, 2, 4, 5, 4, 15),
    },
  };
  const rosters = [
    team(
      ME,
      [
        P("g-star", "Gee Star", { "2027": 25_000_000, "2028": 25_000_000, "2029": 25_000_000 }),
        P("g-1b", "Gee First", { "2027": 6_000_000, "2028": 6_000_000 }),
        P("g-2b", "Gee Second", { "2027": 5_000_000, "2028": 5_000_000 }),
        P("g-3b", "Gee Third", { "2027": 5_000_000, "2028": 5_000_000 }),
        P("g-c", "Gee Catcher", { "2027": 1_000_000 }),
        P("g-of1", "Gee Out One", { "2027": 6_000_000, "2028": 6_000_000 }),
        P("g-of2", "Gee Out Two", { "2027": 5_000_000, "2028": 5_000_000 }),
        P("g-of3", "Gee Out Three", { "2027": 800_000 }),
        P("g-ut", "Gee Utility", { "2027": 3_000_000, "2028": 3_000_000 }),
        P("g-old", "Gee Old Deal", { "2027": 25_000_000, "2028": 25_000_000, "2029": 25_000_000, "2030": 25_000_000 }),
        P("g-exp", "Gee Expiring", { "2027": 13_000_000 }, "forty-minors"),
        ...["One", "Two", "Three", "Four", "Five", "Six"].map((n, i) => P(`g-p${i + 1}`, `Gee Prospect ${n}`, {}, "minors")),
      ],
      payroll,
    ),
    team("Norfolk Tides", [P("n-of", "Nor Rental Bat", { "2027": 12_000_000 }), P("n-kid", "Nor Kid", { "2027": "TC", "2028": "TC", "2029": "ARB1" })], 120_000_000),
    team("Iowa Cubs", [P("i-of", "Iowa Bat", { "2027": 4_000_000, "2028": 4_000_000 }), ...["One", "Two", "Three", "Four", "Five"].map((n, i) => P(`i-p${i + 1}`, `Iowa Prospect ${n}`, {}, "minors"))], 200_000_000),
  ];
  return { values, dynasty, rosters };
}

function input(day: string, payroll: number, extra: Partial<DeadlineInput> = {}, c: DeadlineConfig = realConfig()): DeadlineInput {
  const { values, dynasty, rosters } = league(payroll);
  return { now: at(day), config: c, values, dynasty, rosters: { readAt: "2027-06-13T16:00:00Z", teams: rosters }, directions: { "Norfolk Tides": "rebuild", "Iowa Cubs": "compete" }, ...extra };
}

describe("the pitcher roles", () => {
  it("counts a pitcher the league holds to SP only in a starter's slot on every lineup the plan reads", () => {
    // Gwinnett has six better starters and no relievers: a swingman FODS lists as RP,SP fills a relief slot until the
    // league holds him to SP, where the six fill every starter's slot ahead of him and he adds nothing.
    const withSwing = (c: DeadlineConfig) => {
      const i = input("2027-06-20", 200_000_000, {}, c);
      const swing: MlbValue = { name: "Gee Swing", elig: ["RP", "SP"], pitchPar: 30, valueM: 4 };
      const six = Object.fromEntries(Array.from({ length: 6 }, (_, k) => [`g-sp${k}`, { name: `Gee Starter ${k}`, elig: ["SP"], pitchPar: 80 - k, valueM: 10 } satisfies MlbValue]));
      const values = { ...i.values!, players: { ...i.values!.players, ...six, "g-swing": swing } };
      const teams = i.rosters!.teams.map((t) => (t.team === ME ? { ...t, players: [...t.players, ...Object.entries(six).map(([id, v]) => P(id, v.name, { "2027": 1_000_000, "2028": 1_000_000 })), P("g-swing", "Gee Swing", { "2027": 1_000_000, "2028": 1_000_000 })] } : t));
      return buildDeadlinePlan({ ...i, values, rosters: { ...i.rosters!, teams } });
    };
    const listed = withSwing(realConfig());
    const held = withSwing({ ...realConfig(), pitcherRoles: [{ player: "Gee Swing", role: "SP" }] });
    expect(listed.strength!.me - held.strength!.me).toBeCloseTo(30);
  });
});

describe("the buy offers", () => {
  it("buys the rebuilding team's rental for prospects, the lineup better, never the core or a dump, and says what the roster needs", () => {
    const p = buildDeadlinePlan(input("2027-06-20", 200_000_000));
    expect(p.phase).toBe("deal");
    expect(p.posture).toBe("hold"); // no standings read in season
    const o = p.buy.find((x) => x.get.some((g) => g.name === "Nor Rental Bat"));
    expect(o).toBeDefined();
    expect(o!.team).toBe("Norfolk Tides");
    expect(o!.get[0]!.rental).toBe(true);
    expect(o!.restPar).toBeGreaterThan(0);
    expect(o!.gwinnettGainM).toBeGreaterThanOrEqual(1);
    expect(o!.partnerGainM).toBeGreaterThanOrEqual(1);
    // The partner gets at least the realism floor's share of the talent it sends.
    expect(o!.partnerTalentRatio).toBeGreaterThanOrEqual(0.8);
    for (const g of o!.give) expect(["Gee Star", "Gee Old Deal"]).not.toContain(g.name);
    // Hold: nothing pitched.
    expect(p.pitch).toEqual([]);
    expect(p.core.map((x) => x.name)).toContain("Gee Star");
  });

  it("sends salary that ends this year back when the room is gone, and buys nothing that would pass the ceiling", () => {
    const tight = buildDeadlinePlan(input("2027-06-20", 273_900_000));
    for (const o of tight.buy) {
      expect(o.payrollAfter).toBeLessThanOrEqual(274_000_000);
      expect(o.give.some((g) => g.name === "Gee Expiring")).toBe(true);
    }
    expect(tight.turnedDown?.["buy: over the money ceiling"]).toBeGreaterThan(0);
  });

  it("a payroll FODS's page did not give is unknown, never $0: no room is claimed and no offer made (audit B-55)", () => {
    const i = input("2027-06-20", 200_000_000);
    const me = i.rosters!.teams.find((t) => t.team === ME)!;
    const unread: DeadlineInput = { ...i, rosters: { ...i.rosters!, teams: i.rosters!.teams.map((t) => (t === me ? { ...t, financials: { "Luxury Tax Limit": t.financials["Luxury Tax Limit"]! } } : t)) } };
    const p = buildDeadlinePlan(unread);
    expect(p.money).toMatchObject({ notRead: true, payroll: 0, room: 0, ceiling: 274_000_000 });
    expect(p.buy).toEqual([]);
    expect(p.sell).toEqual([]);
    expect(p.pitch).toEqual([]);
    expect(p.sections.find((x) => x.id === "money")!.lines.join(" ")).toMatch(/Payroll not read/);
    expect(JSON.stringify(p.sections)).not.toMatch(/\$274\.00M of room/);
    // The same day with the row read: offers again.
    expect(buildDeadlinePlan(i).buy.length).toBeGreaterThan(0);
  });

  it("pitches the buy list in the deal phase when the race says buy, and the push names the best one", () => {
    const nl = standings([46, 39], [48, 37]);
    const st: BaseballStandings = { ...nl, rows: [...nl.rows.map((r) => (r.team === "Central 0" ? { ...r, team: "Iowa Cubs" } : r)), ...american("Norfolk Tides", [30, 55])] };
    const desk = { readAt: "2027-06-20T16:00:00Z", missed: [], standings: st };
    const p = buildDeadlinePlan(input("2027-06-20", 200_000_000, { desk }));
    expect(p.posture).toBe("buy");
    expect(p.race?.divGb).toBe(2);
    expect(p.pitch.length).toBeGreaterThan(0);
    expect(p.pitch).toEqual(p.buy);
    expect(p.push?.title).toBe("Gwinnett deadline plan is on");
    // The next morning, the same plan: nothing new to push.
    const again = buildDeadlinePlan(input("2027-06-21", 200_000_000, { desk, previous: p }));
    expect(again.push).toBeUndefined();
  });

  it("reads a table of ties as no race (FODS's 2026 standings) and keeps Kyle's direction", () => {
    const ties: BaseballStandings = { season: 2027, settled: 900, rows: [row(ME, "National League", "East", 1, 0, 58), row(JAX, "National League", "East", 0, 1, 55)] };
    const p = buildDeadlinePlan(input("2027-06-20", 200_000_000, { desk: { readAt: "2027-06-20T16:00:00Z", missed: [], standings: ties } }));
    expect(p.posture).toBe("buy");
    expect(p.postureWhy).toMatch(/ties/);
    expect(p.race).toBeUndefined();
  });
});

describe("the sell offers", () => {
  it("sells a rental to a buyer for its young players when the race says sell", () => {
    const { values, dynasty, rosters } = league(200_000_000);
    // Gwinnett's rental outfielder now, and Iowa (a buyer) needing one.
    values.players["g-of3"] = H("Gee Out Three", ["OF"], 70, 12);
    dynasty.players["g-of3"] = [33, 11, 11, 7.7, 3.3, 40];
    const base = standings([30, 70], [65, 35]);
    const st: BaseballStandings = { ...base, rows: [...base.rows.map((r) => (r.team === "Central 0" ? { ...r, team: "Iowa Cubs", w: 62, l: 38 } : r)), ...american("Norfolk Tides", [40, 60])] };
    const p = buildDeadlinePlan({ ...input("2027-07-10", 200_000_000), values, dynasty, rosters: { readAt: "2027-07-04T16:00:00Z", teams: rosters }, desk: { readAt: "2027-07-10T16:00:00Z", missed: [], standings: st } });
    expect(p.posture).toBe("sell");
    const o = p.sell.find((x) => x.give.some((g) => g.name === "Gee Out Three"));
    expect(o?.team).toBe("Iowa Cubs");
    // The farm's top three stay with Iowa.
    for (const g of o!.get) expect(g.name).toMatch(/^Iowa Prospect (Four|Five)$/);
    expect(o!.restPar).toBeLessThan(0);
    expect(p.pitch).toEqual(p.sell);
  });
});

describe("the trade agent's sheet", () => {
  const sheet = parseTradeSheet({ version: 1, asOf: "2027-06-15", maxAgeDays: 21, offers: [{ key: "pkg:1", source: "package", kind: "get", team: "Durham Bulls", give: [{ name: "A" }], get: [{ name: "B" }], gwinnettGainM: 2, partnerGainM: 2, neutralBalanceM: 0, mayLookLopsided: false, salary2027M: 0, givesCore: [], priority: 1 }] });
  it("puts the day's pitches first, the finder's after while its sheet is fresh, and only the day's when it is stale", () => {
    const p = buildDeadlinePlan(input("2027-06-20", 200_000_000));
    const offers = p.buy.slice(0, 1);
    expect(offers).toHaveLength(1);
    const merged = withDeadlinePitches(sheet, offers, "2027-06-20");
    expect(merged.offers.map((o) => o.source)).toEqual(["deadline", "package"]);
    expect(merged.offers.map((o) => o.priority)).toEqual([1, 2]);
    expect(merged.asOf).toBe("2027-06-15");
    const stale = withDeadlinePitches(sheet, offers, "2027-07-20");
    expect(stale.offers.map((o) => o.source)).toEqual(["deadline"]);
    expect(stale.asOf).toBe("2027-07-20");
    expect(withDeadlinePitches(sheet, [], "2027-06-20")).toBe(sheet);
    // The deadline offers pass the agent's own sheet check.
    expect(() => parseTradeSheet({ ...sheet, offers: deadlineSheetOffers(offers) })).not.toThrow();
    expect(deadlineSheetOffers(offers)[0]!.partnerTalentRatio).toBe(offers[0]!.partnerTalentRatio);
  });
});

describe("the preview", () => {
  it("reads Gwinnett with the bid plan's primaries signed and their money, and buys from Kyle's direction", () => {
    const plan = [{ player: "Free Arm", fodsId: "fa-1", role: "primary", years: 2, aav: 15_000_000 }];
    const base = input("2026-12-16", 200_000_000, { plan, planTenders: 5_000_000 });
    base.values!.players["fa-1"] = { name: "Free Arm", elig: ["SP"], pitchPar: 100, valueM: 18 };
    const p = buildDeadlinePlan(base);
    expect(p.phase).toBe("preview");
    expect(p.posture).toBe("buy");
    expect(p.money.payroll).toBe(220_000_000);
    expect(p.money.fromPlan).toBe(true);
    expect(p.pitch).toEqual([]);
    expect(p.sections.map((s) => s.id)).toEqual(["when", "race", "money", "buy", "sell", "market", "core", "rules", "questions"]);
  });
});
