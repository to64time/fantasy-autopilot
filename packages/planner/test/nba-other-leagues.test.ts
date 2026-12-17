/**
 * Talk of joining another league (Kyle, Dec 6 2026: "if people talk about joining other leagues let me know it doesnt
 * matter the sport") and what an open channel's post is about: this league or the real NBA ("some of the talk is about
 * the real NBA and some of the chat is about this league").
 */
import { describe, expect, it } from "vitest";
import { type TalkPost, otherLeagueOf, otherLeaguePushes, talkTopic } from "../src/index";

const post = (text: string, extra: Partial<TalkPost> = {}): TalkPost => ({
  id: `C1:${text.length}`, at: "2026-12-06T20:00:00.000Z", channel: { id: "C1", name: "general", kind: "channel" }, kind: "general",
  author: "Calvin", teamId: "SAC", teamName: "Sacramento Kings", mine: false, text,
  shopping: [], wants: [], mentions: [], needs: [], offers: [], openToAll: false, unmatched: [], ...extra,
});

describe("talk of joining another league", () => {
  it("finds a recruit or a join for another league, any sport or site", () => {
    for (const t of [
      "Need 2 more owners for a Sleeper dynasty football league, $50 buy-in",
      "Anyone interested in joining a fantasy baseball league? Draft is in March",
      "My NFL best ball league has an orphan team, anyone want to take over a team?",
      "Starting a new league next year, salary cap dynasty, looking for 3 more managers",
      "Join my survivor pool: https://sleeper.com/i/AbC123",
      "We have 1 spot open in our hockey keeper league on Fantrax",
      // #general, Oct 9 2026 (the real post): a league run in the G League's image.
      "Anyone that joined the g league version, trying to make a late rally to get it going. Need a handful of owners yet. FYI.",
    ]) expect(otherLeagueOf(post(t)), t).toBeDefined();
    expect(otherLeagueOf(post("Need 2 more owners for a Sleeper dynasty football league"))!.what).toEqual(["football", "sleeper"]);
  });
  it("leaves this league's own talk, the G League and the real NBA out", () => {
    for (const t of [
      "Welcome to the league Calvin!",
      "Who wants Kuzma? Have picks to join a deal",
      "Anyone in the G League worth a call-up? Need a spot filler",
      "Bronny should join the G League",
      "Kelce joined the football broadcast last night",
      "The league needs a new commissioner rule on buyouts",
    ]) expect(otherLeagueOf(post(t)), t).toBeUndefined();
  });
  it("matches the recruiting words as whole words only (audit B-49)", () => {
    for (const t of [
      "Buying a wing. Best guard in a 30 team league is available for the right price",
      "Per spotrac he is overpaid, and Yahoo's ranking has him 40th in a dynasty league",
      "Joint statement: my guys are available, a great young core in a dynasty league",
      "He was invited to the draft combine, a new league record",
      // A recruiting word in one sentence and "a ... league" in another is this league's own talk.
      "Anyone want Kuzma? He is the best wing in a 30 team league",
    ]) expect(otherLeagueOf(post(t)), t).toBeUndefined();
    for (const t of ["Join my league, draft is Sunday", "Buyin is $50 for another league I run, signup by Friday", "Who wants to take over a team in my league?"]) expect(otherLeagueOf(post(t)), t).toBeDefined();
  });
  it("never reads a DM, the site's feeds or Kyle's own post", () => {
    const t = "Need 2 more owners for a Sleeper football league";
    expect(otherLeagueOf(post(t, { kind: "dm" }))).toBeUndefined();
    expect(otherLeagueOf(post(t, { kind: "news" }))).toBeUndefined();
    expect(otherLeagueOf(post(t, { mine: true }))).toBeUndefined();
    expect(otherLeagueOf(post(t, { kind: "trade-block" }))).toBeDefined();
  });
  it("one push per post, with the post and its link", () => {
    const [p] = otherLeaguePushes([post("Need 2 more owners for a Sleeper football league", { permalink: "https://x.slack.com/archives/C1/p1" })]);
    expect(p).toMatchObject({ title: "Another league: Calvin in #general (football)", path: "/l/hawks/league#talk" });
    expect(p!.body).toContain('(Calvin (Sacramento Kings) in #general)');
    expect(p!.body).toContain("https://x.slack.com/archives/C1/p1");
  });
});

describe("what an open channel's post is about", () => {
  it("reads this league's trading as the league", () => {
    for (const t of ["Kuzma otb, dm me", "I need a center, have picks", "Would you do Achiuwa for a 2nd?", "Taking offers on Gobert", "Looking for cap space before the deadline", "we're selling, come get my guys"]) expect(talkTopic(t), t).toBe("league");
  });
  it("reads the real NBA's news as the real NBA", () => {
    for (const t of ["Woj: Lakers trade for a center", "Achiuwa benched again last night", "Kuzma dropped 40 tonight", "Lakers need a center after that injury", "Shams says Durant wants out", "Embiid out for the season, ACL"]) expect(talkTopic(t), t).toBe("real-nba");
  });
  it("a league word wins over a news word; neither is unclear", () => {
    expect(talkTopic("Kuzma dropped 40 last night, he's otb")).toBe("league");
    expect(talkTopic("lol what a game")).toBe("unclear");
    expect(talkTopic("Lakers looking for a center")).toBe("unclear");
  });
});
