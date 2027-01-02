/**
 * The Hawks' G-League roster in the worker (Kyle, Dec 6 2026: "pick up players and have a roaster", "so lets set it up
 * where you run this"): the plan puts its bids on Kyle's to-do behind Approve with one push, never twice; an approved bid
 * is placed through FODS's own form and confirmed from the re-read; nothing is placed without the Approve. On PGlite,
 * with FODS's real G-League page of Dec 6 (`RecordedBrowser`: nothing reaches FODS).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GLEAGUE_BID_URL, HAWKS_TEAM_ID, RecordedBrowser, gleagueFaUrl } from "@fa/connector-fods";
import { DEFAULT_GLEAGUE_POLICY } from "@fa/planner";
import { actionEvents, actions, applyDecision, autoActsSince, autopilotDecisions, exceptions, expireLapsed, histories, leagues, raiseException, recordDecision, recordIntent, resumeEverything, snapshots, stopEverything, transition } from "@fa/db";
import { insertActions, openMemoryDb } from "@fa/db/testing";
import { and, eq } from "drizzle-orm";
import { GLEAGUE_PUSHED_KIND, GLEAGUE_READ_KIND, candidatesFrom, executeGleagueSubmitted, gleagueOutcomePush, gleaguePolicy, goesAlone, pendingPlayers, planGleagueRun, pushedBefore, rosterFrom } from "../src/lib/hawks-gleague";
import { autopilotPolicy } from "../src/lib/autopilot";

const root = join(import.meta.dirname, "..", "..", "..");
const lawalPage = readFileSync(join(root, "fixtures/hawks/fods/gleague-fa-2026-12-06-lawal.html"), "utf8");
type Db = Awaited<ReturnType<typeof openMemoryDb>>["db"];
let n = 0;
const snap = (db: Db, kind: string, at: string, payload: Record<string, unknown>) =>
  db.insert(snapshots).values({ id: `s${++n}`, leagueId: "hawks", source: "test", kind, periodKey: at.slice(0, 10), fetchedAt: new Date(at), sha256: "x", payload });
const NOW = new Date("2026-12-07T02:00:00Z");
const policy = DEFAULT_GLEAGUE_POLICY;

/** FODS's My Team of Sat Dec 5, 11:39 PM PST: 4 of 10 G-League spots (all league-drafted), no two-way, $100k. */
const myTeam = {
  page: {
    gLeagueBudget: 100_000,
    capacity: { "G-LEAGUE": { max: 10, used: 4 }, "TWO-WAY UNIT": { max: 3, used: 0 }, "15-MAN ROSTER": { max: 15, used: 14 } },
    units: [
      {
        unit: "g-league",
        contracts: [
          { id: "586f57e9-96f6-4e47-8bd1-810e05981887", name: "Narcisse Ngoy", tags: ["UP/DOWN ELIG"] },
          { id: "292f0729-4140-445b-a9d2-a2cd792aae9c", name: "Noa Essengue", tags: ["UP/DOWN ELIG"] },
          { id: "e77545f2-2a88-41e9-b83a-ba03b89aebbc", name: "Malique Lewis", tags: ["UP/DOWN ELIG"] },
          { id: "9e8ad09d-8ca3-4c70-92dc-ea8b18c165b7", name: "Vsevolod Ishchenko", tags: ["UP/DOWN ELIG"] },
        ],
      },
    ],
  },
};
const pick = (name: string, competeValue: number, games?: number) => ({
  id: name,
  name,
  positions: ["F"],
  age: 24,
  competeValue,
  perGame: 4,
  routes: [{ route: "g-league", open: "check", text: games === undefined ? "G-League claim: his NBA games are not known here" : `G-League claim: ${games} NBA games; 6 G-League spots open`, cite: "" }],
});
const freeAgents = { lists: { stash: [pick("Tobi Lawal", 327, 8), pick("Killian Hayes", 249)], helpNow: [] } };
const read = { readAt: "2026-12-07T01:35:00Z", page: { periodOpen: true, budget: { team: "Atlanta Hawks", budget: 100_000, committed: 0, available: 100_000 }, live: [] }, searched: { tobilawal: { found: true, id: "29af8f2a-a889-4b82-b1b8-f802ad41896d", high: 0 } } };

async function setup(automation: Record<string, string> = { gleague_bid: "recommend", two_way: "recommend" }) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation } as never });
  await snap(h.db, "fods-my-team", "2026-12-06T07:39:21Z", myTeam);
  await snap(h.db, "hawks-free-agents", "2026-12-06T07:39:26Z", freeAgents);
  await snap(h.db, GLEAGUE_READ_KIND, "2026-12-07T01:35:00Z", read);
  return h;
}
const bids = (db: Db) => db.select().from(actions).where(and(eq(actions.leagueId, "hawks"), eq(actions.type, "gleague_bid")));

