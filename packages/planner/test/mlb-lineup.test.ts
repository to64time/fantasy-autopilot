import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { type BaseballLineupPage, baseballLineupProblems, baseballSlotCaps, parseBaseballLineupPage } from "@fa/connector-fods";
import { type MlbRosterEvent, parseMlbSchedule, playableGames, teamDays, type TeamDay } from "@fa/ingest";
import { loadRuleset } from "@fa/rules";
import {
  FALLBACK_RATES, dayRateFromValues, dayRatesFile, lineupPushText, lineupToSave, mlbAway, nameKey, planBaseballLineup, projectPlayerDay, rateFor, readDayRates, replanLineup,
  type DayRatesFile, type LineupPage, type LineupPageRow,
} from "../src/mlb/lineup";

const ROOT = resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(resolve(ROOT, p), "utf8");
const page = parseBaseballLineupPage(read("fixtures/baseball/fods/lineup-2026-12-11.html")) as LineupPage;
const ratesFile = JSON.parse(read("leagues/baseball/day-rates-2027.json")) as DayRatesFile;
const rates = readDayRates(ratesFile);
const loaded = loadRuleset(JSON.parse(read("leagues/baseball/ruleset.v1.json")));
const ruleset = loaded.ruleset!;
// A real game day: Jul 18 2026 (a split doubleheader, a postponed game, every probable and batting order posted).
const clubs = teamDays(playableGames(parseMlbSchedule(JSON.parse(read("fixtures/baseball/mlb/schedule-2026-07-18.json")), "2026-07-18")));

const row = (name: string) => page.rows.find((r) => r.name === name)!;
const day = (over: Partial<TeamDay> = {}): TeamDay => ({ games: 1, firstPitch: "2027-04-01T23:05:00Z", probables: [], lineup: new Set(), lineupsPosted: false, postedGames: 0, opponents: [1], home: [true], ...over });

