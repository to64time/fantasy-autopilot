/**
 * The baseball league's Slack read by fixed rules (Kyle, Dec 9 2026): links to the league's sites and documents, the
 * commissioner, the tags that make a post a push, the first read's summary. The posts are shaped like the AAA
 * workspace's own (read in the browser Dec 9 2026; ids and links made up).
 */
import { describe, expect, it } from "vitest";
import {
  type BaseballSlackConversation,
  type BaseballSlackMessage,
  type BaseballSlackUser,
  baseballPushFor,
  baseballPushes,
  commissionersOf,
  digestBaseballSlack,
  fantraxLeagueIdOf,
  firstReadPush,
  linkKind,
  linksIn,
  slackText,
} from "../src/mlb/league-slack";

const users: BaseballSlackUser[] = [
  { id: "UJUSTIN", handle: "justin", displayName: "Memphis Redbirds (Justin)", isBot: false, deleted: false, isOwner: true },
  { id: "UKYLE", handle: "kyle", displayName: "Kyle", isBot: false, deleted: false },
  { id: "UNATE", handle: "nate", displayName: "WooSox (Nathan)", isBot: false, deleted: false },
  { id: "UVEGAS", handle: "kyle2", displayName: "Las Vegas aviators (Kyle)", isBot: false, deleted: false },
  { id: "UBOT", handle: "feed", displayName: "FODS", isBot: true, deleted: false },
];
const conversations: BaseballSlackConversation[] = [
  { id: "CGEN", name: "general", kind: "channel" },
  { id: "CANN", name: "league-announcements", kind: "channel", purpose: "Rules: <https://docs.google.com/document/d/RULES/edit|AAA constitution>" },
  { id: "CTB", name: "trade-block", kind: "channel" },
  { id: "DJUSTIN", kind: "dm", userId: "UJUSTIN" },
];
let n = 0;
const msg = (channelId: string, userId: string, at: string, text: string): BaseballSlackMessage => {
  const ts = `${Date.parse(at) / 1000}.${String(++n).padStart(6, "0")}`;
  return { id: `${channelId}:${ts}`, channelId, userId, ts, at, text, permalink: `https://aaa.slack.com/archives/${channelId}/p${ts.replace(".", "")}` };
};

describe("links", () => {
  it("finds Slack's links and bare addresses, by kind, with a Fantrax league's id", () => {
    const text = "Site: <https://www.fantrax.com/fantasy/league/abc123xyz9/home|Fantrax> and https://frontofficedynastysports.com/mlb/my-team, CBA <https://docs.google.com/document/d/X/edit> sheet https://docs.google.com/spreadsheets/d/Y/edit. Also https://sports.yahoo.com/news";
    expect(linksIn(text)).toEqual([
      { kind: "fantrax", url: "https://www.fantrax.com/fantasy/league/abc123xyz9/home", fantraxLeagueId: "abc123xyz9", label: "Fantrax" },
      { kind: "doc", url: "https://docs.google.com/document/d/X/edit" },
      { kind: "fods", url: "https://frontofficedynastysports.com/mlb/my-team" },
      { kind: "sheet", url: "https://docs.google.com/spreadsheets/d/Y/edit" },
    ]);
    expect(linkKind("https://example.com/rules.pdf")).toBe("pdf");
    expect(linkKind("not a url")).toBeUndefined();
    expect(fantraxLeagueIdOf("https://www.fantrax.com/newui/fantasy/teamRoster.go?leagueId=42tulb4qmo1jpsta")).toBe("42tulb4qmo1jpsta");
  });

  it("shows text as Slack does", () => {
    const name = (id: string) => users.find((u) => u.id === id)?.displayName;
    expect(slackText("<!channel> New owner <@UNATE> see <#CANN|league-announcements> and <https://x.com/a|the doc> &amp; more", name)).toBe("@channel New owner @WooSox (Nathan) see #league-announcements and the doc (https://x.com/a) & more");
  });
});