describe("the G-League run", () => {
  it("reads the roster and the candidates from the stored reads", () => {
    expect(rosterFrom(myTeam, read as never)).toMatchObject({ gLeague: { used: 4, max: 10 }, twoWay: { used: 0, max: 3 }, budget: 100_000 });
    // What is left is Available plus Committed, never more than Budget (audit D-25): FODS's "Budget" may stay at the
    // season's $100,000 after wins, or fall by what they cost.
    const withBudget = (budget: Record<string, number>) => ({ ...read, page: { ...read.page, budget: { team: "Atlanta Hawks", ...budget } } }) as never;
    expect(rosterFrom(myTeam, withBudget({ budget: 100_000, committed: 4_000, available: 66_000 }))?.budget).toBe(70_000);
    expect(rosterFrom(myTeam, withBudget({ budget: 93_000, committed: 2_000, available: 91_000 }))?.budget).toBe(93_000);
    // The page's budget carries the page's read time, apart from My Team's (audit BUG-009).
    expect(rosterFrom(myTeam, withBudget({ budget: 93_000, committed: 2_000, available: 91_000 }), new Date("2026-12-06T07:39:21Z"))).toMatchObject({ readAt: "2026-12-06T07:39:21.000Z", budgetReadAt: "2026-12-07T01:35:00Z" });
    expect(candidatesFrom(freeAgents as never, read as never)).toEqual([
      { name: "Tobi Lawal", competeValue: 327, perGame: 4, age: 24, nbaGames: { games: 8, complete: true }, onFodsList: true, fodsSearchedAt: "2026-12-07T01:35:00Z", fodsId: "29af8f2a-a889-4b82-b1b8-f802ad41896d" },
      { name: "Killian Hayes", competeValue: 249, perGame: 4, age: 24 },
    ]);
  });

  it("Kyle's rules are read from front-office.json alone, and the autopilot file's G-League limits agree with them (audit H-09)", () => {
    const p = gleaguePolicy();
    expect(p).toMatchObject({ fillTo: 10, twoWays: 0, openingBid: 2_000, raiseStep: 2_000, maxBid: 15_000, seasonSpend: 100_000, seasonBudget: 100_000, autoRaise: true, autoSwap: true });
    const limits = autopilotPolicy().leagues.hawks?.limits;
    expect(limits?.gleagueBidMax).toBe(p.maxBid);
    expect(limits?.gleagueBudget).toBe(p.seasonBudget);
    expect(limits?.gleagueMonthMax).toBe(p.seasonSpend);
  });

  it("a limit left out of the file stops the plan with its name, never the planner's own value, and says so once (audit H-09)", async () => {
    const { twoWays: _left, ...rest } = gleaguePolicy();
    expect(() => gleaguePolicy(() => ({ gLeague: rest }))).toThrow(/front-office.json gLeague is missing twoWays/);
    expect(() => gleaguePolicy(() => ({ gLeague: { ...rest, twoWays: 0, exclude: "Tobi Lawal" as never } }))).toThrow(/exclude must be a list/);
    const { db, close } = await setup();
    try {
      const pushes: Array<{ title: string; body: string }> = [];
      const deps = { now: NOW, messages: [], frontOffice: () => ({ gLeague: rest }), notify: async (p: { title: string; body: string }) => void pushes.push(p) };
      const r = await planGleagueRun(db, deps);
      expect(r.skipped).toMatch(/missing twoWays/);
      expect(await bids(db)).toEqual([]);
      expect(pushes.map((p) => p.title)).toEqual(["Hawks G League: the plan is stopped"]);
      expect(pushes[0]?.body).toMatch(/missing twoWays .*nothing is bid, raised, swapped or dropped/);
      expect((await planGleagueRun(db, deps)).pushed).toBe(0);
      expect(pushes).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("puts the bid on Kyle's to-do behind Approve with one push, and never twice", async () => {
    const { db, close } = await setup();
    try {
      const pushes: Array<{ title: string; body: string }> = [];
      const armed: string[] = [];
      const deps = { now: NOW, policy, messages: [], notify: async (p: { title: string; body: string }) => void pushes.push(p), arm: async (id: string) => void armed.push(id) };
      const r = await planGleagueRun(db, deps);
      expect(r.plan?.bids.map((b) => [b.player, b.amount])).toEqual([["Tobi Lawal", 1_000]]);
      const [row] = await bids(db);
      expect(row).toMatchObject({ status: "awaiting_approval", payload: { player: "Tobi Lawal", amount: 1_000, fodsId: "29af8f2a-a889-4b82-b1b8-f802ad41896d" } });
      expect(armed).toEqual([row!.id]);
      expect(pushes.map((p) => p.title)).toEqual(["Hawks G League: 1 bid to approve"]);
      const again = await planGleagueRun(db, deps);
      expect(await bids(db)).toHaveLength(1);
      expect(pushes).toHaveLength(1);
      // The waiting bid holds its spot and its money in the next hour's plan.
      expect(again.plan?.spots).toMatchObject({ waiting: 1 });
      expect(again.plan?.money).toMatchObject({ waiting: 1_000 });
      // A third hour with nothing changed stores no third copy of the plan (audit P-05): the first plan, then the one
      // with the waiting bid.
      const plans = async () => (await db.select({ id: snapshots.id }).from(snapshots).where(eq(snapshots.kind, "hawks-gleague-plan"))).length;
      expect(await plans()).toBe(2);
      const third = await planGleagueRun(db, deps);
      expect(third.plan?.spots).toMatchObject({ waiting: 1 });
      expect(await plans()).toBe(2);
    } finally {
      await close();
    }
  });

  it("a bid Kyle never tapped stops holding its spot, is expired by the sweep, and is asked again only after the quiet days (audit B-02)", async () => {
    const { db, close } = await setup();
    try {
      const pushes: string[] = [];
      const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
      const run = (hours: number) => planGleagueRun(db, { now: at(hours), policy, messages: [], notify: async (p: { title: string }) => void pushes.push(p.title) });
      await run(0);
      expect((await bids(db)).map((b) => b.status)).toEqual(["awaiting_approval"]);
      // A day on, the 20 hours to approve have run out and no sweep has run yet: the bid holds no spot and no money
      // any more, and the player is still left alone (his row is open).
      const lapsed = await run(24);
      expect(lapsed.plan?.spots.waiting ?? 0).toBe(0);
      expect(lapsed.plan?.money.waiting ?? 0).toBe(0);
      expect(lapsed.plan?.bids).toEqual([]);
      // The executor's sweep closes it; a row already alerted (by hand) or approved is never swept.
      expect(await expireLapsed(db, at(24))).toHaveLength(1);
      expect((await bids(db)).map((b) => b.status)).toEqual(["expired"]);
      // Inside three days of the lapse nothing is asked again; after them the bid comes back as a new row, one push.
      // (My Team is read each night: a read older than two days plans no new bid, audit R-09.)
      await snap(db, "fods-my-team", at(46).toISOString(), myTeam);
      expect((await run(48)).plan?.bids).toEqual([]);
      expect(await bids(db)).toHaveLength(1);
      await snap(db, "fods-my-team", at(92).toISOString(), myTeam);
      const back = await run(20 + 73);
      expect(back.plan?.bids.map((b) => b.player)).toEqual(["Tobi Lawal"]);
      expect((await bids(db)).map((b) => b.status).sort()).toEqual(["awaiting_approval", "expired"]);
      expect(pushes).toEqual(["Hawks G League: 1 bid to approve", "Hawks G League: 1 bid to approve"]);
    } finally {
      await close();
    }
  });

  it("plans no new bid on a My Team read over two days old, says so once, and plans again after the next read (audit R-09)", async () => {
    const { db, close } = await setup();
    try {
      const pushes: Array<{ title: string; body: string }> = [];
      // My Team was read Sat Dec 5, 11:39 PM PST; three days on, the nightly reads have failed since.
      const late = new Date("2026-12-09T08:00:00Z");
      const deps = { now: late, policy, messages: [], notify: async (p: { title: string; body: string }) => void pushes.push(p) };
      const r = await planGleagueRun(db, deps);
      expect(r.plan?.bids).toEqual([]);
      expect(r.plan?.notes.join(" ")).toMatch(/FODS's My Team was last read Sat, Dec 5, 11:39 PM PST, over two days ago: no new bid, swap, drop or two-way switch/);
      expect(await bids(db)).toEqual([]);
      expect(pushes.map((p) => p.title)).toEqual(["Hawks G League: no new bids until My Team is read"]);
      await planGleagueRun(db, { ...deps, now: new Date(late.getTime() + 3_600_000) });
      expect(pushes).toHaveLength(1);
      // The night's read comes back: the bid is planned.
      await snap(db, "fods-my-team", new Date(late.getTime() + 2 * 3_600_000).toISOString(), myTeam);
      const after = await planGleagueRun(db, { ...deps, now: new Date(late.getTime() + 3 * 3_600_000) });
      expect(after.plan?.bids.map((b) => b.player)).toEqual(["Tobi Lawal"]);
    } finally {
      await close();
    }
  });

  it("a row stranded in proposed holds its player for an hour, not for 14 days; the rows' endings come in one query (audit H-05)", async () => {
    const { db, close } = await setup();
    try {
      const row = (id: string, status: string, player: string, hoursAgo: number) => ({ id, leagueId: "hawks", type: "gleague_bid", status, periodKey: `2026-27-${id}`, idempotencyKey: id, payload: { player }, createdAt: new Date(NOW.getTime() - hoursAgo * 3_600_000), updatedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000) });
      await insertActions(db, [row("p-new", "proposed", "Fresh Proposal", 0.2), row("p-old", "proposed", "Stranded Proposal", 30), row("w", "awaiting_approval", "Waiting Player", 30), row("c-kyle", "cancelled", "Refused Player", 100), row("f-won", "failed", "Won Already", 200)] as never);
      await db.insert(actionEvents).values([
        { id: "e1", actionId: "c-kyle", fromStatus: "awaiting_approval", toStatus: "cancelled", actor: "kyle:site", at: new Date(NOW.getTime() - 100 * 3_600_000) },
        { id: "e2", actionId: "f-won", fromStatus: "submitted", toStatus: "failed", actor: "executor:fods", note: "FODS: this player has already been won", at: new Date(NOW.getTime() - 200 * 3_600_000) },
      ] as never);
      const pending = await pendingPlayers(db, NOW);
      expect([...pending].sort()).toEqual(["freshproposal", "refusedplayer", "waitingplayer", "wonalready"]);
      const h = await histories(db, ["c-kyle", "f-won", "p-old"]);
      expect(h.get("c-kyle")!.map((e) => e.actor)).toEqual(["kyle:site"]);
      expect(h.get("f-won")!.at(-1)!.note).toMatch(/already been won/);
      expect(h.get("p-old")).toEqual([]);
      expect((await histories(db, [])).size).toBe(0);
    } finally {
      await close();
    }
  });

  it("keeps the autopilot file's money limits on a bid: over the budget is not recorded, over the bid maximum never goes by itself (audit H-03)", async () => {
    // At the `auto` level a bid inside the limits is submitted by itself, as before.
    const inside = await setup({ gleague_bid: "auto" });
    try {
      await planGleagueRun(inside.db, { now: NOW, policy, messages: [], notify: async () => undefined });
      const [bid] = await bids(inside.db);
      expect(bid?.status).toBe("submitted");
      // Journaled as it goes (audit X-10), like every move the autopilot makes itself.
      expect((await inside.db.select().from(autopilotDecisions)).map((d) => [d.kind, d.outcome, d.actionId])).toEqual([["gleague_bid", "act", bid!.id]]);
    } finally {
      await inside.close();
    }
    // Over the file's bid maximum: the same bid waits for Kyle's Approve, and the journal says why.
    const over = await setup({ gleague_bid: "auto" });
    try {
      await planGleagueRun(over.db, { now: NOW, policy, limits: { gleagueBidMax: 500, gleagueBudget: 100_000 }, messages: [], notify: async () => undefined });
      const [row] = await bids(over.db);
      expect(row?.status).toBe("awaiting_approval");
      expect((row?.explanation as { held?: string[] }).held?.join(" ")).toMatch(/bid over \$500/);
      expect((await over.db.select().from(autopilotDecisions)).map((d) => [d.kind, d.outcome, d.source])).toEqual([["gleague_bid", "ask", "gleague-plan"]]);
    } finally {
      await over.close();
    }
    // Past the season's budget: no row at all.
    const broke = await setup({ gleague_bid: "auto" });
    try {
      const warned: string[] = [];
      await planGleagueRun(broke.db, { now: NOW, policy, limits: { gleagueBudget: 500 }, messages: [], notify: async () => undefined, warn: (m) => void warned.push(m) });
      expect(await bids(broke.db)).toEqual([]);
      expect(warned.join(" ")).toMatch(/limit refuses/);
      expect((await broke.db.select().from(autopilotDecisions)).map((d) => d.outcome)).toEqual(["refuse"]);
    } finally {
      await broke.close();
    }
  });

  it("counts the day's automatic moves from the journal, lineups and reads aside", async () => {
    const { db, close } = await setup();
    try {
      const row = (kind: string, outcome: string) => recordDecision(db, { leagueId: "hawks", kind, subject: kind, tier: "auto", outcome, reasons: [], source: "test" });
      await row("set_lineup", "act");
      await row("fa_offer", "act");
      await row("fa_offer", "ask");
      await row("roster_move", "act");
      const dayAgo = new Date(Date.now() - 86_400_000);
      expect(await autoActsSince(db, "hawks", dayAgo)).toBe(3);
      expect(await autoActsSince(db, "hawks", dayAgo, ["set_lineup", "late_swap", "read_refresh"])).toBe(2);
      expect(await autoActsSince(db, "gwinnett", dayAgo)).toBe(0);
      expect(await autoActsSince(db, "hawks", new Date(Date.now() + 60_000))).toBe(0);
    } finally {
      await close();
    }
  });

  it("without the ladder's level the bid is a by-hand move, never placed", async () => {
    const { db, close } = await setup({});
    try {
      await planGleagueRun(db, { now: NOW, policy, messages: [], notify: async () => undefined });
      expect((await bids(db))[0]?.status).toBe("alerted");
      expect(await executeGleagueSubmitted(db, { browser: () => new RecordedBrowser(), now: NOW, policy })).toEqual([]);
    } finally {
      await close();
    }
  });

  it("after approval runs only Kyle's own step or a raise its payload marks, never a rewritten explanation (audit Dec 22 H-03)", async () => {
    const { db, close } = await setup();
    try {
      // A bid row as a future job might submit it: not Kyle, not the auto rule. Its payload says it does not go alone.
      const rec = async (key: string, payload: Record<string, unknown>, explanation: Record<string, unknown>, actor: string) => {
        const r = await recordIntent(db, { leagueId: "hawks", period: { season: 2026, date: "2026-12-07" }, type: "gleague_bid", payload: { player: key, amount: 1_000, ...payload }, actor: "gleague-plan", explanation });
        await transition(db, { actionId: r.action.id, from: "proposed", to: "submitted", actor });
        return r.action.id;
      };
      const other = await rec("Another Job", { goesAlone: false }, { autoRaise: true }, "job:new-autopilot");
      // The explanation can be rewritten; the payload cannot: a row marked false in its payload stays Kyle's to approve.
      const rewritten = await rec("Rewritten Mark", { goesAlone: false }, { autoRaise: true }, "policy:auto");
      // A row recorded before the payload carried the mark goes by its explanation, as before.
      const older = await rec("Older Row", {}, { autoRaise: false }, "policy:auto");
      let opened = 0;
      const r = await executeGleagueSubmitted(db, { browser: () => (opened++, new RecordedBrowser()), now: NOW, policy });
      expect(Object.fromEntries(r.map((x) => [x.actionId, [x.outcome, x.note]]))).toEqual({
        [other]: ["failed", expect.stringMatching(/needs Kyle's own Approve; nothing was posted/)],
        [rewritten]: ["failed", expect.stringMatching(/needs Kyle's own Approve/)],
        [older]: ["failed", expect.stringMatching(/needs Kyle's own Approve/)],
      });
      expect(opened).toBe(0);
      expect(goesAlone({ type: "gleague_bid", payload: { goesAlone: true }, explanation: { autoRaise: false } })).toBe(true);
      expect(goesAlone({ type: "gleague_bid", payload: {}, explanation: { autoRaise: true } })).toBe(true);
      expect(goesAlone({ type: "two_way", payload: {}, explanation: { autoRaise: true } })).toBe(false);
    } finally {
      await close();
    }
  });

  it("places an approved bid through FODS's form and confirms it from the re-read", async () => {
    const { db, close } = await setup();
    try {
      await planGleagueRun(db, { now: NOW, policy, messages: [], notify: async () => undefined });
      const [row] = await bids(db);
      await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
      const led = lawalPage
        .replace('<span style="color: var(--tc-text-faint);">—</span></td>', "$1,000</td>")
        .replace('<span style="color: var(--tc-text-faint);">no bids</span>', "Atlanta Hawks (you)")
        .replace("'29af8f2a-a889-4b82-b1b8-f802ad41896d',  0 )", "'29af8f2a-a889-4b82-b1b8-f802ad41896d',  1000 )");
      const browser = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: lawalPage }, (_u, _b, pages) => {
        pages.set(gleagueFaUrl("Tobi Lawal"), led);
        return JSON.stringify({ message: "Bid placed" });
      });
      // A pass near its time limit does not start the row: no browser, nothing posted, the bid still approved (audit R-15).
      let opened = 0;
      const late = await executeGleagueSubmitted(db, { browser: () => (opened++, browser), now: NOW, policy, canStart: () => false });
      expect(late).toEqual([{ actionId: row!.id, type: "gleague_bid", outcome: "skipped", note: "left for the next pass: this one is near its time limit" }]);
      expect(opened).toBe(0);
      expect(browser.posts).toEqual([]);
      expect((await bids(db))[0]?.status).toBe("submitted");
      const r = await executeGleagueSubmitted(db, { browser: () => browser, now: NOW, policy, canStart: () => true });
      expect(r).toMatchObject([{ actionId: row!.id, outcome: "confirmed", posted: true }]);
      expect(browser.posts).toEqual([{ url: GLEAGUE_BID_URL, body: { player_id: "29af8f2a-a889-4b82-b1b8-f802ad41896d", team_id: HAWKS_TEAM_ID, amount: "1000", encoding: "multipart" } }]);
      expect((await bids(db))[0]?.status).toBe("confirmed");
    } finally {
      await close();
    }
  });

  it("a bid FODS took although Kyle's Reject landed under the send keeps the row cancelled and is told (audit B-06)", async () => {
    const { db, close } = await setup();
    try {
      await planGleagueRun(db, { now: NOW, policy, messages: [], notify: async () => undefined });
      const [row] = await bids(db);
      await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
      const led = lawalPage
        .replace('<span style="color: var(--tc-text-faint);">—</span></td>', "$1,000</td>")
        .replace('<span style="color: var(--tc-text-faint);">no bids</span>', "Atlanta Hawks (you)")
        .replace("'29af8f2a-a889-4b82-b1b8-f802ad41896d',  0 )", "'29af8f2a-a889-4b82-b1b8-f802ad41896d',  1000 )");
      const fods = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: lawalPage }, (_u, _b, pages) => {
        pages.set(gleagueFaUrl("Tobi Lawal"), led);
        return JSON.stringify({ message: "Bid placed" });
      });
      // His Reject lands inside the send: the bid form goes through, the confirm is refused.
      const reject = async (url: string) => {
        if (url === GLEAGUE_BID_URL) await applyDecision(db, { actionIds: [row!.id], decision: "reject", actor: "kyle:site" });
      };
      const racing = {
        get: (u: string) => fods.get(u),
        postJson: async (u: string, b: unknown) => (await reject(u), fods.postJson(u, b)),
        postForm: async (u: string, f: Record<string, string>, enc: "multipart" | "urlencoded") => (await reject(u), fods.postForm(u, f, enc)),
      };
      const [r] = await executeGleagueSubmitted(db, { browser: () => racing, now: NOW, policy });
      expect(fods.posts).toHaveLength(1);
      expect(r).toMatchObject({ actionId: row!.id, type: "gleague_bid", outcome: "skipped", posted: true, afterEnd: "cancelled" });
      expect(r!.note).toMatch(/^A G-League bid on Tobi Lawal went through on FODS although its row was cancelled/);
      expect((await bids(db))[0]?.status).toBe("cancelled");
      const raised = await db.select().from(exceptions).where(eq(exceptions.kind, "wrote-after-end"));
      expect(raised).toHaveLength(1);
      expect(raised[0]).toMatchObject({ actionId: row!.id, blocks: false });
      expect(gleagueOutcomePush(r!, "Tobi Lawal")).toMatchObject({ title: "Hawks G League: the bid for Tobi Lawal went through although it was cancelled", body: r!.note });
    } finally {
      await close();
    }
  });

  it("a raise FODS refused because another team bid again first is planned again from FODS's price, not left for 3 days (audit D-04)", async () => {
    const { db, close } = await setup({ gleague_bid: "recommend", two_way: "recommend" });
    try {
      const feed = [
        { id: "r1", at: "2026-12-07T01:40:00Z", text: ":money_with_wings: *Atlanta Hawks* bid $1,000 on *Tobi Lawal* (G-League FA) — high bid until x", channelName: "gleaguebidding" },
        { id: "r2", at: "2026-12-07T01:50:00Z", text: ":money_with_wings: *Sacramento Kings* bid $2,000 on *Tobi Lawal* (G-League FA) — high bid until x\n:rotating_light: *Atlanta Hawks* you've been outbid on *Tobi Lawal*", channelName: "gleaguebidding" },
      ];
      const pushes: Array<{ title: string; body: string }> = [];
      const deps = { now: NOW, policy, messages: feed, notify: async (p: { title: string; body: string }) => void pushes.push(p), start: async () => undefined };
      const first = await planGleagueRun(db, deps);
      expect(first.plan?.bids.map((b) => [b.player, b.amount, b.kind])).toEqual([["Tobi Lawal", 3_000, "raise"]]);
      // Sacramento bid $4,000 before the executor opened the page: the minimum is $5,000, nothing is posted.
      const kings = lawalPage
        .replace('<span style="color: var(--tc-text-faint);">—</span></td>', "$4,000</td>")
        .replace('<span style="color: var(--tc-text-faint);">no bids</span>', "Sacramento Kings")
        .replace("'29af8f2a-a889-4b82-b1b8-f802ad41896d',  0 )", "'29af8f2a-a889-4b82-b1b8-f802ad41896d',  4000 )");
      const browser = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: kings });
      const [r] = await executeGleagueSubmitted(db, { browser: () => browser, now: NOW, policy });
      expect(r).toMatchObject({ outcome: "failed", posted: false, note: expect.stringMatching(/the high bid is now \$4,000 \(Sacramento Kings\)/) });
      expect(browser.posts).toEqual([]);
      // The feed has not caught up yet: the next hour answers the $4,000 FODS showed, inside the $5,000 cap.
      const next = await planGleagueRun(db, { ...deps, now: new Date(NOW.getTime() + 3_600_000) });
      expect(next.plan?.bids.map((b) => [b.player, b.amount, b.kind])).toEqual([["Tobi Lawal", 5_000, "raise"]]);
      expect(next.plan?.bids[0]?.why).toMatch(/outbid by Sacramento Kings \(\$4,000, as FODS showed it\)/);
      expect(next.plan?.standing.find((s) => s.player === "Tobi Lawal")).toMatchObject({ status: "outbid", high: 4_000 });
      expect((await bids(db)).map((b) => [(b.payload as { amount: number }).amount, b.status])).toEqual([
        [3_000, "failed"],
        [5_000, "submitted"],
      ]);
    } finally {
      await close();
    }
  });

  it("while Stop is on, an automatic raise is not recorded at all: held in the journal, told once, planned again after Resume (audit X-10)", async () => {
    const { db, close } = await setup({ gleague_bid: "recommend", two_way: "recommend" });
    try {
      const feed = [
        { id: "r1", at: "2026-12-07T01:40:00Z", text: ":money_with_wings: *Atlanta Hawks* bid $1,000 on *Tobi Lawal* (G-League FA) — high bid until x", channelName: "gleaguebidding" },
        { id: "r2", at: "2026-12-07T01:50:00Z", text: ":money_with_wings: *Sacramento Kings* bid $2,000 on *Tobi Lawal* (G-League FA) — high bid until x\n:rotating_light: *Atlanta Hawks* you've been outbid on *Tobi Lawal*", channelName: "gleaguebidding" },
      ];
      const pushes: Array<{ title: string; body: string }> = [];
      const started: string[] = [];
      const deps = { now: NOW, policy, messages: feed, notify: async (p: { title: string; body: string }) => void pushes.push(p), start: async (id: string) => void started.push(id) };
      await stopEverything(db, "kyle", "a FODS page looks wrong");
      const held = await planGleagueRun(db, deps);
      expect(held.plan?.bids.map((b) => [b.player, b.amount, b.kind])).toEqual([["Tobi Lawal", 3_000, "raise"]]);
      expect(await bids(db)).toEqual([]);
      expect(started).toEqual([]);
      expect(pushes.map((p) => p.title)).toEqual(["Hawks G League: the raise on Tobi Lawal was not placed"]);
      expect(pushes[0]?.body).toMatch(/Stop is on .*nothing waits to go after Resume/);
      const journal = async () => (await db.select().from(autopilotDecisions)).map((d) => [d.kind, d.outcome, d.tier, d.subject]);
      expect(await journal()).toEqual([["gleague_bid", "log", "auto", "Bid $3,000 on Tobi Lawal"]]);
      // The next hour, Stop still on: nothing recorded, nothing pushed again.
      await planGleagueRun(db, { ...deps, now: new Date(NOW.getTime() + 3_600_000) });
      expect(await bids(db)).toEqual([]);
      expect(pushes).toHaveLength(1);
      // An open problem that holds the Hawks' moves holds it the same way.
      await resumeEverything(db);
      await raiseException(db, { leagueId: "hawks", kind: "unverified-write", message: "The drop of X was sent to FODS but the re-read did not show him gone." });
      await planGleagueRun(db, { ...deps, now: new Date(NOW.getTime() + 2 * 3_600_000) });
      expect(await bids(db)).toEqual([]);
      await db.update(exceptions).set({ status: "resolved" });
      // Resumed and clear: the next run plans the raise again, it goes by itself and the journal says so.
      await planGleagueRun(db, { ...deps, now: new Date(NOW.getTime() + 3 * 3_600_000) });
      const [row] = await bids(db);
      expect(row).toMatchObject({ status: "submitted", payload: { player: "Tobi Lawal", amount: 3_000 } });
      expect(started).toEqual([row!.id]);
      const acts = (await db.select().from(autopilotDecisions)).filter((d) => d.outcome === "act");
      expect(acts.map((d) => [d.kind, d.tier, d.actionId, d.reasons[0]])).toEqual([["gleague_bid", "auto", row!.id, expect.stringMatching(/an outbid on a player he approved a bid on is answered by itself/)]]);
    } finally {
      await close();
    }
  });

  it("a player left alone says why: never that a bid waits for Kyle when none does (audit D-04)", async () => {
    const { db, close } = await setup();
    try {
      const feed = [
        { id: "w1", at: "2026-12-07T01:40:00Z", text: ":money_with_wings: *Atlanta Hawks* bid $1,000 on *Tobi Lawal* (G-League FA) — high bid until x", channelName: "gleaguebidding" },
        { id: "w2", at: "2026-12-07T01:50:00Z", text: ":money_with_wings: *Sacramento Kings* bid $2,000 on *Tobi Lawal* (G-League FA) — high bid until x", channelName: "gleaguebidding" },
      ];
      await planGleagueRun(db, { now: NOW, policy, messages: feed, notify: async () => undefined, start: async () => undefined });
      // The raise fails for a reason that is not the price (the page changed: no budget table): the player is left for a while.
      const browser = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: lawalPage.replace("Your G-League Budget", "Your Budget") });
      await executeGleagueSubmitted(db, { browser: () => browser, now: NOW, policy });
      const next = await planGleagueRun(db, { now: new Date(NOW.getTime() + 3_600_000), policy, messages: feed, notify: async () => undefined });
      expect(next.plan?.bids).toEqual([]);
      const note = next.plan?.standing.find((s) => s.player === "Tobi Lawal")?.note ?? "";
      expect(note).toMatch(/^let go: a bid on him failed lately \(FODS's G-League page has no "Your G-League Budget" section/);
      expect(note).not.toMatch(/waits for Kyle/);
    } finally {
      await close();
    }
  });

  it("a bid post with no answer is failed as sent and unverified, with an exception that points at FODS (audit B-01)", async () => {
    const { db, close } = await setup();
    try {
      await planGleagueRun(db, { now: NOW, policy, messages: [], notify: async () => undefined });
      const [row] = await bids(db);
      await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
      const browser = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: lawalPage }, () => {
        throw new Error("timeout after 15000 ms");
      });
      const [r] = await executeGleagueSubmitted(db, { browser: () => browser, now: NOW, policy });
      expect(r).toMatchObject({ outcome: "failed", posted: true, note: expect.stringMatching(/^unverified: the bid may have reached FODS/) });
      expect(gleagueOutcomePush(r!, "Tobi Lawal")?.body).toMatch(/^It was sent to FODS but not confirmed: check FODS\./);
      const raised = await db.select().from(exceptions).where(eq(exceptions.actionId, row!.id));
      expect(raised).toMatchObject([{ kind: "unverified-write", blocks: false }]);
    } finally {
      await close();
    }
  });

  it("fails an approved bid FODS refuses, and leaves the player out of the plan for a while", async () => {
    const { db, close } = await setup();
    try {
      await planGleagueRun(db, { now: NOW, policy, messages: [], notify: async () => undefined });
      const [row] = await bids(db);
      await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
      const browser = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: lawalPage }, () => JSON.stringify({ error: "that player has already been won" }));
      const r = await executeGleagueSubmitted(db, { browser: () => browser, now: NOW, policy });
      expect(r).toMatchObject([{ outcome: "failed", posted: false, note: "FODS refused the bid: that player has already been won" }]);
      const again = await planGleagueRun(db, { now: new Date(NOW.getTime() + 3_600_000), policy, messages: [], notify: async () => undefined });
      expect(again.plan?.bids).toEqual([]);
    } finally {
      await close();
    }
  });
});

