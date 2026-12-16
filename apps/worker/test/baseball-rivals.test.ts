/**
 * The NL East rival tracker's reads and its morning run (lib/baseball-rivals.ts) against a database: a division team
 * the newest roster read missed is kept from an older read, the run starts only after today's desk read and once a
 * day, compares with the day before (never today's own), saves its snapshot and pushes once with the day's id.
 */
import { describe, expect, it } from "vitest";
import { snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { eq } from "drizzle-orm";
import { BASEBALL_RIVALS_KIND, gatherRivals, rostersWithDivision, runBaseballRivals, startBaseballRivalsIfDue } from "../src/lib/baseball-rivals";

const NOW = new Date("2026-12-16T19:00:00Z"); // Wed Dec 16, 11 AM PST
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const NL_EAST = ["Lehigh Valley IronPigs", "Syracuse Mets", "Jacksonville Jumbo Shrimp", "Gwinnett Stripers", "Rochester Red Wings"];
const roster = (team: string, payroll: number) => ({ team, teamId: team, counts: { "40-Man": { n: 30, max: 40 } }, financials: { "Total Payroll": { "2027": payroll }, "Luxury Tax Limit": { "2027": 244_000_000 } }, years: ["2027"], players: [], deadCap: [], sections: [] });
const deskRead = (at: Date) => ({ readAt: at.toISOString(), myTeam: roster("Gwinnett Stripers", 203e6), activity: [], bids: [], waivers: [], tradeBlock: [], calendars: [], windows: {}, missed: [] });

describe("rostersWithDivision", () => {
  it("keeps a division team the newest read missed from the newest older read that has it, and says when it was read", () => {
    const stored = (at: Date, teams: string[]) => ({ payload: { readAt: at.toISOString(), teams: teams.map((t) => roster(t, 100e6)) }, fetchedAt: at, periodKey: null });
    const r = rostersWithDivision([stored(ago(3), NL_EAST.slice(1)), stored(ago(6), NL_EAST), stored(ago(10), NL_EAST)], NL_EAST)!;
    expect(r.readAt).toBe(ago(3).toISOString());
    expect(r.teams.map((t) => t.team).sort()).toEqual([...NL_EAST].sort());
    expect(r.carried).toEqual([{ team: "Lehigh Valley IronPigs", readAt: ago(6).toISOString() }]);
    expect(rostersWithDivision([], NL_EAST)).toBeUndefined();
  });
});

describe("the morning run", () => {
  it("starts after today's desk read, once a day, and pushes once with the day's id", async () => {
    const h = await openMemoryDb();
    try {
      const db = h.db;
      const snap = (kind: string, at: Date, payload: unknown, periodKey?: string) => saveSnapshot(db, { source: "test", kind, fetchedAt: at, payload, ...(periodKey ? { periodKey } : {}) });
      await snap("baseball-league-rosters", ago(3), { readAt: ago(3).toISOString(), teams: NL_EAST.map((t) => roster(t, 150e6)) });
      const started: string[] = [];
      const start = async (k: string) => void started.push(k);
      // No desk read today yet: nothing starts.
      await snap("baseball-desk-read", ago(1), deskRead(ago(1)));
      expect(await startBaseballRivalsIfDue(db, NOW, start)).toBeUndefined();
      await snap("baseball-desk-read", ago(0.1), deskRead(ago(0.1)));
      expect(await startBaseballRivalsIfDue(db, NOW, start)).toBe("baseball-rivals-2026-12-16");

      const input = await gatherRivals(db, NOW);
      expect(input.config.division.teams).toEqual(NL_EAST);
      expect(input.values?.season).toBe(2027);
      expect(input.rosters?.teams).toHaveLength(5);
      expect(input.desk?.readAt).toBe(ago(0.1).toISOString());
      expect(input.plan.length).toBeGreaterThan(0);
      expect(input.previous).toBeUndefined();

      const pushes: Array<{ title: string; noticeId: string }> = [];
      const notify = async (p: { title: string; body: string; noticeId: string }) => void pushes.push(p);
      const r = await runBaseballRivals(db, { now: NOW, notify });
      expect(r.tracker?.teams.map((d) => d.team).sort()).toEqual([...NL_EAST].sort());
      expect(pushes).toEqual([expect.objectContaining({ title: "NL East rival tracker is on", noticeId: "baseball-rivals-2026-12-16" })]);
      const rows = await db.select().from(snapshots).where(eq(snapshots.kind, BASEBALL_RIVALS_KIND));
      expect(rows.map((x) => x.periodKey)).toEqual(["2026-12-16"]);

      // Built today: the executor starts nothing more and a second run reads nothing.
      expect(await startBaseballRivalsIfDue(db, NOW, start)).toBeUndefined();
      expect((await runBaseballRivals(db, { now: NOW, notify })).note).toContain("already built today");
      // A forced rerun still compares with yesterday, not with today's own tracker: the first-run push again, same id.
      const again = await runBaseballRivals(db, { now: NOW, notify, force: true });
      expect(again.tracker?.push?.title).toBe("NL East rival tracker is on");
      // Tomorrow compares with today's.
      const tomorrow = new Date(NOW.getTime() + 86_400_000);
      expect((await gatherRivals(db, tomorrow)).previous?.builtAt).toBeDefined();
    } finally {
      await h.close();
    }
  });
});
