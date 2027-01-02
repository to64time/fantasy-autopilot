/**
 * League talk from the real #tradeblock posts of Oct 28 2026 (fixtures/hawks/slack): owners matched to franchises only
 * by a unique name match, players by full name, a unique last name or a listed nickname, the asks and offers by the
 * sentence that holds them, the window, the ideas re-ranked, the pushes and the drafted reply. Pure.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type LeagueIdea } from "../src/nba/league";
import { COMMON_WORD_SURNAMES, type TalkTeam, draftSlackReply, feedDeals, matchOwner, parseLeagueTalk, rankIdeasByTalk, talkNewsLines, talkPushes, talkSummary } from "../src/nba/league-talk";

const root = new URL("../../../", import.meta.url).pathname;
const fx = JSON.parse(readFileSync(`${root}fixtures/hawks/slack/tradeblock-2026-10-28.json`, "utf8"));

const POR = "por0000000000001";
const DET = "det0000000000001";
const DEN = "den0000000000001";
const WAS = "was0000000000001";
const ATL = "ey8ec4urmo1jpsti";
const BOS = "bos0000000000001";
const teams: TalkTeam[] = [
  { teamId: POR, name: "Portland Trail Blazers", players: [{ id: "ja", name: "Ja Morant", positions: ["G"] }, { id: "murray", name: "Keegan Murray", positions: ["F"] }, { id: "turner", name: "Myles Turner", positions: ["C"] }, { id: "wemby", name: "Victor Wembanyama", positions: ["C"] }, { id: "simons", name: "Anfernee Simons", positions: ["G"] }] },
  { teamId: DET, name: "Detroit Pistons", players: [{ id: "garland", name: "Darius Garland", positions: ["G"] }, { id: "cade", name: "Cade Cunningham", positions: ["G"] }] },
  { teamId: DEN, name: "Denver Nuggets", players: [{ id: "bridges", name: "Mikal Bridges", positions: ["F"] }, { id: "nesmith", name: "Aaron Nesmith", positions: ["F"] }] },
  { teamId: WAS, name: "Washington Wizards", players: [{ id: "sarr", name: "Alex Sarr", positions: ["C"] }] },
  { teamId: ATL, name: "Atlanta Hawks", players: [{ id: "kuzma", name: "Kyle Kuzma", positions: ["F"] }, { id: "poole", name: "Jordan Poole", positions: ["G"] }, { id: "achiuwa", name: "Precious Achiuwa", positions: ["F", "C"] }] },
  { teamId: BOS, name: "Boston Celtics", players: [{ id: "tatum", name: "Jayson Tatum", positions: ["F"] }, { id: "brown", name: "Jaylen Brown", positions: ["G", "F"] }] },
];
const now = new Date("2026-10-28T21:00:00Z");
const talk = () => parseLeagueTalk({ messages: fx.messages, conversations: fx.conversations, users: fx.users, teams, myTeamId: ATL, nicknames: { Wemby: "Victor Wembanyama" }, now, days: 30 });

describe("each team's Slack members", () => {
  it("lists every member whose name points to the team, posts or not; never Kyle's team or a bot", () => {
    const t = parseLeagueTalk({
      messages: [],
      users: [
        { id: "U0WIZARDS1", handle: "joey", displayName: "Washington Wizards (Joey)" },
        { id: "U0DEN00001", handle: "sam", displayName: "Sam", realName: "Denver Nuggets (Sam)" },
        { id: "U0DEN00002", handle: "nug2", displayName: "Nuggets co-owner" },
        { id: "U0HAWKS001", handle: "kyle", displayName: "Atlanta Hawks (Kyle)" },
        { id: "U0BOTBOS01", handle: "bot", displayName: "Boston Celtics bot", isBot: true },
        { id: "U0NOBODY01", handle: "dave", displayName: "Dave" },
        { id: "U0OLDWAS01", handle: "gone", displayName: "Washington Wizards (old)", deleted: true },
      ],
      teams,
      myTeamId: ATL,
      now,
    });
    const ids = (id: string) => t.teams.find((x) => x.teamId === id)?.ownerIds;
    expect(ids(WAS)).toEqual(["U0WIZARDS1"]);
    expect(ids(DEN)).toEqual(["U0DEN00001", "U0DEN00002"]);
    expect(ids(ATL)).toBeUndefined();
    expect(ids(BOS)).toBeUndefined();
    expect(ids(DET)).toBeUndefined();
    // A deactivated member named for a team is kept apart, so a pitch never goes to his DM (audit BUG-054).
    expect(t.teams.find((x) => x.teamId === WAS)?.goneIds).toEqual(["U0OLDWAS01"]);
    expect(t.teams.find((x) => x.teamId === DEN)?.goneIds).toBeUndefined();
  });
});

describe("owners to franchises", () => {
  const la: TalkTeam[] = [{ teamId: "lal", name: "Los Angeles Lakers", players: [] }, { teamId: "lac", name: "LA Clippers", players: [] }, { teamId: "nyk", name: "New York Knicks", players: [] }, { teamId: "bkn", name: "Brooklyn Nets", players: [] }];
  it("matches the whole franchise name or exactly one nickname, else nothing", () => {
    expect(matchOwner(["LA Lakers (Denny)"], la)?.teamId).toBe("lal");
    expect(matchOwner(["Los Angeles Clippers (X)"], la)?.teamId).toBe("lac");
    expect(matchOwner(["Knicks fan Bob"], la)?.teamId).toBe("nyk");
    expect(matchOwner(["New York (Bob)"], la)).toBeUndefined();
    expect(matchOwner(["Dave-I'm not here anymore"], la)).toBeUndefined();
    expect(matchOwner(["U0X", "Dave"], la, { U0X: "bkn" })?.teamId).toBe("bkn");
  });
});

describe("the league talk", () => {
  it("keeps the window, classifies each post and reads who is shopping whom", () => {
    const t = talk();
    expect(t.since).toBe("2026-09-28");
    expect(t.posts.map((p) => p.id.split(":")[1])).toEqual(["1793194269.000100", "1793136600.000800", "1793136000.000700", "1793039441.000200", "1793036000.000900", "1792758560.000300"]);
    const por = t.posts[0]!;
    expect(por).toMatchObject({ kind: "trade-block", teamId: POR, teamName: "Portland Trail Blazers", author: "Portland Trailblazers", mine: false, openToAll: false, needs: [], offers: [], unmatched: [] });
    expect(por.shopping.map((p) => p.name)).toEqual(["Keegan Murray", "Myles Turner", "Victor Wembanyama"]); // "Ja" is a first name: not matched, never guessed
    expect(por.wants).toEqual([]);
    expect(t.posts[3]).toMatchObject({ teamId: POR, openToAll: true, shopping: [] });
    expect(t.posts[5]).toMatchObject({ teamId: DET, kind: "trade-block" });
    expect(t.posts[5]!.shopping.map((p) => p.name)).toEqual(["Darius Garland"]); // a unique last name
    // Dave: no franchise in his name; "Brown" is an everyday word, so only "Jaylen Brown" would match.
    expect(t.posts[4]).toMatchObject({ kind: "general", author: "Dave-I'm not here anymore", mentions: [], needs: [] });
    expect(t.posts[4]!.teamId).toBeUndefined();
    expect(t.unmatchedOwners).toEqual([{ author: "Dave-I'm not here anymore", posts: 1 }]);
    // The DM: Denver asks for a forward and names my player; my reply is mine, with Denver.
    expect(t.posts[2]).toMatchObject({ kind: "dm", teamId: DEN, needs: ["F"], shopping: [] });
    expect(t.posts[2]!.wants.map((w) => `${w.name}/${w.teamName}`)).toEqual(["Kyle Kuzma/Atlanta Hawks"]);
    expect(t.posts[1]).toMatchObject({ kind: "dm", mine: true, teamId: ATL, withTeamId: DEN, withTeamName: "Denver Nuggets" });
    expect(t.channels.map((c) => [c.name ?? c.kind, c.posts])).toEqual([["tradeblock", 3], ["dm", 2], ["general", 1]]);
  });

  it("sums each team up: shopping, needs, listens on everyone, DMs, quiet teams", () => {
    const t = talk();
    const por = t.teams.find((x) => x.teamId === POR)!;
    expect(por).toMatchObject({ posts: 2, owners: ["Portland Trailblazers"], openToAll: true, needs: [], lastAt: "2026-10-28T13:31:09.000Z", dms: 0 });
    expect(por.shopping.map((s) => [s.name, s.at.slice(0, 10)])).toEqual([["Keegan Murray", "2026-10-28"], ["Myles Turner", "2026-10-28"], ["Victor Wembanyama", "2026-10-28"]]);
    const den = t.teams.find((x) => x.teamId === DEN)!;
    expect(den).toMatchObject({ posts: 1, needs: ["F"], dms: 2, shopping: [] }); // the August posts are outside the window
    expect(t.teams.find((x) => x.teamId === WAS)).toMatchObject({ posts: 0, needs: [], offers: [] });
    expect(talkSummary(t)).toBe("6 posts in 30 days from 3 teams in 3 conversations; 4 players named as shopped; 2 DMs; 1 poster not matched to a team");
  });

  it("reads the asks and the offers by the sentence that holds them (the August posts, in a wider window)", () => {
    const t = parseLeagueTalk({ messages: fx.messages, conversations: fx.conversations, users: fx.users, teams, myTeamId: ATL, now, days: 120 });
    const was = t.posts.find((p) => p.teamId === WAS)!;
    expect(was.needs).toEqual(["G"]);
    expect(was.offers).toEqual(["picks", "expiring", "young"]);
    const den = t.teams.find((x) => x.teamId === DEN)!;
    expect(den.shopping.map((s) => s.name)).toEqual(["Mikal Bridges", "Aaron Nesmith"]);
    expect(t.posts.find((p) => p.text.startsWith("Nesmith"))!.shopping.map((s) => s.name)).toEqual(["Aaron Nesmith"]);
  });

  it("stands without a league map: every poster unmatched, no players", () => {
    const t = parseLeagueTalk({ messages: fx.messages, teams: [], now, days: 30 });
    expect(t.posts).toHaveLength(6);
    expect(t.posts.every((p) => p.mentions.length === 0 && !p.teamId)).toBe(true);
    expect(t.posts[0]!.author).toBe("logan"); // the search's username when there is no directory
  });
});

const idea = (teamId: string, teamName: string, give: [string, string], get: [string, string], me: number): LeagueIdea => ({ teamId, teamName, timeline: "middle", give: [give[0]], get: [get[0]], giveNames: [give[1]], getNames: [get[1]], shape: "1-for-1", mePerGame: me, themPerGame: 0.1, meBySeason: [], themBySeason: [], salary: { verdict: "unchecked" } });
const positions = (id: string) => teams.flatMap((t) => t.players).find((p) => p.id === id)?.positions ?? [];

describe("the ideas and the talk", () => {
  it("puts a team shopping a player we would get first and tags the needs we fill", () => {
    const ideas = [idea(DEN, "Denver Nuggets", ["kuzma", "Kyle Kuzma"], ["bridges", "Mikal Bridges"], 1.2), idea(POR, "Portland Trail Blazers", ["poole", "Jordan Poole"], ["murray", "Keegan Murray"], 0.9), idea(DET, "Detroit Pistons", ["achiuwa", "Precious Achiuwa"], ["cade", "Cade Cunningham"], 0.7)];
    const ranked = rankIdeasByTalk(ideas, talk(), positions);
    expect(ranked.map((i) => i.teamId)).toEqual([POR, DEN, DET]);
    expect(ranked[0]!.talk).toEqual({ shopping: ["Keegan Murray"], needs: [], lastAt: "2026-10-28T13:31:09.000Z" });
    expect(ranked[1]!.talk).toEqual({ shopping: [], needs: ["F"], lastAt: "2026-10-27T21:20:00.000Z" });
    expect(ranked[2]!.talk).toBeUndefined();
    expect(rankIdeasByTalk(ideas, undefined, positions).map((i) => i.teamId)).toEqual([DEN, POR, DET]);
  });

  it("pushes for a target shopped or a need a sell fills, never for my own post, and leaves a DM to the DM push", () => {
    const t = talk();
    const ctx = { targets: [{ id: "murray", name: "Keegan Murray" }], sells: [{ id: "kuzma", name: "Kyle Kuzma", positions: ["F"] }], ideasWith: (teamId: string) => (teamId === POR ? 1 : 0) };
    const pushes = talkPushes(t.posts, ctx);
    expect(pushes.map((p) => p.title)).toEqual(["League talk: Portland Trail Blazers is shopping Keegan Murray"]);
    expect(pushes[0]!.body).toBe('Portland Trail Blazers is shopping Keegan Murray, on your target list.\n"Really looking to cut deals on Ja, Keegan Murray, Myles Turner, and potentially Wemby" (in #tradeblock)\n1 idea with them on the League tab; 👍 drafts your reply.');
    expect(pushes.every((p) => p.path === "/l/hawks/league#talk")).toBe(true);
    // Denver's need came in a DM: every DM is pushed by dmPushes (Kyle, Dec 3 2026), which carries League talk's lines.
    const dm = t.posts.find((p) => p.kind === "dm" && !p.mine && p.teamId === DEN)!;
    expect(talkNewsLines(dm, ctx)).toEqual(["Denver Nuggets wants a forward; you have Kyle Kuzma to sell."]);
  });

  it("drafts the Slack reply in the owner's terms, for Kyle to send", () => {
    const t = talk();
    const por = t.posts[0]!;
    const d = draftSlackReply(idea(POR, "Portland Trail Blazers", ["poole", "Jordan Poole"], ["murray", "Keegan Murray"], 0.9), por, "Atlanta Hawks");
    expect(d).toContain("Hey, saw your post in #tradeblock about Keegan Murray and Myles Turner and Victor Wembanyama. Would you do Keegan Murray for Jordan Poole?");
    expect(d).toContain("it fits your lineup: +0.1 lineup points a game across your window by our numbers, nothing lost");
    expect(d).toContain("edit it, then send it yourself in Slack");
    const det = draftSlackReply({ ...idea(DET, "Detroit Pistons", ["poole", "Jordan Poole"], ["garland", "Darius Garland"], 0.9), timeline: "contender" }, t.posts[5]!, "Atlanta Hawks", { salaries: "legal, both within 125%" });
    expect(det.startsWith("Hey Bryan, saw your post in #tradeblock about Darius Garland.")).toBe(true);
    expect(det).toContain("it helps you now");
    expect(det).toContain("Salaries: legal, both within 125%.");
    expect(draftSlackReply(idea(DEN, "Denver Nuggets", ["kuzma", "Kyle Kuzma"], ["bridges", "Mikal Bridges"], 1), undefined, "Atlanta Hawks").startsWith("Hey, Would you do")).toBe(true);
  });
});

describe("whole words only (audit BUG-026)", () => {
  const MIA = "mia";
  const CHA = "cha";
  const BKN = "bkn";
  const nba: TalkTeam[] = [
    { teamId: ATL, name: "Atlanta Hawks", players: [{ id: "kuzma", name: "Kyle Kuzma", positions: ["F"] }] },
    { teamId: MIA, name: "Miami Heat", players: [] },
    { teamId: CHA, name: "Charlotte Hornets", players: [] },
    { teamId: BKN, name: "Brooklyn Nets", players: [] },
    { teamId: POR, name: "Portland Trail Blazers", players: [] },
  ];
  it("matches owners on whole words: Heather is no Heat, Hornets are no Nets", () => {
    expect(matchOwner(["Heather"], nba)).toBeUndefined();
    expect(matchOwner(["Charlotte Hornets (Jim)"], nba)?.teamId).toBe(CHA);
    expect(matchOwner(["Hornets fan"], nba)?.teamId).toBe(CHA);
    expect(matchOwner(["the Atlanta Hawks"], nba)?.teamId).toBe(ATL);
    expect(matchOwner(["Heat check"], nba)?.teamId).toBe(MIA);
    // Spaces may differ inside a name, never at its edges: "Trailblazers" is the Trail Blazers.
    expect(matchOwner(["Portland Trailblazers"], nba)?.teamId).toBe(POR);
    expect(matchOwner(["Trailblazers Tom"], nba)?.teamId).toBe(POR);
    expect(matchOwner(["Blazers"], nba)?.teamId).toBe(POR);
  });
  it("credits a deal only to the franchises it names", () => {
    const messages = [{ id: "d:1", channelId: "C1", ts: "1", at: "2026-10-28T12:00:00.000Z", userName: "Commish", text: "Finalized: the Atlanta Hawks send Kyle Kuzma to the Charlotte Hornets" }];
    const t = parseLeagueTalk({ messages, conversations: [{ id: "C1", name: "finalized-deals", kind: "channel" }], teams: nba, now, days: 30 });
    expect(t.teams.filter((x) => x.deals.length).map((x) => x.teamId).sort()).toEqual([ATL, CHA].sort());
    const heather = parseLeagueTalk({ messages: [{ id: "h:1", channelId: "C2", ts: "2", at: "2026-10-28T12:00:00.000Z", userId: "UH", text: "Kuzma available" }], conversations: [{ id: "C2", name: "tradeblock", kind: "channel" }], users: [{ id: "UH", handle: "heather", displayName: "Heather" }], teams: nba, now, days: 30 });
    expect(heather.posts[0]!.teamId).toBeUndefined();
    expect(heather.unmatchedOwners).toEqual([{ author: "Heather", posts: 1 }]);
  });
});

describe("Kyle's Slack list (slack.json owners and notTeams, Nov 5 2026)", () => {
  const CLE = "cle";
  const ORL = "orl";
  const nba: TalkTeam[] = [
    { teamId: CLE, name: "Cleveland Cavaliers", players: [] },
    { teamId: ORL, name: "Orlando Magic", players: [] },
  ];
  const users = [
    { id: "UK", handle: "coachkb1042", displayName: "Cavs-kyle", realName: "Kyle Brown" },
    { id: "UZ", handle: "zcorby1842", displayName: "Zach (Magic)" },
    { id: "UW", handle: "woj_bombs", displayName: "WOJ Bombs" },
    { id: "UB", handle: "billys150", displayName: "Billy the Kid Sports Agency", realName: "Billy" },
  ];
  const conversations = [{ id: "C1", name: "tradeblock", kind: "channel" as const }, { id: "C2", name: "general", kind: "channel" as const }];
  const messages = [
    { id: "m:1", channelId: "C1", ts: "1", at: "2026-10-28T12:00:00.000Z", userId: "UK", text: "Looking for picks, young players and cap flexibility. Everyone available" },
    { id: "m:2", channelId: "C2", ts: "2", at: "2026-10-28T12:01:00.000Z", userId: "UZ", text: "Thats crazy" },
    { id: "m:3", channelId: "C2", ts: "3", at: "2026-10-28T12:02:00.000Z", userId: "UW", text: "Mo Bamba accepted an offer from the Orlando Magic" },
    { id: "m:4", channelId: "C2", ts: "4", at: "2026-10-28T12:03:00.000Z", userId: "UB", text: "Good lord" },
  ];
  it("reads nothing from the short names alone: every poster unmatched", () => {
    const t = parseLeagueTalk({ messages, conversations, users, teams: nba, now, days: 30 });
    // "Zach (Magic)": the parenthetical is dropped; "Cavs" is no nickname. WOJ Bombs names no franchise in its own name.
    expect(t.posts.every((p) => !p.teamId)).toBe(true);
    expect(t.unmatchedOwners.map((u) => u.author).sort()).toEqual(["Billy the Kid Sports Agency", "Cavs-kyle", "WOJ Bombs", "Zach (Magic)"]);
  });
  it("ties Kyle's owners by Slack id and keeps the no-franchise accounts off the unmatched list, their posts kept", () => {
    const t = parseLeagueTalk({ messages, conversations, users, teams: nba, owners: { UK: CLE, UZ: ORL }, notTeams: ["UW", "billys150"], now, days: 30 });
    const by = (id: string) => t.posts.find((p) => p.id === id)!;
    expect(by("m:1")).toMatchObject({ teamId: CLE, author: "Cavs-kyle", openToAll: true });
    expect(by("m:2")).toMatchObject({ teamId: ORL, author: "Zach (Magic)" });
    // A no-franchise account is never matched, even when its own words name a team.
    expect(by("m:3").teamId).toBeUndefined();
    expect(by("m:4").teamId).toBeUndefined();
    expect(t.posts).toHaveLength(4);
    expect(t.unmatchedOwners).toEqual([]);
    expect(t.teams.find((x) => x.teamId === CLE)).toMatchObject({ owners: ["Cavs-kyle"], openToAll: true, posts: 1 });
  });
});

describe("last names (audit BUG-027)", () => {
  const GSW = "gsw";
  const MIL = "mil";
  const nba: TalkTeam[] = [
    { teamId: GSW, name: "Golden State Warriors", players: [{ id: "steph", name: "Stephen Curry", positions: ["G"] }, { id: "small", name: "Javon Small", positions: ["G"] }, { id: "queen", name: "Derik Queen", positions: ["C"] }] },
    { teamId: MIL, name: "Milwaukee Bucks", players: [{ id: "giannis", name: "Giannis Antetokounmpo", positions: ["F"] }, { id: "lundy", name: "Seth Lundy", positions: ["F"] }] },
    { teamId: ATL, name: "Atlanta Hawks", players: [{ id: "kuzma", name: "Kyle Kuzma", positions: ["F"] }] },
  ];
  const named = (text: string, extra: { otherPlayers?: string[] } = {}) => {
    const t = parseLeagueTalk({ messages: [{ id: "m:1", channelId: "C1", ts: "1", at: "2026-10-28T12:00:00.000Z", userName: "Atlanta Hawks", text }], conversations: [{ id: "C1", name: "tradeblock", kind: "channel" }], teams: nba, now, days: 30, ...extra });
    return { names: t.posts[0]!.mentions.map((p) => p.name), unmatched: t.posts[0]!.unmatched, needs: t.posts[0]!.needs };
  };
  it("a different first name before a last name is someone else, never guessed", () => {
    expect(named("Would take Seth Curry for depth")).toEqual({ names: [], unmatched: ["seth curry"], needs: [] });
    expect(named("anyone want seth curry")).toMatchObject({ names: [], unmatched: ["seth curry"] }); // "seth": a rostered first name (Seth Lundy)
    expect(named("Shopping Thanasis Antetokounmpo")).toMatchObject({ names: [], unmatched: ["thanasis antetokounmpo"] });
    // A free agent named in full (Fantrax's pool, when the worker passes it) is about him, even first in a sentence.
    expect(named("Thanasis Antetokounmpo is available", { otherPlayers: ["Thanasis Antetokounmpo", "Seth Curry"] })).toMatchObject({ names: [], unmatched: [] });
  });
  it("still reads his own last name: alone, after his short first name, or in a list", () => {
    expect(named("Curry available").names).toEqual(["Stephen Curry"]);
    expect(named("Would move Steph Curry").names).toEqual(["Stephen Curry"]);
    expect(named("Kuzma Curry for picks").names.sort()).toEqual(["Kyle Kuzma", "Stephen Curry"]);
    expect(named("Kuzma, Seth Curry, Antetokounmpo").names.sort()).toEqual(["Giannis Antetokounmpo", "Kyle Kuzma"]);
    expect(named("Will Curry play tonight?").names).toEqual(["Stephen Curry"]);
  });
  it("reads a need in a sentence that also offers something, clause by clause (audit BUG-124)", () => {
    expect(named("Looking for a center, willing to move picks.").needs).toEqual(["C"]);
    // A verbless clause follows the one before it; the offer's own clause states no need.
    expect(named("Looking for a guard, a wing or a big, willing to move picks").needs).toEqual(["G", "F", "C"]);
    expect(named("Willing to move my center, looking for picks").needs).toEqual([]);
    expect(named("My center is available but I need a guard").needs).toEqual(["G"]);
    // One clause holding both verbs stays unread, as a whole sentence with both was.
    expect(named("looking for a center and willing to move a guard").needs).toEqual([]);
    // A plain want is read as before, commas or not.
    expect(named("Need a guard, forward or center").needs).toEqual(["G", "F", "C"]);
  });
  it("reads the asks of Dec 2026's #tradeblock: a position letter, a question for the block", () => {
    // Lakers, Dec 4 2026, and Clippers, Dec 5 2026 (both were read as no need, so no push).
    expect(named("Looking for a G upgrade").needs).toEqual(["G"]);
    expect(named("Any guards otb? Have Hartenstein, Dunn, picks available. Open to idea from a role player to a really good one").needs).toEqual(["G"]);
    expect(named("anyone have a big available?").needs).toEqual(["C"]);
    expect(named("Need an F/C").needs).toEqual(["F", "C"]);
    // An offer stays an offer: not a question, or a question naming no position.
    expect(named("Any guards otb").needs).toEqual([]);
    expect(named("Guards available, any takers?").needs).toEqual([]);
    expect(named("Any offers?").needs).toEqual([]);
    // "G League" is no guard.
    expect(named("looking for a G League call up").needs).toEqual([]);
  });
  it("everyday words are not players: a small forward is not Javon Small", () => {
    expect(named("looking for a small forward")).toEqual({ names: [], unmatched: [], needs: ["F"] });
    expect(named("the queen of the boards").names).toEqual([]);
    expect(named("Javon Small and Derik Queen available").names.sort()).toEqual(["Derik Queen", "Javon Small"]);
    for (const w of ["small", "queen", "wade", "coward", "fears", "council", "monk"]) expect(COMMON_WORD_SURNAMES.has(w)).toBe(true);
  });
});

describe("days in Pacific time (audit BUG-196)", () => {
  it("the window's first day and an agent note's day are Pacific days, not UTC's", () => {
    // Tue Nov 24, 6:00 PM PST (Wed 02:00 UTC); the agent posted at 5:00 PM PST (Wed 01:00 UTC).
    const late = new Date("2026-11-25T02:00:00Z");
    const t = parseLeagueTalk({ messages: [{ id: "m:1", channelId: "CA", ts: "1", at: "2026-11-25T01:00:00.000Z", userName: "An Agent", text: "Kyle Kuzma's camp is listening" }], conversations: [{ id: "CA", name: "agents", kind: "channel" }], teams, now: late, days: 30 });
    expect(t.since).toBe("2026-10-25");
    expect(t.notes).toEqual(["2026-11-24: an agent's post names Kyle Kuzma, who is on Atlanta Hawks's roster"]);
  });
});

describe("names with an apostrophe or dotted initials (audit BUG-172)", () => {
  const SAC = "sac";
  const nba: TalkTeam[] = [
    { teamId: SAC, name: "Sacramento Kings", players: [{ id: "fox", name: "De'Aaron Fox", positions: ["G"] }, { id: "oneale", name: "Royce O'Neale", positions: ["F"] }, { id: "ware", name: "Kel'el Ware", positions: ["C"] }, { id: "pj", name: "P.J. Washington", positions: ["F"] }, { id: "ajg", name: "A.J. Green", positions: ["G"] }] },
    { teamId: ATL, name: "Atlanta Hawks", players: [{ id: "kuzma", name: "Kyle Kuzma", positions: ["F"] }] },
  ];
  const named = (text: string, extra: { otherPlayers?: string[] } = {}) => {
    const t = parseLeagueTalk({ messages: [{ id: "m:1", channelId: "C1", ts: "1", at: "2026-10-28T12:00:00.000Z", userName: "Atlanta Hawks", text }], conversations: [{ id: "C1", name: "tradeblock", kind: "channel" }], teams: nba, now, days: 30, ...extra });
    return { names: t.posts[0]!.mentions.map((p) => p.name).sort(), unmatched: t.posts[0]!.unmatched, openToAll: t.posts[0]!.openToAll };
  };
  it("matches the full name as the roster writes it: straight or curly apostrophe, dotted or plain initials", () => {
    expect(named("De'Aaron Fox and Royce O'Neale are available. Also Kel'el Ware and P.J. Washington.").names).toEqual(["De'Aaron Fox", "Kel'el Ware", "P.J. Washington", "Royce O'Neale"]);
    expect(named("Royce O’Neale is on the block").names).toEqual(["Royce O'Neale"]);
    expect(named("A.J. Green available").names).toEqual(["A.J. Green"]);
    expect(named("AJ Green and PJ Washington for picks").names).toEqual(["A.J. Green", "P.J. Washington"]);
  });
  it("a possessive still names him, and a different first name before an apostrophe surname is someone else", () => {
    expect(named("Fox's deal is up; Kuzma's too").names).toEqual(["Kyle Kuzma"]);
    expect(named("De'Aaron Fox's deal is up").names).toEqual(["De'Aaron Fox"]);
    expect(named("O'Neale's contract runs out").names).toEqual(["Royce O'Neale"]);
    expect(named("Would take Shaq O'Neale for depth")).toMatchObject({ names: [], unmatched: ["shaq oneale"] });
    expect(named("everyone's available").openToAll).toBe(true);
  });
});

describe("the site's feed and the agents' tags (Nov 2026)", () => {
  const GSW = "gsw";
  const POR2 = "por";
  const MIN = "min";
  const MIA = "mia";
  const LAC = "lac";
  const IND = "ind";
  const OKC = "okc";
  const WAS2 = "was";
  const TOR = "tor";
  const MEM = "mem";
  const nba: TalkTeam[] = [
    { teamId: GSW, name: "Golden State Warriors", players: [{ id: "ja", name: "Ja Morant", positions: ["G"] }, { id: "wiseman", name: "James Wiseman", positions: ["C"] }, { id: "mcl", name: "Jordan McLaughlin", positions: ["G"] }] },
    { teamId: POR2, name: "Portland Trail Blazers", players: [{ id: "sj", name: "Spencer Jones", positions: ["F"] }, { id: "oubre", name: "Kelly Oubre Jr.", positions: ["F"] }, { id: "vuk", name: "Tristan Vukcevic", positions: ["C"] }] },
    { teamId: MIN, name: "Minnesota Timberwolves", players: [{ id: "champ", name: "Julian Champagnie", positions: ["F"] }] },
    { teamId: MIA, name: "Miami Heat", players: [{ id: "sheppard", name: "Reed Sheppard", positions: ["G"] }] },
    { teamId: LAC, name: "Los Angeles Clippers", players: [{ id: "bey", name: "Saddiq Bey", positions: ["F"] }] },
    { teamId: IND, name: "Indiana Pacers", players: [{ id: "leaky", name: "Leaky Black", positions: ["F"] }, { id: "harris", name: "Tobias Harris", positions: ["F"] }] },
    { teamId: OKC, name: "Oklahoma City Thunder", players: [{ id: "reed", name: "Paul Reed", positions: ["C"] }] },
    { teamId: WAS2, name: "Washington Wizards", players: [{ id: "small", name: "Javon Small", positions: ["G"] }] },
    { teamId: TOR, name: "Toronto Raptors", players: [] },
    { teamId: MEM, name: "Memphis Grizzlies", players: [] },
  ];
  const conversations = [
    { id: "CW", name: "woj-bombs", kind: "channel" as const },
    { id: "CF", name: "finalized-officialdeals-agentspostonly", kind: "channel" as const },
    { id: "CR", name: "rostertransactions", kind: "channel" as const },
    { id: "CC", name: "callup-senddown", kind: "channel" as const },
  ];
  const users = [
    { id: "UWOJ", handle: "woj_bombs", displayName: "WOJ Bombs" },
    { id: "UBILLY", handle: "billys150", displayName: "Billy the Kid Sports Agency" },
    { id: "UCOMM", handle: "commish", displayName: "Memphis Grizzlies (Commish)" },
    { id: "UGSW", handle: "sam", displayName: "Golden State Warriors (Sam)" },
    { id: "UOKC", handle: "jasonn", displayName: "JasonN (OKC)" },
    { id: "UWAS", handle: "joey", displayName: "Washington Wizards (Joey)" },
  ];
  // The lines as Slack sent them, Nov 19-22 2026 (offer ids shortened).
  const msg = (id: string, channelId: string, userId: string, at: string, text: string) => ({ id, channelId, userId, ts: id, at, text });
  const messages = [
    msg("w1", "CW", "UWOJ", "2026-11-19T22:24:01.000Z", ":left_right_arrow: *Trade* — Golden State Warriors send Spencer Jones, Kelly Oubre Jr., Tristan Vukcevic, 2027 1st (NO), 2028 2nd (GS) to Portland Trail Blazers for Ja Morant. /nba/trades"),
    msg("w2", "CW", "UCOMM", "2026-11-19T22:27:34.000Z", "<!channel>\n \nBREAKING.\n \nThe Golden State Warriors have acquired Ja Morant (50% retained) from the Portland Trail Blazers in exchange for Spencer Jones"),
    msg("w3", "CW", "UWOJ", "2026-11-20T03:31:52.000Z", ":white_check_mark: *Saddiq Bey* — Billy the Kid Sports Agency accepted extension from LA Clippers (3yr / $63.0M total · starts 2027-28). /nba/offers/5ff245c5"),
    msg("w4", "CW", "UWOJ", "2026-11-20T20:14:22.000Z", ":white_check_mark: *James Wiseman* — Billy the Kid Sports Agency accepted offer from Golden State Warriors (1yr / $2.4M total). /nba/offers/a1fcd062"),
    msg("w5", "CW", "UCOMM", "2026-11-17T00:00:00.000Z", "<!channel> WEEK 4 STAT REPORT :trophy: Best: <@UGSW>, 2,580.25 season FPts (603 this week)."),
    msg("w6", "CW", "UWOJ", "2026-11-22T04:37:15.000Z", ":left_right_arrow: *Trade* — Minnesota Timberwolves send Reed Sheppard, 2027 1st (MIN) to Miami Heat for Julian Champagnie, 2027 2nd (OKC). /nba/trades"),
    msg("f1", "CF", "UBILLY", "2026-11-20T20:16:48.000Z", "The <@UGSW> sign James Wiseman to a 1 year minimum contract \n\nYear 1: $2,449,421"),
    msg("f2", "CF", "UBILLY", "2026-11-20T20:16:30.000Z", "The <@UGSW> sign Jordan McLaughlin to a 1 year minimum contract \n\nYear 1: $2,449,421"),
    msg("f3", "CF", "UBILLY", "2026-11-17T20:11:38.000Z", "The <@UOKC> Thunder extend Paul Reed for 4 years, guaranteeing him $96.75 million! :moneybag:"),
    msg("r1", "CR", "UWOJ", "2026-11-21T07:20:32.000Z", ":memo: *Indiana Pacers* requested to call up *Leaky Black* (pending commissioner approval)"),
    msg("r2", "CR", "UWOJ", "2026-11-22T04:37:05.000Z", ":white_check_mark: Approved: *Leaky Black* called up from the G-League (Indiana Pacers)"),
    msg("r3", "CR", "UWOJ", "2026-11-21T07:19:16.000Z", ":hospital: *Indiana Pacers* placed *Tobias Harris* on IR (marked OUT)"),
    msg("r4", "CR", "UWOJ", "2026-11-22T13:05:50.000Z", ":pen: *Toronto Raptors* signed *Alex Morales* to a G-League contract ($4,000)"),
    msg("r5", "CR", "UWOJ", "2026-11-22T14:00:00.000Z", ":wave: *Indiana Pacers* waived *Jalen Smith*"),
    msg("r6", "CR", "UCOMM", "2026-11-10T18:00:00.000Z", 'has renamed the channel from "polls" to "rostertransactions"'),
    msg("r7", "CR", "UWOJ", "2026-11-20T19:44:44.000Z", ":arrow_down: *NaeQwan Tomlin* sent down to the G-League (Washington Wizards)"),
    msg("c1", "CC", "UWAS", "2026-11-19T15:56:37.000Z", "Call up Javon Small "),
    msg("c2", "CC", "UCOMM", "2026-10-24T18:00:00.000Z", "Done! <@UGSW> <@UWAS> "),
    msg("c3", "CC", "UCOMM", "2026-11-20T15:07:47.000Z", "<!channel> \n\nNo longer do you need to request call up/send downs in two places!"),
  ];
  const now2 = new Date("2026-11-22T19:00:00Z");
  const talk2 = () => parseLeagueTalk({ messages, conversations, users, teams: nba, owners: { UOKC: OKC }, notTeams: ["UWOJ", "UBILLY"], now: now2, days: 30 });
  const deals = (t: ReturnType<typeof talk2>, id: string) => t.teams.find((x) => x.teamId === id)!.deals.map((d) => d.summary ?? d.text);

  it("reads each line of the feed into deals, one per side, and nothing else", () => {
    expect(feedDeals(messages[0]!.text, nba)).toEqual([
      { teamId: GSW, type: "trade", summary: "Traded Spencer Jones, Kelly Oubre Jr., Tristan Vukcevic, 2027 1st (NO), 2028 2nd (GS) to Portland Trail Blazers for Ja Morant", players: ["Spencer Jones", "Kelly Oubre Jr.", "Tristan Vukcevic", "Ja Morant"], sent: ["Spencer Jones", "Kelly Oubre Jr.", "Tristan Vukcevic"] },
      { teamId: POR2, type: "trade", summary: "Traded Ja Morant to Golden State Warriors for Spencer Jones, Kelly Oubre Jr., Tristan Vukcevic, 2027 1st (NO), 2028 2nd (GS)", players: ["Spencer Jones", "Kelly Oubre Jr.", "Tristan Vukcevic", "Ja Morant"], sent: ["Ja Morant"] },
    ]);
    expect(feedDeals(messages[2]!.text, nba)).toEqual([{ teamId: LAC, type: "extension", summary: "Extended Saddiq Bey (3yr / $63.0M total · starts 2027-28)", players: ["Saddiq Bey"] }]); // "LA" is Los Angeles
    expect(feedDeals(messages[3]!.text, nba)).toEqual([{ teamId: GSW, type: "signing", summary: "Signed James Wiseman (1yr / $2.4M total)", players: ["James Wiseman"] }]);
    expect(feedDeals(messages[9]!.text, nba)).toEqual([{ teamId: IND, type: "request", summary: "Asked to call up Leaky Black (pending approval)", players: ["Leaky Black"], move: "call-up" }]);
    expect(feedDeals(messages[10]!.text, nba)).toEqual([{ teamId: IND, type: "call-up", summary: "Called up Leaky Black", players: ["Leaky Black"] }]);
    expect(feedDeals(messages[11]!.text, nba)).toEqual([{ teamId: IND, type: "injured-list", summary: "Placed Tobias Harris on IR", players: ["Tobias Harris"] }]);
    expect(feedDeals(messages[12]!.text, nba)).toEqual([{ teamId: TOR, type: "g-league-signing", summary: "Signed Alex Morales to a G-League contract ($4,000)", players: ["Alex Morales"] }]);
    expect(feedDeals(messages[16]!.text, nba)).toEqual([]);
    expect(feedDeals(":handshake: *Washington Wizards* converted *Jalen Slawson* to a two-way contract", nba)).toEqual([{ teamId: WAS2, type: "two-way", summary: "Converted Jalen Slawson to a two-way contract", players: ["Jalen Slawson"] }]);
    // The commissioner's news and a stat report are no feed lines; a team that names no franchise, or two, is none.
    expect(feedDeals(messages[1]!.text, nba)).toEqual([]);
    expect(feedDeals(messages[4]!.text, nba)).toEqual([]);
    expect(feedDeals(":hospital: *Ja Morant* (POR) status changed from Probable → Probable — Elbow", nba)).toEqual([]); // an injury status, no deal
    expect(feedDeals(":white_check_mark: *Jabari Walker* — Billy the Kid Sports Agency accepted offer from Utah Jazz (1yr / $2.4M total).", nba)).toEqual([]);
    expect(feedDeals(":left_right_arrow: *Trade* — Golden State Warriors send Ja Morant to Golden State Warriors for Spencer Jones.", nba)).toEqual([]);
  });

  it("credits every team its deals: the feed first, the agents' tags, an owner's own call-up, once each", () => {
    const t = talk2();
    expect(t.posts.find((p) => p.id === "w1")).toMatchObject({ kind: "news", aboutTeamIds: [GSW, POR2] });
    expect(t.posts.find((p) => p.id === "r1")).toMatchObject({ kind: "transaction" });
    // Golden State: the trade and the feed's Wiseman signing; the agent's Wiseman post repeats it, McLaughlin's has no feed line.
    expect(deals(t, GSW)).toEqual(["The @Golden State Warriors (Sam) sign Jordan McLaughlin to a 1 year minimum contract \n\nYear 1: $2,449,421", "Signed James Wiseman (1yr / $2.4M total)", "Traded Spencer Jones, Kelly Oubre Jr., Tristan Vukcevic, 2027 1st (NO), 2028 2nd (GS) to Portland Trail Blazers for Ja Morant"]);
    expect(t.teams.find((x) => x.teamId === GSW)!.deals[0]).toMatchObject({ postId: "f2", players: ["Jordan McLaughlin"] });
    expect(t.posts.find((p) => p.id === "f1")!.aboutTeamIds).toBeUndefined();
    expect(deals(t, POR2)).toEqual(["Traded Ja Morant to Golden State Warriors for Spencer Jones, Kelly Oubre Jr., Tristan Vukcevic, 2027 1st (NO), 2028 2nd (GS)"]);
    expect(deals(t, MIN)).toEqual(["Traded Reed Sheppard, 2027 1st (MIN) to Miami Heat for Julian Champagnie, 2027 2nd (OKC)"]);
    expect(deals(t, MIA)).toEqual(["Traded Julian Champagnie, 2027 2nd (OKC) to Minnesota Timberwolves for Reed Sheppard, 2027 1st (MIN)"]);
    expect(deals(t, LAC)).toEqual(["Extended Saddiq Bey (3yr / $63.0M total · starts 2027-28)"]);
    // OKC: named ("Thunder") and tagged by Kyle's owners list: one deal.
    expect(deals(t, OKC)).toEqual(["The @JasonN (OKC) Thunder extend Paul Reed for 4 years, guaranteeing him $96.75 million! :moneybag:"]);
    // Indiana: the approved call-up supersedes its request; an unknown line is kept in plain words.
    expect(deals(t, IND)).toEqual(["Indiana Pacers waived Jalen Smith", "Called up Leaky Black", "Placed Tobias Harris on IR"]);
    expect(deals(t, TOR)).toEqual(["Signed Alex Morales to a G-League contract ($4,000)"]);
    // Washington: its owner's call-up post and the feed's send-down; the commissioner's replies are no moves.
    expect(deals(t, WAS2)).toEqual(["Sent down NaeQwan Tomlin", "Call up Javon Small "]);
    expect(deals(t, MEM)).toEqual([]);
    expect(t.unmatchedOwners).toEqual([]);
  });
});

describe("group DMs", () => {
  it("names the other teams in a group DM from the members in its name", () => {
    const t = parseLeagueTalk({
      messages: [{ id: "C0AV:1796400000.000100", channelId: "C0AV", userId: "UATL", ts: "1796400000.000100", at: "2026-10-28T20:00:00Z", text: "Would you do Poole for Tatum?" }],
      conversations: [{ id: "C0AV", name: "mpdm-sam.den--to64time--noahb--stranger-1", kind: "group-dm" }],
      users: [
        { id: "UATL", handle: "to64time", displayName: "Atlanta Hawks (Kyle)" },
        { id: "UDEN", handle: "sam.den", displayName: "Denver Nuggets (Sam)" },
        { id: "UBOS", handle: "noahb", displayName: "Boston Celtics (Noah)" },
        { id: "UX", handle: "stranger", displayName: "Someone" },
      ],
      teams,
      myTeamId: ATL,
      now,
      days: 30,
    });
    const p = t.posts[0]!;
    expect(p.mine).toBe(true);
    expect(p.channel.kind).toBe("group-dm");
    expect(p.withTeamIds?.sort()).toEqual([BOS, DEN].sort());
    expect(p.withTeamId).toBeUndefined();
  });
});

describe("Kyle's own posts by his user id (audit Dec 22 2026, H-06)", () => {
  const msg = (userId: string) => ({ id: `C0TB:1796400000.00010${userId.length}`, channelId: "C0TB", channelName: "tradeblock", userId, ts: "1796400000.000100", at: "2026-10-28T20:00:00Z", text: "Kuzma is available" });
  const read = (displayName: string, me?: string) =>
    parseLeagueTalk({ messages: [msg("UATL")], conversations: [{ id: "C0TB", name: "tradeblock", kind: "channel" }], users: [{ id: "UATL", handle: "to64time", displayName }], teams, myTeamId: ATL, ...(me ? { me } : {}), now, days: 30 }).posts[0]!;
  it("keeps his posts his after he renames himself, when the token says who he is", () => {
    expect(read("Atlanta Hawks (Kyle)").mine).toBe(true);
    // A display name that no longer names the Hawks hid his posts before the id was known.
    expect(read("Kyle").mine).toBe(false);
    const p = read("Kyle", "UATL");
    expect(p.mine).toBe(true);
    expect(p.teamId).toBe(ATL);
  });
  it("still finds him by name when the token's id is someone else's", () => {
    expect(read("Atlanta Hawks (Kyle)", "U0OTHER").mine).toBe(true);
  });
});

describe("a DM's member and the owners' names (audit Dec 22 2026, X-11)", () => {
  it("keeps who the DM is with, and each owner's Slack name, deleted members left out", () => {
    const t = parseLeagueTalk({
      messages: [{ id: "D0DEN:1796400000.000100", channelId: "D0DEN", userId: "U0DEN00001", ts: "1796400000.000100", at: "2026-10-28T20:00:00Z", text: "Want Kuzma?" }],
      conversations: [{ id: "D0DEN", kind: "dm", userId: "U0DEN00001" }],
      users: [
        { id: "U0ATL00001", handle: "to64time", displayName: "Atlanta Hawks (Kyle)" },
        { id: "U0DEN00001", handle: "sam.den", displayName: "Denver Nuggets (Sam)" },
        { id: "U0OLD00001", handle: "old.den", displayName: "Denver Nuggets (Old)", deleted: true },
      ],
      teams,
      myTeamId: ATL,
      now,
      days: 30,
    });
    expect(t.posts[0]).toMatchObject({ kind: "dm", withTeamId: DEN, withUserId: "U0DEN00001" });
    const den = t.teams.find((x) => x.teamId === DEN)!;
    expect(den.ownerIds).toEqual(["U0DEN00001"]);
    expect(den.ownerNames).toEqual({ U0DEN00001: "Denver Nuggets (Sam)" });
  });
});

