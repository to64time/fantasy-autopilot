/**
 * Summer 2027 (Kyle's build F, Dec 5 2026: "Graded by window", "End by 2028-29", "Switch per player", "Cap tab +
 * pushes"): the uses of next summer's room graded as trades are, on small made-up rosters, and the summer's steps in
 * order on the offseason plan of Kyle's real My Team page of Oct 20 2026.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseMyTeamPage } from "@fa/connector-fods";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { type BoardValue, type BrainstormAsset, type BrainstormInput, type BrainstormTeam, type OffseasonInput, type SummerUse, contractBoard, marketTrades, offseasonPlan, parseHawksCalendar, parseTradeRules, rateWorth, renounceDraft, summerPlan, summerUses } from "../src/nba";

const root = join(__dirname, "../../../");
const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
const cap = ruleset.cap!;
const rules = parseTradeRules(JSON.parse(readFileSync(join(root, "leagues/hawks/front-office.json"), "utf8")).trades, 5)!;
const RATE = { season: "2026-27", n: 210, intercept: -3_000_000, perPoint: 15_000, r2: 0.48, min: 1_200_000, max: 55_000_000 };

const player = (id: string, values: number[], extra: Partial<BrainstormAsset> = {}): BrainstormAsset => ({ id, name: extra.name ?? id, kind: "player", values, ...extra });
const pick = (year: number, round: 1 | 2, from: string, values: number[]): BrainstormAsset => ({ id: `pick:${year}|${round}|${from}`, name: `${year} ${round === 1 ? "1st" : "2nd"} (${from})`, kind: "pick", values, pick: { year, round, from } });

/** Committed salary by season of the window (2026-27 … 2030-31), by id. */
const SAL: Record<string, number[]> = {
  pet: [13_000_000, 14_000_000, 15_000_000, 16_000_000, 17_000_000],
  kuz: [35_000_000, 0, 0, 0, 0],
  bad: [14_000_000, 14_000_000, 14_000_000, 0, 0],
  long: [8_000_000, 8_000_000, 8_000_000, 8_000_000, 8_000_000],
  good: [5_000_000, 5_000_000, 5_000_000, 0, 0],
  fa: [6_000_000, 0, 0, 0, 0],
  star: [60_000_000, 60_000_000, 60_000_000, 0, 0],
  book: [80_000_000, 80_000_000, 80_000_000, 80_000_000, 80_000_000],
};
for (let i = 0; i < 4; i++) SAL[`a${i}`] = [5_000_000, 5_000_000, 5_000_000, 0, 0];
for (let i = 0; i < 7; i++) SAL[`d${i}`] = [6_000_000, 6_000_000, 6_000_000, 0, 0];

function me(): BrainstormInput["me"] {
  return {
    name: "Atlanta Hawks",
    players: [
      player("pet", [1300, 1500, 1700, 1600, 1500], { name: "Darryn Peterson", salary: 13_000_000, through: "2030-31" }),
      // Kuzma walks past his deal on my side (build C, the board's call).
      player("kuz", [1200, 900, 600, 300, 100], { name: "Kyle Kuzma", salary: 35_000_000, through: "2026-27", mine: [1200, 0, 0, 0, 0] }),
      // A thin roster: a pick next summer reaches the lineup.
      ...Array.from({ length: 4 }, (_, i) => player(`a${i}`, [300, 300, 300, 300, 300], { salary: 5_000_000, through: "2028-29" })),
    ],
    picks: [],
  };
}

