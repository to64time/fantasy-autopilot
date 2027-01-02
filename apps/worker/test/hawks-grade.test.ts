import { readFileSync } from "node:fs";
import { actions, leagues, recordIntent, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { type NbaGame, type NbaPlayerGame, saveSnapshot } from "@fa/ingest";
import { requireRuleset } from "@fa/rules";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { type HawksPlanForGrade, boxOfDay, gradeHawksDay } from "../src/lib/hawks-grade";
import { expirePastLineups, gradeHawksDays, neverRanPush } from "../src/trigger/hawks-grade";

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(root + "leagues/hawks/ruleset.v1.json", "utf8")));

function row(athleteId: string, min: number, pts: number, date = "2026-10-21"): NbaPlayerGame {
  return { gameId: `g-${athleteId}`, season: 2027, seasonType: 2, gameDate: date, athleteId, name: athleteId, team: "ATL", opponent: "BOS", home: true, position: "G", starter: true, dnp: min === 0, stats: { min, pts, reb: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, tov: 0, fgm: 0, fga: 0, fg_miss: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0, ft_miss: 0, pf: 0, plus_minus: 0 } };
}
const entry = (id: string, positions: string[], expected: number, athleteId?: string) => ({ id, athleteId, name: id, positions, expected, note: "" });

describe("gradeHawksDay", () => {
  it("scores the recommended six, the plan-time lineup and the oracle on actual points; a no-show scores 0", () => {
    const plan: HawksPlanForGrade = {
      date: "2026-10-21",
      model: "projection nba-daily-v1",
      expected: 100,
      currentExpected: 80,
      starters: [
        { ...entry("g1", ["G"], 20, "a1"), slot: "G", currentSlot: "G" },
        { ...entry("g2", ["G"], 18, "a2"), slot: "G", currentSlot: "BN" }, // recommended in, was on the bench
        { ...entry("f1", ["F"], 16, "a3"), slot: "F", currentSlot: "F" },
        { ...entry("f2", ["F"], 15, "a4"), slot: "F", currentSlot: "F" },
        { ...entry("c1", ["C"], 14, "a5"), slot: "C", currentSlot: "C" },
        { ...entry("x1", ["G", "F"], 12, "a6"), slot: "FLX", currentSlot: "FLX" },
      ],
      bench: [
        { ...entry("g3", ["G"], 5, "a7"), slot: "G" }, // was starting at plan time, recommended out
        { ...entry("c2", ["C"], 0, "a8"), slot: "IR" },
        { ...entry("u1", ["F"], 0), slot: "BN" }, // unresolved id
      ],
    };
    const box = boxOfDay([row("a1", 30, 22), row("a2", 0, 0), row("a3", 30, 10), row("a4", 30, 20), row("a5", 30, 15), row("a6", 30, 9), row("a7", 30, 30), row("a8", 30, 40), row("zz", 30, 50, "2026-10-20")], "2026-10-21");
    const g = gradeHawksDay(ruleset, plan, box);
    expect(g.recommended).toBe(22 + 0 + 10 + 20 + 15 + 9);
    expect(g.atPlanTime).toBe(22 + 30 + 10 + 20 + 15 + 9);
    // Oracle: g1 22 + g3 30 at G, f2 20 + f1 10 at F, c1 15 at C (c2 is on IR, untouchable), x1 9 at FLX.
    expect(g.oracle).toBe(22 + 30 + 20 + 10 + 15 + 9);
    expect(g.recommendedDnp).toEqual(["g2"]);
    expect(g.starterBias).toBeCloseTo((20 - 22 + 18 - 0 + 16 - 10 + 15 - 20 + 14 - 15 + 12 - 9) / 6, 6);
    expect(g.players.find((p) => p.id === "u1")).toMatchObject({ actual: 0, played: false });
    expect(g.players.find((p) => p.id === "c2")).toMatchObject({ planTimeSlot: "IR", actual: 40 });
  });
});

