/**
 * The open offers list (build E; Kyle, Dec 3 2026: "E: open offers list", "Button + 7 days quiet", "Page + push on
 * reply"). Kyle's own offers in his DMs are read from his side ("one of your 2nd rounders" is the other team's pick); each
 * conversation with an offer either way is one row; Done or Dead closes a row until a newer offer, seven quiet days close
 * it on their own; a Hawks player in the newest offer of two open rows with different teams is a conflict. Kyle's DMs of
 * Thu Dec 3 2026 verbatim. Pure.
 */
import { describe, expect, it } from "vitest";
import type { TalkPost } from "../src/nba/league-talk";
import { type FeedTrade, type OfferClose, aboutTheOffer, conflictLines, detectSentOffers, feedClosePush, feedCloses, hawksSide, offerPlayers, offerReplyPush, offerRows, offerSummary, offerThreads, playerNameKey } from "../src/nba/open-offers";
import { type OfferTeam, detectTradeOffers, readOffer } from "../src/nba/trade-offers";

const ATL = "ey8ec4urmo1jpsti";
const DEN = "n8oc3tr2mo1jpstj";
const CHA = "xrzweflomo1jpstj";
const BOS = "n506h542mo1jpstj";
const IND = "81imbx1nmo1jpstj";

const hawks: OfferTeam = {
  teamId: ATL,
  name: "Atlanta Hawks",
  shortName: "ATL",
  players: [{ id: "thybulle", name: "Matisse Thybulle" }, { id: "kuzma", name: "Kyle Kuzma" }, { id: "achiuwa", name: "Precious Achiuwa" }],
  picks: [{ year: 2027, round: 1, from: "ATL", fromTeamId: ATL }],
};
const denver: OfferTeam = {
  teamId: DEN,
  name: "Denver Nuggets",
  shortName: "DEN",
  // A Sam on the roster: "Hey Sam, would you do…" must never read as him.
  players: [{ id: "pwilliams", name: "Patrick Williams" }, { id: "collins", name: "Zach Collins" }, { id: "hauser", name: "Sam Hauser" }],
  picks: [{ year: 2032, round: 2, from: "DEN", fromTeamId: DEN }],
};
const charlotte: OfferTeam = { teamId: CHA, name: "Charlotte Hornets", shortName: "CHA", players: [{ id: "edey", name: "Zach Edey" }], picks: [{ year: 2027, round: 2, from: "PHI" }, { year: 2028, round: 2, from: "CHA", fromTeamId: CHA }, { year: 2029, round: 2, from: "CHA", fromTeamId: CHA }] };
const boston: OfferTeam = { teamId: BOS, name: "Boston Celtics", shortName: "BOS", players: [{ id: "ball", name: "Lonzo Ball" }], picks: [{ year: 2027, round: 2, from: "BOS", fromTeamId: BOS }] };
const indiana: OfferTeam = { teamId: IND, name: "Indiana Pacers", shortName: "IND", players: [{ id: "vanderbilt", name: "Jarred Vanderbilt" }, { id: "laravia", name: "Jake LaRavia" }], picks: [] };
const teams = [hawks, denver, charlotte, boston, indiana];
const partner: Record<string, OfferTeam> = { D_DEN: denver, D_CHA: charlotte, D_BOS: boston, D_IND: indiana };

let n = 0;
/** A DM post: Kyle's (`mine`, with the team he talks to) or the other owner's. */
function dm(channel: string, at: string, text: string, mine: boolean, author?: string): TalkPost {
  const t = partner[channel]!;
  return {
    id: `${channel}:${1796300000 + n++}.000100`,
    at,
    channel: { id: channel, kind: "dm" },
    kind: "dm",
    author: mine ? "Atlanta Hawks" : (author ?? `${t.name} (Owner)`),
    ...(mine ? { teamId: ATL, teamName: "Atlanta Hawks", withTeamId: t.teamId, withTeamName: t.name } : { teamId: t.teamId, teamName: t.name }),
    mine,
    text,
    shopping: [],
    wants: [],
    mentions: [],
    needs: [],
    offers: [],
    openToAll: false,
    unmatched: [],
  };
}

const KEITH = "Hey Keith, would you do Thybulle for one of your 2nd rounders, your pick of which one? You've got the cap room, so nothing has to come back my way. His ribs should have him back around Sunday.";
const BOSTON = "Hey, would you do Lonzo Ball and one of your 2nd rounders (your pick) for Thybulle? Salaries work ($10.0M for $9.0M), so it trims your tax a little, and you'd get a healthy G/F defender for the run. His ribs should have him back around Sunday.";
const SAM = "Hey Sam, would you do Patrick Williams and one of your 2nd rounders (your pick) for Thybulle? Salaries work ($10.0M for $9.0M), so it trims your tax a little, and you'd get a G/F defender for the run. His ribs should have him back around Sunday.";

