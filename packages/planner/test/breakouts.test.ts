import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ImportedPlayer } from "@fa/connector-manual";
import { parseCsv, parseSnapCounts } from "@fa/ingest";
import { type PlayerWeekFact, attachSnaps } from "@fa/models";
import type { FantasyPosition } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import {
  ATMFL_BREAKOUTS, type BreakoutInput, type BreakoutThresholds, type BreakoutsSnapshot, breakoutAlerts, describeBreakouts, describeBreakoutsGrade, gradeBreakouts, usageShares,
} from "../src/index";

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));

/** A box-score fact: targets and carries drive the shares; snaps optional. */
const fact = (week: number, id: string, name: string, position: FantasyPosition, team: string, targets: number, carries: number, snapShare?: number, extra: Record<string, number> = {}): PlayerWeekFact => ({
  season: 2026, week, id, name, position, team: team as never, stats: { targets, rush_att: carries, rec: Math.round(targets * 0.7), rec_yd: targets * 8, rush_yd: carries * 4, ...extra }, played: true,
  ...(snapShare === undefined ? {} : { snapShare, offenseSnaps: Math.round(snapShare * 60) }),
});
/** An expected-usage fact (what `expectedUsageFacts` returns): rush_td / rec_td are ffopportunity's expected touchdowns. */
const expected = (week: number, id: string, name: string, position: FantasyPosition, team: string, expRushTd: number, expRecTd: number): PlayerWeekFact => ({
  season: 2026, week, id, name, position, team: team as never, stats: { rush_td: expRushTd, rec_td: expRecTd }, played: true,
});

/**
 * Team DET, weeks 1-3: a lead back (rb1, ~60% of carries), a backup (rb2, ~20%), two receivers (wr1 steady, wr2 whose
 * targets jump in week 3), a tight end. Team KC: a receiver with a two-look "jump". Week 4 is the alert week.
 */
const facts: PlayerWeekFact[] = [
  // week 1: DET 30 targets, 25 carries
  fact(1, "rb1", "Lead Back", "RB", "DET", 3, 15, 0.70), fact(1, "rb2", "Backup Back", "RB", "DET", 2, 5, 0.30), fact(1, "qb", "Passer", "QB", "DET", 0, 5),
  fact(1, "wr1", "Steady Receiver", "WR", "DET", 9, 0, 0.90), fact(1, "wr2", "Rising Receiver", "WR", "DET", 3, 0, 0.45), fact(1, "te1", "Tight End", "TE", "DET", 13, 0, 0.80),
  // week 2: same shape
  fact(2, "rb1", "Lead Back", "RB", "DET", 3, 15, 0.70), fact(2, "rb2", "Backup Back", "RB", "DET", 2, 5, 0.30), fact(2, "qb", "Passer", "QB", "DET", 0, 5),
  fact(2, "wr1", "Steady Receiver", "WR", "DET", 9, 0, 0.90), fact(2, "wr2", "Rising Receiver", "WR", "DET", 3, 0, 0.45), fact(2, "te1", "Tight End", "TE", "DET", 13, 0, 0.80),
  // week 3: wr2's targets jump from 10% to 30% (9 of 30), te1 drops
  fact(3, "rb1", "Lead Back", "RB", "DET", 3, 15, 0.70), fact(3, "rb2", "Backup Back", "RB", "DET", 2, 5, 0.30), fact(3, "qb", "Passer", "QB", "DET", 0, 5),
  fact(3, "wr1", "Steady Receiver", "WR", "DET", 9, 0, 0.90), fact(3, "wr2", "Rising Receiver", "WR", "DET", 9, 0, 0.45), fact(3, "te1", "Tight End", "TE", "DET", 7, 0, 0.80),
  // KC: wr3's share jumps (0 → 2 of 10 targets = +20 pp) on only two looks
  fact(1, "wr3", "Two Look", "WR", "KC", 0, 0), fact(1, "wr4", "Main Man", "WR", "KC", 10, 0),
  fact(2, "wr3", "Two Look", "WR", "KC", 0, 0), fact(2, "wr4", "Main Man", "WR", "KC", 10, 0),
  fact(3, "wr3", "Two Look", "WR", "KC", 2, 0), fact(3, "wr4", "Main Man", "WR", "KC", 8, 0),
];
const shares = usageShares(facts, []);
const noRosters = new Map<number, ImportedPlayer[]>();
const base: BreakoutInput = { week: 4, shares, rosters: noRosters, mine: 6, injuries: new Map(), reserve: new Set(), thresholds: ATMFL_BREAKOUTS };
const ids = (alerts: ReturnType<typeof breakoutAlerts>) => alerts.map((a) => `${a.id}:${a.rule}`).sort();

