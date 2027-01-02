/**
 * Gwinnett's offseason autopilot in the worker (Kyle, Dec 11 2026: "Offseason autopilot", each move on FODS only after
 * his Approve; his card "Woodruff: $14.5M, 2027 to 2031"): the morning run reads AAA's market, records each move on his
 * to-do with one push and never twice a day; nothing is sent without the Approve; an approved bid or restructure goes
 * through FODS's own form and is confirmed from the re-read. On PGlite, with FODS's real pages of Dec 10-11 2026
 * (`RecordedBrowser`: nothing reaches FODS).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BASEBALL_BID_URL, BASEBALL_RESTRUCTURE_URL, FODS_ORIGIN, FodsSignInRefusedError, LoginRequiredError, RecordedBrowser, baseballFreeAgentListUrl, baseballFreeAgentsUrl, baseballPendingBidsUrl, baseballPlayerUrl, baseballPageState, parseBaseballRoster } from "@fa/connector-fods";
import { actions, applyDecision, exceptions, leagues, snapshots, transition } from "@fa/db";
import { insertActions, openMemoryDb } from "@fa/db/testing";
import { and, eq } from "drizzle-orm";
import { MOVES_PLAN_KIND, baseballMoveOutcomePush, bidOverCeilingNow, bidPayloadProblem, executeBaseballSubmitted, leagueTeamKeys, ledgerMoves, noBidsBody, offseasonMovesConfig, readOffseasonMarket, runBaseballMoves, startBaseballMovesIfDue, submittedBaseballMoves } from "../src/lib/baseball-moves";

const root = join(import.meta.dirname, "..", "..", "..");
const fx = (f: string) => readFileSync(join(root, "fixtures/baseball/fods", f), "utf8");
const plan = offseasonMovesConfig();
const AAA = plan.fodsLeagueId;
const GWINNETT_ID = plan.team.id;
const WOODRUFF = "78302628-f8b5-48d8-9fce-64e9f8199e8f";
const AROZARENA = "0a0a0a0a-1111-4222-8333-444444444444";
const roster = fx("roster-gwinnett-2026-12-10.html");
const emptyPending = fx("bids-pending-2026-12-10.html");
const teamControl = fx("team-control-2026-12-10.html");
const noFreeAgents = "<html><body><main><h2>Free Agent Search</h2><p>No free agents found matching your criteria.</p></main></body></html>";
const faPage = fx("moves/player-free-agent-2026-12-11.html");
const coleFixture = fx("moves/player-restructure-cole-2026-12-11.html");

/** Arozarena in AAA's pool and on his page (the free agent's real page with his name and id). */
const arozarenaSearch = fx("moves/free-agents-aaa-abad-2026-12-11.html").replace("cf15ef45-d7ed-4a64-8180-4bc499f1abb8", AROZARENA).replace("cf15ef45-d7ed-4a64-8180-4bc499f1abb8", AROZARENA).replace(/Andelzon Abad/g, "Randy Arozarena");
const arozarenaPage = faPage.replace(/cf15ef45-d7ed-4a64-8180-4bc499f1abb8/g, AROZARENA).replace("Andelzon Abad <span class=\"milb-badge\">MiLB</span>", "Randy Arozarena").replace("<title>Andelzon Abad", "<title>Randy Arozarena");
const withGwinnettBid = (html: string, years: number, aav: number, points: number) =>
  html.replace(
    '<div id="game-log-section"',
    `<div class="bid-history-section"><details><summary><strong>Bid History (1 bids)</strong></summary><table><thead><tr><th>Team</th><th>Bid Points</th><th>Years</th><th>AAV</th><th>Date</th></tr></thead><tbody><tr><td><span class="team-name-colored">Gwinnett Stripers</span></td><td>${points.toFixed(2)}</td><td>${years}</td><td>$${aav.toLocaleString("en-US")}</td><td>2027-01-10T18:00:00</td></tr></tbody></table></details></div><div id="game-log-section"`,
  );
/** Woodruff's page: the restructure card on Cole's real page, with Woodruff's name, id and contract. */
const woodruffContract = "<td>$20,000,000</td>\n<td>$29,014,448</td>\n<td>$29,014,448</td>\n<td>$29,014,448</td>\n<td>$29,014,448</td><td>$29,014,448</td><td>--</td>";
const woodruff = coleFixture
  .replace(/e5a0aeb7-8bb3-4016-9043-1f2062b514de/g, WOODRUFF)
  .replace(/Gerrit Cole/g, "Brandon Woodruff")
  .replace("<td>$27,000,000</td>\n<td>$36,000,000</td>\n<td>$36,000,000</td>\n<td>$-18,000,000</td>\n<td>--</td><td>--</td>", woodruffContract)
  .replace(/<option value="2029">2029<\/option>\n<\/select>/g, '<option value="2029">2029</option><option value="2030">2030</option><option value="2031">2031</option>\n</select>');

type Db = Awaited<ReturnType<typeof openMemoryDb>>["db"];
const NOW = new Date("2026-12-11T17:30:00Z"); // 9:30 AM PST
let n = 0;

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "gwinnett", name: "Gwinnett Stripers", sport: "mlb", platform: "fods", settings: { automation: { fa_bid: "recommend", restructure: "recommend" } } as never });
  // The desk's morning read (no league on it): Gwinnett's roster page and the team-control window, as FODS showed them.
  await h.db.insert(snapshots).values({ id: `s${++n}`, leagueId: null, source: "fods", kind: "baseball-desk-read", periodKey: "2026-12-11", fetchedAt: new Date("2026-12-11T16:45:00Z"), sha256: "x", payload: { readAt: "2026-12-11T16:45:00Z", myTeam: parseBaseballRoster(roster), windows: { "team-control": baseballPageState(teamControl) } } as never });
  return h;
}

function market(found: { search?: string; page?: string; list?: string } = {}) {
  // FODS's free-agent list (read once for every target) holds none of them unless a test puts one in.
  const pages: Record<string, string> = { [baseballPendingBidsUrl(AAA)]: emptyPending, [baseballFreeAgentListUrl(AAA)]: found.list ?? noFreeAgents };
  for (const b of plan.bids) pages[baseballFreeAgentsUrl(AAA, b.player)] = noFreeAgents;
  if (found.search) pages[baseballFreeAgentsUrl(AAA, "Randy Arozarena")] = found.search;
  if (found.page) pages[baseballPlayerUrl(AROZARENA)] = found.page;
  const b = new RecordedBrowser(pages);
  return Object.assign(b, { close: async () => undefined });
}

const rows = (db: Db) => db.select().from(actions).where(eq(actions.leagueId, "gwinnett"));

