/**
 * What the asks learn from (Kyle, Dec 8 2026: "the trades you keep asking for are way to much"; card "Apply all five
 * fixes"): the league's real trades set the line for a first, and passes bring the price down, then stop the pitches.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type BrainstormAsset, type BrainstormInput, type BrainstormTeam, brainstormTrades, countPasses, firstsLine, firstsPaidFor, gradeTrade, inquiryCounters, isPass, marketLine, marketTrades, offerPasses, paidToMove, parseMarketTrade, parseTradeRules, passKey, sellFirstsCap } from "../src";

const root = new URL("../../../", import.meta.url).pathname;
const rules = parseTradeRules(JSON.parse(readFileSync(root + "leagues/hawks/front-office.json", "utf8")).trades, 5)!;

// The feed's lines as WOJ Bombs posted them (Dec 2026).
const LEBRON = ":left_right_arrow: *Trade* — Miami Heat send LeBron James to Los Angeles Lakers for Aaron Nesmith, 2027 2nd (TOR), 2029 1st (OKC). /nba/trades";
const POOLE = ":left_right_arrow: *Trade* — Atlanta Hawks send Jordan Poole to Indiana Pacers for Deandre Ayton, 2031 2nd (IND), 2032 2nd (IND). /nba/trades";
const SWAP = ":left_right_arrow: *Trade* — Minnesota Timberwolves send Reed Sheppard, 2027 1st (MIN) to Miami Heat for Julian Champagnie, 2027 2nd (OKC). /nba/trades";

describe("the league's real trades", () => {
  it("reads a feed line's two sides, and nothing else", () => {
    const t = parseMarketTrade(LEBRON, "2026-12-02T22:30:57Z")!;
    expect(t.a).toEqual({ team: "Miami Heat", sent: ["LeBron James"] });
    expect(t.b).toEqual({ team: "Los Angeles Lakers", sent: ["Aaron Nesmith", "2027 2nd (TOR)", "2029 1st (OKC)"] });
    expect(parseMarketTrade(":white_check_mark: *Kris Dunn* — Agency accepted offer from LA Clippers (2yr / $10M total). /nba/offers/1", "x")).toBeUndefined();
    expect(marketTrades([{ at: "2", text: LEBRON }, { at: "1", text: LEBRON }, { at: "3", text: POOLE }])).toHaveLength(2);
  });

  it("the line for a first is the weakest player a first bought; a swap of a first and a better player is not counted", () => {
    const pace: Record<string, number> = { "LeBron James": 3300, "Aaron Nesmith": 1500, "Deandre Ayton": 2400, "Jordan Poole": 2000, "Reed Sheppard": 2600, "Julian Champagnie": 1400 };
    const line = firstsLine(marketTrades([{ at: "1", text: LEBRON }, { at: "2", text: POOLE }, { at: "3", text: SWAP }]), (n) => pace[n]);
    expect(line.line).toBe(3300);
    expect(line.comps.map((c) => c.player)).toEqual(["LeBron James"]);
    expect(firstsLine([], () => 1).line).toBeUndefined();
  });

  it("what a team paid to move a player: picks sent with him for no better player and no pick back (Dec 22 2026)", () => {
    // The 12 trades of the season to Dec 22 2026, with each player's value as the Brainstorm read it that night: every
    // pick went with a trade that brought back a better player, so no team has paid anything to move a player.
    const FEED = [
      "Golden State Warriors send Spencer Jones, Kelly Oubre Jr., Tristan Vukcevic, 2027 1st (NO), 2028 2nd (GS) to Portland Trail Blazers for Ja Morant.",
      "Minnesota Timberwolves send Reed Sheppard, 2027 1st (MIN) to Miami Heat for Julian Champagnie, 2027 2nd (OKC).",
      "Miami Heat send LeBron James to Los Angeles Lakers for Aaron Nesmith, 2027 2nd (TOR), 2029 1st (OKC).",
      "Atlanta Hawks send Jordan Poole to Indiana Pacers for Deandre Ayton, 2031 2nd (IND), 2032 2nd (IND).",
      "Atlanta Hawks send Isaiah Jackson to New Orleans Pelicans for Keon Johnson, Ben Simmons, 2031 2nd (NO), 2033 2nd (NO).",
      "Indiana Pacers send Zach LaVine to Los Angeles Lakers for Luguentz Dort, Jake LaRavia, 2033 2nd (LAC), 2033 1st (LAL).",
      "Indiana Pacers send Demar Derozan, Jarred Vanderbilt, 2029 2nd (IND) to Chicago Bulls for OG Anunoby.",
      "Boston Celtics send Lonzo Ball, 2030 2nd (BOS) to Atlanta Hawks for Matisse Thybulle.",
      "Sacramento Kings send Harrison Barnes, Dylan Cardwell, Kyrie Irving to Minnesota Timberwolves for Donte DiVincenzo, Asa Newell, Taurean Prince, 2027 2nd (OKC).",
      "Memphis Grizzlies send Moritz Wagner, 2029 2nd (DAL) to Oklahoma City Thunder for DeAnthony Melton.",
      "Chicago Bulls send Isaiah Joe to Portland Trail Blazers for Brandon Boston, Duop Reath, 2027 1st (NO), 2028 2nd (GS).",
      "Dallas Mavericks send Jett Howard, Scotty Pippen, JaKobe Walter, 2030 1st (DEN) to LA Clippers for Isaiah Hartenstein.",
    ].map((x, i) => ({ at: String(i), text: `:left_right_arrow: *Trade* — ${x} /nba/trades` }));
    const pace: Record<string, number> = { "Spencer Jones": 304, "Kelly Oubre Jr.": 1177, "Tristan Vukcevic": 333, "Ja Morant": 1227, "Reed Sheppard": 1047, "Julian Champagnie": 1247, "LeBron James": 1626, "Aaron Nesmith": 1097, "Jordan Poole": 929, "Deandre Ayton": 639, "Isaiah Jackson": 832, "Keon Johnson": 59, "Ben Simmons": 8, "Zach LaVine": 1359, "Luguentz Dort": 949, "Jake LaRavia": 1125, "Demar Derozan": 864, "Jarred Vanderbilt": 347, "OG Anunoby": 1455, "Lonzo Ball": 186, "Matisse Thybulle": 635, "Harrison Barnes": 354, "Dylan Cardwell": 341, "Kyrie Irving": 902, "Donte DiVincenzo": 552, "Asa Newell": 282, "Taurean Prince": 83, "Moritz Wagner": 594, "DeAnthony Melton": 722, "Isaiah Joe": 1078, "Brandon Boston": 17, "Duop Reath": 45, "Jett Howard": 164, "Scotty Pippen": 499, "JaKobe Walter": 1258, "Isaiah Hartenstein": 1423 };
    const trades = marketTrades(FEED);
    expect(trades).toHaveLength(12);
    expect(paidToMove(trades, (n) => pace[n])).toEqual({ trades: 12, firsts: 0, seconds: 0, comps: [] });
    expect(firstsLine(trades, (n) => pace[n]).line).toBe(1078);
    // A dump: a player and picks out, a lesser player back and no pick.
    const dump = marketTrades([{ at: "1", text: ":left_right_arrow: *Trade* — Golden State Warriors send Draymond Green, 2029 1st (GS), 2030 2nd (GS) to Utah Jazz for Kevin Love. /nba/trades" }]);
    expect(paidToMove(dump, (n) => ({ "Draymond Green": 600, "Kevin Love": 100 })[n])).toMatchObject({ trades: 1, firsts: 1, seconds: 1, comps: [{ team: "Golden State Warriors", player: "Draymond Green", firsts: 1, seconds: 1 }] });
    // A player whose value is unknown: never guessed.
    expect(paidToMove(dump, (n) => ({ "Draymond Green": 600 })[n]).comps).toEqual([]);
  });
});

describe("passes", () => {
  it("reads a pass, never a counter", () => {
    for (const t of ["Meh Precious doesn’t do much for me", "Appreciate the offer, but I'll pass. I value Grant's expiring contract", "it doesn’t do much for me", "value Grant's expiring, not super interested in Achiuwa or Trent", "I'll pass", "no thanks", "no"]) expect(isPass(t)).toBe(true);
    for (const t of ["what about Poeltl and a 2nd instead?", "would you do it for a 2030 2nd", "let me think about it"]) expect(isPass(t)).toBe(false);
  });

  it("counts a turned-down offer and a dead conversation once each, per player in the offer", () => {
    const row = (teamId: string, status: string, by: "me" | "them", last: { by: "me" | "them"; text: string }, players: string[]) => ({ thread: { teamId, last }, by, status, players });
    const passes = countPasses(
      offerPasses([
        row("min", "open", "me", { by: "them", text: "not super interested in Achiuwa or Trent" }, ["Precious Achiuwa", "Gary Trent Jr."]),
        row("den", "dead", "me", { by: "me", text: "Would you do…" }, ["Precious Achiuwa"]),
        row("nyk", "open", "me", { by: "me", text: "Would you do…" }, ["Precious Achiuwa"]),
        row("phx", "open", "them", { by: "them", text: "pass" }, ["Kyle Kuzma"]), // their own offer: no pass of ours
      ]),
    );
    expect(passes).toEqual({ [passKey("min", "Precious Achiuwa")]: 1, [passKey("min", "Gary Trent Jr.")]: 1, [passKey("den", "Precious Achiuwa")]: 1 });
  });
});

// The brainstorm's small league (as nba-brainstorm.test.ts builds it).
const player = (id: string, values: number[], extra: Partial<BrainstormAsset> = {}): BrainstormAsset => ({ id, name: extra.name ?? id, kind: "player", values, ...extra });
const pick = (year: number, round: 1 | 2, from: string, values: number[]): BrainstormAsset => ({ id: `pick:${year}|${round}|${from}`, name: `${year} ${round === 1 ? "1st" : "2nd"} (${from})`, kind: "pick", values, pick: { year, round, from } });
const depth = (prefix: string, n: number, v: number, salary: number) => Array.from({ length: n }, (_, i) => player(`${prefix}${i}`, [v, v, v, v, v], { salary, through: "2028-29", age: 27 }));
const me = (): BrainstormInput["me"] => ({
  name: "Atlanta Hawks",
  players: [
    player("kuz", [1200, 900, 600, 300, 100], { name: "Kyle Kuzma", salary: 35_000_000, through: "2026-27", age: 31 }),
    player("ayt", [1500, 1400, 1200, 900, 600], { name: "Deandre Ayton", salary: 8_000_000, through: "2027-28", age: 28 }),
    ...depth("a", 6, 800, 5_000_000),
  ],
  picks: [pick(2027, 2, "ATL", [0, 161, 219, 225, 236])],
});
const contender = (): BrainstormTeam => ({
  teamId: "con",
  name: "Contender",
  timeline: "contender",
  payroll: 205_000_000,
  players: [...depth("c", 7, 700, 6_000_000), player("big", [3000, 3000, 2800, 2500, 2000], { name: "Big Star", salary: 40_000_000, through: "2029-30", age: 29 })],
  picks: [pick(2027, 1, "CON", [0, 629, 826, 901, 893]), pick(2028, 1, "CON", [0, 0, 629, 826, 901]), pick(2027, 2, "CON", [0, 161, 219, 225, 236]), pick(2028, 2, "CON", [0, 0, 161, 219, 225])],
  shopping: [],
});
const base = (over: Partial<BrainstormInput> = {}): BrainstormInput => ({ me: { ...me(), players: [...me().players] }, teams: [contender()], rules: { ...rules, sell: { ...rules.sell, names: ["Deandre Ayton"] } }, decay: 0.9, gamesLeft: 72, currentSeason: "2026-27", apron2: 221_686_000, date: "2026-12-08", ...over });
const firstsIn = (names: readonly string[]) => names.filter((n) => / 1st /.test(` ${n} `)).length;

describe("the asks", () => {
  it("an expiring vet asks for no first in any version", () => {
    const b = brainstormTrades(base());
    const kuz = b.ideas.find((i) => i.kind === "sell" && i.focus.name === "Kyle Kuzma");
    for (const v of kuz?.versions ?? []) expect(firstsIn(v.getNames)).toBe(0);
    expect(sellFirstsCap(base(), me().players[0]!).max).toBe(0);
  });

  it("a player under the market's line asks for no first; with no trade read he may", () => {
    const ayton = me().players[1]!;
    expect(sellFirstsCap(base(), ayton).max).toBeGreaterThan(0);
    // A first bought Big Star (pace far above Ayton's): Ayton is under the line.
    const market = marketTrades([{ at: "1", text: ":left_right_arrow: *Trade* — Contender send Big Star to Somebody for c0, 2030 1st (SOM). /nba/trades" }]);
    const input = base({ market });
    expect(marketLine(input).line).toBeGreaterThan(2000);
    expect(sellFirstsCap(input, ayton)).toMatchObject({ max: 0, why: expect.stringMatching(/under the least a first has bought in this league \(Big Star/) });
    for (const i of brainstormTrades(input).ideas.filter((x) => x.focus.name === "Deandre Ayton")) for (const v of i.versions) expect(firstsIn(v.getNames)).toBe(0);
  });

  // Kyle's card, Dec 22 2026 ("Build them now"): asks capped at what this league has really paid.
  const twoMarkets = () =>
    marketTrades([
      { at: "1", text: ":left_right_arrow: *Trade* — Contender send Big Star to Somebody for c0, 2030 1st (SOM), 2031 1st (SOM). /nba/trades" },
      { at: "2", text: ":left_right_arrow: *Trade* — Contender send c1 to Other for 2029 1st (OTH). /nba/trades" },
    ]);
  // A vet worth a lot now and little later: selling him gains Kyle something.
  const oldVet = player("vet", [1600, 900, 500, 200, 100], { name: "Old Vet", salary: 6_000_000, through: "2028-29", age: 30 });
  const withVet = (over: Partial<BrainstormInput> = {}) => {
    const b = base(over);
    return { ...b, me: { ...b.me, players: [...b.me.players, oldVet] }, rules: { ...b.rules, sell: { ...b.rules.sell, names: ["Old Vet"] } } };
  };

  it("one first for a starter, two only for a star: no more firsts than the league has paid for a player of his value", () => {
    const input = withVet({ market: twoMarkets() });
    const line = marketLine(input);
    expect(line.comps.map((c) => [c.player, c.firsts])).toEqual([["c1", 1], ["Big Star", 2]]);
    expect(firstsPaidFor(line, 500)).toEqual({ max: 0 });
    expect(firstsPaidFor(line, 1600)?.max).toBe(1);
    expect(firstsPaidFor(line, 3300)?.max).toBe(2);
    expect(firstsPaidFor({ comps: [] }, 3300)).toBeUndefined();
    expect(sellFirstsCap(input, oldVet)).toMatchObject({ max: 1, why: expect.stringMatching(/at most 1 first asked: .*2 went only for Big Star/) });
    const ideas = brainstormTrades(input).ideas.filter((x) => x.focus.name === "Old Vet");
    expect(ideas.length).toBeGreaterThan(0);
    for (const i of ideas) for (const v of i.versions) expect(firstsIn(v.getNames)).toBeLessThanOrEqual(1);
  });

  it("a bench vet brings back a 2nd or less and no young player; a rising young player under the line is no bench vet", () => {
    const market = marketTrades([{ at: "1", text: ":left_right_arrow: *Trade* — Contender send Big Star to Somebody for c0, 2030 1st (SOM). /nba/trades" }]);
    const kid = player("kid", [300, 500, 700, 900, 1000], { name: "The Kid", age: 21, salary: 3_000_000, through: "2028-29" });
    const youngThem = player("yng", [600, 700, 800, 900, 1000], { name: "Their Kid", age: 22, salary: 4_000_000, through: "2028-29" });
    const b = withVet({ market, teams: [{ ...contender(), players: [...contender().players, youngThem] }] });
    const input = { ...b, me: { ...b.me, players: [...b.me.players, kid] } };
    expect(sellFirstsCap(input, oldVet)).toMatchObject({ max: 0, bench: true, why: expect.stringMatching(/bench vet here.*a 2nd or less/) });
    expect(sellFirstsCap(input, kid).bench).toBeFalsy();
    const ideas = brainstormTrades(input).ideas.filter((x) => x.focus.name === "Old Vet");
    expect(ideas.length).toBeGreaterThan(0);
    for (const i of ideas)
      for (const v of i.versions) {
        expect(firstsIn(v.getNames)).toBe(0);
        expect(v.getNames.filter((n) => / 2nd /.test(` ${n} `)).length).toBeLessThanOrEqual(1);
        expect(v.getNames).not.toContain("Their Kid");
      }
    // Without the market (no line) the same sale may ask more: the rule is what binds.
    const free = brainstormTrades(withVet({ teams: [{ ...contender(), players: [...contender().players, youngThem] }] })).ideas.filter((x) => x.focus.name === "Old Vet");
    expect(free.some((i) => i.versions.some((v) => v.getNames.filter((n) => / (1st|2nd) /.test(` ${n} `)).length > 1 || v.getNames.includes("Their Kid")))).toBe(true);
  });

  it("a buy pays no more of our firsts than the league has paid for a player of his value", () => {
    const target = player("tgt", [1500, 1500, 1500, 1500, 1500], { name: "Young Gun", age: 24, salary: 5_000_000, through: "2029-30" });
    const teams = [{ ...contender(), players: [...contender().players, target], shopping: ["Young Gun"] }];
    const picks = [2027, 2028, 2029, 2030].map((y) => pick(y, 1, "ATL", [0, 900, 900, 900, 900]));
    const input = base({ market: twoMarkets(), teams, me: { ...me(), picks: [...me().picks, ...picks] } });
    const buys = brainstormTrades(input).ideas.filter((x) => x.kind === "buy" && x.focus.name === "Young Gun");
    expect(buys.length).toBeGreaterThan(0);
    for (const i of buys) {
      for (const v of i.versions) expect(firstsIn(v.giveNames)).toBeLessThanOrEqual(1);
      expect(i.notes.join(" ")).toMatch(/at most 1 of our firsts/);
    }
  });

  it("one pass lowers the least we take a step; two and that team gets no idea for him", () => {
    const once = brainstormTrades(base({ passes: { [passKey("con", "Deandre Ayton")]: 1 } }));
    const idea = once.ideas.find((i) => i.focus.name === "Deandre Ayton" && i.teamId === "con");
    if (idea) expect(idea.notes.join(" ")).toMatch(/Contender passed once: the price came down 0.25 a game/);
    const twice = brainstormTrades(base({ passes: { [passKey("con", "Deandre Ayton")]: 2 } }));
    expect(twice.ideas.some((i) => i.focus.name === "Deandre Ayton" && i.teamId === "con")).toBe(false);
    const counter = inquiryCounters(base({ passes: { [passKey("con", "Deandre Ayton")]: 1 } }), { teamId: "con", focusId: "ayt" });
    expect(counter?.notes.join(" ")).toMatch(/Contender passed on him once/);
  });

  it("salary they take on past this season counts against the trade on their side", () => {
    const salary = (id: string) => {
      const a = [...me().players, ...contender().players].find((x) => x.id === id);
      if (!a || a.salary == null) return undefined;
      const end = Number(a.through!.slice(0, 4)) - 2026;
      return [0, 1, 2, 3, 4].map((s) => (s <= end ? a.salary! : 0));
    };
    // Ayton ($8M through 2027-28) for a second: they take $8M of next season's money.
    const q = { teamId: "con", give: ["ayt"], get: ["pick:2027|2|CON"] };
    const plain = gradeTrade(base(), q).version!;
    const priced = gradeTrade(base({ salaryCost: { salary, perPoint: 15_000, rank: false } }), q).version!;
    expect(priced.themPerGame).toBeLessThan(plain.themPerGame);
    // Kuzma's deal ends this season: nothing past it, nothing counted.
    const k = { teamId: "con", give: ["kuz"], get: ["pick:2027|2|CON"] };
    expect(gradeTrade(base({ salaryCost: { salary, perPoint: 15_000, rank: false } }), k).version!.themPerGame).toBeCloseTo(gradeTrade(base(), k).version!.themPerGame, 2);
  });
});
