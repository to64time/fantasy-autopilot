import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BAT_COUNT_KEYS, type BatCounts, parseMlbGames, parseMlbTeamSplits } from "@fa/ingest";
import { type DayRate, FALLBACK_RATES, projectPlayerDay } from "../src/mlb/lineup";
import {
  type MatchupFile,
  type PlanPitcher,
  type SlotPlayer,
  addDays,
  clubGames,
  contextTerm,
  expectedDay,
  fillPitcherSlots,
  matchupContext,
  matchupNote,
  matchupPeriod,
  offenseFeatures,
  pitchingWeekPushText,
  planPitchingWeek,
  projectStarts,
  slotAwareGain,
  streamerIdeas,
  weekOf,
} from "../src/mlb/pitching";

const ROOT = resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(resolve(ROOT, p), "utf8");
// Three real weeks: Jul 6-26 2026 (probables, venues, the All-Star break Jul 13-16).
const rangeJson = JSON.parse(read("fixtures/baseball/mlb/schedule-range-2026-07-06.json"));
const games = parseMlbGames(rangeJson, "2026-07-06");
const splits = parseMlbTeamSplits(JSON.parse(read("fixtures/baseball/mlb/team-splits-2026.json")));

const counts = (arr: readonly number[], order: readonly string[]): BatCounts =>
  Object.fromEntries(BAT_COUNT_KEYS.map((k) => [k, arr[order.indexOf(k)] ?? 0])) as BatCounts;
const add = (a: BatCounts, b: BatCounts): BatCounts => Object.fromEntries(BAT_COUNT_KEYS.map((k) => [k, a[k] + b[k]])) as BatCounts;

const CONSTANTS: MatchupFile["model"]["constants"] = {
  wobaWeights: { ubb: 0.69, hbp: 0.72, b1: 0.88, b2: 1.25, b3: 1.58, hr: 2.03 },
  priorSeasonWeight: 0.3,
  kTeam: { woba: 1500, k: 800 },
  kHand: 600,
  kPark: 12000,
  parkSeasons: 3,
  homeCenter: 0.5,
};

function file(arm: MatchupFile["model"]["arm"] = "M2", coefficients: Record<string, number> = { park_woba: -20, park_k: 10, home_c: 0.6, opp_woba: -25, opp_k: 12 }): MatchupFile {
  const order = [...BAT_COUNT_KEYS];
  const teams: MatchupFile["teams"] = {};
  for (const [id, s] of splits) teams[String(id)] = { L: order.map((k) => s.L[k]), R: order.map((k) => s.R[k]) };
  const sum = (h: "L" | "R") => order.map((k) => [...splits.values()].reduce((t, s) => t + s[h][k], 0));
  const league = { L: sum("L"), R: sum("R") };
  return {
    version: "matchups-v1",
    season: 2027,
    madeAt: "2026-12-17",
    source: "test",
    model: { arm, coefficients: arm === "none" ? {} : coefficients, constants: CONSTANTS },
    priorSeason: 2026,
    counts: order,
    teams,
    league,
    parks: { "19": { woba: 0.06, k: -0.055, pa: 18891, home: 115 }, "680": { woba: -0.058, k: 0.096, pa: 17868, home: 136 } },
    hands: { L: [1001], R: [1002] },
    rotation: { probableHit: 0.96, daysAhead: { "1": 0.9, "2": 0.85, "3": 0.8, "4": 0.75, "5": 0.7, "6": 0.65, "7": 0.6, "8": 0.55 } },
  };
}