describe("day rates from the projection model's values", () => {
  it("turns a season into points per start or appearance and the share of games", () => {
    expect(dayRateFromValues({ name: "Ketel Marte", role: "H", eligible: "2B,DH,UT", pts: "464.2", pa: "568", mlbam_id: "606466", fods_id: "e3a" })).toEqual({
      name: "Ketel Marte", fodsId: "e3a", mlbam: 606466, role: "H", eligible: ["2B", "DH", "UT"], pts: 464.2, hit: { perStart: 3.43, startRate: 0.835 },
    });
    expect(dayRateFromValues({ name: "Logan Webb", role: "SP", slot: "SP", pts: "315.2", ip: "161.0", gs: "26.9" })?.sp).toEqual({ perStart: 11.72 });
    expect(dayRateFromValues({ name: "DL Hall", role: "RP", slot: "RP", pts: "105.0", ip: "59.5", gs: "4.4" })?.rp).toEqual({ perApp: 1.76, appRate: 0.367 });
    expect(dayRateFromValues({ name: "No Time", role: "P", pts: "0", ip: "" })).toBeUndefined();
    expect(dayRateFromValues({ name: "No PA", role: "H", pts: "12", pa: "" })).toBeUndefined();
  });

  it("a two-way player counts as a hitter only, on his batting points per PA (audit BUG-052)", () => {
    const twp = dayRateFromValues({ name: "Two Way", role: "TWP", slot: "UT+RP(starts)", pts: "756.3", pa: "623", ip: "50", gs: "10", pts_per_pa: "1.0" });
    expect(twp).toMatchObject({ role: "H", hit: { perStart: 4.2, startRate: 0.916 } });
    expect(twp?.sp).toBeUndefined();
    // Without the per-PA column his season points hold his pitching too: no rate rather than a wrong one.
    expect(dayRateFromValues({ name: "Two Way", role: "TWP", slot: "UT+RP(starts)", pts: "756.3", pa: "623", ip: "50", gs: "10" })).toBeUndefined();
  });

  it("writes and reads the compact file; a name held by two players is not a key", () => {
    const file = dayRatesFile(
      [
        { name: "Yunior Marte", role: "SP", slot: "SP", pts: "100", gs: "10", mlbam_id: "1" },
        { name: "Yunior Marte", role: "RP", slot: "RP", pts: "50", ip: "40", mlbam_id: "2" },
        { name: "José Ramírez", role: "H", pts: "500", pa: "650", mlbam_id: "3", fods_id: "f3" },
        { name: "Nobody", role: "H", pts: "50", pa: "100" },
      ],
      { version: "t", season: 2027, source: "test", madeAt: "2026-12-11" },
    );
    expect(file.rows).toHaveLength(3);
    const r = readDayRates(file);
    expect(r.byName.has(nameKey("Yunior Marte"))).toBe(false);
    expect(r.byName.get("jose ramirez")?.fodsId).toBe("f3");
    expect(r.byMlbam.get(2)?.rp?.perApp).toBe(1.25);
  });

  it("finds a player by FODS id, then MLBAM id, then a name only one player holds (audit H-16)", () => {
    const file = dayRatesFile(
      [
        { name: "Yunior Marte", role: "SP", slot: "SP", pts: "100", gs: "10", mlbam_id: "1" },
        { name: "Yunior Marte", role: "RP", slot: "RP", pts: "50", ip: "40", mlbam_id: "2" },
        { name: "José Ramírez", role: "H", pts: "500", pa: "650", mlbam_id: "3", fods_id: "f3" },
        { name: "Jo Adell", role: "H", pts: "300", pa: "500", mlbam_id: "4" },
      ],
      { version: "t", season: 2027, source: "test", madeAt: "2026-12-11" },
    );
    const r = readDayRates(file);
    expect(rateFor(r, { fodsId: "f3", name: "Somebody Else" })?.name).toBe("José Ramírez");
    expect(rateFor(r, { fodsId: "unknown", mlbam: 2, name: "Yunior Marte" })?.role).toBe("RP");
    expect(rateFor(r, { fodsId: "unknown", name: "Jo Adell" })?.mlbam).toBe(4);
    expect(rateFor(r, { fodsId: "unknown", name: "Yunior Marte" })).toBeUndefined(); // two players hold the name
    expect(rateFor(r, { fodsId: "unknown" })).toBeUndefined();
  });

  it("covers Gwinnett's whole Lineup page", () => {
    expect(ratesFile.columns).toEqual(["fodsId", "mlbam", "name", "role", "eligible", "pts", "hitPerStart", "startRate", "spPerStart", "rpPerApp", "appRate"]);
    expect(page.rows.filter((r) => !rates.byFods.has(r.id)).map((r) => r.name)).toEqual([]);
  });
});

