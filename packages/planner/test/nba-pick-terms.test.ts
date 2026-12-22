/**
 * Protected picks and swaps in the Hawks' ideas (Kyle, Dec 21 2026; the commissioner's post of Dec 20 2026;
 * docs/TRADE-BRAINSTORM.md → Protected picks and swaps): the values on the shipped dynasty fit (nba-dynasty-v1) and a
 * team's lottery odds, which terms each team can offer (Stepien, FODS's encumbrances, the protections Kyle allows), and
 * the brainstorm's use of them (never two on one pick, an expiring vet brings back no protected 1st unless his rule says so).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { DynastyFit } from "@fa/models";
import { type Cap, type PickTerm, requireRuleset } from "@fa/rules";
import { type BrainstormAsset, type BrainstormInput, type BrainstormTeam, type CheckPiece, brainstormSalaryCheck, brainstormTrades, parseTradeRules, pickSlotModelOf } from "../src";
import { gradeTrade, picksClash } from "../src/nba/brainstorm";
import { parseIdeaPick } from "../src/nba/finish-odds";
import { counterPath } from "../src/nba/trade-inquiries";
import {
  DEFAULT_PICK_TERM_RULES,
  type PickSlotModel,
  type PickTermRules,
  type TermOptions,
  type TermPick,
  chanceInTop,
  isSwapPickId,
  isTermPickId,
  parsePickTermRules,
  pickSlotOdds,
  pickTermId,
  protectedPickValues,
  protectedTerms,
  rankPersistence,
  swapTerms,
  swapValues,
  termAsset,
  valuesFromOdds,
  withLotteryLimit,
} from "../src/nba/pick-terms";

const root = new URL("../../../", import.meta.url).pathname;
const fit = JSON.parse(readFileSync(root + "fixtures/models/nba-dynasty-v1.json", "utf8")) as DynastyFit;
const ruleset = requireRuleset(JSON.parse(readFileSync(root + "leagues/hawks/ruleset.v1.json", "utf8")));
const cap = ruleset.cap! as Cap;
const rules = parseTradeRules(JSON.parse(readFileSync(root + "leagues/hawks/front-office.json", "utf8")).trades, 5)!;
const weights = rules.weights;

/** A first round peaked at `peak` (slot 1-30). */
const dist = (peak: number, sd = 3) => {
  const d = Array.from({ length: 30 }, (_, k) => Math.exp(-((k + 1 - peak) ** 2) / (2 * sd * sd)));
  const s = d.reduce((a, b) => a + b, 0);
  return d.map((x) => x / s);
};
const one = (slot: number) => Array.from({ length: 30 }, (_, k) => (k + 1 === slot ? 1 : 0));
const model = (odds: Record<string, number[]> = {}, extra: Partial<PickSlotModel> = {}): PickSlotModel => pickSlotModelOf(fit, 2027, { odds: (from) => odds[from], ...extra });
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const weighted = (xs: readonly number[]) => xs.reduce((t, v, i) => t + v * (weights[i] ?? 0), 0);
/** A plain pick as the ideas value it (the round's value here: the fit's own, the slot unknown). */
const plainOf = (m: PickSlotModel) => (p: { year: number; round: 1 | 2; from: string }) => valuesFromOdds(m, p, new Array<number>(30).fill(1 / 30));

