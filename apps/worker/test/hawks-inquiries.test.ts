/**
 * Trade inquiries on Slack in the worker (Kyle, Dec 1 2026: "Counters for inquiries", "DMs only", "3 versions + theirs",
 * "Notify me, post nothing"): the Knicks' DM of Dec 1 2026 read hour by hour. "Interested in precious" is notified once,
 * as an inquiry, with the brainstorm's counters built from the stored reads; Bagley named an hour later gets his own
 * push with the version built on him; Kyle's answers stop nothing; nothing is pushed twice, nothing from the backfill,
 * nothing over a day old; never also as League talk. Synthetic values, no account names.
 */
import { describe, expect, it } from "vitest";
import { RecordedSlack, type SlackMessage } from "@fa/connector-slack";
import type { FodsCapPage } from "@fa/connector-fods";
import { leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import type { LeagueTalk, OfferPush, TalkPush } from "@fa/planner";
import { and, desc, eq } from "drizzle-orm";
import { LEAGUE_TALK_KIND, readSlack } from "../src/lib/hawks-slack";
import { inquiryInput } from "../src/lib/hawks-inquiries";
import type { HawksLeagueSnapshot } from "../src/lib/hawks-league";

const ATL = "ey8ec4urmo1jpsti";
const NYK = "ntqrpbj7mo1jpstj";
const config = { owners: {}, nicknames: {} };
/** The read token\'s `auth.test` (audit H-06): The Dynasty Association, a user id no fixture posts with. */
const TOKEN = { userId: "U0KYLETOKEN1", teamId: "T022S1CA466", team: "The Dynasty Association" };
const conversations = [{ id: "D0KNICKSDM0001", kind: "dm" as const, userId: "U0NYK00000001" }];
const users = [
  { id: "U0NYK00000001", handle: "knicks", displayName: "New York Knicks", isBot: false, deleted: false },
  { id: "U0ATL00000001", handle: "kyle", displayName: "Atlanta Hawks (Kyle)", isBot: false, deleted: false },
];
const at = (iso: string) => String(Date.parse(iso) / 1000);
const dm = (iso: string, text: string, userId = "U0NYK00000001"): SlackMessage => {
  const ts = `${at(iso)}.000100`;
  return { id: `D0KNICKSDM0001:${ts}`, channelId: "D0KNICKSDM0001", channelName: "D0KNICKSDM0001", userId, userName: userId === "U0ATL00000001" ? "kyle" : "knicks", ts, at: new Date(iso).toISOString(), text, permalink: `https://example.slack.com/archives/D0KNICKSDM0001/p${ts.replace(".", "")}` };
};
// Tue Dec 1 2026 (PST): 6:33 AM, Kyle 7:08, 7:11, Kyle 7:15, 7:21; the hello on Nov 28 is in the backfill.
const hello = dm("2026-11-28T18:00:00Z", "Good luck this week");
const ask = dm("2026-12-01T14:33:04Z", "Interested in precious ");
const kyle1 = dm("2026-12-01T15:08:05Z", "Ok what did you have in mind? ", "U0ATL00000001");
const bagley = dm("2026-12-01T15:11:44Z", "Depends what your asking for him. I have bagley on a very similar deal, but expiring. Definitely wouldn't want to throw in any 1sts. Have 2nds. Could add another cheaper player as well");
const kyle2 = dm("2026-12-01T15:15:40Z", "Ok I’m gonna see what his interest is and I'll let u know ", "U0ATL00000001");
const plan = dm("2026-12-01T15:21:52Z", "Sounds like a plan ");

type Row = [id: string, name: string, ros: number, later: number[], age: number];
function team(teamId: string, teamName: string, rows: Row[], picks: Array<{ year: number; round: 1 | 2; from: string; fromTeamId?: string }>) {
  return {
    teamId,
    teamName,
    date: "2026-12-01",
    model: "t",
    ros: rows.map(([id, name, ros]) => ({ id, name, ros, gamesRemaining: 62, perGame: ros / 60, pPlay: 0.9, horizon: 0, horizonGames: 0, note: "" })),
    players: rows.map(([id, name]) => ({ id, name, positions: ["F", "C"], status: "active" })),
    unmatched: [],
    picks,
    dynasty: {
      model: "t",
      currentSeason: 2027,
      values: rows.map(([id, name, , later, age]) => ({ id, name, age, later, basis: "curve", note: "", flags: [] })),
      picks: [
        { year: 2027, round: 1, values: [0, 996, 1045, 1078, 1054] },
        { year: 2030, round: 1, values: [0, 0, 0, 0, 996] },
        { year: 2030, round: 2, values: [0, 0, 0, 0, 277] },
      ],
    },
  };
}
const depth = (p: string, n: number, v: number): Row[] => Array.from({ length: n }, (_, i) => [`${p}${i}`, `Depth ${p.toUpperCase()}${i}`, v, [v, v, v, v], 27]);

function leagueSnapshot(): Partial<HawksLeagueSnapshot> {
  return {
    date: "2026-12-01",
    generatedAt: "2026-12-01T07:39:00Z",
    myTeamId: ATL,
    model: "t",
    window: { seasons: 5, decay: 0.9 },
    map: [
      { teamId: NYK, name: "New York Knicks", shortName: "NYK", timeline: "contender", nowRank: 3 },
      { teamId: ATL, name: "Atlanta Hawks", shortName: "ATL", timeline: "rebuilder", nowRank: 30 },
    ] as unknown as HawksLeagueSnapshot["map"],
    ideas: [],
    values: {
      [ATL]: team(ATL, "Atlanta Hawks", [["05qtm", "Precious Achiuwa", 772, [1034, 940, 813, 699], 27], ["076t9", "Darryn Peterson", 1258, [1378, 1496, 1572, 1433], 20], ...depth("a", 6, 500)], [{ year: 2027, round: 1, from: "ATL", fromTeamId: ATL }]),
      [NYK]: team(NYK, "New York Knicks", [["049ki", "Marvin Bagley", 597, [714, 617, 459, 383], 28], ["06v8f", "Tyrese Proctor", 782, [788, 774, 727, 685], 23], ...depth("k", 6, 900)], [{ year: 2030, round: 1, from: "BKN" }, { year: 2030, round: 2, from: "NY", fromTeamId: NYK }]),
    } as unknown as HawksLeagueSnapshot["values"],
    failures: [],
    sell: [],
  };
}

const myTeamPage: FodsCapPage = {
  team: "Atlanta Hawks",
  season: "2026-27",
  seasons: ["2026-27", "2027-28"],
  payroll: 199_446_757,
  space: {},
  tradeRestrictions: [],
  capacity: {},
  units: [{ code: "ACTIVE-15", title: "Active Roster", unit: "active", contracts: [{ id: "a", name: "Precious Achiuwa", tags: [], unit: "active", salary: 15_044_000, years: [{ season: "2026-27", salary: 15_044_000 }, { season: "2027-28", salary: 15_796_200 }] }] }],
  picks: [],
};
const knicksBlock = { name: "New York Knicks", payroll: 216_071_500, contracts: [{ id: "b", name: "Marvin Bagley", tags: [], unit: "active", salary: 14_250_000, years: [{ season: "2026-27", salary: 14_250_000 }] }, { id: "p", name: "Tyrese Proctor", tags: [], unit: "active", salary: 1_980_000, years: [{ season: "2026-27", salary: 1_980_000 }] }, ...Array.from({ length: 6 }, (_, i) => ({ id: `k${i}`, name: `Depth K${i}`, tags: [], unit: "active", salary: 9_000_000, years: [{ season: "2026-27", salary: 9_000_000 }] }))] };

async function setup(league: Partial<HawksLeagueSnapshot> = leagueSnapshot()) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
  await saveSnapshot(h.db, { leagueId: "hawks", source: "fantrax", kind: "hawks-league", periodKey: "2026-12-01", fetchedAt: new Date("2026-12-01T07:39:00Z"), payload: league });
  await saveSnapshot(h.db, { leagueId: "hawks", source: "fods", kind: "fods-my-team", periodKey: "2026-12-01", fetchedAt: new Date("2026-12-01T07:39:00Z"), payload: { page: myTeamPage, ruleset: {} } });
  await saveSnapshot(h.db, { leagueId: "hawks", source: "fods", kind: "fods-rosters", periodKey: "2026-12-01", fetchedAt: new Date("2026-12-01T07:39:00Z"), payload: { page: { teams: [knicksBlock], unassigned: 0, verified: true, layout: "cards", season: "2026-27" } } });
  await saveSnapshot(h.db, { leagueId: "hawks", source: "worker", kind: "hawks-contracts", periodKey: "2026-12-01", fetchedAt: new Date("2026-12-01T07:39:00Z"), payload: { cards: [{ name: "Precious Achiuwa", fantraxId: "05qtm", call: "keeper", brief: "1,021 now → 813 in 2029-30 (line 758)" }] } });
  const talkPushes: TalkPush[] = [];
  const offerPushes: OfferPush[] = [];
  return { ...h, talkPushes, offerPushes, notify: async (p: TalkPush) => void talkPushes.push(p), notifyOffer: async (p: OfferPush) => void offerPushes.push(p) };
}
const latestTalk = async (db: Awaited<ReturnType<typeof openMemoryDb>>["db"]) => (await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, LEAGUE_TALK_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1))[0]!.payload as LeagueTalk;

