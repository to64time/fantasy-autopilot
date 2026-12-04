/**
 * The fee after a trade in the worker (Kyle, Dec 3 2026: "Fee after a trade", "Trade + FODS", "Push + 12h-left nudge"):
 * Kyle's trade in the feed goes on his to-do once with one push, the nudge 12 hours before its 48 hours run out, FODS
 * showing it paid confirms the row, and a payroll rise FODS shows with no trade behind it is owed too. On PGlite, with
 * the real reads of Tue Dec 1 and Wed Dec 2 2026 and the Jackson trade of Wed Dec 2, 11:00 PM PST (alone: without the
 * Poole trade before it, $9,187 less salary, the fee comes to $5.72 rather than the planner test's $5.71).
 */
import { describe, expect, it } from "vitest";
import type { FeeDue, FeePush, LeagueTalk } from "@fa/planner";
import { DEFAULT_RING, actionEvents, actions, leagues, ringFor, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { and, eq } from "drizzle-orm";
import { FEE_NOTICE, FEE_NUDGED, FEE_PUSHED, feePushOf, feeReads, feeSalaries, fodsFeeCheck, hawksCap, tradeFeeDues } from "../src/lib/hawks-fees";
import { LEAGUE_TALK_KIND } from "../src/lib/hawks-slack";

const ATL = "ey8ec4urmo1jpsti";
const NOP = "r0rf6p3bmo1jpstj";
const cap = hawksCap();

type Deal = LeagueTalk["teams"][number]["deals"][number];
const deal = (postId: string, at: string, sent: string[]): Deal => ({ at, postId, text: ":left_right_arrow: *Trade* — Atlanta Hawks send Isaiah Jackson to New Orleans Pelicans for Keon Johnson, Ben Simmons. /nba/trades", players: [], type: "trade", sent }) as unknown as Deal;
const JACKSON_AT = "2026-12-03T07:00:09.815Z";
const talk = {
  teams: [
    { teamId: ATL, name: "Atlanta Hawks", deals: [deal("p-jackson", JACKSON_AT, ["Isaiah Jackson"])] },
    { teamId: NOP, name: "New Orleans Pelicans", deals: [deal("p-jackson", JACKSON_AT, ["Keon Johnson", "Ben Simmons"])] },
  ],
  posts: [],
} as unknown as LeagueTalk;

type Db = Awaited<ReturnType<typeof openMemoryDb>>["db"];
let n = 0;
const snap = (db: Db, kind: string, at: string, payload: Record<string, unknown>) =>
  db.insert(snapshots).values({ id: `s${++n}`, leagueId: "hawks", source: "fods", kind, periodKey: at.slice(0, 10), fetchedAt: new Date(at), sha256: "x", payload });
const myTeam = (payroll: number, luxuryTax: number, paid: { paidUpTo: number; needBilling: boolean }) => ({ page: { payroll, space: { luxuryTax }, ...paid, units: [{ unit: "active", contracts: [{ name: "Isaiah Jackson", salary: 15_250_000, unit: "active" }] }] } });

async function setup(): Promise<{ db: Db; close: () => Promise<void> }> {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
  // FODS: Tue Dec 1 11:39 PM PST ($199,446,757: $981,243 under the tax line) and Wed Dec 2 11:39 PM PST ($201,578,270).
  await snap(h.db, "fods-my-team", "2026-12-02T07:39:20.523Z", myTeam(199_446_757, 981_243, { paidUpTo: 164_961_000, needBilling: true }));
  await snap(h.db, "fods-rosters", "2026-12-02T07:39:21.000Z", { verified: true, page: { teams: [{ name: "New Orleans Pelicans", contracts: [{ name: "Keon Johnson", salary: 12_000_000, unit: "active" }, { name: "Ben Simmons", salary: 5_390_700, unit: "active" }, { name: "G Leaguer", salary: null, unit: "g-league" }] }] } });
  await snap(h.db, "hawks-league", "2026-12-02T08:30:00.000Z", { myTeamId: ATL });
  return h;
}
const rows = (db: Db) => db.select().from(actions).where(and(eq(actions.leagueId, "hawks"), eq(actions.type, "contract")));
const notesOf = async (db: Db, id: string) => (await db.select({ note: actionEvents.note }).from(actionEvents).where(eq(actionEvents.actionId, id))).map((e) => e.note);

describe("the fee after a trade in the worker", () => {
  it("reads FODS's count of the payroll and the salaries (a G-League contract off the payroll)", async () => {
    const { db, close } = await setup();
    try {
      const reads = await feeReads(db, cap);
      expect(reads.map((r) => r.payroll)).toEqual([199_446_757]);
      const salaryOf = await feeSalaries(db);
      expect(salaryOf("Ben Simmons")).toBe(5_390_700);
      expect(salaryOf("isaiah jackson")).toBe(15_250_000);
      expect(salaryOf("G Leaguer")).toBeNull();
      expect(salaryOf("Nobody")).toBeUndefined();
    } finally {
      await close();
    }
  });

  it("puts Kyle's trade on his to-do once with one push, nudges 12 hours before the deadline, then FODS confirms it paid", async () => {
    const { db, close } = await setup();
    try {
      const pushes: FeePush[] = [];
      const notify = async (p: FeePush) => void pushes.push(p);
      // The hourly read at 9:42 PM PST Thu Dec 3: the Jackson trade's 48 hours run to Fri Dec 4, 11:00 PM PST.
      const at942 = new Date("2026-12-04T05:42:00Z");
      expect(await tradeFeeDues(db, { now: at942, talk, notify })).toMatch(/^fees owed: \$5\.72 .*; 1 fee push\(es\)$/);
      const [row] = await rows(db);
      expect(row!.status).toBe("alerted");
      expect((row!.payload as { fee: string }).fee).toBe("trade:p-jackson");
      expect((row!.explanation as { summary: string }).summary).toBe("Pay about $5.72 in league fees for the New Orleans trade by Fri, Dec 4, 11:00 PM PST");
      expect(pushes.map((p) => p.title)).toEqual(["Hawks: about $5.72 more in league fees after the New Orleans trade, pay by Fri, Dec 4, 11:00 PM PST"]);
      expect(await notesOf(db, row!.id)).toContain(FEE_PUSHED);

      // The next hours: no new row, no new push, until 12 hours are left (Fri 11:00 AM PST).
      expect(await tradeFeeDues(db, { now: new Date("2026-12-04T06:42:00Z"), talk, notify })).toBe("no fee owed");
      expect(await tradeFeeDues(db, { now: new Date("2026-12-04T18:42:00Z"), talk })).toBe("no fee owed");
      expect(pushes).toHaveLength(1);
      // 11:42 AM PST Fri, 11 h 18 min left: the nudge, once (also from a read with no new talk).
      expect(await tradeFeeDues(db, { now: new Date("2026-12-04T19:42:00Z"), notify })).toBe("1 fee push(es)");
      expect(await tradeFeeDues(db, { now: new Date("2026-12-04T20:42:00Z"), talk, notify })).toBe("no fee owed");
      expect(pushes.map((p) => p.title)).toEqual([pushes[0]!.title, "Hawks: about 12 hours left to pay the fee for the New Orleans trade"]);
      expect(await notesOf(db, row!.id)).toContain(FEE_NUDGED);

      // FODS's Fri night read shows it paid: the row is confirmed from that read.
      await snap(db, "fods-my-team", "2026-12-05T07:39:00.000Z", myTeam(204_908_100, -1_150_270, { paidUpTo: 201_578_270, needBilling: false }));
      expect(await fodsFeeCheck(db, { now: new Date("2026-12-05T07:40:00Z"), notify })).toBe("1 fee(s) shown paid on FODS");
      const [done] = await rows(db);
      expect(done!.status).toBe("confirmed");
      expect(pushes).toHaveLength(2);
    } finally {
      await close();
    }
  });

  it("pushes nothing new for a trade past its 48 hours, and a failed push is tried again at the next read", async () => {
    const { db, close } = await setup();
    try {
      expect(await tradeFeeDues(db, { now: new Date("2026-12-05T08:00:00Z"), talk })).toBe("no fee owed");
      expect(await rows(db)).toHaveLength(0);
      let fail = true;
      const pushes: FeePush[] = [];
      const notify = async (p: FeePush) => {
        if (fail) throw new Error("no channel");
        pushes.push(p);
      };
      expect(await tradeFeeDues(db, { now: new Date("2026-12-04T05:42:00Z"), talk, notify })).toMatch(/fee push failed: fee: no channel$/);
      fail = false;
      expect(await tradeFeeDues(db, { now: new Date("2026-12-04T06:42:00Z"), talk, notify })).toBe("1 fee push(es)");
      expect(pushes).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("owes a payroll rise FODS shows with no trade of Kyle's behind it, unless FODS shows it paid", async () => {
    const { db, close } = await setup();
    try {
      await snap(db, LEAGUE_TALK_KIND, "2026-12-03T08:00:00.000Z", { teams: [] });
      // A signing: FODS's next read is $1M higher with no trade in the feed.
      await snap(db, "fods-my-team", "2026-12-03T07:39:20.325Z", myTeam(200_446_757, -18_757, { paidUpTo: 164_961_000, needBilling: true }));
      const pushes: FeePush[] = [];
      const note = await fodsFeeCheck(db, { now: new Date("2026-12-03T07:40:00Z"), notify: async (p) => void pushes.push(p) });
      expect(note).toMatch(/^fee owed: \$\d+\.\d\d \(FODS shows your payroll up \$1M since its read of Tue, Dec 1, 11:39 PM PST/);
      const [row] = await rows(db);
      expect((row!.explanation as { fee: FeeDue }).fee.deadline).toBeUndefined();
      expect(pushes[0]!.body).toContain("no time is written");
      // The same rise read again: nothing new.
      expect(await fodsFeeCheck(db, { now: new Date("2026-12-03T08:40:00Z") })).toBe("no fee change");
    } finally {
      await close();
    }
  });

  it("names several fees in one push", () => {
    const due = (key: string, feeAdded: number, partner: string): FeeDue => ({ key, source: "trade", at: JACKSON_AT, line: `Atlanta Hawks send X to ${partner} for Y`, partners: [partner], payrollBefore: 1, payrollAfter: 2, feeBefore: 0, feeAfter: feeAdded, feeAdded, unpaid: feeAdded, deadline: "2026-12-05T07:00:09.815Z", out: [], in: [], unknown: [], basis: "a read" });
    const p = feePushOf([due("a", 1, "Boston Celtics"), due("b", 2.5, "New Orleans Pelicans")], false);
    expect(p.title).toBe("Hawks: about $3.50 more in league fees after 2 moves");
    expect(p.body).toMatch(/^1\. Atlanta Hawks send X to Boston Celtics/);
    expect(p.body).toContain("\n\n2. Atlanta Hawks send X to New Orleans Pelicans");
    expect(p.body.trim().endsWith("(tax-method, a commissioner question).")).toBe(true);
  });
});

describe("how a fee push is filed (Kyle, Dec 3 2026: \"Push + 12h-left nudge\")", () => {
  it("rings by default: a group that only reaches the inbox never told him (the Jackson and Boston fees, Dec 3-4)", () => {
    expect(FEE_NOTICE.kind).toBe("hawks-fee");
    expect(DEFAULT_RING[FEE_NOTICE.group]).toBe("ring");
    expect(ringFor(undefined, FEE_NOTICE.group)).toBe("ring");
    // His switch still decides: off is off.
    expect(ringFor({ notify: { groups: { [FEE_NOTICE.group]: "inbox" } } }, FEE_NOTICE.group)).toBe("inbox");
  });
});
