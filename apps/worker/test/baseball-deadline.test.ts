/**
 * Gwinnett's deadline plan in the worker (lib/baseball-deadline.ts) on an in-memory database: the morning read's
 * standings filled from an older read when the page was missed, the repo's own files read, the plan saved once a day
 * with one push, and in the deal phase the day's pitch going to the trade agent ahead of the finder's sheet, still
 * behind Kyle's Approve.
 */
import { describe, expect, it } from "vitest";
import { actions, leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import type { DeadlineOffer, DeadlinePlan } from "@fa/planner/mlb-deadline";
import { BASEBALL_DESK_READ_KIND, BASEBALL_LEAGUE_ROSTERS_KIND, type BaseballDeskRead } from "@fa/planner/mlb-desk";
import type { TradeAgentConfig, TradeSheet } from "@fa/planner/mlb-trade-agent";
import { eq } from "drizzle-orm";
import { BASEBALL_DEADLINE_KIND, deadlinePitches, deskWithStandings, gatherDeadline, runBaseballDeadline } from "../src/lib/baseball-deadline";
import { GWINNETT, planBaseballPitches } from "../src/lib/baseball-trades";

const NOW = new Date("2026-12-16T19:00:00Z"); // Wed Dec 16, 11 AM PST
const ago = (days: number, from = NOW) => new Date(from.getTime() - days * 86_400_000);
const NL_EAST = ["Lehigh Valley IronPigs", "Syracuse Mets", "Jacksonville Jumbo Shrimp", "Gwinnett Stripers", "Rochester Red Wings"];
const roster = (team: string, payroll: number) => ({ team, teamId: team, counts: {}, financials: { "Total Payroll": { "2027": payroll }, "Luxury Tax Limit": { "2027": 244_000_000 } }, years: ["2027"], players: [], deadCap: [], sections: [] });
const deskRead = (at: Date, standings?: BaseballDeskRead["standings"]): BaseballDeskRead => ({ readAt: at.toISOString(), myTeam: roster("Gwinnett Stripers", 203e6) as never, calendars: [], windows: {}, missed: [], ...(standings ? { standings } : {}) });
const standings = { season: 2027, settled: 300, rows: [{ team: "Gwinnett Stripers", league: "National League", division: "East", w: 30, l: 25 }] };

describe("deskWithStandings", () => {
  it("keeps the newest read and takes the standings from a read of the last three days when this morning's missed them", () => {
    const s = (at: Date, st?: typeof standings) => ({ payload: deskRead(at, st), fetchedAt: at, periodKey: null });
    expect(deskWithStandings([s(ago(0.1)), s(ago(1), standings)], NOW)).toMatchObject({ readAt: ago(0.1).toISOString(), standings });
    expect(deskWithStandings([s(ago(0.1)), s(ago(5), standings)], NOW)?.standings).toBeUndefined();
    expect(deskWithStandings([], NOW)).toBeUndefined();
  });
});

describe("the morning run", () => {
  it("reads the repo's rules, values and bid plan, saves once a day and pushes once", async () => {
    const h = await openMemoryDb();
    try {
      const db = h.db;
      await saveSnapshot(db, { source: "test", kind: BASEBALL_LEAGUE_ROSTERS_KIND, fetchedAt: ago(3), payload: { readAt: ago(3).toISOString(), teams: NL_EAST.map((t) => roster(t, 150e6)) } });
      await saveSnapshot(db, { source: "test", kind: BASEBALL_DESK_READ_KIND, fetchedAt: ago(0.1), payload: deskRead(ago(0.1)) });
      const input = await gatherDeadline(db, NOW);
      expect(input.config.dates.deadline).toBe("2027-07-14");
      expect(input.values?.season).toBe(2027);
      expect(input.dynasty?.season).toBe(2027);
      expect(input.rosters?.teams).toHaveLength(5);
      expect(input.plan?.some((b) => b.player === "Chris Sale")).toBe(true);
      expect(input.directions?.["Jacksonville Jumbo Shrimp"]).toBeDefined();

      const pushes: Array<{ title: string; noticeId: string }> = [];
      const notify = async (p: { title: string; body: string; noticeId: string }) => void pushes.push(p);
      const r = await runBaseballDeadline(db, { now: NOW, notify });
      expect(r.plan?.phase).toBe("preview");
      expect(r.plan?.posture).toBe("buy");
      expect(r.plan?.pitch).toEqual([]);
      expect(pushes).toEqual([expect.objectContaining({ title: "Gwinnett deadline plan is on", noticeId: "baseball-deadline-2026-12-16" })]);
      expect((await runBaseballDeadline(db, { now: new Date(NOW.getTime() + 3_600_000), notify })).note).toMatch(/already built today/);
      const rows = await db.select().from(snapshots).where(eq(snapshots.kind, BASEBALL_DEADLINE_KIND));
      expect(rows.map((x) => x.periodKey)).toEqual(["2026-12-16"]);
      expect(pushes).toHaveLength(1);
    } finally {
      await h.close();
    }
  });
});

describe("the trade agent", () => {
  const DAY = new Date("2027-06-20T18:00:00Z"); // 11 AM PDT, the deal phase
  const offer: DeadlineOffer = {
    key: "deadline:Durham Bulls:Nasim Nunez+Joe Musgrove>Drew Rasmussen",
    kind: "buy",
    team: "Durham Bulls",
    teamId: "t-dur",
    teamDirection: "rebuild",
    give: [
      { name: "Nasim Nunez", fodsId: "p-nun", rental: false, salaryM: 0.4 },
      { name: "Joe Musgrove", fodsId: "p-mus", rental: true, salaryM: 9.4 },
    ],
    get: [{ name: "Drew Rasmussen", fodsId: "p-ras", rental: true, salaryM: 3.8 }],
    restPar: 12,
    gwinnettGainM: 3,
    partnerGainM: 1.2,
    neutralBalanceM: 0.5,
    payrollChange: -6_000_000,
    payrollAfter: 240_000_000,
    partnerTalentRatio: 1.1,
    notes: [],
  };
  const stale: TradeSheet = { version: 1, asOf: "2027-01-02", maxAgeDays: 21, offers: [] };
  const config: TradeAgentConfig = {
    pitchesPerDay: 2,
    minGainM: 1,
    lopsidedM: 10,
    quietAfterDays: 5,
    afterPassDays: 3,
    passesToStop: 2,
    repitchExpiredDays: 7,
    rejectedDays: 30,
    rosterMaxAgeDays: 9,
    owners: [{ team: "Durham Bulls", teamId: "t-dur", slackUser: "U0AH3F44V44", slackName: "Durham Bulls (Mike)" }],
  };

  it("pitches the day's deadline offer behind Kyle's Approve, even with the finder's sheet stale", async () => {
    const h = await openMemoryDb();
    try {
      const db = h.db;
      await db.insert(leagues).values({ id: GWINNETT, name: "Gwinnett", sport: "mlb", platform: "fods", settings: { automation: { trade_propose: "approve" } } as never });
      await saveSnapshot(db, { source: "fods", kind: BASEBALL_DESK_READ_KIND, fetchedAt: ago(0.1, DAY), payload: { ...deskRead(ago(0.1, DAY)), myTeam: { team: "Gwinnett Stripers", players: [{ id: "p-nun", name: "Nasim Nunez" }, { id: "p-mus", name: "Joe Musgrove" }] } } });
      await saveSnapshot(db, { source: "fods", kind: BASEBALL_LEAGUE_ROSTERS_KIND, fetchedAt: ago(2, DAY), payload: { readAt: ago(2, DAY).toISOString(), teams: [{ team: "Durham Bulls", teamId: "t-dur", players: [{ id: "p-ras", name: "Drew Rasmussen" }] }] } });
      // No plan saved today: nothing from the deadline, and the stale sheet stops the finder's offers.
      expect(await deadlinePitches(db, DAY)).toEqual([]);
      const deps = { now: DAY, sheet: stale, config, notify: async () => undefined, anyHour: true };
      expect((await planBaseballPitches(db, deps)).note).toMatch(/days old/);

      const plan = { pitch: [offer] } as unknown as DeadlinePlan;
      await saveSnapshot(db, { source: "worker", kind: BASEBALL_DEADLINE_KIND, periodKey: "2027-06-20", fetchedAt: ago(0.05, DAY), payload: plan });
      expect(await deadlinePitches(db, DAY)).toEqual([offer]);
      const r = await planBaseballPitches(db, deps);
      expect(r.recorded).toHaveLength(1);
      const [row] = await db.select().from(actions).where(eq(actions.leagueId, GWINNETT));
      expect(row).toMatchObject({ type: "trade_propose", status: "awaiting_approval" });
      expect(row!.payload).toMatchObject({ ideaKey: offer.key, team: "Durham Bulls", give: ["Nasim Nunez", "Joe Musgrove"], get: ["Drew Rasmussen"] });
      expect((row!.payload as { text: string }).text).toBe("Would you do Nasim Nunez + Joe Musgrove for Drew Rasmussen?");
      // Kyle's push says where the offer came from and why Durham should say yes.
      const ex = row!.explanation as { text: string; why?: string };
      expect(ex.text).toContain("(the deadline plan, 2027-06-20)");
      expect(ex.why).toContain("1.10x the talent they send");
    } finally {
      await h.close();
    }
  });
});
