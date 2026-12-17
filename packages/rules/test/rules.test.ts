import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BENCH,
  hasErrors,
  loadRuleset,
  requireRuleset,
  rosterCapacity,
  selectRuleset,
  validateLineup,
  type RosterPlayer,
  type Ruleset,
  type SlotAssignment,
} from "../src/index";

const root = new URL("../../../", import.meta.url);
const rawHype = JSON.parse(readFileSync(new URL("leagues/hypeseason/ruleset.v1.json", root), "utf8"));
const hype = requireRuleset(rawHype);
const clone = <T>(x: T): T => structuredClone(x);

describe("loading rulesets", () => {
  it("accepts HypeSeason's ruleset with no errors or warnings", () => {
    const res = loadRuleset(rawHype);
    expect(res.issues).toEqual([]);
    expect(res.ok).toBe(true);
  });

  it("rejects a malformed ruleset with a readable message", () => {
    const bad = clone(rawHype);
    delete bad.scoring;
    const res = loadRuleset(bad);
    expect(res.ok).toBe(false);
    expect(res.issues[0]?.code).toBe("shape");
  });

  it("flags two rules scoring the same stat for the same position instead of picking one", () => {
    const bad = clone(rawHype);
    bad.scoring.rules.push({ id: "rec-dup", stat: "rec", points: 1, appliesTo: ["TE"], source: { source: "yahoo-settings" } });
    const res = loadRuleset(bad);
    expect(res.ok).toBe(false);
    expect(res.issues.map((i) => i.code)).toContain("conflicting-rules");
  });

  it("flags a rule citing a source document that isn't in the ruleset", () => {
    const bad = clone(rawHype);
    bad.scoring.rules[0].source = { source: "made-up-doc" };
    expect(loadRuleset(bad).issues.map((i) => i.code)).toContain("unknown-source");
  });

  it("flags brackets that are out of order or have no open-ended band", () => {
    const bad = clone(rawHype);
    bad.scoring.brackets[0].bands = [{ max: 10, points: 1 }, { max: 5, points: 2 }];
    expect(loadRuleset(bad).issues.map((i) => i.code)).toContain("bad-bracket");
  });

  it("warns on provisions marked disputed or ask-commissioner", () => {
    const rs = clone(rawHype);
    rs.provisions.push({ id: "x", summary: "Unclear keeper rule", status: "ask-commissioner", source: { source: "kyle-2026-10-10" } });
    const res = loadRuleset(rs);
    expect(res.ok).toBe(true);
    expect(res.issues.map((i) => i.code)).toEqual(["unresolved-provision"]);
  });

  it("rejects FAAB waivers without a budget", () => {
    const bad = clone(rawHype);
    bad.waivers.type = "faab";
    expect(loadRuleset(bad).issues.map((i) => i.code)).toContain("faab-missing");
  });
});

describe("choosing the ruleset version in force", () => {
  const v2: Ruleset = { ...clone(hype), version: 2, effective: { season: 2026, fromWeek: 9 } };

  it("uses v1 before the amendment and v2 from its effective week", () => {
    expect(selectRuleset([hype, v2], { season: 2026, week: 8 }).version).toBe(1);
    expect(selectRuleset([hype, v2], { season: 2026, week: 9 }).version).toBe(2);
    expect(selectRuleset([hype, v2], { season: 2026, week: 17 }).version).toBe(2);
  });

  it("refuses two versions that start at the same time", () => {
    const clash: Ruleset = { ...clone(hype), version: 3 };
    expect(() => selectRuleset([hype, clash], { season: 2026, week: 5 })).toThrow(/same time/);
  });

  it("ignores drafts", () => {
    const draft: Ruleset = { ...v2, status: "draft" };
    expect(selectRuleset([hype, draft], { season: 2026, week: 12 }).version).toBe(1);
  });
});

// ---------- lineup legality ----------

const P = (id: string, positions: string[], extra: Partial<RosterPlayer> = {}): RosterPlayer => ({ id, positions, ...extra });