describe("usageShares", () => {
  it("divides each player's targets and carries by his team's totals that week, with snaps and expected TDs when known", () => {
    const wr2 = shares.get("wr2")!;
    expect(wr2.map((r) => r.week)).toEqual([1, 2, 3]);
    expect(wr2[0]!.target).toBeCloseTo(0.1);
    expect(wr2[2]!.target).toBeCloseTo(0.3);
    expect(wr2[2]!.looks).toBe(9);
    expect(wr2[2]!.snap).toBeCloseTo(0.45);
    expect(wr2[2]!.expectedTd).toBeUndefined();
    const rb1 = shares.get("rb1")!;
    expect(rb1[0]!.carry).toBeCloseTo(0.6); // 15 of 25, the passer's scrambles count in the team's carries
    expect(shares.has("qb")).toBe(false);
    const withExp = usageShares(facts, [expected(3, "rb1", "Lead Back", "RB", "DET", 0.8, 0.1), expected(3, "rb2", "Backup Back", "RB", "DET", 0.2, 0.0), expected(3, "wr2", "Rising Receiver", "WR", "DET", 0, 0.4)]);
    expect(withExp.get("rb1")![2]!.expectedTd).toBeCloseTo(0.9 / 1.5);
    expect(withExp.get("rb1")![2]!.expectedTdCount).toBeCloseTo(0.9);
    expect(withExp.get("rb1")![1]!.expectedTd).toBeUndefined();
  });
});