describe("trade inquiries on Slack", () => {
  it("the Knicks' DM: the inquiry once with its counters, Bagley once with the version built on him; never as League talk, never twice", async () => {
    const s = await setup();
    const read = (now: string, messages: SlackMessage[]) => readSlack(s.db, { now: new Date(now), client: new RecordedSlack({ identity: TOKEN,  messages, conversations, users }), notify: s.notify, notifyOffer: s.notifyOffer, config, days: 30 });
    await read("2026-12-01T08:00:00Z", [hello]); // the backfill: nothing pushed
    const r1 = await read("2026-12-01T15:00:00Z", [hello, ask]);
    expect(r1.pushed).toEqual([ask.id]);
    expect(s.talkPushes).toEqual([]);
    const p1 = s.offerPushes[0]!;
    expect(p1.title).toBe("New York asks about Achiuwa: your counters");
    expect(p1.body).toContain('New York Knicks in a DM to you, Tue, Dec 1, 6:33 AM PST: "Interested in precious"');
    expect(p1.body).toContain("Precious Achiuwa:");
    expect(p1.body.split("\n").filter((l) => l.startsWith("· ")).length).toBeGreaterThan(0);
    expect(p1.body).toContain("Your contracts board: keeper, 1,021 now → 813 in 2029-30 (line 758).");
    expect(p1.body).toMatch(/Draft reply, not sent \(tell a chat to send it\): "Thanks for asking about Precious\./);
    expect(p1.path).toMatch(/^\/l\/hawks\/trades\?team=ntqrpbj7mo1jpstj&give=05qtm/);
    expect(r1.note).toMatch(/1 trade inquiry/);
    // The talk stores the inquiry.
    expect((await latestTalk(s.db)).inquiries?.map((q) => [q.id, q.players.map((p) => p.name)])).toEqual([[ask.id, ["Precious Achiuwa"]]]);

    // Kyle answers, the Knicks name Bagley: one push, the version built on him; Kyle's answers push nothing.
    const r2 = await read("2026-12-01T16:00:00Z", [hello, ask, kyle1, bagley, kyle2]);
    expect(r2.pushed).toEqual([bagley.id]);
    const p2 = s.offerPushes[1]!;
    expect(p2.title).toBe("New York named Bagley for Achiuwa");
    expect(p2.body.split("\n").filter((l) => l.startsWith("· "))).toEqual([expect.stringMatching(/^· Theirs, as named: Marvin Bagley · you -\d+\.\d\/g, them [+-]\d+\.\d\/g · salaries match/)]);
    expect(p2.path).toBe("/l/hawks/trades?team=ntqrpbj7mo1jpstj&give=05qtm&get=049ki");

    // Nothing more: "Sounds like a plan" names no one.
    const r3 = await read("2026-12-01T17:00:00Z", [hello, ask, kyle1, bagley, kyle2, plan]);
    expect(r3.pushed).toEqual([]);
    expect(s.offerPushes).toHaveLength(2);
    expect(s.talkPushes).toEqual([]);
    await s.close();
  });

  it("an inquiry read over a day after it was posted is not pushed; one Kyle answered before the read still is", async () => {
    const s = await setup();
    const read = (now: string, messages: SlackMessage[]) => readSlack(s.db, { now: new Date(now), client: new RecordedSlack({ identity: TOKEN,  messages, conversations, users }), notify: s.notify, notifyOffer: s.notifyOffer, config, days: 30 });
    await read("2026-12-01T08:00:00Z", [hello]);
    expect((await read("2026-12-02T15:00:00Z", [hello, ask])).pushed).toEqual([]);
    const t = await setup();
    const read2 = (now: string, messages: SlackMessage[]) => readSlack(t.db, { now: new Date(now), client: new RecordedSlack({ identity: TOKEN,  messages, conversations, users }), notify: t.notify, notifyOffer: t.notifyOffer, config, days: 30 });
    await read2("2026-12-01T08:00:00Z", [hello]);
    // Read once at 7:30 AM PST: the inquiry, Kyle's answer and Bagley together: one push, Bagley in it.
    const r = await read2("2026-12-01T15:30:00Z", [hello, ask, kyle1, bagley, kyle2]);
    expect(r.pushed).toEqual([ask.id]);
    expect(t.offerPushes[0]!.body).toContain("They named: Marvin Bagley.");
    expect(t.offerPushes[0]!.body).toMatch(/· Theirs, as named: Marvin Bagley/);
    await s.close();
    await t.close();
  });

  it("without dynasty values the inquiry still reaches Kyle, saying why it has no counters", async () => {
    const bare = leagueSnapshot();
    for (const v of Object.values(bare.values!)) delete (v as { dynasty?: unknown }).dynasty;
    const s = await setup(bare);
    const read = (now: string, messages: SlackMessage[]) => readSlack(s.db, { now: new Date(now), client: new RecordedSlack({ identity: TOKEN,  messages, conversations, users }), notify: s.notify, notifyOffer: s.notifyOffer, config, days: 30 });
    await read("2026-12-01T08:00:00Z", [hello]);
    const r = await read("2026-12-01T15:00:00Z", [hello, ask]);
    expect(r.pushed).toEqual([ask.id]);
    expect(s.offerPushes[0]!.body).toContain("No counters: no dynasty values for the Hawks on the league map.");
    expect(r.note).toMatch(/no counters \(no dynasty values for the Hawks on the league map\)/);
    await s.close();
  });

  it("builds the brainstorm's input from the stored reads: both rosters, the Knicks' picks, the salaries checked", async () => {
    const s = await setup();
    const { input } = await inquiryInput(s.db, leagueSnapshot() as HawksLeagueSnapshot, { now: new Date("2026-12-01T15:00:00Z"), ruleset: (await import("@fa/rules")).requireRuleset(JSON.parse((await import("node:fs")).readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8"))) });
    expect(input!.me.players.map((p) => p.name)).toContain("Precious Achiuwa");
    expect(input!.me.players.find((p) => p.name === "Precious Achiuwa")!.salary).toBe(15_044_000);
    const knicks = input!.teams.find((t) => t.teamId === NYK)!;
    expect(knicks).toMatchObject({ timeline: "contender", payroll: 216_071_500 });
    expect(knicks.picks.map((p) => p.id)).toEqual(["pick:2030|1|BKN", "pick:2030|2|NY"]);
    expect(input!.salary!(NYK, input!.me.players.filter((p) => p.id === "05qtm"), knicks.players.filter((p) => p.id === "049ki"))).toMatchObject({ verdict: "legal" });
    await s.close();
  });

  it("checks no salary on FODS reads over 72 hours old: the same trade is unchecked, so nothing is pitched on it (audit D-17)", async () => {
    const s = await setup();
    const ruleset = (await import("@fa/rules")).requireRuleset(JSON.parse((await import("node:fs")).readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
    const trade = (input: NonNullable<Awaited<ReturnType<typeof inquiryInput>>["input"]>) =>
      input.salary!(NYK, input.me.players.filter((p) => p.id === "05qtm"), input.teams.find((t) => t.teamId === NYK)!.players.filter((p) => p.id === "049ki"));
    // Read Tue Dec 1 at 11:39 PM PST: still good Thursday night, too old by Friday morning.
    const fresh = await inquiryInput(s.db, leagueSnapshot() as HawksLeagueSnapshot, { now: new Date("2026-12-04T07:00:00Z"), ruleset });
    expect(trade(fresh.input!)).toMatchObject({ verdict: "legal" });
    const old = await inquiryInput(s.db, leagueSnapshot() as HawksLeagueSnapshot, { now: new Date("2026-12-04T08:00:00Z"), ruleset });
    expect(trade(old.input!)).toMatchObject({ verdict: "unchecked" });
    expect(old.input!.teams.find((t) => t.teamId === NYK)!.payroll).toBeUndefined();
    await s.close();
  });
});
