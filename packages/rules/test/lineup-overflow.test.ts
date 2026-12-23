import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hasErrors, requireRuleset, rosterCountOnly, validateLineup } from "../src/index";

const root = new URL("../../../", import.meta.url).pathname;
const rs = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));

describe("a bench over its count only because nobody can fill a starter slot (audit BUG-072)", () => {
  // A full lineup with no kicker on the roster: the K slot sits empty and one more player sits on the bench.
  const p = (id: string, pos: string, locked = false) => ({ id, positions: [pos], ...(locked ? { locked } : {}) });
  const roster = [p("qb", "QB"), p("rb1", "RB"), p("rb2", "RB"), p("wr1", "WR"), p("wr2", "WR"), p("te", "TE"), p("wt", "WR"), p("wr", "RB"), p("def", "DEF"),
    p("b1", "QB"), p("b2", "RB"), p("b3", "RB"), p("b4", "WR"), p("b5", "WR"), p("b6", "TE"), p("b7", "QB")];
  const lineup = [["QB", "qb"], ["RB", "rb1"], ["RB", "rb2"], ["WR", "wr1"], ["WR", "wr2"], ["TE", "te"], ["W/T", "wt"], ["W/R", "wr"], ["DEF", "def"],
    ["BN", "b1"], ["BN", "b2"], ["BN", "b3"], ["BN", "b4"], ["BN", "b5"], ["BN", "b6"], ["BN", "b7"]].map(([slot, playerId]) => ({ slot: slot!, playerId: playerId! }));

  it("is a warning, not an error, so the save and the site accept the lineup", () => {
    const v = validateLineup(rs, roster, lineup);
    expect(hasErrors(v)).toBe(false);
    expect(v.map((x) => x.code)).toEqual(expect.arrayContaining(["bench-overflow-empty-slot", "empty-starter-slot"]));
  });

  it("stays an error when a bench player could have filled an empty slot", () => {
    const noTe = lineup.map((a) => (a.playerId === "te" ? { ...a, slot: "BN" } : a));
    expect(hasErrors(validateLineup(rs, roster, noTe))).toBe(true);
  });
});

describe("the allowance is not for a slot a two-step move would fill (audit BUG-135)", () => {
  const hawks = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hawks/ruleset.v1.json`, "utf8")));
  const p = (id: string, pos: string, locked = false) => ({ id, positions: [pos], ...(locked ? { locked } : {}) });
  const bench = ["b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9"];
  // C empty, a centre at FLX, guards on a bench one over its nine: the centre to C and a guard to FLX is legal.
  const roster = (cLocked = false) => [p("g1", "G"), p("g2", "G"), p("f1", "F"), p("f2", "F"), p("c", "C", cLocked), p("g0", "G"), ...bench.map((id) => p(id, "G"))];
  const lineup = [["G", "g1"], ["G", "g2"], ["F", "f1"], ["F", "f2"], ["FLX", "c"], ["BN", "g0"], ...bench.map((id) => ["BN", id])].map(([slot, playerId]) => ({ slot: slot!, playerId: playerId! }));

  it("C empty, a C at FLX, a guard on the bench: an error", () => {
    const v = validateLineup(hawks, roster(), lineup);
    expect(hasErrors(v)).toBe(true);
    expect(v.map((x) => x.code)).not.toContain("bench-overflow-empty-slot");
  });
  it("the centre locked at FLX: nobody can fill C, so the overflow is still allowed", () => {
    const v = validateLineup(hawks, roster(true), lineup);
    expect(hasErrors(v)).toBe(false);
    expect(v.map((x) => x.code)).toContain("bench-overflow-empty-slot");
  });
});

describe("errors no lineup change can fix (audit O-03)", () => {
  const hawks = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hawks/ruleset.v1.json`, "utf8")));
  const p = (id: string, pos: string) => ({ id, positions: [pos] });
  const starters = [["G", "g1"], ["G", "g2"], ["F", "f1"], ["F", "f2"], ["C", "c"], ["FLX", "x"]] as const;
  const benchIds = (n: number) => Array.from({ length: n }, (_, i) => `b${i}`);
  const roster = (bench: number) => [p("g1", "G"), p("g2", "G"), p("f1", "F"), p("f2", "F"), p("c", "C"), p("x", "G"), ...benchIds(bench).map((id) => p(id, "F"))];
  const lineup = (bench: number, extra: Array<[string, string]> = []) => [...starters, ...benchIds(bench).map((id) => ["BN", id] as const), ...extra].map(([slot, playerId]) => ({ slot, playerId }));

  it("ten on a nine-man bench with all six starting (a 2-for-1 trade): the count is the only error", () => {
    const v = validateLineup(hawks, roster(10), lineup(10));
    expect(v.filter((x) => x.severity === "error").map((x) => x.message)).toEqual(["Slot BN has 10 players; it holds 9."]);
    expect(rosterCountOnly(hawks, lineup(10), v)?.map((x) => x.code)).toEqual(["slot-over-capacity"]);
  });

  it("a legal lineup has none; a bench over its count while a starter spot sits empty is a lineup error", () => {
    expect(rosterCountOnly(hawks, lineup(9), validateLineup(hawks, roster(9), lineup(9)))).toBeUndefined();
    // The FLX starter benched: ten on the bench, one spot open, so a lineup change does fix it.
    const flxBenched = lineup(9).map((a) => (a.playerId === "x" ? { ...a, slot: "BN" } : a));
    expect(rosterCountOnly(hawks, flxBenched, validateLineup(hawks, roster(9), flxBenched))).toBeUndefined();
  });

  it("any other error with the count keeps the lineup illegal", () => {
    // A forward at G is ineligible: no longer only a count.
    const wrong = lineup(10).map((a) => (a.playerId === "g1" ? { ...a, playerId: "b0" } : a.playerId === "b0" ? { ...a, playerId: "g1" } : a));
    const v = validateLineup(hawks, roster(10), wrong);
    expect(v.some((x) => x.code === "ineligible")).toBe(true);
    expect(rosterCountOnly(hawks, wrong, v)).toBeUndefined();
  });

  it("the roster over its limit counts too", () => {
    expect(rosterCountOnly(hawks, lineup(9), [{ severity: "error", code: "roster-too-large", message: "Roster has 41 players; the limit is 40." }])?.map((x) => x.code)).toEqual(["roster-too-large"]);
  });
});