const dumper = (): BrainstormTeam => ({
  teamId: "dmp",
  name: "Dumper",
  timeline: "contender",
  players: [
    ...Array.from({ length: 7 }, (_, i) => player(`d${i}`, [1500, 1500, 1500, 1500, 1500], { salary: 6_000_000, through: "2028-29" })),
    player("bad", [100, 80, 60, 0, 0], { name: "Bad Deal", salary: 14_000_000, through: "2028-29", mine: [100, 80, 60, 0, 0] }),
    player("long", [100, 80, 60, 40, 20], { name: "Long Deal", salary: 8_000_000, through: "2030-31" }),
    player("good", [1500, 1500, 1500, 1500, 1500], { name: "Good Deal", salary: 5_000_000, through: "2028-29", mine: [1500, 1500, 1500, 0, 0] }),
    player("fa", [700, 1400, 1400, 1300, 1200], { name: "Free Agent", salary: 6_000_000, through: "2026-27", mine: [700, 0, 0, 0, 0] }),
  ],
  picks: [pick(2027, 1, "DMP", [0, 900, 900, 900, 900]), pick(2028, 1, "DMP", [0, 0, 900, 1000, 1000]), pick(2029, 1, "DMP", [0, 0, 0, 900, 1000]), pick(2028, 2, "DMP", [0, 0, 200, 250, 250])],
  shopping: [],
});

/**
 * Dumper with a max star and a big long deal: over the luxury tax line next season on its committed books ($209.0M), so
 * it has a reason to pay to move a contract (the realism check, Dec 22 2026).
 */
const taxed = (): BrainstormTeam => ({
  ...dumper(),
  players: [...dumper().players, player("star", [2300, 2400, 2300, 0, 0], { name: "Star Max", salary: 60_000_000, through: "2028-29" }), player("book", [1500, 1500, 1500, 1500, 1500], { name: "Big Book", salary: 80_000_000, through: "2030-31" })],
});

/** The league's trades: a first bought Good Deal (the market's line for a first, 1980). */
const feed = (...lines: string[]) => marketTrades(lines.map((x, i) => ({ at: String(i), text: `:left_right_arrow: *Trade* — ${x} /nba/trades` })));
const MARKET = feed("Atlanta Hawks send 2028 1st (ATL) to Dumper for Good Deal.");

const brainstorm = (over: Partial<BrainstormInput> = {}): BrainstormInput => ({
  me: me(),
  teams: [taxed()],
  market: MARKET,
  rules,
  decay: 0.9,
  gamesLeft: 50,
  currentSeason: "2026-27",
  date: "2026-12-05",
  salaryCost: { salary: (id) => SAL[id], perPoint: RATE.perPoint, rank: true },
  ...over,
});

const uses = (over: Partial<BrainstormInput> = {}) => summerUses({ brainstorm: brainstorm(over), rate: RATE, cap, endBy: "2028-29", holds: [{ id: "kuz", name: "Kyle Kuzma", hold: 35_000_000, through: "2026-27" }] });
const byKey = (u: ReturnType<typeof summerUses>, key: string) => u.uses.find((x) => x.key === key);

