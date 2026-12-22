/**
 * Trade offers in League talk (Kyle, Nov 25 2026: "When this happens I would like to see the trade and all the player
 * contracts and/or draft picks"): another owner's DM or public post that puts something of Kyle's against something of
 * the poster's. Names are matched on the two rosters only (a last name or a first name unique on them, a one-letter typo
 * in a long word), sides by roster, never by word order; alternatives become versions; anything unmatched is listed,
 * never guessed. The Memphis DM of Nov 24 2026 verbatim, then the smaller shapes. Pure.
 */
import { describe, expect, it } from "vitest";
import { type TalkConversation, type TalkMessage, type TalkPost, type TalkTeam, type TalkUser, parseLeagueTalk } from "../src/nba/league-talk";
import { MAX_OFFER_VERSIONS, type OfferTeam, PICK_TERMS_WHY, type TradeOffer, detectTradeOffers, offerContracts, offerPath, offerPush, offersInOrder, readOffer } from "../src/nba/trade-offers";

const ATL = "ey8ec4urmo1jpsti";
const MEM = "mem0000000000001";
const POR = "por0000000000001";
const LAC = "lac0000000000001";

const hawks: OfferTeam = {
  teamId: ATL,
  name: "Atlanta Hawks",
  shortName: "ATL",
  players: [
    { id: "kuzma", name: "Kyle Kuzma" },
    { id: "poole", name: "Jordan Poole" },
    { id: "achiuwa", name: "Precious Achiuwa" },
    { id: "peterson", name: "Darryn Peterson" },
    { id: "jjohnson", name: "Jalen Johnson" },
    { id: "topic", name: "Nikola Topic" },
  ],
  picks: [
    { year: 2027, round: 1, from: "ATL", fromTeamId: ATL },
    { year: 2027, round: 2, from: "ATL", fromTeamId: ATL },
    { year: 2028, round: 1, from: "ATL", fromTeamId: ATL },
  ],
};
const memphis: OfferTeam = {
  teamId: MEM,
  name: "Memphis Grizzlies",
  shortName: "MEM",
  players: [
    { id: "fox", name: "De'Aaron Fox" },
    { id: "zion", name: "Zion Williamson" },
    { id: "markkanen", name: "Lauri Markkanen" },
    { id: "white", name: "Derrick White" },
    { id: "riley", name: "Will Riley" },
    { id: "kjohnson", name: "Keldon Johnson" },
  ],
  picks: [
    { year: 2027, round: 1, from: "MEM", fromTeamId: MEM },
    { year: 2028, round: 2, from: "LAC", fromTeamId: LAC },
  ],
};
const portland: OfferTeam = {
  teamId: POR,
  name: "Portland Trail Blazers",
  shortName: "POR",
  players: [{ id: "murray", name: "Keegan Murray" }, { id: "turner", name: "Myles Turner" }],
  picks: [
    { year: 2027, round: 1, from: "POR", fromTeamId: POR },
    { year: 2027, round: 1, from: "LAC", fromTeamId: LAC },
    { year: 2028, round: 1, from: "POR", fromTeamId: POR },
  ],
};
const clippers: OfferTeam = { teamId: LAC, name: "LA Clippers", shortName: "LAC", players: [{ id: "harden", name: "James Harden" }] };
const teams = [hawks, memphis, portland, clippers];

/** The Memphis owner's DM to Kyle, Tue Nov 24 2026 9:16 AM PST, as he wrote it. */
const MEMPHIS_DM = "Would you consider\n\nFox\n\nFor\n\nKuzma\nPoole\n———————\nOr\n\nFox\n\nFor\n\nKuzma (or poole)\nPrescious (after 12/1)";

