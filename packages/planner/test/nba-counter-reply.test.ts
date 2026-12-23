/**
 * The counter-offer autopilot's draft (Kyle, Dec 6 2026: "when someone counters a pitch, it drafts a short reply for
 * your one tap"): accept a legal counter that gains the Hawks, counter with the Brainstorm's versions otherwise, decline
 * when nothing is left; never an untouchable player, never a trade the salary check rejects, never blind on a name it
 * could not read. Small made-up rosters, as the brainstorm's own tests.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type BrainstormAsset, type BrainstormInput, type BrainstormTeam, type OfferVersion, acceptMessage, counterMessage, draftCounterReply, gainOf, gradeTrade, parseTradeRules, untouchableIn } from "../src";

const root = new URL("../../../", import.meta.url).pathname;
const rules = parseTradeRules(JSON.parse(readFileSync(root + "leagues/hawks/front-office.json", "utf8")).trades, 5)!;

const player = (id: string, values: number[], extra: Partial<BrainstormAsset> = {}): BrainstormAsset => ({ id, name: extra.name ?? id, kind: "player", values, ...extra });
const pick = (year: number, round: 1 | 2, from: string, values: number[], fromTimeline?: BrainstormTeam["timeline"]): BrainstormAsset => ({ id: `pick:${year}|${round}|${from}`, name: `${year} ${round === 1 ? "1st" : "2nd"} (${from})`, kind: "pick", values, pick: { year, round, from, ...(fromTimeline ? { fromTimeline } : {}) } });
const depth = (prefix: string, n: number, v: number, salary: number) => Array.from({ length: n }, (_, i) => player(`${prefix}${i}`, [v, v, v, v, v], { name: `${prefix.toUpperCase()} Depth${i}`, salary, through: "2028-29", age: 27 }));

const me = (): BrainstormInput["me"] => ({
  name: "Atlanta Hawks",
  players: [
    player("kuz", [1200, 900, 600, 300, 100], { name: "Kyle Kuzma", salary: 35_000_000, through: "2026-27", age: 31 }),
    player("pet", [1300, 1500, 1700, 1600, 1500], { name: "Darryn Peterson", salary: 13_195_320, through: "2030-31", age: 20 }),
    ...depth("a", 6, 800, 5_000_000),
  ],
  picks: [pick(2027, 1, "ATL", [0, 629, 826, 901, 893], "rebuilder"), pick(2027, 2, "ATL", [0, 161, 219, 225, 236], "rebuilder")],
});

const contender = (): BrainstormTeam => ({
  teamId: "con",
  name: "Contender",
  timeline: "contender",
  payroll: 205_000_000,
  players: [...depth("c", 7, 900, 6_000_000), player("kid", [300, 500, 800, 1000, 1100], { name: "Kid Prospect", age: 21, salary: 3_000_000 }), player("vet", [700, 400, 100, 0, 0], { name: "Old Vet", age: 34, salary: 30_000_000, through: "2026-27" })],
  picks: [pick(2027, 1, "CON", [0, 629, 826, 901, 893], "contender"), pick(2028, 1, "CON", [0, 0, 629, 826, 901], "contender"), pick(2027, 2, "CON", [0, 161, 219, 225, 236], "contender")],
  shopping: [],
});

const legal: BrainstormInput["salary"] = () => ({ verdict: "legal" });
const input = (over: Partial<BrainstormInput> = {}): BrainstormInput => ({ me: me(), teams: [contender()], rules, decay: 0.9, gamesLeft: 60, currentSeason: "2026-27", date: "2026-12-07", salary: legal, ...over });

/** An offer version (Kyle's side as give) as the offer reader writes it. */
const ov = (give: string[], get: string[], names: { give: string[]; get: string[] }): OfferVersion => ({
  give: give.filter((g) => !g.includes("|")),
  get: get.filter((g) => !g.includes("|")),
  givePicks: give.filter((g) => g.includes("|")),
  getPicks: get.filter((g) => g.includes("|")),
  giveNames: names.give,
  getNames: names.get,
  unresolvedPicks: [],
});

const base = { teamId: "con", teamName: "Contender", untouchable: ["Darryn Peterson"], floor: 0 };
const pitched = ov(["kuz"], ["2027|1|CON", "kid"], { give: ["Kyle Kuzma"], get: ["2027 1st (CON)", "Kid Prospect"] });

