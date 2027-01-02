import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseBaseballLineupPage } from "@fa/connector-fods";
import { loadRuleset } from "@fa/rules";
import { readDayRates, type DayRatesFile } from "../src/mlb/lineup";
import { callUpIdeas, fodsIlDuration, fodsSpCounts, ilMoveIdeas, oneYearBidPoints, pickupIdeas, pickupRoomM, type CallUpInput, type GwinnettPlayer, type PickupCandidate, type PickupInput } from "../src/mlb/pickups";

const ROOT = resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(resolve(ROOT, p), "utf8");
const page = parseBaseballLineupPage(read("fixtures/baseball/fods/lineup-2026-12-11.html"));
const rates = readDayRates(JSON.parse(read("leagues/baseball/day-rates-2027.json")) as DayRatesFile);
const ruleset = loadRuleset(JSON.parse(read("leagues/baseball/ruleset.v1.json"))).ruleset!;
// Gwinnett's roster on Dec 10 2026: the Lineup page's 25 active players, its minors (these six on the 40-man).
const FORTY = new Set(["Ronel Blanco", "Joe Musgrove", "Nestor Cortes", "Tyron Guerrero", "Brandon Woodruff", "Eric Wagaman"]);
const roster: GwinnettPlayer[] = page.rows.map((r) => {
  const rate = rates.byFods.get(r.id);
  return { fodsId: r.id, name: r.name, status: r.minors ? (FORTY.has(r.name) ? "forty-minors" : "minors") : "active", ...(rate ? { rate } : {}), ...(rate?.mlbam ? { mlbam: rate.mlbam } : {}), optionable: true };
});
const free: PickupCandidate[] = [...rates.byMlbam.values()].filter((d) => !d.fodsId).map((d) => ({ name: d.name, mlbam: d.mlbam!, rate: d, source: "fa" as const }));
const input = (over: Partial<PickupInput> = {}): PickupInput => ({
  roster, candidates: free, ruleset,
  counts: { active: 25, activeMax: 26, forty: 40, fortyMax: 40 },
  money: { payrollM: 235, taxLineM: 244, overAllowedM: 20, minAav: 780_000 },
  restOfSeason: 1, ...over,
});
const p = (name: string) => roster.find((x) => x.name === name)!;

