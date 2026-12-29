/**
 * The Hawks' trade brainstorm (Kyle, Oct 31 2026; docs/TRADE-BRAINSTORM.md) on small made-up rosters: the three
 * versions, Kyle's rules (the sell list, Peterson untouchable, picks back, withholding flagged), the three kinds, his
 * reactions, and the digest's groups. Every version's numbers equal the Trades page's dynasty grade.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type BrainstormAsset, type BrainstormInput, type BrainstormTeam, type TradeReaction, brainstormLine, brainstormTrades, decayWeights, gradeNbaDynastyTrade, isCurrency, parseTradeRules } from "../src";
import { type BuyerRow, type Candidate, beforeValueCache, byPicksFirst, dpePickups, dumpNote, dumpOk, firstLegal, gradeTrade, inquiryCounters, MAX_TAKE_BACK } from "../src/nba/brainstorm";
import { marketTrades } from "../src";

const root = new URL("../../../", import.meta.url).pathname;
const rules = parseTradeRules(JSON.parse(readFileSync(root + "leagues/hawks/front-office.json", "utf8")).trades, 5)!;

const player = (id: string, values: number[], extra: Partial<BrainstormAsset> = {}): BrainstormAsset => ({ id, name: extra.name ?? id, kind: "player", values, ...extra });
const pick = (year: number, round: 1 | 2, from: string, values: number[], fromTimeline?: BrainstormTeam["timeline"]): BrainstormAsset => ({ id: `pick:${year}|${round}|${from}`, name: `${year} ${round === 1 ? "1st" : "2nd"} (${from})`, kind: "pick", values, pick: { year, round, from, ...(fromTimeline ? { fromTimeline } : {}) } });
const depth = (prefix: string, n: number, v: number, salary: number) => Array.from({ length: n }, (_, i) => player(`${prefix}${i}`, [v, v, v, v, v], { salary, through: "2028-29", age: 27 }));

function me(): BrainstormInput["me"] {
  return {
    name: "Atlanta Hawks",
    players: [
      player("kuz", [1200, 900, 600, 300, 100], { name: "Kyle Kuzma", salary: 35_000_000, through: "2026-27", age: 31 }),
      player("pet", [1300, 1500, 1700, 1600, 1500], { name: "Darryn Peterson", salary: 13_195_320, through: "2030-31", age: 20 }),
      player("cam", [0, 300, 300, 200, 0], { name: "Cameron Thomas", salary: 24_150_000, through: "2028-29", age: 25 }),
      ...depth("a", 6, 800, 5_000_000),
    ],
    picks: [pick(2027, 1, "ATL", [0, 629, 826, 901, 893], "rebuilder"), pick(2028, 1, "ATL", [0, 0, 629, 826, 901], "rebuilder"), pick(2029, 1, "CLE", [0, 0, 0, 629, 826], "middle"), pick(2027, 2, "ATL", [0, 161, 219, 225, 236], "rebuilder")],
  };
}

const contender = (): BrainstormTeam => ({
  teamId: "con",
  name: "Contender",
  timeline: "contender",
  payroll: 205_000_000,
  players: [...depth("c", 7, 900, 6_000_000), player("kid", [300, 500, 800, 1000, 1100], { name: "Kid", age: 21, salary: 3_000_000 })],
  picks: [pick(2027, 1, "CON", [0, 629, 826, 901, 893], "contender"), pick(2028, 1, "CON", [0, 0, 629, 826, 901], "contender"), pick(2027, 2, "CON", [0, 161, 219, 225, 236], "contender")],
  shopping: [],
});

const seller = (): BrainstormTeam => ({
  teamId: "sel",
  name: "Seller",
  timeline: "middle",
  payroll: 180_000_000,
  // A thin roster (a seller): the picks and a vet coming back reach its lineup.
  // Its young core (`YOUNG_CORE`: the two best rising players) is never asked for; Young Star is the next one.
  players: [
    ...depth("s", 5, 600, 6_000_000),
    player("star", [900, 1200, 1500, 1700, 1800], { name: "Young Star", age: 22, salary: 14_000_000 }),
    player("core1", [1000, 1400, 1800, 2000, 2100], { name: "Franchise One", age: 21, salary: 12_000_000 }),
    player("core2", [950, 1300, 1700, 1900, 2000], { name: "Franchise Two", age: 20, salary: 10_000_000 }),
  ],
  picks: [],
  shopping: ["Young Star"],
});

const apron = (): BrainstormTeam => ({
  teamId: "apr",
  name: "Apron",
  timeline: "middle",
  payroll: 230_000_000,
  players: [...depth("p", 7, 850, 8_000_000), player("bad", [200, 150, 100, 50, 0], { name: "Bad Deal", salary: 30_000_000, age: 32 })],
  picks: [pick(2027, 1, "APR", [0, 629, 826, 901, 893], "middle"), pick(2027, 2, "APR", [0, 161, 219, 225, 236], "middle")],
  shopping: [],
});

const base = (over: Partial<BrainstormInput> = {}): BrainstormInput => ({ me: me(), teams: [contender(), seller(), apron()], rules, decay: 0.9, gamesLeft: 72, currentSeason: "2026-27", apron2: 221_686_000, date: "2026-10-31", ...over });
const seasons = [2027, 2028, 2029, 2030, 2031];

describe("the Hawks' trade brainstorm", () => {
  it("sells an expiring vet in three versions: ask > expected > walk-away for me, the expected costing them nothing", () => {
    const b = brainstormTrades(base());
    const idea = b.ideas.find((i) => i.kind === "sell" && i.focus.name === "Kyle Kuzma" && i.teamId === "con")!;
    expect(idea).toBeDefined();
    expect(idea.tags).toContain("contender");
    const by = Object.fromEntries(idea.versions.map((v) => [v.label, v]));
    expect(by.expected!.themPerGame).toBeGreaterThanOrEqual(0);
    expect(by.expected!.mePerGame).toBeGreaterThanOrEqual(0);
    if (by.ask) expect(by.ask.mePerGame).toBeGreaterThan(by.expected!.mePerGame);
    if (by["walk-away"]) {
      expect(by["walk-away"].mePerGame).toBeLessThan(by.expected!.mePerGame);
      expect(by["walk-away"].mePerGame).toBeGreaterThanOrEqual(0);
    }
    expect(idea.redTeam.join(" ")).toMatch(/contender: its firsts are likely late picks/);
    expect(idea.rebuttal).toMatch(/Stay the course/);
    expect(brainstormLine(idea)).toMatch(/^Contender: Kyle Kuzma for /);
  });

  it("every version's numbers are the Trades page's dynasty grade: mine by Kyle's weights and by today's; theirs by their window, their currency by the league's", () => {
    const input = base();
    const b = brainstormTrades(input);
    const teams = new Map(input.teams.map((t) => [t.teamId, t]));
    const all = [...input.me.players, ...input.me.picks];
    const games = [72, 82, 82, 82, 82];
    const den = (w: readonly number[]) => w.reduce((t, x, s) => t + x * games[s]!, 0);
    const leagueW = decayWeights(0.9, 5);
    let currencyChecked = 0;
    for (const idea of b.ideas) {
      const team = teams.get(idea.teamId)!;
      const theirs = [...team.players, ...team.picks];
      const timelineW = decayWeights({ contender: 0.5, middle: 0.8, rebuilder: 0.9 }[team.timeline], 5);
      for (const v of idea.versions) {
        const give = v.give.map((id) => all.find((a) => a.id === id)!);
        const get = v.get.map((id) => theirs.find((a) => a.id === id)!);
        const grade = (gv: typeof give, gt: typeof get, weights: readonly number[]) =>
          gradeNbaDynastyTrade(
            { roster: [...input.me.players, ...gv.filter((a) => a.kind === "pick")], gives: gv.map((a) => a.id) },
            { roster: [...team.players, ...gt.filter((a) => a.kind === "pick")], gives: gt.map((a) => a.id) },
            { seasons, weights: [...weights], gamesLeft: 72 },
          );
        expect(grade(give, get, rules.weights).my.perGame).toBeCloseTo(v.mePerGame, 1);
        expect(grade(give, get, leagueW).my.perGame).toBeCloseTo(v.mePerGameToday, 1);
        // Their side (Kyle, Nov 5 2026): the trade without its currency by their window, plus what the currency adds by
        // the league's, in their window's points a game. A rebuilder's window is the league's: the Trades page's figure.
        const cur = (a: (typeof give)[number]) => isCurrency(input, a);
        const rest = grade(give.filter((a) => !cur(a)), get.filter((a) => !cur(a)), timelineW).their.perGame * den(timelineW);
        const currency = (grade(give, get, leagueW).their.perGame - grade(give.filter((a) => !cur(a)), get.filter((a) => !cur(a)), leagueW).their.perGame) * den(leagueW);
        expect((rest + currency) / den(timelineW)).toBeCloseTo(v.themPerGame, 1);
        // The Trades page's own grade with their window (Nov 5 2026: "Trades page matches brainstorm") gives the same.
        const page = gradeNbaDynastyTrade(
          { roster: [...input.me.players, ...give.filter((a) => a.kind === "pick")], gives: give.map((a) => a.id) },
          { roster: [...team.players, ...get.filter((a) => a.kind === "pick")], gives: get.map((a) => a.id) },
          { seasons, weights: rules.weights, gamesLeft: 72, theirs: { weights: timelineW, timeline: team.timeline, currency: { isCurrency: (a) => isCurrency(input, a as (typeof give)[number]), weights: leagueW } } },
        );
        expect(page.their.perGame).toBeCloseTo(v.themPerGame, 2); // the version keeps two decimals
        expect(page.my.perGame).toBeCloseTo(v.mePerGame, 1);
        if (team.timeline === "rebuilder" || ![...give, ...get].some(cur)) expect(grade(give, get, timelineW).their.perGame).toBeCloseTo(v.themPerGame, 1);
        else currencyChecked++;
      }
    }
    expect(currencyChecked).toBeGreaterThan(0);
  });

  it("prices a contender's picks and young players at the league's window, and asks at most one first (two in the ask)", () => {
    const input = base();
    const b = brainstormTrades(input);
    for (const idea of b.ideas.filter((i) => i.kind !== "buy")) {
      for (const v of idea.versions) expect(v.getNames.filter((n) => / 1st /.test(n)).length).toBeLessThanOrEqual(v.label === "ask" ? 2 : 1);
    }
    // The contender's 2027 1st alone, for Kuzma: by its x0.5 window the pick was nearly free to it (2027 plays from
    // 2027-28: 0.5, 0.25, 0.125, 0.0625); at the league's x0.9 it costs what it costs any team.
    const team = input.teams.find((t) => t.teamId === "con")!;
    const kuz = input.me.players.find((a) => a.name === "Kyle Kuzma")!;
    const first = team.picks.find((p) => p.pick?.year === 2027 && p.pick.round === 1)!;
    const byTimeline = gradeNbaDynastyTrade({ roster: input.me.players, gives: [kuz.id] }, { roster: [...team.players, first], gives: [first.id] }, { seasons, weights: decayWeights(0.5, 5), gamesLeft: 72 }).their.perGame;
    // The pick's cost to them in weighted points (per game × the window's games): over three times as much at x0.9.
    const games = [72, 82, 82, 82, 82];
    const cost = (w: readonly number[]) => -gradeNbaDynastyTrade({ roster: input.me.players, gives: [] }, { roster: [...team.players, first], gives: [first.id] }, { seasons, weights: [...w], gamesLeft: 72 }).their.perGame * w.reduce((t, x, s) => t + x * games[s]!, 0);
    expect(cost(decayWeights(0.5, 5))).toBeGreaterThan(0);
    expect(cost(decayWeights(0.9, 5))).toBeGreaterThan(3 * cost(decayWeights(0.5, 5)));
    // By the timeline alone Kuzma for that first was a gain for them; the brainstorm no longer counts it so.
    expect(byTimeline).toBeGreaterThan(0);
  });

  it("never offers an untouchable whose name is spelled another way on the platform (audit H-17)", () => {
    // Fantrax carries a suffix and no accent; the front office's list an accent and no suffix.
    const fx = me();
    const renamed = { ...fx, players: fx.players.map((p) => (p.name === "Kyle Kuzma" ? { ...p, name: "Kyle Kuzma Jr." } : p)) };
    const listed = { ...rules, untouchable: ["Darryn Peterson", "Kylé Kuzma"] };
    const b = brainstormTrades(base({ me: renamed, rules: listed }));
    const given = b.ideas.flatMap((i) => i.versions.flatMap((v) => v.giveNames));
    expect(given).not.toContain("Kyle Kuzma Jr.");
    expect(b.ideas.filter((i) => i.kind === "sell").map((i) => i.focus.name)).not.toContain("Kyle Kuzma Jr.");
    // Without his name on the list he is sold, as the test below shows: the list is what holds him.
    expect(brainstormTrades(base({ me: renamed })).ideas.some((i) => i.focus.name === "Kyle Kuzma Jr.")).toBe(true);
    // An inquiry about him gets no counter either.
    const kuz = renamed.players.find((p) => p.name === "Kyle Kuzma Jr.")!;
    expect(inquiryCounters(base({ me: renamed, rules: listed }), { teamId: base().teams[0]!.teamId, focusId: kuz.id })).toMatchObject({ untouchable: true, versions: [] });
  });

  it("never offers Darryn Peterson, and sells the contracts ending this season plus Cam Thomas by name", () => {
    const b = brainstormTrades(base());
    expect(b.ideas.flatMap((i) => i.versions.flatMap((v) => v.giveNames))).not.toContain("Darryn Peterson");
    const sold = new Set(b.ideas.filter((i) => i.kind === "sell").map((i) => i.focus.name));
    expect([...sold].sort()).toEqual(["Cameron Thomas", "Kyle Kuzma"].filter((n) => sold.has(n)).sort());
    expect(sold.has("Kyle Kuzma")).toBe(true);
    expect(b.notes[0]).toMatch(/to sell \(Kyle Kuzma, Cameron Thomas\).*untouchable: Darryn Peterson/);
  });

  it("buys a shopped player who fits 2029-30 with picks and expiring salary; the walk-away pays them more", () => {
    const b = brainstormTrades(base());
    const idea = b.ideas.find((i) => i.kind === "buy" && i.focus.name === "Young Star")!;
    expect(idea).toBeDefined();
    expect(idea.tags).toContain("trade-block");
    expect(idea.notes[0]).toMatch(/trade block/);
    const by = Object.fromEntries(idea.versions.map((v) => [v.label, v]));
    expect(by.expected!.getNames).toEqual(["Young Star"]);
    expect(by.expected!.themPerGame).toBeGreaterThanOrEqual(0);
    if (by["walk-away"]) expect(by["walk-away"].themPerGame).toBeGreaterThan(by.expected!.themPerGame);
    for (const v of idea.versions) expect(v.giveNames.every((n) => n !== "Darryn Peterson" && (n.includes("(") || ["Kyle Kuzma", "Cameron Thomas"].includes(n)))).toBe(true);
  });

  it("late in a season a young player falling off his 82-game pace is not 'rising' (audit BUG-061)", () => {
    // 10 games left: 150 rest-of-season points is a 1,230-point pace, above his 900 in 2029-30. The old filter compared
    // 900 with the 150 (two scales) and offered him back as a rising young player.
    const decliner = player("dec", [150, 1100, 1000, 900, 800], { name: "Decliner", age: 23, salary: 2_000_000 });
    const riser = player("ris", [50, 700, 900, 1100, 1200], { name: "Riser", age: 22, salary: 2_000_000 });
    const team = (p: BrainstormAsset): BrainstormTeam => ({ teamId: `t-${p.id}`, name: `T ${p.name}`, timeline: "contender", players: [...depth("d", 5, 600, 6_000_000), p], picks: [], shopping: [] });
    const input = base({ gamesLeft: 10, teams: [team(decliner), team(riser)] });
    const b = brainstormTrades(input);
    const gets = b.ideas.filter((i) => i.kind === "sell").flatMap((i) => i.versions.flatMap((v) => v.getNames));
    expect(gets).not.toContain("Decliner");
    // 50 over 10 games is a 410 pace: 1,100 in 2029-30 is rising. (A contender no longer offers him back for free: a
    // rising player is currency, priced at the league's window since Nov 5 2026, so the rule is checked directly.)
    expect(isCurrency(input, riser)).toBe(true);
    expect(isCurrency(input, decliner)).toBe(false);
  });

  it("a young player with no value at all is not rising currency (audit BUG-128)", () => {
    // A G-League stash or a name nothing matched: every season 0, so 0 ≥ a pace of 0 called him rising.
    const stash = player("gl", [0, 0, 0, 0, 0], { name: "G League", age: 22 });
    expect(isCurrency(base(), stash)).toBe(false);
    expect(isCurrency(base({ gamesLeft: 0 }), stash)).toBe(false);
    // A 22-year-old out for the season with a real value later still is.
    expect(isCurrency(base(), player("inj", [0, 600, 800, 900, 900], { name: "Hurt Kid", age: 22 }))).toBe(true);
    // And a pick always is.
    expect(isCurrency(base(), pick(2029, 2, "ATL", [0, 0, 0, 0, 0], "rebuilder"))).toBe(true);
  });

  it("counts the compete season's place in the window from the current season (audit BUG-061)", () => {
    // In 2027-28, 2029-30 is the window's third season (index 2), and the texts name the seasons that apply.
    const shopped: BrainstormTeam = { ...seller(), players: [...depth("s", 5, 600, 6_000_000), player("star", [900, 1200, 1500, 0, 0], { name: "Young Star", age: 22, salary: 14_000_000 })] };
    const next = brainstormTrades(base({ currentSeason: "2027-28", teams: [contender(), shopped] }));
    expect(next.ideas.some((i) => i.kind === "buy" && i.focus.name === "Young Star")).toBe(true);
    // Index 3 (2030-31 from 2027-28) holds 0 for him: counted from 2026-27 he would not fit.
    expect(brainstormTrades(base({ currentSeason: "2027-28", competeSeason: 2031, teams: [contender(), shopped] })).ideas.some((i) => i.kind === "buy" && i.focus.name === "Young Star")).toBe(false);
    const sell = next.ideas.find((i) => i.kind === "sell" && i.focus.name === "Kyle Kuzma")!;
    expect(sell.redTeam[0]).toMatch(/selling now costs the 2027-28 lineup/);
    expect(sell.rebuttal).toMatch(/lasts into 2029-30/);
    expect(brainstormTrades(base({ competeSeason: 2031 })).ideas.find((i) => i.kind === "sell")!.rebuttal).toMatch(/lasts into 2030-31/);
  });

  it("absorbs a bad contract from a team over apron 2, picks attached, sending only expiring or sell-list salary", () => {
    const b = brainstormTrades(base());
    const idea = b.ideas.find((i) => i.kind === "absorb" && i.focus.name === "Bad Deal")!;
    expect(idea).toBeDefined();
    expect(idea.tags).toContain("apron-2");
    for (const v of idea.versions) {
      expect(v.getNames[0]).toBe("Bad Deal");
      expect(v.giveNames.every((n) => ["Kyle Kuzma", "Cameron Thomas"].includes(n))).toBe(true);
    }
    expect(idea.redTeam[0]).toMatch(/Taking Bad Deal adds \$30\.0M this season \(his contract's length is not read yet/);
  });

  it("an absorb asks no more picks than this league has paid to move a player (Dec 29 2026, the caps of Kyle's card)", () => {
    const firsts = (names: readonly string[]) => names.filter((n) => / 1st /.test(` ${n} `)).length;
    const seconds = (names: readonly string[]) => names.filter((n) => / 2nd /.test(` ${n} `)).length;
    // Bad Deal is worth a little more here, and Apron has two 2nds: with no trade read, the ask is Apron's 1st.
    const team: BrainstormTeam = { ...apron(), players: [...depth("p", 7, 850, 8_000_000), player("bad", [800, 700, 500, 300, 0], { name: "Bad Deal", salary: 30_000_000, age: 32 })], picks: [pick(2027, 1, "APR", [0, 629, 826, 901, 893], "middle"), pick(2027, 2, "APR", [0, 161, 219, 225, 236], "middle"), pick(2028, 2, "APR", [0, 0, 161, 219, 225], "middle")] };
    const absorbOf = (over: Partial<BrainstormInput>) => brainstormTrades(base({ teams: [contender(), seller(), team], ...over })).ideas.find((i) => i.kind === "absorb" && i.focus.name === "Bad Deal");
    expect(absorbOf({})!.versions.some((v) => firsts(v.getNames) > 0)).toBe(true);
    // A dump here went for two 2nds (Contender sent c0 and two 2nds for a lesser player, no pick back): seconds only.
    const market = marketTrades([{ at: "1", text: ":left_right_arrow: *Trade* — Contender send c0, 2030 2nd (CON), 2031 2nd (CON) to Seller for s0. /nba/trades" }]);
    const capped = absorbOf({ market })!;
    expect(capped).toBeDefined();
    for (const v of capped.versions) {
      expect(firsts(v.getNames)).toBe(0);
      expect(seconds(v.getNames)).toBeLessThanOrEqual(2);
    }
    expect(capped.notes.join(" ")).toMatch(/seconds only, 2 2nds at most: in this league's 1 trades no team has paid a first to move a player/);
    // At one 2nd, taking $30M for so little is no gain: no absorb at all, never one that asks more.
    const one = marketTrades([{ at: "1", text: ":left_right_arrow: *Trade* — Contender send c0, 2030 2nd (CON) to Seller for s0. /nba/trades" }]);
    const less = absorbOf({ market: one });
    for (const v of less?.versions ?? []) expect(firsts(v.getNames) + Math.max(0, seconds(v.getNames) - 1)).toBe(0);
    // A league where a team paid a first and a 2nd to move a player: one of each at most; a 1st swap counts as a first.
    const paid = { trades: 1, firsts: 1, seconds: 1, comps: [] };
    const first = pick(2027, 1, "APR", [0, 629, 826, 901, 893]);
    const second = pick(2027, 2, "APR", [0, 161, 219, 225, 236]);
    const swap: BrainstormAsset = { ...first, id: "swap", terms: { kind: "swap", pick: first.pick!, with: { year: 2027, round: 1, from: "ATL" } } as never };
    expect(dumpOk(paid, [first, second])).toBe(true);
    expect(dumpOk(paid, [first, swap])).toBe(false);
    expect(dumpOk({ ...paid, firsts: 0 }, [swap])).toBe(false);
    expect(dumpOk(undefined, [first, swap])).toBe(true);
    expect(dumpNote(paid)).toBe("at most 1 first and 1 2nd: the most a team in this league has paid to move a player");
    expect(dumpNote({ trades: 3, firsts: 0, seconds: 0, comps: [] })).toBe("no pick asked: in this league's 3 trades no team has paid a pick to move a player");
  });

  it("withholds up to half the year-1 salary when a version only fails on salary, and flags it to ask the commissioner", () => {
    // Every team takes in at most $20M: Kuzma's $35M fails by $15M, within half of it; Cam Thomas's $24.15M by $4.15M.
    const salary: BrainstormInput["salary"] = (_team, give, _get, withheld) => {
      const incoming = give.reduce((s, a) => s + (a.salary ?? 0), 0) - (withheld?.amount ?? 0);
      return incoming <= 20_000_000 ? { verdict: "legal" } : { verdict: "illegal", note: "over 125%", excess: incoming - 20_000_000 };
    };
    const b = brainstormTrades(base({ salary }));
    const v = b.ideas.find((i) => i.kind === "sell" && i.focus.name === "Kyle Kuzma")!.versions.find((x) => x.label === "expected")!;
    expect(v.withheld).toEqual({ id: "kuz", name: "Kyle Kuzma", amount: 15_000_000 });
    expect(v.salary.verdict).toBe("unclear");
    expect(v.salary.note).toMatch(/withholds \$15\.0M of Kyle Kuzma's year-1 salary: ask the commissioner/);
    expect(b.ideas.find((i) => i.versions.some((x) => x.withheld))!.redTeam.join(" ")).toMatch(/Withholding salary/);
    // Past half (a $10M limit: $25M over), no withholding can save it: Kuzma is not sold alone.
    const tight: BrainstormInput["salary"] = (_t, give, _g, withheld) => {
      const incoming = give.reduce((s, a) => s + (a.salary ?? 0), 0) - (withheld?.amount ?? 0);
      return incoming <= 10_000_000 ? { verdict: "legal" } : { verdict: "illegal", excess: incoming - 10_000_000 };
    };
    expect(brainstormTrades(base({ salary: tight })).ideas.some((i) => i.kind === "sell" && i.focus.name === "Kyle Kuzma")).toBe(false);
  });

  describe("salary weighed (Kyle, Nov 22 2026: \"add salary to the brainstorm too\")", () => {
    // Every player's salary from his asset, each season through his deal's last season ("through"); picks have none.
    const all = [...me().players, ...contender().players, ...seller().players, ...apron().players];
    const end = (through: string | undefined) => (through ? Number(through.slice(0, 4)) - 2026 : 4);
    const salary = (id: string) => {
      const a = all.find((x) => x.id === id);
      return a?.salary == null ? undefined : [0, 1, 2, 3, 4].map((s) => (s <= end(a.through) ? a.salary! : 0));
    };
    const cost = (rank: boolean) => ({ salaryCost: { salary, perPoint: 15_000, rank } });

    it("in shadow my side ranks by the points alone, each version carrying its salary's cost", () => {
      const plain = brainstormTrades(base());
      const shadow = brainstormTrades(base(cost(false)));
      // Their side counts the salary they take on past this season whenever it is known (Dec 8 2026, fix 3), so the
      // versions may differ from the plain run; my side's ranking still ignores salary in shadow.
      for (const i of shadow.ideas) {
        const exp = i.versions.find((v) => v.label === "expected")!;
        expect(i.score).toBeGreaterThanOrEqual(exp.mePerGame - 0.6);
        expect(i.score).toBeLessThanOrEqual(exp.mePerGame + 0.2);
      }
      for (const v of shadow.ideas.flatMap((i) => i.versions)) {
        expect(v.salaryPerGame).toBeDefined();
        expect(v.mePerGameNet).toBeCloseTo(v.mePerGame - v.salaryPerGame!, 1);
        expect(v.salaryUnknown).toBeUndefined(); // picks are no unknown salary
      }
      expect(plain.ideas.every((i) => i.versions.every((v) => v.salaryPerGame === undefined))).toBe(true);
    });

    it("selling Kuzma takes $35M off this season only; absorbing the bad deal adds $30M: the net moves each way", () => {
      const shadow = brainstormTrades(base(cost(false)));
      const sell = shadow.ideas.find((i) => i.kind === "sell" && i.focus.name === "Kyle Kuzma" && i.teamId === "con")!.versions.find((v) => v.label === "expected")!;
      expect(sell.salaryBySeason![0]).toBeLessThanOrEqual(-35_000_000 + 9_000_000); // at most a young player's salary back
      expect(sell.salaryBySeason!.slice(1).every((d) => d >= 0)).toBe(true);
      expect(sell.mePerGameNet!).toBeGreaterThan(sell.mePerGame);
      const absorb = shadow.ideas.find((i) => i.kind === "absorb" && i.focus.name === "Bad Deal")!.versions.find((v) => v.label === "expected")!;
      expect(absorb.mePerGameNet!).toBeLessThan(absorb.mePerGame);
      // Ranked by the net, the sell climbs and the absorb falls.
      const ranked = brainstormTrades(base(cost(true)));
      const score = (b: typeof shadow, kind: string, focus: string) => b.ideas.find((i) => i.kind === kind && i.focus.name === focus)?.score;
      expect(score(ranked, "sell", "Kyle Kuzma")!).toBeGreaterThan(score(shadow, "sell", "Kyle Kuzma")!);
      const absorbed = score(ranked, "absorb", "Bad Deal");
      if (absorbed !== undefined) expect(absorbed).toBeLessThan(score(shadow, "absorb", "Bad Deal")!);
    });

    it("a withheld share of Kuzma's salary stays on my books this season", () => {
      const limit: BrainstormInput["salary"] = (_team, give, _get, withheld) => {
        const incoming = give.reduce((t, a) => t + (a.salary ?? 0), 0) - (withheld?.amount ?? 0);
        return incoming <= 20_000_000 ? { verdict: "legal" } : { verdict: "illegal", note: "over 125%", excess: incoming - 20_000_000 };
      };
      const free = brainstormTrades(base({ ...cost(false) })).ideas.find((i) => i.kind === "sell" && i.focus.name === "Kyle Kuzma")!;
      const kept = brainstormTrades(base({ salary: limit, ...cost(false) })).ideas.find((i) => i.kind === "sell" && i.focus.name === "Kyle Kuzma")!;
      const v = kept.versions.find((x) => x.label === "expected")!;
      expect(v.withheld?.amount).toBe(15_000_000);
      const same = free.versions.find((x) => x.give.join() === v.give.join() && x.get.join() === v.get.join());
      if (same) expect(v.salaryBySeason![0]).toBe(same.salaryBySeason![0]! + 15_000_000);
      else expect(v.salaryBySeason![0]).toBeGreaterThan(-35_000_000);
    });
  });

  it("follows Kyle's reactions: not now hides for 14 days, wrong team ranks lower, wrong player is never used, gives too much raises the floor", () => {
    const first = brainstormTrades(base());
    const sell = first.ideas.find((i) => i.kind === "sell" && i.focus.name === "Kyle Kuzma" && i.teamId === "con")!;
    const r = (reason: TradeReaction["reason"], extra: Partial<TradeReaction> = {}): TradeReaction => ({ key: sell.key, kind: "sell", teamId: "con", teamName: "Contender", focus: "Kyle Kuzma", reason, date: "2026-10-31", ...extra });
    const snoozed = brainstormTrades(base({ reactions: [r("not-now")] }));
    expect(snoozed.ideas.some((i) => i.key === sell.key)).toBe(false);
    expect(snoozed.snoozed).toEqual([{ key: sell.key, until: "2026-11-14" }]);
    expect(brainstormTrades(base({ reactions: [r("not-now")], date: "2026-11-14" })).ideas.some((i) => i.key === sell.key)).toBe(true);
    const lower = brainstormTrades(base({ reactions: [r("wrong-team")] })).ideas.find((i) => i.key === sell.key)!;
    expect(lower.score).toBeCloseTo(sell.score - 0.5, 2);
    const noKid = brainstormTrades(base({ reactions: [r("wrong-player", { player: "Kid" })] })).ideas.find((i) => i.key === sell.key);
    expect((noKid?.versions ?? []).flatMap((v) => v.getNames)).not.toContain("Kid");
    const pricier = brainstormTrades(base({ reactions: [r("gives-too-much")] })).ideas.find((i) => i.key === sell.key);
    if (pricier) {
      expect(pricier.notes.join(" ")).toMatch(/raised the least we take by 0\.25/);
      for (const v of pricier.versions) expect(v.mePerGame).toBeGreaterThanOrEqual(0.25 - 0.005);
    }
  });

  it("groups the best ideas per tag for the Monday digest, three at most each", () => {
    const b = brainstormTrades(base());
    expect(b.groups.contender.length).toBeGreaterThan(0);
    expect(b.groups["apron-2"].length).toBeGreaterThan(0);
    expect(b.groups["trade-block"].length).toBeGreaterThan(0);
    // Every sell, whatever the buyer (Nov 5 2026): the group the rebuilders' sells reach the digest through.
    expect(b.groups["sells-for-picks"].length).toBeGreaterThan(0);
    expect(b.ideas.filter((i) => i.kind === "sell").every((i) => i.tags.includes("sells-for-picks"))).toBe(true);
    expect(b.ideas.filter((i) => i.kind !== "sell").some((i) => i.tags.includes("sells-for-picks"))).toBe(false);
    for (const keys of Object.values(b.groups)) {
      expect(keys.length).toBeLessThanOrEqual(3);
      for (const k of keys) expect(b.ideas.some((i) => i.key === k)).toBe(true);
    }
  });
});

describe("the before-trade values worked out once per call (audit O-08)", () => {
  it("gives the same brainstorm, counters, grade and DPE list as working each one out again", () => {
    const inputs = [base(), base({ salaryCost: { perPoint: 1_000_000, rank: true, salary: () => [10_000_000, 10_000_000] } }), base({ dpe: { amount: 20_000_000 } as BrainstormInput["dpe"], salary: () => ({ verdict: "legal" }) as never })];
    const run = (input: BrainstormInput) => {
      const b = brainstormTrades(input);
      const sell = b.ideas.find((i) => i.kind === "sell");
      const counters = sell ? inquiryCounters(input, { teamId: sell.teamId, focusId: sell.focus.id }) : undefined;
      const v = sell?.versions[0];
      const grade = sell && v ? gradeTrade(input, { teamId: sell.teamId, give: v.give, get: v.get }) : undefined;
      return JSON.stringify({ b, counters, grade, dpe: dpePickups(input) });
    };
    for (const input of inputs) {
      const cached = run(input);
      beforeValueCache.enabled = false;
      try {
        expect(run(input)).toBe(cached);
      } finally {
        beforeValueCache.enabled = true;
      }
      expect(JSON.parse(cached).b.ideas.length).toBeGreaterThan(0);
      // Nothing is remembered between calls: the same input again, and after a roster's values change, is worked out anew.
      expect(run(input)).toBe(cached);
      const changed = { ...input, me: { ...input.me, players: input.me.players.map((a) => ({ ...a, values: a.values.map((x) => x * 2) })) } };
      const again = run(changed);
      beforeValueCache.enabled = false;
      try {
        expect(run(changed)).toBe(again);
      } finally {
        beforeValueCache.enabled = true;
      }
    }
  });
});

describe("firstLegal (audit, Nov 24)", () => {
  it("finds a legal version past the 40th candidate", () => {
    const team = seller();
    const cands: Candidate[] = Array.from({ length: 60 }, (_, i) => ({ give: [player(`g${i}`, [0, 0, 0, 0, 0], { salary: 1_000_000 })], get: [player(`r${i}`, [0, 0, 0, 0, 0], { salary: 1_000_000 })], v: { me: 1, gross: 1, today: 1, them: 0 }, firsts: 0, rebuilderFirsts: 0 }));
    // Every shape fails salary matching but the 50th.
    const input = base({ salary: (_team, give) => ({ verdict: give[0]!.id === "g49" ? "legal" : "illegal" }) });
    const found = firstLegal(input, team, "expected", cands, new Set());
    expect(found?.v.give).toEqual(["g49"]);
    expect(firstLegal(input, team, "expected", cands.slice(0, 49), new Set())).toBeUndefined();
  });
});

describe("keeping half a sold player's salary (Kyle, Nov 30 2026: facts only)", () => {
  const cap = JSON.parse(readFileSync(root + "leagues/hawks/ruleset.v1.json", "utf8")).cap;
  it("says what it does for the buyer: his salary to them, the fees saved, the band", () => {
    const out = brainstormTrades(base({ cap }));
    const sells = out.ideas.filter((i) => i.kind === "sell" && i.focus.name === "Kyle Kuzma");
    expect(sells.length).toBeGreaterThan(0);
    for (const idea of sells) {
      const k = idea.keepHalf!;
      expect(k.amount).toBe(17_500_000);
      expect(k.theirSalary).toBe(17_500_000);
      expect(k.payrollFull - k.payrollHalf).toBe(17_500_000);
      expect(k.feeSaved).toBeGreaterThanOrEqual(0);
    }
    // The contender at $205.0M taking Kuzma for picks alone: $240.0M in full (apron #2), $222.5M with half kept.
    const con = sells.find((i) => i.teamId === "con" && i.versions.find((v) => v.label === "expected")!.getNames.every((n) => n.includes("(")));
    if (con) {
      expect(con.keepHalf).toMatchObject({ payrollFull: 240_000_000, payrollHalf: 222_500_000, bandFull: "apron2", bandHalf: "apron2" });
      // 17.5M inside apron #2 at $5.50 a $1M
      expect(con.keepHalf!.feeSaved).toBeCloseTo(96.25, 2);
    }
  });
  it("is left off without the cap, the buyer's payroll or a salary, and off buys and absorbs", () => {
    expect(brainstormTrades(base()).ideas.every((i) => i.keepHalf === undefined)).toBe(true);
    const out = brainstormTrades(base({ cap }));
    expect(out.ideas.filter((i) => i.kind !== "sell").every((i) => i.keepHalf === undefined)).toBe(true);
    const noPayroll = brainstormTrades(base({ cap, teams: [{ ...contender(), payroll: undefined }] }));
    expect(noPayroll.ideas.every((i) => i.keepHalf === undefined)).toBe(true);
  });
  it("counts the salary the expected version brings back to us off their payroll", () => {
    const out = brainstormTrades(base({ cap }));
    const mine = new Map(me().players.map((p) => [p.name, p.salary ?? 0]));
    for (const idea of out.ideas.filter((i) => i.keepHalf)) {
      const exp = idea.versions.find((v) => v.label === "expected")!;
      const team = [contender(), seller(), apron()].find((t) => t.teamId === idea.teamId)!;
      const back = exp.get.reduce((s, id) => s + (team.players.find((p) => p.id === id)?.salary ?? 0), 0);
      expect(idea.keepHalf!.payrollFull).toBe(team.payroll! - back + mine.get(idea.focus.name)!);
    }
  });
});

describe("the buyer screen (Kyle's build D, Dec 3 2026: \"Picks first\", \"Sell list, nightly\")", () => {
  const cap = JSON.parse(readFileSync(root + "leagues/hawks/ruleset.v1.json", "utf8")).cap;
  // A team with nothing to send back, and a contender needing a forward whose 2027 deal ends this season.
  const empty = (): BrainstormTeam => ({ teamId: "emp", name: "Empty", timeline: "rebuilder", players: [], picks: [], shopping: [] });
  const needy = (): BrainstormTeam => {
    const c = contender();
    c.needs = ["F", "C"];
    c.players[0] = { ...c.players[0]!, name: "Expiring Vet", through: "2026-27" };
    return c;
  };
  const withKuzmaF = (): BrainstormInput["me"] => {
    const m = me();
    m.players[0] = { ...m.players[0]!, positions: ["F"] };
    return m;
  };
  // Matching within $30M either way: Kuzma ($35M) for a $6M player passes, for the $3M kid it does not.
  const salary: BrainstormInput["salary"] = (_team, give, get) => {
    const d = give.reduce((t, a) => t + (a.salary ?? 0), 0) - get.reduce((t, a) => t + (a.salary ?? 0), 0);
    return Math.abs(d) <= 30_000_000 ? { verdict: "legal" } : { verdict: "illegal", note: "over the matching allowance" };
  };
  const input = () => base({ me: withKuzmaF(), teams: [needy(), seller(), apron(), empty()], cap, salary });

  it("lists every team for each player sold, not only the ideas' best three, picks first", () => {
    const b = brainstormTrades(input());
    expect(b.buyers!.screens.map((s) => s.focus.name)).toEqual(["Kyle Kuzma", "Cameron Thomas"]);
    for (const s of b.buyers!.screens) {
      expect(s.rows.map((r) => r.teamId).sort()).toEqual(["apr", "con", "emp", "sel"]);
      expect([...s.rows].sort(byPicksFirst)).toEqual(s.rows);
    }
    const kuz = b.buyers!.screens[0]!;
    expect(kuz.focus).toEqual({ id: "kuz", name: "Kyle Kuzma", salary: 35_000_000, through: "2026-27", positions: ["F"] });
    // A row with a deal that costs them nothing carries the same expected version as the idea with that team.
    for (const r of kuz.rows.filter((x) => x.deal === "expected")) {
      const idea = b.ideas.find((i) => i.kind === "sell" && i.focus.id === "kuz" && i.teamId === r.teamId);
      if (idea) expect(r.version).toEqual(idea.versions.find((v) => v.label === "expected"));
      expect(r.version!.themPerGame).toBeGreaterThanOrEqual(0);
    }
    expect(kuz.rows.at(-1)).toMatchObject({ teamId: "emp", deal: "none", reason: "Empty has nothing to send back: no picks, rising young players or salary to match" });
  });

  it("never asks a team for its young core (Kyle, Dec 22 2026: realistic asks)", () => {
    const b = brainstormTrades(input());
    const asked = [...b.ideas.flatMap((i) => i.versions.flatMap((v) => v.get)), ...b.buyers!.screens.flatMap((s) => s.rows.flatMap((r) => r.version?.get ?? []))];
    expect(asked).not.toContain("core1");
    expect(asked).not.toContain("core2");
  });

  it("ranks deals that cost them nothing first, then firsts back, then the picks' value, then my gain", () => {
    const row = (o: Partial<BuyerRow>): BuyerRow => ({ teamId: "t", deal: "expected", firsts: 0, seconds: 0, pickValue: 0, fits: [], takeBack: [], notes: [], ...o });
    const rows = [
      row({ teamId: "none", deal: "none" }),
      row({ teamId: "best", deal: "best-for-you", firsts: 2, pickValue: 3000, me: 5 }),
      row({ teamId: "young", me: 4 }),
      row({ teamId: "second", seconds: 1, pickValue: 400, me: 0.3 }),
      row({ teamId: "first", firsts: 1, pickValue: 1500, me: 1 }),
      row({ teamId: "late-first", firsts: 1, pickValue: 1200, me: 2 }),
    ];
    expect(rows.sort(byPicksFirst).map((r) => r.teamId)).toEqual(["first", "late-first", "second", "young", "best", "none"]);
  });

  it("says each team's needs and fit, timeline, band, the picks it can trade alone, and its payroll after", () => {
    const b = brainstormTrades(input());
    const con = b.buyers!.teams.find((t) => t.teamId === "con")!;
    expect(con).toMatchObject({ name: "Contender", timeline: "contender", needs: ["F", "C"], payroll: 205_000_000, band: "tax" });
    // Its 2028 1st sent alone leaves no first in 2028 or 2029 (Stepien, CBA Pg. 5); the 2027 1st can go.
    expect(con.picks).toEqual([
      { id: "pick:2027|1|CON", name: "2027 1st (CON)", year: 2027, round: 1 },
      { id: "pick:2027|2|CON", name: "2027 2nd (CON)", year: 2027, round: 2 },
      { id: "pick:2028|1|CON", name: "2028 1st (CON)", year: 2028, round: 1, locked: "stepien" },
    ]);
    const r = b.buyers!.screens[0]!.rows.find((x) => x.teamId === "con")!;
    expect(r.fits).toEqual(["F"]);
    const back = r.version!.get.reduce((t, id) => t + (needy().players.find((p) => p.id === id)?.salary ?? 0), 0);
    expect(r.payrollAfter).toBe(205_000_000 - back + 35_000_000 - (r.version!.withheld?.amount ?? 0));
    expect(r.firsts).toBe(r.version!.get.filter((id) => id.includes("|1|")).length);
  });

  it("lists their players whose salary alone is a legal take-back, expiring first, at most five", () => {
    const r = brainstormTrades(input()).buyers!.screens[0]!.rows.find((x) => x.teamId === "con")!;
    expect(r.takeBack[0]).toEqual({ id: "c0", name: "Expiring Vet", salary: 6_000_000, through: "2026-27", expiring: true, verdict: "legal" });
    expect(r.takeBack.length).toBe(MAX_TAKE_BACK);
    expect(r.takeBack.map((t) => t.id)).not.toContain("kid"); // $3M back for $35M fails the matching
    expect(r.takeBack.slice(1).every((t) => !t.expiring && t.through === "2028-29")).toBe(true);
    // Without a salary check there is nothing to list.
    expect(brainstormTrades(base({ cap })).buyers!.screens[0]!.rows.every((x) => x.takeBack.length === 0)).toBe(true);
  });

  it("with no even version, gives the inquiry counter's best for you, or why there is none", () => {
    // Every version for the seller costs it: its thin roster cannot spare a player for Cam Thomas.
    const b = brainstormTrades(input());
    expect(b.buyers!.screens.map((s) => s.rows.find((r) => r.teamId === "sel")!.deal)).toEqual(["best-for-you", "best-for-you"]);
    expect(b.buyers!.screens[0]!.rows.find((r) => r.teamId === "sel")!.reason).toBe("no version leaves Seller even: of those that gain you anything, the one that costs them least costs them 9.63 a game");
    for (const s of b.buyers!.screens) {
      for (const r of s.rows.filter((x) => x.deal === "best-for-you")) {
        const counter = inquiryCounters(input(), { teamId: r.teamId, focusId: s.focus.id })!;
        expect(counter.versions).toEqual([]);
        expect(r.version).toEqual(counter.bestForYou);
        expect(r.reason).toMatch(/even/);
      }
    }
    // Every return fails the salary check: the reason says so, with the best one's note.
    const strict: BrainstormInput["salary"] = () => ({ verdict: "illegal", note: "over the matching allowance" });
    const none = brainstormTrades(base({ cap, salary: strict })).buyers!.screens[0]!.rows.find((x) => x.teamId === "con")!;
    expect(none).toMatchObject({ deal: "none", reason: "every return that gains you anything fails the CBA's salary check (the best: over the matching allowance)" });
    expect(none.version).toBeUndefined();
  });

  it("keeps Kyle's reactions on the row: not now and wrong team are noted, never hidden", () => {
    const reactions: TradeReaction[] = [
      { key: "sell:kylekuzma:con", kind: "sell", teamId: "con", teamName: "Contender", focus: "Kyle Kuzma", reason: "not-now", date: "2026-10-30" },
      { key: "sell:kylekuzma:apr", kind: "sell", teamId: "apr", teamName: "Apron", focus: "Kyle Kuzma", reason: "wrong-team", date: "2026-10-30" },
    ];
    const b = brainstormTrades({ ...input(), reactions });
    expect(b.ideas.some((i) => i.key === "sell:kylekuzma:con")).toBe(false);
    const rows = b.buyers!.screens[0]!.rows;
    expect(rows.find((r) => r.teamId === "con")!.notes).toContain('your "not now" hides this idea until 2026-11-13');
    expect(rows.find((r) => r.teamId === "apr")!.notes).toContain('you marked Apron "wrong team"');
  });
});

describe("the DPE pickup list (Kyle, Dec 6 2026: \"Add a DPE pickup list\")", () => {
  const dpe = { player: "Ben Simmons", amount: 2_695_350 };
  // Rentals below the DPE on the seller's roster: one expiring, one whose end is not read, one past this season, one
  // above the DPE, one that adds nothing to my lineup.
  const rentals = (): BrainstormTeam => ({
    ...seller(),
    players: [
      ...seller().players,
      player("rent", [1500, 0, 0, 0, 0], { name: "Good Rental", salary: 2_000_000, through: "2026-27", age: 30 }),
      player("unk", [1400, 0, 0, 0, 0], { name: "Unread Rental", salary: 2_500_000, age: 29 }),
      player("long", [1500, 1500, 1500, 0, 0], { name: "Long Deal", salary: 2_000_000, through: "2028-29", age: 26 }),
      player("big", [1600, 0, 0, 0, 0], { name: "Too Big", salary: 3_000_000, through: "2026-27", age: 30 }),
      player("bench", [10, 0, 0, 0, 0], { name: "Bench Guy", salary: 1_100_000, through: "2026-27", age: 33 }),
    ],
  });
  const legal: BrainstormInput["salary"] = (_team, give, get) => (give.length === 0 && get.length === 1 && (get[0]!.salary ?? 0) < dpe.amount ? { verdict: get[0]!.through ? "legal" : "unclear", ...(get[0]!.through ? {} : { note: "his contract's end is not known here" }) } : { verdict: "legal" });

  it("is absent without an approved DPE (the gate: off until Kyle presses Approved by Memphis)", () => {
    expect(brainstormTrades(base({ teams: [rentals()], salary: legal })).dpePickups).toBeUndefined();
  });

  it("lists the expiring contracts below it that the check passes alone and that gain my lineup, known ends first", () => {
    const b = brainstormTrades(base({ teams: [rentals()], salary: legal, dpe }));
    const p = b.dpePickups!;
    expect(p.dpe).toEqual(dpe);
    expect(p.rows.map((r) => r.name)).toEqual(["Good Rental", "Unread Rental"]);
    expect(p.rows[0]).toMatchObject({ teamId: "sel", salary: 2_000_000, through: "2026-27", verdict: "legal" });
    expect(p.rows[0]!.mePerGame).toBeGreaterThan(0);
    expect(p.rows[1]).toMatchObject({ verdict: "unclear", note: "his contract's end is not known here" });
    expect(p.rows[1]!.through).toBeUndefined();
    expect(p.skipped).toBe(1); // Bench Guy gains nothing; Long Deal and Too Big are not candidates at all.
  });

  it("drops a player the CBA's check refuses", () => {
    const refuse: BrainstormInput["salary"] = (_team, _give, get) => ({ verdict: get[0]?.id === "rent" ? "illegal" : "legal" });
    const p = brainstormTrades(base({ teams: [rentals()], salary: refuse, dpe })).dpePickups!;
    expect(p.rows.map((r) => r.name)).toEqual(["Unread Rental"]);
  });
});
