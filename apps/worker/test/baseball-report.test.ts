/**
 * The weekly Gwinnett report's reads (lib/baseball-report.ts) against a database: the newest roster and desk reads and
 * the ones about a week before (or the oldest there is, in the first weeks), the league Slack's posts, the baseball
 * league's ledger only, the report's settings and the model's values from the repo.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MLB_VALUES_FILE } from "@fa/planner/mlb-strength";
import { leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { BASEBALL_LEAGUE_ID, gatherGwinnettReport, gwinnettReport, gwinnettReportConfig, mlbValues, newestAndBefore } from "../src/lib/baseball-report";

const NOW = new Date("2026-12-14T02:00:00Z"); // Sun Dec 13, 6 PM PST
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const roster = (team: string, payroll: number) => ({ team, teamId: team, counts: {}, financials: { "Total Payroll": { "2027": payroll }, "Luxury Tax Limit": { "2027": 244_000_000 } }, years: ["2027"], players: [], deadCap: [], sections: [] });
const deskRead = (at: Date, payroll: number) => ({ readAt: at.toISOString(), myTeam: roster("Gwinnett Stripers", payroll), activity: [], bids: [], waivers: [], tradeBlock: [], calendars: [], windows: {}, missed: [] });

describe("gatherGwinnettReport", () => {
  it("reads the newest reads and the ones a week before, the Slack's posts and only the baseball ledger", async () => {
    const h = await openMemoryDb();
    try {
      const db = h.db;
      await db.insert(leagues).values([
        { id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax" },
        { id: BASEBALL_LEAGUE_ID, name: "Gwinnett Stripers", sport: "mlb", platform: "fods" },
      ]);
      const snap = (kind: string, at: Date, payload: unknown) => saveSnapshot(db, { source: "test", kind, fetchedAt: at, payload });
      await snap("baseball-league-rosters", ago(3.4), { readAt: ago(3.4).toISOString(), teams: [roster("Gwinnett Stripers", 210e6)] });
      await snap("baseball-league-rosters", ago(0.4), { readAt: ago(0.4).toISOString(), teams: [roster("Gwinnett Stripers", 217e6)] });
      await snap("baseball-desk-read", ago(9.4), deskRead(ago(9.4), 205e6));
      await snap("baseball-desk-read", ago(7.4), deskRead(ago(7.4), 215e6));
      await snap("baseball-desk-read", ago(1.4), deskRead(ago(1.4), 216e6));
      await snap("baseball-desk-read", ago(0.4), deskRead(ago(0.4), 217e6));
      await snap("baseball-slack-digest", ago(0.1), { readAt: ago(0.1).toISOString(), posts: [{ id: "1", at: ago(1).toISOString(), author: "Justin", conversation: "dm", tags: ["dm"], text: "hi", mine: false, bot: false }] });
      const period = { season: 2027, week: 0 };
      const bid = await recordIntent(db, { leagueId: BASEBALL_LEAGUE_ID, period, type: "fa_offer", payload: { p: 1 }, actor: "autopilot", explanation: { summary: "Bid on Ian Happ" }, approvalExpiresAt: new Date(NOW.getTime() + 86_400_000) });
      await transition(db, { actionId: bid.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      const hawks = await recordIntent(db, { leagueId: "hawks", period, type: "fa_offer", payload: { p: 2 }, actor: "autopilot", explanation: { summary: "Hawks offer" }, approvalExpiresAt: new Date(NOW.getTime() + 86_400_000) });
      await transition(db, { actionId: hawks.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });

      const input = await gatherGwinnettReport(db, NOW);
      expect(input.rosters?.readAt).toBe(ago(0.4).toISOString());
      // Only 3 days older: the first weeks compare with the oldest read there is.
      expect(input.rostersBefore?.readAt).toBe(ago(3.4).toISOString());
      expect(input.desk?.readAt).toBe(ago(0.4).toISOString());
      expect(input.deskBefore?.readAt).toBe(ago(7.4).toISOString());
      expect(input.slack?.map((p) => p.author)).toEqual(["Justin"]);
      expect(input.waiting.map((m) => m.summary)).toEqual(["Bid on Ian Happ"]);
      expect(input.values?.season).toBe(2027);
      expect(input.config.myTeam.name).toBe("Gwinnett Stripers");

      const report = await gwinnettReport(db, NOW);
      expect(report.weekOf).toBe("2026-12-13");
      expect(report.sections.find((s) => s.id === "money")?.headline).toBe("Money: 2027 $217M, $27M under the line, $57M to your ceiling (+$2M this week).");
      expect(report.sections.find((s) => s.id === "moves")?.headline).toBe("Open: 1 to approve; 1 DM from Justin.");
      expect((await newestAndBefore(db, "nothing-here")).now).toBeUndefined();
    } finally {
      await h.close();
    }
  });
});

describe("the report's settings and values from the repo", () => {
  it("reads report.json with the team from desk.json, and the values file for the season", () => {
    const c = gwinnettReportConfig();
    expect(c.myTeam).toEqual({ id: "1db017ca-548e-4e3c-a419-863e4981d64d", name: "Gwinnett Stripers" });
    expect(c.divisions["NL East"]).toContain("Jacksonville Jumbo Shrimp");
    expect(Object.values(c.divisions).flat()).toHaveLength(30);
    expect(c.money.overMax).toBe(30_000_000);
    const v = mlbValues(2027);
    expect(v?.season).toBe(2027);
    expect(Object.keys(v?.players ?? {}).length).toBeGreaterThan(1000);
    expect(mlbValues(2031)).toBeUndefined();
  });

  it("holds each pitcher the offseason plan names to his one role, for every job that reads the values (Justin's answer 4)", () => {
    const martinez = (v: ReturnType<typeof mlbValues>) => Object.values(v?.players ?? {}).find((p) => p.name === "Nick Martinez");
    // The repo's files: FODS lists him RP,SP; the offseason plan counts him an SP.
    expect(martinez(mlbValues(2027))?.elig).toEqual(["SP"]);
    const files = new Map<string, string>([[MLB_VALUES_FILE(2027), readFileSync(resolve(import.meta.dirname, "../../..", MLB_VALUES_FILE(2027)), "utf8")]]);
    const read = (path: string) => {
      const text = files.get(path);
      if (text === undefined) throw new Error(`no ${path}`);
      return text;
    };
    // No offseason plan for the season: FODS's lists stand.
    expect(martinez(mlbValues(2027, read))?.elig).toEqual(["RP", "SP"]);
    // A broken role list stops the read: never a guess.
    files.set("leagues/baseball/offseason-2027.json", JSON.stringify({ bidStrategy: { pitcherRoles: [{ player: "Nick Martinez", role: "SP/RP" }] } }));
    expect(() => mlbValues(2027, read)).toThrow(/offseason plan: bidStrategy\.pitcherRoles/);
  });
});
