/**
 * The Hawks' G-League plan (Kyle, Dec 6 2026: "pick up players and have a roaster", no call-ups) on the real bot posts of
 * #gleaguebidding and #rostertransactions (Nov 21 - Dec 5 2026) and the Hawks' unit as FODS showed it Dec 5.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_GLEAGUE_POLICY,
  bidCap,
  type GleagueCandidate,
  gleagueUnitNow,
  type GleagueRoster,
  gleagueBoard,
  gleagueFeed,
  gleaguePlanPush,
  lastBidDay,
  nameKey,
  neverDropped,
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

  it("refuses a player a fresh FODS search did not find, though his NBA games are counted (audit BUG-003)", () => {
    const pol = DEFAULT_GLEAGUE_POLICY;
    const now = new Date("2026-12-28T20:00:00Z");
    const signed = c("Joe Prospect", 330, { onFodsList: false, fodsSearchedAt: "2026-12-28T07:00:00Z", nbaGames: { games: 12, complete: true } });
    expect(targetRefusal(signed, pol, now)).toMatch(/^not on FODS's G-League free-agent page when searched \(2026-12-28T07:00:00Z\)/);
    expect(plan({ candidates: [signed], now }).bids).toEqual([]);
    // A search older than 26 hours says nothing any more: his counted games stand, as before.
    expect(targetRefusal({ ...signed, fodsSearchedAt: "2026-12-27T07:00:00Z" }, pol, now)).toBeUndefined();
    // Found on the page: a target.
    expect(targetRefusal({ ...signed, onFodsList: true }, pol, now)).toBeUndefined();
  });

  it("does not plan a player whose bid already waits for Kyle", () => {
    const p = plan({ candidates: [c("Adama Bal", 397), c("Nick Smith", 374)], pending: new Set([nameKey("Adama Bal")]) });
    expect(p.bids.map((b) => b.player)).toEqual(["Nick Smith"]);
  });

  it("switches G-League signings to two-way by the deadline, never a league-drafted player", () => {
    const r = roster({ players: [...roster().players, { id: "7f559d1d-0890-4042-8e28-d909b034f6ee", name: "Ulrich Chomche", tags: [], salaried: false, unit: "g-league" }] });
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
    // A raise that goes by itself is said as such and not counted "to approve" (audit U-06).
    const raised = plan({ candidates: [c("Adama Bal", 397)] });
    const alone = gleaguePlanPush(raised, { auto: new Set([nameKey("Adama Bal")]) });
    expect(alone?.title).toBe("Hawks G League: raising Adama Bal to $1,000 by itself");
    expect(alone?.body).toMatch(/• Raising to \$1,000 on Adama Bal by itself \(your rule\)/);
    expect(alone?.body).not.toMatch(/Approve/);
  });
});

/**
 * Mon Dec 7 2026: the Hawks' six bids of Dec 6 (FODS read that night at 11:39 PM PST), the Lakers' $3,000 on Juan Nunez
 * at 12:08 PM, the five signings at 5:37 PM; the plan at 5:42 PM proposed nothing (the page's stale rows still "leading",
 * Nunez "closing", the wins not on the unit until the next My Team read).
 */