describe("pickups", () => {
  it("finds the free agents who beat Gwinnett's weakest spots, best first, two at most", () => {
    const ideas = pickupIdeas(input());
    expect(ideas.map((i) => i.name)).toEqual(["Brayan Rocchio", "Luis Medina"]);
    expect(ideas[0]).toMatchObject({ role: "H", gain: 57.6, replaces: { name: "Nick Sogard" }, bid: { years: 1, aav: 780_000, points: 1.56, maxAav: 1_560_000 } });
    expect(ideas[0]!.why).toBe("H projected 361.5 pts for 2027: adds 57.6 pts to the best lineup (replaces Nick Sogard, 201.1)");
    expect(ideas[1]).toMatchObject({ role: "RP", gain: 40.2, replaces: { name: "Alex Lange" } });
  });

  it("says what a full 40-man needs (Kyle's own release or DFA) and a full 26-man", () => {
    const [idea] = pickupIdeas(input({ counts: { active: 26, activeMax: 26, forty: 40, fortyMax: 40 } }));
    expect(idea!.needs).toEqual([
      "A 40-man spot (40/40): release or DFA someone yourself, the least projected is Alex Lange",
      "A 26-man spot (26/26): option Nick Sogard down",
    ]);
    expect(pickupIdeas(input({ counts: { active: 20, activeMax: 26, forty: 30, fortyMax: 40 } }))[0]!.needs).toEqual([]);
  });

  it("scales the gain to the season left and leaves out small gains, skipped and rostered players", () => {
    expect(pickupIdeas(input({ restOfSeason: 0.5 }))[0]!.gain).toBe(28.8);
    expect(pickupIdeas(input({ restOfSeason: 0.2 }))).toEqual([]);
    expect(pickupIdeas(input({ skip: new Set(["677587"]) }))[0]!.name).toBe("Luis Medina");
    const marte = rates.byFods.get(p("Ketel Marte").fodsId)!;
    expect(pickupIdeas(input({ candidates: [{ name: "Ketel Marte", mlbam: marte.mlbam!, rate: marte, source: "fa" }] }))).toEqual([]);
  });

  it("stays inside the money Kyle allowed; a waiver claim is his own tap on FODS", () => {
    expect(pickupIdeas(input({ money: { payrollM: 263.5, taxLineM: 244, overAllowedM: 20, minAav: 780_000 } }))).toEqual([]);
    // The bids already out use the same room (audit B-56): $235M of payroll with $28.5M out leaves $0.5M, under the minimum.
    expect(pickupRoomM({ payrollM: 235, taxLineM: 244, overAllowedM: 20, minAav: 780_000, outM: 28.5 })).toBeCloseTo(0.5);
    expect(pickupIdeas(input({ money: { payrollM: 235, taxLineM: 244, overAllowedM: 20, minAav: 780_000, outM: 28.5 } }))).toEqual([]);
    const rocchio = free.find((c) => c.name === "Brayan Rocchio")!;
    const [claim] = pickupIdeas(input({ candidates: [{ ...rocchio, source: "waivers", salaryM: 3 }] }));
    expect(claim!.bid).toBeUndefined();
    expect(claim!.needs[0]).toMatch(/Claim him on FODS yourself/);
    expect(pickupIdeas(input({ candidates: [{ ...rocchio, source: "waivers", salaryM: 40 }] }))).toEqual([]);
  });

  it("values a pitcher by the pitching plan's slot-aware gain when the worker passes one", () => {
    const seen: string[] = [];
    const ideas = pickupIdeas(input({
      pitcherGain: (c) => {
        seen.push(c.name);
        return c.name === "Luis Medina" ? { gain: 64.2, replaces: { name: "Alex Lange", fodsId: p("Alex Lange").fodsId, pts: 50 }, why: "RP: +64.2 pts to Gwinnett's 2 SP and 4 RP slots a day over the rest of the season" } : { gain: 0, why: "no gain" };
      },
      restOfSeason: 0.5,
    }));
    expect(seen).not.toContain("Brayan Rocchio"); // hitters keep the lineup's own measure
    const medina = ideas.find((i) => i.name === "Luis Medina")!;
    expect(medina).toMatchObject({ gain: 64.2, replaces: { name: "Alex Lange" } }); // not scaled again by the season left
    expect(medina.why).toContain("RP: +64.2 pts to Gwinnett's 2 SP and 4 RP slots a day");
  });

  it("prices a one-year bid as FODS does", () => {
    expect(oneYearBidPoints(780_000)).toBe(1.56);
    expect(oneYearBidPoints(2_500_000)).toBe(5);
  });
});