describe("the matchup features match the study's", () => {
  it("gives the Python study's opponent features from the same counts (fixtures/baseball/mlb/matchup-parity.json)", () => {
    const parity = JSON.parse(read("fixtures/baseball/mlb/matchup-parity.json")) as {
      counts: string[];
      constants: MatchupFile["model"]["constants"];
      cases: Array<{ team: Record<"cur" | "prior", Record<"L" | "R", number[]>>; league: Record<"cur" | "prior", Record<"L" | "R", number[]>>; hand: "L" | "R" | null; expected: { opp_woba: number; opp_k: number } }>;
    };
    expect(parity.constants).toEqual(CONSTANTS);
    const side = (x: Record<"L" | "R", number[]>) => {
      const L = counts(x.L, parity.counts);
      const R = counts(x.R, parity.counts);
      return { L, R, A: add(L, R) };
    };
    for (const c of parity.cases) {
      const f = offenseFeatures({ arm: "M2", coefficients: {}, constants: parity.constants }, { cur: side(c.team.cur), prior: side(c.team.prior) }, { cur: side(c.league.cur), prior: side(c.league.prior) }, c.hand ?? undefined);
      expect(f.opp_woba).toBeCloseTo(c.expected.opp_woba, 10);
      expect(f.opp_k).toBeCloseTo(c.expected.opp_k, 10);
    }
  });

  it("adds the adopted arm's terms, and nothing when the study adopted none", () => {
    const ctx = matchupContext(file(), splits);
    // A left-hander at Coors (venue 19): the park's wOBA costs points, its fewer strikeouts too.
    const s = { pitcher: 1001, opponent: 115, home: false, venueId: 19 };
    const t = contextTerm(ctx, s);
    expect(t.features.park_woba).toBe(0.06);
    expect(t.features.home_c).toBe(-0.5);
    const sum = Object.values(t.parts).reduce((a, b) => a + b, 0);
    expect(t.adj).toBeCloseTo(sum, 1);
    expect(t.parts.park_woba).toBeCloseTo(-1.2, 2);
    expect(t.adj).toBeLessThan(0);
    expect(matchupNote(t, "COL", false)).toMatch(/^at COL, matchup -\d\.\d$/);
    // The same pitcher at home in Seattle's park reads better.
    expect(contextTerm(ctx, { pitcher: 1001, opponent: 136, home: true, venueId: 680 }).adj).toBeGreaterThan(t.adj);
    const none = matchupContext(file("none"), splits);
    expect(contextTerm(none, s).adj).toBe(0);
    expect(matchupNote(contextTerm(none, s), "COL", false)).toBe("at COL");
    // Before the season's first game: last season's counts alone still give a feature.
    expect(matchupContext(file()).offense(115, "L").opp_woba).not.toBe(0);
  });
});

describe("the 2027 matchup file (fa-mlb matchups file, the study's adopted arm)", () => {
  const real = JSON.parse(read("fixtures/models/mlb-matchups-2027.json")) as MatchupFile;

  it("carries the adopted arm, last season's batting by hand, the parks and the rotation weights", () => {
    expect(real.model.arm).toBe("M2");
    expect(Object.keys(real.model.coefficients).sort()).toEqual(["home_c", "opp_k", "opp_woba", "park_k", "park_woba"]);
    expect(real.model.coefficients.park_woba).toBeLessThan(0); // a hitters' park costs a starter points
    expect(real.model.coefficients.opp_woba).toBeLessThan(0);
    expect(real.model.coefficients.home_c).toBeGreaterThan(0);
    expect(real.priorSeason).toBe(2026);
    expect(Object.keys(real.teams)).toHaveLength(30);
    expect(real.parks["19"]!.woba).toBeGreaterThan(0.03); // Coors Field
    expect(real.parks["680"]!.woba).toBeLessThan(-0.03); // T-Mobile Park
    expect(real.rotation.daysAhead["1"]).toBeGreaterThan(0.6);
  });

  it("moves a start by a point or two at the extremes, never more than a few", () => {
    const ctx = matchupContext(real, splits);
    const coors = contextTerm(ctx, { pitcher: undefined, opponent: 115, home: false, venueId: 19 });
    const seattle = contextTerm(ctx, { pitcher: undefined, opponent: 136, home: true, venueId: 680 });
    expect(coors.adj).toBeLessThan(seattle.adj);
    for (const [club] of splits) {
      for (const venueId of Object.keys(real.parks).map(Number)) {
        const t = contextTerm(ctx, { opponent: club, home: true, venueId });
        expect(Math.abs(t.adj)).toBeLessThan(4);
      }
    }
  });
});

