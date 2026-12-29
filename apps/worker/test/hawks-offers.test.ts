/**
 * Trade offers on Slack in the worker (Kyle, Nov 25 2026): the Memphis DM of Nov 24 read into the talk's offers, each
 * player with his FODS contract (the Hawks' from My Team, then the Rosters page; Memphis's from its cap table, read again
 * from the kept page as production's Nov 22 read needs), one push per offer post with every version and this season's
 * salaries, never also pushed as League talk, never from the backfill, never twice; its own cap beside League talk's;
 * never once Kyle has answered it, nor when it is over a day old: the Memphis DM itself never pushes after the deploy.
 * Synthetic pages, no account names.
 */
import { describe, expect, it } from "vitest";
import { RecordedSlack, type SlackMessage } from "@fa/connector-slack";
import type { FodsCapPage } from "@fa/connector-fods";
import { leagues, recordOfferClose, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import type { LeagueTalk, OfferPush, TalkPush } from "@fa/planner";
import { and, desc, eq } from "drizzle-orm";
import { LEAGUE_TALK_KIND, TALK_PUSHED_KIND, readSlack } from "../src/lib/hawks-slack";
import { MAX_OFFER_PUSHES, offerLotteryLines, offerTeams } from "../src/lib/hawks-offers";
import { FINISH_KIND, type FinishPlayer, type FinishSnapshot } from "@fa/planner/nba-finish-odds";
import { HAWKS_ALIGNMENT } from "@fa/planner/nba-race";

const ATL = "ey8ec4urmo1jpsti";
const MEM = "mem0000000000001";
const MEM_FODS = "11111111-1111-1111-1111-aaaaaaaa0028";
const config = { owners: {}, nicknames: {} };
/** The read token\'s `auth.test` (audit H-06): The Dynasty Association, a user id no fixture posts with. */
const TOKEN = { userId: "U0KYLETOKEN1", teamId: "T022S1CA466", team: "The Dynasty Association" };
const MEMPHIS_DM = "Would you consider\n\nFox\n\nFor\n\nKuzma\nPoole\n———————\nOr\n\nFox\n\nFor\n\nKuzma (or poole)\nPrescious (after 12/1)";

const conversations = [{ id: "D0MEMPHISDM001", kind: "dm" as const, userId: "U0MEM00000001" }];
const users = [
  { id: "U0MEM00000001", handle: "commish", displayName: "Memphis Grizzlies (Commish)", isBot: false, deleted: false },
  { id: "U0ATL00000001", handle: "kyle", displayName: "Atlanta Hawks (Kyle)", isBot: false, deleted: false },
];
const dm = (ts: string, text: string, userId = "U0MEM00000001"): SlackMessage => ({ id: `D0MEMPHISDM001:${ts}`, channelId: "D0MEMPHISDM001", channelName: "D0MEMPHISDM001", userId, userName: "commish", ts, at: new Date(Number(ts) * 1000).toISOString(), text, permalink: `https://example.slack.com/archives/D0MEMPHISDM001/p${ts.replace(".", "")}` });
const hello = dm("1795464000.000100", "Good luck tonight"); // Nov 23: in the backfill
const offer = dm("1795540560.000100", MEMPHIS_DM); // Tue Nov 24, 9:16 AM PST
/** Kyle's answer in the same DM, Wed Nov 25 2026, 11:13 AM PST, as he wrote it. */
const reply = dm("1795633980.000100", "no thanks im not looking for that long term contract", "U0ATL00000001");
/** And, as production's talk shows, "I'll look into it" nine minutes after the offer (Tue Nov 24, 9:25 AM PST). */
const look = dm("1795541101.000100", "I'll look into it ", "U0ATL00000001");
const LIFTED = Number.POSITIVE_INFINITY;

function leagueMap(mem = MEM) {
  const MEM = mem;
  const team = (teamId: string, teamName: string, players: Array<[string, string]>, picks: Array<{ year: number; round: 1 | 2; from: string; fromTeamId?: string }> = []) => ({ teamId, teamName, date: "2026-11-24", model: "t", ros: [], players: players.map(([id, name]) => ({ id, name, positions: ["G"], status: "active" })), unmatched: [], picks });
  return {
    date: "2026-11-24",
    myTeamId: ATL,
    map: [{ teamId: MEM, name: "Memphis Grizzlies", shortName: "MEM" }, { teamId: ATL, name: "Atlanta Hawks", shortName: "ATL" }],
    // Fox is on tonight's ideas (a target), so his post would also be League talk: the offer push is the only one.
    ideas: [{ teamId: MEM, teamName: "Memphis Grizzlies", timeline: "contender", give: ["kuzma"], get: ["fox"], giveNames: ["Kyle Kuzma"], getNames: ["De'Aaron Fox"], shape: "1-for-1", mePerGame: 0.4, themPerGame: 0.1, meBySeason: [], themBySeason: [], salary: { verdict: "unchecked" } }],
    values: {
      [MEM]: team(MEM, "Memphis Grizzlies", [["fox", "De'Aaron Fox"], ["zion", "Zion Williamson"]], [{ year: 2027, round: 1, from: "MEM", fromTeamId: MEM }]),
      [ATL]: team(ATL, "Atlanta Hawks", [["kuzma", "Kyle Kuzma"], ["poole", "Jordan Poole"], ["achiuwa", "Precious Achiuwa"]], [{ year: 2027, round: 1, from: "ATL", fromTeamId: ATL }]),
    },
    failures: [],
    salaries: {},
    sell: ["kuzma"],
  };
}

/** A cap table in FODS's layout (as on the real pages of Nov 21 2026), trimmed to two contracts. */
function capTableHtml(): string {
  const seasons = ["2026-27", "2027-28", "2028-29", "2029-30", "2030-31", "2031-32"];
  const cell = (v: string, colour?: string) => `<td${colour ? ` style="text-align: right; color: #${colour};"` : ""}> ${v} </td>`;
  const row = (id: string, name: string, pos: string, cells: string) => `<tr><td><a href="/nba/player/${id}">${name}</a></td><td>${pos}</td><td>Trade</td>${cells}<td>total</td></tr>`;
  return `<html><body><main><h1 class="tc-page-header__title">Memphis Grizzlies <em>Cap Table</em></h1>
<div class="tc-section-header"><span class="tc-section-header__count">2 CONTRACTS</span></div>
<table class="tc-table"><thead><tr><th>Player</th><th>Pos</th><th>Acquired</th>${seasons.map((s) => `<th>${s}</th>`).join("")}<th>Total</th></tr></thead><tbody>
<tr><td colspan="9">Main Roster</td></tr>
${row("f3aad60e-aef9-43fe-a9f4-36dfa0dcac5c", "DeAaron Fox", "G", cell("$46.5M") + cell("$51.9M") + cell("$54.4M") + cell("$56.9M") + cell("$59.3M", "F2851F") + cell("UFA", "3FA34D"))}
${row("0b8e0a5f-3595-4ce9-8f3c-e40cbdee33ed", "Zion Williamson", "F", cell("$38.0M") + cell("$39.9M") + cell("$41.8M") + cell("$43.7M") + cell("$43.7M", "3FA34D") + cell("—"))}
<tr><td>Year Total</td><td></td><td></td>${["$84,500,000", "$91,800,000", "$96,200,000", "$100,600,000", "$103,000,000", "—"].map((t) => `<td> ${t} <div>2p</div> </td>`).join("")}<td></td></tr>
</tbody></table></main></body></html>`;
}

const myTeamPage: FodsCapPage = {
  team: "Atlanta Hawks",
  season: "2026-27",
  seasons: ["2026-27", "2027-28", "2028-29"],
  payroll: 199_400_000,
  space: {},
  tradeRestrictions: [],
  capacity: {},
  units: [
    {
      code: "ACTIVE-15",
      title: "Active Roster",
      unit: "active",
      contracts: [
        { id: "k", name: "Kyle Kuzma", tags: [], unit: "active", salary: 22_410_000, years: [{ season: "2026-27", salary: 22_410_000 }, { season: "2027-28", salary: null }, { season: "2028-29", salary: null }] },
        { id: "p", name: "Jordan Poole", tags: [], unit: "active", salary: 31_848_215, years: [{ season: "2026-27", salary: 31_848_215 }, { season: "2027-28", salary: 34_000_000, kind: "cap-hold" }, { season: "2028-29", salary: null }] },
      ],
    },
  ],
  picks: [],
};

async function setup(mem = MEM) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
  await saveSnapshot(h.db, { leagueId: "hawks", source: "fantrax", kind: "hawks-league", periodKey: "2026-11-23", fetchedAt: new Date("2026-11-24T07:00:00Z"), payload: leagueMap(mem) });
  await saveSnapshot(h.db, { leagueId: "hawks", source: "fods", kind: "fods-my-team", periodKey: "2026-11-24", fetchedAt: new Date("2026-11-24T07:39:00Z"), payload: { page: myTeamPage, ruleset: {} } });
  await saveSnapshot(h.db, { leagueId: "hawks", source: "fods", kind: "fods-rosters", periodKey: "2026-11-24", fetchedAt: new Date("2026-11-24T07:40:00Z"), payload: { page: { teams: [{ name: "Atlanta Hawks", contracts: [{ id: "a", name: "Precious Achiuwa", tags: [], unit: "active", salary: 6_000_000, years: [{ season: "2026-27", salary: 6_000_000 }] }] }], unassigned: 0, verified: true, layout: "cards", season: "2026-27" } } });
  // Production's read of Nov 22: every page kept, none parsed then ("no roster units"); today's parser reads it again.
  await saveSnapshot(h.db, { leagueId: "hawks", source: "fods", kind: "fods-cap-tables", periodKey: "2026-11-21", fetchedAt: new Date("2026-11-22T02:48:18Z"), payload: { teams: [{ name: "Memphis Grizzlies", teamId: MEM_FODS, at: "2026-11-22T02:48:36.276Z", page: { seasons: [], space: {}, tradeRestrictions: [], capacity: {}, units: [], picks: [] }, error: "no roster units on the cap table page (unverified parser: check the archived page)" }], loaded: 1, of: 1, verified: false, html: { [MEM_FODS]: capTableHtml() } } });
  const talkPushes: TalkPush[] = [];
  const offerPushes: OfferPush[] = [];
  return { ...h, talkPushes, offerPushes, notify: async (p: TalkPush) => void talkPushes.push(p), notifyOffer: async (p: OfferPush) => void offerPushes.push(p) };
}