describe("the lineup actually saved (audit BUG-156)", () => {
  const box = boxOfDay([row("a1", 30, 20, "2026-10-23"), row("a2", 30, 30, "2026-10-23"), row("a3", 30, 10, "2026-10-23")], "2026-10-23");
  // 9 AM: g1 starting, g2 on the bench. A 3 PM plan recommends g2 in, and is never approved.
  const morning: HawksPlanForGrade = { date: "2026-10-23", model: "m", expected: 20, currentExpected: 20, starters: [{ ...entry("g1", ["G"], 20, "a1"), slot: "G", currentSlot: "G" }], bench: [{ ...entry("g2", ["G"], 10, "a2"), slot: "BN" }, { ...entry("g3", ["G"], 5, "a3"), slot: "BN" }] };
  const afternoon: HawksPlanForGrade = { ...morning, starters: [{ ...entry("g2", ["G"], 25, "a2"), slot: "G", currentSlot: "BN" }], bench: [{ ...entry("g1", ["G"], 15, "a1"), slot: "G" }, { ...entry("g3", ["G"], 5, "a3"), slot: "BN" }] };
  it("an unsaved recommendation is not credited: saved = the lineup as it stood", () => {
    const g = gradeHawksDay(ruleset, afternoon, box, { first: morning });
    expect(g).toMatchObject({ recommended: 30, atPlanTime: 20, saved: 20, savedFrom: "unchanged" });
  });
  it("a confirmed save is graded as saved, against the day's first read", () => {
    const g = gradeHawksDay(ruleset, afternoon, box, { first: morning, saved: [{ slot: "G", playerId: "g3" }, { slot: "BN", playerId: "g1" }] });
    expect(g).toMatchObject({ atPlanTime: 20, saved: 10, savedFrom: "confirmed" });
  });
  it("the job finds the day's confirmed lineup row", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} });
      await saveSnapshot(db, { leagueId: "hawks", source: "t", kind: "hawks-plan", periodKey: "2026-10-23", fetchedAt: new Date("2026-10-23T16:00:00Z"), payload: morning });
      await saveSnapshot(db, { leagueId: "hawks", source: "t", kind: "hawks-plan", periodKey: "2026-10-23", fetchedAt: new Date("2026-10-23T22:00:00Z"), payload: afternoon });
      const r = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-23" }, type: "set_lineup", payload: { lineup: [{ slot: "G", playerId: "g2" }, { slot: "BN", playerId: "g1" }] }, actor: "planner:hawks" });
      await transition(db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: "policy:auto" });
      await transition(db, { actionId: r.action.id, from: "submitted", to: "confirmed", actor: "executor:fantrax", platformRef: "re-read" });
      const schedule: NbaGame[] = [{ id: "x", season: 2027, seasonType: 2, gameDate: "2026-10-23", tipoff: new Date("2026-10-23T23:00:00Z"), home: "ATL", away: "BOS", completed: true } as NbaGame];
      const rows = [row("a1", 30, 20, "2026-10-23"), row("a2", 30, 30, "2026-10-23"), row("a3", 30, 10, "2026-10-23"), { ...row("b", 30, 1, "2026-10-23"), team: "BOS" as const }];
      await gradeHawksDays(db, { ruleset, now: new Date("2026-10-25T13:00:00Z"), sources: async () => ({ schedule, box: rows }) });
      const [g] = await db.select().from(snapshots).where(eq(snapshots.kind, "hawks-grade"));
      expect(g!.payload).toMatchObject({ atPlanTime: 20, saved: 30, savedFrom: "confirmed", recommended: 30 });
    } finally {
      await handle.close();
    }
  });
});