describe("values on the dynasty fit", () => {
  it("a team's draft rank carries about two thirds to the next draft (the fit's own B2 ratios); half when they are missing", () => {
    const w = rankPersistence(fit.draft.byRank as never);
    expect(w).toBeGreaterThan(0.55);
    expect(w).toBeLessThan(0.75);
    expect(rankPersistence(undefined)).toBe(0.5);
  });

  it("an even pick is worth its round's value; a pick sure to go 1st far more, one sure to go 30th less", () => {
    const m = model({ TOP: one(1), LOW: one(30) });
    const p = { year: 2027, round: 1 as const, from: "X" };
    const even = valuesFromOdds(m, p, new Array<number>(30).fill(1 / 30));
    for (let i = 1; i < 5; i++) expect(Math.abs(even[i]! - Math.round(fit.draft ? m.roundValue(1, i) : 0))).toBeLessThanOrEqual(1);
    expect(even[0]).toBe(0); // the draft is after this season
    const top = valuesFromOdds(m, { ...p, from: "TOP" }, pickSlotOdds(m, { ...p, from: "TOP" }));
    const low = valuesFromOdds(m, { ...p, from: "LOW" }, pickSlotOdds(m, { ...p, from: "LOW" }));
    expect(sum(top)).toBeGreaterThan(sum(even) * 1.5);
    expect(sum(low)).toBeLessThan(sum(even));
  });

  it("this season's odds as read; next season's pulled toward even by the persistence; later drafts even", () => {
    const m = model({ ATL: one(1) });
    expect(pickSlotOdds(m, { year: 2027, round: 1, from: "ATL" })[0]).toBeCloseTo(1, 9);
    const next = pickSlotOdds(m, { year: 2028, round: 1, from: "ATL" });
    expect(next[0]).toBeCloseTo(m.persistence + (1 - m.persistence) / 30, 9);
    expect(sum(next)).toBeCloseTo(1, 9);
    expect(pickSlotOdds(m, { year: 2029, round: 1, from: "ATL" })[0]).toBeCloseTo(1 / 30, 9);
    // No odds read: even.
    expect(pickSlotOdds(model(), { year: 2027, round: 1, from: "ATL" })[0]).toBeCloseTo(1 / 30, 9);
  });

  it("the lottery's limits move the barred slots' chance to the first slot allowed (Boston's 2027 1st, Utah's now: never #1 or top 5)", () => {
    const p = withLotteryLimit(dist(2, 1), { noFirst: true, noTop: 5 });
    expect(p.slice(0, 5).every((x) => x === 0)).toBe(true);
    expect(sum(p)).toBeCloseTo(1, 9);
    expect(p[5]).toBeGreaterThan(0.9);
    const m = model({ BOS: dist(2, 1) }, { limits: new Map([["2027|1|BOS", { noFirst: true, noTop: 5 }]]) });
    expect(chanceInTop(m, { year: 2027, round: 1, from: "BOS" }, 5)).toBe(0);
  });

  it("a protection is worth less the deeper it goes, never more than the plain pick with nothing behind it, the plain pick when it cannot trigger", () => {
    const m = model({ MID: dist(8) });
    const pick = { year: 2027, round: 1 as const, from: "MID" };
    const plain = plainOf(m);
    const v = (top: number) => weighted(protectedPickValues(m, { kind: "protected", pick, top, else: { kind: "nothing" } }, plain));
    expect(v(5)).toBeGreaterThan(v(10));
    expect(v(10)).toBeGreaterThan(0);
    expect(v(1)).toBeLessThanOrEqual(weighted(plain(pick)));
    // A team sure to pick 30th: a top-10 protection never triggers.
    const late = model({ LATE: one(30) });
    const lp = { year: 2027, round: 1 as const, from: "LATE" };
    expect(protectedPickValues(late, { kind: "protected", pick: lp, top: 10, else: { kind: "nothing" } }, plainOf(late))).toEqual(plainOf(late)(lp));
  });

  it("a backup is worth what it conveys: the next year's 1st of a team that just landed in the top drawn from those odds", () => {
    const m = model({ BAD: one(2) });
    const pick = { year: 2027, round: 1 as const, from: "BAD" };
    const next = { year: 2028, round: 1 as const, from: "BAD" };
    const withNext = protectedPickValues(m, { kind: "protected", pick, top: 5, else: { kind: "pick", pick: next } }, plainOf(m));
    const withNothing = protectedPickValues(m, { kind: "protected", pick, top: 5, else: { kind: "nothing" } }, plainOf(m));
    // Sure to land 2nd: all of the 2027 pick is held back, so the deal is the 2028 pick of a team likely bad again.
    expect(withNothing.every((x) => x === 0)).toBe(true);
    expect(weighted(withNext)).toBeGreaterThan(weighted(plainOf(m)(next)));
  });

  it("a swap is worth what the better pick adds: nothing when theirs is sure to be worse, a lot when ours is sure to be last", () => {
    const m = model({ A: one(1), Z: one(30), M1: dist(15), M2: dist(15) });
    const swap = (a: string, b: string): Extract<PickTerm, { kind: "swap" }> => ({ kind: "swap", pick: { year: 2027, round: 1, from: a }, with: { year: 2027, round: 1, from: b } });
    expect(sum(swapValues(m, swap("Z", "A")))).toBe(0);
    const big = sum(swapValues(m, swap("A", "Z")));
    const even = sum(swapValues(m, swap("M1", "M2")));
    expect(big).toBeGreaterThan(even);
    expect(even).toBeGreaterThan(0);
    // Two even picks of the same odds: a swap is a fraction of a pick.
    expect(even).toBeLessThan(sum(plainOf(m)({ year: 2027, round: 1, from: "M1" })) * 0.5);
  });
});