const conversations: TalkConversation[] = [
  { id: "D0MEMPHISDM001", kind: "dm", userId: "U0MEM00000001" },
  { id: "C0TRADEBLOCK01", name: "tradeblock", kind: "channel" },
  { id: "C0GENERAL00001", name: "general", kind: "channel" },
];
const users: TalkUser[] = [
  { id: "U0MEM00000001", handle: "commish", displayName: "Memphis Grizzlies (Commish)" },
  { id: "U0POR00000001", handle: "logan", displayName: "Portland Trailblazers" },
  { id: "U0ATL00000001", handle: "kyle", displayName: "Atlanta Hawks (Kyle)" },
];
const msg = (channelId: string, userId: string, ts: string, text: string): TalkMessage => ({ id: `${channelId}:${ts}`, channelId, userId, ts, at: new Date(Number(ts) * 1000).toISOString(), text, permalink: `https://example.slack.com/archives/${channelId}/p${ts.replace(".", "")}` });
const talkTeams: TalkTeam[] = teams.map((t) => ({ teamId: t.teamId, name: t.name, players: t.players.map((p) => ({ id: p.id, name: p.name, positions: [] })) }));
const posts = (messages: TalkMessage[]): TalkPost[] => parseLeagueTalk({ messages, conversations, users, teams: talkTeams, myTeamId: ATL, now: new Date("2026-11-26T00:00:00Z"), days: 30 }).posts;
const offersOf = (messages: TalkMessage[]): TradeOffer[] => detectTradeOffers(posts(messages), { myTeamId: ATL, teams });
const brief = (o: TradeOffer) => o.versions.map((v) => `${v.getNames.join(" + ")} for ${v.giveNames.join(" + ")}`);

describe("the Memphis DM of Nov 24 2026", () => {
  const [offer, ...rest] = offersOf([msg("D0MEMPHISDM001", "U0MEM00000001", "1795540560.000100", MEMPHIS_DM)]);

  it("is one offer in three versions: Fox for Kuzma + Poole, Kuzma + Achiuwa, Poole + Achiuwa", () => {
    expect(rest).toEqual([]);
    expect(offer).toMatchObject({ id: "D0MEMPHISDM001:1795540560.000100", ts: "1795540560.000100", at: "2026-11-24T17:16:00.000Z", teamId: MEM, teamName: "Memphis Grizzlies", author: "Memphis Grizzlies (Commish)", kind: "dm", channel: { id: "D0MEMPHISDM001", kind: "dm" } });
    expect(offer!.permalink).toContain("D0MEMPHISDM001");
    expect(offer!.versions.map((v) => ({ give: v.give, get: v.get, givePicks: v.givePicks, getPicks: v.getPicks }))).toEqual([
      { give: ["kuzma", "poole"], get: ["fox"], givePicks: [], getPicks: [] },
      { give: ["kuzma", "achiuwa"], get: ["fox"], givePicks: [], getPicks: [] },
      { give: ["poole", "achiuwa"], get: ["fox"], givePicks: [], getPicks: [] },
    ]);
    expect(brief(offer!)).toEqual(["De'Aaron Fox for Kyle Kuzma + Jordan Poole", "De'Aaron Fox for Kyle Kuzma + Precious Achiuwa", "De'Aaron Fox for Jordan Poole + Precious Achiuwa"]);
    expect(offer!.capped).toBeUndefined();
  });

  it("keeps the timing note in parentheses with the player it follows, and leaves nothing unmatched", () => {
    expect(offer!.notes).toEqual([{ text: "after 12/1", about: "Precious Achiuwa" }]);
    expect(offer!.unresolved).toEqual([]);
    // "Prescious" is a one-letter slip for Achiuwa's first name, unique on the two rosters.
    expect(offer!.typos).toEqual([{ written: "Prescious", name: "Precious Achiuwa" }]);
  });

  it("pushes once with every version, the salaries given, and links the Trades page with version 1 and the offer", () => {
    const salaries: Record<string, number> = { fox: 46_500_000, kuzma: 22_410_000, poole: 31_848_215, achiuwa: 6_000_000 };
    const push = offerPush(offer!, { salaryOf: (id) => salaries[id], teams });
    expect(push.postId).toBe(offer!.id);
    expect(push.teamId).toBe(MEM);
    expect(push.title).toBe("Memphis offers Fox for Kuzma + Poole (3 versions)");
    expect(push.body).toBe(
      [
        "Memphis Grizzlies in a DM to you, Tue, Nov 24, 9:16 AM PST:",
        "1. You get Fox ($46.5M) for Kuzma ($22.41M) + Poole ($31.848M)",
        "2. You get Fox ($46.5M) for Kuzma ($22.41M) + Achiuwa ($6M; after 12/1)",
        "3. You get Fox ($46.5M) for Poole ($31.848M) + Achiuwa ($6M; after 12/1)",
        "This season's salaries from FODS. On the Trades page: every contract and pick, your books by season, the grade and the case against.",
      ].join("\n"),
    );
    expect(push.path).toBe(`/l/hawks/trades?team=${MEM}&give=kuzma,poole&get=fox&offer=D0MEMPHISDM001%3A1795540560.000100#offer`);
    expect(offerPath(offer!, 2)).toBe(`/l/hawks/trades?team=${MEM}&give=poole,achiuwa&get=fox&offer=D0MEMPHISDM001%3A1795540560.000100#offer`);
  });
});