describe("the uses of next summer's room, graded as trades are (Kyle: \"Graded by window\")", () => {
  const u = uses();

  it("takes an overpaid contract ending by 2028-29 from a team over the tax line, with the most seconds that leave it even", () => {
    const a = byKey(u, "absorb:dmp:bad")!;
    expect(a).toBeDefined();
    expect(a.through).toBe("2028-29");
    expect(a.next).toBe(14_000_000);
    expect(a.salaryBySeason[0]).toBe(0);
    expect(a.picks.length).toBeGreaterThan(0);
    // No team in this league has paid a first to move a player: seconds only.
    expect(a.picks.every((p) => p.round === 2)).toBe(true);
    expect(a.them).toBeGreaterThanOrEqual(0);
    expect(a.me).toBeGreaterThan(0);
    expect(a.me).toBeCloseTo(a.gross - a.cost, 1);
    // The 2027 picks are players by July: never part of a summer deal.
    expect(a.picks.some((p) => p.year === 2027)).toBe(false);
    expect(a.notes.join(" ")).toMatch(/seconds only: no team in this league has paid a first to move a player/);
    expect(a.notes.join(" ")).toMatch(/Dumper is over the luxury tax line next season on its committed \$209\.0M/);
  });

  it("never plans a star his team would sell for a first (the realism check, Dec 22 2026)", () => {
    // Star Max is overpaid at the going rate's straight line, but worth more than the least a first has bought here.
    expect(byKey(u, "absorb:dmp:star")).toBeUndefined();
    expect(u.realism).toMatchObject({ line: 1980, lineFrom: ["Good Deal 1980"], trades: 1, firsts: 0, seconds: 0, stars: [{ name: "Star Max", teamName: "Dumper", value: 2350, next: 60_000_000 }], noReason: [] });
    expect(u.notes.join(" ")).toMatch(/Realism check \(Dec 22 2026\).*Left out as stars: Star Max \(Dumper, 2350\)/);
    // A player a first has bought here is sold, never paid to move, whatever his value now.
    const bought = uses({ market: feed("Atlanta Hawks send 2028 1st (ATL) to Dumper for Good Deal.", "Atlanta Hawks send 2029 1st (ATL) to Dumper for Bad Deal.") });
    expect(byKey(bought, "absorb:dmp:bad")).toBeUndefined();
    expect(bought.realism!.stars.map((x) => x.name)).toContain("Bad Deal");
  });

  it("plans no contract from a team under the tax line, nor any without league trades to read", () => {
    const under = uses({ teams: [dumper()] });
    expect(under.uses.filter((x) => x.kind === "absorb")).toEqual([]);
    expect(under.realism!.noReason).toEqual([{ name: "Bad Deal", teamName: "Dumper", value: 70, next: 14_000_000 }]);
    const { market: _none, ...noMarket } = brainstorm();
    const blind = summerUses({ brainstorm: noMarket, rate: RATE, cap, endBy: "2028-29", holds: [] });
    expect(blind.uses.filter((x) => x.kind === "absorb")).toEqual([]);
    expect(blind.notes.join(" ")).toMatch(/No contract taken for picks tonight: no league trades read/);
  });

  it("asks a first only when a team here has paid one to move a player, and never more", () => {
    // Dumper once sent d0 and its 2029 first for a lesser player and no pick: one first is what moving a player costs here.
    const paid = uses({ market: feed("Atlanta Hawks send 2028 1st (ATL) to Dumper for Good Deal.", "Dumper send d0, 2029 1st (DMP) to Atlanta Hawks for a0.") });
    expect(paid.realism).toMatchObject({ firsts: 1, seconds: 0 });
    const a = byKey(paid, "absorb:dmp:bad")!;
    expect(a.picks.filter((p) => p.round === 1).length).toBeLessThanOrEqual(1);
    expect(paid.notes.join(" ")).toMatch(/up to 1 first \(the most a team here has paid to move a player\)/);
  });

  it("never takes a contract past 2028-29 (\"End by 2028-29\"), nor one paid under its worth", () => {
    expect(byKey(u, "absorb:dmp:long")).toBeUndefined();
    expect(byKey(u, "absorb:dmp:good")).toBeUndefined();
  });

  it("never sends picks that break the Stepien rule after the 2027 draft", () => {
    const a = byKey(u, "absorb:dmp:bad")!;
    const firsts = a.picks.filter((p) => p.round === 1).map((p) => p.year);
    // Both its 2028 and 2029 firsts would leave Dumper without a first two drafts running.
    expect(firsts.includes(2028) && firsts.includes(2029)).toBe(false);
  });

  it("counts nothing this season: this season's values and salaries do not move a grade", () => {
    const other = uses({ teams: [{ ...taxed(), players: taxed().players.map((p) => (p.id === "bad" ? { ...p, values: [5000, 80, 60, 0, 0] } : p)) }] });
    expect(byKey(other, "absorb:dmp:bad")!.gross).toBeCloseTo(byKey(u, "absorb:dmp:bad")!.gross, 6);
  });

  it("signs a free agent as the league signs them: year 1 at his worth on next season's value, four seasons, 5% raises", () => {
    const f = byKey(u, "fa:dmp:fa")!;
    expect(f.kind).toBe("free-agent");
    const first = Math.round(rateWorth(RATE, 1400));
    expect(f.salaryBySeason).toEqual([0, first, Math.round(first * 1.05), Math.round(first * 1.1), Math.round(first * 1.15)]);
    expect(f.contract).toMatchObject({ first, raise: 0.05, seasons: 4 });
    expect(f.through).toBe("2030-31");
    // Signed, his values count (not the walk build C gives a player I would get).
    expect(f.gross).toBeGreaterThan(0);
  });

  it("prices a free agent at what the league pays players of his value, when that is more than the straight line", () => {
    // The line prices a 1400 at $18.0M; the league pays $30.0M at that value (the stars' end of the curve).
    const paid = summerUses({ brainstorm: brainstorm(), rate: { ...RATE, pay: [{ value: 500, salary: 5_000_000 }, { value: 1400, salary: 30_000_000 }] }, cap, endBy: "2028-29", holds: [] });
    const f = byKey(paid, "fa:dmp:fa")!;
    expect(f.contract).toMatchObject({ first: 30_000_000, leaguePay: true });
    // Paid under the line: the line stands (agents ask at least the going rate).
    const cheap = summerUses({ brainstorm: brainstorm(), rate: { ...RATE, pay: [{ value: 500, salary: 1_000_000 }, { value: 1400, salary: 9_000_000 }] }, cap, endBy: "2028-29", holds: [] });
    expect(byKey(cheap, "fa:dmp:fa")!.contract).toMatchObject({ first: Math.round(rateWorth(RATE, 1400)) });
    expect(byKey(cheap, "fa:dmp:fa")!.contract!.leaguePay).toBeUndefined();
  });

  it("grades each hold re-signed at the going rate, or at his agent's quote when one is on record", () => {
    const r = byKey(u, "resign:kuz")!;
    expect(r).toMatchObject({ kind: "re-sign", hold: 35_000_000, priced: "rate", next: Math.round(rateWorth(RATE, 900)) });
    const quoted = summerUses({ brainstorm: brainstorm(), rate: RATE, cap, endBy: "2028-29", holds: [{ id: "kuz", name: "Kyle Kuzma", hold: 35_000_000, through: "2026-27", quote: { name: "Kyle Kuzma", kind: "extension", years: [{ season: "2027-28", salary: 17_250_000 }], date: "2026-12-04", from: "Billy" } }] });
    expect(byKey(quoted, "resign:kuz")).toMatchObject({ priced: "quote", next: 17_250_000 });
  });

  it("sorts every use best first and says how it graded", () => {
    expect(u.uses.map((x) => x.me)).toEqual([...u.uses.map((x) => x.me)].sort((a, b) => b - a));
    expect(u.notes.join(" ")).toMatch(/0.5 \/ 0.7 \/ 0.9 \/ 1 \/ 1/);
    expect(u.season).toBe("2027-28");
  });

  it("takes no contract without salaries to read", () => {
    const { salaryCost: _none, ...noSalary } = brainstorm();
    const v = summerUses({ brainstorm: noSalary, rate: RATE, cap, endBy: "2028-29", holds: [] });
    expect(v.uses.filter((x) => x.kind === "absorb")).toEqual([]);
    expect(v.notes.join(" ")).toMatch(/No salaries tonight/);
  });
});