describe("which terms a team can offer", () => {
  const m = model({ ATL: dist(2), MIA: dist(18), PHI: dist(8) });
  const opts = (over: Partial<PickTermRules> = {}): TermOptions => ({ model: m, cap, rules: { ...DEFAULT_PICK_TERM_RULES, ...over }, plain: plainOf(m), weights });
  const firsts = (from: string, years: number[], extra: Partial<TermPick> = {}): TermPick[] => years.map((year) => ({ year, round: 1, from, ...extra }));
  const seconds = (from: string, years: number[]): TermPick[] => years.map((year) => ({ year, round: 2, from }));

  it("each free 1st at top 5 and top 10, the next 1st as the backup only when the Stepien rule still holds on every way, else 2nds, else nothing", () => {
    // Without 2031 on, the 2030 1st cannot back the 2029 one (a way would leave 2030 and 2031 without a 1st).
    const short = protectedTerms(opts(), [...firsts("PHI", [2027, 2028, 2029, 2030]), ...seconds("PHI", [2029, 2030])]).map((a) => a.name);
    expect(short.filter((n) => n.startsWith("2029 1st (PHI)")).every((n) => !n.includes("else 2030 1st"))).toBe(true);
    expect(short.some((n) => n.startsWith("2029 1st (PHI) top-10 protected, else 2029 2nd (PHI) + 2030 2nd (PHI)"))).toBe(true);
    const phi = [...firsts("PHI", [2027, 2028, 2029, 2030, 2031, 2032, 2033]), ...seconds("PHI", [2027, 2028, 2029, 2030])];
    const out = protectedTerms(opts(), phi);
    const names = out.map((a) => a.name);
    // Likely 8th in 2027: a top-5 protection with the 2028 1st behind it is worth 97% of the plain pick or more, so the
    // 2nds back it (a real protection); top 10 keeps the 2028 1st.
    for (const a of out) {
      expect(a.terms.kind).toBe("protected");
      expect([5, 10]).toContain((a.terms as Extract<PickTerm, { kind: "protected" }>).top);
      expect(a.pick.year).toBeGreaterThanOrEqual(2027);
      expect(a.pick.year).toBeLessThan(2031); // four drafts
    }
    expect(names).toContain("2027 1st (PHI) top-5 protected, else 2027 2nd (PHI) + 2028 2nd (PHI)");
    expect(names).toContain("2027 1st (PHI) top-10 protected, else 2028 1st (PHI)");
    // PHI owns every 1st to 2033: the next 1st backs each, the Stepien rule holding on every way.
    expect(names).toContain("2029 1st (PHI) top-10 protected, else 2030 1st (PHI)");
    expect(out.every((a) => isTermPickId(a.id) && !isSwapPickId(a.id))).toBe(true);
    expect(out.every((a) => /top-\d+ protected: \d+% of the plain 1st \(\d+% it lands in the top \d+\)/.test(a.note ?? ""))).toBe(true);
    expect(out.every((a) => weighted(a.values) < weighted(plainOf(m)(a.pick)) * 0.97)).toBe(true);
  });

  it("never on a pick FODS shows protected, swapped or frozen, never on a Stepien-locked 1st, none past the window", () => {
    const picks = [...firsts("PHI", [2027], { encumbered: true }), ...firsts("PHI", [2028], { stepienLocked: true }), ...firsts("PHI", [2029, 2030, 2031, 2032])];
    const years = protectedTerms(opts(), picks).map((a) => a.pick.year);
    expect(years).not.toContain(2027);
    expect(years).not.toContain(2028);
    expect(protectedTerms(opts({ years: 1 }), picks)).toEqual([]);
    expect(protectedTerms(opts({ protected: false }), picks)).toEqual([]);
  });

  it("a protection that changes nothing (97% of the plain pick or more) is left out: Miami's 2027 1st, likely 18th", () => {
    const out = protectedTerms(opts(), firsts("MIA", [2027, 2028, 2029, 2030, 2031]));
    expect(out.some((a) => a.pick.year === 2027 && (a.terms as { top: number }).top === 5)).toBe(false);
  });

  it("swaps: their free 1st against our weakest free 1st that draft, the ones worth most to us, two a team at most", () => {
    const ours: TermPick[] = [...firsts("ATL", [2027, 2028]), { year: 2027, round: 1, from: "MIA" }];
    const theirs = firsts("PHI", [2027, 2028, 2029]);
    const out = swapTerms(opts(), theirs, ours);
    expect(out.length).toBeLessThanOrEqual(2);
    expect(out.length).toBeGreaterThan(0);
    // 2027: our weakest is Miami's (likely 18th), never our own (likely 2nd).
    const y27 = out.find((a) => a.pick.year === 2027);
    if (y27) expect(y27.terms).toEqual({ kind: "swap", pick: { year: 2027, round: 1, from: "PHI" }, with: { year: 2027, round: 1, from: "MIA" } });
    expect(out.every((a) => isSwapPickId(a.id) && a.name.includes("swap (better of PHI and"))).toBe(true);
    expect(swapTerms(opts({ swapsPerTeam: 0 }), theirs, ours)).toEqual([]);
    expect(swapTerms(opts(), firsts("PHI", [2027], { encumbered: true }), ours)).toEqual([]);
    // A Stepien-locked 1st can still be swapped (CBA Pg. 5).
    expect(swapTerms(opts(), firsts("PHI", [2027], { stepienLocked: true }), ours).length).toBe(1);
  });

  it("Kyle's settings are checked: no top 12 through 15 (CBA Pg. 10 (C)), nothing deeper than 11; defaults when absent", () => {
    expect(parsePickTermRules(undefined)).toEqual(DEFAULT_PICK_TERM_RULES);
    expect(parsePickTermRules({ protectedForExpiring: true }).protectedForExpiring).toBe(true);
    expect(() => parsePickTermRules({ protectedTops: [12] })).toThrow(/top 12 through 15/);
    expect(() => parsePickTermRules({ protectedTops: [16] })).toThrow();
    expect(() => parsePickTermRules({ swapsPerTeam: -1 })).toThrow();
    expect(rules.pickTerms).toEqual({ swaps: true, protected: true, protectedTops: [5, 10], protectedForExpiring: false, swapsPerTeam: 2, years: 4 });
  });
});