describe("IL moves", () => {
  const counts = { active: 25, activeMax: 26, forty: 40, fortyMax: 40 };
  const on = (days: number) => ({ on: true, days, date: "2027-05-02", description: "placed on the IL" });

  it("an outfielder on MLB's 10-day IL: FODS's 10-day IL and the 40-man outfielder up", () => {
    const ideas = ilMoveIdeas({ roster, counts, mlbIl: new Map([[p("Nathan Lukes").mlbam!, on(10)]]) });
    expect(ideas).toHaveLength(1);
    expect(ideas[0]!.steps).toEqual([
      { move: "il", playerId: p("Nathan Lukes").fodsId, player: "Nathan Lukes", duration: 10 },
      { move: "26man", playerId: p("Eric Wagaman").fodsId, player: "Eric Wagaman" },
    ]);
  });

  it("a starter on the 15-day IL brings up the best 40-man starter; on the 60-day, a 40-man spot opens", () => {
    const ideas = ilMoveIdeas({ roster, counts, mlbIl: new Map([[p("Logan Webb").mlbam!, on(15)]]) });
    expect(ideas[0]!.steps.map((s) => [s.move, s.player, s.duration])).toEqual([
      ["il", "Logan Webb", 15],
      ["26man", "Brandon Woodruff", undefined],
    ]);
    const noForty = roster.map((x): GwinnettPlayer => (x.status === "forty-minors" ? { ...x, status: "minors" } : x));
    const sixty = ilMoveIdeas({ roster: noForty, counts, mlbIl: new Map([[p("Logan Webb").mlbam!, on(60)]]) });
    expect(sixty[0]!.steps.map((s) => s.move)).toEqual(["il", "40man", "26man"]);
    const fifteen = ilMoveIdeas({ roster: noForty, counts, mlbIl: new Map([[p("Logan Webb").mlbam!, on(15)]]) });
    expect(fifteen[0]!.steps.map((s) => s.move)).toEqual(["il"]);
    expect(fifteen[0]!.needs[0]).toMatch(/Nobody in the minors fits/);
  });

  it("with MLB's levels read, the call-up is one MLB has on an active roster, else the IL move goes alone (audit BUG-006)", () => {
    const lvl = (pairs: Array<[string, "mlb" | "il" | "minors" | "none"]>) => new Map(pairs.map(([n, l]) => [p(n).mlbam!, { level: l }]));
    const mlbIl = new Map([[p("Nathan Lukes").mlbam!, on(10)]]);
    // Wagaman fits best but MLB has him in the minors: the next who fits and is up comes instead, or nobody.
    const fitting = ilMoveIdeas({ roster, counts, mlbIl }).map((i) => i.steps[1]!.player);
    expect(fitting).toEqual(["Eric Wagaman"]);
    const down = ilMoveIdeas({ roster, counts, mlbIl, mlbLevel: lvl([["Eric Wagaman", "minors"]]) });
    expect(down[0]!.steps.map((s) => s.move)).toEqual(["il"]);
    expect(down[0]!.needs).toEqual(["Nobody who fits his spot is on an MLB active roster (one MLB has in the minors scores nothing): a pickup may (the pickup list)"]);
    const up = ilMoveIdeas({ roster, counts, mlbIl, mlbLevel: lvl([["Eric Wagaman", "mlb"]]) });
    expect(up[0]!.steps.map((s) => [s.move, s.player])).toEqual([["il", "Nathan Lukes"], ["26man", "Eric Wagaman"]]);
    expect(up[0]!.why).toMatch(/Eric Wagaman up \(\d+ pts projected, on his club's active roster\)$/);
    expect(ilMoveIdeas({ roster, counts, mlbIl })[0]!.why).toMatch(/pts projected, his MLB level not read\)$/);
  });

  it("back from MLB's IL: option the weakest of his role first when the 26-man is full, never a blind activation", () => {
    const onIl = roster.map((x): GwinnettPlayer => (x.name === "Brandon Woodruff" ? { ...x, status: "il" } : x));
    const off = { on: false, date: "2027-06-01", description: "activated" };
    // Room on the 40-man and under the six starters (the sender checks both before it posts: audit B-52).
    const counts = { active: 25, activeMax: 26, forty: 39, fortyMax: 40 };
    const sp = { spOnActive: 5, spMax: 6 };
    const full = ilMoveIdeas({ roster: onIl, counts: { ...counts, active: 26 }, ...sp, mlbIl: new Map([[p("Brandon Woodruff").mlbam!, off]]) });
    expect(full[0]!.steps.map((s) => [s.move, s.player])).toEqual([
      ["option", "Luis Gil"],
      ["activate", "Brandon Woodruff"],
    ]);
    const room = ilMoveIdeas({ roster: onIl, counts, ...sp, mlbIl: new Map([[p("Brandon Woodruff").mlbam!, off]]) });
    expect(room[0]!.steps.map((s) => s.move)).toEqual(["activate"]);
    const stuck = ilMoveIdeas({ roster: onIl.map((x) => ({ ...x, optionable: false })), counts: { ...counts, active: 26 }, ...sp, mlbIl: new Map([[p("Brandon Woodruff").mlbam!, off]]) });
    expect(stuck[0]!.steps).toEqual([]);
    expect(stuck[0]!.needs[0]).toMatch(/A 26-man spot/);
  });

  it("an activation is one tap only with room on the 40-man and under the six starters (audit B-52)", () => {
    const onIl = roster.map((x): GwinnettPlayer => (x.name === "Brandon Woodruff" ? { ...x, status: "il" } : x));
    const off = { on: false, date: "2027-06-01", description: "activated" };
    const mlbIl = new Map([[p("Brandon Woodruff").mlbam!, off]]);
    const open = { active: 25, activeMax: 26, forty: 39, fortyMax: 40 };
    // 25/26 and 40/40: FODS's sender refuses it, so the idea has no steps and says the room it needs.
    const fortyFull = ilMoveIdeas({ roster: onIl, counts: { ...open, forty: 40 }, spOnActive: 5, spMax: 6, mlbIl });
    expect(fortyFull[0]!.steps).toEqual([]);
    expect(fortyFull[0]!.needs).toEqual([expect.stringMatching(/A 40-man spot \(40\/40\)/)]);
    // Six starters already on the 26-man: a starter's activation waits; a starter optioned down for him makes the room.
    const sixth = ilMoveIdeas({ roster: onIl, counts: open, spOnActive: 6, spMax: 6, mlbIl });
    expect(sixth[0]!.steps).toEqual([]);
    expect(sixth[0]!.needs).toEqual([expect.stringMatching(/A starter's spot \(6\/6/)]);
    const swap = ilMoveIdeas({ roster: onIl, counts: { ...open, active: 26 }, spOnActive: 6, spMax: 6, mlbIl });
    expect(swap[0]!.steps.map((s) => [s.move, s.player])).toEqual([["option", "Luis Gil"], ["activate", "Brandon Woodruff"]]);
    expect(fodsSpCounts(p("Luis Gil").rate)).toBe(true);
    // The starters' count not read: never a clean one-tap idea for a starter; a hitter needs no such count.
    const unknown = ilMoveIdeas({ roster: onIl, counts: open, mlbIl });
    expect(unknown[0]!.steps).toEqual([]);
    expect(unknown[0]!.needs[0]).toMatch(/starting pitcher count was not read/);
    const hitter = roster.map((x): GwinnettPlayer => (x.name === "Nathan Lukes" ? { ...x, status: "il" } : x));
    expect(ilMoveIdeas({ roster: hitter, counts: open, mlbIl: new Map([[p("Nathan Lukes").mlbam!, off]]) })[0]!.steps.map((s) => s.move)).toEqual(["activate"]);
  });

  it("maps MLB's lists to FODS's lengths and skips open moves", () => {
    expect(fodsIlDuration(7, "H")).toBe(10);
    expect(fodsIlDuration(10, "SP")).toBe(15);
    expect(fodsIlDuration(60, "RP")).toBe(60);
    expect(ilMoveIdeas({ roster, counts, mlbIl: new Map([[p("Nathan Lukes").mlbam!, on(10)]]), skip: new Set([p("Nathan Lukes").fodsId]) })).toEqual([]);
  });
});

describe("call-ups (MLB's rosters → FODS's 26-man)", () => {
  const level = (pairs: Array<[string, "mlb" | "il" | "minors" | "none"]>) => new Map(pairs.map(([n, l]) => [p(n).mlbam!, { level: l }]));
  const call = (over: Partial<CallUpInput>): CallUpInput => ({ roster, counts: { active: 26, activeMax: 26, forty: 39, fortyMax: 40 }, mlbLevel: new Map(), spMax: 6, restOfSeason: 1, ...over });
  const moves = (i: { steps: Array<{ move: string; player: string }> }) => i.steps.map((s) => [s.move, s.player]);

  it("counts every pitcher listed at SP against the six, an SP/RP one too (the commissioner, Dec 29 2026)", () => {
    expect(fodsSpCounts(p("Logan Webb").rate)).toBe(true);
    expect(fodsSpCounts(p("Nick Martinez").rate)).toBe(true);
    expect(fodsSpCounts(p("DL Hall").rate)).toBe(false);
  });

  it("a 40-man starter MLB has up replaces one MLB sent down, who scores nothing there", () => {
    const [idea] = callUpIdeas(call({ mlbLevel: level([["Brandon Woodruff", "mlb"], ["Luis Gil", "minors"]]) }));
    expect(moves(idea!)).toEqual([["option", "Luis Gil"], ["26man", "Brandon Woodruff"]]);
    expect(idea!.why).toBe("Brandon Woodruff is on his club's active roster (194.4 pts projected for 2027): up for Luis Gil, in the minors, scoring nothing there, +194.4 pts for the season left");
  });

  it("a minor leaguer off the 40-man: the 40-man first, then the call-up, for the least projected of his side", () => {
    const [idea] = callUpIdeas(call({ mlbLevel: level([["Daniel Schneemann", "mlb"]]) }));
    expect(moves(idea!)).toEqual([["option", "Nick Sogard"], ["40man", "Daniel Schneemann"], ["26man", "Daniel Schneemann"]]);
    const full = callUpIdeas(call({ counts: { active: 26, activeMax: 26, forty: 40, fortyMax: 40 }, mlbLevel: level([["Daniel Schneemann", "mlb"]]) }));
    expect(full[0]!.steps).toEqual([]);
    expect(full[0]!.needs).toEqual(["A 40-man spot (40/40): release or DFA someone yourself"]);
  });

  it("with a spot open nobody goes down; the six starters' cap still swaps a starter for a starter", () => {
    const [room] = callUpIdeas(call({ counts: { active: 25, activeMax: 26, forty: 39, fortyMax: 40 }, mlbLevel: level([["Pedro Pages", "mlb"]]) }));
    expect(moves(room!)).toEqual([["40man", "Pedro Pages"], ["26man", "Pedro Pages"]]);
    const [sp] = callUpIdeas(call({ counts: { active: 25, activeMax: 26, forty: 39, fortyMax: 40 }, spOnActive: 6, mlbLevel: level([["Brandon Woodruff", "mlb"]]) }));
    expect(moves(sp!)).toEqual([["option", "Luis Gil"], ["26man", "Brandon Woodruff"]]);
  });

  it("never sends the backup catcher down for a non-catcher: two catchers stay on the 26-man (Kyle's Pages tender)", () => {
    // 2027: Max Muncy (C on Dec 10) is a free agent; Pages, tendered, is up with Stephenson.
    const withPages = roster.filter((x) => x.name !== "Max Muncy").map((x): GwinnettPlayer => (x.name === "Pedro Pages" ? { ...x, status: "active" } : x));
    // Pages (161.8) is the least projected active hitter; with Stephenson the only other catcher, Sogard (201.1) goes.
    const [idea] = callUpIdeas(call({ roster: withPages, mlbLevel: level([["Daniel Schneemann", "mlb"]]) }));
    expect(moves(idea!)).toEqual([["option", "Nick Sogard"], ["40man", "Daniel Schneemann"], ["26man", "Daniel Schneemann"]]);
    const back = withPages.map((x): GwinnettPlayer => (x.name === "Nathan Lukes" ? { ...x, status: "il" } : x));
    const off = { on: false, date: "2027-06-01", description: "activated" };
    const [act] = ilMoveIdeas({ roster: back, counts: { active: 26, activeMax: 26, forty: 39, fortyMax: 40 }, mlbIl: new Map([[p("Nathan Lukes").mlbam!, off]]) });
    expect(act!.steps.map((x) => [x.move, x.player])).toEqual([["option", "Nick Sogard"], ["activate", "Nathan Lukes"]]);
  });

  it("leaves alone a player whose MLB level is unknown, a small gain, and an open move", () => {
    expect(callUpIdeas(call({}))).toEqual([]);
    expect(callUpIdeas(call({ mlbLevel: level([["Luke Raley", "mlb"]]) }))).toEqual([]); // 205.7 over Sogard's 201.1
    expect(callUpIdeas(call({ restOfSeason: 0.05, mlbLevel: level([["Brandon Woodruff", "mlb"]]) }))).toEqual([]);
    expect(callUpIdeas(call({ mlbLevel: level([["Brandon Woodruff", "mlb"]]), skip: new Set([p("Brandon Woodruff").fodsId]) }))).toEqual([]);
  });

  it("in spring, MLB's A means the 40-man and not optioned: the words say so (audit BUG-042)", () => {
    const [idea] = callUpIdeas(call({ spring: true, mlbLevel: level([["Brandon Woodruff", "mlb"], ["Luis Gil", "minors"]]) }));
    expect(moves(idea!)).toEqual([["option", "Luis Gil"], ["26man", "Brandon Woodruff"]]);
    expect(idea!.why).toBe(
      "Brandon Woodruff is on his club's 40-man and not optioned (spring: the 26-man is not set yet) (194.4 pts projected for 2027): up for Luis Gil, optioned or not on his club's 40-man (spring), scoring nothing there, +194.4 pts for the season left",
    );
  });

  it("someone who cannot be optioned is Kyle's to DFA or release: the idea has no steps", () => {
    const [idea] = callUpIdeas(call({ roster: roster.map((x) => ({ ...x, optionable: false })), mlbLevel: level([["Brandon Woodruff", "mlb"], ["Luis Gil", "minors"]]) }));
    expect(idea!.steps).toEqual([]);
    expect(idea!.needs[0]).toMatch(/^Luis Gil cannot be optioned/);
  });
});
