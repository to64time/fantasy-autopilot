/**
 * The Hawks' G-League plan (Kyle, Dec 6 2026: "pick up players and have a roaster", no call-ups) on the real bot posts of
 * #gleaguebidding and #rostertransactions (Nov 21 - Dec 5 2026) and the Hawks' unit as FODS showed it Dec 5.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_GLEAGUE_POLICY,
  bidCap,
  type GleagueCandidate,
  type GleagueRoster,
  gleagueBoard,
  gleagueFeed,
  gleaguePlanPush,
  lastBidDay,
  nameKey,
  parseGleagueMessage,
  planGleague,
  targetRefusal,
  withFodsAuctions,
} from "../src";

const msg = (id: string, at: string, text: string, channelName = "gleaguebidding") => ({ id, at, text, channelName });
/** The Youngblood auction as the bot posted it (Dec 3 2026), then the signing (Dec 4, 9:58 PM PST). */
const YOUNGBLOOD = [
  msg("a", "2026-12-03T18:14:11Z", ":money_with_wings: *Memphis Grizzlies* bid $3,000 on *Chris Youngblood* (G-League FA) — high bid until Fri 12:14 PM CT"),
  msg("b", "2026-12-03T20:29:11Z", ":money_with_wings: *New York Knicks* bid $5,000 on *Chris Youngblood* (G-League FA) — high bid until Fri 2:29 PM CT\n:rotating_light: *Memphis Grizzlies* you've been outbid on *Chris Youngblood*"),
  msg("c", "2026-12-04T04:31:12Z", ":money_with_wings: *San Antonio Spurs* bid $30,000 on *Chris Youngblood* (G-League FA) — high bid until Fri 10:31 PM CT\n:rotating_light: *Sacramento Kings* you've been outbid on *Chris Youngblood*"),
  msg("d", "2026-12-04T05:56:04Z", ":money_with_wings: *Sacramento Kings* bid $33,000 on *Chris Youngblood* (G-League FA) — high bid until Fri 11:56 PM CT\n:rotating_light: *San Antonio Spurs* you've been outbid on *Chris Youngblood*"),
  msg("e", "2026-12-05T05:58:45Z", ":pen: *Sacramento Kings* signed *Chris Youngblood* to a G-League contract ($33,000)", "rostertransactions"),
];
const OTHERS = [
  msg("f", "2026-12-04T16:41:04Z", ":wave: *Minnesota Timberwolves* released two-way *Tobi Lawal* to free agency", "rostertransactions"),
  msg("g", "2026-12-04T16:37:51Z", ":white_check_mark: Approved: *Myron Gardner* called up from the G-League (Memphis Grizzlies)", "rostertransactions"),
  msg("h", "2026-12-04T16:37:37Z", ":handshake: *Memphis Grizzlies* converted *Myron Gardner* to a two-way contract", "rostertransactions"),
  msg("i", "2026-12-04T16:00:00Z", "Anyone selling a backup C?", "tradeblock"),
];

const roster = (over: Partial<GleagueRoster> = {}): GleagueRoster => ({
  gLeague: { used: 4, max: 10 },
  twoWay: { used: 0, max: 3 },
  budget: 100_000,
  players: [
    { id: "292f0729-4140-445b-a9d2-a2cd792aae9c", name: "Noa Essengue", tags: ["UP/DOWN ELIG"], unit: "g-league" },
    { id: "586f57e9-96f6-4e47-8bd1-810e05981887", name: "Narcisse Ngoy", tags: ["UP/DOWN ELIG"], unit: "g-league" },
    { id: "e77545f2-2a88-41e9-b83a-ba03b89aebbc", name: "Malique Lewis", tags: ["UP/DOWN ELIG"], unit: "g-league" },
    { id: "9e8ad09d-8ca3-4c70-92dc-ea8b18c165b7", name: "Vsevolod Ishchenko", tags: ["UP/DOWN ELIG"], unit: "g-league" },
  ],
  ...over,
});
const c = (name: string, competeValue: number, over: Partial<GleagueCandidate> = {}): GleagueCandidate => ({ name, competeValue, age: 23, onFodsList: true, ...over });
const NOW = new Date("2026-12-07T02:00:00Z"); // Sun Dec 6, 6 PM PST
const plan = (over: Partial<Parameters<typeof planGleague>[0]> = {}) =>
  planGleague({ roster: roster(), board: gleagueBoard([], NOW), candidates: [], policy: DEFAULT_GLEAGUE_POLICY, now: NOW, twoWayDeadline: "2026-12-31", ...over });

