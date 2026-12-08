/**
 * The summer's free-agent grade fixed (Dec 8 2026; the 2027 offseason tools): every free agent graded the same (-5.39 a
 * game on Dec 7) because each season was priced at his worth at the going rate, so only the rate's base was left. Now a
 * signing is a real contract (year 1 on next season's value, the max and the minimum by tenure, four seasons with 5%
 * raises, two from age 38), my 2027 picks are on next summer's roster, salary is charged by Kyle's pick (`charge`), and
 * the free-agency plan fills the room re-grading as it goes. Made-up rosters on the going rate of Dec 7 2026.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { type BrainstormAsset, type BrainstormInput, type BrainstormTeam, type SummerCharge, type SummerInput, parseTradeRules, rateWorth, summerUses } from "../src/nba";

const root = join(__dirname, "../../../");
const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
const cap = ruleset.cap!;
const rules = parseTradeRules(JSON.parse(readFileSync(join(root, "leagues/hawks/front-office.json"), "utf8")).trades, 5)!;
/** The board's going rate on Dec 7 2026. */
const RATE = { season: "2026-27", n: 270, intercept: 5_468_413, perPoint: 12_236, r2: 0.359, min: 1_300_000, max: 58_400_000 };

const player = (id: string, values: number[], extra: Partial<BrainstormAsset> = {}): BrainstormAsset => ({ id, name: extra.name ?? id, kind: "player", values, ...extra });

const mine = (): BrainstormInput["me"] => ({
  name: "Atlanta Hawks",
  players: [
    player("pet", [1300, 1500, 1600, 1700, 1700], { name: "Darryn Peterson", age: 19, salary: 13_000_000, through: "2030-31" }),
    ...Array.from({ length: 5 }, (_, i) => player(`h${i}`, [300, 300, 300, 300, 300], { age: 25, salary: 3_000_000, through: "2029-30" })),
  ],
  picks: [],
});

const FAS: Record<string, [number[], number]> = {
  riser: [[600, 800, 1000, 1200, 1300], 22],
  flat: [[800, 800, 800, 800, 800], 27],
  decliner: [[1100, 800, 600, 400, 200], 33],
  star: [[2900, 3200, 3300, 3300, 3200], 24],
  old: [[500, 600, 500, 400, 300], 38],
};

const market = (): BrainstormTeam => ({
  teamId: "mkt",
  name: "Market",
  timeline: "middle",
  players: Object.entries(FAS).map(([id, [values, age]]) => player(id, values, { name: id, age, salary: 10_000_000, through: "2026-27", mine: [values[0]!, 0, 0, 0, 0] })),
  picks: [],
  shopping: [],
});

const brainstorm = (over: Partial<BrainstormInput> = {}): BrainstormInput => ({
  me: mine(),
  teams: [market()],
  rules,
  decay: 0.9,
  gamesLeft: 50,
  currentSeason: "2026-27",
  competeSeason: 2030,
  date: "2026-12-08",
  salaryCost: { salary: () => undefined, perPoint: RATE.perPoint, rank: true },
  ...over,
});

const run = (over: Partial<SummerInput> = {}, b: Partial<BrainstormInput> = {}) => summerUses({ brainstorm: brainstorm(b), rate: RATE, cap, endBy: "2028-29", holds: [], ...over });
const fa = (u: ReturnType<typeof summerUses>, id: string) => u.uses.find((x) => x.key === `fa:mkt:${id}`)!;

/** The window's weights and games as the grade divides by them (this season's 50 games left). */
const W = rules.weights;
const DEN = W.reduce((t, w, s) => t + w * (s === 0 ? 50 : 82), 0);
const chargeOf = (salBy: number[], how: SummerCharge) => salBy.reduce((t, d, s) => (d > 0 && !(how === "compete" && s < 3) ? t + (W[s]! * (how === "rate" ? d : Math.max(0, d - RATE.intercept))) / RATE.perPoint : t), 0) / DEN;

