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
import { BASEBALL_BID_URL, BASEBALL_RESTRUCTURE_URL, FODS_ORIGIN, RecordedBrowser, baseballFreeAgentsUrl, baseballPendingBidsUrl, baseballPlayerUrl, baseballPageState, parseBaseballRoster } from "@fa/connector-fods";
import { actions, leagues, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { and, eq } from "drizzle-orm";
import { MOVES_PLAN_KIND, baseballMoveOutcomePush, bidPayloadProblem, executeBaseballSubmitted, offseasonMovesConfig, runBaseballMoves, startBaseballMovesIfDue, submittedBaseballMoves } from "../src/lib/baseball-moves";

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

function market(found: { search?: string; page?: string } = {}) {
  const pages: Record<string, string> = { [baseballPendingBidsUrl(AAA)]: emptyPending };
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
    const r = await runBaseballMoves(db, { now: NOW, openFods: () => browser, notify: async (p) => void pushes.push(p), arm: async (id) => void armed.push(id) });
    expect(browser.posts).toEqual([]);
    expect(r.outcome?.bids).toEqual([]);
    const made = await rows(db);
    expect(made.map((a) => [a.type, a.status, (a.payload as { player: string }).player])).toEqual([["restructure", "awaiting_approval", "Brandon Woodruff"]]);
    expect(made[0]!.payload).toMatchObject({ fodsId: WOODRUFF, fromYear: 2027, toYear: 2031, amount: 14_500_000, teamId: GWINNETT_ID });
    expect(pushes).toEqual([expect.objectContaining({ mode: "approve", actionId: made[0]!.id, title: "Gwinnett: restructure Brandon Woodruff, $14.50M from 2027 to 2031" })]);
    expect(armed).toEqual([made[0]!.id]);
    expect(r.outcome?.tenders.open).toBe(false);
    // Once a morning: the second start finds today's plan and does nothing.
    const again = await runBaseballMoves(db, { now: new Date(NOW.getTime() + 3_600_000), openFods: () => market(), notify: async (p) => void pushes.push(p) });
    expect(again.skipped).toMatch(/done/);
    expect(pushes).toHaveLength(1);
  });

  it("free agency open: a bid at the plan's price, a summary push for the two moves", async () => {
    const { db } = await setup();
    const pushes: Array<{ title: string; mode: string }> = [];
    await runBaseballMoves(db, { now: NOW, openFods: () => market({ search: arozarenaSearch, page: arozarenaPage }), notify: async (p) => void pushes.push(p) });
    const bid = (await rows(db)).find((a) => a.type === "fa_bid")!;
    expect(bid.status).toBe("awaiting_approval");
    expect(bid.payload).toEqual({ player: "Randy Arozarena", fodsId: AROZARENA, years: 5, aav: 18_270_000, points: 109.62, maxAav: 18_860_000, source: "offseason" });
    expect(pushes).toEqual([expect.objectContaining({ mode: "info", title: "Gwinnett: 2 offseason moves for your Approve" })]);
  });

  it("pushes the tender list once a season when FODS's team-control page lists his players", async () => {
    const { db } = await setup();
    const open = teamControl.replace("No TC players on your team.", "DL Hall TC Landen Roupp TC Nick Sogard TC");
    expect(open).not.toBe(teamControl);
    await db.insert(snapshots).values({ id: `s${++n}`, leagueId: null, source: "fods", kind: "baseball-desk-read", periodKey: "2026-12-11", fetchedAt: new Date("2026-12-11T17:00:00Z"), sha256: "z", payload: { readAt: "2026-12-11T17:00:00Z", myTeam: parseBaseballRoster(roster), windows: { "team-control": baseballPageState(open) } } as never });
    const pushes: Array<{ title: string; body: string }> = [];
    await runBaseballMoves(db, { now: NOW, openFods: () => market(), notify: async (p) => void pushes.push(p) });
    expect(pushes.map((p) => p.title)).toContain("Gwinnett: the tender window is open on FODS");
    expect(pushes.find((p) => /tender window/.test(p.title))!.body).toMatch(/^Tender \(7\): Jackson Holliday, DL Hall/);
    await runBaseballMoves(db, { now: new Date("2026-12-12T17:30:00Z"), openFods: () => market(), notify: async (p) => void pushes.push(p), force: true });
    expect(pushes.filter((p) => /tender window/.test(p.title))).toHaveLength(1);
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

  it("stops after the plan's last offseason day (the season's first pitch)", async () => {
    const { db } = await setup();
    expect(offseasonMovesConfig().activeUntil).toBe("2027-03-23");
    const over = { ...offseasonMovesConfig(), activeUntil: "2026-12-10" };
    const keys: string[] = [];
    expect(await startBaseballMovesIfDue(db, NOW, async (k) => void keys.push(k), () => over)).toBeUndefined();
    let opened = 0;
    const r = await runBaseballMoves(db, { now: NOW, plan: over, openFods: () => (opened++, market()), notify: async () => undefined });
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
    await runBaseballMoves(db, { now: NOW, openFods: () => market({ search: arozarenaSearch, page: arozarenaPage }), notify: async () => undefined });
    expect(await submittedBaseballMoves(db)).toEqual([]);
    let opened = false;
    expect(await executeBaseballSubmitted(db, { browser: () => ((opened = true), market()), now: NOW })).toEqual([]);
    expect(opened).toBe(false);
  });

  it("places an approved bid from his page and confirms it from the Bid History", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { now: NOW, openFods: () => market({ search: arozarenaSearch, page: arozarenaPage }), notify: async () => undefined });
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

  it("fails a row, posting nothing, when its price is over the plan's walk-away (the plan lowered since)", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { now: NOW, openFods: () => market({ search: arozarenaSearch, page: arozarenaPage }), notify: async () => undefined });
    const bid = (await rows(db)).find((a) => a.type === "fa_bid")!;
    await transition(db, { actionId: bid.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site", note: "Approve" });
    const lowered = { ...plan, bids: plan.bids.map((b) => (b.player === "Randy Arozarena" ? { ...b, aav: 18_000_000, walkAwayAav: 18_000_000 } : b)) };
    const fods = market();
    const r = await executeBaseballSubmitted(db, { browser: () => fods, now: NOW, plan: lowered });
    expect(fods.posts).toEqual([]);
    expect(r.find((x) => x.type === "fa_bid")).toMatchObject({ outcome: "failed", posted: false });
    expect(r.find((x) => x.type === "fa_bid")!.note).toMatch(/over the plan's walk-away/);
  });

  it("checks a pickup bid only against its own walk-away", () => {
    expect(bidPayloadProblem({ player: "Somebody Else", years: 1, aav: 800_000, maxAav: 900_000, source: "pickups" }, plan)).toBeUndefined();
    expect(bidPayloadProblem({ player: "Somebody Else", years: 1, aav: 950_000, maxAav: 900_000, source: "pickups" }, plan)).toMatch(/walk-away/);
    expect(bidPayloadProblem({ player: "Somebody Else", years: 1, aav: 800_000, source: "offseason" }, plan)).toMatch(/not in/);
    expect(bidPayloadProblem({ player: "Randy Arozarena", years: 3, aav: 18_270_000, source: "offseason" }, plan)).toMatch(/plan says 5/);
  });

  it("leaves the rows approved when FODS stops it before answering", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { now: NOW, openFods: () => market(), notify: async () => undefined });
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
