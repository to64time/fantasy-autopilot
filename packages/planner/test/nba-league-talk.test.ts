/**
 * League talk from the real #tradeblock posts of Oct 28 2026 (fixtures/hawks/slack): owners matched to franchises only
 * by a unique name match, players by full name, a unique last name or a listed nickname, the asks and offers by the
 * sentence that holds them, the window, the ideas re-ranked, the pushes and the drafted reply. Pure.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type LeagueIdea } from "../src/nba/league";
import { type TalkTeam, draftSlackReply, matchOwner, parseLeagueTalk, rankIdeasByTalk, talkPushes, talkSummary } from "../src/nba/league-talk";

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