const latestOf = async <T,>(db: Awaited<ReturnType<typeof openMemoryDb>>["db"], kind: string) => (await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1))[0]?.payload as T;

describe("trade offers on Slack", () => {
  it("stores the Memphis offer with every contract and pushes it once, as an offer only", async () => {
    const { db, close, talkPushes, offerPushes, notify, notifyOffer } = await setup();
    await readSlack(db, { now: new Date("2026-11-24T08:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello], conversations, users }), notify, notifyOffer, config, days: 30 });
    const now = new Date("2026-11-24T18:00:00Z");
    const r = await readSlack(db, { now, client: new RecordedSlack({ identity: TOKEN,  messages: [hello, offer], conversations, users }), notify, notifyOffer, config, days: 30 });
    expect(r.fresh).toBe(1);
    expect(r.pushed).toEqual([offer.id]);
    expect(talkPushes).toEqual([]);
    expect(offerPushes).toHaveLength(1);
    expect(offerPushes[0]!.title).toBe("Memphis offers Fox for Kuzma + Poole (3 versions)");
    expect(offerPushes[0]!.body).toBe(
      [
        "Memphis Grizzlies in a DM to you, Tue, Nov 24, 9:16 AM PST:",
        "1. You get Fox ($46.5M) for Kuzma ($22.41M) + Poole ($31.848M)",
        "2. You get Fox ($46.5M) for Kuzma ($22.41M) + Achiuwa ($6M; after 12/1)",
        "3. You get Fox ($46.5M) for Poole ($31.848M) + Achiuwa ($6M; after 12/1)",
        "This season's salaries from FODS. On the Trades page: every contract and pick, your books by season, the grade and the case against.",
      ].join("\n"),
    );
    expect(offerPushes[0]!.path).toBe(`/l/hawks/trades?team=${MEM}&give=kuzma,poole&get=fox&offer=D0MEMPHISDM001%3A1795540560.000100#offer`);
    expect(r.note).toMatch(/; 1 trade offer, 0 of Kyle's, 1 conversation \(cap tables read 2026-11-22, Rosters page read 2026-11-24\); 1 push \(1 trade offer\)$/);

    const talk = await latestOf<LeagueTalk>(db, LEAGUE_TALK_KIND);
    expect(talk.offers).toHaveLength(1);
    const o = talk.offers![0]!;
    expect(o.versions).toHaveLength(3);
    expect(o.contracts!.map((c) => [c.side, c.name, c.source, c.years.length])).toEqual([
      ["give", "Kyle Kuzma", "my-team", 3],
      ["give", "Jordan Poole", "my-team", 3],
      ["give", "Precious Achiuwa", "rosters", 1],
      ["get", "De'Aaron Fox", "cap-table", 6],
    ]);
    expect(o.contracts!.find((c) => c.id === "fox")!.years).toEqual([
      { season: "2026-27", salary: 46_500_000 },
      { season: "2027-28", salary: 51_900_000 },
      { season: "2028-29", salary: 54_400_000 },
      { season: "2029-30", salary: 56_900_000 },
      { season: "2030-31", salary: 59_300_000, kind: "player-option" },
      { season: "2031-32", salary: null, kind: "ufa-year" },
    ]);
    expect(o.contractsNote).toBe("The Hawks' contracts: My Team, read 2026-11-23; the Rosters page (this season only), read 2026-11-23. Memphis Grizzlies': the cap table (every season), read 2026-11-21.");
    expect((await latestOf<{ ids: string[] }>(db, TALK_PUSHED_KIND)).ids).toEqual([offer.id]);

    // The next hour: nothing new, nothing pushed again; the offer stays on the talk.
    const r3 = await readSlack(db, { now: new Date("2026-11-24T19:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello, offer], conversations, users }), notify, notifyOffer, config, days: 30 });
    expect(r3.pushed).toEqual([]);
    expect(offerPushes).toHaveLength(1);
    expect((await latestOf<LeagueTalk>(db, LEAGUE_TALK_KIND)).offers).toHaveLength(1);
    await close();
  });

  it("an edited offer is stored again, its offer rebuilt from the new words, and pushed once more as edited (audit BUG-015)", async () => {
    const { db, close, offerPushes, notify, notifyOffer } = await setup();
    await readSlack(db, { now: new Date("2026-11-24T08:00:00Z"), client: new RecordedSlack({ identity: TOKEN, messages: [hello], conversations, users }), notify, notifyOffer, config, days: 30 });
    const first = dm("1795540560.000100", "Would you do Fox for Kuzma?");
    await readSlack(db, { now: new Date("2026-11-24T18:00:00Z"), client: new RecordedSlack({ identity: TOKEN, messages: [hello, first], conversations, users }), notify, notifyOffer, config, days: 30 });
    expect(offerPushes.map((p) => p.title)).toEqual(["Memphis offers Fox for Kuzma"]);
    // A few minutes later Memphis fixes the offer: same ts, new words.
    const fixed = { ...first, text: "Would you do Fox for Poole?" };
    const r = await readSlack(db, { now: new Date("2026-11-24T19:00:00Z"), client: new RecordedSlack({ identity: TOKEN, messages: [hello, fixed], conversations, users }), notify, notifyOffer, config, days: 30 });
    expect(r.fresh).toBe(0);
    expect(r.pushed).toEqual([first.id]);
    expect(offerPushes).toHaveLength(2);
    expect(offerPushes[1]!.title).toBe("Edited: Memphis offers Fox for Poole");
    expect(offerPushes[1]!.body).toMatch(/^They edited this post: what follows is its new wording/);
    const talk = await latestOf<LeagueTalk>(db, LEAGUE_TALK_KIND);
    expect(talk.offers!.map((o) => o.versions[0]!.giveNames)).toEqual([["Jordan Poole"]]);
    expect(talk.posts.find((p) => p.id === first.id)).toMatchObject({ text: "Would you do Fox for Poole?", editedAt: "2026-11-24T19:00:00.000Z" });
    // The next hour, the same words: nothing more.
    const r2 = await readSlack(db, { now: new Date("2026-11-24T20:00:00Z"), client: new RecordedSlack({ identity: TOKEN, messages: [hello, fixed], conversations, users }), notify, notifyOffer, config, days: 30 });
    expect(r2.pushed).toEqual([]);
    expect(offerPushes).toHaveLength(2);
    await close();
  });

  it("never pushes an offer from the backfill, and keeps its own cap beside League talk's", async () => {
    const { db, close, offerPushes, notify, notifyOffer } = await setup();
    const r = await readSlack(db, { now: new Date("2026-11-24T18:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello, offer], conversations, users }), notify, notifyOffer, config, days: 30 });
    expect(r.backfill).toBe(true);
    expect(r.pushed).toEqual([]);
    expect(offerPushes).toEqual([]);
    expect((await latestOf<LeagueTalk>(db, LEAGUE_TALK_KIND)).offers).toHaveLength(1);
    // Five new offers in one hour: three pushes, the rest on the Trades page.
    const more = Array.from({ length: 5 }, (_, i) => dm(`17956000${i}0.000100`, `Would you do Fox for Kuzma? (${i + 1})`));
    const r2 = await readSlack(db, { now: new Date("2026-11-25T18:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello, offer, ...more], conversations, users }), notify, notifyOffer, config, days: 30 });
    expect(offerPushes).toHaveLength(MAX_OFFER_PUSHES);
    expect(r2.note).toMatch(/3 pushes \(3 trade offers, 2 more on the Trades page\)$/);
    await close();
  });

  it("never pushes the Memphis DM after the deploy: the reads before it stored the DM and Kyle's answer", async () => {
    const { db, close, talkPushes, offerPushes, notify, notifyOffer } = await setup();
    await readSlack(db, { now: new Date("2026-11-24T08:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello], conversations, users }), notify, notifyOffer, config, days: 30 });
    // The hourly reads before the deploy stored the DM and Kyle's two answers (Nov 24 and 25), as production's did.
    const stored = (at: string, ms: SlackMessage[]) => saveSnapshot(db, { leagueId: "hawks", source: "slack", kind: "slack-messages", periodKey: at.slice(0, 10), fetchedAt: new Date(at), payload: { since: "2026-11-21", readAt: at, count: ms.length, newest: ms.at(-1)!.at, messages: ms, conversations, users } });
    await stored("2026-11-24T18:00:00.000Z", [offer, look]);
    await stored("2026-11-25T20:00:00.000Z", [reply]);
    // The first read after the deploy, Tue Dec 1: the offer is read into the talk, answered, and pushes nothing.
    const r = await readSlack(db, { now: new Date("2026-12-01T17:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello, offer, look, reply], conversations, users }), notify, notifyOffer, config, days: 30 });
    expect(r.fresh).toBe(0);
    expect(r.pushed).toEqual([]);
    expect(offerPushes).toEqual([]);
    expect(talkPushes).toEqual([]);
    const o = (await latestOf<LeagueTalk>(db, LEAGUE_TALK_KIND)).offers![0]!;
    expect(o.id).toBe(offer.id);
    expect(o.reply).toMatchObject({ id: look.id, text: "I'll look into it " });
    expect(o.replies!.map((x) => [x.at, x.text])).toEqual([["2026-11-24T17:25:01.000Z", "I'll look into it "], ["2026-11-25T19:13:00.000Z", "no thanks im not looking for that long term contract"]]);
    await close();
  });

  it("pushes a DM offer Kyle has answered before the read, his answer quoted (every DM read, Dec 3 2026)", async () => {
    // Until Dec 3 2026 an answered offer never pushed (Nov 25): Kyle, Dec 3, "any dm that is sent to me should be read
    // and analyzed". A public offer he answered in its thread still does not.
    const { db, close, talkPushes, offerPushes, notify, notifyOffer } = await setup();
    await readSlack(db, { now: new Date("2026-11-24T08:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello], conversations, users }), notify, notifyOffer, config, days: 30 });
    const r = await readSlack(db, { now: new Date("2026-11-25T19:30:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello, offer, reply], conversations, users }), notify, notifyOffer, config, days: 30, offerMaxAgeMs: LIFTED });
    expect(r.fresh).toBe(2);
    expect(r.pushed).toEqual([offer.id]);
    expect(offerPushes).toHaveLength(1);
    expect(offerPushes[0]!.body).toContain('You answered Wed, Nov 25, 11:13 AM PST: "no thanks im not looking for that long term contract"');
    expect(talkPushes).toEqual([]); // nor as League talk or a DM push: it is an offer
    await close();
  });

  it("never pushes an offer first read more than a day after it was posted (unanswered), and does once that limit is lifted", async () => {
    for (const offerMaxAgeMs of [undefined, LIFTED]) {
      const { db, close, offerPushes, notify, notifyOffer } = await setup();
      await readSlack(db, { now: new Date("2026-11-24T08:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello], conversations, users }), notify, notifyOffer, config, days: 30 });
      // A gap in the reads: the next one, on Dec 1, finds the Nov 24 DM new.
      const r = await readSlack(db, { now: new Date("2026-12-01T17:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello, offer], conversations, users }), notify, notifyOffer, config, days: 30, ...(offerMaxAgeMs ? { offerMaxAgeMs } : {}) });
      expect(r.fresh).toBe(1);
      expect(offerPushes.map((p) => p.postId)).toEqual(offerMaxAgeMs ? [offer.id] : []);
      await close();
    }
  });

  it("a cap-table read it cannot use costs the offers, never the talk or the read", async () => {
    const { db, close, notify, notifyOffer } = await setup();
    await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: "fods-cap-tables", periodKey: "2026-11-24", fetchedAt: new Date("2026-11-24T09:00:00Z"), payload: { teams: null, loaded: 0, of: 0, verified: false } });
    await readSlack(db, { now: new Date("2026-11-24T08:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello], conversations, users }), notify, notifyOffer, config, days: 30 });
    const r = await readSlack(db, { now: new Date("2026-11-24T18:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello, offer], conversations, users }), notify, notifyOffer, config, days: 30 });
    expect(r.note).toMatch(/; trade offers not read \(/);
    expect(r.talk!.posts.map((p) => p.id)).toContain(offer.id);
    expect(r.talk!.offers).toBeUndefined();
    await close();
  });

  it("reads Kyle's own offers into the talk and, when a team answers one with his player offered elsewhere, pushes once naming the other (build E)", async () => {
    const { db, close, talkPushes, offerPushes, notify, notifyOffer } = await setup();
    // Boston joins the map, with its own DM.
    const BOS = "bos0000000000001";
    const map = leagueMap();
    map.map.push({ teamId: BOS, name: "Boston Celtics", shortName: "BOS" });
    (map.values as Record<string, unknown>)[BOS] = { teamId: BOS, teamName: "Boston Celtics", date: "2026-11-24", model: "t", ros: [], players: [{ id: "ball", name: "Lonzo Ball", positions: ["G"], status: "active" }], unmatched: [], picks: [] };
    await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "hawks-league", periodKey: "2026-11-24", fetchedAt: new Date("2026-11-24T07:30:00Z"), payload: map });
    const convs = [...conversations, { id: "D0BOSTONDM0001", kind: "dm" as const, userId: "U0BOS00000001" }];
    const people = [...users, { id: "U0BOS00000001", handle: "pat", displayName: "Boston Celtics (Pat)", isBot: false, deleted: false }];
    const bos = (ts: string, text: string, userId = "U0ATL00000001"): SlackMessage => ({ ...dm(ts, text, userId), id: `D0BOSTONDM0001:${ts}`, channelId: "D0BOSTONDM0001", channelName: "D0BOSTONDM0001", permalink: `https://example.slack.com/archives/D0BOSTONDM0001/p${ts.replace(".", "")}` });
    const toMemphis = dm("1795541000.000100", "Would you do Kuzma for Zion?", "U0ATL00000001");
    const toBoston = bos("1795541100.000200", "Would you do Kuzma for Lonzo Ball?");
    const answer = dm("1795548000.000100", "Let me think about it");
    const read = (now: string, messages: SlackMessage[]) => readSlack(db, { now: new Date(now), client: new RecordedSlack({ identity: TOKEN,  messages, conversations: convs, users: people }), notify, notifyOffer, config, days: 30 });
    await read("2026-11-24T08:00:00Z", [hello]);
    const r = await read("2026-11-24T18:00:00Z", [hello, toMemphis, toBoston]);
    expect(r.pushed).toEqual([]);
    const talk = await latestOf<LeagueTalk>(db, LEAGUE_TALK_KIND);
    expect(talk.sent?.map((s) => [s.teamName, s.versions[0]!.give, s.versions[0]!.get])).toEqual([["Boston Celtics", ["kuzma"], ["ball"]], ["Memphis Grizzlies", ["kuzma"], ["zion"]]]);
    expect(talk.offerThreads?.map((t) => t.teamName).sort()).toEqual(["Boston Celtics", "Memphis Grizzlies"]);
    expect(r.note).toMatch(/0 trade offers, 2 of Kyle's, 2 conversations/);
    // Memphis answers: one push, naming the Boston offer.
    const r2 = await read("2026-11-24T20:00:00Z", [hello, toMemphis, toBoston, answer]);
    expect(r2.pushed).toEqual([answer.id]);
    expect(talkPushes).toEqual([]);
    expect(offerPushes).toHaveLength(1);
    expect(offerPushes[0]!.title).toBe("Memphis answered: Kuzma also offered elsewhere");
    expect(offerPushes[0]!.body).toContain('"Let me think about it"');
    expect(offerPushes[0]!.body).toContain("Your newest offer there: Kyle Kuzma for Zion Williamson.");
    expect(offerPushes[0]!.body).toContain("Kyle Kuzma is also in your open offers with Boston (yours, Tue, Nov 24, 9:25 AM PST).");
    expect(r2.note).toMatch(/1 push \(1 answer with an offer elsewhere\)$/);
    // Kyle taps Dead on Boston: Memphis's next word is no answer with a conflict any more, only a DM (its own push, every
    // DM read: Dec 3 2026), in the open trade talk with no conflict left.
    await recordOfferClose(db, "hawks", { key: "D0BOSTONDM0001", offerId: toBoston.id, teamId: BOS, teamName: "Boston Celtics", how: "dead" }, "kyle:site", new Date("2026-11-24T20:30:00Z"));
    const still = dm("1795550000.000100", "Still thinking");
    const r3 = await read("2026-11-24T21:00:00Z", [hello, toMemphis, toBoston, answer, still]);
    expect(r3.pushed).toEqual([still.id]);
    expect(offerPushes).toHaveLength(1);
    expect(talkPushes).toHaveLength(1);
    expect(talkPushes[0]!.title).toMatch(/^DM from Memphis .*: "Still thinking"$/);
    expect(talkPushes[0]!.body).toContain("In your open trade talk with Memphis: your newest offer, Kyle Kuzma for Zion Williamson");
    expect(talkPushes[0]!.body).not.toContain("also in your open offers");
    expect(r3.note).toMatch(/1 push \(1 DM\)$/);
    await close();
  });

  it("pushes every other DM with its read (Kyle, Dec 3 2026): an agent's, once per conversation; acks alone never; one riding on an offer push", async () => {
    const { db, close, offerPushes, notify, notifyOffer } = await setup();
    const dmPushes: Array<{ postId: string; title: string; body: string; path: string; postIds: string[] }> = [];
    let down = false;
    const notifyDm = async (p: (typeof dmPushes)[number]) => {
      if (down) throw new Error("ntfy down");
      dmPushes.push(p);
    };
    await saveSnapshot(db, { leagueId: "hawks", source: "worker", kind: "hawks-contracts", periodKey: "2026-11-24", fetchedAt: new Date("2026-11-24T07:45:00Z"), payload: { cards: [{ name: "Kyle Kuzma", fantraxId: "kuzma", call: "sell-by-deadline", brief: "$35.0M expiring" }] } });
    const convs = [...conversations, { id: "D0BILLYDM00001", kind: "dm" as const, userId: "U0BILLY000001" }];
    const people = [...users, { id: "U0BILLY000001", handle: "billy", displayName: "Billy the Kid Sports Agency", isBot: false, deleted: false }];
    const billy = (ts: string, text: string, userId = "U0BILLY000001"): SlackMessage => ({ ...dm(ts, text, userId), id: `D0BILLYDM00001:${ts}`, channelId: "D0BILLYDM00001", channelName: "D0BILLYDM00001" });
    const cfg = { ...config, notTeams: { U0BILLY000001: "Billy the Kid Sports Agency: an agent account" } };
    const read = (now: string, messages: SlackMessage[]) => readSlack(db, { now: new Date(now), client: new RecordedSlack({ identity: TOKEN,  messages, conversations: convs, users: people }), notify, notifyOffer, notifyDm, config: cfg, days: 30 });
    await read("2026-11-24T08:00:00Z", [hello]);
    // Memphis's offer and a second line from him in the same read; Billy's two answers; Kyle's note and Billy's "Ok".
    const also = dm("1795540600.000100", "Also open to talking Poole");
    const b1 = billy("1795540700.000100", "Buyouts are case by case, depends on if we feel there will be a market for the player. I don't believe the remainder of a buyout can be stretched");
    const b2 = billy("1795540730.000100", "I’ll look at Kuzma. The other interested party could also reach out to me and have preliminary extension negotiations.");
    const r = await read("2026-11-24T18:00:00Z", [hello, offer, also, b1, b2]);
    expect(offerPushes).toHaveLength(1);
    expect(offerPushes[0]!.body).toContain('Also from them, Tue, Nov 24, 9:16 AM PST: "Also open to talking Poole"');
    expect(dmPushes).toHaveLength(1);
    expect(dmPushes[0]!.title).toMatch(/^DM from Billy the Kid Sports Agency: "Buyouts are case by case/);
    expect(dmPushes[0]!.body).toContain("(2 messages):");
    expect(dmPushes[0]!.body).toContain("From an agent (Billy the Kid Sports Agency).");
    expect(dmPushes[0]!.body).toContain("Kyle Kuzma (yours): your contracts board says sell by deadline, $35.0M expiring.");
    // Buyouts were settled from the CBA (Kyle, Dec 6 2026), so the DM no longer touches an open question.
    expect(dmPushes[0]!.body).not.toContain("It may answer your open question");
    expect([...r.pushed].sort()).toEqual([offer.id, also.id, b1.id, b2.id].sort());
    expect(r.note).toMatch(/2 pushes \(1 trade offer\) \(1 DM\)$/);
    // Kyle tells Billy he'll come back; Billy's "Ok" is an ack: read, never pushed.
    const kyleNote = billy("1795541000.000100", "I'll get back to you tonight", "U0ATL00000001");
    const ok = billy("1795541100.000100", "Ok");
    const r2 = await read("2026-11-24T19:00:00Z", [hello, offer, also, b1, b2, kyleNote, ok]);
    expect(dmPushes).toHaveLength(1);
    expect(r2.pushed).toEqual([]);
    // A push no channel took waits for the next read, every post of it, then goes once.
    down = true;
    const b3 = billy("1795541200.000100", "Kuzma would take 2 years at $28M");
    const r3 = await read("2026-11-24T20:00:00Z", [hello, offer, also, b1, b2, kyleNote, ok, b3]);
    expect(r3.pushed).toEqual([]);
    expect(r3.note).toMatch(/1 not delivered \(ntfy down\), tried again at the next read/);
    down = false;
    const r4 = await read("2026-11-24T21:00:00Z", [hello, offer, also, b1, b2, kyleNote, ok, b3]);
    expect(r4.pushed).toEqual([b3.id]);
    expect(dmPushes).toHaveLength(2);
    expect(dmPushes[1]!.body).toContain("If these are Kuzma's extension numbers, they go in front-office.json quotes");
    const r5 = await read("2026-11-24T22:00:00Z", [hello, offer, also, b1, b2, kyleNote, ok, b3]);
    expect(r5.pushed).toEqual([]);
    expect(dmPushes).toHaveLength(2);
    await close();
  });

  it("gives the offer reader each team's code and Fantrax picks from the map", () => {
    const teams = offerTeams(leagueMap() as never);
    expect(teams.find((t) => t.teamId === MEM)).toEqual({ teamId: MEM, name: "Memphis Grizzlies", shortName: "MEM", players: [{ id: "fox", name: "De'Aaron Fox" }, { id: "zion", name: "Zion Williamson" }], picks: [{ year: 2027, round: 1, from: "MEM", fromTeamId: MEM }] });
  });
});

/** Last night's finish odds with their inputs: 30 teams level at 20-23, every player a 20-point regular but the four in the offer. */
function finishSnapshot(mem: string): FinishSnapshot {
  const teams = HAWKS_ALIGNMENT.conferences.flatMap((c) => c.divisions.flatMap((d) => d.teams));
  const days = ["2026-11-25", "2026-11-26"];
  const p = (id: string, perGame: number): FinishPlayer => ({ id, positions: ["G", "F", "C"], perGame, pPlay: 1, nbaTeam: "BOS", status: "active" });
  const rosters: Record<string, FinishPlayer[]> = Object.fromEntries(teams.map((t) => [t.id, Array.from({ length: 4 }, (_, k) => p(`${t.id}-${k}`, 20))]));
  rosters[ATL]!.push(p("kuzma", 35), p("poole", 35), p("achiuwa", 15));
  rosters[mem]!.push(p("fox", 30), p("zion", 20));
  return {
    date: "2026-11-24", generatedAt: "2026-11-24T07:39:00Z", model: "nba-finish-v1", myTeamId: ATL, c: 0.28, tau: 0, sims: 6000, periodsLeft: 8, seasonEnds: "2027-02-10", schedule: "random-pairings", odds: [],
    picks: [{ year: 2027, round: 1, from: "ATL", fromTeamId: ATL }], habit: { throughPeriod: 23, teams: {} }, notes: [],
    inputs: {
      standings: teams.map((t) => ({ teamId: t.id, name: t.name, wins: 20, losses: 23, ties: 0, pointsFor: 5000 })),
      rosters,
      ratios: Object.fromEntries(teams.map((t) => [t.id, 1])),
      periods: Array.from({ length: 8 }, (_, i) => ({ period: 24 + i, dates: days })),
      playing: Object.fromEntries(days.map((d) => [d, ["BOS"]])),
      mu: Object.fromEntries(teams.map((t) => [t.id, Array(8).fill(240)])),
    },
  };
}

describe("the lottery effect in an offer alert (Kyle, Nov 30 2026)", () => {
  const MEM_REAL = "w5swaj3gmo1jpstj"; // the Memphis Grizzlies in the league's alignment

  it("adds version 1's lottery effect to the push, from last night's finish odds", async () => {
    const { db, close, offerPushes, notify, notifyOffer } = await setup(MEM_REAL);
    await saveSnapshot(db, { leagueId: "hawks", source: "worker", kind: FINISH_KIND, periodKey: "2026-11-24", fetchedAt: new Date("2026-11-24T07:39:00Z"), payload: finishSnapshot(MEM_REAL) });
    await readSlack(db, { now: new Date("2026-11-24T08:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello], conversations, users }), notify, notifyOffer, config, days: 30 });
    const r = await readSlack(db, { now: new Date("2026-11-24T18:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [hello, offer], conversations, users }), notify, notifyOffer, config, days: 30 });
    expect(r.pushed).toEqual([offer.id]);
    const lines = offerPushes[0]!.body.split("\n");
    // The three versions, then the effect of the first (Fox for Kuzma + Poole), then the closing line.
    expect(lines[1]).toMatch(/^1\. You get Fox/);
    const effect = lines.find((l) => l.startsWith("Lottery effect of version 1: you "))!;
    const [before, after] = effect.match(/you ([\d.]+) → ([\d.]+) wins/)!.slice(1).map(Number);
    expect(after!).toBeLessThan(before!); // two 35-point players out, one 30 in
    expect(effect).toMatch(/play-in .* · bottom 3 .* · #1 pick .*\.$/);
    expect(lines).toContainEqual(expect.stringMatching(/^Memphis: playoffs .*, [\d.]+ → [\d.]+ wins\.$/));
    expect(lines.at(-1)).toBe("This season's salaries from FODS. On the Trades page: every contract and pick, your books by season, the grade, the lottery effect of each version and the case against.");
    await close();
  });

  it("leaves the effect out, saying why, without the finish odds' inputs", () => {
    const talkOffer = { id: "x", versions: [{ give: [], get: [], givePicks: [], getPicks: [], giveNames: [], getNames: [], unresolvedPicks: [] }], teamId: MEM, teamName: "Memphis Grizzlies" } as unknown as Parameters<typeof offerLotteryLines>[0];
    const { inputs: _drop, ...bare } = finishSnapshot("w5swaj3gmo1jpstj");
    expect(offerLotteryLines(talkOffer, { finish: bare, ruleset: {} as never, theirPicks: [], teams: [] })).toEqual({ lines: [], note: "no finish odds with their inputs yet" });
  });
});
