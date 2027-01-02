/**
 * Gwinnett's Rule V draft plan (`mlb/rule5.ts`; docs/BASEBALL-RULE5.md): the rules file and its sources, FODS's
 * eligible list read whatever its layout, the R5 marks before the list, who Gwinnett could lose and who to protect
 * against the 40-man spots and the money, the best players to take under the hold rule and without it, and what is
 * pushed.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { BaseballDeskRead, BaseballPageState, BaseballRosterPage, BaseballRosterPlayer, ContractCell } from "../src/mlb/desk";
import type { MlbValue, MlbValuesFile } from "../src/mlb/strength";
import { RULE5_ELIGIBLE_WINDOW, RULE5_ROOM_WINDOW, type Rule5Config, type Rule5Input, buildRule5Plan, parseRule5Config, r5Year, readEligibleList, roomOf, rule5Dates } from "../src/mlb/rule5";

const root = resolve(import.meta.dirname, "../../..");
const repoJson = (p: string) => JSON.parse(readFileSync(resolve(root, p), "utf8")) as Record<string, unknown>;
const config = (): Rule5Config => parseRule5Config(repoJson("leagues/baseball/rule5.json"), repoJson("leagues/baseball/desk.json"), repoJson("leagues/baseball/offseason-2027.json"));
const NOW = new Date("2027-01-02T17:00:00Z"); // Sat Jan 2 2027, 9 AM PST
const ME = "Gwinnett Stripers";

const pl = (id: string, name: string, status: "active" | "forty-minors" | "minors", contract: Record<string, ContractCell> = {}, positions = ["OF"]): BaseballRosterPlayer => ({
  id,
  name,
  milb: status === "minors",
  positions,
  status,
  statusText: status,
  section: status,
  contract,
});

const hitter = (name: string, pts: number, g: number, elig = ["OF", "UT"], valueM = 0, prospectM?: number): MlbValue => ({ name, elig, hit: [pts, g], valueM, ...(prospectM ? { prospect: { valueM: prospectM, level: "AA", age: 22 } } : {}) });
const prospect = (name: string, valueM: number): MlbValue => ({ name, elig: [], prospect: { valueM, level: "A", org: "ATL", age: 20 } });

function values(extra: Record<string, MlbValue> = {}): MlbValuesFile {
  return {
    season: 2027,
    modelDate: "2026-12-24",
    model: "test",
    sources: {},
    replacement: { C: 1.5, SS: 1.7, "2B": 1.9, "3B": 1.75, "1B": 1.9, OF: 1.7, UT: 2.0, SP: 7, RP: 1.6 },
    players: {
      // Gwinnett's 2027 outfield: two bats, the third OF slot open, so a real bat adds points.
      g1: hitter("Gwinnett Bat One", 500, 150),
      g2: hitter("Gwinnett Bat Two", 450, 150),
      // Gwinnett's minor leaguers.
      m1: prospect("Top Kid", 24),
      m2: prospect("Middle Kid", 1.2),
      m3: prospect("Low Kid", 0.2),
      m4: prospect("Unmarked Kid", 12),
      m5: prospect("Later Kid", 29),
      sp: hitter("Lucas Spence", 117, 53, ["OF", "UT"], 4.3, 12.5),
      // Other teams' minor leaguers.
      o1: hitter("Ready Bat", 420, 140, ["OF", "UT"], 3.0, 3.5),
      o2: prospect("Far Kid", 9),
      o3: prospect("Small Kid", 0.5),
      ...extra,
    },
  };
}

function gwinnett(players: BaseballRosterPlayer[] = []): BaseballRosterPage {
  return {
    team: ME,
    counts: { "40-Man": { n: 35, max: 40 } },
    financials: {},
    years: ["2027"],
    deadCap: [],
    sections: [],
    players: [
      pl("g1", "Gwinnett Bat One", "active", { "2027": 5_000_000 }),
      pl("g2", "Gwinnett Bat Two", "active", { "2027": 5_000_000 }),
      pl("nt", "Non Tender", "forty-minors", { "2027": "TC" }),
      pl("m1", "Top Kid", "minors", { "2026": "R5" }),
      pl("m2", "Middle Kid", "minors", { "2026": "R5" }),
      pl("m3", "Low Kid", "minors", { "2026": "R5" }),
      pl("m4", "Unmarked Kid", "minors"),
      pl("m5", "Later Kid", "minors", { "2027": "R5" }),
      pl("sp", "Lucas Spence", "minors"),
      ...players,
    ],
  };
}

const other = (team: string, players: BaseballRosterPlayer[]): BaseballRosterPage & { teamId: string } => ({ team, teamId: team, counts: {}, financials: {}, years: [], deadCap: [], sections: [], players });

const state = (text: string, tables: BaseballPageState["tables"] = []): BaseballPageState => ({ title: text.split(".")[0]!, text, tables });

function desk(windows: Record<string, BaseballPageState> = {}, players?: BaseballRosterPlayer[]): BaseballDeskRead {
  return {
    readAt: "2027-01-02T16:42:00Z",
    missed: [],
    myTeam: gwinnett(players),
    calendars: [{ year: 2027, dates: [{ date: "Fri, Jan 15", event: "40 Man Roster Locks (Rule V)", when: "in 13 days" }, { date: "Fri, Jan 15", event: "Rule V Draft", when: "in 13 days" }] }],
    windows: { [RULE5_ROOM_WINDOW]: state("Rule V Draft — AAA 2027 The Rule V draft room is closed. The commissioner opens it when the draft is ready."), ...windows },
  };
}

function input(over: Partial<Rule5Input> = {}, c: Rule5Config = config()): Rule5Input {
  return {
    now: NOW,
    config: c,
    desk: desk(),
    rosters: { readAt: "2026-12-27T19:42:00Z", teams: [other("Durham Bulls", [pl("o1", "Ready Bat", "minors", { "2026": "R5" }), pl("o2", "Far Kid", "minors", { "2026": "R5" }), pl("o3", "Small Kid", "minors", { "2026": "R5" })])] },
    values: values(),
    bids: [{ player: "New Signing", role: "primary" }, { player: "Backup Bid", role: "backup" }],
    leaving: ["Non Tender", "Not On Forty"],
    money: { payroll: 273_323_000, ceiling: 274_000_000, room: 677_000 },
    ...over,
  };
}

describe("the rules file", () => {
  it("parses, every rule cites a source it lists, and Justin's no-protection word stands", () => {
    const c = config();
    expect(c.myTeam.name).toBe(ME);
    expect(c.teams).toHaveLength(30);
    expect(c.protectOpen).toMatchObject({ value: false, status: "commissioner" });
    expect(c.rules.protect).toMatchObject({ value: "forty-man", status: "fods", source: "fods-rule5-list" });
    expect(c.rules.hold.value).toBe("active-all-season");
    expect(c.rules.spotCost.value).toBe(780_000);
    expect(c.pitcherRoles?.map((r) => r.player)).toEqual(["Nick Martinez"]);
    for (const r of Object.values(c.rules)) expect(Object.keys(c.sources)).toContain(r.source);
  });

  it("refuses a rule citing a source it does not list", () => {
    const raw = repoJson("leagues/baseball/rule5.json") as { rules: Record<string, { source: string }> };
    raw.rules.hold!.source = "nowhere";
    expect(() => parseRule5Config(raw, repoJson("leagues/baseball/desk.json"))).toThrow(/hold cites nowhere/);
  });
});

describe("FODS's pages", () => {
  const teams = ["Durham Bulls", ME];
  it("reads the eligible list's rows by a team column or by a cell naming a league team", () => {
    const l = readEligibleList(
      state("Rule V Eligible — AAA 2027", [
        { headers: ["Player", "Pos", "Team"], rows: [{ cells: { Player: "Ready Bat", Pos: "OF", Team: "Durham Bulls" }, playerId: "o1" }, { cells: { Player: "Top Kid", Pos: "OF", Team: ME }, playerId: "m1" }] },
        { headers: ["Name", "Org"], rows: [{ cells: { Name: "Loose Row", Org: "CLE" } }] },
      ]),
      teams,
    );
    expect(l.read).toBe(true);
    expect(l.entries.map((e) => [e.name, e.team ?? null, e.playerId ?? null])).toEqual([["Ready Bat", "Durham Bulls", "o1"], ["Top Kid", ME, "m1"], ["Loose Row", null, null]]);
  });

  it("reads a list with no table only when its words say no one is eligible", () => {
    expect(readEligibleList(state("Rule V Eligible. No eligible players."), teams)).toEqual({ read: true, entries: [] });
    expect(readEligibleList(state("Rule V Eligible. Loading"), teams).read).toBe(false);
    expect(readEligibleList(undefined, teams).why).toMatch(/not read/);
  });

  it("reads the room, the calendar's Rule V dates and the R5 marks", () => {
    expect(roomOf(state("The Rule V draft room is closed.")).status).toBe("closed");
    expect(roomOf(undefined).status).toBe("unknown");
    const c = config();
    expect(rule5Dates(c, desk().calendars)).toEqual({ lock: "2027-01-15", draft: "2027-01-15", from: "fods" });
    expect(rule5Dates(c, [])).toEqual({ lock: "2027-01-15", draft: "2027-01-15", from: "file" });
    expect(r5Year(pl("x", "X", "minors", { "2029": "R5", "2028": "R5" }))).toBe(2028);
    expect(r5Year(pl("x", "X", "minors", { "2027": "TC" }))).toBeUndefined();
  });
});

describe("the plan", () => {
  it("before the list: the marks decide, an unmarked prospect of worth is a check, and Spence is already planned", () => {
    const p = buildRule5Plan(input());
    expect(p.eligibleFrom).toBe("marks");
    expect(p.dates).toMatchObject({ lock: "2027-01-15", from: "fods", daysLeft: 13 });
    const by = new Map(p.exposed.map((e) => [e.name, e]));
    expect(by.get("Top Kid")).toMatchObject({ call: "protect", risk: "high", rank: 1 });
    expect(by.get("Middle Kid")!.call).toBe("consider");
    expect(by.get("Low Kid")!.call).toBe("leave");
    expect(by.get("Unmarked Kid")!.call).toBe("check");
    expect(by.get("Later Kid")).toBeUndefined(); // Rule V year 2027: not in this draft
    expect(by.get("Lucas Spence")!.call).toBe("check"); // no mark, not known yet
    expect(p.protect).toEqual(["Top Kid"]);
    // 35 now, the one non-tender on the 40-man leaves, one primary joins, Spence is added by the spring plan.
    expect(p.forty).toMatchObject({ now: 35, openingDay: 36, leaving: ["Non Tender"], signing: ["New Signing"], plannedAdds: ["Lucas Spence"], free: 3 });
    const lose = p.sections.find((s) => s.id === "lose")!.lines.join("\n");
    expect(lose).toContain("Safe this year by FODS's marks (a Rule V year of 2027 or later is not in this draft): Later Kid (2027)");
    expect(lose).toContain("Not known until FODS's list is read");
  });

  it("the money: a $780K spot past $677K of room says the ceiling goes", () => {
    const p = buildRule5Plan(input());
    expect(p.money).toMatchObject({ room: 677_000, spotCost: 780_000, fits: 0 });
    expect(p.sections.find((s) => s.id === "protect")!.lines.join("\n")).toContain("goes past the ceiling unless a bid lands under its top");
  });

  it("with FODS's list: the list decides, a marked player off it is not eligible, a listed Spence costs no spot", () => {
    const list = state("Rule V Eligible — AAA 2027", [
      {
        headers: ["Player", "Team"],
        rows: [
          { cells: { Player: "Top Kid", Team: ME }, playerId: "m1" },
          { cells: { Player: "Lucas Spence", Team: ME }, playerId: "sp" },
          { cells: { Player: "Ready Bat", Team: "Durham Bulls" }, playerId: "o1" },
          { cells: { Player: "Far Kid", Team: "Durham Bulls" }, playerId: "o2" },
          { cells: { Player: "Unrostered Arm", Team: "Durham Bulls" }, playerId: "x9" },
        ],
      },
    ]);
    const p = buildRule5Plan(input({ desk: desk({ [RULE5_ELIGIBLE_WINDOW]: list }), values: values({ x9: { name: "Unrostered Arm", elig: ["RP"], pitchPar: 30, valueM: 2.5 } }) }));
    expect(p.eligibleFrom).toBe("list");
    expect(p.eligibleCount).toBe(5);
    const by = new Map(p.exposed.map((e) => [e.name, e]));
    expect(by.get("Middle Kid")).toBeUndefined(); // marked, but not on FODS's list
    expect(by.get("Lucas Spence")).toMatchObject({ call: "protect", planned: true });
    expect(p.protect).toEqual(["Top Kid", "Lucas Spence"]);
    // The listed arm the Sunday rosters do not hold is valued by his FODS id.
    expect(p.targets.find((t) => t.name === "Unrostered Arm")!.worthM).toBe(2.5);
  });

  it("the best picks: under the hold rule a bat who starts fits and a far-off prospect under the protect line does not; with no hold rule he does", () => {
    const p = buildRule5Plan(input());
    const by = new Map(p.targets.map((t) => [t.name, t]));
    expect(by.get("Ready Bat")!.gain).toBeGreaterThan(0);
    expect(by.get("Ready Bat")!.fits).toBe(true);
    // Far Kid: worth $9M, well past the protect line, fits even sitting all season.
    expect(by.get("Far Kid")!.fits).toBe(true);
    expect(by.get("Small Kid")!.fits).toBe(false);
    const c = config();
    const noHold = buildRule5Plan(input({}, { ...c, rules: { ...c.rules, hold: { ...c.rules.hold, value: "none" } } }));
    expect(noHold.noHoldTargets).toBeUndefined();
    expect(noHold.targets.find((t) => t.name === "Far Kid")!.fits).toBe(true);
    // Gwinnett picks 24th: the best few of the other teams' eligible players are likely gone before it.
    expect(by.get("Far Kid")!.likelyThere).toBe(false);
  });

  it("a protected list in place of the 40-man: its size limits the protections, not the spots", () => {
    const c = config();
    const p = buildRule5Plan(input({}, { ...c, rules: { ...c.rules, protect: { ...c.rules.protect, value: { list: 0 }, status: "commissioner" } } }));
    expect(p.forty.protectList).toBe(0);
    expect(p.exposed.find((e) => e.name === "Top Kid")!.overSpots).toBe(true);
    expect(p.protect).toEqual([]);
  });

  it("pushes a summary the first morning, then only what changed", () => {
    const first = buildRule5Plan(input());
    expect(first.push!.title).toBe("Gwinnett: Rule V plan");
    expect(first.push!.body).toContain("Lock and draft Fri, Jan 15: protect Top Kid (not yet: Justin said don't protect yet).");
    expect(first.push!.body).toContain("Of the 8 rules, 6 wait on Justin: 4 follow MLB's for now, 2 are not known.");
    // Top Kid's protection costs a spot past the room: the push says the ceiling goes.
    expect(first.push!.body).toContain("Each protection or pick costs about $780K against $677K of room: past your $274M ceiling unless a bid lands under its top.");
    const same = buildRule5Plan(input({ previous: first, now: new Date("2027-01-03T17:00:00Z") }));
    expect(same.matters).toEqual([]);
    expect(same.push).toBeUndefined();
    const c = config();
    const posted = buildRule5Plan(input({ previous: first }, { ...c, protectOpen: { ...c.protectOpen, value: true }, rules: { ...c.rules, hold: { ...c.rules.hold, value: "none", status: "commissioner", text: "No hold." } } }));
    expect(posted.matters.join("\n")).toContain("Rules changed: After a pick (Justin)");
    expect(posted.matters.join("\n")).toContain("Protection is open: protect Top Kid on FODS before Fri, Jan 15.");
  });

  it("guesses the other owners' protections from their open 40-man spots before ranking and picking", () => {
    // Durham at 38/40 keeps one spot open and protects its best (Far Kid, $9M); Ready Bat stays exposed.
    const durham = { ...other("Durham Bulls", [pl("o1", "Ready Bat", "minors", { "2026": "R5" }), pl("o2", "Far Kid", "minors", { "2026": "R5" }), pl("o3", "Small Kid", "minors", { "2026": "R5" })]), counts: { "40-Man": { n: 38, max: 40 } } };
    const p = buildRule5Plan(input({ rosters: { readAt: "2026-12-27T19:42:00Z", teams: [durham] } }));
    expect(p.owners).toEqual({ protectedCount: 1, pool: 5, teams: 1, best: ["Far Kid (Durham Bulls)"] });
    expect(p.targets.map((t) => t.name)).not.toContain("Far Kid");
    expect(p.exposed.find((e) => e.name === "Top Kid")).toMatchObject({ poolRank: 1, call: "protect" });
    const lose = p.sections.find((x) => x.id === "lose")!.lines.join("\n");
    expect(lose).toContain("That takes 1 of the 6 off the board and leaves 5");
    expect(lose).toContain("1st of the 5 likely left once the other owners protect");
    expect(p.sections.find((x) => x.id === "take")!.lines.join("\n")).toContain("Left out as likely protected by their owners: Far Kid (Durham Bulls).");
    // Switched off, every eligible player counts.
    const c = config();
    const off = buildRule5Plan(input({ rosters: { readAt: "2026-12-27T19:42:00Z", teams: [durham] } }, { ...c, settings: { ...c.settings, othersProtect: false } }));
    expect(off.owners).toBeUndefined();
    expect(off.targets.map((t) => t.name)).toContain("Far Kid");
  });

  it("reads FODS's real list layout: the R5 badge off the name, the Rule V year, a renamed team kept as FODS shows it", () => {
    const real = state("Rule V Eligible — AAA Every owned minor leaguer (not on a 26-man or 40-man) whose Rule V year is 2027 or earlier. 554 eligible players.", [
      {
        headers: ["Player", "Pos", "MLB", "FV", "Fantasy Team", "Rule V Year"],
        rows: [
          { cells: { Player: "Top Kid R5", Pos: "OF", MLB: "ATL", FV: "—", "Fantasy Team": ME, "Rule V Year": "2025" }, playerId: "m1" },
          { cells: { Player: "Far Kid R5", Pos: "OF", MLB: "ARI", FV: "40+", "Fantasy Team": "Scranton-Wilkes Barre Highlanders", "Rule V Year": "2026" }, playerId: "o2" },
        ],
      },
    ]);
    const l = readEligibleList(real, [ME, "Durham Bulls"]);
    expect(l.entries.map((e) => [e.name, e.team, e.year, e.playerId])).toEqual([
      ["Top Kid", ME, 2025, "m1"],
      ["Far Kid", "Scranton-Wilkes Barre Highlanders", 2026, "o2"],
    ]);
    const p = buildRule5Plan(input({ desk: desk({ [RULE5_ELIGIBLE_WINDOW]: real }), rosters: undefined }));
    expect(p.exposed.find((e) => e.name === "Top Kid")).toMatchObject({ since: 2025, call: "protect" });
    expect(p.targets.find((t) => t.name === "Far Kid")?.team).toBe("Scranton-Wilkes Barre Highlanders");
  });

  it("tells again the morning after what a failed push did not", () => {
    const first = buildRule5Plan(input());
    const next = buildRule5Plan(input({ previous: { ...first, untold: first.matters }, now: new Date("2027-01-03T17:00:00Z") }));
    expect(next.matters).toEqual(first.matters);
    expect(next.push?.body).toContain("Lock and draft Fri, Jan 15");
  });

  it("never protects past the spots left, whatever the prospects (property)", () => {
    const base = config();
    fc.assert(
      fc.property(fc.array(fc.double({ min: 0, max: 40, noNaN: true }), { minLength: 0, maxLength: 12 }), fc.integer({ min: 30, max: 40 }), (worths, fortyNow) => {
        const kids = worths.map((w, i) => pl(`k${i}`, `Kid ${i}`, "minors", { "2026": "R5" }));
        const extra = Object.fromEntries(worths.map((w, i) => [`k${i}`, prospect(`Kid ${i}`, w)]));
        const d = desk({}, kids);
        d.myTeam!.counts["40-Man"] = { n: fortyNow, max: 40 };
        const p = buildRule5Plan(input({ desk: d, values: values(extra) }, base));
        const newSpots = p.exposed.filter((e) => e.call === "protect" && !e.planned && !e.overSpots).length;
        expect(newSpots).toBeLessThanOrEqual(p.forty.free);
        expect(p.protect.length).toBe(p.exposed.filter((e) => e.call === "protect" && !e.overSpots).length);
      }),
      { seed: 2027, numRuns: 60 },
    );
  });
});