describe("the Dec 7 settlement", () => {
  const H = "Atlanta Hawks";
  const bid = (id: string, at: string, team: string, amount: string, player: string) => msg(id, at, `:money_with_wings: *${team}* bid ${amount} on *${player}* (G-League FA) — high bid until x`);
  const signed = (id: string, player: string, amount: string) => msg(id, "2026-12-08T01:37:10Z", `:pen: *${H}* signed *${player}* to a G-League contract (${amount})`, "rostertransactions");
  const FEED = [
    bid("b1", "2026-12-07T01:33:26.592Z", H, "$2,000", "Kennedy Chandler"),
    bid("b2", "2026-12-07T01:33:26.600Z", H, "$2,000", "Juan Nunez"),
    bid("b3", "2026-12-07T01:33:26.625Z", H, "$2,000", "Trentyn Flowers"),
    bid("b4", "2026-12-07T01:33:26.667Z", H, "$1,000", "Ulrich Chomche"),
    bid("b5", "2026-12-07T01:34:34.855Z", H, "$1,000", "Lachlan Olbrich"),
    bid("b6", "2026-12-07T01:34:34.895Z", H, "$1,000", "Tyler Smith"),
    bid("b7", "2026-12-07T20:08:07.247Z", "Los Angeles Lakers", "$3,000", "Juan Nunez"),
    signed("s1", "Kennedy Chandler", "$2,000"),
    signed("s2", "Trentyn Flowers", "$2,000"),
    signed("s3", "Ulrich Chomche", "$1,000"),
    signed("s4", "Lachlan Olbrich", "$1,000"),
    signed("s5", "Tyler Smith", "$1,000"),
  ];
  const READ_AT = "2026-12-07T07:39:21.409Z";
  const page = (name: string, id: string, high: number, expires: string) => ({ id, name, high, leader: H, mine: true, expires });
  const LIVE = [
    page("Kennedy Chandler", "8b89f3a7-72bd-45f0-9c0c-54dfa431744f", 2_000, "2026-12-08T01:33:26Z"),
    page("Juan Nunez", "b702eb53-ef96-42d7-936b-82ef47ede2b9", 2_000, "2026-12-08T01:33:26Z"),
    page("Trentyn Flowers", "f52c3110-44e1-4e6a-9ca8-31345d4704d4", 2_000, "2026-12-08T01:33:26Z"),
    page("Ulrich Chomche", "7f559d1d-0890-4042-8e28-d909b034f6ee", 1_000, "2026-12-08T01:33:26Z"),
    page("Lachlan Olbrich", "48f3634e-ca20-4d47-9b8a-ed22c50876ce", 1_000, "2026-12-08T01:34:34Z"),
    page("Tyler Smith", "0282e74e-3ee7-46b7-a93d-f2e6c1310ac1", 1_000, "2026-12-08T01:34:34Z"),
  ];
  /** My Team of Dec 6, 11:39 PM PST: 6 of 10 (Ejiofor and Peterson moved down by Kyle; all league-drafted). */
  const DEC6 = roster({
    readAt: "2026-12-07T07:39:18.632Z",
    gLeague: { used: 6, max: 10 },
    players: [
      ...roster().players,
      { id: "906977fc-50a7-471f-aff5-a2787f0103c3", name: "Zuby Ejiofor", tags: ["UP/DOWN ELIG"], unit: "g-league" },
      { id: "5182e738-ccff-47b3-b09d-7d7a8534f836", name: "Darryn Peterson", tags: ["UP/DOWN ELIG"], unit: "g-league" },
    ],
  });
  const LISTS = [c("Kennedy Chandler", 459, { age: 24 }), c("Lachlan Olbrich", 357), c("Tyler Smith", 345, { age: 22 }), c("Adama Bal", 397)];
  const AT = new Date("2026-12-08T01:42:55Z"); // Mon Dec 7, 5:42 PM PST
  const board = (now = AT) => withFodsAuctions(gleagueBoard(gleagueFeed(FEED), now), LIVE, H, { readAt: READ_AT, now });

  it("drops the page's rows for rounds the feed settled or moved on since the read", () => {
    const b = board();
    expect(b.auctions.map((a) => [a.player, a.status, a.high.team, a.high.amount])).toEqual([
      ["Kennedy Chandler", "won", H, 2_000],
      ["Trentyn Flowers", "won", H, 2_000],
      ["Ulrich Chomche", "won", H, 1_000],
      ["Lachlan Olbrich", "won", H, 1_000],
      ["Tyler Smith", "won", H, 1_000],
      ["Juan Nunez", "open", "Los Angeles Lakers", 3_000],
    ]);
    expect(b.auctions.find((a) => a.player === "Juan Nunez")).toMatchObject({ closesAt: "2026-12-08T20:08:07.247Z", fodsId: "b702eb53-ef96-42d7-936b-82ef47ede2b9" });
    expect(b.auctions.find((a) => a.player === "Kennedy Chandler")?.fodsId).toBe("8b89f3a7-72bd-45f0-9c0c-54dfa431744f");
  });

  it("counts the wins on the unit and in the money before My Team is read again", () => {
    const u = gleagueUnitNow(DEC6, board());
    expect(u.gLeague.used).toBe(11);
    expect(u.joined.map((j) => j.player)).toEqual(["Kennedy Chandler", "Trentyn Flowers", "Ulrich Chomche", "Lachlan Olbrich", "Tyler Smith"]);
    expect(u.players.find((p) => p.name === "Ulrich Chomche")).toMatchObject({ unit: "g-league", id: "7f559d1d-0890-4042-8e28-d909b034f6ee", tags: [] });
  });

  it("switches the three best wins to two-way and answers the Lakers on Nunez inside the $5k cap", () => {
    const p = plan({ roster: DEC6, board: board(), candidates: LISTS, now: AT });
    expect(p.twoWays.map((t) => [t.player, t.fodsId])).toEqual([
      ["Kennedy Chandler", "8b89f3a7-72bd-45f0-9c0c-54dfa431744f"],
      ["Lachlan Olbrich", "48f3634e-ca20-4d47-9b8a-ed22c50876ce"],
      ["Tyler Smith", "0282e74e-3ee7-46b7-a93d-f2e6c1310ac1"],
    ]);
    // Nunez is no target on the lists (Kyle chose him himself): his raise still goes in.
    expect(p.bids.map((b) => [b.player, b.amount, b.kind, b.fodsId])).toEqual([["Juan Nunez", 4_000, "raise", "b702eb53-ef96-42d7-936b-82ef47ede2b9"]]);
    // 11 on the unit, 8 after the switches: Kyle's 8 is met, so no new target (Adama Bal) until a spot opens.
    expect(p.spots).toEqual({ used: 11, leading: 0, open: 0, max: 10, switching: 3 });
    expect(p.money).toMatchObject({ spent: 7_000, leading: 0, spendable: 93_000 });
    expect(p.standing.map((s) => [s.player, s.status])).toEqual([
      ["Kennedy Chandler", "won"],
      ["Trentyn Flowers", "won"],
      ["Ulrich Chomche", "won"],
      ["Lachlan Olbrich", "won"],
      ["Tyler Smith", "won"],
      ["Juan Nunez", "outbid"],
    ]);
    expect(gleaguePlanPush(p)?.body).toMatch(/11 of 10 spots \(8 after the two-way switches\)/);
  });

  it("an hour later, with the three switches waiting on Kyle, proposes no fourth and keeps the raise's spot", () => {
    const waiting = new Set(["Kennedy Chandler", "Lachlan Olbrich", "Tyler Smith"].map(nameKey));
    const p = plan({ roster: DEC6, board: board(new Date("2026-12-08T02:42:55Z")), candidates: LISTS, now: new Date("2026-12-08T02:42:55Z"), pending: waiting, pendingTwoWays: waiting });
    expect(p.twoWays).toEqual([]);
    expect(p.spots).toMatchObject({ used: 11, switching: 3, open: 0 });
    expect(p.bids.map((b) => [b.player, b.amount])).toEqual([["Juan Nunez", 4_000]]);
  });

  it("lets Nunez go past the cap, and never raises for a player Kyle ruled out", () => {
    const over = [...FEED, bid("b8", "2026-12-08T01:50:00Z", "Los Angeles Lakers", "$5,000", "Juan Nunez")];
    const b = withFodsAuctions(gleagueBoard(gleagueFeed(over), AT), LIVE, H, { readAt: READ_AT, now: AT });
    const p = plan({ roster: DEC6, board: b, candidates: LISTS, now: AT });
    expect(p.bids).toEqual([]);
    expect(p.standing.find((s) => s.player === "Juan Nunez")?.note).toMatch(/over the \$5,000 cap/);
    const out = plan({ roster: DEC6, board: board(), candidates: LISTS, now: AT, policy: { ...DEFAULT_GLEAGUE_POLICY, exclude: ["Juan Nunez"] } });
    expect(out.standing.find((s) => s.player === "Juan Nunez")?.note).toBe("let go: ruled out by Kyle");
  });

  it("without the read time, keeps the old reading (the page over the feed)", () => {
    const b = withFodsAuctions(gleagueBoard(gleagueFeed(FEED.slice(0, 6)), AT), LIVE.slice(0, 1));
    expect(b.auctions.find((a) => a.player === "Kennedy Chandler")).toMatchObject({ status: "open", fodsId: "8b89f3a7-72bd-45f0-9c0c-54dfa431744f" });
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

describe("swaps (Kyle, Dec 7: \"if you find better players and win the bid auto drop the worst player\", never a rookie deal)", () => {
  const H = "Atlanta Hawks";
  const POLICY = { ...DEFAULT_GLEAGUE_POLICY, fillTo: 10, twoWays: 0, openingBid: 2_000, raiseStep: 2_000, maxBid: 15_000, autoSwap: true };
  /** My Team after Chomche's drop (Dec 7, 6:45 PM PST): 10 of 10, six league-drafted, four bid signings. */
  const FULL = roster({
    readAt: "2026-12-08T07:40:00.000Z",
    gLeague: { used: 10, max: 10 },
    budget: 93_000,
    players: [
      ...roster().players,
      { id: "906977fc-50a7-471f-aff5-a2787f0103c3", name: "Zuby Ejiofor", tags: ["UP/DOWN ELIG"], unit: "g-league" },
      { id: "5182e738-ccff-47b3-b09d-7d7a8534f836", name: "Darryn Peterson", tags: ["UP/DOWN ELIG"], unit: "g-league" },
      { id: "8b89f3a7-72bd-45f0-9c0c-54dfa431744f", name: "Kennedy Chandler", tags: [], salaried: false, unit: "g-league" },
      { id: "f52c3110-44e1-4e6a-9ca8-31345d4704d4", name: "Trentyn Flowers", tags: [], salaried: false, unit: "g-league" },
      { id: "48f3634e-ca20-4d47-9b8a-ed22c50876ce", name: "Lachlan Olbrich", tags: [], salaried: false, unit: "g-league" },
      { id: "0282e74e-3ee7-46b7-a93d-f2e6c1310ac1", name: "Tyler Smith", tags: [], salaried: false, unit: "g-league" },
    ],
  });
  // Scores (value × youth): Chandler 482, T. Smith 397, Olbrich 393, Flowers 360 (the weakest); Ishchenko lowest of all.
  const KNOWN = new Map(
    (
      [
        ["Kennedy Chandler", 459, 24],
        ["Lachlan Olbrich", 357, 23],
        ["Tyler Smith", 345, 22],
        ["Trentyn Flowers", 300, 21],
        ["Juan Nunez", 280, 22],
        ["Vsevolod Ishchenko", 50, 24],
      ] as const
    ).map(([n, value, age]) => [nameKey(n), { value, age }]),
  );
  const AT = new Date("2026-12-08T17:00:00Z"); // Tue Dec 8, 9 AM PST
  const TARGETS = [c("Adama Bal", 397, { fodsId: "bal" }), c("Nearly Enough", 350, { fodsId: "ne" })];

  it("with the unit full, bids only on a player 10% better than the weakest signing, and names who would go", () => {
    const p = plan({ roster: FULL, candidates: TARGETS, policy: POLICY, now: AT, knownValues: KNOWN });
    expect(p.bids.map((b) => [b.player, b.kind, b.amount, b.swapFor])).toEqual([["Adama Bal", "open", 2_000, "Trentyn Flowers"]]);
    expect(p.bids[0]?.why).toMatch(/if he is won, Trentyn Flowers \(the weakest signing/);
    expect(p.drops).toBeUndefined();
  });

  it("a swap bid waiting on Kyle holds its swap and its money: the next hour plans none against the same signing", () => {
    // Dec 8 2026: Bal (7:42 AM), then Lawal, Aidoo and KJ Simpson an hour apart, each "for" Flowers.
    const lists = [...TARGETS, c("Tobi Lawal", 327, { age: 24, fodsId: "lawal" }), c("KJ Simpson", 263, { age: 24, fodsId: "kj" })];
    const p = plan({ roster: FULL, candidates: lists, policy: POLICY, now: AT, knownValues: KNOWN, pending: new Set([nameKey("Adama Bal")]), pendingBids: new Map([[nameKey("Adama Bal"), 2_000]]) });
    // Against the next weakest (Olbrich, 393): nobody clears 10%.
    expect(p.bids).toEqual([]);
    expect(p.spots).toMatchObject({ used: 10, open: 0, waiting: 1 });
    expect(p.money).toMatchObject({ spendable: 91_000, waiting: 2_000 });
  });

  it("bids waiting on Kyle hold open spots and count toward the open bids", () => {
    const p = plan({ candidates: [c("Adama Bal", 397), c("Tobi Lawal", 327)], pendingBids: new Map([["x", 1_000], ["y", 1_000], ["z", 1_000]]) });
    expect(p.bids).toEqual([]);
    expect(p.spots).toMatchObject({ used: 4, open: 1, waiting: 3 });
  });

  it("without autoSwap a full unit gets no bid", () => {
    expect(plan({ roster: FULL, candidates: TARGETS, policy: { ...POLICY, autoSwap: false }, now: AT, knownValues: KNOWN }).bids).toEqual([]);
  });

  const WON = gleagueFeed([
    msg("n1", "2026-12-08T02:42:00Z", `:money_with_wings: *${H}* bid $4,000 on *Juan Nunez* (G-League FA) — high bid until x`),
    msg("n2", "2026-12-09T02:45:00Z", `:pen: *${H}* signed *Juan Nunez* to a G-League contract ($4,000)`, "rostertransactions"),
  ]);
  const AFTER = new Date("2026-12-09T03:42:00Z"); // Tue Dec 8, 7:42 PM PST

  it("after a win takes the unit to 11, drops the weakest bid signing by itself: never the one just won, never a rookie deal", () => {
    const p = plan({ roster: FULL, board: gleagueBoard(WON, AFTER), candidates: TARGETS, policy: POLICY, now: AFTER, knownValues: KNOWN });
    expect(p.drops?.map((d) => [d.player, d.fodsId])).toEqual([["Trentyn Flowers", "f52c3110-44e1-4e6a-9ca8-31345d4704d4"]]);
    expect(p.spots).toMatchObject({ used: 11, max: 10 });
    const push = gleaguePlanPush(p);
    expect(push?.title).toMatch(/dropping Trentyn Flowers/);
    expect(push?.body).toMatch(/goes to FODS by itself/);
  });

  it("counts a win off the budget only when it came after the budget's own read (audit BUG-009)", () => {
    const spent = (roster: GleagueRoster) => plan({ roster, board: gleagueBoard(WON, AFTER), candidates: TARGETS, policy: POLICY, now: AFTER, knownValues: KNOWN }).money.spent;
    // Budget read with My Team (Dec 7 night), Nunez won after: his $4,000 comes off.
    expect(spent(FULL)).toBe(11_000);
    // FODS's G-League page read after the win (My Team's read failed that night): the page's budget has him already.
    expect(spent({ ...FULL, budgetReadAt: "2026-12-09T03:00:00.000Z" })).toBe(7_000);
    // My Team read after the win (he is on it), the page before it: the page's budget does not have him yet.
    const onMyTeam = { ...FULL, readAt: "2026-12-09T03:30:00.000Z", gLeague: { used: 11, max: 10 }, players: [...FULL.players, { id: "nunez", name: "Juan Nunez", tags: [], salaried: false, unit: "g-league" as const }] };
    expect(spent({ ...onMyTeam, budgetReadAt: "2026-12-08T07:40:00.000Z" })).toBe(11_000);
    expect(spent(onMyTeam)).toBe(7_000);
  });

  it("a drop on its way is never followed by a second one", () => {
    const p = plan({ roster: FULL, board: gleagueBoard(WON, AFTER), candidates: TARGETS, policy: POLICY, now: AFTER, knownValues: KNOWN, dropping: new Set([nameKey("Trentyn Flowers")]) });
    expect(p.drops).toBeUndefined();
    expect(p.spots).toMatchObject({ used: 10, max: 10 });
    // The next swap bid weighs against the next weakest (Olbrich, 393): Bal (437) still clears 10%.
    expect(p.bids.map((b) => [b.player, b.swapFor])).toEqual([["Adama Bal", "Lachlan Olbrich"]]);
  });

  it("after a failed drop, drops nobody else and bids no swap until My Team is read again, then tries the weakest again (audit D-03)", () => {
    // Flowers's drop failed after My Team's read: his failed row puts him in the pending set.
    const failedAt = new Date(AFTER.getTime() - 30 * 60_000).toISOString();
    const held = plan({ roster: FULL, board: gleagueBoard(WON, AFTER), candidates: TARGETS, policy: POLICY, now: AFTER, knownValues: KNOWN, pending: new Set([nameKey("Trentyn Flowers")]), dropFailed: new Map([[nameKey("Trentyn Flowers"), failedAt]]) });
    expect(held.drops).toBeUndefined();
    expect(held.bids).toEqual([]);
    expect(held.spots).toMatchObject({ used: 11, max: 10 });
    expect(held.notes.join(" ")).toMatch(/The drop of Trentyn Flowers did not go through: no G-League drop goes by itself/);
    expect(gleaguePlanPush(held)).toBeUndefined();
    // Without the failure known, the pending set alone used to hand the drop to the second weakest (Olbrich).
    const before = plan({ roster: FULL, board: gleagueBoard(WON, AFTER), candidates: TARGETS, policy: POLICY, now: AFTER, knownValues: KNOWN, pending: new Set([nameKey("Trentyn Flowers")]) });
    expect(before.drops?.map((d) => d.player)).toEqual(["Lachlan Olbrich"]);
    // My Team read again after the failure, Flowers still on it: he is still the weakest, and the one tried again.
    const reread = { ...FULL, readAt: new Date(AFTER.getTime() - 10 * 60_000).toISOString(), gLeague: { used: 11, max: 10 }, players: [...FULL.players, { id: "nunez", name: "Juan Nunez", tags: [], salaried: false, unit: "g-league" as const }] };
    // (Nunez, on My Team now, is valued over Flowers here so that Flowers stays the weakest bid signing.)
    const known = new Map([...KNOWN, [nameKey("Juan Nunez"), { value: 400, age: 22 }]]);
    const again = plan({ roster: reread, board: gleagueBoard(WON, AFTER), candidates: TARGETS, policy: POLICY, now: AFTER, knownValues: known, pending: new Set([nameKey("Trentyn Flowers")]), dropFailed: new Map([[nameKey("Trentyn Flowers"), failedAt]]) });
    expect(again.drops?.map((d) => d.player)).toEqual(["Trentyn Flowers"]);
  });

  it("never drops or switches a player whose tags My Team's read does not carry (audit X-03: the cap table's stand-in)", () => {
    // The cap table tags the league-drafted rookies "GL"; with no full My Team read on record they carry no tags.
    const standIn = { ...FULL, players: FULL.players.map((p) => (p.tags.includes("UP/DOWN ELIG") ? { ...p, tags: ["GL"], tagsKnown: false as const } : p)) };
    const p = plan({ roster: standIn, board: gleagueBoard(WON, AFTER), candidates: TARGETS, policy: POLICY, now: AFTER, knownValues: KNOWN });
    expect(p.drops?.map((d) => d.player)).toEqual(["Trentyn Flowers"]);
    expect(p.notes.join(" ")).toMatch(/My Team was last read from the cap table, which does not show a rookie deal: Noa Essengue, Narcisse Ngoy, Malique Lewis, Vsevolod Ishchenko, Zuby Ejiofor, Darryn Peterson are never dropped or switched/);
    expect(p.notes.join(" ")).not.toMatch(/Swaps wait for a value/);
    // Read as tags, "GL" once made the rookies bid signings (the plan waited on their values with a note that was not
    // true). Since audit BUG-040 a contract not known to be salary-free is never in the pool, tags or not.
    const asTags = { ...standIn, players: standIn.players.map(({ tagsKnown: _k, ...rest }) => rest) };
    const asTagsPlan = plan({ roster: asTags, board: gleagueBoard(WON, AFTER), candidates: TARGETS, policy: POLICY, now: AFTER, knownValues: KNOWN });
    expect(asTagsPlan.notes.join(" ")).not.toMatch(/Swaps wait for a value on Noa Essengue/);
    expect(asTagsPlan.drops?.map((d) => d.player)).toEqual(["Trentyn Flowers"]);
    // No two-way switch either, with two-way slots allowed.
    const tw = plan({ roster: { ...standIn, gLeague: { used: 10, max: 10 } }, candidates: [], policy: { ...POLICY, twoWays: 3 }, now: AT, knownValues: KNOWN });
    expect(tw.twoWays.map((t) => t.player)).toEqual(["Kennedy Chandler", "Lachlan Olbrich", "Tyler Smith"]);
  });

  it("never drops a rookie deal past its UP/DOWN window, a contract of unknown salary or an untouchable name (audit BUG-040)", () => {
    // Flowers as a drafted rookie whose 2-year window ended: FODS shows no badge, his contract still carries a salary.
    const pastWindow = { ...FULL, players: FULL.players.map((p) => (p.name === "Trentyn Flowers" ? { ...p, salaried: true } : p)) };
    const r = plan({ roster: pastWindow, board: gleagueBoard(WON, AFTER), candidates: TARGETS, policy: POLICY, now: AFTER, knownValues: KNOWN });
    expect(r.drops?.map((d) => d.player)).toEqual(["Lachlan Olbrich"]);
    // A read that shows no contract years cannot rule a rookie deal out.
    const unknown = { ...FULL, players: FULL.players.map((p) => (p.name === "Trentyn Flowers" ? (({ salaried: _s, ...rest }) => rest)(p) : p)) };
    expect(plan({ roster: unknown, board: gleagueBoard(WON, AFTER), candidates: TARGETS, policy: POLICY, now: AFTER, knownValues: KNOWN }).drops?.map((d) => d.player)).toEqual(["Lachlan Olbrich"]);
    // The autopilot's untouchable list (leagues/autopilot.json) holds too.
    const held = plan({ roster: pastWindow, board: gleagueBoard(WON, AFTER), candidates: TARGETS, policy: POLICY, now: AFTER, knownValues: KNOWN, untouchable: ["Lachlan Olbrich"] });
    expect(held.drops?.map((d) => d.player)).toEqual(["Tyler Smith"]);
    expect(neverDropped({ name: "Trentyn Flowers", tags: [], salaried: true })).toBe(true);
    expect(neverDropped({ name: "Zuby Ejiofor", tags: [] }, ["Zuby Ejiofor"])).toBe(true);
    expect(neverDropped({ name: "Trentyn Flowers", tags: [], salaried: false })).toBe(false);
  });

  it("waits for a value on every signing before it drops or swaps anyone", () => {
    const known = new Map(KNOWN);
    known.delete(nameKey("Trentyn Flowers"));
    const p = plan({ roster: FULL, board: gleagueBoard(WON, AFTER), candidates: TARGETS, policy: POLICY, now: AFTER, knownValues: known });
    expect(p.drops).toBeUndefined();
    expect(p.bids).toEqual([]);
    expect(p.notes.join(" ")).toMatch(/Swaps wait for a value on Trentyn Flowers/);
    expect(p.notes.join(" ")).toMatch(/11 of 10 and 1 more drop cannot be chosen by itself/);
  });
});

describe("a round that closed with no signing posted, then a new round for the same player (audit B-11)", () => {
  const H = "Atlanta Hawks";
  const bid = (id: string, team: string, amount: number, at: string) => ({ kind: "bid" as const, id, team, player: "Stale Round", amount, at, closesAt: new Date(Date.parse(at) + 24 * 3_600_000).toISOString() });
  // Hawks $2,000, Lakers $4,000 an hour later, nothing posted; the Celtics open a new round 40 hours after that.
  const events = [bid("1", H, 2_000, "2026-12-04T10:00:00Z"), bid("2", "Los Angeles Lakers", 4_000, "2026-12-04T11:00:00Z"), bid("3", "Boston Celtics", 2_000, "2026-12-06T03:00:00Z")];
  const at = new Date("2026-12-06T04:00:00Z");

  it("the first round is over and the new one is its own auction, which the Hawks are not in", () => {
    const b = gleagueBoard(events, at);
    expect(b.auctions.map((a) => [a.high.team, a.status, a.hawksIn, a.superseded ?? false])).toEqual([
      ["Los Angeles Lakers", "closing", true, true],
      ["Boston Celtics", "open", false, false],
    ]);
  });

  it("no raise rides on the stale round, with the feed alone or with FODS's page laid over", () => {
    const feed = gleagueBoard(events, at);
    const paged = withFodsAuctions(feed, [{ id: "p1", name: "Stale Round", high: 2_000, leader: "Boston Celtics", expires: "2026-12-07T03:00:00Z" }], H, { readAt: "2026-12-06T03:30:00Z", now: at });
    // The page's row is the new round's, never the old one's.
    expect(paged.auctions.map((a) => [a.high.team, a.status, a.hawksIn, a.fodsId])).toEqual([
      ["Los Angeles Lakers", "closing", true, undefined],
      ["Boston Celtics", "open", false, "p1"],
    ]);
    for (const board of [feed, paged]) {
      const p = plan({ board, now: at });
      expect(p.bids.filter((x) => x.kind === "raise")).toEqual([]);
      expect(p.standing.filter((x) => x.player === "Stale Round")).toEqual([]);
    }
  });

  it("a stale round the Hawks led holds no money and no spot once a new round began", () => {
    const led = [bid("1", H, 6_000, "2026-12-04T10:00:00Z"), bid("3", "Boston Celtics", 2_000, "2026-12-06T03:00:00Z")];
    const p = plan({ board: gleagueBoard(led, at), now: at });
    expect(p.money.leading).toBe(0);
    expect(p.spots.leading).toBe(0);
  });

  it("never answers an open auction whose clock has passed, and never twice for one player", () => {
    const b = gleagueBoard([bid("1", H, 2_000, "2026-12-05T10:00:00Z"), bid("2", "Los Angeles Lakers", 4_000, "2026-12-05T11:00:00Z")], new Date("2026-12-05T12:00:00Z"));
    // The board was built an hour into the window; the plan is made after it closed.
    expect(b.auctions[0]?.status).toBe("open");
    expect(plan({ board: b, now: new Date("2026-12-06T12:00:00Z") }).bids).toEqual([]);
    const twice = { ...b, auctions: [b.auctions[0]!, { ...b.auctions[0]! }] };
    expect(plan({ board: twice, now: new Date("2026-12-05T12:00:00Z") }).bids.filter((x) => x.kind === "raise")).toHaveLength(1);
  });
});