describe("an offer Kyle has answered", () => {
  const offerMsg = msg("D0MEMPHISDM001", "U0MEM00000001", "1795540560.000100", MEMPHIS_DM);
  // Kyle's answer in the same DM, Wed Nov 25 2026 11:13 AM PST, as he wrote it.
  const reply = msg("D0MEMPHISDM001", "U0ATL00000001", "1795633980.000100", "no thanks im not looking for that long term contract");

  it("carries Kyle's later posts in the same DM as its replies, the first as its reply", () => {
    // As production's talk shows the DM: "Tell me more" before the offer, "I'll look into it" 9 minutes after it.
    const before = msg("D0MEMPHISDM001", "U0ATL00000001", "1795540408.000100", "Tell me more ");
    const look = msg("D0MEMPHISDM001", "U0ATL00000001", "1795541101.000100", "I'll look into it ");
    const [o] = offersOf([before, offerMsg, look, reply]);
    expect(o!.reply).toEqual({ id: look.id, at: "2026-11-24T17:25:01.000Z", text: "I'll look into it ", permalink: look.permalink });
    expect(o!.replies!.map((r) => r.text)).toEqual(["I'll look into it ", "no thanks im not looking for that long term contract"]);
    expect(o!.replies![1]).toEqual({ id: reply.id, at: "2026-11-25T19:13:00.000Z", text: "no thanks im not looking for that long term contract", permalink: reply.permalink });
    expect(o!.versions).toHaveLength(3); // still read in full for the Trades page
    expect(offersOf([offerMsg]).map((x) => [x.reply, x.replies])).toEqual([[undefined, undefined]]);
  });

  it("gives a later offer in the same DM the answers after it, and the earlier one those before it", () => {
    const second = msg("D0MEMPHISDM001", "U0MEM00000001", "1795650000.000100", "Ok then Zion for Kuzma?");
    const answer2 = msg("D0MEMPHISDM001", "U0ATL00000001", "1795650100.000100", "let me think");
    const offers = offersOf([offerMsg, reply, second, answer2]);
    expect(offers.map((o) => [o.id.split(":")[1], o.replies?.map((r) => r.text)])).toEqual([
      ["1795650000.000100", ["let me think"]],
      ["1795540560.000100", ["no thanks im not looking for that long term contract"]],
    ]);
  });

  it("counts only a post after the offer, in the same conversation; in a channel, only in the offer's thread", () => {
    const before = msg("D0MEMPHISDM001", "U0ATL00000001", "1795540000.000100", "any interest in Kuzma?");
    expect(offersOf([before, offerMsg])[0]!.reply).toBeUndefined();
    const post = msg("C0TRADEBLOCK01", "U0POR00000001", "1795629720.000300", "Kuzma for my 2027 1st?");
    const elsewhere = msg("C0TRADEBLOCK01", "U0ATL00000001", "1795629900.000100", "Topic is available");
    expect(offersOf([post, elsewhere])[0]!.reply).toBeUndefined();
    const inThread = { ...msg("C0TRADEBLOCK01", "U0ATL00000001", "1795630000.000100", "pass, thanks"), threadTs: "1795629720.000300" };
    expect(offersOf([post, elsewhere, inThread])[0]!.reply).toMatchObject({ text: "pass, thanks" });
  });

  it("lists open offers first, then answered ones, newest first in each", () => {
    const a = { at: "2026-11-24T17:16:00.000Z", reply: { id: "r", at: "2026-11-25T19:13:00.000Z", text: "no" }, n: "answered" };
    const b = { at: "2026-11-23T10:00:00.000Z", n: "older open" };
    const c = { at: "2026-11-25T10:00:00.000Z", n: "newer open" };
    expect(offersInOrder([a, b, c]).map((o) => o.n)).toEqual(["newer open", "older open", "answered"]);
  });
});