describe("the bot's posts", () => {
  it("reads bids, signings, releases, conversions and call-ups, and nothing else", () => {
    const ev = gleagueFeed([...YOUNGBLOOD, ...OTHERS]);
    expect(ev).toHaveLength(8);
    expect(ev.filter((e) => e.kind === "bid").map((e) => (e.kind === "bid" ? [e.team, e.amount] : []))).toEqual([
      ["Memphis Grizzlies", 3_000],
      ["New York Knicks", 5_000],
      ["San Antonio Spurs", 30_000],
      ["Sacramento Kings", 33_000],
    ]);
    expect(ev.find((e) => e.kind === "released")).toMatchObject({ team: "Minnesota Timberwolves", player: "Tobi Lawal", twoWay: true });
    expect(ev.find((e) => e.kind === "converted")).toMatchObject({ team: "Memphis Grizzlies", player: "Myron Gardner" });
    expect(ev.find((e) => e.kind === "called-up")).toMatchObject({ team: "Memphis Grizzlies", player: "Myron Gardner" });
    expect(ev.find((e) => e.kind === "signed")).toMatchObject({ team: "Sacramento Kings", player: "Chris Youngblood", amount: 33_000 });
  });

  it("closes a bid 24 hours after it, as the bot's 'high bid until' says (Thu 9:56 PM PST -> Fri 11:56 PM CT)", () => {
    const [e] = parseGleagueMessage(YOUNGBLOOD[3]!);
    expect(e).toMatchObject({ kind: "bid", closesAt: "2026-12-05T05:56:04.000Z" });
  });
});

describe("the board", () => {
  it("follows an auction to its signing", () => {
    const b = gleagueBoard(gleagueFeed(YOUNGBLOOD), NOW);
    expect(b.auctions).toHaveLength(1);
    expect(b.auctions[0]).toMatchObject({ player: "Chris Youngblood", status: "won", winner: { team: "Sacramento Kings", amount: 33_000 }, high: { team: "Sacramento Kings", amount: 33_000 } });
    expect(b.signedBy.get(nameKey("Chris Youngblood"))?.team).toBe("Sacramento Kings");
  });

  it("an auction whose 24 hours passed without a signing post is closing; one inside them is open", () => {
    const b = gleagueBoard(gleagueFeed(YOUNGBLOOD.slice(0, 4)), new Date("2026-12-04T12:00:00Z"));
    expect(b.auctions[0]?.status).toBe("open");
    expect(gleagueBoard(gleagueFeed(YOUNGBLOOD.slice(0, 4)), new Date("2026-12-05T06:00:00Z")).auctions[0]?.status).toBe("closing");
  });

  it("takes FODS's live table over the feed", () => {
    const feed = gleagueBoard(gleagueFeed([msg("x", "2026-12-07T01:33:26Z", ":money_with_wings: *Atlanta Hawks* bid $2,000 on *Kennedy Chandler* (G-League FA) — high bid until Mon 7:33 PM CT")]), NOW);
    const b = withFodsAuctions(feed, [
      { name: "Kennedy Chandler", high: 2_000, leader: "Atlanta Hawks", mine: true, expires: "2026-12-08T01:33:26Z" },
      { name: "Ulrich Chomche", high: 1_000, leader: "Atlanta Hawks", mine: true, expires: "2026-12-08T01:33:26Z" },
    ]);
    expect(b.auctions.map((a) => [a.player, a.high.team, a.status, a.hawksIn])).toEqual([
      ["Kennedy Chandler", "Atlanta Hawks", "open", true],
      ["Ulrich Chomche", "Atlanta Hawks", "open", true],
    ]);
  });
});