describe("gradeHawksDays (the job on an in-memory database)", () => {
  const plan = (date: string): HawksPlanForGrade => ({
    date, model: "m", expected: 30, currentExpected: 30,
    starters: [{ ...entry("g1", ["G"], 20, "a1"), slot: "G", currentSlot: "G" }],
    bench: [{ ...entry("b1", ["F"], 10, "a2"), slot: "BN" }],
  });
  const sched = (gameDate: string, home: "ATL" | "BOS", away: "ATL" | "BOS"): NbaGame => ({ id: `${gameDate}-${home}`, season: 2027, seasonType: 2, gameDate, tipoff: new Date(`${gameDate}T23:00:00Z`), home, away, completed: true });
  it("grades yesterday once its teams have rows, waits on a day with a team missing, skips today and graded days", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      const now = new Date("2026-10-23T13:00:00Z"); // Eastern Oct 23
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} });
      await saveSnapshot(db, { leagueId: "hawks", source: "t", kind: "hawks-plan", periodKey: "2026-10-21", fetchedAt: new Date("2026-10-21T16:00:00Z"), payload: plan("2026-10-21") });
      await saveSnapshot(db, { leagueId: "hawks", source: "t", kind: "hawks-plan", periodKey: "2026-10-22", fetchedAt: new Date("2026-10-22T16:00:00Z"), payload: plan("2026-10-22") });
      await saveSnapshot(db, { leagueId: "hawks", source: "t", kind: "hawks-plan", periodKey: "2026-10-23", fetchedAt: new Date("2026-10-23T16:00:00Z"), payload: plan("2026-10-23") });
      const schedule = [sched("2026-10-21", "ATL", "BOS"), sched("2026-10-22", "BOS", "ATL"), sched("2026-10-23", "ATL", "BOS")];
      const box = [row("a1", 30, 25, "2026-10-21"), { ...row("a2", 30, 12, "2026-10-21"), team: "BOS" as const }, row("a1", 30, 18, "2026-10-22") /* BOS rows for Oct 22 not in yet */];
      const r1 = await gradeHawksDays(db, { ruleset, now, sources: async () => ({ schedule, box }) });
      expect(r1.graded).toEqual(["2026-10-21"]);
      expect(r1.waiting).toEqual(["2026-10-22 (no box rows yet for BOS)"]);
      const saved = await db.select().from(snapshots).where(eq(snapshots.kind, "hawks-grade"));
      expect(saved).toHaveLength(1);
      expect(saved[0]!.payload).toMatchObject({ date: "2026-10-21", recommended: 25, atPlanTime: 25, oracle: 37 }); // the bench F scored 12 that night
      // Second run: Oct 21 is done, Oct 22 still waits, nothing is written twice.
      const r2 = await gradeHawksDays(db, { ruleset, now, sources: async () => ({ schedule, box }) });
      expect(r2.graded).toEqual([]);
      expect((await db.select().from(snapshots).where(eq(snapshots.kind, "hawks-grade"))).length).toBe(1);
    } finally {
      await handle.close();
    }
  });
});

describe("a postponed game (audit R-17)", () => {
  const plan = (date: string): HawksPlanForGrade => ({
    date, model: "m", expected: 30, currentExpected: 30,
    starters: [{ ...entry("g1", ["G"], 20, "a1"), slot: "G", currentSlot: "G" }],
    bench: [{ ...entry("b1", ["F"], 10, "a2"), slot: "BN" }],
  });
  it("the wait says the game may be postponed and ends after two days; rows that never come end it after four", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} });
      await saveSnapshot(db, { leagueId: "hawks", source: "t", kind: "hawks-plan", periodKey: "2026-10-21", fetchedAt: new Date("2026-10-21T16:00:00Z"), payload: plan("2026-10-21") });
      // ATL played and has rows; BOS-NY that night was postponed: still "not final" in the schedule, no rows ever.
      const game = (home: "ATL" | "BOS", away: "CHI" | "NYK", completed: boolean): NbaGame => ({ id: `g-${home}`, season: 2027, seasonType: 2, gameDate: "2026-10-21", tipoff: new Date("2026-10-21T23:00:00Z"), home, away, completed });
      const box = [row("a1", 30, 25, "2026-10-21"), { ...row("x9", 30, 5, "2026-10-21"), team: "CHI" as const }];
      const sources = async () => ({ schedule: [game("ATL", "CHI", true), game("BOS", "NYK", false)], box });
      const day1 = await gradeHawksDays(db, { ruleset, now: new Date("2026-10-22T13:00:00Z"), sources });
      expect(day1.graded).toEqual([]);
      expect(day1.waiting).toEqual(["2026-10-21 (no box rows yet for BOS, NYK; the schedule does not show BOS, NYK final, so the game may be postponed; graded without them from 2026-10-23)"]);
      const day2 = await gradeHawksDays(db, { ruleset, now: new Date("2026-10-23T13:00:00Z"), sources });
      expect(day2.graded).toEqual(["2026-10-21"]);
      expect(day2.waiting).toEqual([]);
      expect(day2.gradedWithout).toEqual(["2026-10-21 (BOS, NYK: not final in the schedule after 2 days)"]);
      const [saved] = await db.select().from(snapshots).where(eq(snapshots.kind, "hawks-grade"));
      expect(saved!.payload).toMatchObject({ date: "2026-10-21", recommended: 25, gradedWithout: ["BOS", "NYK"] });

      // A final game whose rows never arrive: three days of waiting, graded without them on the fourth.
      await saveSnapshot(db, { leagueId: "hawks", source: "t", kind: "hawks-plan", periodKey: "2026-10-24", fetchedAt: new Date("2026-10-24T16:00:00Z"), payload: plan("2026-10-24") });
      const late = async () => ({ schedule: [{ ...game("ATL", "CHI", true), id: "late", gameDate: "2026-10-24" }], box: [row("a1", 30, 20, "2026-10-24")] });
      const d3 = await gradeHawksDays(db, { ruleset, now: new Date("2026-10-27T13:00:00Z"), sources: late });
      expect(d3.waiting).toEqual(["2026-10-24 (no box rows yet for CHI; graded without it from 2026-10-28)"]);
      const d4 = await gradeHawksDays(db, { ruleset, now: new Date("2026-10-28T13:00:00Z"), sources: late });
      expect(d4.graded).toEqual(["2026-10-24"]);
      expect(d4.gradedWithout).toEqual(["2026-10-24 (CHI: no box rows after 4 days)"]);
    } finally {
      await handle.close();
    }
  });
});