/**
 * Mon Dec 7 2026, 5:42 PM PST, as stored then: My Team and FODS's page of Dec 6 (11:39 PM), the bot's posts since (the
 * Lakers on Juan Nunez at 12:08 PM, five Hawks signings at 5:37 PM). The run proposed nothing that evening.
 */
describe("the run after the Dec 7 wins", () => {
  const H = "Atlanta Hawks";
  const m = (id: string, at: string, text: string, channelName = "gleaguebidding") => ({ id, at, text, channelName });
  const bid = (id: string, at: string, team: string, amount: string, player: string) => m(id, at, `:money_with_wings: *${team}* bid ${amount} on *${player}* (G-League FA) — high bid until x`);
  const signed = (id: string, player: string, amount: string) => m(id, "2026-12-08T01:37:10Z", `:pen: *${H}* signed *${player}* to a G-League contract (${amount})`, "rostertransactions");
  const feed = [
    bid("b1", "2026-12-07T01:33:26.592Z", H, "$2,000", "Kennedy Chandler"),
    bid("b2", "2026-12-07T01:33:26.600Z", H, "$2,000", "Juan Nunez"),
    bid("b3", "2026-12-07T01:33:26.625Z", H, "$2,000", "Trentyn Flowers"),
    bid("b4", "2026-12-07T01:33:26.667Z", H, "$1,000", "Ulrich Chomche"),
    bid("b5", "2026-12-07T01:34:34.855Z", H, "$1,000", "Lachlan Olbrich"),
    bid("b6", "2026-12-07T01:34:34.895Z", H, "$1,000", "Tyler Smith"),
    bid("b7", "2026-12-07T20:08:07.247Z", "Los Angeles Lakers", "$3,000", "Juan Nunez"),
    signed("s1", "Kennedy Chandler", "$2,000"),
    signed("s2", "Trentyn Flowers", "$2,000"),
    signed("s3", "Ulrich Chomche", "$1,000"),
    signed("s4", "Lachlan Olbrich", "$1,000"),
    signed("s5", "Tyler Smith", "$1,000"),
  ];
  const row = (name: string, id: string, high: number, expires: string) => ({ id, pos: "G", name, high, leader: H, mine: true, expires });
  const dec6Read = {
    readAt: "2026-12-07T07:39:21.409Z",
    page: {
      periodOpen: true,
      budget: { team: H, budget: 100_000, available: 91_000, committed: 9_000 },
      live: [
        row("Kennedy Chandler", "8b89f3a7-72bd-45f0-9c0c-54dfa431744f", 2_000, "2026-12-08T01:33:26Z"),
        row("Juan Nunez", "b702eb53-ef96-42d7-936b-82ef47ede2b9", 2_000, "2026-12-08T01:33:26Z"),
        row("Trentyn Flowers", "f52c3110-44e1-4e6a-9ca8-31345d4704d4", 2_000, "2026-12-08T01:33:26Z"),
        row("Ulrich Chomche", "7f559d1d-0890-4042-8e28-d909b034f6ee", 1_000, "2026-12-08T01:33:26Z"),
        row("Lachlan Olbrich", "48f3634e-ca20-4d47-9b8a-ed22c50876ce", 1_000, "2026-12-08T01:34:34Z"),
        row("Tyler Smith", "0282e74e-3ee7-46b7-a93d-f2e6c1310ac1", 1_000, "2026-12-08T01:34:34Z"),
      ],
    },
    searched: {},
  };
  const dec6Team = {
    page: {
      ...myTeam.page,
      capacity: { "G-LEAGUE": { max: 10, used: 6 }, "TWO-WAY UNIT": { max: 3, used: 0 }, "15-MAN ROSTER": { max: 15, used: 12 } },
      units: [
        {
          unit: "g-league",
          contracts: [
            ...myTeam.page.units[0]!.contracts,
            { id: "906977fc-50a7-471f-aff5-a2787f0103c3", name: "Zuby Ejiofor", tags: ["UP/DOWN ELIG"] },
            { id: "5182e738-ccff-47b3-b09d-7d7a8534f836", name: "Darryn Peterson", tags: ["UP/DOWN ELIG"] },
          ],
        },
      ],
    },
  };
  const dec5Lists = { lists: { stash: [pick("Kennedy Chandler", 459, 47), pick("Lachlan Olbrich", 357, 0), pick("Tyler Smith", 345, 0), pick("Adama Bal", 397, 0)], helpNow: [] } };
  const NOW7 = new Date("2026-12-08T01:42:55Z");

  it("puts the three best wins up for two-way on Kyle's to-do and places the Nunez raise by itself", async () => {
    const h = await openMemoryDb();
    try {
      const { db } = h;
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { gleague_bid: "recommend", two_way: "recommend" } } as never });
      await snap(db, "fods-my-team", "2026-12-07T07:39:18.632Z", dec6Team);
      // The night's list after the wins no longer carries them: their values come from the week's earlier list.
      await snap(db, "hawks-free-agents", "2026-12-06T07:39:26Z", dec5Lists);
      await snap(db, "hawks-free-agents", "2026-12-08T01:00:00Z", { lists: { stash: [pick("Adama Bal", 397, 0)], helpNow: [] } });
      await snap(db, GLEAGUE_READ_KIND, "2026-12-07T07:39:21.409Z", dec6Read);
      // The 5:42 PM run pushed the five wins under the page's round time (to the second): not pushed again.
      await snap(db, GLEAGUE_PUSHED_KIND, "2026-12-08T01:42:55Z", { ids: ["kennedychandler:2026-12-07T01:33:26.000Z:won", "trentynflowers:2026-12-07T01:33:26.000Z:won", "ulrichchomche:2026-12-07T01:33:26.000Z:won", "lachlanolbrich:2026-12-07T01:34:34.000Z:won", "tylersmith:2026-12-07T01:34:34.000Z:won"] });
      const pushes: Array<{ title: string; body: string }> = [];
      const started: string[] = [];
      const deps = { now: NOW7, policy, messages: feed, notify: async (p: { title: string; body: string }) => void pushes.push(p), start: async (id: string) => void started.push(id) };
      const r = await planGleagueRun(db, deps);
      expect(r.plan?.twoWays.map((t) => t.player)).toEqual(["Kennedy Chandler", "Lachlan Olbrich", "Tyler Smith"]);
      expect(r.plan?.bids.map((b) => [b.player, b.amount, b.kind])).toEqual([["Juan Nunez", 4_000, "raise"]]);
      const rows = await db.select().from(actions).where(eq(actions.leagueId, "hawks"));
      expect(rows.filter((x) => x.type === "two_way").map((x) => [(x.payload as { player: string }).player, x.status])).toEqual([
        ["Kennedy Chandler", "awaiting_approval"],
        ["Lachlan Olbrich", "awaiting_approval"],
        ["Tyler Smith", "awaiting_approval"],
      ]);
      const raise = rows.find((x) => x.type === "gleague_bid");
      // The raise goes alone by its payload's mark (audit Dec 22 H-03), which nothing can rewrite.
      expect(raise).toMatchObject({ status: "submitted", payload: { player: "Juan Nunez", amount: 4_000, fodsId: "b702eb53-ef96-42d7-936b-82ef47ede2b9", goesAlone: true } });
      expect(started).toEqual([raise!.id]);
      // The raise is on its way by itself: the push says so and counts only the switches as waiting on Kyle (audit U-06).
      expect(pushes.map((p) => p.title)).toEqual(["Hawks G League: 3 two-way switches to approve; raising Juan Nunez to $4,000 by itself"]);
      expect(pushes[0]?.body).toMatch(/• Raising to \$4,000 on Juan Nunez by itself \(your rule\)/);
      expect(pushes[0]?.body).toMatch(/Approve the others on the to-do; nothing else is placed on FODS without it\./);
      expect(pushes[0]?.body).toMatch(/The raise goes to FODS by itself/);
      // The next hour: nothing new, and no fourth switch (Flowers, Chomche) while three wait on Kyle.
      const again = await planGleagueRun(db, { ...deps, now: new Date(NOW7.getTime() + 3_600_000) });
      expect(again.plan?.twoWays).toEqual([]);
      expect(again.plan?.bids).toEqual([]);
      expect(await db.select().from(actions).where(eq(actions.leagueId, "hawks"))).toHaveLength(4);
    } finally {
      await h.close();
    }
  });
});