describe("the slots", () => {
  /** Exhaustive best: every subset that has an assignment to the slots, the most points. */
  function brute(players: SlotPlayer[], spCap: number, rpCap: number): number {
    let best = 0;
    const n = players.length;
    for (let mask = 0; mask < 1 << n; mask++) {
      const set = players.filter((_, i) => mask & (1 << i));
      const spOnly = set.filter((p) => p.sp && !p.rp).length;
      const rpOnly = set.filter((p) => p.rp && !p.sp).length;
      const both = set.filter((p) => p.sp && p.rp).length;
      if (spOnly > spCap || rpOnly > rpCap || spOnly + rpOnly + both > spCap + rpCap) continue;
      best = Math.max(best, set.reduce((s, p) => s + Math.max(0, p.value), 0));
    }
    return Math.round(best * 100) / 100;
  }

  it("fills the SP and RP slots with the most points (checked against every subset)", () => {
    const player = fc.record({ value: fc.integer({ min: 0, max: 400 }).map((v) => v / 10), kind: fc.constantFrom("SP", "RP", "SP/RP") });
    fc.assert(
      fc.property(fc.array(player, { maxLength: 9 }), fc.integer({ min: 0, max: 2 }), fc.integer({ min: 0, max: 4 }), (ps, spCap, rpCap) => {
        const players = ps.map((p, i) => ({ id: `p${i}`, value: p.value, sp: p.kind !== "RP", rp: p.kind !== "SP" }));
        const fill = fillPitcherSlots(players, spCap, rpCap);
        expect(fill.total).toBeCloseTo(brute(players, spCap, rpCap), 2);
        expect(fill.sp.length).toBeLessThanOrEqual(spCap);
        expect(fill.rp.length).toBeLessThanOrEqual(rpCap);
        for (const id of fill.sp) expect(players.find((p) => p.id === id)!.sp).toBe(true);
        for (const id of fill.rp) expect(players.find((p) => p.id === id)!.rp).toBe(true);
      }),
      { numRuns: 300, seed: 20261217 },
    );
  });

  it("weighs a day's starts by their chances: two starters for one SP slot", () => {
    const pitchers: PlanPitcher[] = [
      { id: "a", name: "A", sp: true, rp: false },
      { id: "b", name: "B", sp: true, rp: false },
    ];
    const starts = new Map([
      ["a", [{ prob: 0.5, value: 10 }]],
      ["b", [{ prob: 0.5, value: 6 }]],
    ]);
    const day = expectedDay({ pitchers, starts, games: new Map(), spCap: 1, rpCap: 4 });
    expect(day.expected).toBe(6.5); // both or A alone: 10; B alone: 6
    expect(day.emptySp).toBe(0.25);
    expect(day.benched).toBe(0.25);
  });
});

describe("the starts to come", () => {
  const byClub = clubGames(games);
  const today = "2026-07-20";

  it("reads MLB's schedule around today: probables, venues, the matchup periods", () => {
    expect(byClub.size).toBe(30);
    const atl = byClub.get(144)!;
    expect(atl.every((g) => g.date >= "2026-07-06" && g.date <= "2026-07-26")).toBe(true);
    expect(atl.filter((g) => g.venueId !== undefined).length).toBe(atl.length);
    expect(matchupPeriod("2026-07-20")).toBe("Mon/Tue");
    expect(matchupPeriod("2026-07-23")).toBe("Wed/Thu");
    expect(matchupPeriod("2026-07-26")).toBe("Sun");
    expect(weekOf("2026-07-26")).toBe("2026-07-20");
  });

  it("carries each rotation forward: most projected starters are the ones who started", () => {
    // Hide MLB's probables from 2 days out, then compare the rotation's pick with who MLB had.
    const actual = new Map<string, number>();
    const hidden = new Map(
      [...byClub].map(([club, list]) => [
        club,
        list.map((g) => {
          if (g.date < addDays(today, 2) || g.probable === undefined) return g;
          actual.set(`${g.gamePk}:${club}`, g.probable);
          const { probable: _p, probableName: _n, ...rest } = g;
          return rest;
        }),
      ]),
    );
    const proj = projectStarts(hidden, today, { horizonDays: 7, rotation: file().rotation });
    const later = proj.filter((s) => !s.announced);
    expect(later.length).toBeGreaterThan(100);
    const hits = later.filter((s) => actual.get(`${s.gamePk}:${s.teamId}`) === s.pitcher).length;
    expect(hits / later.length).toBeGreaterThan(0.6);
    for (const s of later) expect(s.prob).toBe(file().rotation.daysAhead[String(s.daysAhead)]);
    const announced = proj.filter((s) => s.announced);
    expect(announced.every((s) => s.daysAhead <= 2 && s.prob === 0.96)).toBe(true);
    // A pitcher known to be out is never projected.
    const out = new Set([later[0]!.pitcher]);
    expect(projectStarts(hidden, today, { horizonDays: 7, rotation: file().rotation, out }).some((s) => !s.announced && s.pitcher === later[0]!.pitcher)).toBe(false);
  });
});

