/**
 * The baseball GM desk in the worker on an in-memory database and Kyle's recorded FODS pages of Dec 10 2026 (Kyle, Dec
 * 10 2026: "and start on 1"; docs/BASEBALL-DESK.md): the first morning reads every page and all the rosters it can,
 * stores the read with no league and sends one summary; the next morning pushes what changed; a quiet morning pushes
 * nothing; a sign-in stop is one exception and one push, closed by the next good read. Only `/baseball/` pages are read.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LoginRequiredError, RecordedBrowser, baseballUrls } from "@fa/connector-fods";
import { leagues, exceptions, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { BASEBALL_DESK_KIND, BASEBALL_DESK_READ_KIND, BASEBALL_LEAGUE_ROSTERS_KIND, type BaseballDesk, type BaseballDeskRead } from "@fa/planner/mlb-desk";
import { and, eq, isNull } from "drizzle-orm";
import { BASEBALL_DESK_EXCEPTION, baseballDeskConfig, baseballDeskFailed, carryMissedRosters, deskStartIfDue, deskStartKey, runBaseballDesk } from "../src/lib/baseball-desk";

const fixture = (name: string, day = "2026-12-10") => readFileSync(new URL(`../../../fixtures/baseball/fods/${name}-${day}.html`, import.meta.url), "utf8");
const config = baseballDeskConfig();
const L = config.leagueId;
const GW = config.myTeam.id;
const DURHAM = config.teams.find((t) => t.name === "Durham Bulls")!.id;

function pages(over: Record<string, string> = {}): Record<string, string> {
  return {
    [baseballUrls.roster(GW)]: fixture("roster-gwinnett"),
    [baseballUrls.roster(DURHAM)]: fixture("roster-durham"),
    [baseballUrls.activity(L)]: fixture("activity-aaa"),
    [baseballUrls.pendingBids(L)]: fixture("bids-pending"),
    [baseballUrls.waivers(L)]: fixture("waivers"),
    [baseballUrls.tradeBlock(L)]: fixture("trade-block-aaa"),
    [baseballUrls.calendar(L, 2026)]: fixture("calendar-y2026"),
    [baseballUrls.calendar(L, 2027)]: fixture("calendar-y2027"),
    [baseballUrls.teamControl()]: fixture("team-control"),
    [baseballUrls.teamOptions()]: fixture("team-options"),
    [baseballUrls.qualifyingOffers()]: fixture("qualifying-offers"),
    [baseballUrls.arbitration()]: fixture("arbitration"),
    [baseballUrls.draftRoom()]: fixture("draft-room"),
    [baseballUrls.rule5(L)]: fixture("rule5-draft"),
    [baseballUrls.rule5Eligible(L)]: fixture("rule5-eligible", "2027-01-02"),
    [baseballUrls.lottery(L)]: fixture("fypd-lottery"),
    ...over,
  };
}

class Browser extends RecordedBrowser {
  readonly asked: string[] = [];
  closed = 0;
  override async get(url: string) {
    this.asked.push(url);
    return super.get(url);
  }
  async close() {
    this.closed++;
  }
}

async function setup() {
  const h = await openMemoryDb();
  const pushes: Array<{ title: string; body: string }> = [];
  return { ...h, pushes, notify: async (p: { title: string; body: string }) => void pushes.push(p) };
}
const latest = async <T>(db: Awaited<ReturnType<typeof openMemoryDb>>["db"], kind: string) => {
  const rows = await db.select({ payload: snapshots.payload, leagueId: snapshots.leagueId, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(eq(snapshots.kind, kind));
  return rows.sort((a, b) => +b.fetchedAt - +a.fetchedAt).map((r) => ({ ...r, payload: r.payload as T }));
};

describe("the baseball desk run", () => {
  it("reads only baseball pages, stores the read with no league and sends one summary the first morning", async () => {
    const { db, close, pushes, notify } = await setup();
    const b = new Browser(pages());
    const r = await runBaseballDesk(db, { now: new Date("2026-12-11T16:30:00Z"), openFods: () => b, notify, config });
    expect(b.asked.every((u) => u.startsWith("https://frontofficedynastysports.com/baseball"))).toBe(true);
    expect(b.posts).toEqual([]);
    expect(b.closed).toBe(1);
    // No rosters stored yet: the first morning reads all 30 (here only two are recorded; the rest are noted as missed).
    expect(b.asked.filter((u) => u.includes("/baseball/roster/"))).toHaveLength(30);
    expect(r.desk!.first).toBe(true);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.title).toBe("Gwinnett Stripers desk is on");
    expect(pushes[0]!.body).toContain("26-man 25/26 · 40-man 40/40 (full)");
    expect(pushes[0]!.body).toContain("2027: No dates set for 2027 yet.");
    const [read] = await latest<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND);
    expect(read!.leagueId).toBeNull();
    expect(read!.payload.myTeam!.players).toHaveLength(52);
    expect(read!.payload.activity).toHaveLength(30); // the last 60 days (none here) and at least the newest 30 rows
    expect(read!.payload.tradeBlock).toHaveLength(55);
    expect(Object.keys(read!.payload.windows!).sort()).toEqual(["arbitration", "draft-room", "qualifying-offers", "rule5", "rule5-eligible", "team-control", "team-options"]);
    // The eligible list is stored for the Rule V plan, and being quiet it adds no matter of its own.
    expect(read!.payload.windows!["rule5-eligible"]!.tables[0]!.rows).toHaveLength(4);
    expect(read!.payload.missed.map((m) => m.page)).toHaveLength(28);
    const [rosters] = await latest<{ teams: Array<{ team: string; teamId: string }> }>(db, BASEBALL_LEAGUE_ROSTERS_KIND);
    expect(rosters!.payload.teams.map((t) => t.team).sort()).toEqual(["Durham Bulls", "Gwinnett Stripers"]);
    const [desk] = await latest<BaseballDesk>(db, BASEBALL_DESK_KIND);
    expect(desk!.payload.sections.find((s) => s.id === "windows")!.lines.some((l) => l.startsWith("Qualifying offers: ") && l.includes("Yours: Yandy Diaz 1B,DH"))).toBe(true);
    expect(r.note).toMatch(/^read 14 pages and 2 rosters, 28 missed \(Albuquerque Isotopes's roster, Buffalo Bisons's roster, Charlotte Knights's roster and 25 more\); 4 things that matter, pushed$/);
    await close();
  });

  it("pushes what changed the next morning, and nothing on a quiet one", async () => {
    const { db, close, pushes, notify } = await setup();
    await runBaseballDesk(db, { now: new Date("2026-12-11T16:30:00Z"), openFods: () => new Browser(pages()), notify, config });
    const trade = `<tbody>\n<tr>\n<td>Dec 12, 2026 3:00 PM</td>\n<td>\n<span class="txn-badge txn-trade">Trade</span>\n</td>\n<td>AAA</td>\n<td><strong><span class="team-name-colored">Reno Aces</span></strong></td>\n<td>\nReno Aces traded Clay Holmes to Durham Bulls\n</td>\n</tr>`;
    const next = pages({
      [baseballUrls.activity(L)]: fixture("activity-aaa").replace("<tbody>", trade),
      [baseballUrls.teamControl()]: fixture("team-control").replace("The commissioner hasn't set the 2026 TC salary yet.", "The 2026 TC salary is $780,000."),
      [baseballUrls.roster(GW)]: fixture("roster-gwinnett").replace(/(Pedro Pages[\s\S]*?<td>\n)TC \n/, "$1$780,000\n"),
    });
    const b = new Browser(next);
    const r = await runBaseballDesk(db, { now: new Date("2026-12-12T16:30:00Z"), openFods: () => b, notify, config });
    expect(b.asked.filter((u) => u.includes("/baseball/roster/"))).toHaveLength(1); // a Saturday: Gwinnett's only
    expect(r.desk!.matters).toEqual([
      "Your roster: Pedro Pages's contract: 2027 TC → $780K",
      "Trade: Reno Aces traded Clay Holmes to Durham Bulls",
      "Team control on FODS: The 2026 TC salary is $780,000. Non-tenders still work.",
    ]);
    expect(pushes.at(-1)!.title).toBe("Gwinnett Stripers desk, Sat, Dec 12");
    const quiet = await runBaseballDesk(db, { now: new Date("2026-12-13T16:30:00Z"), openFods: () => new Browser(next), notify, config });
    expect(quiet.desk!.matters).toEqual([]);
    expect(quiet.pushed).toBe(false);
    expect(pushes).toHaveLength(2);
    await close();
  });

  it("a sign-in stop is one exception and one push, closed by the next good read", async () => {
    const { db, close, pushes, notify } = await setup();
    // FODS's sign-in hold is filed under the Hawks, as the reads' own.
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const stopped = new Browser(pages());
    stopped.get = async (url: string) => {
      throw new LoginRequiredError(url);
    };
    const fail = async () => {
      try {
        await runBaseballDesk(db, { now: new Date("2026-12-11T16:30:00Z"), openFods: () => stopped, notify, config });
        throw new Error("expected a stop");
      } catch (e) {
        return baseballDeskFailed(db, e, { notify });
      }
    };
    expect((await fail()).raised).toBe(true);
    expect((await fail()).raised).toBe(false);
    expect(pushes.map((p) => p.title)).toEqual(["Baseball desk: the FODS read stopped"]);
    expect(pushes[0]!.body).toContain("the stored FODS login");
    // It opens FODS's sign-in hold too (audit BUG-027), and the push no longer says nothing else is affected.
    expect(pushes[0]!.body).toMatch(/Gwinnett's bids, raises and watch passes use the last good desk read/);
    expect(pushes[0]!.body).not.toMatch(/Nothing else is affected/);
    expect(await db.select().from(exceptions).where(and(eq(exceptions.kind, "fods-login-required"), eq(exceptions.status, "open")))).toHaveLength(1);
    expect(await db.select().from(snapshots).where(isNull(snapshots.leagueId))).toEqual([]);
    await runBaseballDesk(db, { now: new Date("2026-12-12T16:30:00Z"), openFods: () => new Browser(pages()), notify, config, rosters: false });
    const open = await db.select().from(exceptions).where(and(eq(exceptions.kind, BASEBALL_DESK_EXCEPTION), eq(exceptions.status, "open")));
    expect(open).toEqual([]);
    // FODS let the desk in: the hold the stop opened closes with it.
    expect(await db.select().from(exceptions).where(and(eq(exceptions.kind, "fods-login-required"), eq(exceptions.status, "open")))).toEqual([]);
    await close();
  });

  it("is started only while no read of today is stored, from its hour, for four hours at most (audit B-01, R-12)", async () => {
    const { db, close, notify } = await setup();
    const at = (iso: string) => deskStartIfDue(db, new Date(iso), config);
    expect(await at("2026-12-11T15:30:00Z")).toBeUndefined(); // 7:30 AM PST: before its hour
    expect(await at("2026-12-11T16:05:00Z")).toBe("baseball-desk-2026-12-11-h8"); // 8:05 AM PST
    // The morning's read failed (nothing stored): each later hourly run tries again, with its own key, until 11 AM.
    expect(await at("2026-12-11T17:05:00Z")).toBe("baseball-desk-2026-12-11-h9");
    expect(await at("2026-12-11T19:05:00Z")).toBe("baseball-desk-2026-12-11-h11");
    expect(await at("2026-12-11T20:05:00Z")).toBeUndefined(); // noon: left until tomorrow
    // Once today's read is stored, no later hour starts it again; the next morning does.
    await runBaseballDesk(db, { now: new Date("2026-12-11T17:10:00Z"), openFods: () => new Browser(pages()), notify, config });
    expect(await at("2026-12-11T18:05:00Z")).toBeUndefined();
    expect(await at("2026-12-12T16:05:00Z")).toBe("baseball-desk-2026-12-12-h8");
    await close();
  });

  it("a read whose roster page failed is stored, says so, and counts as failed for the morning's retries (audit R-02)", async () => {
    const { db, close, notify } = await setup();
    const at = (iso: string) => deskStartIfDue(db, new Date(iso), config);
    // 8 AM PST: FODS answers the roster with a page that is not a roster (the rest reads).
    const broken = () => new Browser(pages({ [baseballUrls.roster(GW)]: "<html><body><main><h2>Something went wrong</h2><p>Please try again.</p></main></body></html>" }));
    const first = await runBaseballDesk(db, { now: new Date("2026-12-11T16:10:00Z"), openFods: broken, notify, config });
    expect(first.note).toMatch(/^Gwinnett's roster page was not read \(tried again within the morning's retry hours\); /);
    const [stored] = await latest<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND);
    expect(stored!.payload.myTeam).toBeUndefined();
    expect(stored!.payload.missed.map((m) => m.page)).toContain("my roster");
    // Not the day's read: the next hour starts the desk again, and that run opens FODS.
    expect(await at("2026-12-11T17:05:00Z")).toBe("baseball-desk-2026-12-11-h9");
    let opened = 0;
    const second = await runBaseballDesk(db, { now: new Date("2026-12-11T17:10:00Z"), openFods: () => (opened++, new Browser(pages())), notify, config });
    expect(opened).toBe(1);
    expect(second.skipped).toBeUndefined();
    expect(second.note).not.toMatch(/roster page was not read/);
    // With the roster in, the day is read.
    expect(await at("2026-12-11T18:05:00Z")).toBeUndefined();
    await close();
  });

  it("a second start the same Pacific day opens nothing on FODS, unless it is forced or the rosters are asked (audit B-01)", async () => {
    const { db, close, notify, pushes } = await setup();
    await runBaseballDesk(db, { now: new Date("2026-12-11T16:30:00Z"), openFods: () => new Browser(pages()), notify, config });
    const reads = async () => (await latest(db, "baseball-desk-read")).length;
    expect(await reads()).toBe(1);
    const sent = pushes.length;
    let opened = 0;
    const open = () => (opened++, new Browser(pages()));
    const second = await runBaseballDesk(db, { now: new Date("2026-12-11T19:00:00Z"), openFods: open, notify, config });
    expect(second).toMatchObject({ skipped: true, pushed: false });
    expect(second.note).toContain("already read today");
    expect(opened).toBe(0);
    expect(await reads()).toBe(1);
    expect(pushes).toHaveLength(sent);
    await runBaseballDesk(db, { now: new Date("2026-12-11T19:30:00Z"), openFods: open, notify, config, force: true });
    expect(opened).toBe(1);
    expect(await reads()).toBe(2);
    await runBaseballDesk(db, { now: new Date("2026-12-11T20:00:00Z"), openFods: open, notify, config, rosters: true });
    expect(opened).toBe(2);
    await close();
  });

  it("keeps a team whose roster page failed from the last read, with when it was really read", async () => {
    const { db, close, notify } = await setup();
    await runBaseballDesk(db, { now: new Date("2026-12-11T16:30:00Z"), openFods: () => new Browser(pages()), notify, config });
    const noDurham = pages();
    delete noDurham[baseballUrls.roster(DURHAM)];
    const r = await runBaseballDesk(db, { now: new Date("2026-12-13T16:30:00Z"), openFods: () => new Browser(noDurham), notify, config, rosters: true });
    const [rosters] = await latest<{ teams: Array<{ team: string; carriedFrom?: string }>; carried?: Array<{ team: string; from?: string }> }>(db, BASEBALL_LEAGUE_ROSTERS_KIND);
    expect(rosters!.payload.teams.map((t) => t.team).sort()).toEqual(["Durham Bulls", "Gwinnett Stripers"]);
    expect(rosters!.payload.teams.find((t) => t.team === "Durham Bulls")!.carriedFrom).toBe("2026-12-11T16:30:00.000Z");
    expect(rosters!.payload.teams.find((t) => t.team === "Gwinnett Stripers")!.carriedFrom).toBeUndefined();
    expect(rosters!.payload.carried).toEqual([{ teamId: DURHAM, team: "Durham Bulls", from: "2026-12-11T16:30:00.000Z" }]);
    expect(r.note).toContain("1 rosters (Durham Bulls kept from the last read)");
    // Kept again a week later, it keeps the time it was really read.
    expect(carryMissedRosters([], { readAt: "2026-12-13T16:30:00.000Z", teams: [{ ...rosters!.payload.teams[0]!, teamId: DURHAM, carriedFrom: "2026-12-11T16:30:00.000Z" } as never] }, config)[0]!.carriedFrom).toBe("2026-12-11T16:30:00.000Z");
    expect(carryMissedRosters([], undefined, config)).toEqual([]);
    await close();
  });

  it("starts once a Pacific day, from its hour", () => {
    expect(deskStartKey(new Date("2026-12-11T15:30:00Z"), config)).toBeUndefined(); // 7:30 AM PST
    expect(deskStartKey(new Date("2026-12-11T16:05:00Z"), config)).toBe("baseball-desk-2026-12-11"); // 8:05 AM PST
    expect(deskStartKey(new Date("2026-12-12T07:30:00Z"), config)).toBe("baseball-desk-2026-12-11"); // 11:30 PM PST
  });
});