// ---- The steps, on the plan of Kyle's real My Team page (Oct 20 2026) ----
const page = parseMyTeamPage(readFileSync(join(root, "fixtures/hawks/fods/my-team-2026-10-20.html"), "utf8"));
const calendar = parseHawksCalendar(JSON.parse(readFileSync(join(root, "leagues/hawks/calendar.json"), "utf8")));
const VALUES: Record<string, [number, number[]]> = {
  "Kyle Kuzma": [31, [1700, 1500, 1300, 1100, 900]],
  "Grant Williams": [28, [1600, 1600, 1550, 1500, 1450]],
  "Bogdan Bogdanovic": [34, [600, 500, 400, 300, 200]],
  "Darryn Peterson": [19, [1400, 1800, 2200, 2500, 2700]],
  "Cole Anthony": [26, [500, 900, 1000, 1000, 1000]],
};
const values: BoardValue[] = Object.entries(VALUES).map(([name, [age, seasons]], i) => ({ name, id: `fx${i}`, age, seasons }));
const board = contractBoard({ date: "2026-12-20", currentSeason: 2027, competeSeason: 2030, expiringDefault: "sell", contracts: page.units.flatMap((u) => u.contracts), values, starterLine: { season: "2029-30", value: 1450, rank: 180, players: 520 }, rate: RATE, calendar, cap, fodsTotals: page.units.find((u) => u.unit === "active")!.totals });
const planInput: OffseasonInput = { date: "2026-12-20", currentSeason: 2027, competeSeason: 2030, cap, cards: board.cards, rate: RATE, picks: [{ year: 2027, round: 1, from: "ATL", fromRank: 22 }, { year: 2027, round: 2, from: "ATL", fromRank: 22 }], teams: 30, rookieScale: { season: "2026-27", bySlot: Array.from({ length: 30 }, (_, i) => 12_000_000 - i * 300_000), note: "test" } };
const plan = offseasonPlan(planInput);
const use = (key: string, kind: SummerUse["kind"], name: string, next: number, me: number, teamId?: string): SummerUse => ({ key, kind, playerId: key, name, ...(teamId ? { teamId, teamName: teamId } : {}), picks: [], salaryBySeason: [0, next, next, 0, 0], next, through: "2028-29", me, gross: me + 1, cost: 1, values: [], notes: [] });

