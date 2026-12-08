/**
 * G-League drops (Kyle, Dec 7 2026: yes to the cloud dropping G-League players, each on his Approve): a named drop
 * becomes one row on his to-do with one push, never twice; only a G-League signing the Hawks won is ever dropped (never
 * a league-drafted player, a two-way or Peterson); a named player is never bid on again. On PGlite.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RecordedBrowser, WAIVE_URL, waiveUrl } from "@fa/connector-fods";
import { DEFAULT_GLEAGUE_POLICY } from "@fa/planner";
import { actions, history, leagues, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { and, eq } from "drizzle-orm";
import { GLEAGUE_PLAN_KIND, GLEAGUE_READ_KIND, executeGleagueSubmitted, gleagueOutcomePush, gleaguePolicy } from "../src/lib/hawks-gleague";
import { DROP_TYPE, dropTarget, gleagueDrops, recordGleagueDrops } from "../src/lib/hawks-gleague-drops";

type Db = Awaited<ReturnType<typeof openMemoryDb>>["db"];
let n = 0;
const snap = (db: Db, kind: string, at: string, payload: Record<string, unknown>) =>
  db.insert(snapshots).values({ id: `d${++n}`, leagueId: "hawks", source: "test", kind, periodKey: at.slice(0, 10), fetchedAt: new Date(at), sha256: "x", payload });
const NOW = new Date("2026-12-08T03:00:00Z");
const CHOMCHE = "7f559d1d-0890-4042-8e28-d909b034f6ee";
const chomche = { player: "Ulrich Chomche", source: "Kyle, Dec 7 2026: card pick \"Drop Chomche\"" };

/** My Team of Sun Dec 6, 11:39 PM PST: six G-League contracts, all league-drafted or sent down. */
const myTeam = {
  page: {
    gLeagueBudget: 100_000,
    capacity: { "G-LEAGUE": { max: 10, used: 6 }, "TWO-WAY UNIT": { max: 3, used: 0 } },
    units: [
      {
        unit: "g-league",
        contracts: [
          { id: "586f57e9-96f6-4e47-8bd1-810e05981887", name: "Narcisse Ngoy", tags: ["UP/DOWN ELIG"] },
          { id: "5182e738-ccff-47b3-b09d-7d7a8534f836", name: "Darryn Peterson", tags: ["UP/DOWN ELIG"] },
        ],
      },
    ],
  },
};
/** FODS's G-League page of Dec 6: the Hawks lead on Chomche at $1,000 (won Mon Dec 7, 5:37 PM PST). */
const read = {
  readAt: "2026-12-07T07:39:21Z",
  page: { periodOpen: true, budget: { team: "Atlanta Hawks", budget: 100_000, committed: 9_000, available: 91_000 }, live: [{ id: CHOMCHE, name: "Ulrich Chomche", pos: "C", high: 1000, leader: "Atlanta Hawks" }] },
  searched: {},
};
const plan = { date: "2026-12-07", standing: [{ player: "Ulrich Chomche", status: "won", high: 1000 }], bids: [], twoWays: [], notes: [] };

async function setup(automation: Record<string, string> = { gleague_drop: "recommend" }) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation } as never });
  await snap(h.db, "fods-my-team", "2026-12-07T07:39:18Z", myTeam);
  await snap(h.db, GLEAGUE_READ_KIND, "2026-12-07T07:39:21Z", read);
  await snap(h.db, GLEAGUE_PLAN_KIND, "2026-12-08T02:42:55Z", plan);
  return h;
}
const drops = (db: Db) => db.select().from(actions).where(and(eq(actions.leagueId, "hawks"), eq(actions.type, DROP_TYPE)));