describe("a player's day", () => {
  const marte = rates.byFods.get(row("Ketel Marte").id)!;
  const webb = rates.byFods.get(row("Logan Webb").id)!;
  const hall = rates.byFods.get(row("DL Hall").id)!;

  it("a hitter: the posted lineup decides; before it, his share of starts", () => {
    expect(projectPlayerDay(row("Ketel Marte"), marte, undefined).value).toBe(0);
    expect(projectPlayerDay(row("Ketel Marte"), marte, day()).value).toBeCloseTo(3.43 * 0.835, 2);
    expect(projectPlayerDay(row("Ketel Marte"), marte, day({ lineup: new Set([606466]), lineupsPosted: true, postedGames: 1 }))).toMatchObject({ value: 3.43, why: "in the posted lineup" });
    expect(projectPlayerDay(row("Ketel Marte"), marte, day({ lineup: new Set([1]), lineupsPosted: true, postedGames: 1 }))).toMatchObject({ value: 0, why: "not in the posted lineup" });
    // A doubleheader with one order posted: the posted start, and his share of the second game.
    expect(projectPlayerDay(row("Ketel Marte"), marte, day({ games: 2, lineup: new Set([606466]), postedGames: 1 })).value).toBeCloseTo(3.43 * 1.835, 1);
  });

  it("a doubleheader counts each posted order on its own: in game 1's only is one start (audit BUG-011)", () => {
    const both = { games: 2, lineupsPosted: true, postedGames: 2 };
    // Both orders posted, he is in game 1's only: one start, not two.
    expect(projectPlayerDay(row("Ketel Marte"), marte, day({ ...both, lineup: new Set([606466, 1]), postedLineups: [new Set([606466]), new Set([1])] }))).toMatchObject({ value: 3.43, why: "doubleheader, in 1 of the 2 posted lineups" });
    // In both: two starts.
    expect(projectPlayerDay(row("Ketel Marte"), marte, day({ ...both, lineup: new Set([606466]), postedLineups: [new Set([606466]), new Set([606466])] }))).toMatchObject({ value: 6.86, why: "in the posted lineup (doubleheader)" });
    // Game 1's order alone posted, he is in it: the start, and his share of game 2 (as before).
    expect(projectPlayerDay(row("Ketel Marte"), marte, day({ games: 2, postedGames: 1, lineup: new Set([606466]), postedLineups: [new Set([606466])] })).value).toBeCloseTo(3.43 * 1.835, 1);
    // MLB's split doubleheader of Jul 18 2026: each club's two orders are kept apart.
    const dh = [...clubs.values()].find((d) => d.games === 2 && d.postedGames === 2)!;
    expect(dh.postedLineups).toHaveLength(2);
    expect(new Set([...dh.postedLineups![0]!, ...dh.postedLineups![1]!])).toEqual(dh.lineup);
  });

  it("a starter scores only on a day he starts; unannounced, a fifth of a start", () => {
    expect(projectPlayerDay(row("Logan Webb"), webb, day({ probables: [657277] }))).toMatchObject({ value: 11.72, why: "probable starter" });
    expect(projectPlayerDay(row("Logan Webb"), webb, day({ probables: [1] }))).toMatchObject({ value: 0, why: "not starting today" });
    // The pitching plan's matchup term (docs/BASEBALL-PITCHING.md) moves a probable's start, never below zero.
    const adj = (a: number) => (id: number) => (id === 657277 ? { adj: a, note: "at COL, matchup " + a.toFixed(1) } : undefined);
    expect(projectPlayerDay(row("Logan Webb"), webb, day({ probables: [657277] }), undefined, adj(-1.5))).toMatchObject({ value: 10.22, why: "probable starter at COL, matchup -1.5" });
    expect(projectPlayerDay(row("Logan Webb"), webb, day({ probables: [657277] }), undefined, adj(-40)).value).toBe(0);
    expect(projectPlayerDay(row("Logan Webb"), webb, day()).value).toBeCloseTo(11.72 * 0.2, 2);
  });

  it("a reliever: points per appearance times his share; a missing projection falls back", () => {
    expect(projectPlayerDay(row("DL Hall"), hall, day({ probables: [1] })).value).toBeCloseTo(1.76 * 0.367, 2);
    expect(projectPlayerDay(row("DL Hall"), undefined, day({ probables: [1] }))).toMatchObject({ fallback: true });
  });

  it("a reliever-rated pitcher MLB names the starter is valued as a starter that day (audit B-53)", () => {
    expect(hall.sp).toBeUndefined();
    const r = projectPlayerDay(row("DL Hall"), hall, day({ probables: [hall.mlbam!] }));
    expect(r.value).toBe(FALLBACK_RATES.sp.sp!.perStart);
    expect(r.why).toMatch(/^probable starter/);
    expect(r.value).toBeGreaterThan(projectPlayerDay(row("DL Hall"), hall, day({ probables: [1] })).value);
  });
});