describe("a hold signed and traded (Kyle, Dec 5 2026: \"Checker + summer plan\"; CBA Pg. 5-6)", () => {
  for (let i = 0; i < 3; i++) SAL[`b${i}`] = [2_000_000, 2_000_000, 2_000_000, 0, 0];
  const builder = (extra: BrainstormAsset[] = []): BrainstormTeam => ({
    teamId: "bld",
    name: "Builder",
    timeline: "rebuilder",
    players: [...Array.from({ length: 3 }, (_, i) => player(`b${i}`, [200, 200, 200, 200, 200], { salary: 2_000_000, through: "2028-29" })), ...extra],
    picks: [pick(2027, 1, "BLD", [0, 900, 900, 900, 900]), pick(2028, 1, "BLD", [0, 0, 300, 400, 400]), pick(2029, 2, "BLD", [0, 0, 0, 100, 150])],
    shopping: [],
  });

  it("goes to the team that gives the most picks while coming out even; nothing comes back to my books", () => {
    // A hold who grows into his four-year deal (a decliner's fixed deal leaves no partner even).
    const steady = me().players.map((p) => (p.id === "kuz" ? { ...p, values: [1200, 900, 1000, 1050, 1100] } : p));
    const u = uses({ teams: [dumper(), builder()], me: { ...me(), players: steady } });
    const st = u.uses.find((x) => x.kind === "sign-and-trade")!;
    expect(st).toMatchObject({ key: "st:kuz:bld", playerId: "kuz", teamName: "Builder", hold: 35_000_000, priced: "rate", newSalary: Math.round(rateWorth(RATE, 900)), next: 0, cost: 0 });
    expect(st.salaryBySeason.every((d) => d === 0)).toBe(true);
    expect(st.picks.length).toBeGreaterThan(0);
    expect(st.picks.some((p) => p.year === 2027)).toBe(false);
    expect(st.them).toBeGreaterThanOrEqual(0);
    expect(st.me).toBeGreaterThan(0);
    expect(st.partners).toBeGreaterThanOrEqual(1);
    expect(u.looked.signAndTrades).toBe(1);
  });

  it("never to a team that would end at or over apron #1, or that has no room for him", () => {
    SAL.huge = [0, 200_000_000, 0, 0, 0];
    const full = uses({ teams: [builder([player("huge", [10, 10, 10, 0, 0], { salary: 1, through: "2027-28" })])] });
    expect(full.uses.some((x) => x.kind === "sign-and-trade")).toBe(false);
  });

  it("on the plan: the switch takes his hold off in its own step, before the room; with no partner it stays", () => {
    const h0 = plan.rows.filter((r) => r.status === "cap-hold" && r.listed > 0)[0]!;
    const st: SummerUse = { ...use(`st:${h0.id}:bld`, "sign-and-trade", h0.name, 0, 1.25, "bld"), picks: [{ id: "pick:2028|1|BLD", name: "2028 1st (BLD)", year: 2028, round: 1, from: "BLD" }], hold: h0.listed, newSalary: 9_000_000, partners: 4 };
    const s = summerPlan({ plan, cap, choices: { [h0.name]: "sign-and-trade" }, uses: { endBy: "2028-29", uses: [st] } });
    const row = s.holds.find((h) => h.name === h0.name)!;
    expect(row).toMatchObject({ choice: "sign-and-trade", source: "switch", signAndTrade: { teamName: "bld", picks: ["2028 1st (BLD)"], me: 1.25, newSalary: 9_000_000, partners: 4 } });
    expect(row.why).toMatch(/^sign-and-trade: signed at about \$9.00M and sent to bld for 2028 1st \(BLD\)/);
    const ids = s.steps.map((x) => x.id);
    const step = s.steps.find((x) => x.id === "sign-and-trade")!;
    expect(step.items[0]).toMatchObject({ change: -h0.listed, use: st.key });
    expect(ids.indexOf("sign-and-trade")).toBeLessThan(ids.indexOf("room") === -1 ? Infinity : ids.indexOf("room"));
    expect(s.summary).toMatch(/1 sign-and-trade/);
    // No partner tonight: the hold stays.
    const none = summerPlan({ plan, cap, choices: { [h0.name]: "sign-and-trade" } });
    expect(none.steps.find((x) => x.id === "sign-and-trade")!.items[0]!.change).toBe(0);
    expect(none.holds.find((h) => h.name === h0.name)!.why).toMatch(/hold stays until he is traded or renounced/);
  });
});