describe("terms in the ideas", () => {
  const p = (year: number, round: 1 | 2, from: string): BrainstormAsset => ({ id: `pick:${year}|${round}|${from}`, name: `${year} ${round === 1 ? "1st" : "2nd"} (${from})`, kind: "pick", values: [0, 300, 400, 450, 450], pick: { year, round, from } });
  const prot: PickTerm = { kind: "protected", pick: { year: 2028, round: 1, from: "PHI" }, top: 5, else: { kind: "pick", pick: { year: 2029, round: 1, from: "PHI" } } };
  const swap: PickTerm = { kind: "swap", pick: { year: 2028, round: 1, from: "PHI" }, with: { year: 2028, round: 1, from: "ATL" } };
  const asset = (t: PickTerm, values = [0, 0, 300, 400, 400]): BrainstormAsset => ({ ...termAsset(t, values), kind: "pick" });

  it("never two on one pick: a pick plain and protected, its backup going too, a swap on a pick that also goes", () => {
    expect(picksClash([asset(prot), p(2028, 1, "PHI")])).toBe(true);
    expect(picksClash([asset(prot), p(2029, 1, "PHI")])).toBe(true);
    expect(picksClash([asset(swap), p(2028, 1, "PHI")])).toBe(true);
    expect(picksClash([asset(swap), p(2028, 1, "ATL")])).toBe(true);
    expect(picksClash([asset(prot), p(2030, 1, "PHI")])).toBe(false);
    expect(picksClash([p(2028, 2, "PHI"), p(2029, 2, "PHI")])).toBe(false);
  });

  it("term ids read as picks everywhere a pick id is read: never a first changing hands in the lottery view, never on the Trades page's link", () => {
    expect(pickTermId(prot)).toBe("pick:2028|1|PHI~top5~else:2029|1|PHI");
    expect(pickTermId(swap)).toBe("pick:2028|1|PHI~swap:ATL");
    expect(parseIdeaPick(pickTermId(prot))).toEqual({ year: 2028, round: 1, from: "PHI", term: "protected" });
    expect(parseIdeaPick(pickTermId(swap))).toEqual({ year: 2028, round: 1, from: "PHI", term: "swap" });
    expect(parseIdeaPick("pick:2027|1|OKC")).toEqual({ year: 2027, round: 1, from: "OKC" });
    const path = counterPath("phi", { give: ["kuz"], get: ["emb", pickTermId(swap), "pick:2029|2|PHI"] });
    expect(path).toContain("tpicks=2029%7C2%7CPHI");
    expect(path).not.toContain("swap");
  });

  // A small league: Kuzma (expiring) and a long deal; a contender whose 1sts come plain, protected or as a swap.
  const me = (): BrainstormInput["me"] => ({
    name: "Atlanta Hawks",
    players: [
      { id: "kuz", name: "Kyle Kuzma", kind: "player", values: [1200, 900, 600, 300, 100], salary: 35_000_000, through: "2026-27", age: 31 },
      { id: "vet", name: "Long Vet", kind: "player", values: [1100, 1000, 900, 700, 500], salary: 20_000_000, through: "2029-30", age: 29 },
      ...Array.from({ length: 6 }, (_, i): BrainstormAsset => ({ id: `a${i}`, name: `a${i}`, kind: "player", values: [800, 800, 800, 800, 800], salary: 5_000_000, through: "2028-29", age: 27 })),
    ],
    picks: [p(2027, 1, "ATL"), p(2028, 1, "ATL"), p(2027, 2, "ATL")],
  });
  const terms = [asset(prot, [0, 0, 500, 700, 700]), asset(swap, [0, 0, 200, 250, 250])];
  const con = (): BrainstormTeam => ({
    teamId: "phi",
    name: "Philadelphia",
    timeline: "contender",
    payroll: 200_000_000,
    players: [...Array.from({ length: 7 }, (_, i): BrainstormAsset => ({ id: `c${i}`, name: `c${i}`, kind: "player", values: [900, 900, 900, 900, 900], salary: 6_000_000, through: "2028-29", age: 27 }))],
    picks: [p(2028, 1, "PHI"), p(2029, 1, "PHI"), p(2027, 2, "PHI"), p(2028, 2, "PHI")],
    pickTerms: terms,
    shopping: [],
  });
  const input = (over: Partial<BrainstormInput["rules"]> = {}): BrainstormInput => ({ me: me(), teams: [con()], rules: { ...rules, ...over }, decay: 0.9, gamesLeft: 72, currentSeason: "2026-27", date: "2026-12-22" });
  const versions = (b: ReturnType<typeof brainstormTrades>, focus: string) => b.ideas.filter((i) => i.focus.name === focus).flatMap((i) => i.versions);

  it("an expiring vet brings back a swap but no protected 1st (the coordinator's call, Dec 21 2026), unless Kyle's setting says so", () => {
    const kuz = versions(brainstormTrades(input()), "Kyle Kuzma");
    // The swap is the easier yes: it moves no first.
    expect(kuz.some((v) => v.getNames.includes("2028 1st swap (better of PHI and ATL)"))).toBe(true);
    // With only the protected 1st on offer: off by default, on by `protectedForExpiring`.
    const only = (over: Partial<BrainstormInput["rules"]> = {}) => ({ ...input(over), teams: [{ ...con(), pickTerms: [terms[0]!] }] });
    const names = (b: ReturnType<typeof brainstormTrades>) => versions(b, "Kyle Kuzma").flatMap((v) => v.getNames);
    expect(names(brainstormTrades(only())).some((n) => n.includes("protected"))).toBe(false);
    expect(names(brainstormTrades(only({ pickTerms: { ...rules.pickTerms!, protectedForExpiring: true } })))).toContain("2028 1st (PHI) top-5 protected, else 2029 1st (PHI)");
    for (const v of kuz) {
      expect(v.get.some((id) => id.includes("~top"))).toBe(false);
      expect(v.get.filter((id) => /^pick:\d{4}\|1\|[A-Z]+$/.test(id))).toEqual([]);
      expect(picksClash(v.get.map((id) => [...con().picks, ...terms].find((a) => a.id === id)).filter((a): a is BrainstormAsset => !!a))).toBe(false);
    }
  });

  it("the grader finds a term by its id (a counter or a deadline target that names one)", () => {
    const g = gradeTrade(input(), { teamId: "phi", give: ["kuz"], get: [pickTermId(swap), "c0"] });
    expect(g.missing).toEqual([]);
    expect(g.version!.getNames).toContain("2028 1st swap (better of PHI and ATL)");
  });

  it("the ideas' salary check takes a term as the term: the Stepien rule broken on every way is illegal even before salaries are read", () => {
    const owned = [2027, 2028, 2029, 2030].map((year) => ({ year, round: 1 as const, from: "PHI" }));
    const book = { team: "Philadelphia", contracts: [], ownedPicks: owned };
    const piece = (t: PickTerm): CheckPiece => ({ id: pickTermId(t), name: "term", kind: "pick", pick: t.pick, terms: t });
    const both = (t: PickTerm) => brainstormSalaryCheck(ruleset, "2026-12-22", { team: "Atlanta Hawks", contracts: [] }, book, [], [piece(t)]);
    // The 2029 1st with the 2030 one behind it: on the way it conveys PHI keeps 2030; on the way it does not, 2030 goes
    // and 2030-2031 has no 1st. Only some ways break: not illegal here (the CBA check names the open point).
    const chain = both({ kind: "protected", pick: { year: 2029, round: 1, from: "PHI" }, top: 5, else: { kind: "pick", pick: { year: 2030, round: 1, from: "PHI" } } });
    expect(chain.verdict).not.toBe("illegal");
    // The 2030 1st with nothing behind it breaks 2030-2031 on the way it conveys and not on the way it is kept: not illegal.
    expect(both({ kind: "protected", pick: { year: 2030, round: 1, from: "PHI" }, top: 5, else: { kind: "nothing" } }).verdict).not.toBe("illegal");
    // Plain, the 2030 1st breaks it on the only way there is.
    const plain = brainstormSalaryCheck(ruleset, "2026-12-22", { team: "Atlanta Hawks", contracts: [] }, book, [], [{ id: "pick:2030|1|PHI", name: "2030 1st (PHI)", kind: "pick", pick: { year: 2030, round: 1, from: "PHI" } }]);
    expect(plain).toMatchObject({ verdict: "illegal" });
    expect(plain.note).toMatch(/Stepien/);
    // A swap moves no pick: never a Stepien break.
    expect(both({ kind: "swap", pick: { year: 2030, round: 1, from: "PHI" }, with: { year: 2030, round: 1, from: "ATL" } }).verdict).not.toBe("illegal");
  });
});