describe("where MLB has a player (audit D-18)", () => {
  const D = "2026-07-18";
  const ev = (kind: MlbRosterEvent["kind"], date = D, days?: number): MlbRosterEvent => ({ id: 1, mlbam: 7, name: "X", date, kind, ...(days ? { days } : {}), description: kind });
  it("MLB's IL, the minors and no club keep him out; a posted order, a probable start or a move back today put him in", () => {
    const il = new Map([[7, { level: "il" as const, code: "D15" }]]);
    expect(mlbAway(7, D, day(), il)).toBe("on MLB's 15-day IL");
    expect(mlbAway(7, D, day(), new Map([[7, { level: "minors" as const, code: "MIN" }]]))).toBe("in the minors (MLB)");
    expect(mlbAway(7, D, day(), new Map([[7, { level: "none" as const }]]))).toBe("without an MLB club");
    expect(mlbAway(7, D, day(), new Map([[7, { level: "mlb" as const, code: "A" }]]))).toBeUndefined();
    expect(mlbAway(7, D, day({ lineup: new Set([7]), postedGames: 1, lineupsPosted: true }), il)).toBeUndefined();
    expect(mlbAway(7, D, day({ probables: [7] }), il)).toBeUndefined();
    expect(mlbAway(7, D, day(), il, [ev("il-activated")])).toBeUndefined(); // the roster read lags today's activation
    expect(mlbAway(7, D, day(), il, [ev("il-activated", "2026-07-17")])).toBe("on MLB's 15-day IL"); // yesterday's: the read decides
    expect(mlbAway(7, D, day(), new Map([[7, { level: "mlb" as const, code: "A" }]]), [ev("il-placed", D, 10)])).toBe("on MLB's 10-day IL since today");
    expect(mlbAway(7, D, day(), undefined, [ev("optioned")])).toBe("optioned to the minors today");
    expect(mlbAway(undefined, D, day(), il)).toBeUndefined();
    expect(mlbAway(8, D, day(), il)).toBeUndefined(); // not read: not known
  });

  it("a reliever MLB has on its IL scores nothing and loses his RP slot to a healthy one; a posted hitter plays", () => {
    const base = planBaseballLineup({ page, ruleset, rates, clubs });
    const stewart = row("Brock Stewart");
    expect(base.lineup.find((a) => a.id === stewart.id)?.slot).toBe("RP");
    const mlbam = rates.byFods.get(stewart.id)!.mlbam!;
    const p = planBaseballLineup({ page, ruleset, rates, clubs, mlbLevels: new Map([[mlbam, { level: "il", code: "D15" }]]) });
    expect(p.lineup.find((a) => a.id === stewart.id)?.slot).toBe("BENCH");
    expect(p.players.find((x) => x.id === stewart.id)).toMatchObject({ value: 0, why: "on MLB's 15-day IL" });
    expect(p.lineup.filter((a) => a.slot === "RP")).toHaveLength(4);
    expect(p.total).toBe(35.3);
    // Ketel Marte is in Arizona's posted order: a stale IL read never benches him.
    const marte = rates.byFods.get(row("Ketel Marte").id)!.mlbam!;
    const q = planBaseballLineup({ page, ruleset, rates, clubs, mlbLevels: new Map([[marte, { level: "il", code: "D10" }]]) });
    expect(q.lineup.find((a) => a.id === row("Ketel Marte").id)?.slot).toBe("2B");
  });
});