describe("the free-agent grade is no longer flat (the Dec 7 2026 finding: -5.39 for every free agent)", () => {
  it("prices a contract at signing: year 1 on next season's value, four seasons, 5% raises", () => {
    const f = fa(run(), "flat");
    const first = Math.round(rateWorth(RATE, 800));
    expect(f.contract).toMatchObject({ first, raise: 0.05, seasons: 4, tenure: 7, tenureEstimated: true });
    expect(f.salaryBySeason).toEqual([0, first, Math.round(first * 1.05), Math.round(first * 1.1), Math.round(first * 1.15)]);
  });

  it("ranks by what the contract buys: a riser above a steady player above a decliner, under every charge", () => {
    for (const charge of ["surplus", "compete", "rate"] as const) {
      const u = run({ charge });
      expect(fa(u, "riser").me).toBeGreaterThan(fa(u, "flat").me);
      expect(fa(u, "flat").me).toBeGreaterThan(fa(u, "decliner").me);
    }
  });

  it("charges salary by Kyle's pick: what it buys (the rate's base off), nothing before 2029-30, or whole as trades", () => {
    for (const charge of ["surplus", "compete", "rate"] as const) {
      const f = fa(run({ charge }), "flat");
      expect(f.cost).toBeCloseTo(chargeOf(f.salaryBySeason, charge), 2);
      expect(f.me).toBeCloseTo(f.gross - f.cost, 1);
    }
    const s = fa(run({ charge: "surplus" }), "flat");
    const r = fa(run({ charge: "rate" }), "flat");
    // The rate's base is the whole gap: about 447 points a season over four seasons.
    expect(r.cost - s.cost).toBeCloseTo(((W[1]! + W[2]! + W[3]! + W[4]!) * RATE.intercept) / RATE.perPoint / DEN, 1);
    expect(run({ charge: "surplus" }).charge).toBe("surplus");
    // The default until Kyle picks: room before the compete season is free.
    expect(run().charge).toBe("compete");
    expect(fa(run(), "old").cost).toBe(0);
  });

  it("holds a star to his max for his tenure: 25% of the soft cap at 0-6 seasons, 35% at 10 or more", () => {
    const young = fa(run(), "star");
    expect(rateWorth(RATE, 3200)).toBeGreaterThan(0.25 * cap.bands.softCap);
    expect(young.contract).toMatchObject({ capped: "max", first: Math.round(0.25 * cap.bands.softCap), tenure: 4 });
    const vet = fa(run({ tenure: (id) => (id === "star" ? 11 : undefined) }), "star");
    expect(vet.contract).toMatchObject({ first: Math.round(rateWorth(RATE, 3200)), tenure: 11 });
    expect(vet.contract!.capped).toBeUndefined();
    expect(vet.contract!.tenureEstimated).toBeUndefined();
    // Underpaid by the max, the young star gains more than the veteran at his full price.
    expect(young.me).toBeGreaterThan(vet.me);
  });

  it("signs a player of 38 for two seasons at most; he walks after", () => {
    const f = fa(run(), "old");
    expect(f.contract!.seasons).toBe(2);
    expect(f.salaryBySeason.slice(3)).toEqual([0, 0]);
    expect(f.values.slice(2)).toEqual([0, 0]);
    expect(f.through).toBe("2028-29");
  });

  it("says the most year 1 that still gains, and none for a signing that never does", () => {
    const u = run({ charge: "surplus" });
    for (const id of Object.keys(FAS)) {
      const f = fa(u, id);
      if (f.most === undefined) {
        expect(f.notes.join(" ")).toMatch(/does not gain even at the minimum/);
        continue;
      }
      // At the most he is even or better; $20k more and he is not (unless it is his max).
      const at = (first: number) => f.gross - chargeOf([0, ...[0, 1, 2, 3].map((k) => (k < f.contract!.seasons ? Math.round(first * (1 + 0.05 * k)) : 0))], "surplus");
      expect(at(f.most)).toBeGreaterThanOrEqual(-1e-9);
      if (f.most < Math.round(0.35 * cap.bands.softCap) && f.contract!.capped !== "max") expect(at(f.most + 20_000)).toBeLessThan(0);
      expect(f.me >= 0).toBe(f.most >= f.contract!.first);
    }
  });

  it("puts my picks in the coming draft on next summer's roster: a signing behind them counts as bench", () => {
    const without = fa(run(), "flat");
    const rookies = Array.from({ length: 5 }, (_, i): BrainstormAsset => ({ id: `pick:2027|1|R${i}`, name: `2027 1st (R${i})`, kind: "pick", values: [0, 1000, 1100, 1200, 1200], pick: { year: 2027, round: 1, from: `R${i}` } }));
    const withPicks = run({}, { me: { ...mine(), draftees: rookies } });
    expect(fa(withPicks, "flat").gross).toBeLessThan(without.gross);
    expect(withPicks.looked.draftees).toBe(5);
    expect(withPicks.notes.join(" ")).toMatch(/Your 5 picks in the 2027 draft are on next summer's roster/);
    // Without draftees given, the coming draft's tradeable picks stand in.
    const fallback = run({}, { me: { ...mine(), picks: rookies.slice(0, 2) } });
    expect(fallback.looked.draftees).toBe(2);
  });

  it("marks an RFA with his QO and that his team may match", () => {
    const f = fa(run({ restricted: [{ name: "riser", qo: 7_500_000 }] }), "riser");
    expect(f.restricted).toEqual({ qo: 7_500_000 });
    expect(f.notes.join(" ")).toMatch(/an RFA \(QO \$7\.50M\): Market may match an offer sheet within 48 hours/);
  });
});

describe("the free-agency plan: the room filled best first, re-graded as the roster fills", () => {
  it("takes the best use that fits, then grades the rest with it signed, until the room or the gains run out", () => {
    const u = run({ room: () => 60_000_000 });
    const fill = u.fill!;
    expect(fill.room).toBe(60_000_000);
    expect(fill.steps.length).toBeGreaterThan(0);
    let left = 60_000_000;
    for (const s of fill.steps) {
      left -= s.next;
      expect(s.left).toBe(left);
      expect(s.left).toBeGreaterThanOrEqual(0);
      expect(s.me).toBeGreaterThan(0);
    }
    // The first step is the best single use; later ones never grade above what they would alone.
    const alone = new Map(u.uses.map((x) => [x.key, x.me]));
    expect(fill.steps[0]!.me).toBeCloseTo(Math.max(...u.uses.filter((x) => x.next <= 60_000_000).map((x) => x.me)), 2);
    for (const s of fill.steps.slice(1)) expect(s.me).toBeLessThanOrEqual(alone.get(s.key)! + 1e-9);
    expect(fill.note).toMatch(/best first, each graded with the ones before it signed/);
  });

  it("passes over a use that gains but does not fit, and makes no plan without the room", () => {
    const tight = run({ room: () => 20_000_000 });
    expect(tight.fill!.steps.every((s) => s.next <= 20_000_000)).toBe(true);
    expect(tight.fill!.passed.some((p) => p.key === "fa:mkt:star")).toBe(true);
    expect(run().fill).toBeUndefined();
  });
});

// ---- The QO calendar and the picks from the draft board (the offseason plan) ----
import { type ContractCard, type OffseasonInput, offseasonPlan, qualifyingOfferCalendar } from "../src/nba";

const card = (name: string, values: number[], years: Array<[string, number, string?]>, extra: Partial<ContractCard> = {}): ContractCard => ({
  id: name.toLowerCase().replace(/\W/g, ""),
  name,
  unit: "g-league",
  tags: [],
  kind: "rookie-scale",
  kindNote: "",
  years: years.map(([season, salary, kind]) => ({ season, salary, ...(kind ? { kind } : {}) })),
  salary: years[0]![1],
  values,
  call: "keeper",
  why: "",
  decisions: [],
  flags: [],
  ...extra,
});

/** Shaped on the Hawks' Dec 8 2026 cards: QOs in 2029-30 (Essengue, a 2nd-rounder) and 2030-31 (Peterson). */
const CARDS = [
  card("Darryn Peterson", [0, 1378, 1496, 1572, 1433], [["2026-27", 13_195_320], ["2027-28", 13_855_320], ["2028-29", 14_515_320, "team-option"], ["2029-30", 18_318_335, "team-option"], ["2030-31", 25_737_261, "qualifying-offer"]], { keeper: true }),
  card("Noa Essengue", [0, 966, 919, 918, 918], [["2026-27", 6_001_080], ["2027-28", 6_286_920], ["2028-29", 8_342_743, "team-option"], ["2029-30", 12_255_489, "qualifying-offer"]], { keeper: true }),
  card("Zuby Ejiofor", [0, 588, 620, 574, 582], [["2026-27", 2_000_000], ["2027-28", 2_250_000], ["2028-29", 2_750_000, "team-option"], ["2029-30", 3_500_000, "qualifying-offer"]], { keeper: false, kind: "second-round" }),
  card("Malique Lewis", [0, 0, 0, 0, 0], [["2026-27", 2_000_000], ["2027-28", 2_250_000], ["2028-29", 2_750_000, "team-option"], ["2029-30", 3_500_000, "qualifying-offer"]], { keeper: false, kind: "second-round" }),
];

describe("the QO calendar: who to qualify, when, at what, and the most to match", () => {
  const qos = qualifyingOfferCalendar({ cards: CARDS, currentSeason: 2027, competeSeason: 2030, rate: RATE, cap });

  it("lists every QO in the window, soonest first, at FODS's amount", () => {
    expect(qos.map((q) => [q.name, q.summer, q.season, q.amount])).toEqual([
      ["Noa Essengue", 2029, "2029-30", 12_255_489],
      ["Zuby Ejiofor", 2029, "2029-30", 3_500_000],
      ["Malique Lewis", 2029, "2029-30", 3_500_000],
      ["Darryn Peterson", 2030, "2030-31", 25_737_261],
    ]);
  });

  it("qualifies a keeper or a player worth his QO that season, lets the rest go, and caps the match at the lowest max", () => {
    const by = (n: string) => qos.find((q) => q.name === n)!;
    expect(by("Darryn Peterson")).toMatchObject({ call: "qualify", value: 1433, matchUpTo: Math.min(Math.round(rateWorth(RATE, 1433)), Math.round(0.25 * cap.bands.softCap)) });
    expect(by("Noa Essengue").call).toBe("qualify");
    // Not a keeper, but worth more than $3.5M at the going rate on 574 points.
    expect(by("Zuby Ejiofor")).toMatchObject({ call: "qualify", value: 574, worth: Math.round(rateWorth(RATE, 574)) });
    expect(by("Malique Lewis").call).toBe("no-qo");
    expect(by("Malique Lewis").why).toMatch(/no QO, he becomes a UFA/);
    // Kyle's own call wins.
    const decided = qualifyingOfferCalendar({ cards: CARDS, currentSeason: 2027, competeSeason: 2030, rate: RATE, cap, decided: { "Zuby Ejiofor": "no-qo" } });
    expect(decided.find((q) => q.name === "Zuby Ejiofor")).toMatchObject({ call: "no-qo", decided: true });
  });

  it("puts the calendar and every RFA of the class on the offseason plan; picks take the draft board's slot and salary", () => {
    const input: OffseasonInput = {
      date: "2026-12-08",
      currentSeason: 2027,
      competeSeason: 2030,
      cap,
      cards: CARDS,
      rate: RATE,
      picks: [{ year: 2027, round: 1, from: "CLE", fromRank: 29 }, { year: 2027, round: 1, from: "LAC", fromRank: 4 }, { year: 2027, round: 2, from: "NO", fromRank: 1 }],
      teams: 30,
      rookieScale: { season: "2026-27", bySlot: Array.from({ length: 30 }, (_, i) => 13_000_000 - i * 350_000), note: "test" },
      board: [{ year: 2027, round: 1, from: "CLE", expectedSlot: 8, likelySlot: 12, range: [2, 12], salary: 8_092_890 }, { year: 2027, round: 2, from: "NO", expectedSlot: 58.4, range: [57, 60] }],
      league: [{ team: "Other", contracts: [{ id: "x", name: "Young Rfa", unit: "active", years: [{ season: "2026-27", salary: 5_000_000 }, { season: "2027-28", salary: 7_000_000, kind: "qualifying-offer" }] } as never], values: [{ id: "x", name: "Young Rfa", age: 23, seasons: [700, 900, 1000, 1100, 1150] }] }],
    };
    const plan = offseasonPlan(input);
    expect(plan.qualifyingOffers?.length).toBe(4);
    expect(plan.restricted).toEqual([{ name: "Young Rfa", team: "Other", qo: 7_000_000 }]);
    const cle = plan.picks.find((p) => p.from === "CLE")!;
    expect(cle).toMatchObject({ slot: 8, expectedSlot: 8, range: [2, 12], salary: [8_092_890, Math.round(8_092_890 * 1.07)] });
    expect(cle.note).toMatch(/expected slot 8.0 on the draft board \(finish odds and the lottery, 2 to 12 in 8 of 10\)/);
    // A pick the board lacks keeps today's standings.
    const lac = plan.picks.find((p) => p.from === "LAC")!;
    expect(lac.slot).toBe(27);
    expect(lac.expectedSlot).toBeUndefined();
    expect(plan.picks.find((p) => p.from === "NO")).toMatchObject({ slot: 58, salary: [2_000_000, 2_000_000] });
  });
});