describe("the plan", () => {
  it("bids the opening $1,000 on the best targets, up to the open bids allowed, never on a taken player", () => {
    const board = gleagueBoard(gleagueFeed([...YOUNGBLOOD, ...OTHERS]), NOW);
    const p = plan({ board, candidates: [c("Chris Youngblood", 500), c("Adama Bal", 397), c("Nick Smith", 374), c("Tyler Smith", 345), c("KJ Simpson", 263)] });
    expect(p.bids.map((b) => [b.player, b.amount, b.kind])).toEqual([
      ["Adama Bal", 1_000, "open"],
      ["Nick Smith", 1_000, "open"],
      ["Tyler Smith", 1_000, "open"],
    ]);
    expect(p.spots).toEqual({ used: 4, leading: 0, open: 4, max: 10 }); // filled to 8 (Kyle: "at least 8")
    expect(p.money.spendable).toBe(100_000);
  });

  it("counts the Hawks' leading bids against the spots and the money", () => {
    const live = ["Kennedy Chandler", "Juan Nunez", "Trentyn Flowers", "Ulrich Chomche", "Lachlan Olbrich", "Tyler Smith"].map((name, i) => ({ name, high: i < 3 ? 2_000 : 1_000, leader: "Atlanta Hawks", mine: true, expires: "2026-12-08T01:33:26Z" }));
    const board = withFodsAuctions(gleagueBoard([], NOW), live);
    const p = plan({ board, candidates: [c("Adama Bal", 397)] });
    expect(p.spots).toEqual({ used: 4, leading: 6, open: 0, max: 10 });
    expect(p.money.leading).toBe(9_000);
    expect(p.bids).toEqual([]);
    expect(p.standing.filter((s) => s.status === "leading")).toHaveLength(6);
  });

  it("answers an outbid once, inside the cap; lets a player go past it", () => {
    const feed = gleagueFeed([
      msg("1", "2026-12-07T01:00:00Z", ":money_with_wings: *Atlanta Hawks* bid $1,000 on *Adama Bal* (G-League FA) — high bid until x"),
      msg("2", "2026-12-07T01:30:00Z", ":money_with_wings: *Boston Celtics* bid $2,000 on *Adama Bal* (G-League FA) — high bid until x\n:rotating_light: *Atlanta Hawks* you've been outbid on *Adama Bal*"),
      msg("3", "2026-12-07T01:00:00Z", ":money_with_wings: *Atlanta Hawks* bid $1,000 on *Nick Smith* (G-League FA) — high bid until x"),
      msg("4", "2026-12-07T01:40:00Z", ":money_with_wings: *Utah Jazz* bid $5,000 on *Nick Smith* (G-League FA) — high bid until x"),
    ]);
    const p = plan({ board: gleagueBoard(feed, NOW), candidates: [c("Adama Bal", 397), c("Nick Smith", 374)], policy: { ...DEFAULT_GLEAGUE_POLICY, maxBid: 3_000 } });
    expect(p.bids.map((b) => [b.player, b.amount, b.kind])).toEqual([["Adama Bal", 3_000, "raise"]]);
    expect(p.standing.find((s) => s.player === "Nick Smith")?.note).toMatch(/over the \$3,000 cap/);
  });

  it("never bids past the season's limit (won bids count)", () => {
    const p = plan({ roster: roster({ budget: 61_000 }), candidates: [c("Adama Bal", 397), c("Nick Smith", 374)], policy: { ...DEFAULT_GLEAGUE_POLICY, seasonSpend: 40_000 } });
    expect(p.money).toMatchObject({ spent: 39_000, spendable: 1_000 });
    expect(p.bids.map((b) => b.player)).toEqual(["Adama Bal"]);
    expect(p.notes.join(" ")).toMatch(/Out of bid money under the \$40,000 season limit/);
  });

  it("puts a younger prospect ahead of an older one of similar value (Kyle: young players first)", () => {
    const p = plan({ candidates: [c("Older Guard", 400, { age: 25 }), c("Teen Wing", 360, { age: 19 })], policy: { ...DEFAULT_GLEAGUE_POLICY, maxOpenBids: 1 } });
    expect(p.bids.map((b) => b.player)).toEqual(["Teen Wing"]);
  });

  it("refuses players over 82 NBA games, too old, ruled out, or with games it cannot count off FODS's list", () => {
    const pol = { ...DEFAULT_GLEAGUE_POLICY, exclude: ["Nick Smith"] };
    expect(targetRefusal(c("Killian Hayes", 249, { age: 25, onFodsList: false }), pol)).toMatch(/NBA games not known/);
    expect(targetRefusal(c("Julian Phillips", 353, { nbaGames: { games: 219, complete: true } }), pol)).toMatch(/219 NBA games/);
    expect(targetRefusal(c("Old Vet", 300, { age: 31 }), pol)).toMatch(/age 31/);
    expect(targetRefusal(c("Nick Smith", 374), pol)).toBe("ruled out by Kyle");
    expect(targetRefusal(c("Tobi Lawal", 327, { onFodsList: false, nbaGames: { games: 8, complete: true } }), pol)).toBeUndefined();
  });

  it("does not plan a player whose bid already waits for Kyle", () => {
    const p = plan({ candidates: [c("Adama Bal", 397), c("Nick Smith", 374)], pending: new Set([nameKey("Adama Bal")]) });
    expect(p.bids.map((b) => b.player)).toEqual(["Nick Smith"]);
  });

  it("switches G-League signings to two-way by the deadline, never a league-drafted player", () => {
    const r = roster({ players: [...roster().players, { id: "7f559d1d-0890-4042-8e28-d909b034f6ee", name: "Ulrich Chomche", tags: [], unit: "g-league" }] });
    const p = plan({ roster: r, candidates: [c("Ulrich Chomche", 200)] });
    expect(p.twoWays.map((t) => t.player)).toEqual(["Ulrich Chomche"]);
    expect(p.notes.join(" ")).toMatch(/2 two-way slots wait.*bid by about 2026-12-28/);
    const after = plan({ roster: r, now: new Date("2027-01-01T20:00:00Z") });
    expect(after.twoWays).toEqual([]);
    expect(after.notes.join(" ")).toMatch(/deadline \(2026-12-31\) has passed/);
  });

  it("the last bid day leaves the window and a day for FODS before the deadline", () => {
    expect(lastBidDay("2026-12-31")).toBe("2026-12-28");
  });

  it("pushes the waiting bids with the roster's state, and says nothing when there are none", () => {
    expect(gleaguePlanPush(plan())).toBeUndefined();
    const push = gleaguePlanPush(plan({ candidates: [c("Adama Bal", 397)] }));
    expect(push?.title).toBe("Hawks G League: 1 bid to approve");
    expect(push?.body).toMatch(/Bid \$1,000 on Adama Bal/);
    expect(push?.body).toMatch(/nothing is placed on FODS without it/);
  });
});

describe("bidCap (Kyle, Dec 6: \"dont go to 25k just for no reason\", \"only if they are must have\")", () => {
  it("caps everyone at $5k and only a must-have at $25k", () => {
    expect(DEFAULT_GLEAGUE_POLICY.maxBid).toBe(5_000);
    expect(bidCap("Adama Bal", DEFAULT_GLEAGUE_POLICY)).toBe(5_000);
    const p = { ...DEFAULT_GLEAGUE_POLICY, mustHave: ["Adama Bal"] };
    expect(bidCap("adama  bal", p)).toBe(25_000);
    expect(bidCap("Nick Smith", p)).toBe(5_000);
  });
});