const roster: RosterPlayer[] = [
  P("qb1", ["QB"]), P("rb1", ["RB"]), P("rb2", ["RB"]), P("rb3", ["RB"]),
  P("wr1", ["WR"]), P("wr2", ["WR"]), P("wr3", ["WR"]), P("wr4", ["WR"]),
  P("te1", ["TE"]), P("te2", ["TE"]), P("k1", ["K"]), P("def1", ["DEF"]),
  P("qb2", ["QB"]), P("rb4", ["RB"]),
];
const legal: SlotAssignment[] = [
  { slot: "QB", playerId: "qb1" }, { slot: "RB", playerId: "rb1" }, { slot: "RB", playerId: "rb2" },
  { slot: "WR", playerId: "wr1" }, { slot: "WR", playerId: "wr2" }, { slot: "TE", playerId: "te1" },
  { slot: "W/T", playerId: "te2" }, { slot: "W/R", playerId: "rb3" }, { slot: "K", playerId: "k1" },
  { slot: "DEF", playerId: "def1" },
  { slot: BENCH, playerId: "wr3" }, { slot: BENCH, playerId: "wr4" }, { slot: BENCH, playerId: "qb2" }, { slot: BENCH, playerId: "rb4" },
];
const codes = (v: ReturnType<typeof validateLineup>) => v.map((x) => x.code);

describe("lineup legality (HypeSeason)", () => {
  it("accepts a full legal lineup", () => {
    expect(validateLineup(hype, roster, legal)).toEqual([]);
  });

  it("rejects a TE in the W/R flex and an RB at QB", () => {
    const bad = legal.map((a) => (a.playerId === "rb3" ? { ...a, playerId: "te1" } : a.playerId === "te1" ? { ...a, playerId: "rb3" } : a));
    expect(codes(validateLineup(hype, roster, bad))).toContain("ineligible");
    const rbAtQb = legal.map((a) => (a.playerId === "qb1" ? { ...a, playerId: "rb4" } : a.playerId === "rb4" ? { ...a, playerId: "qb1" } : a));
    expect(codes(validateLineup(hype, roster, rbAtQb))).toContain("ineligible");
  });

  it("rejects moving a player whose game has started", () => {
    const lockedRoster = roster.map((p) => (p.id === "wr1" ? { ...p, locked: true } : p));
    const swapped = legal.map((a) => (a.playerId === "wr1" ? { ...a, slot: BENCH } : a.playerId === "wr3" ? { ...a, slot: "WR" } : a));
    expect(codes(validateLineup(hype, lockedRoster, swapped, { previous: legal }))).toContain("locked-player-moved");
  });

  it("rejects IR use in a league with no IR slots", () => {
    const hurt = roster.map((p) => (p.id === "rb4" ? { ...p, status: "IR" } : p));
    const onIr = legal.map((a) => (a.playerId === "rb4" ? { ...a, slot: "IR" } : a));
    expect(codes(validateLineup(hype, hurt, onIr))).toContain("unknown-slot");
  });

  it("rejects duplicates, unknown players, unassigned players and an oversized roster", () => {
    expect(codes(validateLineup(hype, roster, [...legal, { slot: BENCH, playerId: "qb1" }]))).toContain("duplicate-player");
    expect(codes(validateLineup(hype, roster, [...legal, { slot: BENCH, playerId: "ghost" }]))).toContain("unknown-player");
    expect(codes(validateLineup(hype, roster, legal.slice(0, -1)))).toContain("unassigned-player");
    const big = [...roster, P("x1", ["WR"]), P("x2", ["WR"]), P("x3", ["WR"])];
    expect(rosterCapacity(hype)).toBe(16);
    expect(codes(validateLineup(hype, big, legal))).toContain("roster-too-large");
  });

  it("property: putting any non-kicker at K is always caught", () => {
    const nonKickers = roster.filter((p) => !p.positions.includes("K")).map((p) => p.id);
    fc.assert(
      fc.property(fc.constantFrom(...nonKickers), (id) => {
        const lineup = legal.map((a) => (a.slot === "K" ? { ...a, playerId: id } : a.playerId === id ? { ...a, playerId: "k1" } : a));
        return hasErrors(validateLineup(hype, roster, lineup));
      }),
    );
  });

  it("property: any permutation of the bench never changes legality", () => {
    const bench = legal.filter((a) => a.slot === BENCH);
    const starters = legal.filter((a) => a.slot !== BENCH);
    fc.assert(
      fc.property(fc.shuffledSubarray(bench, { minLength: bench.length, maxLength: bench.length }), (shuffled) => {
        return validateLineup(hype, roster, [...starters, ...shuffled]).length === 0;
      }),
    );
  });
});