/** Thu Dec 3 2026 (PST is UTC-8): the Indiana offer of 11:10 PM the night before, then Kyle's Thybulle offers and the answers. */
function dec3(): TalkPost[] {
  return [
    dm("D_IND", "2026-12-03T07:10:13Z", "Offering two 2nd round picks and Vanderbilt (14M) for Kuzma (you take 50% salary). ", false, "Indiana Pacers (Gino)"),
    dm("D_IND", "2026-12-03T07:15:34Z", "I'll have to look at this in the morning. I'll let u know tomorrow ", true),
    dm("D_CHA", "2026-12-03T19:28:08Z", KEITH, true),
    dm("D_BOS", "2026-12-03T19:52:29Z", BOSTON, true),
    dm("D_DEN", "2026-12-03T19:54:01Z", SAM, true),
    dm("D_DEN", "2026-12-03T20:15:54Z", "That's certainly interesting! His long money scares me a little bit… I do ideas of how to get a little freakier tho!", false, "Denver Nuggets (Sam)"),
    dm("D_DEN", "2026-12-03T20:16:02Z", "Have you had extension talks on Kuz at all?", false, "Denver Nuggets (Sam)"),
    dm("D_DEN", "2026-12-03T20:18:35Z", "no", true),
    dm("D_IND", "2026-12-03T20:17:56Z", "Hey, saw Vanderbilt went to Chicago so I guess that one's off. Still open on moving Kuzma though. What could you do now?", true),
    dm("D_IND", "2026-12-03T20:19:44Z", "Hello - let me see. Only player I can think of moving now is LaRavia ", false, "Indiana Pacers (Gino)"),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
const opts = { myTeamId: ATL, teams, nicknames: { Kuz: "Kyle Kuzma" } };

describe("Kyle's own offers in his DMs", () => {
  it("reads each from his side: Thybulle is what he gives, their player and 'one of your 2nd rounders' what he gets", () => {
    const sent = detectSentOffers(dec3(), opts);
    expect(sent.map((s) => s.teamName).sort()).toEqual(["Boston Celtics", "Charlotte Hornets", "Denver Nuggets"]);
    const bos = sent.find((s) => s.teamId === BOS)!;
    expect(bos.sent).toBe(true);
    expect(bos.versions[0]!.give).toEqual(["thybulle"]);
    expect(bos.versions[0]!.get).toEqual(["ball"]);
    // Boston has one 2nd: "your" is theirs in Kyle's post, so it is pinned down on his get side.
    expect(bos.versions[0]!.getPicks).toEqual(["2027|2|BOS"]);
    expect(offerSummary(bos)).toBe("Matisse Thybulle for Lonzo Ball + 2027 2nd (BOS)");
    // Charlotte has two of its own: kept as written, on the side the words put it, never guessed.
    const cha = sent.find((s) => s.teamId === CHA)!;
    expect(cha.versions[0]!.give).toEqual(["thybulle"]);
    expect(cha.versions[0]!.unresolvedPicks).toEqual([expect.objectContaining({ side: "get" })]);
  });

  it("never reads the owner he greets as a player ('Hey Sam' with a Sam Hauser on Denver's roster)", () => {
    const den = detectSentOffers(dec3(), opts).find((s) => s.teamId === DEN)!;
    expect(den.versions[0]!.get).toEqual(["pwilliams"]);
    expect(den.unresolved).toEqual([]);
  });

  it("turns only the owner words round: the same words from the other team keep their own reading", () => {
    const theirs = readOffer("Would you do Thybulle for one of my 2nd rounders?", boston, hawks, { teams });
    const mine = readOffer("Would you do Thybulle for one of your 2nd rounders?", boston, hawks, { teams, writer: "hawks" });
    expect(theirs.versions[0]!.getPicks).toEqual(["2027|2|BOS"]);
    expect(mine.versions[0]!.getPicks).toEqual(["2027|2|BOS"]);
  });

  it("keeps only offers: 'no' and a question about Kuzma with nothing of theirs are not", () => {
    const sent = detectSentOffers(dec3(), opts);
    expect(sent.some((s) => s.teamId === IND)).toBe(false);
    expect(sent.every((s) => s.author === "Atlanta Hawks")).toBe(true);
  });

  it("carries the other team's posts after it in the DM as its answers, oldest first", () => {
    const den = detectSentOffers(dec3(), opts).find((s) => s.teamId === DEN)!;
    expect(den.answers?.map((a) => a.text.slice(0, 20))).toEqual(["That's certainly int", "Have you had extensi"]);
  });
});

describe("the rows", () => {
  const posts = dec3();
  const received = detectTradeOffers(posts, opts);
  const sent = detectSentOffers(posts, opts);
  const threads = offerThreads(posts, received, sent);
  const now = new Date("2026-12-04T02:00:00Z");

  it("are one per conversation with an offer either way, with its newest post and whose move it is", () => {
    expect(threads.map((t) => t.teamName).sort()).toEqual(["Boston Celtics", "Charlotte Hornets", "Denver Nuggets", "Indiana Pacers"]);
    const ind = threads.find((t) => t.teamId === IND)!;
    expect(ind.offers.map((o) => o.by)).toEqual(["them"]);
    expect(ind.last.by).toBe("them");
    const rows = offerRows({ threads, offers: received, sent, now });
    expect(rows.find((r) => r.thread.teamId === IND)!.move).toBe("me");
    expect(rows.find((r) => r.thread.teamId === DEN)!.move).toBe("them");
    expect(rows.find((r) => r.thread.teamId === CHA)!.by).toBe("me");
  });

  it("flags a Hawks player in the newest offer of two open rows with different teams, on each of them", () => {
    const rows = offerRows({ threads, offers: received, sent, now });
    expect(rows.every((r) => r.status === "open")).toBe(true);
    const cha = rows.find((r) => r.thread.teamId === CHA)!;
    expect(cha.conflicts.map((c) => c.id)).toEqual(["thybulle"]);
    expect(cha.conflicts[0]!.with.map((w) => w.teamName).sort()).toEqual(["Boston Celtics", "Denver Nuggets"]);
    // Kuzma is only in Indiana's offer: no conflict.
    expect(rows.find((r) => r.thread.teamId === IND)!.conflicts).toEqual([]);
    expect(conflictLines(cha, teams)[0]).toMatch(/^Matisse Thybulle is also in your open offers with (Denver|Boston) \(yours, Thu, Dec 3, 11:5\d AM PST\) and (Denver|Boston) \(yours, /);
  });

  it("closes a row on Done or Dead while its newest offer is the one closed, and leaves it out of the conflicts", () => {
    const den = threads.find((t) => t.teamId === DEN)!;
    const closes: OfferClose[] = [{ key: den.key, offerId: den.offers[den.offers.length - 1]!.id, teamId: DEN, teamName: "Denver Nuggets", how: "dead", at: "2026-12-03T23:00:00Z", by: "kyle" }];
    const rows = offerRows({ threads, offers: received, sent, closes, now });
    const row = rows.find((r) => r.thread.teamId === DEN)!;
    expect(row.status).toBe("dead");
    expect(rows[rows.length - 1]).toBe(row);
    expect(rows.find((r) => r.thread.teamId === CHA)!.conflicts[0]!.with.map((w) => w.teamName)).toEqual(["Boston Celtics"]);
  });

  it("opens a closed row again when a newer offer comes in the same conversation", () => {
    const den = threads.find((t) => t.teamId === DEN)!;
    const closes: OfferClose[] = [{ key: den.key, offerId: den.offers[0]!.id, teamId: DEN, teamName: "Denver Nuggets", how: "done", at: "2026-12-03T23:00:00Z", by: "kyle" }];
    const counter = dm("D_DEN", "2026-12-04T01:00:00Z", "Would you do Thybulle and Kuzma for Patrick Williams and Zach Collins?", false, "Denver Nuggets (Sam)");
    const more = [counter, ...posts];
    const rec = detectTradeOffers(more, opts);
    const t2 = offerThreads(more, rec, detectSentOffers(more, opts));
    const row = offerRows({ threads: t2, offers: rec, sent: detectSentOffers(more, opts), closes, now }).find((r) => r.thread.teamId === DEN)!;
    expect(row.status).toBe("open");
    expect(row.by).toBe("them");
    expect(hawksSide(row.offer!).map((x) => x.id).sort()).toEqual(["kuzma", "thybulle"]);
    expect(row.conflicts.map((c) => c.id).sort()).toEqual(["kuzma", "thybulle"]);
  });

  it("closes a row no one has posted in for seven days on its own, and leaves it out of the conflicts", () => {
    // Seven days after 12:00 PM PST on Dec 3: Charlotte (11:28 AM) and Boston (11:52 AM) have gone quiet; Denver (Kyle's
    // "no" at 12:18 PM) and Indiana (12:19 PM) have not.
    const rows = offerRows({ threads, offers: received, sent, now: new Date("2026-12-10T20:00:00Z") });
    expect(rows.find((r) => r.thread.teamId === CHA)!.status).toBe("quiet");
    expect(rows.find((r) => r.thread.teamId === BOS)!.status).toBe("quiet");
    expect(rows.find((r) => r.thread.teamId === DEN)!.status).toBe("open");
    expect(rows.find((r) => r.thread.teamId === IND)!.status).toBe("open");
    expect(rows.find((r) => r.thread.teamId === DEN)!.conflicts).toEqual([]);
    expect(rows.slice(0, 2).map((r) => r.status)).toEqual(["open", "open"]);
  });
});

describe("the push when a team answers in a row with a conflict", () => {
  it("quotes them, names their newest offer and every other open offer with the same player, and links the grade", () => {
    const posts = [dm("D_BOS", "2026-12-03T21:30:00Z", "I'd do that!", false, "Boston Celtics (Pat)"), ...dec3()];
    const received = detectTradeOffers(posts, opts);
    const sent = detectSentOffers(posts, opts);
    const rows = offerRows({ threads: offerThreads(posts, received, sent), offers: received, sent, now: new Date("2026-12-04T02:00:00Z") });
    const bos = rows.find((r) => r.thread.teamId === BOS)!;
    expect(bos.thread.last.by).toBe("them");
    const p = offerReplyPush(bos, [{ id: posts[0]!.id, at: posts[0]!.at, text: posts[0]!.text }], { teams });
    expect(p.title).toBe("Boston answered: Thybulle also offered elsewhere");
    expect(p.body).toContain('Boston Celtics, Thu, Dec 3, 1:30 PM PST: "I\'d do that!"');
    expect(p.body).toContain("Your newest offer there: Matisse Thybulle for Lonzo Ball + 2027 2nd (BOS).");
    expect(p.body).toMatch(/Matisse Thybulle is also in your open offers with (Charlotte|Denver)/);
    expect(p.path).toBe(`/l/hawks/trades?team=${BOS}&give=thybulle&get=ball&tpicks=2027%7C2%7CBOS&offer=${encodeURIComponent(sent.find((s) => s.teamId === BOS)!.id)}#offer`);
    expect(p.postId).toBe(posts[0]!.id);
  });
});

describe("offers that close themselves (Kyle, Dec 3 2026: \"Offers close themselves\", \"Mine + others' trades\", \"Push if not my trade\")", () => {
  const posts = dec3();
  const received = detectTradeOffers(posts, opts);
  const sent = detectSentOffers(posts, opts);
  const threads = offerThreads(posts, received, sent);
  const rows = offerRows({ threads, offers: received, sent, now: new Date("2026-12-04T03:30:00Z") });
  const thybulle: FeedTrade = { postId: "C_WOJ:1796353300.000100", at: "2026-12-04T03:01:40Z", line: "Atlanta Hawks send Matisse Thybulle to Boston Celtics for Lonzo Ball, 2030 2nd (BOS)", teams: [{ teamId: ATL, name: "Atlanta Hawks", sent: ["Matisse Thybulle"] }, { teamId: BOS, name: "Boston Celtics", sent: ["Lonzo Ball"] }] };
  const vanderbilt: FeedTrade = { postId: "C_WOJ:1796307971.671039", at: "2026-12-03T14:26:11Z", line: "Indiana Pacers send Demar Derozan, Jarred Vanderbilt, 2029 2nd (IND) to Chicago Bulls for OG Anunoby", teams: [{ teamId: IND, name: "Indiana Pacers", sent: ["Demar Derozan", "Jarred Vanderbilt"] }, { teamId: "chi", name: "Chicago Bulls", sent: ["OG Anunoby"] }] };

  it("Kyle's trade: the partner's row Done, every other row with the player Dead, a row without him left open; no push", () => {
    const c = feedCloses({ rows, trades: [thybulle], myTeamId: ATL });
    expect(c.map((x) => [x.teamName, x.how, x.moved]).sort()).toEqual([
      ["Boston Celtics", "done", ["Matisse Thybulle", "Lonzo Ball"]],
      ["Charlotte Hornets", "dead", ["Matisse Thybulle"]],
      ["Denver Nuggets", "dead", ["Matisse Thybulle"]],
    ]);
    expect(c.every((x) => x.mine && x.postId === thybulle.postId)).toBe(true);
    expect(c[0]!.note).toBe("the trade of Thu, Dec 3, 7:01 PM PST: Atlanta Hawks send Matisse Thybulle to Boston Celtics for Lonzo Ball, 2030 2nd (BOS)");
    // The close holds on the row's newest offer, as Kyle's own Done or Dead does.
    const bos = rows.find((r) => r.thread.teamId === BOS)!;
    expect(c.find((x) => x.teamId === BOS)!.offerId).toBe(bos.thread.offers[bos.thread.offers.length - 1]!.id);
    expect(feedClosePush(thybulle, c, rows, { teams })).toBeUndefined();
  });

  it("another team's trade: a row naming a player who moved is Dead, with one push naming him", () => {
    const c = feedCloses({ rows, trades: [vanderbilt], myTeamId: ATL });
    // Indiana's offer of 11:10 PM (Vanderbilt for Kuzma) came before the 6:26 AM trade; nothing else names him.
    expect(c.map((x) => [x.teamName, x.how, x.moved, x.mine])).toEqual([["Indiana Pacers", "dead", ["Jarred Vanderbilt"], false]]);
    const p = feedClosePush(vanderbilt, c, rows, { teams })!;
    expect(p.title).toBe("Jarred Vanderbilt traded: your offer with Indiana marked Dead");
    expect(p.body).toContain("Indiana Pacers send Demar Derozan, Jarred Vanderbilt, 2029 2nd (IND) to Chicago Bulls for OG Anunoby (Thu, Dec 3, 6:26 AM PST).");
    expect(p.body).toContain('Your offer with Indiana Pacers (they offered Kyle Kuzma for Jarred Vanderbilt + "two 2nd round picks") is marked Dead: Jarred Vanderbilt moved.');
    expect(p.body).toContain("Reopen on the Trades page undoes it.");
    expect(p.path).toBe("/l/hawks/trades#offers");
  });

  it("leaves alone: an offer made after the trade, a trade with the partner that moved nobody in it, picks only, a closed row", () => {
    const early = { ...thybulle, at: "2026-12-03T19:00:00Z" };
    expect(feedCloses({ rows, trades: [early], myTeamId: ATL })).toEqual([]);
    const other: FeedTrade = { postId: "C_WOJ:2", at: "2026-12-04T03:10:00Z", line: "Atlanta Hawks send Precious Achiuwa to Boston Celtics for 2027 2nd (BOS)", teams: [{ teamId: ATL, name: "Atlanta Hawks", sent: ["Precious Achiuwa"] }, { teamId: BOS, name: "Boston Celtics", sent: [] }] };
    expect(feedCloses({ rows, trades: [other], myTeamId: ATL })).toEqual([]);
    const picks: FeedTrade = { ...other, postId: "C_WOJ:3", teams: [{ teamId: ATL, name: "Atlanta Hawks", sent: [] }, { teamId: BOS, name: "Boston Celtics", sent: [] }] };
    expect(feedCloses({ rows, trades: [picks], myTeamId: ATL })).toEqual([]);
    const closed = rows.map((r) => (r.thread.teamId === CHA ? { ...r, status: "dead" as const } : r));
    expect(feedCloses({ rows: closed, trades: [thybulle], myTeamId: ATL }).map((x) => x.teamName).sort()).toEqual(["Boston Celtics", "Denver Nuggets"]);
  });

  it("closes a row once, by the first trade that moved one of its players", () => {
    const later = { ...thybulle, postId: "C_WOJ:9", at: "2026-12-04T05:00:00Z" };
    const c = feedCloses({ rows, trades: [later, vanderbilt, thybulle], myTeamId: ATL });
    expect(c.filter((x) => x.teamId === BOS).map((x) => x.postId)).toEqual([thybulle.postId]);
    expect(c.map((x) => x.teamId).sort()).toEqual([BOS, CHA, DEN, IND].sort());
  });

  it("matches names without accents, suffixes or case, and reads only the players of every version", () => {
    expect(playerNameKey("Nikola Jokić")).toBe(playerNameKey("nikola jokic"));
    expect(playerNameKey("Kelly Oubre Jr.")).toBe("kelly oubre");
    const bos = sent.find((s) => s.teamId === BOS)!;
    expect(offerPlayers(bos)).toEqual(["Matisse Thybulle", "Lonzo Ball"]);
  });
});

describe("Kyle's offers in group DMs", () => {
  const G = "C0AV6G5QD7D";
  let k = 0;
  /** A group DM post with Denver and Boston in it: Kyle's, or one of theirs. */
  function g(at: string, text: string, by: "me" | OfferTeam, owner = "Owner"): TalkPost {
    return {
      id: `${G}:${1796400000 + k++}.000100`,
      at,
      channel: { id: G, name: "mpdm-colinhoch7--to64time--djwes487-1", kind: "group-dm" },
      kind: "dm",
      author: by === "me" ? "Atlanta Hawks" : `${by.name} (${owner})`,
      ...(by === "me" ? { teamId: ATL, teamName: "Atlanta Hawks", withTeamIds: [DEN, BOS] } : { teamId: by.teamId, teamName: by.name, withTeamIds: [DEN, BOS] }),
      mine: by === "me",
      text,
      shopping: [],
      wants: [],
      mentions: [],
      needs: [],
      offers: [],
      openToAll: false,
      unmatched: [],
    };
  }
  const opts = { myTeamId: ATL, teams };

  it("credits the offer to the team whose players it names, with that team's answers only", () => {
    const posts = [
      g("2026-12-05T18:00:00Z", "Would you do Lonzo Ball for Thybulle?", "me"),
      g("2026-12-05T18:05:00Z", "Not for me", denver, "Sam"),
      g("2026-12-05T18:06:00Z", "Let me think on it", boston, "Noah"),
    ];
    const sent = detectSentOffers(posts, opts);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.teamId).toBe(BOS);
    expect(sent[0]!.versions[0]!.get).toEqual(["ball"]);
    expect(sent[0]!.answers?.map((a) => a.text)).toEqual(["Let me think on it"]);
  });

  it("credits a picks-only offer to the owner it addresses, and leaves one that fits two teams out", () => {
    const posts = [
      g("2026-12-05T17:00:00Z", "Anyone want Kuzma?", denver, "Sam"),
      g("2026-12-05T17:01:00Z", "Maybe", boston, "Noah"),
      g("2026-12-05T18:00:00Z", "Sam, would you do your 2032 2nd for Thybulle?", "me"),
      g("2026-12-05T18:10:00Z", "Would you do a 2nd for Thybulle?", "me"),
    ];
    const sent = detectSentOffers(posts, opts);
    expect(sent.map((s) => [s.teamId, s.text])).toEqual([[DEN, "Sam, would you do your 2032 2nd for Thybulle?"]]);
  });

  it("finds the teams in the chat from its members even before they post, and the rows stay one per team", () => {
    const posts = [
      g("2026-12-05T18:00:00Z", "Would you do Patrick Williams for Thybulle?", "me"),
      g("2026-12-05T18:20:00Z", "Would you do Lonzo Ball for Kuzma?", "me"),
      g("2026-12-05T18:30:00Z", "Close, add a 2nd and it's done", denver, "Sam"),
    ];
    const sent = detectSentOffers(posts, opts);
    expect(sent.map((s) => s.teamId).sort()).toEqual([BOS, DEN].sort());
    expect(sent.find((s) => s.teamId === DEN)!.answers?.map((a) => a.text)).toEqual(["Close, add a 2nd and it's done"]);
    const threads = offerThreads(posts, [], sent);
    expect(threads).toHaveLength(2);
    const bos = threads.find((t) => t.teamId === BOS)!;
    const den = threads.find((t) => t.teamId === DEN)!;
    // Kyle's Boston offer is not the newest post in Denver's row, nor Denver's answer in Boston's.
    expect(den.last.text).toBe("Close, add a 2nd and it's done");
    expect(bos.last.text).toBe("Would you do Lonzo Ball for Kuzma?");
    expect(bos.key).toBe(`${G}|${BOS}`);
  });
});

describe("a post that answers an offer (Dec 6 2026: the commissioner's fee chat in his offer's DM)", () => {
  const offer = { versions: [{ giveNames: ["Kyle Kuzma"], getNames: ["De'Aaron Fox"], give: [{}], get: [{}], unresolvedPicks: [] }] } as unknown as Parameters<typeof aboutTheOffer>[1];
  const OFFER_AT = "2026-11-24T20:00:00Z";
  const post = (text: string, at = "2026-12-05T01:30:00Z", mentions: string[] = []) => ({ at, text, mentions: mentions.map((name) => ({ id: name, name, teamId: "t", teamName: "T" })) });
  it("is an answer within three days of the newest offer, whatever it says", () => {
    expect(aboutTheOffer(post("Let me think about it", "2026-11-24T22:00:00Z"), offer, OFFER_AT)).toBe(true);
    expect(aboutTheOffer(post("No rush!", "2026-11-27T19:00:00Z"), offer, OFFER_AT)).toBe(true);
  });
  it("later, only when it talks trade or names one of its players", () => {
    expect(aboutTheOffer(post("Would you do it for a 2nd instead?"), offer, OFFER_AT)).toBe(true);
    expect(aboutTheOffer(post("I'd pass on that"), offer, OFFER_AT)).toBe(true);
    expect(aboutTheOffer(post("how's his knee", undefined, ["Kyle Kuzma Jr."]), offer, OFFER_AT)).toBe(true);
    // Memphis, Fri Dec 4 2026, verbatim: the fee, not the offer.
    expect(aboutTheOffer(post("its a pay by transaction system for us"), offer, OFFER_AT)).toBe(false);
    expect(aboutTheOffer(post("We bill per move essentially if it bumps your salary"), offer, OFFER_AT)).toBe(false);
    expect(aboutTheOffer(post("No rush!"), offer, OFFER_AT)).toBe(false);
    expect(aboutTheOffer(post("No rush!"), undefined, OFFER_AT)).toBe(false);
  });
});

describe("a row's key and its closes do not depend on the other offers in the conversation (audit B-48)", () => {
  const version = (give: string[], get: string[]) => ({ give: give.map((g) => g.toLowerCase()), get: get.map((g) => g.toLowerCase()), givePicks: [], getPicks: [], giveNames: give, getNames: get, unresolvedPicks: [] });
  const offer = (id: string, at: string, team: OfferTeam, channel: { id: string; kind: "dm" | "group-dm" | "channel" }, versions = [version(["Matisse Thybulle"], ["Zach Collins"])]) =>
    ({ id, at, channel, kind: channel.kind === "channel" ? "trade-block" : "dm", teamId: team.teamId, teamName: team.name, author: `${team.name} (Owner)`, text: "an offer", versions, notes: [], unresolved: [] }) as never as ReturnType<typeof detectTradeOffers>[number];
  const G1 = { id: "G1", kind: "group-dm" as const };
  const bos = offer("G1:1.0", "2026-11-20T18:00:00Z", boston, G1);
  const den = offer("G1:2.0", "2026-12-01T18:00:00Z", denver, G1);
  const now = new Date("2026-12-02T18:00:00Z");
  const keyOf = (offers: Array<typeof bos>, teamId: string) => offerThreads([], offers, []).find((t) => t.teamId === teamId)!.key;

  it("keys a group DM or channel thread row by conversation and team, a one-to-one DM by the conversation alone", () => {
    expect(keyOf([bos, den], DEN)).toBe(`G1|${DEN}`);
    expect(keyOf([bos, den], BOS)).toBe(`G1|${BOS}`);
    // Boston's older offer leaves the talk window: Denver's key is the same as before.
    expect(keyOf([den], DEN)).toBe(`G1|${DEN}`);
    expect(offerThreads([], [offer("D_DEN:1.0", "2026-12-01T18:00:00Z", denver, { id: "D_DEN", kind: "dm" })], [])[0]!.key).toBe("D_DEN");
    const thread = offer("C_BLOCK:5.0", "2026-12-01T18:00:00Z", denver, { id: "C_BLOCK", kind: "channel" });
    expect(offerThreads([], [thread], [])[0]!.key).toBe(`C_BLOCK:5.0|${DEN}`);
  });

  it("a Dead stored while two teams' offers were in the conversation still holds when the older one is gone", () => {
    const both = offerThreads([], [bos, den], []);
    const closes: OfferClose[] = [{ key: both.find((t) => t.teamId === DEN)!.key, offerId: den.id, teamId: DEN, teamName: "Denver Nuggets", how: "dead", at: "2026-12-02T00:00:00Z", by: "site" }];
    expect(offerRows({ threads: both, offers: [bos, den], sent: [], closes, now }).find((r) => r.thread.teamId === DEN)!.status).toBe("dead");
    const later = offerThreads([], [den], []);
    expect(offerRows({ threads: later, offers: [den], sent: [], closes, now }).find((r) => r.thread.teamId === DEN)!.status).toBe("dead");
  });

  it("closes stored under either old key form still match, and never another team's row", () => {
    const threads = offerThreads([], [bos, den], []);
    const close = (key: string, teamId: string, offerId: string): OfferClose => ({ key, offerId, teamId, teamName: "x", how: "done", at: "2026-12-02T00:00:00Z", by: "site" });
    const status = (closes: OfferClose[], teamId: string) => offerRows({ threads, offers: [bos, den], sent: [], closes, now }).find((r) => r.thread.teamId === teamId)!.status;
    // The old forms: the first team's row was the bare conversation, the second team's carried the suffix.
    expect(status([close("G1", BOS, bos.id)], BOS)).toBe("done");
    expect(status([close(`G1|${DEN}`, DEN, den.id)], DEN)).toBe("done");
    // The renamed form the bug produced (Denver's row keyed "G1" once Boston's offer was gone).
    expect(status([close("G1", DEN, den.id)], DEN)).toBe("done");
    // Boston's close under the bare key is not Denver's.
    expect(status([close("G1", BOS, bos.id)], DEN)).toBe("open");
    // Another conversation with the same team is not this row.
    expect(status([close("G2", DEN, den.id)], DEN)).toBe("open");
  });
});

describe("a feed trade closes a row only when it settles every version, and only for the row's own teams (audit B-50)", () => {
  const version = (give: string[], get: string[]) => ({ give: give.map((g) => g.toLowerCase()), get: get.map((g) => g.toLowerCase()), givePicks: [], getPicks: [], giveNames: give, getNames: get, unresolvedPicks: [] });
  const rowOf = (team: OfferTeam, versions: ReturnType<typeof version>[], key = `D_${team.shortName}`) => {
    const offer = { id: `${key}:1.0`, at: "2026-12-03T18:00:00Z", channel: { id: key, kind: "dm" }, kind: "dm", teamId: team.teamId, teamName: team.name, author: "Atlanta Hawks", text: "", versions, notes: [], unresolved: [], sent: true } as never;
    return { thread: { key, teamId: team.teamId, teamName: team.name, channel: { id: key, kind: "dm" as const }, offers: [{ id: `${key}:1.0`, at: "2026-12-03T18:00:00Z", by: "me" as const }], last: { id: `${key}:1.0`, at: "2026-12-03T18:00:00Z", by: "me" as const, text: "" } }, offer, by: "me" as const, status: "open" as const, move: "them" as const, conflicts: [] };
  };
  const trade = (teams: FeedTrade["teams"], line = "a trade"): FeedTrade => ({ postId: "C_WOJ:1", at: "2026-12-04T03:00:00Z", line, teams });
  const thybulleSold = trade([{ teamId: ATL, name: "Atlanta Hawks", sent: ["Matisse Thybulle"] }, { teamId: BOS, name: "Boston Celtics", sent: ["Lonzo Ball"] }]);

  it("an offer of alternatives stays open while one version is untouched, and is Dead once every version lost a player", () => {
    // "Thybulle for Edey, or Kuzma for Edey", to Charlotte.
    const either = rowOf(charlotte, [version(["Matisse Thybulle"], ["Zach Edey"]), version(["Kyle Kuzma"], ["Zach Edey"])]);
    expect(feedCloses({ rows: [either], trades: [thybulleSold], myTeamId: ATL })).toEqual([]);
    // Edey himself traded away: both versions name him.
    const edeyGone = trade([{ teamId: CHA, name: "Charlotte Hornets", sent: ["Zach Edey"] }, { teamId: DEN, name: "Denver Nuggets", sent: [] }]);
    expect(feedCloses({ rows: [either], trades: [edeyGone], myTeamId: ATL }).map((c) => [c.how, c.moved])).toEqual([["dead", ["Zach Edey"]]]);
    // A one-version offer closes as before.
    const one = rowOf(charlotte, [version(["Matisse Thybulle"], ["Zach Edey"])]);
    expect(feedCloses({ rows: [one], trades: [thybulleSold], myTeamId: ATL }).map((c) => c.how)).toEqual(["dead"]);
  });

  it("the deal with the partner is Done in whichever version it took", () => {
    const withBoston = rowOf(boston, [version(["Matisse Thybulle"], ["Lonzo Ball"]), version(["Kyle Kuzma"], ["Lonzo Ball"])]);
    // Kuzma stayed: version two's Ball moved too, so both versions are touched; and a version nobody touched would
    // still be Done, because the deal with this partner went through.
    const kuzmaOnly = rowOf(boston, [version(["Matisse Thybulle"], ["Lonzo Ball"]), version(["Kyle Kuzma"], ["Precious Achiuwa"])]);
    expect(feedCloses({ rows: [withBoston], trades: [thybulleSold], myTeamId: ATL }).map((c) => c.how)).toEqual(["done"]);
    expect(feedCloses({ rows: [kuzmaOnly], trades: [thybulleSold], myTeamId: ATL }).map((c) => c.how)).toEqual(["done"]);
  });

  it("a player of the same name traded between two other teams closes nothing", () => {
    const row = rowOf(charlotte, [version(["Matisse Thybulle"], ["Zach Edey"])]);
    // Another "Zach Edey Jr." moves from Denver to Indiana: the suffix is stripped, so the name alone would match.
    const elsewhere = trade([{ teamId: DEN, name: "Denver Nuggets", sent: ["Zach Edey Jr."] }, { teamId: IND, name: "Indiana Pacers", sent: [] }]);
    expect(playerNameKey("Zach Edey Jr.")).toBe(playerNameKey("Zach Edey"));
    expect(feedCloses({ rows: [row], trades: [elsewhere], myTeamId: ATL })).toEqual([]);
    // Sent by the row's own team, he is the player.
    const fromCharlotte = trade([{ teamId: CHA, name: "Charlotte Hornets", sent: ["Zach Edey Jr."] }, { teamId: IND, name: "Indiana Pacers", sent: [] }]);
    expect(feedCloses({ rows: [row], trades: [fromCharlotte], myTeamId: ATL }).map((c) => c.how)).toEqual(["dead"]);
  });
});
