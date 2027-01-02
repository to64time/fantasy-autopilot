/**
 * The weekly GM report's reads (lib/weekly-report.ts) against a database: only the stored snapshots' fields, the run a
 * week before for the tank's move, and what waits on Kyle as the app's badge counts it.
 */
import { describe, expect, it } from "vitest";
import { leagues, pause, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { gatherWeeklyReport, weeklyReport } from "../src/lib/weekly-report";

const NOW = new Date("2026-12-07T02:00:00Z"); // Sun Dec 6, 6 PM PST
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const odds = (wins: number, losses: number, pBottomThree: number) => [
  { teamId: "atl", name: "Atlanta Hawks", conference: "East", division: "SE", wins, losses, expectedWins: 21.8, expectedLosses: 60.2, seeds: [], pTop6: 0, pPlayIn: 0.03, pPlayoffs: 0, pThreeBalls: 0.58, pBottomThree, pLineTie: 0.13, pLottery: 1, expectedBalls: 2.6, pFirstPick: 0.07, pickDist: [] },
  { teamId: "cha", name: "Charlotte Hornets", conference: "East", division: "SE", wins: 6, losses: 39, expectedWins: 13, expectedLosses: 69, seeds: [], pTop6: 0, pPlayIn: 0, pPlayoffs: 0, pThreeBalls: 0, pBottomThree: 0.99, pLineTie: 0, pLottery: 1, expectedBalls: 2, pFirstPick: 0.054, pickDist: [] },
];

async function seeded() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([
    { id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax" },
    { id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", registry: { mode: "recommend", myTeam: 6, rulesetPath: "x", fitPath: null, teamNames: { "6": "HypeSeason", "4": "Bench Mob" }, schedule: { "13": [[6, 4]] } } as never },
  ]);
  const snap = (leagueId: string, kind: string, at: Date, payload: unknown) => saveSnapshot(h.db, { leagueId, source: "test", kind, fetchedAt: at, payload });
  await snap("hawks", "hawks-finish-odds", ago(8), { date: "2026-11-28", myTeamId: "atl", odds: odds(11, 28, 0.3), picks: [], inputs: { rosters: { big: true } } });
  await snap("hawks", "hawks-finish-odds", ago(1), { date: "2026-12-05", myTeamId: "atl", odds: odds(13, 32, 0.39), picks: [], inputs: { rosters: { big: true } } });
  await snap("hawks", "hawks-gleague-plan", ago(0.1), { date: "2026-12-06", bids: [], twoWays: [], spots: { used: 4, leading: 1, open: 5, max: 10 }, money: { budget: 100_000, spent: 0, leading: 2000, limit: 100_000, spendable: 98_000 }, standing: [{ player: "Juan Nunez", status: "leading", high: 2000, mine: 2000, closesAt: "2026-12-08T01:33:26Z" }], notes: [] });
  await snap("hawks", "fods-my-team", ago(1), { page: { capacity: { "G-LEAGUE": { used: 4, max: 10 }, "TWO-WAY UNIT": { used: 0, max: 3 } } } });
  await snap("hawks", "hawks-league-talk", ago(0.1), { offers: [], sent: [], offerThreads: [{ key: "D1", teamId: "den", teamName: "Denver Nuggets", channel: { id: "D1", kind: "dm" }, offers: [{ id: "o1", at: ago(0.3).toISOString(), by: "me" }], last: { id: "l1", at: ago(0.2).toISOString(), by: "them", text: "Meh" } }] });
  await snap("hypeseason", "plan", ago(0.4), { period: { season: 2026, week: 13 }, winProbability: 0.54, forecasts: { huge: true }, playoffs: { spots: 6, playoffWeeks: [15, 16, 17], mine: { playoff: 1, champion: 0.34 }, teams: [{ team: 6, record: { wins: 9, losses: 3, ties: 0 } }, { team: 4, record: { wins: 6, losses: 6, ties: 0 } }] } });
  const period = { season: 2026, week: 13 };
  const waiting = await recordIntent(h.db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { a: 1 }, actor: "planner", explanation: { summary: "Set lineup: Egbuka BN→W/R" }, approvalExpiresAt: new Date(NOW.getTime() + 3_600_000) });
  await transition(h.db, { actionId: waiting.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
  const expired = await recordIntent(h.db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { a: 2 }, actor: "planner", explanation: { summary: "old" }, approvalExpiresAt: ago(2) });
  await transition(h.db, { actionId: expired.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
  return h;
}

describe("gatherWeeklyReport", () => {
  it("reads tonight's and last week's odds, the plan, the talk and what waits on Kyle", async () => {
    const h = await seeded();
    try {
      const input = await gatherWeeklyReport(h.db, NOW);
      expect(input.hawks?.finish?.date).toBe("2026-12-05");
      expect(input.hawks?.finishWeekAgo?.date).toBe("2026-11-28");
      // Only the fields the report needs: the rosters stay in the database.
      expect(JSON.stringify(input)).not.toContain("big");
      expect(JSON.stringify(input)).not.toContain("huge");
      expect(input.hawks?.twoWay).toEqual({ used: 0, max: 3 });
      expect(input.hawks?.twoWayBy).toBe("2026-12-31");
      expect(input.hawks?.calendar?.dates.length).toBeGreaterThan(0);
      expect(input.nfl?.plan?.opponent).toBe("Bench Mob");
      expect(input.waiting.map((w) => w.summary)).toEqual(["Set lineup: Egbuka BN→W/R"]);

      const r = await weeklyReport(h.db, NOW);
      const head = (id: string) => r.sections.find((s) => s.id === id)?.headline;
      expect(head("hawks")).toBe("Hawks 13-32, 2nd-worst; bottom 3 39% (+9 pts this week).");
      expect(head("trades")).toBe("Trades: 1 open; your move: Denver Nuggets.");
      expect(head("gleague")).toBe("G League: 4/10, 1 bid leading ($2k), two-way 0/3.");
      expect(head("hypeseason")).toBe("HypeSeason 9-3, playoffs locked, title 34%; 1 lineup to approve.");
      expect(head("autopilot")).toBe("Autopilot: 0 moves done, 1 waiting on you.");
    } finally {
      await h.close();
    }
  });

  it("leaves HypeSeason out while it is paused as a whole (the offseason switch, Dec 27 2026), not under the global Stop", async () => {
    const h = await seeded();
    try {
      await pause(h.db, { reason: "Stop", createdBy: "kyle:site" });
      expect((await gatherWeeklyReport(h.db, NOW)).nfl).toBeDefined();
      await pause(h.db, { leagueId: "hypeseason", reason: "offseason", createdBy: "kyle:site" });
      const input = await gatherWeeklyReport(h.db, NOW);
      expect(input.nfl).toBeUndefined();
      expect(input.hawks).toBeDefined();
      expect((await weeklyReport(h.db, NOW)).sections.find((s) => s.id === "hypeseason")).toBeUndefined();
    } finally {
      await h.close();
    }
  });
});