describe("the commissioner", () => {
  it("is Kyle's word first, else the workspace's owners and admins, else a name that says so", () => {
    expect(commissionersOf(users, {})).toEqual([{ id: "UJUSTIN", name: "Memphis Redbirds (Justin)", why: "owner" }]);
    expect(commissionersOf(users, { commissioners: ["UNATE"] })).toEqual([{ id: "UNATE", name: "WooSox (Nathan)", why: "kyle" }]);
    expect(commissionersOf([{ id: "U1", handle: "x", displayName: "Commish Dave", isBot: false, deleted: false }], {})).toEqual([{ id: "U1", name: "Commish Dave", why: "name" }]);
  });
});

describe("the digest and the pushes", () => {
  const now = new Date("2026-12-09T21:00:00Z");
  const messages = [
    msg("CANN", "UJUSTIN", "2026-11-04T21:29:00Z", "<!channel> Still looking to fill the vacancies in this league. once I do, you can expect the offseason to begin (draft also)."),
    msg("CGEN", "UJUSTIN", "2026-11-21T03:16:00Z", "Just need to fill Gwinnett."),
    msg("CGEN", "UJUSTIN", "2026-11-21T03:15:00Z", "New Syracuse owner <@UNATE>"),
    msg("CTB", "UNATE", "2026-11-20T00:59:00Z", "Looking for an upgrade at C"),
    msg("CGEN", "UJUSTIN", "2026-12-08T20:27:00Z", "New site completely"),
    msg("CANN", "UJUSTIN", "2026-12-09T18:00:00Z", "Rookie draft starts Jan 10, picks due by 9 PM ET. Rules: <https://docs.google.com/document/d/RULES/edit|AAA constitution>"),
    msg("CGEN", "UNATE", "2026-12-09T18:30:00Z", "Welcome <@UKYLE>, you're taking over Gwinnett!"),
    msg("DJUSTIN", "UJUSTIN", "2026-12-09T19:00:00Z", "Fees are $150, pay by Dec 20. I'll move Gwinnett to you on FODS tonight."),
    msg("DJUSTIN", "UJUSTIN", "2026-12-09T19:01:00Z", "👍"),
    msg("DJUSTIN", "UKYLE", "2026-12-09T19:02:00Z", "sounds good, league site is https://frontofficedynastysports.com/mlb/home"),
    msg("CGEN", "UVEGAS", "2026-12-09T19:05:00Z", "Kyle from Vegas here, anyone need a SS? Fantrax was <https://www.fantrax.com/fantasy/league/oldleague01/home|here>"),
    msg("CGEN", "UBOT", "2026-12-09T19:06:00Z", "Trade processed: https://www.fantrax.com/fantasy/league/oldleague01/transactions"),
  ];
  const pins = [msg("CANN", "UJUSTIN", "2025-10-17T14:57:00Z", "The 2025 FYPD is now live: <https://docs.google.com/spreadsheets/d/FYPD/edit>")];
  const d = digestBaseballSlack({ now, messages, conversations, users, config: { notOwners: ["UBOT"] }, me: "UKYLE", workspace: { id: "TAAA", name: "AAA" }, pins });
  const byText = (t: string) => d.posts.find((p) => p.text.includes(t));

  it("tags each post by the rules", () => {
    expect(d.messages).toBe(12);
    expect(d.commissioners.map((c) => c.id)).toEqual(["UJUSTIN"]);
    expect(byText("Still looking")?.tags).toEqual(["ruling", "new-owner"]); // a broadcast by the commissioner; vacancies are teams changing hands
    expect(byText("Just need to fill Gwinnett")?.tags).toEqual(["new-owner"]); // the opening Kyle is filling
    expect(byText("New Syracuse owner")?.tags).toEqual(["new-owner"]);
    expect(byText("upgrade at C")).toBeUndefined();
    expect(byText("Rookie draft starts")?.tags).toEqual(["ruling", "deadline", "rules-doc"]);
    expect(byText("Rookie draft starts")?.dates).toEqual(["Jan 10"]);
    expect(byText("Welcome @Kyle")?.tags).toEqual(["about-me", "new-owner"]);
    expect(byText("Fees are $150")?.tags).toEqual(["dm", "deadline"]);
    expect(d.posts.some((p) => p.text === "👍")).toBe(false); // an ack is no DM to push
    expect(byText("sounds good")).toMatchObject({ mine: true, tags: [] }); // Kyle's own: kept for its link, never tagged
    expect(byText("Kyle from Vegas")?.tags).toEqual(["platform-link"]); // another Kyle: not about Kyle
    expect(byText("Trade processed")).toBeUndefined(); // the same Fantrax league again: no news
  });

  it("lists every link once, with where it was first seen, the Fantrax league ids and the pins", () => {
    expect(d.links.map((l) => [l.kind, l.where])).toEqual([
      ["doc", "#league-announcements"],
      ["fods", "DM with Memphis Redbirds (Justin)"],
      ["fantrax", "#general"],
      ["sheet", "pinned in #league-announcements"],
    ]);
    expect(d.fantraxLeagueIds).toEqual(["oldleague01"]);
    expect(d.pins).toHaveLength(1);
    expect(d.pins[0]).toMatchObject({ channel: "league-announcements", author: "Memphis Redbirds (Justin)" });
    expect(d.channels.find((c) => c.name === "league-announcements")).toMatchObject({ posts: 2, purpose: "Rules: AAA constitution (https://docs.google.com/document/d/RULES/edit)" });
    expect(d.posts[0]!.at >= d.posts[d.posts.length - 1]!.at).toBe(true); // newest first
  });

  it("pushes the most important first, never Kyle's own or a bot's, at most four", () => {
    const pushes = baseballPushes(d.posts);
    expect(pushes.map((p) => p.title)).toEqual([
      "Baseball: DM (Memphis Redbirds (Justin))",
      "Baseball: About you (WooSox (Nathan) in #general)",
      "Baseball: Commissioner (Memphis Redbirds (Justin) in #league-announcements)",
      "Baseball: Commissioner (Memphis Redbirds (Justin) in #league-announcements)",
    ]);
    const dm = baseballPushFor(byText("Fees are $150")!);
    expect(dm.body).toContain('"Fees are $150, pay by Dec 20. I\'ll move Gwinnett to you on FODS tonight."');
    expect(dm.body).toContain("Memphis Redbirds (Justin) (the commissioner) in a DM to you, Wed, Dec 9, 11:00 AM PST.");
    expect(dm.body).toContain("Date in it: Dec 20.");
    expect(dm.body).toContain("Also: deadline.");
    expect(dm.body).toMatch(/nothing was posted/);
    expect(dm.link).toMatch(/^https:\/\/aaa\.slack\.com\/archives\/DJUSTIN\//);
  });

  it("the first read is one summary push", () => {
    const p = firstReadPush(d, "2026-09-10");
    expect(p.title).toBe("Baseball Slack: first read done");
    expect(p.body).toContain("AAA: 12 messages since 2026-09-10 in 3 channels (#general 6, #league-announcements 2, #trade-block 1).");
    expect(p.body).toContain("Commissioner: Memphis Redbirds (Justin) (the workspace's admins and owners).");
    expect(p.body).toContain("Fantrax league: oldleague01.");
    expect(p.body).toContain("Pinned:");
    expect(p.body).toContain("Worth a look: 1 DM, 1 about you, 2 commissioner posts, 2 deadlines, 4 teams changing hands.");
    expect(p.body).toContain("• Jan 10: \"Rookie draft starts");
  });

  it("Kyle's team's words make a post about him once he has one", () => {
    const d2 = digestBaseballSlack({ now, messages: [msg("CTB", "UNATE", "2026-12-09T20:00:00Z", "Anyone know if Gwinnett is open to moving Acuna?")], conversations, users, config: { myTeam: ["Gwinnett", "Stripers"] }, me: "UKYLE" });
    expect(d2.posts[0]?.tags).toEqual(["about-me"]);
  });
});