describe("the loader's wider checks (audit H-12, B-42)", () => {
  const rawHawks = JSON.parse(readFileSync(new URL("leagues/hawks/ruleset.v1.json", root), "utf8"));
  const rawBaseball = JSON.parse(readFileSync(new URL("leagues/baseball/ruleset.v1.json", root), "utf8"));

  it("the three committed rulesets still load with no error", () => {
    for (const raw of [rawHype, rawHawks, rawBaseball]) expect(loadRuleset(raw).issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("an unknown source on any cap block is refused, each block in turn", () => {
    const blocks = ["bands", "tax", "picks", "match", "apron1Share", "apron2NoAggregation", "underCapRoom", "bandAfterTrade", "twoWaysInMatching", "withholdMaxShare", "withheldMatching", "offseasonSignedTradeableFrom", "apron2FrozenPickYearsOut", "rookieOptionsDue", "mleTradeException", "mleAmount", "dpe", "gLeagueCashMin", "gLeagueCashTradeable", "signAndTrade", "contracts", "reversal"];
    for (const k of blocks) {
      const r = clone(rawHawks);
      expect(r.cap[k]?.source, k).toBeDefined();
      r.cap[k].source.source = "no-such-source";
      const res = loadRuleset(r);
      expect(res.ok, k).toBe(false);
      expect(res.issues.filter((i) => i.code === "unknown-source").map((i) => i.ids), k).toEqual([[`cap.${k}`]]);
    }
  });

  it("every citation in the file is walked: a source nested anywhere", () => {
    const r = clone(rawHawks);
    r.trades.seasonEnds.source.source = "nope";
    expect(loadRuleset(r).issues.filter((i) => i.code === "unknown-source").map((i) => i.ids)).toEqual([["trades.seasonEnds"]]);
    const b = clone(rawBaseball);
    b.roster.minors.source.source = "nope";
    expect(loadRuleset(b).issues.filter((i) => i.code === "unknown-source")).toHaveLength(1);
  });

  it("a position no player of the sport can have is refused, in a slot and in a scoring rule", () => {
    const slot = clone(rawHawks);
    slot.roster.starters[0].eligible = ["NOPE"];
    expect(loadRuleset(slot)).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ code: "unknown-position", ids: ["G"] })]) });
    const rule = clone(rawHype);
    rule.scoring.rules[0].appliesTo = ["QB", "Q8"];
    expect(loadRuleset(rule)).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ code: "unknown-position", ids: [rule.scoring.rules[0].id] })]) });
  });

  it("the NBA season is keyed by the year it ends in: the cap block and effective.season must agree", () => {
    const hawks = requireRuleset(rawHawks);
    expect(hawks.effective.season).toBe(2027);
    expect(hawks.cap!.season).toBe("2026-27");
    expect(selectRuleset([hawks], { season: 2027, date: "2026-12-17" }).version).toBe(1);
    expect(selectRuleset([hawks], { season: 2027, date: "2026-10-20" }).version).toBe(1);
    // The starting year is not the key: it fails loudly, never picks a version silently.
    expect(() => selectRuleset([hawks], { season: 2026, date: "2026-12-17" })).toThrow(/No ruleset for hawks is in force/);
    const wrong = clone(rawHawks);
    wrong.effective.season = 2026;
    expect(loadRuleset(wrong)).toMatchObject({ ok: true, issues: expect.arrayContaining([expect.objectContaining({ code: "cap-season" })]) });
  });
});
