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
import { actions, leagues, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { and, eq } from "drizzle-orm";
import { GLEAGUE_READ_KIND, candidatesFrom, executeGleagueSubmitted, planGleagueRun, rosterFrom } from "../src/lib/hawks-gleague";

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
    expect(candidatesFrom(freeAgents as never, read as never)).toEqual([
      { name: "Tobi Lawal", competeValue: 327, perGame: 4, age: 24, nbaGames: { games: 8, complete: true }, onFodsList: true, fodsId: "29af8f2a-a889-4b82-b1b8-f802ad41896d" },
      { name: "Killian Hayes", competeValue: 249, perGame: 4, age: 24 },
    ]);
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
      await planGleagueRun(db, deps);
      expect(await bids(db)).toHaveLength(1);
      expect(pushes).toHaveLength(1);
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
      const r = await executeGleagueSubmitted(db, { browser: () => browser, now: NOW, policy });
      expect(r).toMatchObject([{ actionId: row!.id, outcome: "confirmed", posted: true }]);
      expect(browser.posts).toEqual([{ url: GLEAGUE_BID_URL, body: { player_id: "29af8f2a-a889-4b82-b1b8-f802ad41896d", team_id: HAWKS_TEAM_ID, amount: "1000", encoding: "multipart" } }]);
      expect((await bids(db))[0]?.status).toBe("confirmed");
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