describe("who a named drop may reach", () => {
  const players = myTeam.page.units[0]!.contracts.map((c) => ({ ...c, unit: "g-league" as const }));
  it("a G-League signing the Hawks just won, by his FODS id from the auctions", () => {
    expect(dropTarget(chomche, { players, read: read as never, won: ["Ulrich Chomche"] })).toEqual({ fodsId: CHOMCHE, via: "won at auction (My Team not read since)" });
    expect(dropTarget(chomche, { players: [...players, { id: CHOMCHE, name: "Ulrich Chomche", tags: [], unit: "g-league" }] })).toEqual({ fodsId: CHOMCHE, via: "My Team" });
  });

  it("never a league-drafted player, a two-way, Peterson, or a player not on the Hawks", () => {
    expect(dropTarget({ player: "Narcisse Ngoy", source: "x" }, { players })).toMatchObject({ skip: expect.stringMatching(/league-drafted/) });
    expect(dropTarget({ player: "Darryn Peterson", source: "x" }, { players })).toMatchObject({ skip: expect.stringMatching(/never dropped/) });
    expect(dropTarget(chomche, { players: [{ id: CHOMCHE, name: "Ulrich Chomche", tags: [], unit: "two-way" }] })).toMatchObject({ skip: expect.stringMatching(/two-way/) });
    expect(dropTarget(chomche, { players })).toMatchObject({ skip: expect.stringMatching(/not a Hawks G-League player/) });
  });

  it("reads Kyle's named drops with his words, and refuses one without them", () => {
    expect(gleagueDrops(() => ({ gLeague: { drop: [chomche] } }))).toEqual([chomche]);
    expect(gleagueDrops(() => ({ gLeague: {} }))).toEqual([]);
    expect(() => gleagueDrops(() => ({ gLeague: { drop: [{ player: "Ulrich Chomche" }] } }))).toThrow(/Kyle's words/);
  });

  it("a named player is never bid on again", () => {
    const p = gleaguePolicy(() => ({ gLeague: { ...DEFAULT_GLEAGUE_POLICY, drop: [chomche] } as never }));
    expect(p.exclude).toContain("Ulrich Chomche");
  });

  it("the real front-office.json reads (no named drop now: Chomche was waived by hand, Dec 7 2026)", () => {
    expect(gleagueDrops()).toEqual([]);
  });
});

describe("the drop on Kyle's to-do", () => {
  it("one row behind Approve and one push, never twice", async () => {
    const { db, close } = await setup();
    try {
      const pushes: Array<{ title: string; body: string }> = [];
      const armed: string[] = [];
      const deps = { now: NOW, drops: [chomche], notify: async (p: { title: string; body: string }) => void pushes.push(p), arm: async (id: string) => void armed.push(id) };
      const r = await recordGleagueDrops(db, deps);
      expect(r.recorded).toHaveLength(1);
      const [row] = await drops(db);
      expect(row).toMatchObject({ status: "awaiting_approval", payload: { player: "Ulrich Chomche", fodsId: CHOMCHE } });
      expect(armed).toEqual([row!.id]);
      expect(pushes).toEqual([{ title: "Hawks G League: drop Ulrich Chomche?", body: expect.stringMatching(/Approve on the to-do/), path: "/" }]);
      // The next hour: the row is open, so nothing new.
      expect((await recordGleagueDrops(db, { ...deps, now: new Date(NOW.getTime() + 3_600_000) })).recorded).toEqual([]);
      expect(await drops(db)).toHaveLength(1);
      expect(pushes).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("once he is dropped, never asked again while My Team still lists him", async () => {
    const { db, close } = await setup();
    try {
      const deps = { now: NOW, drops: [chomche], notify: async () => undefined };
      await recordGleagueDrops(db, deps);
      const [row] = await drops(db);
      await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
      await transition(db, { actionId: row!.id, from: "submitted", to: "confirmed", actor: "executor:fods-gleague", note: "re-read: off the Hawks", platformRef: `fods:player:${CHOMCHE}:waived` });
      const later = await recordGleagueDrops(db, { ...deps, now: new Date(NOW.getTime() + 2 * 86_400_000) });
      expect(later.recorded).toEqual([]);
      expect(later.notes).toContain("Ulrich Chomche: dropped already");
      expect((await history(db, row!.id)).map((e) => e.toStatus)).toEqual(["proposed", "awaiting_approval", "submitted", "confirmed"]);
    } finally {
      await close();
    }
  });

  it("with no level set, the row is Kyle's to make by hand (alerted), never sent", async () => {
    const { db, close } = await setup({});
    try {
      await recordGleagueDrops(db, { now: NOW, drops: [chomche], notify: async () => undefined });
      expect((await drops(db)).map((r) => r.status)).toEqual(["alerted"]);
    } finally {
      await close();
    }
  });
});

describe("an approved drop on FODS", () => {
  const root = join(import.meta.dirname, "..", "..", "..");
  const waive = readFileSync(join(root, "fixtures/hawks/fods/waive-2026-12-07-chomche.html"), "utf8");
  const playerUrl = `https://frontofficedynastysports.com/nba/player/${CHOMCHE}`;
  const player = "<html><body>YOU OWN THIS TEAM</body></html>";

  async function approved(db: Db) {
    await recordGleagueDrops(db, { now: NOW, drops: [chomche], notify: async () => undefined });
    const [row] = await drops(db);
    await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    return row!.id;
  }

  it("sends the waive to his agent from FODS's page, confirms it from the re-read and keeps the pages after", async () => {
    const { db, close } = await setup();
    try {
      const id = await approved(db);
      const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: player }, (_u, _f, pages) => {
        pages.set(waiveUrl(CHOMCHE), "<html><body>WAIVING Ulrich Chomche F · current team: Atlanta Hawks <p>Waive request pending with his agent.</p></body></html>");
        return '<script>showToast("Waive request sent", "success");</script>';
      });
      const [r] = await executeGleagueSubmitted(db, { browser: () => b, now: NOW, policy: DEFAULT_GLEAGUE_POLICY });
      expect(r).toMatchObject({ actionId: id, type: "gleague_drop", outcome: "confirmed", posted: true });
      expect(b.posts).toEqual([{ url: WAIVE_URL, body: { player_id: CHOMCHE, notes: "", dm_2026: "0", encoding: "urlencoded" } }]);
      const [row] = await drops(db);
      expect(row).toMatchObject({ status: "confirmed", platformRef: expect.stringMatching(new RegExp(`^fods:player:${CHOMCHE}:waived @ `)) });
      const kept = await db.select().from(snapshots).where(eq(snapshots.kind, "fods-page"));
      expect(kept.map((k) => k.periodKey).sort()).toEqual(["after-waive:/nba/player/" + CHOMCHE, "after-waive:/nba/waive", "after-waive:/nba/waive?player=" + CHOMCHE].sort());
      expect(gleagueOutcomePush(r!, "Ulrich Chomche")).toMatchObject({ title: "Hawks G League: Ulrich Chomche dropped" });
    } finally {
      await close();
    }
  });

  it("nothing runs without Kyle's Approve, and a level turned off fails the row without posting", async () => {
    const { db, close } = await setup();
    try {
      await recordGleagueDrops(db, { now: NOW, drops: [chomche], notify: async () => undefined });
      const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: player });
      expect(await executeGleagueSubmitted(db, { browser: () => b, now: NOW, policy: DEFAULT_GLEAGUE_POLICY })).toEqual([]);
      await db.update(leagues).set({ settings: { automation: { gleague_drop: "off" } } as never }).where(eq(leagues.id, "hawks"));
      const [row] = await drops(db);
      await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
      const [r] = await executeGleagueSubmitted(db, { browser: () => b, now: NOW, policy: DEFAULT_GLEAGUE_POLICY });
      expect(r).toMatchObject({ outcome: "failed", note: expect.stringMatching(/nothing was posted/) });
      expect(b.posts).toEqual([]);
    } finally {
      await close();
    }
  });
});