describe("the morning moves run", () => {
  it("today: no target is a free agent yet, so only Woodruff's restructure goes on the to-do, with one Approve push", async () => {
    const { db } = await setup();
    const pushes: Array<{ title: string; mode: string; actionId?: string }> = [];
    const armed: string[] = [];
    const browser = market();
    const r = await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => browser, notify: async (p) => void pushes.push(p), arm: async (id) => void armed.push(id) });
    expect(browser.posts).toEqual([]);
    expect(r.outcome?.bids).toEqual([]);
    const made = await rows(db);
    expect(made.map((a) => [a.type, a.status, (a.payload as { player: string }).player])).toEqual([["restructure", "awaiting_approval", "Brandon Woodruff"]]);
    expect(made[0]!.payload).toMatchObject({ fodsId: WOODRUFF, fromYear: 2027, toYear: 2031, amount: 14_500_000, teamId: GWINNETT_ID });
    expect(pushes).toEqual([expect.objectContaining({ mode: "approve", actionId: made[0]!.id, title: "Gwinnett: restructure Brandon Woodruff, $14.50M from 2027 to 2031" })]);
    expect(armed).toEqual([made[0]!.id]);
    expect(r.outcome?.tenders.open).toBe(false);
    // Once a morning: the second start finds today's plan and does nothing.
    const again = await runBaseballMoves(db, { watchConfig: null, now: new Date(NOW.getTime() + 3_600_000), openFods: () => market(), notify: async (p) => void pushes.push(p) });
    expect(again.skipped).toMatch(/done/);
    expect(pushes).toHaveLength(1);
  });

  it("free agency open: a bid at the plan's price, a summary push for the two moves", async () => {
    const { db } = await setup();
    const pushes: Array<{ title: string; mode: string }> = [];
    await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => market({ search: arozarenaSearch, page: arozarenaPage }), notify: async (p) => void pushes.push(p) });
    const bid = (await rows(db)).find((a) => a.type === "fa_bid")!;
    expect(bid.status).toBe("awaiting_approval");
    expect(bid.payload).toEqual({ player: "Randy Arozarena", fodsId: AROZARENA, years: 5, aav: 18_270_000, points: 109.62, maxAav: 18_860_000, source: "offseason" });
    expect(pushes).toEqual([expect.objectContaining({ mode: "info", title: "Gwinnett: 2 offseason moves for your Approve" })]);
  });

  it("pushes the tender list once FODS shows the TC salary (the Dec 12 2026 listing before it spent the old id), and reminds once before the deadline", async () => {
    const { db } = await setup();
    // FODS's Team Control page as the desk read it Jan 1 2027: the 2027 TC salary set and his TC players in its table.
    const rows = ["DL Hall", "Landen Roupp", "Nick Sogard", "Nasim Nunez", "Nick Loftin", "Eric Wagaman"].map((n, i) => `<tr><td><a href="/baseball/player/00000000-0000-4000-8000-00000000000${i}">${n}</a></td><td>RP</td><td></td></tr>`).join("");
    const open = teamControl
      .replace("<span>The commissioner hasn't set the 2026 TC salary yet.</span> Non-tenders still work.", "2027 TC salary: $780,000")
      .replace("No TC players on your team.", `Gwinnett Stripers · 6 <table><thead><tr><th>Player</th><th>Pos</th><th></th></tr></thead><tbody>${rows}</tbody></table>`);
    expect(open).not.toBe(teamControl);
    const calendars = [{ year: 2027, dates: [{ date: "Tue, Jan 12", event: "Non-Tender Deadline for Team Control", when: "in 11 days" }] }];
    const desk = async (iso: string) => {
      await db.insert(snapshots).values({ id: `s${++n}`, leagueId: null, source: "fods", kind: "baseball-desk-read", periodKey: iso.slice(0, 10), fetchedAt: new Date(iso), sha256: iso, payload: { readAt: iso, myTeam: parseBaseballRoster(roster), windows: { "team-control": baseballPageState(open) }, calendars } as never });
    };
    // The old id, spent on Dec 12 2026: it no longer keeps the real opening quiet.
    await db.insert(snapshots).values({ id: `s${++n}`, leagueId: "gwinnett", source: "worker", kind: "baseball-moves-pushed", periodKey: "2026-12-12", fetchedAt: new Date("2026-12-12T17:01:00Z"), sha256: "old", payload: { ids: ["tenders:2027"] } as never });
    const pushes: Array<{ title: string; body: string }> = [];
    const run = async (iso: string) => {
      await desk(iso);
      await runBaseballMoves(db, { watchConfig: null, now: new Date(new Date(iso).getTime() + 15 * 60_000), openFods: () => market(), notify: async (p) => void pushes.push(p), force: true });
    };
    const tenderPushes = () => pushes.filter((p) => /tender/.test(p.title));
    await run("2027-01-02T16:45:00Z");
    expect(tenderPushes().map((p) => p.title)).toEqual(["Gwinnett: tenders are open on FODS (TC salary $780,000), deadline Tue Jan 12"]);
    expect(tenderPushes()[0]!.body).toMatch(/^Tender \(5\): DL Hall, Landen Roupp, Nick Sogard, Nasim Nunez, Nick Loftin\nNon-tender \(1\): Eric Wagaman\n/);
    await run("2027-01-03T16:45:00Z");
    expect(tenderPushes()).toHaveLength(1);
    // Three days before the deadline, FODS still lists them: one reminder, then quiet.
    await run("2027-01-09T16:45:00Z");
    expect(tenderPushes().map((p) => p.title)).toEqual(["Gwinnett: tenders are open on FODS (TC salary $780,000), deadline Tue Jan 12", "Gwinnett: 6 tender calls still open on FODS, deadline Tue Jan 12"]);
    await run("2027-01-10T16:45:00Z");
    expect(tenderPushes()).toHaveLength(2);
  });

  it("says nothing of tenders while FODS lists his players before the TC salary is set", async () => {
    const { db } = await setup();
    const listed = teamControl.replace("No TC players on your team.", "DL Hall TC Landen Roupp TC Nick Sogard TC");
    await db.insert(snapshots).values({ id: `s${++n}`, leagueId: null, source: "fods", kind: "baseball-desk-read", periodKey: "2026-12-11", fetchedAt: new Date("2026-12-11T17:00:00Z"), sha256: "z", payload: { readAt: "2026-12-11T17:00:00Z", myTeam: parseBaseballRoster(roster), windows: { "team-control": baseballPageState(listed) } } as never });
    const pushes: Array<{ title: string; body: string }> = [];
    const r = await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => market(), notify: async (p) => void pushes.push(p) });
    expect(r.outcome?.tenders).toMatchObject({ open: false, listed: true });
    expect(pushes.filter((p) => /tender/.test(p.title))).toEqual([]);
  });

  it("is started by the executor's pass only once today's desk read is in and today's run is not", async () => {
    const { db } = await setup();
    const keys: string[] = [];
    expect(await startBaseballMovesIfDue(db, new Date("2026-12-12T17:00:00Z"), async (k) => void keys.push(k))).toBeUndefined();
    expect(await startBaseballMovesIfDue(db, NOW, async (k) => void keys.push(k))).toBe("baseball-moves-2026-12-11");
    await db.insert(snapshots).values({ id: `s${++n}`, leagueId: "gwinnett", source: "worker", kind: MOVES_PLAN_KIND, periodKey: "2026-12-11", fetchedAt: NOW, sha256: "y", payload: {} as never });
    expect(await startBaseballMovesIfDue(db, NOW, async (k) => void keys.push(k))).toBeUndefined();
    expect(keys).toEqual(["baseball-moves-2026-12-11"]);
  });

  it("a FODS sign-in stop opens the hold, says so once a day, and the run starts again once the hold clears (audit BUG-027)", async () => {
    const { db } = await setup();
    // FODS's sign-in hold is filed under the Hawks, as the reads' own.
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const pushes: Array<{ title: string; body: string }> = [];
    const notify = async (p: { title: string; body: string }) => void pushes.push(p);
    const refused = () => {
      throw new FodsSignInRefusedError("the form came back");
    };
    const r = await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: refused, notify });
    expect(r).toMatchObject({ signIn: true, recorded: [], pushed: 1 });
    expect(r.skipped).toMatch(/^FODS asked for a sign-in, so the moves run read nothing/);
    expect(pushes.map((p) => p.title)).toEqual(["Gwinnett: no bids planned yet today"]);
    expect(pushes[0]!.body).toMatch(/Gwinnett's offseason moves .* could not be read: FODS asked for a sign-in/);
    expect(pushes[0]!.body).toMatch(/The run starts again by itself once the sign-in is cleared/);
    const holds = await db.select().from(exceptions).where(and(eq(exceptions.kind, "fods-login-required"), eq(exceptions.status, "open")));
    expect(holds).toHaveLength(1);
    // No plan was saved, so the day is not done; the executor's passes wait while the hold is open.
    const keys: string[] = [];
    const start = async (k: string) => void keys.push(k);
    expect(await startBaseballMovesIfDue(db, new Date(NOW.getTime() + 15 * 60_000), start)).toBeUndefined();
    // A second run the same day that meets a sign-in page in the middle of its reads: no second push.
    const page = market();
    page.get = async (url: string) => {
      throw new LoginRequiredError(url);
    };
    expect(await runBaseballMoves(db, { watchConfig: null, now: new Date(NOW.getTime() + 30 * 60_000), openFods: () => page, notify })).toMatchObject({ signIn: true, pushed: 0 });
    expect(pushes).toHaveLength(1);
    // Kyle clears the hold: the next pass starts the run under a key of its own (the day's key already ran).
    await db.update(exceptions).set({ status: "resolved" }).where(eq(exceptions.kind, "fods-login-required"));
    expect(await startBaseballMovesIfDue(db, new Date(NOW.getTime() + 45 * 60_000), start)).toBe("baseball-moves-2026-12-11-s2");
  });

  it("from 11 AM PT starts on yesterday's desk read when today's is missing, and says so (audit R-12)", async () => {
    const { db } = await setup();
    const keys: string[] = [];
    const start = async (k: string) => void keys.push(k);
    // Dec 12, no read of the day: nothing at 10:30 AM PST; at 11:00 the run starts on the read of Dec 11 (26 hours old).
    expect(await startBaseballMovesIfDue(db, new Date("2026-12-12T18:30:00Z"), start)).toBeUndefined();
    expect(await startBaseballMovesIfDue(db, new Date("2026-12-12T19:00:00Z"), start)).toBe("baseball-moves-2026-12-12-nodesk");
    // With no read inside the run's 30-hour limit the run still starts from 11, so it can say once why nothing is planned
    // (audit R-02).
    expect(await startBaseballMovesIfDue(db, new Date("2026-12-13T19:00:00Z"), start)).toBe("baseball-moves-2026-12-13-nodesk");
    const warned: string[] = [];
    const r = await runBaseballMoves(db, { watchConfig: null, now: new Date("2026-12-12T19:00:00Z"), openFods: () => market(), notify: async () => undefined, warn: (m) => void warned.push(m) });
    expect(r.recorded).toHaveLength(1);
    expect(warned).toContain("baseball moves: today's desk read is missing: this run used the read of 2026-12-11");
    const plans = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, "gwinnett"), eq(snapshots.kind, MOVES_PLAN_KIND)));
    expect(plans.every((p) => (p.payload as { deskNote?: string }).deskNote === "today's desk read is missing: this run used the read of 2026-12-11")).toBe(true);
  });

  it("a start without today's desk read that stops leaves the day's key for the read that comes in later (Dec 27 2026)", async () => {
    const { db } = await setup();
    const keys: string[] = [];
    const start = async (k: string) => void keys.push(k);
    // Dec 13, 11 AM PST: no read inside the run's 30 hours (FODS's sign-in hold): the run starts, says no bid is planned, saves no plan.
    expect(await startBaseballMovesIfDue(db, new Date("2026-12-13T19:00:00Z"), start)).toBe("baseball-moves-2026-12-13-nodesk");
    const r = await runBaseballMoves(db, { watchConfig: null, now: new Date("2026-12-13T19:00:00Z"), openFods: () => market(), notify: async () => undefined });
    expect(r.noRoster).toBe(true);
    expect(await db.select().from(snapshots).where(and(eq(snapshots.leagueId, "gwinnett"), eq(snapshots.kind, MOVES_PLAN_KIND)))).toEqual([]);
    // The hold cleared, the desk reads at 11:43 AM: the next pass starts the day's run under the day's own key.
    await db.insert(snapshots).values({ id: `s${++n}`, leagueId: null, source: "fods", kind: "baseball-desk-read", periodKey: "2026-12-13", fetchedAt: new Date("2026-12-13T19:43:00Z"), sha256: "late", payload: { readAt: "2026-12-13T19:43:00Z", myTeam: parseBaseballRoster(roster), windows: { "team-control": baseballPageState(teamControl) } } as never });
    expect(await startBaseballMovesIfDue(db, new Date("2026-12-13T20:00:00Z"), start)).toBe("baseball-moves-2026-12-13");
    expect(keys).toEqual(["baseball-moves-2026-12-13-nodesk", "baseball-moves-2026-12-13"]);
  });

  it("a newer desk read without Gwinnett's roster does not hide the earlier one that has it (audit R-02)", async () => {
    const { db } = await setup();
    const keys: string[] = [];
    const start = async (k: string) => void keys.push(k);
    // Dec 12: the desk's read is stored, but its roster page failed (the log and windows read).
    await db.insert(snapshots).values({ id: `s${++n}`, leagueId: null, source: "fods", kind: "baseball-desk-read", periodKey: "2026-12-12", fetchedAt: new Date("2026-12-12T16:10:00Z"), sha256: "nr", payload: { readAt: "2026-12-12T16:10:00Z", missed: [{ page: "my roster", error: "timeout" }], windows: { "team-control": baseballPageState(teamControl) } } as never });
    // Not today's read for the moves: nothing before 11 AM PST (the desk tries the roster again until then).
    expect(await startBaseballMovesIfDue(db, new Date("2026-12-12T17:30:00Z"), start)).toBeUndefined();
    expect(await startBaseballMovesIfDue(db, new Date("2026-12-12T19:00:00Z"), start)).toBe("baseball-moves-2026-12-12-nodesk");
    const warned: string[] = [];
    const r = await runBaseballMoves(db, { watchConfig: null, now: new Date("2026-12-12T19:00:00Z"), openFods: () => market(), notify: async () => undefined, warn: (m) => void warned.push(m) });
    expect(r.noRoster).toBeUndefined();
    expect(r.recorded).toHaveLength(1);
    expect(warned).toContain("baseball moves: today's desk read did not have Gwinnett's roster page: this run used the read of 2026-12-11");
    // An approved bid is checked against the read that has the payroll, not failed for the newer one without it.
    expect(await bidOverCeilingNow(db, plan, { player: "Randy Arozarena", aav: 18_270_000 }, new Date("2026-12-12T19:00:00Z"))).toBeUndefined();
  });

  it("with no desk read of Gwinnett's roster and payroll in 30 hours, says once that no bid is planned today (audit R-02)", async () => {
    const { db } = await setup();
    await db.delete(snapshots).where(eq(snapshots.kind, "baseball-desk-read"));
    // Today's read has a roster with no payroll figure for the season (its money table did not read): not usable.
    const noPayroll = { ...parseBaseballRoster(roster), financials: {} };
    await db.insert(snapshots).values({ id: `s${++n}`, leagueId: null, source: "fods", kind: "baseball-desk-read", periodKey: "2026-12-11", fetchedAt: new Date("2026-12-11T16:10:00Z"), sha256: "np", payload: { readAt: "2026-12-11T16:10:00Z", myTeam: noPayroll } as never });
    const pushes: Array<{ title: string; body: string; mode: string }> = [];
    let opened = 0;
    const r = await runBaseballMoves(db, { watchConfig: null, now: new Date("2026-12-11T19:00:00Z"), openFods: () => (opened++, market()), notify: async (p) => void pushes.push(p) });
    expect(r).toMatchObject({ noRoster: true, recorded: [], pushed: 1, skipped: "no desk read of the last 30 hours has Gwinnett's roster page with its 2027 payroll" });
    expect(opened).toBe(0);
    expect(pushes).toEqual([{ title: "Gwinnett: no bids planned yet today", mode: "info", body: expect.stringMatching(/^No desk read of the last 30 hours has Gwinnett's roster page with its 2027 payroll \(the desk's morning read of FODS missed it\), so no bid, raise or restructure is planned yet/) }]);
    // A desk read later today still starts the day's run (audit BUG-031): never "tomorrow" alone.
    expect(pushes[0]!.body).toMatch(/If the desk's read comes in later today \(its last try is in the 11 AM hour PT\), the moves run then; if not, the desk reads FODS again tomorrow morning\.$/);
    expect(pushes[0]!.body).not.toMatch(/sign-in/);
    // An open FODS sign-in hold is named, with how to clear it.
    const held = noBidsBody("no desk read of the last 30 hours has Gwinnett's roster page with its 2027 payroll", new Date("2026-12-25T01:07:00Z"));
    expect(held).toMatch(/\(FODS's sign-in has been on hold since Thu, Dec 24, 5:07 PM PT, so the desk could not read it\)/);
    expect(held).toMatch(/Resolve the open "FODS needs a sign-in" exception on the site's Exceptions page and the desk's next try signs in again\./);
    expect(await rows(db)).toEqual([]);
    expect(await db.select().from(snapshots).where(eq(snapshots.kind, MOVES_PLAN_KIND))).toEqual([]);
  });

  it("a pass that stops part way is not the day's run: the next pass finishes it and pushes each row once (audit B-19)", async () => {
    const { db } = await setup();
    const pushes: Array<{ title: string; mode: string }> = [];
    const notify = async (p: { title: string; mode: string }) => void pushes.push(p);
    const open = () => market({ search: arozarenaSearch, page: arozarenaPage });
    const keys: string[] = [];
    const start = async (k: string) => void keys.push(k);
    // The first pass records the bid, then dies before the restructure and the push.
    await expect(runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: open, notify, arm: async () => Promise.reject(new Error("the database connection dropped")) })).rejects.toThrow(/connection dropped/);
    expect((await rows(db)).map((a) => [a.type, a.status])).toEqual([["fa_bid", "awaiting_approval"]]);
    expect(pushes).toEqual([]);
    // Not done: the executor's pass starts it again under its own key, and the second pass finishes the day.
    expect(await startBaseballMovesIfDue(db, NOW, start)).toBe("baseball-moves-2026-12-11-r1");
    const armed: string[] = [];
    const second = await runBaseballMoves(db, { watchConfig: null, now: new Date(NOW.getTime() + 900_000), openFods: open, notify, arm: async (id) => void armed.push(id) });
    expect(second.skipped).toBeUndefined();
    const made = await rows(db);
    expect(made.map((a) => [a.type, a.status]).sort()).toEqual([["fa_bid", "awaiting_approval"], ["restructure", "awaiting_approval"]]);
    expect([...armed].sort()).toEqual(made.map((a) => a.id).sort());
    expect(pushes).toEqual([expect.objectContaining({ mode: "info", title: "Gwinnett: 2 offseason moves for your Approve" })]);
    // Done now: nothing more starts, and a forced third pass pushes neither row again.
    expect(await startBaseballMovesIfDue(db, new Date(NOW.getTime() + 1_800_000), start)).toBeUndefined();
    expect((await runBaseballMoves(db, { watchConfig: null, now: new Date(NOW.getTime() + 1_800_000), openFods: open, notify })).skipped).toMatch(/done/);
    await runBaseballMoves(db, { watchConfig: null, now: new Date(NOW.getTime() + 2_700_000), openFods: open, notify, force: true });
    expect(pushes).toHaveLength(1);
    expect(await rows(db)).toHaveLength(2);
  });

  it("an ask Kyle never tapped is expired by the sweep and asked again only after two days (audit B-02)", async () => {
    const { db } = await setup();
    const open = () => market({ search: arozarenaSearch, page: arozarenaPage });
    const deskRead = (iso: string) => db.insert(snapshots).values({ id: `s${++n}`, leagueId: null, source: "fods", kind: "baseball-desk-read", periodKey: iso.slice(0, 10), fetchedAt: new Date(iso), sha256: iso, payload: { readAt: iso, myTeam: parseBaseballRoster(roster), windows: { "team-control": baseballPageState(teamControl) } } as never });
    const run = (iso: string) => runBaseballMoves(db, { watchConfig: null, now: new Date(iso), openFods: open, notify: async () => undefined });
    const first = await run(NOW.toISOString());
    expect(first.recorded).toHaveLength(2);
    // Dec 12, inside the 30 hours: both still wait, and the plan holds the bid's money.
    await deskRead("2026-12-12T16:45:00Z");
    const waiting = await run("2026-12-12T17:30:00Z");
    expect(waiting.recorded).toEqual([]);
    expect(waiting.outcome?.waiting.find((w) => w.player === "Randy Arozarena")).toMatchObject({ holds: 18_270_000 });
    expect((await rows(db)).map((a) => a.status)).toEqual(["awaiting_approval", "awaiting_approval"]);
    // Dec 14: the 30 hours ran out on Dec 12, 3:30 PM PST. The run's sweep closes both rows, and for two days from
    // the lapse nothing is asked again.
    await deskRead("2026-12-14T16:45:00Z");
    const quiet = await run("2026-12-14T17:30:00Z");
    expect(quiet.recorded).toEqual([]);
    expect((await rows(db)).map((a) => a.status)).toEqual(["expired", "expired"]);
    expect(quiet.outcome?.waiting.filter((w) => /lapsed without your tap/.test(w.why)).map((w) => w.player)).toEqual(["Randy Arozarena", "Brandon Woodruff (restructure)"]);
    // Dec 15, two days after the lapse: both are asked again, as new rows.
    await deskRead("2026-12-15T16:45:00Z");
    const again = await run("2026-12-15T17:30:00Z");
    expect(again.recorded).toHaveLength(2);
    expect((await rows(db)).map((a) => a.status).sort()).toEqual(["awaiting_approval", "awaiting_approval", "expired", "expired"]);
  });

  it("Kyle's Reject is \"not at this price\": he is read again, not asked again at that price, and asked at a new one (Dec 24 2026, audit U-07)", async () => {
    const { db } = await setup();
    const deskRead = (iso: string) => db.insert(snapshots).values({ id: `s${++n}`, leagueId: null, source: "fods", kind: "baseball-desk-read", periodKey: iso.slice(0, 10), fetchedAt: new Date(iso), sha256: iso, payload: { readAt: iso, myTeam: parseBaseballRoster(roster), windows: { "team-control": baseballPageState(teamControl) } } as never });
    const run = (iso: string, page = arozarenaPage) => runBaseballMoves(db, { watchConfig: null, now: new Date(iso), openFods: () => market({ search: arozarenaSearch, page }), notify: async () => undefined });
    await run(NOW.toISOString());
    const bid = (await rows(db)).find((a) => a.type === "fa_bid")!;
    expect(bid.explanation).toMatchObject({ text: expect.stringContaining("Reject means not at this price: he stays on the list, and you are asked again only if the price changes.") });
    await applyDecision(db, { actionIds: [bid.id], decision: "reject", actor: "kyle:site" });
    // Next morning: his page is read again (he is found, with no bid on him), and the same 5y $18.27M is not asked.
    await deskRead("2026-12-12T16:45:00Z");
    const same = await run("2026-12-12T17:30:00Z");
    expect(same.outcome?.bids).toEqual([]);
    expect(same.outcome?.waiting.find((w) => w.player === "Randy Arozarena")).toMatchObject({ why: expect.stringMatching(/^you turned down 5y \$18\.27M \(.+ PT\): asked again only if the price changes$/), holds: 18_270_000 });
    // Another team bid 110 points since: a point over it is 5y $18.50M, a new price, so he is asked again.
    await deskRead("2026-12-13T16:45:00Z");
    const rival = withGwinnettBid(arozarenaPage, 5, 18_330_000, 110).replace('<span class="team-name-colored">Gwinnett Stripers</span>', '<span class="team-name-colored">Durham Bulls</span>');
    const raised = await run("2026-12-13T17:30:00Z", rival);
    expect(raised.outcome?.bids.map((b) => [b.player, b.years, b.aav, b.points])).toEqual([["Randy Arozarena", 5, 18_500_000, 111]]);
    expect((await rows(db)).filter((a) => a.type === "fa_bid").map((a) => a.status).sort()).toEqual(["awaiting_approval", "cancelled"]);
  });

  it("the run closes lapsed asks before it plans, and reads one not yet swept as lapsed, never as waiting (audit B-02)", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => market(), notify: async () => undefined });
    expect((await rows(db)).map((a) => a.status)).toEqual(["awaiting_approval"]);
    // Unswept, two days on: the ledger's read already says expired, dated at the lapse.
    const later = new Date("2026-12-13T17:30:00Z");
    expect((await ledgerMoves(db, later)).restructures).toEqual([{ status: "expired", player: "Brandon Woodruff", updatedAt: new Date(NOW.getTime() + 30 * 3_600_000) }]);
    const over = { ...offseasonMovesConfig(), activeUntil: "2026-12-10" };
    await runBaseballMoves(db, { watchConfig: null, now: later, plan: over, openFods: () => market(), notify: async () => undefined });
    expect((await rows(db)).map((a) => a.status)).toEqual(["expired"]);
  });

  it("a target gone from the pool and the pending bids has his page opened: the team on it is the signing (audit D-05)", async () => {
    const withId = { ...plan, bids: plan.bids.map((b) => (b.player === "Randy Arozarena" ? { ...b, fodsId: AROZARENA } : b)) };
    const signedBy = (team: string) => arozarenaPage.replace("<p><strong>Status:</strong> Available</p>", `<p><strong>Status:</strong> Active (26-Man)</p>\n<p><strong>Fantasy Team:</strong> ${team}</p>`);
    const read = (page: string, teams?: Set<string>) => readOffseasonMarket(market({ page }), withId, { pending: [], ...(teams ? { teams } : {}) });
    const lost = (await read(signedBy("Durham Bulls"))).find((m) => m.player === "Randy Arozarena");
    expect(lost).toEqual({ player: "Randy Arozarena", found: false, fodsId: AROZARENA, fantasyTeam: "Durham Bulls" });
    const won = (await read(signedBy("Gwinnett Stripers"))).find((m) => m.player === "Randy Arozarena");
    expect(won).toMatchObject({ found: false, fantasyTeam: "Gwinnett Stripers" });
    // Still a free agent somewhere FODS's search missed, or not one yet: no team on his page, nothing concluded.
    expect((await read(arozarenaPage)).find((m) => m.player === "Randy Arozarena")).toEqual({ player: "Randy Arozarena", found: false });
    // A team that is not in this league is never taken for a signing.
    const keys = leagueTeamKeys();
    expect(keys?.has("durhambulls")).toBe(true);
    expect((await read(signedBy("Houston Astros"), keys)).find((m) => m.player === "Randy Arozarena")).toMatchObject({ found: false, readError: "his page shows Houston Astros, not a team of this league" });
    // A target with no id in the plan opens nothing more than the search (his page here would say Durham).
    const noId = await readOffseasonMarket(market({ page: signedBy("Durham Bulls") }), plan, { pending: [] });
    expect(noId.find((m) => m.player === "Randy Arozarena")).toEqual({ player: "Randy Arozarena", found: false });
  });

  it("stops after the plan's last offseason day (the season's first pitch)", async () => {
    const { db } = await setup();
    expect(offseasonMovesConfig().activeUntil).toBe("2027-03-23");
    const over = { ...offseasonMovesConfig(), activeUntil: "2026-12-10" };
    const keys: string[] = [];
    expect(await startBaseballMovesIfDue(db, NOW, async (k) => void keys.push(k), () => over)).toBeUndefined();
    let opened = 0;
    const r = await runBaseballMoves(db, { watchConfig: null, now: NOW, plan: over, openFods: () => (opened++, market()), notify: async () => undefined });
    expect(r.skipped).toMatch(/offseason is over/);
    expect(keys).toEqual([]);
    expect(opened).toBe(0);
    expect(await rows(db)).toEqual([]);
  });
});