describe("the shapes of an offer", () => {
  it("reads a one-line DM, either word order, sides by roster", () => {
    const [a] = offersOf([msg("D0MEMPHISDM001", "U0MEM00000001", "1795629720.000100", "Would you do Fox for Kuzma?")]);
    expect(a!.versions.map((v) => [v.get, v.give])).toEqual([[["fox"], ["kuzma"]]]);
    const [b] = offersOf([msg("D0MEMPHISDM001", "U0MEM00000001", "1795629720.000200", "kuzma for fox? would you do it")]);
    expect(b!.versions.map((v) => [v.get, v.give])).toEqual([[["fox"], ["kuzma"]]]); // no capitals anywhere: case says nothing
  });

  it("reads a public trade-block post with the poster's pick, resolved on his own list", () => {
    const [o] = offersOf([msg("C0TRADEBLOCK01", "U0POR00000001", "1795629720.000300", "Kuzma for my 2027 1st?")]);
    expect(o).toMatchObject({ kind: "trade-block", teamId: POR, channel: { name: "tradeblock" } });
    expect(o!.versions).toEqual([expect.objectContaining({ give: ["kuzma"], get: [], givePicks: [], getPicks: ["2027|1|POR"], getNames: ["2027 1st (POR)"], unresolvedPicks: [] })]);
    // The other 2027 first Portland owns, named by its original team.
    const [f] = offersOf([msg("C0TRADEBLOCK01", "U0POR00000001", "1795629720.000400", "Kuzma for the 2027 1st from LAC?")]);
    expect(f!.versions[0]).toMatchObject({ getPicks: ["2027|1|LAC"], getNames: ["2027 1st (LAC)"] });
    expect(offerPath(f!, 0)).toBe(`/l/hawks/trades?team=${POR}&give=kuzma&tpicks=2027%7C1%7CLAC&offer=C0TRADEBLOCK01%3A1795629720.000400#offer`);
  });

  it("keeps a pick it cannot pin down as written, flagged, on the side the trade puts it", () => {
    const [o] = offersOf([msg("C0TRADEBLOCK01", "U0POR00000001", "1795629720.000500", "Would you do Kuzma for a first?")]);
    expect(o!.versions).toHaveLength(1);
    expect(o!.versions[0]).toMatchObject({ give: ["kuzma"], getPicks: [], unresolvedPicks: [{ text: "a first", side: "get", why: "Portland Trail Blazers has 3 1sts that fit: 2027 1st (POR), 2027 1st (LAC), 2028 1st (POR)" }] });
  });

  it("a post naming only Hawks players is a want, not an offer", () => {
    expect(offersOf([msg("D0MEMPHISDM001", "U0MEM00000001", "1795629720.000600", "Would you move Kuzma or Poole?")])).toEqual([]);
    expect(offersOf([msg("C0TRADEBLOCK01", "U0POR00000001", "1795629720.000700", "Interested in Kuzma, who has him on the block?")])).toEqual([]);
  });

  it("a public post that names no Hawks player is no offer to Kyle, even with a pick of his", () => {
    expect(offersOf([msg("C0GENERAL00001", "U0POR00000001", "1795629720.000800", "Myles Turner for your 2027 1st, anyone?")])).toEqual([]);
  });

  it("leaves a last name the two rosters share unmatched, never guessed", () => {
    const [o] = offersOf([msg("D0MEMPHISDM001", "U0MEM00000001", "1795629720.000900", "Would you do Fox for Kuzma and Johnson?")]);
    expect(o!.versions.map((v) => [v.get, v.give])).toEqual([[["fox"], ["kuzma"]]]);
    expect(o!.unresolved).toEqual([{ text: "Johnson", why: "two players by that name on the two rosters: Jalen Johnson (Atlanta Hawks), Keldon Johnson (Memphis Grizzlies)" }]);
  });

  it("ignores Kyle's own posts", () => {
    expect(offersOf([msg("D0MEMPHISDM001", "U0ATL00000001", "1795629720.001000", "Would you do Kuzma for Fox?")])).toEqual([]);
  });

  it("never reads an everyday word as a player: a lowercase 'fox' among capitals, a 'Will' first name", () => {
    const r = readOffer("Will you do Kuzma for Zion? The fox is in the henhouse", memphis, hawks, { teams });
    expect(r.versions.map((v) => [v.get, v.give])).toEqual([[["zion"], ["kuzma"]]]);
    expect(r.unresolved).toEqual([]);
  });

  it("lists a capitalised name on neither roster, and a different first name before a roster surname", () => {
    const r = readOffer("Fox and Seth Curry for Kuzma, Trae Young and Bob Poole?", memphis, hawks, { teams });
    expect(r.versions.map((v) => [v.get, v.give])).toEqual([[["fox"], ["kuzma"]]]);
    expect(r.unresolved.map((u) => u.text)).toEqual(["Seth Curry", "Trae Young", "Bob Poole"]); // "Bob Poole" is not Jordan Poole
  });

  it("matches a first name unique on the two rosters and a nickname Kyle listed", () => {
    const r = readOffer("Zion for Darryn?", memphis, hawks, { teams });
    expect(r.versions.map((v) => [v.get, v.give])).toEqual([[["zion"], ["peterson"]]]);
    const n = readOffer("Lauri for DP straight up", memphis, hawks, { teams, nicknames: { DP: "Darryn Peterson" } });
    expect(n.versions.map((v) => [v.get, v.give])).toEqual([[["markkanen"], ["peterson"]]]);
  });

  it("allows a one-letter typo only in a word of six letters or more, and only when it fits one player", () => {
    expect(readOffer("Fox for Kuzmaa?", memphis, hawks, { teams }).versions.map((v) => v.give)).toEqual([["kuzma"]]); // "kuzmaa" (6) → Kuzma
    const short = readOffer("Fox for Pole?", memphis, hawks, { teams }); // four letters: no typo allowed
    expect(short.versions).toEqual([]);
    expect(short.unresolved).toEqual([{ text: "Pole", why: "not on either roster" }]);
  });

  it("splits 'or' lines and inline alternatives, capping the versions and saying so", () => {
    const r = readOffer("Fox or Zion or Lauri for Kuzma (or Poole) + Topic (or Achiuwa)", memphis, hawks, { teams });
    expect(r.versions).toHaveLength(MAX_OFFER_VERSIONS);
    expect(r.capped).toEqual({ of: 12 });
    expect(r.versions[0]).toMatchObject({ get: ["fox"], give: ["kuzma", "topic"] });
    const lines = readOffer("Fox for Kuzma\n---\nZion for Poole", memphis, hawks, { teams });
    expect(lines.versions.map((v) => [v.get, v.give])).toEqual([[["fox"], ["kuzma"]], [["zion"], ["poole"]]]);
  });

  it("resolves the poster's pick from another team by its original team, and Kyle's own pick by 'your'", () => {
    const r = readOffer("Fox and the 2028 2nd (LAC) for Kuzma and your 2027 1st", memphis, hawks, { teams });
    expect(r.versions[0]).toMatchObject({ get: ["fox"], getPicks: ["2028|2|LAC"], give: ["kuzma"], givePicks: ["2027|1|ATL"], giveNames: ["Kyle Kuzma", "2027 1st (ATL)"], getNames: ["De'Aaron Fox", "2028 2nd (LAC)"] });
  });

  it("a pick with a protection or a swap beside it is never priced as the plain pick: left for Kyle to read (Dec 21 2026)", () => {
    for (const dm of ["Kuzma for my 2027 1st, top 5 protected", "Kuzma for my 2027 1st (top-10 protected)", "Kuzma for a 2027 1st swap", "Kuzma for my protected 2027 1st"]) {
      const v = readOffer(dm, memphis, hawks, { teams }).versions[0]!;
      expect(v.getPicks, dm).toEqual([]);
      expect(v.unresolvedPicks.map((u) => u.why), dm).toEqual([PICK_TERMS_WHY]);
    }
    // "Unprotected" is the plain pick.
    expect(readOffer("Kuzma for my unprotected 2027 1st", memphis, hawks, { teams }).versions[0]).toMatchObject({ getPicks: ["2027|1|MEM"] });
  });
});

