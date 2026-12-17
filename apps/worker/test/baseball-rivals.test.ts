/**
 * The NL East rival tracker's reads and its morning run (lib/baseball-rivals.ts) against a database: a division team
 * the newest roster read missed is kept from an older read, the run starts only after today's desk read and once a
 * day, compares with the day before (never today's own), saves its snapshot and pushes once with the day's id.
 */
import { describe, expect, it } from "vitest";
import { exceptions, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { and, eq } from "drizzle-orm";
import { BASEBALL_DEADLINE_EXCEPTION, BASEBALL_DEADLINE_KIND, baseballDeadlineFailed, runBaseballDeadline } from "../src/lib/baseball-deadline";
import { BASEBALL_RIVALS_KIND, divisionRosterReads, gatherRivals, newestNotOf, plannedTendersNotOnPayroll, rostersWithDivision, runBaseballRivals, startBaseballRivalsIfDue } from "../src/lib/baseball-rivals";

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

  it("loads the newest roster read alone when it has the whole division, and an older one only for a team it lacks (audit O-02)", async () => {
    const { db, close } = await openMemoryDb();
    const save = (at: Date, teams: string[]) => saveSnapshot(db, { source: "fods", kind: "baseball-league-rosters", periodKey: at.toISOString().slice(0, 10), fetchedAt: at, payload: { readAt: at.toISOString(), teams: teams.map((t) => roster(t, 100e6)) } });
    expect(await divisionRosterReads(db, NL_EAST)).toEqual([]);
    await save(ago(10), NL_EAST);
    await save(ago(6), NL_EAST);
    await save(ago(3), NL_EAST);
    expect((await divisionRosterReads(db, NL_EAST)).map((r) => r.fetchedAt.toISOString())).toEqual([ago(3).toISOString()]);
    // The newest read misses Lehigh Valley: the one before it is loaded too, and no further.
    await save(ago(1), NL_EAST.slice(1));
    const reads = await divisionRosterReads(db, NL_EAST);
    expect(reads.map((r) => r.fetchedAt.toISOString())).toEqual([ago(1).toISOString(), ago(3).toISOString()]);
    expect(rostersWithDivision(reads, NL_EAST)!.carried).toEqual([{ team: "Lehigh Valley IronPigs", readAt: ago(3).toISOString() }]);
    expect(await newestNotOf<{ readAt: string }>(db, "baseball-league-rosters", ago(1).toISOString().slice(0, 10))).toMatchObject({ readAt: ago(3).toISOString() });
    await close();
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
      // No desk read today yet: nothing starts before 11 AM PT.
      await snap("baseball-desk-read", ago(1), deskRead(ago(1)));
      expect(await startBaseballRivalsIfDue(db, new Date(NOW.getTime() - 3_600_000), start)).toBeUndefined();
      await snap("baseball-desk-read", ago(0.1), deskRead(ago(0.1)));
      expect(await startBaseballRivalsIfDue(db, new Date(NOW.getTime() - 3_600_000), start)).toBe("baseball-rivals-2026-12-16");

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

      // The tracker is built and the deadline plan (the same run's second half) is not: the executor's pass starts the
      // run again with a key for the hour, for three hours (audit R-13); the tracker's half answers "already built".
      expect(await startBaseballRivalsIfDue(db, NOW, start)).toBe("baseball-rivals-2026-12-16-deadline-h11");
      expect(await startBaseballRivalsIfDue(db, new Date(NOW.getTime() + 2 * 3_600_000), start)).toBe("baseball-rivals-2026-12-16-deadline-h13");
      expect(await startBaseballRivalsIfDue(db, new Date(NOW.getTime() + 4 * 3_600_000), start)).toBeUndefined();
      expect((await runBaseballRivals(db, { now: NOW, notify })).note).toContain("already built today");
      expect(pushes).toHaveLength(1);
      // Both built today: nothing more starts.
      await snap(BASEBALL_DEADLINE_KIND, NOW, { phase: "plan" }, "2026-12-16");
      expect(await startBaseballRivalsIfDue(db, NOW, start)).toBeUndefined();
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

  it("from 11 AM PT starts without today's desk read, on the stored reads, and says so (audit R-12)", async () => {
    const h = await openMemoryDb();
    try {
      const db = h.db;
      const snap = (kind: string, at: Date, payload: unknown) => saveSnapshot(db, { source: "test", kind, fetchedAt: at, payload });
      await snap("baseball-league-rosters", ago(3), { readAt: ago(3).toISOString(), teams: NL_EAST.map((t) => roster(t, 150e6)) });
      await snap("baseball-desk-read", ago(1), deskRead(ago(1)));
      const start = async () => undefined;
      expect(await startBaseballRivalsIfDue(db, new Date(NOW.getTime() - 60_000), start)).toBeUndefined(); // 10:59 AM PST
      expect(await startBaseballRivalsIfDue(db, NOW, start)).toBe("baseball-rivals-2026-12-16"); // 11:00 AM PST
      const warned: string[] = [];
      const r = await runBaseballRivals(db, { now: NOW, notify: async () => undefined, warn: (m) => void warned.push(m) });
      expect(r.tracker).toBeDefined();
      expect(r.note).toContain("today's desk read is missing: used the read of 2026-12-15");
      expect(warned.some((w) => w.includes("used the read of 2026-12-15"))).toBe(true);
    } finally {
      await h.close();
    }
  });

  it("a deadline plan that fails is one open exception and one push, closed by the next plan built (audit R-13)", async () => {
    const h = await openMemoryDb();
    try {
      const db = h.db;
      const pushes: string[] = [];
      const notify = async (p: { title: string }) => void pushes.push(p.title);
      const first = await baseballDeadlineFailed(db, new Error("no rosters stored"), { notify, now: NOW });
      const second = await baseballDeadlineFailed(db, new Error("another message"), { notify, now: NOW });
      expect([first.raised, second.raised]).toEqual([true, false]);
      expect(pushes).toEqual(["Gwinnett: the deadline plan was not built"]);
      const open = () => db.select().from(exceptions).where(and(eq(exceptions.kind, BASEBALL_DEADLINE_EXCEPTION), eq(exceptions.status, "open")));
      expect((await open()).map((e) => e.blocks)).toEqual([false]);
      await saveSnapshot(db, { source: "test", kind: "baseball-league-rosters", fetchedAt: ago(3), payload: { readAt: ago(3).toISOString(), teams: NL_EAST.map((t) => roster(t, 150e6)) } });
      await saveSnapshot(db, { source: "test", kind: "baseball-desk-read", fetchedAt: ago(0.1), payload: deskRead(ago(0.1)) });
      await runBaseballDeadline(db, { now: NOW, notify: async () => undefined });
      expect(await open()).toEqual([]);
    } finally {
      await h.close();
    }
  });
});

describe("the plan's tenders against FODS's payroll (audit B-54)", () => {
  const moves = { season: 2027, team: { name: "Gwinnett Stripers" }, tenders: { tender: [{ player: "DL Hall", expected: 780_000 }, { player: "Pedro Pages", expected: 2_000_000 }] } };
  const page = (hall: number | string, pages: number | string) => ({ ...roster("Gwinnett Stripers", 203e6), players: [{ name: "DL Hall", contract: { "2027": hall } }, { name: "Pedro Pages", contract: { "2027": pages } }] }) as never;
  it("counts a tender only while FODS shows the year as a word, not once it is in dollars", () => {
    expect(plannedTendersNotOnPayroll(moves, [page("TC", "ARB1")])).toBe(2_780_000);
    expect(plannedTendersNotOnPayroll(moves, [page(780_000, "ARB1")])).toBe(2_000_000);
    expect(plannedTendersNotOnPayroll(moves, [page(780_000, 2_100_000)])).toBe(0);
  });
  it("counts them all when Gwinnett's roster page is not on record, and takes the first page that is Gwinnett's", () => {
    expect(plannedTendersNotOnPayroll(moves, [])).toBe(2_780_000);
    expect(plannedTendersNotOnPayroll(moves, [undefined, { ...roster("Syracuse Mets", 1), players: [] } as never, page(780_000, 2_100_000)])).toBe(0);
    expect(plannedTendersNotOnPayroll(undefined, [])).toBe(0);
  });
});