describe("the executor", () => {
  async function approved(db: Db) {
    const due = await rows(db);
    for (const a of due) await transition(db, { actionId: a.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site", note: "Approve" });
  }

  it("sends nothing without Kyle's Approve", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => market({ search: arozarenaSearch, page: arozarenaPage }), notify: async () => undefined });
    expect(await submittedBaseballMoves(db)).toEqual([]);
    let opened = false;
    expect(await executeBaseballSubmitted(db, { browser: () => ((opened = true), market()), now: NOW })).toEqual([]);
    expect(opened).toBe(false);
  });

  it("places an approved bid from his page and confirms it from the Bid History", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => market({ search: arozarenaSearch, page: arozarenaPage }), notify: async () => undefined });
    await approved(db);
    const fods = new RecordedBrowser(
      {
        [baseballFreeAgentsUrl(AAA, "Randy Arozarena")]: arozarenaSearch,
        [baseballPendingBidsUrl(AAA)]: emptyPending,
        [baseballPlayerUrl(AROZARENA)]: arozarenaPage,
        [`${FODS_ORIGIN}/baseball/roster/${GWINNETT_ID}`]: roster,
        [baseballPlayerUrl(WOODRUFF)]: woodruff,
      },
      (url, _body, p) => {
        if (url === BASEBALL_BID_URL) p.set(baseballPlayerUrl(AROZARENA), withGwinnettBid(arozarenaPage, 5, 18_270_000, 109.62));
        if (url === BASEBALL_RESTRUCTURE_URL) {
          p.set(baseballPlayerUrl(WOODRUFF), woodruff.replace("<td>$29,014,448</td>\n<td>$29,014,448</td>\n<td>$29,014,448</td>\n<td>$29,014,448</td><td>$29,014,448</td>", "<td>$14,514,448</td>\n<td>$29,014,448</td>\n<td>$29,014,448</td>\n<td>$29,014,448</td><td>$43,514,448</td>"));
          return JSON.stringify({ message: "Restructure processed" });
        }
      },
    );
    const results = await executeBaseballSubmitted(db, { browser: () => fods, now: NOW });
    expect(fods.posts.map((p) => p.url).sort()).toEqual([BASEBALL_BID_URL, BASEBALL_RESTRUCTURE_URL].sort());
    expect(results.map((r) => [r.type, r.outcome, r.posted])).toEqual(expect.arrayContaining([["fa_bid", "confirmed", true], ["restructure", "confirmed", true]]));
    const settled = await rows(db);
    expect(settled.every((a) => a.status === "confirmed")).toBe(true);
    expect(settled.find((a) => a.type === "fa_bid")!.platformRef).toMatch(/^fods:bid:0a0a0a0a-1111-4222-8333-444444444444:109\.62 @ /);
  });

  it("reads FODS's free-agent list once for every target and searches by name only for the ones not on it (Dec 24 2026)", async () => {
    const withId = { ...plan, bids: plan.bids.map((b) => (b.player === "Randy Arozarena" ? { ...b, fodsId: AROZARENA } : b)) };
    // The list's first page has him (the name search for him would find no one); its second page does not read.
    const fods = market({ list: arozarenaSearch, page: arozarenaPage });
    const got: string[] = [];
    const get = fods.get.bind(fods);
    fods.get = (u: string) => (got.push(u), get(u));
    const warned: string[] = [];
    const read = await readOffseasonMarket(fods, withId, { pending: [], listMissed: (e) => void warned.push(e) });
    expect(read.find((m) => m.player === "Randy Arozarena")).toMatchObject({ found: true, fodsId: AROZARENA });
    expect(got.filter((u) => u === baseballFreeAgentListUrl(AAA))).toHaveLength(1);
    expect(got).not.toContain(baseballFreeAgentsUrl(AAA, "Randy Arozarena"));
    // Each other target, not on it, is searched by name (whole, then surname) and not read on the list again.
    expect(got).toContain(baseballFreeAgentsUrl(AAA, "Ian Happ"));
    expect(got).toContain(baseballFreeAgentsUrl(AAA, "Happ"));
    expect(got.filter((u) => u.includes("page="))).toEqual([baseballFreeAgentListUrl(AAA, 2)]);
    expect(warned).toEqual([]);
    // A list whose first page does not read is said once, and the targets are searched as before.
    const broken = market({ page: arozarenaPage });
    broken.set(baseballFreeAgentListUrl(AAA), "<html><body><main><table><thead><tr><th>Who</th></tr></thead></table></main></body></html>");
    const again = await readOffseasonMarket(broken, withId, { pending: [], listMissed: (e) => void warned.push(e) });
    expect(warned).toEqual([expect.stringMatching(/^FODS changed the free-agent search: its table.s headers are Who/)]);
    expect(again.find((m) => m.player === "Randy Arozarena")).toEqual({ player: "Randy Arozarena", found: false });
  });

  it("prices a raise over FODS's rounded header as the sender checks it, so the approved bid goes out (audit X-16)", async () => {
    const { db } = await setup();
    // His page shows Durham's bid only in the header, rounded ("$110"), with no Bid History table.
    const header = arozarenaPage.replace("<h3>Contract Details", '<div class="bid-status-banner"><h3>Active Bid</h3><p><strong>Current Bid:</strong> $110 by <strong><span class="team-name-colored">Durham Bulls</span></strong></p><p><strong>Bid Expires:</strong> <span id="bid-countdown" data-end="2026-12-13T17:00:00Z"></span></p></div><h3>Contract Details');
    expect(header).not.toBe(arozarenaPage);
    const read = await readOffseasonMarket(market({ search: arozarenaSearch, page: header }), plan, { pending: [] });
    expect(read.find((m) => m.player === "Randy Arozarena")!.high).toEqual({ team: "Durham Bulls", points: 110, exact: false });
    const run = await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => market({ search: arozarenaSearch, page: header }), notify: async () => undefined });
    const bid = (await rows(db)).find((a) => a.type === "fa_bid")!;
    // The next whole number over "110" is 111, and a point over it 112: the sender's rule, so it is never refused.
    expect((bid.payload as { points: number }).points).toBeGreaterThanOrEqual(112);
    expect(run.outcome!.bids.find((b) => b.player === "Randy Arozarena")!.why).toMatch(/Durham Bulls holds about 110 points \(FODS's rounded figure; his Bid History did not read\); this is a point over the next whole number/);
    await transition(db, { actionId: bid.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site", note: "Approve" });
    const fods = market({ search: arozarenaSearch, page: header });
    const [sent] = (await executeBaseballSubmitted(db, { browser: () => fods, now: NOW })).filter((r) => r.type === "fa_bid");
    expect(fods.posts.map((x) => x.url)).toEqual([BASEBALL_BID_URL]);
    expect(sent!.note ?? "").not.toMatch(/a new bid needs/);
  });

  it("confirms Woodruff's restructure as a request when FODS takes it for the commissioner (Dec 12 2026), and pushes that", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { now: NOW, openFods: () => market(), notify: async () => undefined });
    await approved(db);
    const counted = roster.replace('<span class="roster-count-label">Restructures</span>\n<span class="roster-count-value">0/1</span>', '<span class="roster-count-label">Restructures</span>\n<span class="roster-count-value" title="Brandon Woodruff">1/1 <span class="info-hint" title="Brandon Woodruff">ⓘ</span></span>');
    expect(counted).not.toBe(roster);
    const fods = new RecordedBrowser({ [`${FODS_ORIGIN}/baseball/roster/${GWINNETT_ID}`]: roster, [baseballPlayerUrl(WOODRUFF)]: woodruff }, (url, _body, p) => {
      if (url === BASEBALL_RESTRUCTURE_URL) p.set(`${FODS_ORIGIN}/baseball/roster/${GWINNETT_ID}`, counted);
      return JSON.stringify({ message: "Restructure request submitted" });
    });
    const [r] = await executeBaseballSubmitted(db, { browser: () => fods, now: NOW });
    expect(fods.posts).toHaveLength(1);
    expect(r).toMatchObject({ type: "restructure", outcome: "confirmed", posted: true, request: true });
    const row = (await rows(db))[0]!;
    expect(row.status).toBe("confirmed");
    expect(row.platformRef).toMatch(/^fods:restructure-request:78302628-f8b5-48d8-9fce-64e9f8199e8f:2027->2031 @ /);
    expect(baseballMoveOutcomePush(r!)).toMatchObject({ title: "Gwinnett: restructure of Brandon Woodruff requested on FODS" });
    // The next morning finds the counter used and the row confirmed: nothing proposed again.
    const next = await runBaseballMoves(db, { now: new Date("2026-12-12T17:30:00Z"), force: true, openFods: () => market(), notify: async () => undefined });
    expect(next.outcome?.restructure).toBeUndefined();
    expect(await rows(db)).toHaveLength(1);
  });

  it("a bid FODS took although Kyle's Reject landed under the send keeps the row cancelled and is told (audit B-06)", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => market({ search: arozarenaSearch, page: arozarenaPage }), notify: async () => undefined });
    await approved(db);
    const bid = (await rows(db)).find((a) => a.type === "fa_bid")!;
    const fods = new RecordedBrowser(
      {
        [baseballFreeAgentsUrl(AAA, "Randy Arozarena")]: arozarenaSearch,
        [baseballPendingBidsUrl(AAA)]: emptyPending,
        [baseballPlayerUrl(AROZARENA)]: arozarenaPage,
        [`${FODS_ORIGIN}/baseball/roster/${GWINNETT_ID}`]: roster,
        [baseballPlayerUrl(WOODRUFF)]: woodruff,
      },
      (url, _body, p) => {
        if (url === BASEBALL_BID_URL) p.set(baseballPlayerUrl(AROZARENA), withGwinnettBid(arozarenaPage, 5, 18_270_000, 109.62));
      },
    );
    // His Reject lands inside the send: the bid form goes through, the confirm is refused.
    const reject = async (url: string) => {
      if (url === BASEBALL_BID_URL) await applyDecision(db, { actionIds: [bid.id], decision: "reject", actor: "kyle:site" });
    };
    const racing = {
      get: (u: string) => fods.get(u),
      postJson: async (u: string, b: unknown) => (await reject(u), fods.postJson(u, b)),
      postForm: async (u: string, f: Record<string, string>, enc: "multipart" | "urlencoded") => (await reject(u), fods.postForm(u, f, enc)),
    };
    const results = await executeBaseballSubmitted(db, { browser: () => racing, now: NOW });
    const r = results.find((x) => x.type === "fa_bid")!;
    expect(r).toMatchObject({ outcome: "skipped", posted: true, afterEnd: "cancelled" });
    expect(r.note).toMatch(/^Gwinnett's bid on Randy Arozarena went through on FODS although its row was cancelled/);
    expect((await rows(db)).find((a) => a.id === bid.id)!.status).toBe("cancelled");
    const raised = await db.select().from(exceptions).where(eq(exceptions.kind, "wrote-after-end"));
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ actionId: bid.id, blocks: false });
    expect(baseballMoveOutcomePush(r)).toEqual({ title: "Gwinnett: the bid on Randy Arozarena went through although it was cancelled", body: r.note });
  });

  it("fails a row, posting nothing, when its price is over the plan's walk-away (the plan lowered since)", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => market({ search: arozarenaSearch, page: arozarenaPage }), notify: async () => undefined });
    const bid = (await rows(db)).find((a) => a.type === "fa_bid")!;
    await transition(db, { actionId: bid.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site", note: "Approve" });
    const lowered = { ...plan, bids: plan.bids.map((b) => (b.player === "Randy Arozarena" ? { ...b, aav: 18_000_000, walkAwayAav: 18_000_000 } : b)) };
    const fods = market();
    const r = await executeBaseballSubmitted(db, { browser: () => fods, now: NOW, plan: lowered });
    expect(fods.posts).toEqual([]);
    expect(r.find((x) => x.type === "fa_bid")).toMatchObject({ outcome: "failed", posted: false });
    expect(r.find((x) => x.type === "fa_bid")!.note).toMatch(/over the plan's walk-away/);
  });

  it("checks the ceiling again when the bid is sent: other bids out since put it over, so nothing is posted (audit S-04)", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => market({ search: arozarenaSearch, page: arozarenaPage }), notify: async () => undefined });
    const bid = (await rows(db)).find((a) => a.type === "fa_bid")!;
    await transition(db, { actionId: bid.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site", note: "Approve" });
    // Asked since the Arozarena row was proposed: a pickup bid waiting on Kyle, which takes the room that was left.
    await insertActions(db, [{ id: "other-1", leagueId: "gwinnett", type: "fa_bid", status: "awaiting_approval", idempotencyKey: "other-1", periodKey: "2026-12-11", payload: { player: "Somebody Else", years: 1, aav: 40_000_000, maxAav: 40_000_000, source: "pickups" }, actor: "planner:test" }] as never);
    const fods = market({ search: arozarenaSearch, page: arozarenaPage });
    const r = await executeBaseballSubmitted(db, { browser: () => fods, now: NOW });
    expect(fods.posts).toEqual([]);
    const sent = r.find((x) => x.type === "fa_bid")!;
    expect(sent).toMatchObject({ outcome: "failed", posted: false });
    expect(sent.note).toMatch(/\$40\.00M in other bids out\), over the \$274\.00M ceiling; nothing was posted/);
    expect((await rows(db)).find((a) => a.id === bid.id)!.status).toBe("failed");
  });

  it("does not send a bid when the payroll is not on a recent desk read: no figure is never room (audit S-04), and it waits approved (R-02)", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => market({ search: arozarenaSearch, page: arozarenaPage }), notify: async () => undefined });
    const bid = (await rows(db)).find((a) => a.type === "fa_bid")!;
    await transition(db, { actionId: bid.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site", note: "Approve" });
    await db.delete(snapshots).where(eq(snapshots.kind, "baseball-desk-read"));
    const fods = market({ search: arozarenaSearch, page: arozarenaPage });
    const r = await executeBaseballSubmitted(db, { browser: () => fods, now: NOW });
    expect(fods.posts).toEqual([]);
    // Never sent on a guess, and never failed for it either (audit R-02): it waits, approved, for a read with the payroll.
    expect(r.find((x) => x.type === "fa_bid")).toMatchObject({ outcome: "skipped", note: expect.stringMatching(/ceiling cannot be checked; nothing was posted, and it stays approved until a desk read has the payroll/) });
    expect((await rows(db)).find((a) => a.id === bid.id)!.status).toBe("submitted");
    expect(await bidOverCeilingNow(db, plan, { player: "Randy Arozarena", aav: 18_270_000 }, NOW)).toMatchObject({ why: expect.stringMatching(/cannot be checked/), wait: true });
  });

  it("checks a pickup bid only against its own walk-away", () => {
    expect(bidPayloadProblem({ player: "Somebody Else", years: 1, aav: 800_000, maxAav: 900_000, source: "pickups" }, plan)).toBeUndefined();
    expect(bidPayloadProblem({ player: "Somebody Else", years: 1, aav: 950_000, maxAav: 900_000, source: "pickups" }, plan)).toMatch(/walk-away/);
    expect(bidPayloadProblem({ player: "Somebody Else", years: 1, aav: 800_000, source: "offseason" }, plan)).toMatch(/not in/);
    expect(bidPayloadProblem({ player: "Randy Arozarena", years: 3, aav: 18_270_000, source: "offseason" }, plan)).toMatch(/plan says 5/);
  });

  it("a sign-in stop while sending is said once: the reads' exception and a notice naming the move (audit R-05)", async () => {
    const { db } = await setup();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} as never });
    await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => market(), notify: async () => undefined });
    await approved(db);
    const stopped = () => {
      throw new FodsSignInRefusedError("the form came back");
    };
    const [first] = await executeBaseballSubmitted(db, { browser: stopped, now: NOW });
    expect(first).toMatchObject({ outcome: "skipped", fodsSignIn: { created: true, title: "Hawks: FODS needs a sign-in", body: expect.stringMatching(/restructure of Brandon Woodruff could not be sent/) } });
    const [second] = await executeBaseballSubmitted(db, { browser: stopped, now: NOW });
    expect(second).toMatchObject({ outcome: "skipped", fodsSignIn: { created: false } });
    expect(await db.select().from(exceptions).where(eq(exceptions.kind, "fods-login-required"))).toHaveLength(1);
    expect((await rows(db)).every((a) => a.status === "submitted")).toBe(true);
  });

  it("leaves the rows approved when FODS stops it before answering", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { watchConfig: null, now: NOW, openFods: () => market(), notify: async () => undefined });
    await approved(db);
    const r = await executeBaseballSubmitted(db, {
      browser: () => {
        throw new Error("Browserless unavailable");
      },
      now: NOW,
    });
    expect(r).toEqual([expect.objectContaining({ outcome: "skipped" })]);
    expect((await rows(db)).every((a) => a.status === "submitted")).toBe(true);
    expect(await db.select().from(actions).where(and(eq(actions.leagueId, "gwinnett"), eq(actions.status, "failed")))).toEqual([]);
  });
});