const rate = (o: Partial<DayRate>): DayRate => ({ name: "x", ...o });

describe("Gwinnett's week", () => {
  const byClub = clubGames(games);
  const today = "2026-07-20";
  const starts = projectStarts(byClub, today, { horizonDays: 7, rotation: file().rotation });
  // Two Braves starters and two of the Mets' (real MLB ids from the schedule), relievers on other clubs.
  const atl = starts.filter((s) => s.teamId === 144);
  const nym = starts.filter((s) => s.teamId === 121);
  const ids = [...new Set([...atl.map((s) => s.pitcher), ...nym.map((s) => s.pitcher)])];
  const twoStart = ids.find((id) => starts.filter((s) => s.pitcher === id).length >= 2)!;
  const pitchers: PlanPitcher[] = [
    ...ids.slice(0, 5).map((id, i) => ({ id: `sp${i}`, name: `Starter ${i}`, mlbam: id, club: starts.find((s) => s.pitcher === id)!.teamId, sp: true, rp: false, countsAsSp: true, rate: rate({ pts: 280 - i * 20, sp: { perStart: 10 - i } }) })),
    ...[0, 1, 2, 3].map((i) => ({ id: `rp${i}`, name: `Reliever ${i}`, club: 147, sp: false, rp: true, rate: rate({ pts: 80, rp: { perApp: 2.5 - i * 0.3, appRate: 0.4 } }) })),
  ];

  it("lays out the days, the periods and the two-start pitchers", () => {
    const ctx = matchupContext(file(), splits);
    const week = planPitchingWeek({ today, horizonDays: 7, pitchers, starts, byClub, ctx, spCap: 2, rpCap: 4 });
    expect(week.days.map((d) => d.date)).toEqual([0, 1, 2, 3, 4, 5, 6].map((i) => addDays(today, i)));
    expect(week.periods.map((p) => p.label)).toEqual(["Mon/Tue", "Wed/Thu", "Fri", "Sat", "Sun"]);
    const two = week.starters.find((s) => s.starts >= 2);
    expect(two).toBeDefined();
    expect(pitchers.find((p) => p.id === two!.id)!.mlbam).toBe(ids.find((id) => starts.filter((s) => s.pitcher === id).length >= 2) ?? twoStart);
    for (const d of week.days) {
      expect(d.expected).toBeGreaterThan(0);
      expect(d.starts.filter((s) => s.slot === "SP").length).toBeLessThanOrEqual(2);
      for (const s of d.starts) expect(s.value).toBeCloseTo(Math.max(0, s.base + s.adj), 1);
    }
    const push = pitchingWeekPushText(week);
    expect(push.title).toMatch(/^Gwinnett pitching week: about \d+ starts for 14 SP slots$/);
    expect(push.body).toContain("Two starts:");
    expect(push.body.split("\n")[0]).toMatch(/^Mon\/Tue 7\/20: /);
    // A reliever MLB names as the probable (an opener, a spot start) is valued as the day's lineup values him (audit
    // B-53): a replacement start, never less than his bullpen day; a start the plan only projected is not his.
    const opener = starts.find((x) => x.pitcher === ids[0] && x.announced) ?? starts.find((x) => x.pitcher === ids[0])!;
    const asReliever = pitchers.map((p) => (p.mlbam === ids[0] ? { ...p, sp: false, rp: true, rate: rate({ pts: 80, rp: { perApp: 2, appRate: 0.4 } }) } : p));
    const w2 = planPitchingWeek({ today, horizonDays: 7, pitchers: asReliever, starts, byClub, ctx, spCap: 2, rpCap: 4 });
    const openerStart = w2.days.find((d) => d.date === opener.date)!.starts.find((x) => x.id === "sp0");
    if (opener.announced) {
      expect(openerStart).toMatchObject({ base: FALLBACK_RATES.sp.sp!.perStart, value: FALLBACK_RATES.sp.sp!.perStart });
      expect(openerStart!.note).toMatch(/rated a reliever: a replacement start/);
      expect(projectPlayerDay({ id: "sp0", name: "x", slot: "RP", options: ["RP"], mlbam: ids[0] } as never, asReliever.find((p) => p.mlbam === ids[0])!.rate, { games: 1, postedGames: 0, lineup: new Set(), probables: [ids[0]!] } as never, ids[0]).value).toBe(openerStart!.value);
    } else expect(openerStart).toBeUndefined();
    for (const d of w2.days) for (const x of d.starts.filter((y) => y.id === "sp0")) expect(x.announced).toBe(true);
    const flat = planPitchingWeek({ today, horizonDays: 7, pitchers, starts, byClub, spCap: 1, rpCap: 4 });
    expect(flat.arm).toBe("none");
    expect(flat.notes.join(" ")).toMatch(/allows 1 SP a day/);
  });

  it("values a free agent by what he adds to the slots, and makes room among the six starters FODS counts", () => {
    const six = [...pitchers, { id: "sp5", name: "Starter 5", sp: true, rp: false, countsAsSp: true, rate: rate({ pts: 120, sp: { perStart: 5 } }) }];
    const ace = { id: "fa1", name: "Free Ace", sp: true, rp: false, countsAsSp: true, rate: rate({ pts: 300, sp: { perStart: 11 } }) };
    const g = slotAwareGain(six, ace, { spCap: 2, rpCap: 4, daysLeft: 60, spMax: 6 });
    expect(g.gain).toBeGreaterThan(0);
    expect(g.replaces?.id).toBe("sp5"); // the weakest starter FODS counts
    expect(g.why).toMatch(/^SP: \+[\d.]+ pts to Gwinnett's 2 SP and 4 RP slots a day over the rest of the season$/);
    const weak = { ...ace, id: "fa2", name: "Free Arm", rate: rate({ pts: 60, sp: { perStart: 3 } }) };
    expect(slotAwareGain(six, weak, { spCap: 2, rpCap: 4, daysLeft: 60, spMax: 6 }).gain).toBeLessThanOrEqual(0);
    // Half the season left: half the gain.
    const half = slotAwareGain(six, ace, { spCap: 2, rpCap: 4, daysLeft: 30, spMax: 6 });
    expect(half.gain).toBeCloseTo(g.gain / 2, 0);
  });

  it("ranks free-agent starters by the season's gain and shows their starts from the first day he could pitch", () => {
    const fa = starts.filter((s) => s.teamId === 147 && s.daysAhead >= 3);
    const cands = [...new Set(fa.map((s) => s.pitcher))].slice(0, 2).map((mlbam, i) => ({ name: `FA ${i}`, mlbam, sp: true, rp: false, rate: rate({ pts: 250 - 150 * i, sp: { perStart: 10 - 6 * i } }) }));
    const ideas = streamerIdeas({ week: { today, horizonDays: 7, pitchers, starts, byClub, spCap: 2, rpCap: 4 }, candidates: cands, firstDay: addDays(today, 3), daysLeft: 60, spMax: 6 });
    expect(ideas.map((i) => i.name)).toEqual(["FA 0", "FA 1"]);
    expect(ideas[0]!.season.gain).toBeGreaterThan(ideas[1]!.season.gain);
    for (const i of ideas) for (const s of i.starts) expect(s.date >= addDays(today, 3)).toBe(true);
  });
});