describe("Gwinnett's lineup on a game day (FODS's page, Jul 18 2026's games)", () => {
  const plan = planBaseballLineup({ page, ruleset, rates, clubs });
  const slotOf = (name: string) => plan.lineup.find((a) => a.id === row(name).id)?.slot;

  it("starts the probable starter, the posted hitters and the bullpen; leaves the minors alone", () => {
    expect(slotOf("Logan Webb")).toBe("SP"); // SF's probable
    expect(slotOf("David Peterson")).toBe("BENCH"); // not NYM's starter today
    expect(slotOf("Ketel Marte")).toBe("2B");
    expect(slotOf("Marcus Semien")).toBe("BENCH"); // not in Texas's posted order
    expect(plan.lineup.filter((a) => a.slot === "RP")).toHaveLength(4);
    expect(plan.lineup.filter((a) => a.slot === "OF")).toHaveLength(3);
    expect(plan.lineup.some((a) => a.id === row("Brandon Woodruff").id)).toBe(false); // MINORS: never moved
    expect(plan.total).toBe(35.8);
    expect(plan.current).toBe(0);
  });

  it("uses the smaller SP count (FODS 1, the CBA 2) and says so", () => {
    expect(plan.caps.SP).toBe(1);
    expect(plan.lineup.filter((a) => a.slot === "SP")).toHaveLength(1);
    expect(plan.notes.join(" ")).toMatch(/FODS's page allows 1 SP, the CBA 2/);
  });

  it("always fills a slot: the catcher whose club was rained out still starts when no catcher plays", () => {
    expect(slotOf("Max Muncy")).toBe("C"); // LAD postponed, Stephenson not in Cincinnati's order: 0 either way
  });

  it("a row FODS will not let the form move keeps its starting slot, and the plan fills one fewer there (audit BUG-039)", () => {
    const at = (name: string, over: Partial<LineupPageRow>) => ({ ...page, rows: page.rows.map((r): LineupPageRow => (r.name === name ? { ...r, ...over } : r)) });
    const caps = baseballSlotCaps(page as unknown as BaseballLineupPage, ruleset);
    const problems = (p: LineupPage, plan: ReturnType<typeof planBaseballLineup>) => baseballLineupProblems(p as unknown as BaseballLineupPage, plan.lineup.map((a) => ({ playerId: a.id, slot: a.slot })), caps);
    // An injury mark on a catcher at C, and a select the form does not send with an outfielder at OF.
    const injured = at("Max Muncy", { slot: "C", il: true });
    const a = planBaseballLineup({ page: injured, ruleset, rates, clubs });
    expect(a.lineup.filter((x) => x.slot === "C")).toHaveLength(0);
    expect(problems(injured, a)).toEqual([]);
    expect(a.notes.join(" ")).toMatch(/Kept where FODS has them \(the lineup cannot move them\): Max Muncy at C \(injured\)/);
    const outfielder = page.rows.find((r) => r.options.includes("OF") && !r.minors)!;
    const unsent = at(outfielder.name, { slot: "OF", sent: false });
    const b = planBaseballLineup({ page: unsent, ruleset, rates, clubs });
    expect(b.lineup.filter((x) => x.slot === "OF")).toHaveLength(2);
    expect(problems(unsent, b)).toEqual([]);
    expect(b.notes.join(" ")).toMatch(/at OF \(not in the form\)/);
    // The caps the plan reports stay the page's and the CBA's (the pitching plan reads them).
    expect(b.caps.OF).toBe(3);
  });

  it("no plan from a parsed page fails the save's own check, whatever rows are locked, injured or not in the form (audit BUG-039)", () => {
    const caps = baseballSlotCaps(page as unknown as BaseballLineupPage, ruleset);
    const starting = new Set(ruleset.roster.starters.map((s) => s.slot));
    // Each row at one of its slots (mostly the bench, as a morning's page is), and now and then locked, injured or not
    // in the form.
    const rare = fc.integer({ min: 0, max: 7 }).map((n) => n === 0);
    const slotArb = (r: LineupPageRow) => fc.oneof({ arbitrary: fc.constant(r.slot), weight: 3 }, { arbitrary: fc.constantFrom(...r.options), weight: 2 });
    const rowArb = (r: LineupPageRow) =>
      r.minors
        ? fc.constant(r)
        : fc.record({ slot: slotArb(r), locked: rare, il: rare, unsent: rare }).map((x): LineupPageRow => ({ ...r, slot: x.slot, locked: x.locked, il: x.il || x.slot === "IL", sent: !x.unsent }));
    fc.assert(
      fc.property(fc.tuple(...page.rows.map(rowArb)), (rows) => {
        const p: LineupPage = { ...page, rows };
        // A page whose fixed rows (locked, injured, not in the form) already overfill a slot cannot be saved by any plan.
        const fixed = new Map<string, number>();
        for (const r of rows) if (starting.has(r.slot) && (r.locked || r.il || !r.sent || r.minors)) fixed.set(r.slot, (fixed.get(r.slot) ?? 0) + 1);
        fc.pre([...fixed].every(([slot, n]) => n <= (caps[slot] ?? Infinity)));
        const plan = planBaseballLineup({ page: p, ruleset, rates, clubs });
        expect(baseballLineupProblems(p as unknown as BaseballLineupPage, plan.lineup.map((a) => ({ playerId: a.id, slot: a.slot })), caps)).toEqual([]);
      }),
      { numRuns: 80, seed: 39 },
    );
  });

  it("keeps a row past first pitch where it is", () => {
    const locked: LineupPage = { ...page, rows: page.rows.map((r): LineupPageRow => (r.name === "Marcus Semien" ? { ...r, slot: "2B", locked: true } : r)) };
    const p = planBaseballLineup({ page: locked, ruleset, rates, clubs });
    expect(p.lineup.find((a) => a.id === row("Marcus Semien").id)?.slot).toBe("2B");
    expect(p.lineup.find((a) => a.id === row("Ketel Marte").id)?.slot).not.toBe("2B");
  });

  it("never moves a row the reader held, and says when the page lets nothing move (audit X-04)", () => {
    const held: LineupPage = { ...page, rows: page.rows.map((r): LineupPageRow => (r.name === "Ketel Marte" ? { ...r, slot: "DL", held: 'FODS shows him at "DL", a slot the reader does not know: left as he is' } : r)) };
    const p = planBaseballLineup({ page: held, ruleset, rates, clubs });
    expect(p.lineup.some((a) => a.id === row("Ketel Marte").id)).toBe(false);
    expect(p.changes.some((c) => c.id === row("Ketel Marte").id)).toBe(false);
    expect(p.players.find((x) => x.id === row("Ketel Marte").id)).toMatchObject({ value: 0, why: expect.stringMatching(/does not know/) });
    expect(p.notes.join(" ")).toMatch(/Left as FODS has them \(a slot the reader does not know\): Ketel Marte \(DL\)/);
    const allLocked: LineupPage = { ...page, rows: page.rows.map((r): LineupPageRow => ({ ...r, locked: true })) };
    const q = planBaseballLineup({ page: allLocked, ruleset, rates, clubs });
    expect(q.changes).toEqual([]);
    expect(q.notes.join(" ")).toMatch(/FODS's page shows no row the lineup can move \(40 locked, 0 injured, 15 in the minors, 0 held, 0 not in the form\): nothing is changed/);
  });

  it("re-plans by an approved plan's values: the same page gives the same lineup, a locked row keeps its slot (audit D-20)", () => {
    const values = Object.fromEntries(plan.players.map((p) => [p.id, p.value]));
    expect(replanLineup(page, ruleset, { values }).lineup).toEqual(plan.lineup);
    const lockedMarte: LineupPage = { ...page, rows: page.rows.map((r): LineupPageRow => (r.name === "Ketel Marte" ? { ...r, locked: true } : r)) };
    const again = replanLineup(lockedMarte, ruleset, { values });
    expect(again.lineup.find((a) => a.id === row("Ketel Marte").id)?.slot).toBe("BENCH");
    expect(again.lineup.filter((a) => a.slot === "2B")).toHaveLength(1);
    expect(again.players.find((p) => p.id === row("Logan Webb").id)?.why).toBe("as approved");
  });

  it("starts both probables when the page allows two", () => {
    const two: LineupPage = { ...page, caps: { ...page.caps, SP: 2 } };
    const sf = clubs.get(137)!;
    const nym = clubs.get(121)!;
    const both = new Map(clubs);
    both.set(121, { ...nym, probables: [...nym.probables, 656849] }); // David Peterson's MLBAM id
    const p = planBaseballLineup({ page: two, ruleset, rates, clubs: both, mlbamByFods: new Map([[row("David Peterson").id, 656849]]) });
    expect(sf.probables).toContain(657277);
    expect(p.lineup.filter((a) => a.slot === "SP").map((a) => page.rows.find((r) => r.id === a.id)!.name).sort()).toEqual(["David Peterson", "Logan Webb"]);
    expect(p.notes.join(" ")).not.toMatch(/allows 1 SP/);
  });

  it("the save sends every row: the plan's slots and the rest as the page has them", () => {
    const save = lineupToSave(page, plan);
    expect(Object.keys(save)).toHaveLength(page.rows.length);
    expect(save[row("Brandon Woodruff").id]).toBe("MINORS");
    expect(save[row("Logan Webb").id]).toBe("SP");
  });

  it("the push lists what changed and the projection", () => {
    const push = lineupPushText(plan, { saved: true });
    expect(push.title).toBe(`Gwinnett lineup saved: ${plan.changes.length} changes`);
    expect(push.body).toContain("In SP: Logan Webb (probable starter)");
    expect(push.body.split("\n").length).toBeLessThanOrEqual(10);
    expect(push.body).toMatch(/Projected 35\.8 pts \(\+35\.8\)$/);
    const none = lineupPushText({ ...plan, changes: [] }, { saved: true });
    expect(none.title).toBe("Gwinnett lineup: no changes");
  });
});