describe("summer 2027 in order (Kyle: \"Switch per player\", \"Cap tab + pushes\")", () => {
  const holdsOf = plan.rows.filter((r) => r.status === "cap-hold" && r.listed > 0);

  it("starts from FODS's books and renounces the holds the board lets go, each with its WordPress post", () => {
    const s = summerPlan({ plan, cap });
    expect(s.start).toBe(plan.scenarios.find((x) => x.id === "books")!.beforePicks);
    const renounce = s.steps.find((x) => x.id === "renounce")!;
    const renounced = s.holds.filter((h) => h.choice === "renounce");
    expect(renounce.items.map((i) => i.change)).toEqual(renounced.map((h) => -h.hold));
    expect(renounced.every((h) => h.draft === renounceDraft("Atlanta Hawks", h.name, "2027-28", h.hold))).toBe(true);
    expect(renounced[0]!.draft).toMatch(/Bird rights \(CBA Pg\. 8\)/);
    expect(s.holds.length).toBe(holdsOf.length);
  });

  it("Kyle's switch beats the board: a kept hold re-signs first when his new deal is below his hold, last when above", () => {
    const name = holdsOf[0]!.name;
    const cheap = summerPlan({ plan, cap, choices: { [name]: "keep" }, uses: { endBy: "2028-29", uses: [{ ...use(`resign:x`, "re-sign", name, 1_000_000, -1), hold: holdsOf[0]!.listed, priced: "quote" }] } });
    const h = cheap.holds.find((x) => x.name === name)!;
    expect(h).toMatchObject({ choice: "keep", source: "switch", price: 1_000_000, priced: "quote" });
    expect(cheap.steps.find((x) => x.id === "resign-first")!.items[0]!.change).toBe(1_000_000 - holdsOf[0]!.listed);
    const dear = summerPlan({ plan, cap, choices: { [name]: "keep" }, uses: { endBy: "2028-29", uses: [{ ...use(`resign:x`, "re-sign", name, holdsOf[0]!.listed + 5_000_000, -1), hold: holdsOf[0]!.listed, priced: "rate" }] } });
    expect(dear.steps.find((x) => x.id === "resign-last")!.items[0]!.change).toBe(5_000_000);
    expect(dear.steps.find((x) => x.id === "resign-first")).toBeUndefined();
  });

  it("uses the room best first, one contract per team, each only while it fits", () => {
    const s0 = summerPlan({ plan, cap });
    const room = s0.steps.find((x) => x.id === "renounce")!.room[0]!;
    const list = [
      use("absorb:t1:a", "absorb", "A", 10_000_000, 3, "t1"),
      use("absorb:t1:b", "absorb", "B", 5_000_000, 2.5, "t1"),
      use("absorb:t2:c", "absorb", "C", room, 2, "t2"),
      use("fa:t3:d", "free-agent", "D", 4_000_000, 1, "t3"),
      use("fa:t3:e", "free-agent", "E", 1_000_000, -0.5, "t3"),
    ];
    const s = summerPlan({ plan, cap, uses: { endBy: "2028-29", uses: list } });
    expect(s.taken.map((u) => u.name)).toEqual(["A", "D"]);
    expect(s.passed.map((p) => p.use.name)).toEqual(["B", "C"]);
    expect(s.passed[0]!.why).toMatch(/one contract from t1/);
    expect(s.passed[1]!.why).toMatch(/does not fit/);
    const step = s.steps.find((x) => x.id === "room")!;
    expect(step.payroll[0]).toBe(s.steps.find((x) => x.id === "renounce")!.payroll[0]! + 14_000_000);
  });

  it("follows tonight's free-agency plan first (each graded with the ones before it signed), then the rest by grade", () => {
    const list = [use("absorb:t1:a", "absorb", "A", 10_000_000, 3, "t1"), use("fa:t3:d", "free-agent", "D", 4_000_000, 1, "t3"), { ...use("fa:t4:f", "free-agent", "F", 6_000_000, 2, "t4"), contract: { first: 6_000_000, raise: 0.05, seasons: 4 }, most: 8_000_000, restricted: { qo: 5_000_000 } }];
    const fill = { room: 50_000_000, steps: [{ key: "fa:t3:d", me: 1, next: 4_000_000, left: 46_000_000 }, { key: "fa:t4:f", me: 0.8, next: 6_000_000, left: 40_000_000 }], passed: [], note: "" };
    // F is an RFA (a fill saved before Dec 22 2026 could hold one): never counted on, whatever the order.
    const s = summerPlan({ plan, cap, uses: { endBy: "2028-29", uses: list, fill } });
    expect(s.taken.map((u) => u.name)).toEqual(["D", "A"]);
    expect(s.passed.find((p) => p.use.name === "F")!.why).toMatch(/^an RFA: t4 may match an offer sheet within 48 hours, and at his worth it would/);
    const items = s.steps.find((x) => x.id === "room")!.items;
    expect(items[1]!.text).toMatch(/^take A \(\$10\.0M, through 2028-29\) from t1: \+3\.00 a game after salary$/);
    const { restricted: _rfa, ...unrestricted } = list[2]!;
    const signed = summerPlan({ plan, cap, uses: { endBy: "2028-29", uses: [unrestricted, list[0]!], fill: { ...fill, steps: [fill.steps[1]!] } } });
    expect(signed.steps.find((x) => x.id === "room")!.items[0]!.text).toMatch(/^sign F \(4 seasons from \$6\.00M, up to \$8\.00M still gains, from t4\): \+0\.80 a game after salary$/);
    expect(s.steps.find((x) => x.id === "room")!.note).toMatch(/free-agency plan's order/);
  });

  it("signs the picks after the room, and ends with the exceptions and the floor", () => {
    const s = summerPlan({ plan, cap, exceptions: { mle: 15_044_000, bae: 5_000_000, baeUsed: false } });
    const ids = s.steps.map((x) => x.id);
    expect(ids.indexOf("picks")).toBeGreaterThan(ids.indexOf("renounce"));
    expect(ids.at(-1)).toBe("rest");
    const picks = s.steps.find((x) => x.id === "picks")!;
    expect(picks.items.map((i) => i.change)).toEqual(plan.picks.map((p) => p.salary[0]));
    expect(s.final[0]!.payroll).toBe(picks.payroll[0]);
    const rest = s.steps.find((x) => x.id === "rest")!.items.map((i) => i.text).join(" ");
    expect(rest).toMatch(/full MLE, about \$15\.0M/);
    if (s.final[0]!.floorGap > 0) expect(rest).toMatch(/below the floor/);
    expect(s.summary).toMatch(/^2027-28: \d+ holds/);
  });
});
