/**
 * League talk from the real #tradeblock posts of Oct 28 2026 (fixtures/hawks/slack): owners matched to franchises only
 * by a unique name match, players by full name, a unique last name or a listed nickname, the asks and offers by the
 * sentence that holds them, the window, the ideas re-ranked, the pushes and the drafted reply. Pure.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type LeagueIdea } from "../src/nba/league";
import { COMMON_WORD_SURNAMES, type TalkTeam, draftSlackReply, matchOwner, parseLeagueTalk, rankIdeasByTalk, talkPushes, talkSummary } from "../src/nba/league-talk";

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

  it("pushes for a target shopped or a need a sell fills, never for my own post", () => {
    const t = talk();
    const pushes = talkPushes(t.posts, { targets: [{ id: "murray", name: "Keegan Murray" }], sells: [{ id: "kuzma", name: "Kyle Kuzma", positions: ["F"] }], ideasWith: (teamId) => (teamId === POR ? 1 : 0) });
    expect(pushes.map((p) => p.title)).toEqual(["League talk: Portland Trail Blazers is shopping Keegan Murray", "League talk: Denver Nuggets needs a forward"]);
    expect(pushes[0]!.body).toBe('Portland Trail Blazers is shopping Keegan Murray, on your target list.\n"Really looking to cut deals on Ja, Keegan Murray, Myles Turner, and potentially Wemby" (in #tradeblock)\n1 idea with them on the League tab; 👍 drafts your reply.');
    expect(pushes[1]!.body).toContain("Denver Nuggets wants a forward; you have Kyle Kuzma to sell.");
    expect(pushes[1]!.body).toContain("(in a DM to you)");
    expect(pushes[1]!.body).toContain("No idea with them clears the bar tonight");
    expect(pushes.every((p) => p.path === "/l/hawks/league#talk")).toBe(true);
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
  it("everyday words are not players: a small forward is not Javon Small", () => {
    expect(named("looking for a small forward")).toEqual({ names: [], unmatched: [], needs: ["F"] });
    expect(named("the queen of the boards").names).toEqual([]);
    expect(named("Javon Small and Derik Queen available").names.sort()).toEqual(["Derik Queen", "Javon Small"]);
    for (const w of ["small", "queen", "wade", "coward", "fears", "council", "monk"]) expect(COMMON_WORD_SURNAMES.has(w)).toBe(true);
  });
});