describe("breakoutAlerts", () => {
  it("fires on a target-share jump with enough looks and prior games, carrying the rule, the jump and the forecast", () => {
    const alerts = breakoutAlerts({ ...base, expectedFor: (p) => (p.id === "wr2" ? 11.5 : 5), valueFor: (p) => (p.id === "wr2" ? 80 : 20) });
    expect(ids(alerts)).toEqual(["wr2:target"]);
    const a = alerts[0]!;
    expect(a.kind).toBe("usage-spike");
    expect(a.rules).toEqual(["target"]);
    expect(a.from).toBeCloseTo(0.1);
    expect(a.to).toBeCloseTo(0.3);
    expect(a.jump).toBe("targets 10% → 30% (2 prior games, 9 looks)");
    expect(a.expected).toBe(11.5);
    expect(a.value).toBe(80);
    expect(a.mine).toBe(false);
    expect(describeBreakouts(alerts, { week: 4 })).toContain("FA   Rising Receiver (WR, DET): targets 10% → 30% (2 prior games, 9 looks) · 11.5 proj");
  });
  it("does not fire on two looks, and does with the looks floor lowered", () => {
    expect(ids(breakoutAlerts(base))).not.toContain("wr3:target");
    expect(ids(breakoutAlerts({ ...base, thresholds: { ...ATMFL_BREAKOUTS, minLooks: 2 } }))).toContain("wr3:target");
  });
  it("suppresses a spike under the snap floor when snaps are known, not when they are unknown, and not with the floor off", () => {
    const low = facts.map((f) => (f.id === "wr2" && f.week === 3 ? { ...f, snapShare: 0.2 } : f));
    expect(ids(breakoutAlerts({ ...base, shares: usageShares(low) }))).not.toContain("wr2:target");
    expect(ids(breakoutAlerts({ ...base, shares: usageShares(low), thresholds: { ...ATMFL_BREAKOUTS, minSnapShare: null } }))).toContain("wr2:target");
    const unknown = facts.map((f) => (f.id === "wr2" ? { ...f, snapShare: undefined, offenseSnaps: undefined } : f));
    expect(ids(breakoutAlerts({ ...base, shares: usageShares(unknown) }))).toContain("wr2:target");
  });
  it("needs the minimum prior games", () => {
    const late = facts.filter((f) => f.week >= 2);
    expect(ids(breakoutAlerts({ ...base, shares: usageShares(late) }))).not.toContain("wr2:target"); // one prior game
    expect(ids(breakoutAlerts({ ...base, shares: usageShares(late), thresholds: { ...ATMFL_BREAKOUTS, minPriorGames: 1 } }))).toContain("wr2:target");
  });
  it("fires the expected-TD rule only from 0.4 expected touchdowns in the latest game", () => {
    const exp = (td: number) => [
      expected(1, "rb1", "Lead Back", "RB", "DET", 0.5, 0), expected(1, "rb2", "Backup Back", "RB", "DET", 0.1, 0), expected(1, "wr2", "Rising Receiver", "WR", "DET", 0, 0.1),
      expected(2, "rb1", "Lead Back", "RB", "DET", 0.5, 0), expected(2, "rb2", "Backup Back", "RB", "DET", 0.1, 0), expected(2, "wr2", "Rising Receiver", "WR", "DET", 0, 0.1),
      expected(3, "rb1", "Lead Back", "RB", "DET", 0.4, 0), expected(3, "rb2", "Backup Back", "RB", "DET", 0.1, 0), expected(3, "wr2", "Rising Receiver", "WR", "DET", 0, td),
    ];
    // wr2: expected-TD share 1/7 → 0.3/0.8 = 37.5% (+23 pp) but only 0.3 expected TDs: no expected-TD rule.
    let alerts = breakoutAlerts({ ...base, shares: usageShares(facts, exp(0.3)) });
    expect(alerts.find((a) => a.id === "wr2")!.rules).toEqual(["target"]);
    // 0.5 expected TDs: 0.5/1.0 = 50% (+36 pp): both rules, one alert.
    alerts = breakoutAlerts({ ...base, shares: usageShares(facts, exp(0.5)) });
    expect(alerts.find((a) => a.id === "wr2")!.rules).toEqual(["target", "expectedTd"]);
    expect(alerts.filter((a) => a.id === "wr2")).toHaveLength(1);
    expect(alerts.find((a) => a.id === "wr2")!.summary).toContain("also expected TDs 14% → 50%");
  });
  it("a null threshold disables the rule", () => {
    expect(ids(breakoutAlerts({ ...base, thresholds: { ...ATMFL_BREAKOUTS, target: null } }))).toEqual([]);
  });
  it("lead back Out or on reserve: the backup gets a vacated-volume alert, not when the lead is healthy or the backup is out too", () => {
    expect(ids(breakoutAlerts(base))).not.toContain("rb2:vacated");
    const out = breakoutAlerts({ ...base, injuries: new Map([["rb1", { status: "O" }]]), expectedFor: () => 9 });
    const v = out.find((a) => a.id === "rb2")!;
    expect(v.kind).toBe("vacated-volume");
    expect(v.lead).toMatchObject({ id: "rb1", name: "Lead Back", status: "Out" });
    expect(v.lead!.share).toBeCloseTo(0.6);
    expect(v.jump).toBe("lead Lead Back (60% of carries, prior 3 weeks) is Out; Backup Back was next at 20%");
    expect(v.expected).toBe(9);
    const reserve = breakoutAlerts({ ...base, reserve: new Set(["rb1"]) });
    expect(reserve.find((a) => a.id === "rb2")!.lead!.status).toBe("on reserve");
    expect(ids(breakoutAlerts({ ...base, injuries: new Map([["rb1", { status: "Q" }]]) }))).not.toContain("rb2:vacated");
    expect(ids(breakoutAlerts({ ...base, injuries: new Map([["rb1", { status: "O" }], ["rb2", { status: "O" }]]) }))).not.toContain("rb2:vacated");
    // The lead must have been a lead: with the transfer bar above his share, nothing fires; null disables the rule.
    expect(ids(breakoutAlerts({ ...base, injuries: new Map([["rb1", { status: "O" }]]), thresholds: { ...ATMFL_BREAKOUTS, transfer: 0.7 } }))).not.toContain("rb2:vacated");
    expect(ids(breakoutAlerts({ ...base, injuries: new Map([["rb1", { status: "O" }]]), thresholds: { ...ATMFL_BREAKOUTS, transfer: null } }))).not.toContain("rb2:vacated");
  });
  it("keeps mine and unrostered players only, mine first, then by value, up to the limit", () => {
    const rosters = new Map<number, Array<{ id: string }>>([[6, [{ id: "rb2" }]], [3, [{ id: "wr2" }]]]);
    const injuries = new Map([["rb1", { status: "O" }]]);
    const alerts = breakoutAlerts({ ...base, rosters, injuries });
    expect(ids(alerts)).toEqual(["rb2:vacated"]);
    expect(alerts[0]!.mine).toBe(true);
    const all = breakoutAlerts({ ...base, rosters, injuries, includeOtherTeams: true, valueFor: (p) => (p.id === "wr2" ? 99 : 1) });
    expect(all.map((a) => a.id)).toEqual(["rb2", "wr2"]); // mine first even though wr2 is worth more
    expect(breakoutAlerts({ ...base, rosters, injuries, includeOtherTeams: true, limit: 1 }).map((a) => a.id)).toEqual(["rb2"]);
    expect(breakoutAlerts({ ...base, rosters: noRosters, injuries, valueFor: (p) => (p.id === "wr2" ? 99 : 1) }).map((a) => a.id)).toEqual(["wr2", "rb2"]);
  });
  it("requiring two games running (D7) needs the jump in both of the last two games", () => {
    const two = { ...ATMFL_BREAKOUTS, persistenceWeeks: 2, minPriorGames: 1 };
    expect(ids(breakoutAlerts({ ...base, thresholds: two }))).not.toContain("wr2:target"); // week 2 was 10% like week 1
    const sustained = facts.map((f) => (f.id === "wr2" && f.week === 2 ? { ...f, stats: { ...f.stats, targets: 9 } } : f.id === "te1" && f.week === 2 ? { ...f, stats: { ...f.stats, targets: 7 } } : f));
    const alerts = breakoutAlerts({ ...base, shares: usageShares(sustained), thresholds: two });
    expect(ids(alerts)).toContain("wr2:target");
    expect(alerts.find((a) => a.id === "wr2")!.jump).toContain("2 games running");
  });
  it("is deterministic and reads only games before the alert week", () => {
    expect(breakoutAlerts(base)).toEqual(breakoutAlerts(base));
    expect(breakoutAlerts({ ...base, week: 3 })).toEqual([]); // the jump happened in week 3 itself
    expect(ids(breakoutAlerts({ ...base, week: 5 }))).toContain("wr2:target"); // one week later (a bye) still counts
    expect(breakoutAlerts({ ...base, week: 6 })).toEqual([]); // stale
  });

  it("property: raising any threshold never adds an alert", () => {
    const keys: Array<keyof BreakoutThresholds> = ["target", "carry", "snap", "expectedTd", "minLooks", "minExpectedTd", "minSnapShare", "minPriorGames", "transfer"];
    const scenario = {
      ...base,
      shares: usageShares(facts, [
        expected(1, "rb1", "Lead Back", "RB", "DET", 0.5, 0), expected(1, "rb2", "Backup Back", "RB", "DET", 0.1, 0), expected(1, "wr2", "Rising Receiver", "WR", "DET", 0, 0.1),
        expected(2, "rb1", "Lead Back", "RB", "DET", 0.5, 0), expected(2, "rb2", "Backup Back", "RB", "DET", 0.1, 0), expected(2, "wr2", "Rising Receiver", "WR", "DET", 0, 0.1),
        expected(3, "rb1", "Lead Back", "RB", "DET", 0.4, 0), expected(3, "rb2", "Backup Back", "RB", "DET", 0.1, 0), expected(3, "wr2", "Rising Receiver", "WR", "DET", 0, 0.5),
      ]),
      injuries: new Map([["rb1", { status: "O" }]]),
      includeOtherTeams: true,
    };
    const pairs = (t: BreakoutThresholds) => new Set(breakoutAlerts({ ...scenario, thresholds: t }).flatMap((a) => a.rules.map((r) => `${a.id}:${r}`)));
    fc.assert(
      fc.property(
        fc.record({
          target: fc.double({ min: 0, max: 0.5, noNaN: true }), carry: fc.double({ min: 0, max: 0.5, noNaN: true }), snap: fc.double({ min: 0, max: 0.5, noNaN: true }), expectedTd: fc.double({ min: 0, max: 0.5, noNaN: true }),
          minLooks: fc.integer({ min: 0, max: 12 }), minExpectedTd: fc.double({ min: 0, max: 1, noNaN: true }), minSnapShare: fc.double({ min: 0, max: 1, noNaN: true }),
          minPriorGames: fc.integer({ min: 0, max: 3 }), transfer: fc.double({ min: 0, max: 1, noNaN: true }),
        }),
        fc.constantFrom(...keys),
        fc.double({ min: 0, max: 0.5, noNaN: true }),
        (t, key, bump) => {
          const lower: BreakoutThresholds = { ...ATMFL_BREAKOUTS, ...t };
          const raise = key === "minLooks" || key === "minPriorGames" ? Math.ceil(bump * 10) : bump;
          const higher: BreakoutThresholds = { ...lower, [key]: (lower[key] as number) + raise };
          const before = pairs(lower);
          const after = pairs(higher);
          for (const p of after) expect(before.has(p)).toBe(true);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("attachSnaps", () => {
  it("joins the nflverse snap file by name, team and position; ambiguous names set nothing", () => {
    const rows = parseSnapCounts(parseCsv(readFileSync(`${root}fixtures/ingest/snap-counts-2026-w04.csv`, "utf8")));
    const f = (id: string, name: string, position: FantasyPosition, team: string): PlayerWeekFact => ({ season: 2026, week: 4, id, name, position, team: team as never, stats: {}, played: true });
    const nabers = rows.find((r) => r.name === "Malik Nabers")!;
    const out = attachSnaps([f("a", "Malik Nabers", "WR", "NYG"), f("b", "Malik Nabers", "WR", "DAL"), f("c", "Jameis Winston", "QB", "NYG"), f("d", "Nobody Here", "RB", "NYG"), f("e", "Jameis Winston", "QB", "NYG")], rows);
    expect(out[0]!.snapShare).toBe(nabers.offensePct);
    expect(out[0]!.offenseSnaps).toBe(nabers.offenseSnaps);
    expect(out[1]!.snapShare).toBeUndefined(); // wrong team
    expect(out[3]!.snapShare).toBeUndefined(); // not in the file
    expect(out[2]!.snapShare).toBeUndefined(); // two facts with the same key: ambiguous
    expect(out[4]!.snapShare).toBeUndefined();
    const dup = attachSnaps([f("a", "Malik Nabers", "WR", "NYG")], [...rows, { ...nabers, pfrId: "other", offensePct: 0.1 }]);
    expect(dup[0]!.snapShare).toBeUndefined();
    expect(attachSnaps([f("a", "Malik Nabers", "WR", "NYG")], [])[0]!.snapShare).toBeUndefined();
  });
});

describe("gradeBreakouts", () => {
  const snapshot: BreakoutsSnapshot = {
    leagueId: "hypeseason", periodKey: "2026-w04", generatedAt: "2026-10-06T13:00:00Z", season: 2026, week: 4, version: "breakouts-v0", ruleset, notes: [],
    alerts: [
      { kind: "usage-spike", rule: "target", rules: ["target"], week: 4, id: "wr2", name: "Rising Receiver", position: "WR", team: "DET", mine: false, from: 0.1, to: 0.3, jump: "targets 10% → 30%", expected: 8, summary: "Rising Receiver: targets 10% → 30%" },
      { kind: "vacated-volume", rule: "vacated", rules: ["vacated"], week: 4, id: "rb2", name: "Backup Back", position: "RB", team: "DET", mine: true, from: 0.2, to: 0.6, jump: "lead out", expected: 9, summary: "Backup Back: lead out" },
      { kind: "usage-spike", rule: "carry", rules: ["carry"], week: 4, id: "ghost", name: "No Games", position: "RB", team: "KC", mine: false, from: 0, to: 0.3, jump: "carries 0% → 30%", expected: 4, summary: "No Games" },
    ],
  };
  const later: PlayerWeekFact[] = [
    fact(4, "wr2", "Rising Receiver", "WR", "DET", 10, 0, undefined, { rec_td: 1 }), fact(5, "wr2", "Rising Receiver", "WR", "DET", 8, 0), fact(6, "wr2", "Rising Receiver", "WR", "DET", 2, 0),
    fact(4, "rb2", "Backup Back", "RB", "DET", 2, 18), fact(5, "rb2", "Backup Back", "RB", "DET", 1, 4),
    fact(4, "bn1", "Bench One", "RB", "KC", 0, 2), fact(5, "bn1", "Bench One", "RB", "KC", 0, 2), fact(6, "bn1", "Bench One", "RB", "KC", 0, 2),
    fact(4, "bn2", "Bench Two", "WR", "KC", 6, 0), fact(5, "bn2", "Bench Two", "WR", "KC", 6, 0),
    fact(7, "wr2", "Rising Receiver", "WR", "DET", 20, 0), // outside the window
  ];
  it("scores the three games from the alert week against the stored forecast and my worst droppable bench player", () => {
    const g = gradeBreakouts(snapshot, later, [{ id: "bn1", name: "Bench One", position: "RB" }, { id: "bn2", name: "Bench Two", position: "WR" }, { id: "k", name: "Kicker", position: "K" }, { id: "p", name: "Protected", position: "RB", droppable: false }]);
    expect(g.graded).toBe(2);
    const wr = g.alerts[0]!;
    expect(wr.games).toEqual([4, 5, 6]);
    expect(wr.points).toHaveLength(3);
    expect(wr.actual).toBeCloseTo(wr.points.reduce((a, b) => a + b, 0) / 3);
    expect(wr.residual).toBeCloseTo(wr.actual - 8);
    expect(wr.hit).toBe(wr.points[0]! > 8);
    expect(wr.counterfactual!.bench.id).toBe("bn1");
    expect(wr.counterfactual!.gain).toBeCloseTo(wr.actual - wr.counterfactual!.benchActual);
    const rb = g.alerts[1]!;
    expect(rb.games).toEqual([4, 5]);
    expect(rb.counterfactual!.bench.id).toBe("bn1");
    const ghost = g.alerts[2]!;
    expect(ghost.games).toEqual([]);
    expect(ghost.residual).toBeUndefined();
    expect(ghost.counterfactual).toBeUndefined();
    expect(g.hitRate).toBeCloseTo(([wr.hit, rb.hit].filter(Boolean).length) / 2);
    expect(g.meanResidual).toBeCloseTo((wr.residual! + rb.residual!) / 2);
    const text = describeBreakoutsGrade(g);
    expect(text).toContain("2/3 graded");
    expect(text).toContain("No Games (carry): no game yet");
    expect(text).toContain("vs Bench One");
  });
  it("grades with no bench given", () => {
    const g = gradeBreakouts(snapshot, later);
    expect(g.alerts[0]!.counterfactual).toBeUndefined();
    expect(g.meanCounterfactual).toBeUndefined();
  });
});