describe("an ended auction is pushed once (audit Dec 27 2026, BUG-002, BUG-008)", () => {
  const post = (id: string, at: string, text: string) => ({ id, at, text, channelName: "gleaguebidding" });
  const bid = (id: string, at: string, team: string, amount: string, player: string) => post(id, at, `:money_with_wings: *${team}* bid ${amount} on *${player}* (G-League FA) — high bid until x`);
  const run = async (db: Db, now: string, messages: ReturnType<typeof post>[]) => {
    const pushes: Array<{ title: string; body: string }> = [];
    await planGleagueRun(db, { now: new Date(now), policy, messages, notify: async (p: { title: string; body: string }) => void pushes.push(p) });
    // Only the results push (My Team's age has its own notice here).
    return pushes.filter((p) => /auctions? settled/.test(p.title));
  };

  it("an old bid post leaving the 21-day feed does not push the same result again", async () => {
    const h = await setup();
    try {
      // Juan Nunez as the live record showed it: three posts before the Lakers' signing; each one older than 21 days
      // used to leave the feed and give the round a new id, so "Lost Juan Nunez" rang again on Dec 27.
      const feed = [
        bid("n1", "2026-12-07T01:33:26.591Z", "Atlanta Hawks", "$1,000", "Juan Nunez"),
        bid("n2", "2026-12-07T20:08:07.247Z", "Los Angeles Lakers", "$3,000", "Juan Nunez"),
        bid("n3", "2026-12-07T23:10:00.000Z", "Atlanta Hawks", "$4,000", "Juan Nunez"),
        bid("n4", "2026-12-08T10:00:00.000Z", "Los Angeles Lakers", "$10,000", "Juan Nunez"),
        post("n5", "2026-12-09T12:00:00.000Z", ":white_check_mark: *Los Angeles Lakers* signed *Juan Nunez* to a G-League contract ($10,000)"),
      ];
      const first = await run(h.db, "2026-12-09T13:00:00Z", feed);
      expect(first.map((p) => p.body)).toEqual(["• Lost Juan Nunez: Los Angeles Lakers won him at $10,000 (your bid $4,000)."]);
      // The same hour with the first post, then the first two, gone from the feed: nothing new.
      expect(await run(h.db, "2026-12-09T14:00:00Z", feed.slice(1))).toEqual([]);
      expect(await run(h.db, "2026-12-09T15:00:00Z", feed.slice(2))).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it("a result pushed under the id of before the fix is not pushed again, and one settled days ago is never pushed", async () => {
    const h = await setup();
    try {
      const feed = [
        bid("m1", "2026-12-08T01:00:00.000Z", "Atlanta Hawks", "$2,000", "Tobi Lawal"),
        post("m2", "2026-12-09T02:00:00.000Z", ":white_check_mark: *Atlanta Hawks* signed *Tobi Lawal* to a G-League contract ($2,000)"),
      ];
      await snap(h.db, GLEAGUE_PUSHED_KIND, "2026-12-09T02:30:00Z", { ids: ["tobilawal:2026-12-08T01:00:00.000Z:won"] });
      expect(await run(h.db, "2026-12-09T03:00:00Z", feed)).toEqual([]);
      // Carried over under the new id: a later run without the first post stays quiet too.
      expect(await run(h.db, "2026-12-09T04:00:00Z", feed.slice(1))).toEqual([]);
      // Never pushed, but settled more than three days ago (the jobs were down): not news any more.
      const h2 = await setup();
      try {
        expect(await run(h2.db, "2026-12-12T03:00:00Z", feed)).toEqual([]);
      } finally {
        await h2.close();
      }
    } finally {
      await h.close();
    }
  });

  it("a later round for the same player does not re-send the old result as \"another team\"", async () => {
    const h = await setup();
    try {
      const feed = [
        bid("g1", "2026-12-10T01:00:00.000Z", "Atlanta Hawks", "$2,000", "Sam Guard"),
        bid("g2", "2026-12-10T05:00:00.000Z", "Boston Celtics", "$4,000", "Sam Guard"),
        post("g3", "2026-12-11T06:00:00.000Z", ":white_check_mark: *Boston Celtics* signed *Sam Guard* to a G-League contract ($4,000)"),
      ];
      expect((await run(h.db, "2026-12-11T07:00:00Z", feed)).map((p) => p.body)).toEqual(["• Lost Sam Guard: Boston Celtics won him at $4,000 (your bid $2,000)."]);
      // Released the same day and bid on by the Bulls: their round is not the Hawks' and says nothing.
      const later = [...feed, post("g4", "2026-12-11T09:00:00.000Z", ":wave: *Boston Celtics* released *Sam Guard* to free agency"), bid("g5", "2026-12-11T10:00:00.000Z", "Chicago Bulls", "$1,000", "Sam Guard")];
      expect(await run(h.db, "2026-12-11T11:00:00Z", later)).toEqual([]);
    } finally {
      await h.close();
    }
  });
});

describe("pushedBefore", () => {
  it("matches the same ending of the same round to within two minutes, never another round or ending", () => {
    const done = new Set(["kennedychandler:2026-12-07T01:33:26.000Z:won"]);
    expect(pushedBefore(done, "kennedychandler:2026-12-07T01:33:26.592Z:won")).toBe(true);
    expect(pushedBefore(done, "kennedychandler:2026-12-07T01:33:26.592Z:lost")).toBe(false);
    expect(pushedBefore(done, "kennedychandler:2026-12-09T01:33:26.592Z:won")).toBe(false);
    expect(pushedBefore(done, "juannunez:2026-12-07T01:33:26.600Z:won")).toBe(false);
  });
});
