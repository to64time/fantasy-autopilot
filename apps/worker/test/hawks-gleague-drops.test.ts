/**
 * G-League drops (Kyle, Dec 7 2026: yes to the cloud dropping G-League players, each on his Approve): a named drop
 * becomes one row on his to-do with one push, never twice; only a G-League signing the Hawks won is ever dropped (never
 * a league-drafted player, a two-way or Peterson); a named player is never bid on again. On PGlite.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RecordedBrowser, WAIVE_URL, parseCapTablePage, parseMyTeamPage, waiveUrl, withCapTableContracts } from "@fa/connector-fods";
import { DEFAULT_GLEAGUE_POLICY } from "@fa/planner";
import { actions, autopilotDecisions, history, leagues, openExceptions, recordIntent, resumeEverything, snapshots, stopEverything, transition } from "@fa/db";
import { insertActions, openMemoryDb } from "@fa/db/testing";
import { and, eq } from "drizzle-orm";
import { GLEAGUE_PLAN_KIND, GLEAGUE_READ_KIND, contractSalaried, dropBlocked, executeGleagueSubmitted, gleagueMyTeam, gleagueOutcomePush, gleaguePolicy, planGleagueRun, rosterFrom, twoWayBlocked } from "../src/lib/hawks-gleague";
import { DROP_TYPE, dropTarget, gleagueDrops, recordGleagueDrops } from "../src/lib/hawks-gleague-drops";

type Db = Awaited<ReturnType<typeof openMemoryDb>>["db"];
let n = 0;
const snap = (db: Db, kind: string, at: string, payload: Record<string, unknown>) =>
  db.insert(snapshots).values({ id: `d${++n}`, leagueId: "hawks", source: "test", kind, periodKey: at.slice(0, 10), fetchedAt: new Date(at), sha256: "x", payload });
const NOW = new Date("2026-12-08T03:00:00Z");
const CHOMCHE = "7f559d1d-0890-4042-8e28-d909b034f6ee";
const chomche = { player: "Ulrich Chomche", source: "Kyle, Dec 7 2026: card pick \"Drop Chomche\"" };

/** My Team's contract years as FODS shows them (Dec 28 2026 read): a rookie deal carries salaries, a bid contract none. */
const ROOKIE_DEAL = [{ season: "2026-27", salary: 2_000_000 }, { season: "2027-28", salary: 2_100_000 }];
const BID_CONTRACT = [{ season: "2026-27", salary: null }, { season: "2027-28", salary: null }];
/** My Team of Sun Dec 6, 11:39 PM PST: six G-League contracts, all league-drafted or sent down. */
const myTeam = {
  page: {
    gLeagueBudget: 100_000,
    capacity: { "G-LEAGUE": { max: 10, used: 6 }, "TWO-WAY UNIT": { max: 3, used: 0 } },
    units: [
      {
        unit: "g-league",
        contracts: [
          { id: "586f57e9-96f6-4e47-8bd1-810e05981887", name: "Narcisse Ngoy", tags: ["UP/DOWN ELIG"], years: ROOKIE_DEAL },
          { id: "5182e738-ccff-47b3-b09d-7d7a8534f836", name: "Darryn Peterson", tags: ["UP/DOWN ELIG"], years: ROOKIE_DEAL },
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
  const player = "<html><head><title>Ulrich Chomche - Front Office Dynasty</title></head><body>YOU OWN THIS TEAM</body></html>";

  async function approved(db: Db) {
    // My Team read after the win: the executor checks his contract on it before the waive is sent (audit B-07).
    await snap(db, "fods-my-team", "2026-12-08T02:50:00Z", { page: { ...myTeam.page, units: [{ unit: "g-league", contracts: [...myTeam.page.units[0]!.contracts, { id: CHOMCHE, name: "Ulrich Chomche", tags: [], years: BID_CONTRACT }] }] } });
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

  it("a named drop is checked against My Team again when it is sent, and closed when the read cannot answer (audit B-07)", async () => {
    const { db, close } = await setup();
    try {
      // Approved on the auction's word; My Team has not been read since the win, so his contract is not on record.
      await recordGleagueDrops(db, { now: NOW, drops: [chomche], notify: async () => undefined });
      const [row] = await drops(db);
      await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
      const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: player });
      const [r] = await executeGleagueSubmitted(db, { browser: () => b, now: NOW, policy: DEFAULT_GLEAGUE_POLICY });
      expect(r).toMatchObject({ outcome: "failed", posted: false, note: expect.stringMatching(/not on My Team's last read.*nothing was posted/) });
      expect(b.posts).toEqual([]);
      expect(await dropBlocked(db, "Narcisse Ngoy", NOW)).toMatch(/rookie deal or Peterson: never dropped/);
      expect(await dropBlocked(db, "Darryn Peterson", NOW)).toMatch(/never dropped/);
      // A read whose rows carry no tag list cannot rule a rookie deal out; an empty list on a full read can.
      await snap(db, "fods-my-team", "2026-12-08T02:50:00Z", { page: { units: [{ unit: "g-league", contracts: [{ id: CHOMCHE, name: "Ulrich Chomche" }] }, { unit: "two-way", contracts: [{ id: "t1", name: "Two Way", tags: [] }] }] } });
      expect(await dropBlocked(db, "Ulrich Chomche", NOW)).toMatch(/no contract tags/);
      expect(await dropBlocked(db, "Two Way", NOW)).toMatch(/not on a G-League contract/);
      await snap(db, "fods-my-team", "2026-12-08T02:55:00Z", { page: { units: [{ unit: "g-league", contracts: [{ id: CHOMCHE, name: "Ulrich Chomche", tags: [], years: BID_CONTRACT }] }] } });
      expect(await dropBlocked(db, "Ulrich Chomche", NOW)).toBeUndefined();
      // The same read three days on is too old to answer.
      expect(await dropBlocked(db, "Ulrich Chomche", new Date(NOW.getTime() + 3 * 86_400_000))).toMatch(/over two days ago/);
    } finally {
      await close();
    }
  });

  it("by contract, not by badge: a rookie deal past its UP/DOWN window, a read with no contract years and an untouchable name are never dropped (audit BUG-040)", async () => {
    const { db, close } = await setup();
    try {
      // The Dec 28 2026 read: a bid signing shows no salary in any year; a drafted rookie's deal shows his salaries.
      expect(contractSalaried({ salary: null, years: BID_CONTRACT })).toBe(false);
      expect(contractSalaried({ salary: 6_001_080, years: [{ salary: 6_001_080 }, { salary: 6_301_440 }] })).toBe(true);
      expect(contractSalaried({ salary: null, years: [{ salary: null }, { salary: 8_200_000 }] })).toBe(true);
      expect(contractSalaried({})).toBeUndefined();
      await snap(db, "fods-my-team", "2026-12-08T02:50:00Z", {
        page: {
          capacity: myTeam.page.capacity,
          gLeagueBudget: 100_000,
          units: [
            {
              unit: "g-league",
              contracts: [
                // Past the 2-year window FODS takes the UP/DOWN ELIG badge off; the rookie deal runs on.
                { id: "f52c3110-44e1-4e6a-9ca8-31345d4704d4", name: "Trentyn Flowers", tags: [], years: ROOKIE_DEAL },
                { id: CHOMCHE, name: "Ulrich Chomche", tags: [] },
                { id: "906977fc-50a7-471f-aff5-a2787f0103c3", name: "Zuby Ejiofor", tags: [], years: BID_CONTRACT },
              ],
            },
          ],
        },
      });
      expect(await dropBlocked(db, "Trentyn Flowers", NOW)).toMatch(/NBA salary.*never dropped/);
      expect(await dropBlocked(db, "Ulrich Chomche", NOW)).toMatch(/no contract years/);
      expect(await dropBlocked(db, "Zuby Ejiofor", NOW)).toMatch(/untouchable/);
      const roster = rosterFrom((await gleagueMyTeam(db))?.payload, undefined);
      expect(roster?.players.map((p) => [p.name, p.salaried])).toEqual([
        ["Trentyn Flowers", true],
        ["Ulrich Chomche", undefined],
        ["Zuby Ejiofor", false],
      ]);
      expect(dropTarget({ player: "Trentyn Flowers", source: "x" }, { players: roster!.players })).toMatchObject({ skip: expect.stringMatching(/salaried contract/) });
      expect(dropTarget({ player: "Zuby Ejiofor", source: "x" }, { players: roster!.players, untouchable: ["Zuby Ejiofor"] })).toMatchObject({ skip: expect.stringMatching(/never dropped/) });
    } finally {
      await close();
    }
  });

  it("a waive that may have gone stops the rest of the same pass: the next approved drop is not sent (audit BUG-019)", async () => {
    const { db, close } = await setup();
    try {
      const SMITH = "0282e74e-3ee7-46b7-a93d-f2e6c1310ac1";
      const bidSigning = (id: string, name: string) => ({ id, name, tags: [], years: BID_CONTRACT });
      await snap(db, "fods-my-team", "2026-12-08T02:50:00Z", { page: { ...myTeam.page, units: [{ unit: "g-league", contracts: [...myTeam.page.units[0]!.contracts, bidSigning(CHOMCHE, "Ulrich Chomche"), bidSigning(SMITH, "Tyler Smith")] }] } });
      await recordGleagueDrops(db, { now: NOW, drops: [chomche, { player: "Tyler Smith", source: "x" }], notify: async () => undefined });
      for (const row of await drops(db)) await transition(db, { actionId: row.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
      const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [waiveUrl(SMITH)]: waive, [playerUrl]: player }, () => {
        throw new Error("net::ERR_TIMED_OUT");
      });
      const out = await executeGleagueSubmitted(db, { browser: () => b, now: NOW, policy: DEFAULT_GLEAGUE_POLICY });
      expect(out.map((r) => r.outcome)).toEqual(["failed", "skipped"]);
      expect(out[0]).toMatchObject({ posted: true, note: expect.stringMatching(/unverified/) });
      expect(out[1]?.note).toMatch(/open exception\(s\) hold automation: unverified-write/);
      expect(b.posts).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("a waive FODS did not answer is failed as unverified and holds the Hawks' automation, never confirmed (audits B-03, B-26)", async () => {
    const { db, close } = await setup();
    try {
      await approved(db);
      const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: player }, () => {
        throw new Error("net::ERR_TIMED_OUT");
      });
      const [r] = await executeGleagueSubmitted(db, { browser: () => b, now: NOW, policy: DEFAULT_GLEAGUE_POLICY });
      expect(r).toMatchObject({ outcome: "failed", posted: true, note: expect.stringMatching(/unverified/) });
      expect((await drops(db))[0]).toMatchObject({ status: "failed" });
      expect((await openExceptions(db, "hawks")).map((e) => e.kind)).toEqual(["unverified-write"]);
    } finally {
      await close();
    }
  });

  it("a row whose FODS id is not a uuid is closed unsent, and no page is opened (audit S-05)", async () => {
    const { db, close } = await setup();
    try {
      const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2026, date: "2026-12-07" }, type: DROP_TYPE, payload: { player: "Ulrich Chomche", fodsId: "../admin/players" }, actor: "test", explanation: { summary: "a row with free text for its id" } });
      const id = rec.action.id;
      await transition(db, { actionId: id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      await transition(db, { actionId: id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
      let opened = 0;
      const [r] = await executeGleagueSubmitted(db, { browser: () => (opened++, new RecordedBrowser({})), now: NOW, policy: DEFAULT_GLEAGUE_POLICY });
      expect(r).toMatchObject({ actionId: id, outcome: "failed", posted: false, note: expect.stringMatching(/not a FODS player id; nothing was posted/) });
      expect(opened).toBe(0);
      expect(() => waiveUrl("../admin/players")).toThrow(/not a FODS id/);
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

describe("the auto drop after a win (Kyle, Dec 7: \"if you find better players and win the bid auto drop the worst player\")", () => {
  const H = "Atlanta Hawks";
  const root = join(import.meta.dirname, "..", "..", "..");
  const waive = readFileSync(join(root, "fixtures/hawks/fods/waive-2026-12-07-chomche.html"), "utf8");
  const playerUrl = `https://frontofficedynastysports.com/nba/player/${CHOMCHE}`;
  const NGOY = "586f57e9-96f6-4e47-8bd1-810e05981887";
  const POLICY = { ...DEFAULT_GLEAGUE_POLICY, fillTo: 10, twoWays: 0, openingBid: 2_000, raiseStep: 2_000, maxBid: 15_000, autoSwap: true };
  const contract = (id: string, name: string, tags: string[] = []) => ({ id, name, tags, years: tags.length ? ROOKIE_DEAL : BID_CONTRACT });
  /** A full unit: six league-drafted players and four bid signings, Chomche the weakest of those. */
  const full = {
    page: {
      gLeagueBudget: 93_000,
      capacity: { "G-LEAGUE": { max: 10, used: 10 }, "TWO-WAY UNIT": { max: 3, used: 0 } },
      units: [
        {
          unit: "g-league",
          contracts: [
            contract(NGOY, "Narcisse Ngoy", ["UP/DOWN ELIG"]),
            contract("292f0729-4140-445b-a9d2-a2cd792aae9c", "Noa Essengue", ["UP/DOWN ELIG"]),
            contract("e77545f2-2a88-41e9-b83a-ba03b89aebbc", "Malique Lewis", ["UP/DOWN ELIG"]),
            contract("9e8ad09d-8ca3-4c70-92dc-ea8b18c165b7", "Vsevolod Ishchenko", ["UP/DOWN ELIG"]),
            contract("906977fc-50a7-471f-aff5-a2787f0103c3", "Zuby Ejiofor", ["UP/DOWN ELIG"]),
            contract("5182e738-ccff-47b3-b09d-7d7a8534f836", "Darryn Peterson", ["UP/DOWN ELIG"]),
            contract("8b89f3a7-72bd-45f0-9c0c-54dfa431744f", "Kennedy Chandler"),
            contract("48f3634e-ca20-4d47-9b8a-ed22c50876ce", "Lachlan Olbrich"),
            contract("0282e74e-3ee7-46b7-a93d-f2e6c1310ac1", "Tyler Smith"),
            contract(CHOMCHE, "Ulrich Chomche"),
          ],
        },
      ],
    },
  };
  // The night's list carries every valued free agent (`values`), the signings included; Ishchenko's is the lowest.
  const lists = {
    lists: {
      stash: [],
      helpNow: [],
      values: [
        { name: "Kennedy Chandler", age: 24, competeValue: 459 },
        { name: "Lachlan Olbrich", age: 23, competeValue: 357 },
        { name: "Tyler Smith", age: 22, competeValue: 345 },
        { name: "Ulrich Chomche", age: 20, competeValue: 100 },
        { name: "Vsevolod Ishchenko", age: 24, competeValue: 20 },
      ],
    },
  };
  const feed = [
    { id: "n1", at: "2026-12-08T02:42:00Z", text: `:money_with_wings: *${H}* bid $4,000 on *Juan Nunez* (G-League FA) — high bid until x`, channelName: "gleaguebidding" },
    { id: "n2", at: "2026-12-09T02:45:00Z", text: `:pen: *${H}* signed *Juan Nunez* to a G-League contract ($4,000)`, channelName: "rostertransactions" },
  ];
  const AFTER = new Date("2026-12-09T03:42:00Z"); // Tue Dec 8, 7:42 PM PST

  async function won() {
    const h = await openMemoryDb();
    await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { gleague_bid: "recommend", two_way: "recommend", gleague_drop: "recommend" } } as never });
    // Read before the wall clock (a row's updatedAt is the database's own time): a drop made since counts as in flight.
    await snap(h.db, "fods-my-team", "2026-12-07T07:40:00Z", full);
    await snap(h.db, "hawks-free-agents", "2026-12-08T07:39:00Z", lists);
    return h;
  }

  it("drops the weakest bid signing by itself after the win (never the one won, never a rookie deal), and never twice", async () => {
    const { db, close } = await won();
    try {
      const pushes: Array<{ title: string; body: string }> = [];
      const started: string[] = [];
      const deps = { now: AFTER, policy: POLICY, messages: feed, notify: async (p: { title: string; body: string }) => void pushes.push(p), start: async (id: string) => void started.push(id) };
      const r = await planGleagueRun(db, deps);
      expect(r.plan?.drops?.map((d) => [d.player, d.fodsId])).toEqual([["Ulrich Chomche", CHOMCHE]]);
      const [row] = await drops(db);
      expect(row).toMatchObject({ status: "submitted", payload: { player: "Ulrich Chomche", fodsId: CHOMCHE }, explanation: expect.objectContaining({ autoSwap: true }) });
      expect(started).toEqual([row!.id]);
      expect(pushes.map((p) => p.title)).toEqual(["Hawks G League: dropping Ulrich Chomche after a win", "Hawks G League: 1 auction settled"]);
      expect(pushes[1]?.body).toBe("• Won Juan Nunez for $4,000: he joins the G League unit.");
      // The next hour, the drop still on its way: no second one.
      const again = await planGleagueRun(db, { ...deps, now: new Date(AFTER.getTime() + 3_600_000) });
      expect(again.plan?.drops).toBeUndefined();
      expect(await drops(db)).toHaveLength(1);
      // It goes to FODS without Kyle's tap, and is confirmed from the re-read.
      const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: "<html><head><title>Ulrich Chomche - Front Office Dynasty</title></head><body>YOU OWN THIS TEAM</body></html>" }, (_u, _f, pages) => {
        pages.set(playerUrl, "<html><head><title>Ulrich Chomche - Front Office Dynasty</title></head><body>FREE AGENT</body></html>");
        return '<script>showToast("Player waived", "success");</script>';
      });
      const [done] = await executeGleagueSubmitted(db, { browser: () => b, now: AFTER, policy: POLICY });
      expect(done).toMatchObject({ actionId: row!.id, type: "gleague_drop", outcome: "confirmed", posted: true });
      // Made after My Team's read: still off the unit until the next one, so the hour after asks for nothing.
      const later = await planGleagueRun(db, { ...deps, now: new Date(AFTER.getTime() + 2 * 3_600_000) });
      expect(later.plan?.drops).toBeUndefined();
      expect(later.plan?.spots).toMatchObject({ used: 10, max: 10 });
    } finally {
      await close();
    }
  });

  it("while Stop is on, the drop after a win is not recorded: nothing waits to go after Resume (audit X-10)", async () => {
    const { db, close } = await won();
    try {
      const pushes: Array<{ title: string; body: string }> = [];
      const deps = { now: AFTER, policy: POLICY, messages: feed, notify: async (p: { title: string; body: string }) => void pushes.push(p), start: async () => undefined };
      await stopEverything(db, "kyle");
      const r = await planGleagueRun(db, deps);
      expect(r.plan?.drops?.map((d) => d.player)).toEqual(["Ulrich Chomche"]);
      expect(await drops(db)).toEqual([]);
      expect(pushes.map((p) => p.title)).toEqual(["Hawks G League: 1 auction settled", "Hawks G League: the drop of Ulrich Chomche was not made"]);
      expect((await db.select().from(autopilotDecisions)).map((d) => [d.kind, d.outcome])).toEqual([["gleague_drop", "log"]]);
      await resumeEverything(db);
      await planGleagueRun(db, { ...deps, now: new Date(AFTER.getTime() + 3_600_000) });
      expect((await drops(db)).map((d) => d.status)).toEqual(["submitted"]);
    } finally {
      await close();
    }
  });

  it("a drop that fails holds every other drop until My Team is read again, and the push says so once (audit D-03)", async () => {
    const { db, close } = await won();
    try {
      const pushes: Array<{ title: string; body: string }> = [];
      const deps = { now: AFTER, policy: POLICY, messages: feed, notify: async (p: { title: string; body: string }) => void pushes.push(p) };
      await planGleagueRun(db, deps);
      // The waive page names nobody: nothing is posted, and the row fails.
      const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: "<html><body>Something else</body></html>" });
      const [r] = await executeGleagueSubmitted(db, { browser: () => b, now: AFTER, policy: POLICY });
      expect(r).toMatchObject({ outcome: "failed", posted: false });
      expect(b.posts).toEqual([]);
      expect(gleagueOutcomePush(r!, "Ulrich Chomche")?.body).toMatch(/No other G-League player is dropped by itself until FODS's My Team is read again/);
      // The next hours: no drop of the second weakest (Tyler Smith), and no new row of any kind.
      for (const h of [1, 2, 5]) {
        const next = await planGleagueRun(db, { ...deps, now: new Date(AFTER.getTime() + h * 3_600_000) });
        expect(next.plan?.drops).toBeUndefined();
        expect(next.plan?.bids).toEqual([]);
        expect(next.plan?.notes.join(" ")).toMatch(/The drop of Ulrich Chomche did not go through/);
      }
      expect((await drops(db)).map((d) => [(d.payload as { player: string }).player, d.status])).toEqual([["Ulrich Chomche", "failed"]]);
      // My Team read again after the failure (11 of 10, Chomche still on it): the next day he is the one tried again.
      const reread = { page: { ...full.page, capacity: { "G-LEAGUE": { max: 10, used: 11 }, "TWO-WAY UNIT": { max: 3, used: 0 } }, units: [{ unit: "g-league", contracts: [...full.page.units[0]!.contracts, contract("b702eb53-ef96-42d7-936b-82ef47ede2b9", "Juan Nunez")] }] } };
      await snap(db, "fods-my-team", new Date(Date.now() + 60_000).toISOString(), reread);
      await snap(db, "hawks-free-agents", "2026-12-09T07:39:00Z", { lists: { ...lists.lists, values: [...lists.lists.values, { name: "Juan Nunez", age: 22, competeValue: 280 }] } });
      const day = await planGleagueRun(db, { ...deps, now: new Date(AFTER.getTime() + 24 * 3_600_000) });
      expect(day.plan?.drops?.map((d) => d.player)).toEqual(["Ulrich Chomche"]);
    } finally {
      await close();
    }
  });

  it("with autoSwap turned off, the drop it already made waits: nothing is posted without Kyle's Approve", async () => {
    const { db, close } = await won();
    try {
      await planGleagueRun(db, { now: AFTER, policy: POLICY, messages: feed, notify: async () => undefined });
      const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: "<html><head><title>Ulrich Chomche - Front Office Dynasty</title></head><body>YOU OWN THIS TEAM</body></html>" });
      const [r] = await executeGleagueSubmitted(db, { browser: () => b, now: AFTER, policy: { ...POLICY, autoSwap: false } });
      expect(r).toMatchObject({ outcome: "failed", note: expect.stringMatching(/needs Kyle's own Approve; nothing was posted/) });
      expect(b.posts).toEqual([]);
    } finally {
      await close();
    }
  });

  it("never sends an automatic drop of a league-drafted player, whatever the row says", async () => {
    const { db, close } = await won();
    try {
      const [a] = await insertActions(db, [{ id: "x1", leagueId: "hawks", type: DROP_TYPE, status: "submitted", idempotencyKey: "x1", periodKey: "2026-12-08", payload: { player: "Narcisse Ngoy", fodsId: NGOY }, explanation: { autoSwap: true }, actor: "policy:auto" }] as never);
      const b = new RecordedBrowser({});
      const [r] = await executeGleagueSubmitted(db, { browser: () => b, now: AFTER, policy: POLICY });
      expect(r).toMatchObject({ actionId: a!.id, outcome: "failed", note: expect.stringMatching(/rookie deal or Peterson: never dropped; nothing was posted/) });
      expect(b.posts).toEqual([]);
    } finally {
      await close();
    }
  });
});

describe("My Team read from the cap table (audit X-03: the stand-in tags a league-drafted rookie only \"GL\")", () => {
  const root = join(import.meta.dirname, "..", "..", "..");
  const fullRead = parseMyTeamPage(readFileSync(join(root, "fixtures/hawks/fods/my-team-2026-10-20.html"), "utf8"));
  const standIn = withCapTableContracts(fullRead, parseCapTablePage(readFileSync(join(root, "fixtures/hawks/fods/cap-table-hawks-2026-11-21.html"), "utf8")));
  const rookies = ["Noa Essengue", "Vsevolod Ishchenko", "Malique Lewis", "Narcisse Ngoy"];
  const at = new Date(NOW.getTime() - 3_600_000).toISOString();

  it("with no full read on record, no rookie can be dropped, named or switched: the drop check refuses on the cap-table fixture", async () => {
    expect(standIn.units.find((u) => u.unit === "g-league")!.contracts.map((c) => c.tags)).toEqual([["GL"], ["GL"], ["GL"], ["GL"]]);
    const { db, close } = await openMemoryDb();
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
      await snap(db, "fods-my-team", at, { page: standIn as never, from: "cap-table", problem: "My Team showed 1 row of 13" });
      const mine = await gleagueMyTeam(db);
      expect(mine?.standIn).toEqual({ unknown: rookies });
      const roster = rosterFrom(mine?.payload, undefined, mine?.fetchedAt)!;
      expect(roster.players.map((p) => [p.name, p.tagsKnown])).toEqual(rookies.map((r) => [r, false]));
      for (const r of rookies) {
        expect(await dropBlocked(db, r, NOW)).toMatch(/cap table, which does not show a rookie deal/);
        expect(await twoWayBlocked(db, r)).toMatch(/cap table, which does not show a rookie deal/);
        expect(dropTarget({ player: r, source: "x" }, { players: roster.players })).toMatchObject({ skip: expect.stringMatching(/cap table/) });
      }
    } finally {
      await close();
    }
  });

  it("with a full read on record, each player's tags come from it, with its date", async () => {
    const { db, close } = await openMemoryDb();
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
      await snap(db, "fods-my-team", "2026-12-01T07:39:00Z", { page: fullRead as never });
      await snap(db, "fods-my-team", at, { page: standIn as never, from: "cap-table", problem: "My Team showed 1 row of 13" });
      const mine = await gleagueMyTeam(db);
      expect(mine?.standIn).toEqual({ tagsFrom: new Date("2026-12-01T07:39:00Z"), unknown: [] });
      expect(mine?.fetchedAt).toEqual(new Date(at));
      const roster = rosterFrom(mine?.payload, undefined, mine?.fetchedAt)!;
      expect(roster.players.every((p) => p.tags.includes("UP/DOWN ELIG") && p.tagsKnown === undefined)).toBe(true);
      expect(await dropBlocked(db, "Noa Essengue", NOW)).toMatch(/rookie deal or Peterson: never dropped/);
      expect(await twoWayBlocked(db, "Noa Essengue")).toMatch(/league-drafted/);
      // A full read is used as it is: the stand-in's own tags are never read.
      await snap(db, "fods-my-team", NOW.toISOString(), { page: fullRead as never });
      expect((await gleagueMyTeam(db))?.standIn).toBeUndefined();
    } finally {
      await close();
    }
  });
});