describe("expirePastLineups (a day over closes its open lineup rows)", () => {
  it("expires every open lineup row of a past day, keeps today's, a finished row and other move types; a rerun does nothing", async () => {
    const handle = await openMemoryDb();
    const db = handle.db;
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} });
      const lineup = async (date: string, n: number, to?: "awaiting_approval" | "alerted" | "submitted" | "confirmed") => {
        const r = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date }, type: "set_lineup", payload: { lineup: [{ slot: "G", playerId: `p${n}` }] }, actor: "planner:hawks" });
        if (to === "confirmed") {
          await transition(db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: "policy:auto" });
          await transition(db, { actionId: r.action.id, from: "submitted", to: "confirmed", actor: "executor:fantrax", platformRef: "re-read" });
        } else if (to) await transition(db, { actionId: r.action.id, from: "proposed", to, actor: "notifier" });
        return r.action.id;
      };
      // Oct 23 2026: the 9 AM row saved, the 3 PM row left waiting on Approve after its time ran out (the real case).
      const saved = await lineup("2026-10-23", 1, "confirmed");
      const waiting = await lineup("2026-10-23", 2, "awaiting_approval");
      const proposed = await lineup("2026-11-28", 3);
      const alerted = await lineup("2026-11-28", 4, "alerted");
      const approved = await lineup("2026-11-29", 5, "submitted");
      const today = await lineup("2026-11-30", 6, "awaiting_approval");
      const other = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-11-01" }, type: "add_drop", payload: { add: "x" }, actor: "planner:hawks" });

      const now = new Date("2026-11-30T14:00:00Z"); // 6 AM PT, Eastern Nov 30
      const report = await gradeHawksDays(db, { ruleset, now, sources: async () => ({ schedule: [], box: [] }) });
      expect([...report.expired].sort()).toEqual([waiting, proposed, alerted, approved].sort());
      const status = async (id: string) => (await db.select({ s: actions.status }).from(actions).where(eq(actions.id, id)))[0]!.s;
      for (const id of [waiting, proposed, alerted, approved]) expect(await status(id)).toBe("expired");
      expect(await status(saved)).toBe("confirmed");
      expect(await status(today)).toBe("awaiting_approval");
      expect(await status(other.action.id)).toBe("proposed");

      // The approved one the executor never ran is pushed once (audit BUG-046); a rerun finds nothing.
      expect(report.neverRan).toEqual([{ id: approved, day: "2026-11-29" }]);
      expect(neverRanPush(report.neverRan[0]!)).toMatchObject({ title: "Hawks 2026-11-29: an approved lineup was never saved", actionId: approved });
      expect(await expirePastLineups(db, now)).toEqual({ expired: [], neverRan: [] });
    } finally {
      await handle.close();
    }
  });
});
