/**
 * The Slack read in the worker on an in-memory database and recorded answers: the first read backfills and pushes
 * nothing, a later read saves only the new messages, rebuilds the talk and pushes once per post, a quiet read saves
 * nothing new; a refused token is one non-blocking exception and one push, closed by the next good read.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RecordedSlack, SlackAuthError, type SlackMessage } from "@fa/connector-slack";
import { exceptions, leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import type { TalkPush } from "@fa/planner";
import { and, eq } from "drizzle-orm";
import { LEAGUE_TALK_KIND, MissingSlackTokenError, SLACK_MESSAGES_KIND, TALK_PUSHED_KIND, type SlackMessagesSnapshot, WrongHawksWorkspaceError, notHawksWorkspace, readSlack, slackConfig, slackReadFailed, slackSettings, talkTeams } from "../src/lib/hawks-slack";

const root = new URL("../../../", import.meta.url).pathname;
const fx = JSON.parse(readFileSync(`${root}fixtures/hawks/slack/tradeblock-2026-10-28.json`, "utf8"));
const POR = "por0000000000001";
const DEN = "den0000000000001";
const ATL = "ey8ec4urmo1jpsti";
const config = { owners: {}, nicknames: { Wemby: "Victor Wembanyama" } };
/** The read token\'s `auth.test` (audit H-06): The Dynasty Association, a user id no fixture posts with. */
const TOKEN = { userId: "U0KYLETOKEN1", teamId: "T022S1CA466", team: "The Dynasty Association" };

/** A league map with three teams, one idea with Portland for Keegan Murray, Kuzma on the sell list. */
function leagueMap() {
  const team = (teamId: string, teamName: string, players: Array<[string, string, string[]]>) => ({ teamId, teamName, date: "2026-10-28", model: "t", ros: [], players: players.map(([id, name, positions]) => ({ id, name, positions, status: "active" })), unmatched: [] });
  return {
    date: "2026-10-28",
    myTeamId: ATL,
    map: [],
    ideas: [{ teamId: POR, teamName: "Portland Trail Blazers", timeline: "middle", give: ["poole"], get: ["murray"], giveNames: ["Jordan Poole"], getNames: ["Keegan Murray"], shape: "1-for-1", mePerGame: 0.9, themPerGame: 0.1, meBySeason: [], themBySeason: [], salary: { verdict: "unchecked" } }],
    values: {
      [POR]: team(POR, "Portland Trail Blazers", [["ja", "Ja Morant", ["G"]], ["murray", "Keegan Murray", ["F"]], ["turner", "Myles Turner", ["C"]], ["wemby", "Victor Wembanyama", ["C"]]]),
      [DEN]: team(DEN, "Denver Nuggets", [["bridges", "Mikal Bridges", ["F"]]]),
      [ATL]: team(ATL, "Atlanta Hawks", [["kuzma", "Kyle Kuzma", ["F"]], ["poole", "Jordan Poole", ["G"]]]),
    },
    failures: [],
    salaries: {},
    sell: ["kuzma"],
  };
}

async function setup(withMap = true) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
  if (withMap) await saveSnapshot(h.db, { leagueId: "hawks", source: "fantrax", kind: "hawks-league", periodKey: "2026-10-28", fetchedAt: new Date("2026-10-28T06:39:00Z"), payload: leagueMap() });
  const pushes: TalkPush[] = [];
  return { ...h, pushes, notify: async (p: TalkPush) => void pushes.push(p) };
}

const kinds = async (db: Awaited<ReturnType<typeof openMemoryDb>>["db"], kind: string) => db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, kind)));