describe("gradeTrade", () => {
  it("grades a trade as written, picks by key, and lists what it could not find", () => {
    const g = gradeTrade(input(), { teamId: "con", give: ["kuz"], get: ["pick:2027|1|CON"] });
    expect(g.missing).toEqual([]);
    expect(g.version).toMatchObject({ label: "theirs", giveNames: ["Kyle Kuzma"], getNames: ["2027 1st (CON)"], salary: { verdict: "legal" } });
    expect(gradeTrade(input(), { teamId: "con", give: ["kuz"], get: ["nobody"] })).toEqual({ missing: ["nobody"] });
    expect(gradeTrade(input(), { teamId: "zzz", give: ["kuz"], get: ["kid"] })).toEqual({ missing: [] });
  });

  it("never withholds salary to make an illegal trade pass", () => {
    const illegal: BrainstormInput["salary"] = (_t, _g, _get, withheld) => (withheld ? { verdict: "legal" } : { verdict: "illegal", note: "over the matching allowance", excess: 1_000_000 });
    const g = gradeTrade(input({ salary: illegal }), { teamId: "con", give: ["kuz"], get: ["vet"] });
    expect(g.version?.salary.verdict).toBe("illegal");
    expect(g.version?.withheld).toBeUndefined();
  });
});

describe("draftCounterReply", () => {
  it("accepts a legal counter that gains the Hawks, naming the trade", () => {
    const theirs = ov(["kuz"], ["2027|1|CON"], { give: ["Kyle Kuzma"], get: ["2027 1st (CON)"] });
    const grade = gradeTrade(input(), { teamId: "con", give: ["kuz"], get: ["pick:2027|1|CON"] }).version!;
    expect(gainOf(grade)).toBeGreaterThanOrEqual(0);
    const d = draftCounterReply(input(), { ...base, theirs: [theirs], pitched })!;
    expect(d.reply).toBe("accept");
    expect(d.message).toBe("Deal: Kyle Kuzma for 2027 1st (CON). Send it over and I'll accept.");
    expect(d.message).toBe(acceptMessage(grade));
    expect(d.why[0]).toMatch(/^Accept: their counter is legal and gains you \+/);
  });

  it("an accept whose legal rests on their unread mid-level says so second, and carries it on (audit D-16)", () => {
    const cond = "Contender: legal if its mid-level has at least $35M unused";
    const conditional: BrainstormInput["salary"] = () => ({ verdict: "legal", note: cond, condition: cond });
    const theirs = ov(["kuz"], ["2027|1|CON"], { give: ["Kyle Kuzma"], get: ["2027 1st (CON)"] });
    const d = draftCounterReply(input({ salary: conditional }), { ...base, theirs: [theirs], pitched })!;
    expect(d.reply).toBe("accept");
    expect(d.condition).toBe(cond);
    expect(d.why[1]).toBe(`Before you approve: this is legal only on a condition the system cannot see. ${cond}`);
    expect(draftCounterReply(input(), { ...base, theirs: [theirs], pitched })!.condition).toBeUndefined();
  });

  it("picks the best of several versions for Kyle", () => {
    const worse = ov(["kuz"], ["2027|2|CON"], { give: ["Kyle Kuzma"], get: ["2027 2nd (CON)"] });
    const better = ov(["kuz"], ["2027|1|CON"], { give: ["Kyle Kuzma"], get: ["2027 1st (CON)"] });
    const d = draftCounterReply(input(), { ...base, theirs: [worse, better], pitched })!;
    expect(d.reply).toBe("accept");
    expect(d.getNames).toEqual(["2027 1st (CON)"]);
    expect(d.why[1]).toMatch(/^Their best version for you: /);
  });

  it("counters when their counter loses value, with a Brainstorm version that is neither theirs nor the pitch", () => {
    // Kuzma and the Hawks' own 1st for their old vet: a loss for the Hawks.
    const theirs = ov(["kuz", "2027|1|ATL"], ["vet"], { give: ["Kyle Kuzma", "2027 1st (ATL)"], get: ["Old Vet"] });
    const grade = gradeTrade(input(), { teamId: "con", give: ["kuz", "pick:2027|1|ATL"], get: ["vet"] }).version!;
    expect(gainOf(grade)).toBeLessThan(0);
    const d = draftCounterReply(input(), { ...base, theirs: [theirs], pitched })!;
    expect(d.reply).toBe("counter");
    expect(d.message).toBe(counterMessage(d.ours!));
    // Kuzma's deal ends this season: an expiring vet's counter asks for no first (Dec 8 2026, fix 1).
    expect(d.message).toBe("Can't do that one. Would you do Kyle Kuzma for C Depth0 + 2027 2nd (CON)?");
    expect(gainOf(d.ours!)).toBeGreaterThanOrEqual(0);
    expect(d.ours!.salary.verdict).toBe("legal");
    expect(d.why[0]).toMatch(/^Counter: it costs you/);
    // The pitch itself is never offered again.
    const asPitched = draftCounterReply(input(), { ...base, theirs: [theirs], pitched: ov(["kuz"], ["c0", "2027|2|CON"], { give: ["Kyle Kuzma"], get: ["C Depth0", "2027 2nd (CON)"] }) })!;
    expect(asPitched.message).not.toBe(d.message);
  });

  it("never accepts an untouchable player, and says he isn't available when nothing else works", () => {
    const theirs = ov(["pet"], ["2027|1|CON", "2028|1|CON"], { give: ["Darryn Peterson"], get: ["2027 1st (CON)", "2028 1st (CON)"] });
    const d = draftCounterReply(input(), { ...base, theirs: [theirs] })!;
    expect(untouchableIn(d.giveNames, base.untouchable)).toBeUndefined();
    expect(d.why[0]).toMatch(/Darryn Peterson, who is untouchable/);
    expect(d.reply).toBe("decline");
    expect(d.message).toBe("Darryn Peterson isn't available.");
  });

  it("reads the untouchable list by the system's one matcher: an initial, a suffix, an accent (audit H-17)", () => {
    const list = ["Darryn Peterson", "Nikola Jokić"];
    expect(untouchableIn(["Kyle Kuzma", "D. Peterson"], list)).toBe("D. Peterson");
    expect(untouchableIn(["Darryn Peterson Jr."], list)).toBe("Darryn Peterson Jr.");
    expect(untouchableIn(["Nikola Jokic"], list)).toBe("Nikola Jokic");
    expect(untouchableIn(["Drew Peterson", "Kyle Kuzma"], list)).toBeUndefined();
    expect(untouchableIn(["Drew Peterson"], ["Peterson"])).toBe("Drew Peterson");
  });

  it("never accepts a counter the salary check rejects", () => {
    const strict: BrainstormInput["salary"] = (_t, _give, get) => (get.some((a) => a.id === "vet") ? { verdict: "illegal", note: "over the matching allowance" } : { verdict: "legal" });
    const theirs = ov(["a0"], ["vet"], { give: ["A Depth0"], get: ["Old Vet"] });
    const d = draftCounterReply(input({ salary: strict }), { ...base, theirs: [theirs], pitched })!;
    expect(d.reply).not.toBe("accept");
    expect(d.why[0]).toMatch(/^Counter: it fails the CBA's salary check \(over the matching allowance\)/);
    expect(d.reply).toBe("counter");
  });

  it("never accepts blind: a counter it could not read whole gets no draft", () => {
    const theirs = ov(["kuz"], ["2027|1|CON"], { give: ["Kyle Kuzma"], get: ["2027 1st (CON)"] });
    expect(draftCounterReply(input(), { ...base, theirs: [theirs], pitched, unread: ["Smitty"] })).toBeUndefined();
    // A bad counter is still countered, the unread name noted.
    const bad = ov(["kuz", "2027|1|ATL"], ["vet"], { give: ["Kyle Kuzma", "2027 1st (ATL)"], get: ["Old Vet"] });
    const d = draftCounterReply(input(), { ...base, theirs: [bad], pitched, unread: ["Smitty"] })!;
    expect(d.reply).toBe("counter");
    expect(d.why.join(" ")).toMatch(/Not read in their counter \(never guessed\): Smitty/);
  });

  it("declines when no counter is left, and keeps every message short", () => {
    const none: BrainstormInput["salary"] = () => ({ verdict: "illegal", note: "nothing matches" });
    const theirs = ov(["kuz"], ["vet"], { give: ["Kyle Kuzma"], get: ["Old Vet"] });
    const d = draftCounterReply(input({ salary: none }), { ...base, theirs: [theirs], pitched })!;
    expect(d.reply).toBe("decline");
    expect(d.message).toBe("That one doesn't work under the cap for me.");
    expect(d.give).toEqual([]);
    for (const m of [d.message, acceptMessage({ giveNames: ["A"], getNames: ["B"] }), counterMessage({ giveNames: ["A"], getNames: ["B"] })]) expect(m.length).toBeLessThan(120);
  });
});
