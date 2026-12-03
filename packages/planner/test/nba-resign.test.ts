/** Re-sign or walk (Kyle's build C, Dec 3 2026): a player past his deal counts on my side only if he re-signs. */
import { describe, expect, it } from "vitest";
import { type DynastyAsset, type GoingRate, NBA_TRADE_WEIGHTS, type ResignQuote, boardChoice, contractBoard, gradeNbaDynastyTrade, leagueIdeas, parseResignQuotes, planResign, quoteFor, resignView } from "../src/index";

const seasons = [2027, 2028, 2029, 2030, 2031];
const rate: GoingRate = { season: "2026-27", n: 120, intercept: 1_000_000, perPoint: 10_000, r2: 0.6, min: 1_200_000, max: 60_000_000 };
const quote: ResignQuote = { name: "Kyle Kuzma", kind: "extension", years: [{ season: "2027-28", salary: 18_000_000 }, { season: "2028-29", salary: 19_000_000 }], date: "2026-12-04", from: "Billy" };

describe("one player's later seasons", () => {
  const values = [900, 1500, 1300, 1100, 900];
  it("a walk counts nothing past his deal and costs nothing", () => {
    expect(resignView(values, { seasons, through: "2026-27", choice: "walk" })).toEqual({ values: [900, 0, 0, 0, 0], salary: [0, 0, 0, 0, 0], after: [1, 2, 3, 4] });
    expect(resignView(values, { seasons, through: "2028-29", choice: "walk" }).values).toEqual([900, 1500, 1300, 0, 0]);
  });
  it("a re-sign counts every season at the league rate on that season's value", () => {
    const v = resignView(values, { seasons, through: "2026-27", choice: "re-sign", rate });
    expect(v.values).toEqual(values);
    expect(v.salary).toEqual([0, 16_000_000, 14_000_000, 12_000_000, 10_000_000]);
    expect(v.priced).toEqual({ quote: 0, rate: 4, none: 0 });
    // Held inside the fit's lowest and highest salary.
    expect(resignView([0, 10, 0, 0, 0], { seasons, through: "2026-27", choice: "re-sign", rate }).salary[1]).toBe(1_200_000);
  });
  it("an agent's quote prices its seasons, the league rate the rest; with no rate a season is counted at no salary, and said", () => {
    const v = resignView(values, { seasons, through: "2026-27", choice: "re-sign", rate, quote });
    expect(v.salary).toEqual([0, 18_000_000, 19_000_000, 12_000_000, 10_000_000]);
    expect(v.priced).toEqual({ quote: 2, rate: 2, none: 0 });
    expect(resignView(values, { seasons, through: "2026-27", choice: "re-sign", quote }).priced).toEqual({ quote: 2, rate: 0, none: 2 });
  });
  it("a deal through the window, or one not known, leaves him as he was", () => {
    expect(resignView(values, { seasons, through: "2030-31", choice: "walk" })).toEqual({ values, salary: [0, 0, 0, 0, 0], after: [] });
    expect(resignView(values, { seasons, choice: "walk" }).values).toEqual(values);
  });
  it("the board's calls", () => {
    expect(["keeper", "extend", "develop"].map((c) => boardChoice(c as never))).toEqual(["re-sign", "re-sign", "re-sign"]);
    expect(["sell-by-deadline", "let-expire", "sell-high"].map((c) => boardChoice(c as never))).toEqual(["walk", "walk", "walk"]);
    expect(boardChoice("two-way")).toBeUndefined();
    expect(boardChoice("unknown")).toBeUndefined();
    expect(boardChoice(undefined)).toBeUndefined();
  });
});