describe("the Slack read", () => {
  it("backfills on the first read without a push, then reads only what is new and pushes once per post", async () => {
    const { db, close, pushes, notify } = await setup();
    // The first read: everything before the Oct 28 post exists.
    const first = fx.messages.filter((m: SlackMessage) => m.at < "2026-10-28") as SlackMessage[];
    const slack = new RecordedSlack({ identity: TOKEN,  messages: first, conversations: fx.conversations, users: fx.users });
    const now1 = new Date("2026-10-28T13:00:00Z");
    const r1 = await readSlack(db, { now: now1, client: slack, notify, config, days: 30 });
    expect(slack.searches).toEqual(["2026-07-30"]); // 90 days back from Oct 28 Pacific
    expect(r1.backfill).toBe(true);
    expect(r1.fresh).toBe(8);
    expect(r1.pushed).toEqual([]);
    expect(r1.note).toMatch(/^backfill from 2026-07-30: 8 messages read \(1 page\), 8 new; 5 posts in 30 days from 2 teams/);
    const stored1 = await kinds(db, SLACK_MESSAGES_KIND);
    expect(stored1).toHaveLength(1);
    expect(stored1[0]!.payload as SlackMessagesSnapshot).toMatchObject({ since: "2026-07-30", count: 8, newest: "2026-10-27T21:30:00.000Z", backfill: true });
    expect((stored1[0]!.payload as SlackMessagesSnapshot).users).toHaveLength(6);
    expect(await kinds(db, LEAGUE_TALK_KIND)).toHaveLength(1);
    expect(pushes).toEqual([]);

    // The next hour: Portland's post about Keegan Murray (on the ideas) is new; Denver's DM (a forward; Kuzma to sell) was in the backfill.
    const slack2 = new RecordedSlack({ identity: TOKEN,  messages: fx.messages, conversations: fx.conversations, users: fx.users });
    const now2 = new Date("2026-10-28T14:00:00Z");
    const r2 = await readSlack(db, { now: now2, client: slack2, notify, config, days: 30 });
    expect(slack2.searches).toEqual(["2026-10-25"]); // two days before the newest message seen
    expect(r2.backfill).toBe(false);
    expect(r2.fresh).toBe(1);
    expect(r2.pushed).toEqual(["C0TRADEBLOCK01:1793194269.000100"]);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ title: "League talk: Portland Trail Blazers is shopping Keegan Murray", path: "/l/hawks/league#talk" });
    expect(pushes[0]!.body).toContain("1 idea with them on the League tab");
    expect(r2.talk!.teams.find((t) => t.teamId === POR)!.shopping.map((s) => s.name)).toEqual(["Keegan Murray", "Myles Turner", "Victor Wembanyama"]);
    // Denver's DM ("Would you move Kuzma? I need a forward …") is a trade inquiry (Kyle, Dec 1 2026), from the backfill: never pushed.
    expect(r2.note).toMatch(/1 new; 6 posts in 30 days from 2 teams in 3 conversations; 3 players named as shopped; 2 DMs; 2 posters not matched to a team; 1 trade inquiry; 1 push$/);
    const stored2 = await kinds(db, SLACK_MESSAGES_KIND);
    expect(stored2).toHaveLength(2);
    expect((stored2.find((s) => s.fetchedAt.getTime() === now2.getTime())!.payload as SlackMessagesSnapshot).messages.map((m) => m.id)).toEqual(["C0TRADEBLOCK01:1793194269.000100"]);
    expect(((await kinds(db, TALK_PUSHED_KIND)).sort((x, y) => y.fetchedAt.getTime() - x.fetchedAt.getTime())[0]!.payload as { ids: string[] }).ids).toEqual(["C0TRADEBLOCK01:1793194269.000100"]);
    // The directories are stored with the first batch only: the second read found them unchanged (audit P-05).
    const batch2 = stored2.find((x) => x.fetchedAt.getTime() === now2.getTime())!.payload as SlackMessagesSnapshot;
    expect(batch2.users).toBeUndefined();
    expect(batch2.conversations).toBeUndefined();
    expect(batch2.directory).toBe((stored1[0]!.payload as SlackMessagesSnapshot).directory);

    // A quiet hour: nothing new, nothing saved, nothing pushed.
    const r3 = await readSlack(db, { now: new Date("2026-10-28T15:00:00Z"), client: slack2, notify, config, days: 30 });
    expect(r3.fresh).toBe(0);
    expect(r3.pushed).toEqual([]);
    expect(await kinds(db, SLACK_MESSAGES_KIND)).toHaveLength(2);
    expect(await kinds(db, LEAGUE_TALK_KIND)).toHaveLength(2);
    expect(pushes).toHaveLength(1);
    await close();
  });

  it("a push no channel took is kept and sent at the next read, once (audit BUG-107)", async () => {
    const { db, close, pushes } = await setup();
    const first = fx.messages.filter((m: SlackMessage) => m.at < "2026-10-28") as SlackMessage[];
    let down = true;
    const notify = async (p: TalkPush) => {
      if (down) throw new Error("every push channel failed");
      pushes.push(p);
    };
    await readSlack(db, { now: new Date("2026-10-28T13:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: first, conversations: fx.conversations, users: fx.users }), notify, config, days: 30 });
    const slack = new RecordedSlack({ identity: TOKEN,  messages: fx.messages, conversations: fx.conversations, users: fx.users });
    const POST = "C0TRADEBLOCK01:1793194269.000100";
    // Portland's new post: the push fails, the read itself stands.
    const r2 = await readSlack(db, { now: new Date("2026-10-28T14:00:00Z"), client: slack, notify, config, days: 30 });
    expect(r2.fresh).toBe(1);
    expect(r2.pushed).toEqual([]);
    expect(r2.note).toMatch(/1 not delivered \(every push channel failed\), tried again at the next read$/);
    const latest = async () => (await kinds(db, TALK_PUSHED_KIND)).sort((a, b) => b.fetchedAt.getTime() - a.fetchedAt.getTime())[0]!.payload;
    expect(await latest()).toEqual({ ids: [], pending: [{ id: POST, since: "2026-10-28T14:00:00.000Z" }] });
    // The next hour nothing is new, but the post is still owed its push.
    down = false;
    const r3 = await readSlack(db, { now: new Date("2026-10-28T15:00:00Z"), client: slack, notify, config, days: 30 });
    expect(r3.fresh).toBe(0);
    expect(r3.pushed).toEqual([POST]);
    expect(pushes.map((p) => p.title)).toEqual(["League talk: Portland Trail Blazers is shopping Keegan Murray"]);
    expect(await latest()).toEqual({ ids: [POST] });
    // And never again.
    const r4 = await readSlack(db, { now: new Date("2026-10-28T16:00:00Z"), client: slack, notify, config, days: 30 });
    expect(r4.pushed).toEqual([]);
    expect(pushes).toHaveLength(1);
    await close();
  });

  it("a read that throws after storing its messages loses no push: the next read sends it, once (audit R-06)", async () => {
    const { db, close, pushes, notify } = await setup();
    const first = fx.messages.filter((m: SlackMessage) => m.at < "2026-10-28") as SlackMessage[];
    await readSlack(db, { now: new Date("2026-10-28T13:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: first, conversations: fx.conversations, users: fx.users }), notify, config, days: 30 });
    const slack = new RecordedSlack({ identity: TOKEN,  messages: fx.messages, conversations: fx.conversations, users: fx.users });
    const POST = "C0TRADEBLOCK01:1793194269.000100";
    // Portland's new post is stored, then the read dies while building the talk (before any push is worked out).
    const broken = { nicknames: config.nicknames, get owners(): Record<string, string> { throw new Error("a bug after a deploy"); } };
    await expect(readSlack(db, { now: new Date("2026-10-28T14:00:00Z"), client: slack, notify, config: broken, days: 30 })).rejects.toThrow("a bug after a deploy");
    expect((await kinds(db, SLACK_MESSAGES_KIND)).flatMap((x) => (x.payload as SlackMessagesSnapshot).messages.map((m) => m.id))).toContain(POST);
    expect(pushes).toEqual([]);
    const latest = async () => (await kinds(db, TALK_PUSHED_KIND)).sort((a, b) => b.fetchedAt.getTime() - a.fetchedAt.getTime())[0]!.payload;
    expect(await latest()).toEqual({ ids: [], pending: [{ id: POST, since: "2026-10-28T14:00:00.000Z", unread: true }] });
    // The next hour the post is no longer new, but it is still owed its push: the talk is rebuilt with it and it goes out.
    const r3 = await readSlack(db, { now: new Date("2026-10-28T15:00:00Z"), client: slack, notify, config, days: 30 });
    expect(r3.fresh).toBe(0);
    expect(r3.pushed).toEqual([POST]);
    expect(pushes.map((p) => p.title)).toEqual(["League talk: Portland Trail Blazers is shopping Keegan Murray"]);
    expect(await latest()).toEqual({ ids: [POST] });
    const r4 = await readSlack(db, { now: new Date("2026-10-28T16:00:00Z"), client: slack, notify, config, days: 30 });
    expect(r4.pushed).toEqual([]);
    expect(pushes).toHaveLength(1);
    await close();
  });

  it("a push that keeps failing is dropped after a day (the post stays on the League tab)", async () => {
    const { db, close } = await setup();
    const first = fx.messages.filter((m: SlackMessage) => m.at < "2026-10-28") as SlackMessage[];
    let tries = 0;
    const notify = async () => {
      tries++;
      throw new Error("every push channel failed");
    };
    await readSlack(db, { now: new Date("2026-10-28T13:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: first, conversations: fx.conversations, users: fx.users }), notify, config, days: 30 });
    const slack = new RecordedSlack({ identity: TOKEN,  messages: fx.messages, conversations: fx.conversations, users: fx.users });
    await readSlack(db, { now: new Date("2026-10-28T14:00:00Z"), client: slack, notify, config, days: 30 });
    await readSlack(db, { now: new Date("2026-10-28T15:00:00Z"), client: slack, notify, config, days: 30 });
    expect(tries).toBe(2);
    await readSlack(db, { now: new Date("2026-10-29T14:00:00Z"), client: slack, notify, config, days: 30 });
    expect(tries).toBe(2);
    await close();
  });

  it("a summer date announced is one push to the Cap tab, its own kind, once per post (build F, Dec 5 2026)", async () => {
    const { db, close, pushes, notify } = await setup();
    const first = fx.messages.filter((m: SlackMessage) => m.at < "2026-10-28") as SlackMessage[];
    const conversations = [...fx.conversations, { id: "C0ANNOUNCE0001", name: "league-announcements", kind: "channel" }];
    await readSlack(db, { now: new Date("2026-10-28T13:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: first, conversations, users: fx.users }), notify, config, days: 30 });
    const announce: SlackMessage = { id: "C0ANNOUNCE0001:1793200000.000100", channelId: "C0ANNOUNCE0001", channelName: "league-announcements", userId: "U0DAVE0000001", userName: "dave", ts: "1793200000.000100", at: "2026-10-28T13:46:40.000Z", text: "Offseason calendar: QOs due June 28, free agency opens July 1." };
    const summer: TalkPush[] = [];
    const slack = new RecordedSlack({ identity: TOKEN,  messages: [...fx.messages, announce], conversations, users: fx.users });
    const r = await readSlack(db, { now: new Date("2026-10-28T14:00:00Z"), client: slack, notify, notifySummer: async (p) => void summer.push(p), config, days: 30 });
    expect(r.pushed).toContain(announce.id);
    expect(summer).toHaveLength(1);
    expect(summer[0]).toMatchObject({ postId: announce.id, title: "Summer 2027: a date for options and qualifying offers (June 28)", path: "/l/hawks/cap#summer" });
    // No offseason plan stored here: the date alone, no step's room.
    expect(summer[0]!.body).toContain("The date in it: June 28.");
    expect(summer[0]!.body).not.toContain("Step ");
    // League talk's own push (Portland's post) still goes; the announcement is never also League talk.
    expect(pushes.map((p) => p.postId)).not.toContain(announce.id);
    expect(r.note).toMatch(/\(1 summer date\)/);
    // The next read: nothing new, nothing again.
    await readSlack(db, { now: new Date("2026-10-28T15:00:00Z"), client: slack, notify, notifySummer: async (p) => void summer.push(p), config, days: 30 });
    expect(summer).toHaveLength(1);
    await close();
  });

  it("talk of joining another league in #general is one push, its own kind, once per post (Kyle, Dec 6 2026)", async () => {
    const { db, close, pushes, notify } = await setup();
    const first = fx.messages.filter((m: SlackMessage) => m.at < "2026-10-28") as SlackMessage[];
    await readSlack(db, { now: new Date("2026-10-28T13:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: first, conversations: fx.conversations, users: fx.users }), notify, config, days: 30 });
    const msg = (n: number, text: string): SlackMessage => ({ id: `C0GENERAL00001:179320000${n}.000100`, channelId: "C0GENERAL00001", channelName: "general", userId: "U0DAVE0000001", userName: "dave", ts: `179320000${n}.000100`, at: `2026-10-28T13:4${n}:00.000Z`, text });
    const join = msg(1, "Need 2 more owners for a Sleeper dynasty football league, $50 buy-in. Who's in?");
    const realNba = msg(2, "Woj: the Lakers need a center after the Ayton injury, they're looking for a big");
    const other: TalkPush[] = [];
    const slack = new RecordedSlack({ identity: TOKEN,  messages: [...fx.messages, join, realNba], conversations: fx.conversations, users: fx.users });
    const r = await readSlack(db, { now: new Date("2026-10-28T14:00:00Z"), client: slack, notify, notifyOtherLeague: async (p) => void other.push(p), config, days: 30 });
    expect(other.map((p) => p.postId)).toEqual([join.id]);
    expect(other[0]!.title).toMatch(/^Another league: .+ in #general \(football\)$/);
    // The real-NBA post is neither another league nor League talk's need for a center.
    expect(pushes.map((p) => p.postId)).not.toContain(realNba.id);
    expect(pushes.map((p) => p.postId)).not.toContain(join.id);
    expect(r.note).toMatch(/\(1 about another league\)/);
    await readSlack(db, { now: new Date("2026-10-28T15:00:00Z"), client: slack, notify, notifyOtherLeague: async (p) => void other.push(p), config, days: 30 });
    expect(other).toHaveLength(1);
    await close();
  });

  it("after a gap in the reads, League talk and a summer date over a day old are not pushed as new (audit BUG-020 of Dec 27)", async () => {
    const { db, close, pushes, notify } = await setup();
    const first = fx.messages.filter((m: SlackMessage) => m.at < "2026-10-28") as SlackMessage[];
    const conversations = [...fx.conversations, { id: "C0ANNOUNCE0001", name: "league-announcements", kind: "channel" }];
    await readSlack(db, { now: new Date("2026-10-28T13:00:00Z"), client: new RecordedSlack({ identity: TOKEN, messages: first, conversations, users: fx.users }), notify, config, days: 30 });
    const announce: SlackMessage = { id: "C0ANNOUNCE0001:1793200000.000100", channelId: "C0ANNOUNCE0001", channelName: "league-announcements", userId: "U0DAVE0000001", userName: "dave", ts: "1793200000.000100", at: "2026-10-28T13:46:40.000Z", text: "Offseason calendar: QOs due June 28, free agency opens July 1." };
    const summer: TalkPush[] = [];
    // Three days with no read (a lapsed token, Stop): Portland's Oct 28 post and the announcement are read now, both new.
    const slack = new RecordedSlack({ identity: TOKEN, messages: [...fx.messages, announce], conversations, users: fx.users });
    const r = await readSlack(db, { now: new Date("2026-10-31T14:00:00Z"), client: slack, notify, notifySummer: async (p) => void summer.push(p), config, days: 30 });
    expect(r.fresh).toBeGreaterThan(0);
    expect(pushes).toEqual([]);
    expect(summer).toEqual([]);
    // On the League tab they are still there.
    expect(r.talk!.teams.find((t) => t.teamId === POR)!.shopping.map((x) => x.name)).toContain("Keegan Murray");
    await close();
  });

  it("a read cut off by Slack's page cap pushes nothing, like the backfill (audit BUG-045)", async () => {
    const { db, close, pushes, notify } = await setup();
    const first = fx.messages.filter((m: SlackMessage) => m.at < "2026-10-28") as SlackMessage[];
    await readSlack(db, { now: new Date("2026-10-28T13:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: first, conversations: fx.conversations, users: fx.users }), notify, config, days: 30 });
    // The same new Portland post as above, but this read hit the page cap: a backlog, not new talk.
    const inner = new RecordedSlack({ identity: TOKEN,  messages: fx.messages, conversations: fx.conversations, users: fx.users });
    const capped = Object.assign(Object.create(inner), { searchSince: async (d: string) => ({ ...(await inner.searchSince(d)), truncated: true }) });
    const r = await readSlack(db, { now: new Date("2026-10-28T14:00:00Z"), client: capped, notify, config, days: 30 });
    expect(r.fresh).toBe(1);
    expect(r.pushed).toEqual([]);
    expect(pushes).toEqual([]);
    expect(r.note).toMatch(/page cap cut off older messages, so no pushes this read$/);
    await close();
  });

  it("parses the talk from every message stored in the 30-day window, not the 10 days used to de-duplicate (audit BUG-021)", async () => {
    const { db, close, notify } = await setup();
    // The backfill on Oct 28: the messages up to Oct 27.
    const first = fx.messages.filter((m: SlackMessage) => m.at < "2026-10-28") as SlackMessage[];
    await readSlack(db, { now: new Date("2026-10-28T13:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: first, conversations: fx.conversations, users: fx.users }), notify, config, days: 30 });
    // Nov 10, 13 days on: one new post. The backfill snapshot is past the 10-day de-duplication window, yet its posts
    // from Oct 23-27 are inside Kyle's 30 days and stay in the talk; the August ones are outside it.
    const portland = fx.messages[0] as SlackMessage;
    const nov10: SlackMessage = { ...portland, id: "C0TRADEBLOCK01:1794326400.000100", ts: "1794326400.000100", at: "2026-11-10T13:00:00.000Z", text: "Still shopping Myles Turner" };
    const now = new Date("2026-11-10T14:00:00Z");
    const r = await readSlack(db, { now, client: new RecordedSlack({ identity: TOKEN,  messages: [...first, nov10], conversations: fx.conversations, users: fx.users }), notify, config, days: 30 });
    expect(r.fresh).toBe(1);
    const ids = r.talk!.posts.map((p) => p.id);
    expect(ids).toContain(nov10.id);
    expect(ids).toContain("C0TRADEBLOCK01:1792758560.000300"); // Oct 23, from the backfill
    expect(ids).toContain("D0DENVERDM0001:1793136000.000700"); // Oct 27 DM, from the backfill
    expect(ids).not.toContain("C0TRADEBLOCK01:1785794984.000400"); // Aug 3: older than 30 days
    // A quiet read the next day rebuilds the talk once, so posts age out of the window day by day.
    const talks = async () => (await kinds(db, LEAGUE_TALK_KIND)).length;
    const before = await talks();
    await readSlack(db, { now: new Date("2026-11-11T16:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [...first, nov10], conversations: fx.conversations, users: fx.users }), notify, config, days: 30 });
    expect(await talks()).toBe(before + 1);
    await readSlack(db, { now: new Date("2026-11-11T17:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [...first, nov10], conversations: fx.conversations, users: fx.users }), notify, config, days: 30 });
    expect(await talks()).toBe(before + 1);
    // With a 7-day window (front-office.json slack.days), only the newest post is in it.
    const short = await readSlack(db, { now: new Date("2026-11-12T16:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: [...first, nov10], conversations: fx.conversations, users: fx.users }), notify, config, days: 7 });
    expect(short.talk!.posts.map((p) => p.id)).toEqual([nov10.id]);
    await close();
  });

  it("reads Kyle's window and push choice from front-office.json, with the defaults when it cannot (audit BUG-021)", () => {
    expect(slackSettings()).toEqual({ days: 30, push: true });
    expect(slackSettings(undefined, () => ({ connection: "user-token", channels: "all", dms: true, draft: true, push: false, days: 14 }))).toEqual({ days: 14, push: false });
    expect(slackSettings(undefined, () => undefined)).toEqual({});
    const warned: string[] = [];
    expect(
      slackSettings(
        (m) => void warned.push(m),
        () => {
          throw new Error("bad json");
        },
      ),
    ).toEqual({});
    expect(warned).toHaveLength(1);
  });

  it("pushes nothing when Kyle turned Slack pushes off", async () => {
    const { db, close, pushes, notify } = await setup();
    const first = fx.messages.filter((m: SlackMessage) => m.at < "2026-10-28") as SlackMessage[];
    await readSlack(db, { now: new Date("2026-10-28T13:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: first, conversations: fx.conversations, users: fx.users }), notify, config });
    const r = await readSlack(db, { now: new Date("2026-10-28T14:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: fx.messages, conversations: fx.conversations, users: fx.users }), notify, config, push: false });
    expect(r.fresh).toBe(1);
    expect(r.pushed).toEqual([]);
    expect(pushes).toEqual([]);
    await close();
  });

  it("stands without a league map, saying so", async () => {
    const { db, close, notify } = await setup(false);
    const r = await readSlack(db, { now: new Date("2026-10-28T14:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: fx.messages, conversations: fx.conversations, users: fx.users }), notify, config });
    expect(r.note).toContain("no league map yet, so no team or player matched");
    expect(r.talk!.teams).toEqual([]);
    expect(talkTeams(undefined)).toEqual([]);
    await close();
  });

  it("a refused token is one non-blocking exception and one push, closed by the next good read", async () => {
    const { db, close, notify } = await setup();
    const notes: string[] = [];
    const deps = { notify: async (title: string, body: string) => void notes.push(`${title}: ${body}`) };
    const f1 = await slackReadFailed(db, new SlackAuthError("invalid_auth"), deps);
    expect(f1).toEqual({ kind: "auth", message: "Slack refused the token: invalid_auth", raised: true });
    const f2 = await slackReadFailed(db, new SlackAuthError("invalid_auth"), deps);
    expect(f2.raised).toBe(false);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("SLACK_USER_TOKEN");
    const f3 = await slackReadFailed(db, new MissingSlackTokenError(), deps);
    expect(f3).toMatchObject({ kind: "auth", raised: true });
    const f4 = await slackReadFailed(db, new Error("ECONNRESET"), deps);
    expect(f4).toEqual({ kind: "other", message: "ECONNRESET", raised: false });
    const open = await db.select().from(exceptions).where(eq(exceptions.status, "open"));
    expect(open).toHaveLength(2);
    expect(open.every((e) => e.kind === "slack-login-required" && e.blocks === false)).toBe(true);
    await readSlack(db, { now: new Date("2026-10-28T14:00:00Z"), client: new RecordedSlack({ identity: TOKEN,  messages: fx.messages, conversations: fx.conversations, users: fx.users }), notify, config });
    expect(await db.select().from(exceptions).where(eq(exceptions.status, "open"))).toHaveLength(0);
    await close();
  });
});

describe("the read token's workspace (audit Dec 22 2026, H-06)", () => {
  it("refuses another workspace's token before anything is read, as an exception and one push", async () => {
    const { db } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const pushes: string[] = [];
    const notify = async () => undefined;
    for (const identity of [
      { userId: "UK2", teamId: "T04N19DPL3U", team: "AAA" },
      { userId: "UK3", teamId: "TOTHER" },
    ]) {
      const slack = new RecordedSlack({ identity, messages: [] });
      const err = await readSlack(db, { now: new Date("2026-10-28T13:00:00Z"), client: slack, notify, config: { ...config, workspaceId: "T022S1CA466", notWorkspaces: ["T04N19DPL3U"] }, days: 30 }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(WrongHawksWorkspaceError);
      expect(slack.searches).toEqual([]);
      const f = await slackReadFailed(db, err, { notify: async (title) => void pushes.push(title) });
      expect(f.kind).toBe("auth");
    }
    expect(pushes.length).toBeGreaterThan(0);
    expect(new Set(pushes)).toEqual(new Set(["Hawks: Slack needs a new token"]));
    // The league's own token reads.
    const ok = new RecordedSlack({ identity: TOKEN, messages: [] });
    await readSlack(db, { now: new Date("2026-10-28T13:00:00Z"), client: ok, notify, config: { ...config, workspaceId: "T022S1CA466" }, days: 30 });
    expect(ok.searches.length).toBe(1);
  });
  it("the repo's slack.json names The Dynasty Association and refuses the baseball league's workspace", () => {
    const c = slackConfig();
    expect(notHawksWorkspace(c, "T022S1CA466")).toBeUndefined();
    expect(notHawksWorkspace(c, "T04N19DPL3U")).toMatch(/another league/);
    expect(notHawksWorkspace(c, "TOTHER")).toMatch(/not The Dynasty Association/);
  });
});