describe("the contracts of an offer", () => {
  it("takes each player's contract from the first FODS page that names him once: My Team, then the cap table, then the Rosters page", () => {
    const [offer] = offersOf([msg("D0MEMPHISDM001", "U0MEM00000001", "1795540560.000100", MEMPHIS_DM)]);
    const foxYears = [
      { season: "2026-27", salary: 46_500_000 },
      { season: "2027-28", salary: 51_900_000 },
      { season: "2028-29", salary: 54_400_000 },
      { season: "2029-30", salary: 56_900_000 },
      { season: "2030-31", salary: 59_300_000, kind: "player-option" },
      { season: "2031-32", salary: null, kind: "ufa-year" },
    ];
    const r = offerContracts(offer!, { mine: hawks.players, theirs: memphis.players }, {
      mine: [
        { source: "my-team", at: "2026-11-25T07:39:00.000Z", contracts: [{ name: "Kyle Kuzma", unit: "active", salary: 22_410_000, years: [{ season: "2026-27", salary: 22_410_000 }, { season: "2027-28", salary: 20_000_000, kind: "team-option" }] }, { name: "Jordan Poole", unit: "active", salary: 31_848_215, years: [{ season: "2026-27", salary: 31_848_215 }, { season: "2027-28", salary: 34_000_000, kind: "cap-hold" }] }] },
      ],
      theirs: [
        { source: "cap-table", at: "2026-11-22T02:48:36.276Z", contracts: [{ name: "DeAaron Fox", unit: "active", salary: 46_500_000, years: foxYears }] },
        { source: "rosters", at: "2026-11-25T07:40:00.000Z", contracts: [{ name: "De'Aaron Fox", unit: "active", salary: 46_500_000, years: [{ season: "2026-27", salary: 46_500_000 }] }] },
      ],
    });
    expect(r.contracts.map((c) => [c.side, c.id, c.source ?? "none", c.years.length])).toEqual([
      ["give", "kuzma", "my-team", 2],
      ["give", "poole", "my-team", 2],
      ["give", "achiuwa", "none", 0],
      ["get", "fox", "cap-table", 6],
    ]);
    expect(r.contracts.find((c) => c.id === "fox")!.years[4]).toEqual({ season: "2030-31", salary: 59_300_000, kind: "player-option" });
    expect(r.note).toBe("The Hawks' contracts: My Team, read 2026-11-24. Memphis Grizzlies': the cap table (every season), read 2026-11-21. No FODS contract by that name for Precious Achiuwa.");
  });
});