describe("a team's assets as my side counts them", () => {
  const p = (id: string, values: number[]): DynastyAsset => ({ id, name: id, kind: "player", values });
  const pick: DynastyAsset = { id: "pick", name: "2030 1st", kind: "pick", values: [0, 0, 0, 600, 600] };
  const facts: Record<string, { through?: string; call?: never; switched?: "re-sign" | "walk"; quote?: ResignQuote }> = {
    kuzma: { through: "2026-27", call: "sell-by-deadline" as never, quote },
    peterson: { through: "2029-30", call: "keeper" as never },
    later: { through: "2030-31", call: "keeper" as never },
    nocall: { through: "2026-27" },
    switched: { through: "2026-27", call: "sell-by-deadline" as never, switched: "re-sign" },
  };
  const assets = [p("kuzma", [900, 800, 700, 600, 500]), p("peterson", [500, 900, 1200, 1500, 1600]), p("later", [1, 1, 1, 1, 1]), p("nocall", [100, 100, 100, 100, 100]), p("switched", [200, 200, 200, 200, 200]), p("unknown", [50, 50, 50, 50, 50]), pick];
  it("mine by the board's call (no call: re-sign), Kyle's switch first; picks and deals through the window untouched", () => {
    const r = planResign(assets, { side: "mine", seasons, rate, facts: (a) => facts[a.id] });
    expect(r.assets.find((a) => a.id === "kuzma")!.mine).toEqual([900, 0, 0, 0, 0]);
    expect(r.assets.find((a) => a.id === "peterson")!.mine).toEqual([500, 900, 1200, 1500, 1600]);
    expect(r.assets.find((a) => a.id === "later")!.mine).toBeUndefined();
    expect(r.assets.find((a) => a.id === "unknown")!.mine).toBeUndefined();
    expect(r.assets.find((a) => a.id === "pick")).toBe(pick);
    expect(r.entries.map((e) => [e.id, e.choice, e.source])).toEqual([["kuzma", "walk", "board"], ["peterson", "re-sign", "board"], ["nocall", "re-sign", "no-call"], ["switched", "re-sign", "switch"]]);
    expect(r.entries[0]).toMatchObject({ through: "2026-27", call: "sell-by-deadline", quote });
    expect(r.entries[1]!.view.salary).toEqual([0, 0, 0, 0, 17_000_000]);
  });
  it("theirs walk past their deal whatever the call, unless switched", () => {
    const r = planResign(assets, { side: "theirs", seasons, facts: (a) => facts[a.id] });
    expect(r.entries.map((e) => [e.id, e.choice, e.source])).toEqual([["kuzma", "walk", "incoming"], ["peterson", "walk", "incoming"], ["nocall", "walk", "incoming"], ["switched", "re-sign", "switch"]]);
    expect(r.assets.find((a) => a.id === "peterson")!.mine).toEqual([500, 900, 1200, 1500, 0]);
  });
});

describe("the grades count my side with `mine`, theirs with `values`", () => {
  const p = (id: string, values: number[], mine?: number[]): DynastyAsset => ({ id, name: id, kind: "player", values, ...(mine ? { mine } : {}) });
  const opts = { seasons, weights: [0.5, 0.7, 0.9, 1, 1], gamesLeft: 60 };
  // A one-player lineup each: the change is the traded values themselves.
  const lineup = { ...NBA_TRADE_WEIGHTS, starters: 1, benchWeight: 0 };
  it("the dynasty grade: giving away a player who walks costs only this season", () => {
    const kuzma = p("k", [600, 600, 600, 600, 600]);
    const walked = p("k", [600, 600, 600, 600, 600], [600, 0, 0, 0, 0]);
    const theirs = { roster: [p("x", [500, 500, 500, 500, 500])], gives: ["x"] };
    const before = gradeNbaDynastyTrade({ roster: [kuzma], gives: ["k"] }, theirs, { ...opts, lineup });
    const after = gradeNbaDynastyTrade({ roster: [walked], gives: ["k"] }, theirs, { ...opts, lineup });
    expect(before.my.bySeason.map((x) => x.delta)).toEqual([-100, -100, -100, -100, -100]);
    expect(after.my.bySeason.map((x) => x.delta)).toEqual([-100, 500, 500, 500, 500]);
    // Their side counts him every season, as before.
    expect(after.their).toEqual(before.their);
  });
  it("the dynasty grade: a player I get who walks counts only this season for me", () => {
    const mineSide = { roster: [p("m", [500, 500, 500, 500, 500])], gives: ["m"] };
    const ayton = gradeNbaDynastyTrade(mineSide, { roster: [p("a", [600, 600, 600, 600, 600], [600, 0, 0, 0, 0])], gives: ["a"] }, { ...opts, lineup });
    expect(ayton.my.bySeason.map((x) => x.delta)).toEqual([100, -500, -500, -500, -500]);
    expect(ayton.their.bySeason.map((x) => x.delta)).toEqual([-100, -100, -100, -100, -100]);
  });
  it("the league ideas: my gain by `mine`, theirs by `values`", () => {
    const me = { assets: [p("k", [600, 600, 600, 600, 600], [600, 0, 0, 0, 0])] };
    const team = { teamId: "t", name: "T", timeline: "middle" as const, assets: [p("x", [550, 550, 550, 550, 550])] };
    const ideas = leagueIdeas(me, [team], { seasons: 5, decay: 0.9, weights: opts.weights, gamesLeft: 60, lineup, minGain: -100 });
    const idea = ideas.find((i) => i.give.includes("k") && i.get.includes("x"))!;
    expect(idea.meBySeason).toEqual([-50, 550, 550, 550, 550]);
    expect(idea.themBySeason).toEqual([50, 50, 50, 50, 50]);
  });
});

describe("agents' quotes on record", () => {
  it("front-office.json quotes are checked, a bad one named", () => {
    expect(parseResignQuotes(undefined)).toEqual([]);
    expect(parseResignQuotes([{ ...quote, wording: "18 and 19" }])).toEqual([{ ...quote, wording: "18 and 19" }]);
    expect(() => parseResignQuotes({})).toThrow(/expected a list/);
    expect(() => parseResignQuotes([{ ...quote, years: [{ season: "2027-29", salary: 1 }] }])).toThrow(/quotes\[0\] \(Kyle Kuzma\): a season like "2027-28"/);
    expect(() => parseResignQuotes([{ ...quote, years: [{ season: "2027-28", salary: "18M" }] }])).toThrow(/2027-28: the salary must be a positive number/);
    expect(() => parseResignQuotes([{ ...quote, kind: "buyout" }])).toThrow(/kind must be "extension"/);
    expect(() => parseResignQuotes([{ ...quote, date: "Dec 4" }])).toThrow(/YYYY-MM-DD/);
    expect(() => parseResignQuotes([{ ...quote, from: "" }])).toThrow(/who quoted it/);
    expect(() => parseResignQuotes([{ kind: "extension" }])).toThrow(/quotes\[0\]: a name is required/);
  });
  it("matched to a player by name, the newest first, and carried on his board card", () => {
    const older = { ...quote, date: "2026-11-01", years: [{ season: "2027-28", salary: 25_000_000 }] };
    expect(quoteFor([older, quote], "Kyle Kuzma.")).toBe(quote);
    expect(quoteFor([quote], "Kyle Kuzma Jr.")).toBe(quote);
    expect(quoteFor([quote], "Jordan Poole")).toBeUndefined();
    const board = contractBoard({
      date: "2026-12-04",
      currentSeason: 2027,
      competeSeason: 2030,
      expiringDefault: "sell",
      contracts: [{ id: "u1", name: "Kyle Kuzma", unit: "active", tags: [], years: [{ season: "2026-27", salary: 35_000_000 }, { season: "2027-28", salary: 35_000_000, kind: "cap-hold" }] }],
      values: [],
      quotes: [quote],
    });
    expect(board.cards[0]!.quote).toEqual(quote);
  });
});
