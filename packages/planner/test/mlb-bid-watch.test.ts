/**
 * The rival bid watch (`mlb/bid-watch.ts`; Kyle, Dec 16 2026: "lets do all of them. take your time and build them
 * correct"; his card "Up to 20% past, vs Jacksonville"; docs/BASEBALL-BID-WATCH.md): the auctions from FODS's pending
 * bids and the league's bid history (this offseason's rows only), AAA's clock, the morning's read with the newest pages
 * laid over it, where each target stands with what beating the high bid takes, Kyle's stretch only against a competing
 * division rival, each team's money after its leading bids, what is new, when a pass is due and the push.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type BidWatchConfig, type LeagueBid, type PendingAuction, auctionsOf, bidWatchPush, endGameBooking, offseasonBids, overlayMarket, pacificInstant, parseBidWatchConfig, passDue, readClock, stretchCap, stretchRivals, valuePerPar, watchBids } from "../src/mlb/bid-watch";
import type { BaseballRosterPage, BaseballRosterPlayer, ContractCell } from "../src/mlb/desk";
import type { OffseasonMovesPlan } from "../src/mlb/offseason-moves";
import { parseRivalsConfig } from "../src/mlb/rivals";
import type { MlbValue, MlbValuesFile } from "../src/mlb/strength";

const json = (path: string) => JSON.parse(readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8")) as unknown;
const config: BidWatchConfig = parseBidWatchConfig(json("leagues/baseball/bid-watch.json"), parseRivalsConfig(json("leagues/baseball/rivals.json"), json("leagues/baseball/desk.json")));
const fixturePlan = json("fixtures/baseball/offseason-moves-2026-12-11.json") as OffseasonMovesPlan;

const ME = "Gwinnett Stripers";
const JAX = "Jacksonville Jumbo Shrimp";
const DUR = "Durham Bulls";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SS = id(1);
const SP = id(2);
const CORNER = id(3);
const OF = id(4);

const REPL = { C: 1.7, "1B": 1.8, "2B": 1.9, SS: 1.9, "3B": 2.0, OF: 2.0, UT: 2.0, SP: 8.3, RP: 1.9 };
const H = (name: string, elig: string[], par: number, valueM?: number): MlbValue => ({ name, elig: [...elig, "UT"], hit: [par + 100 * 2.0, 100], ...(valueM !== undefined ? { valueM } : {}) });
const P = (name: string, role: "SP" | "RP", par: number, valueM?: number): MlbValue => ({ name, elig: [role], pitchPar: par, ...(valueM !== undefined ? { valueM } : {}) });
const values: MlbValuesFile = {
  season: 2027,
  modelDate: "2026-12-17",
  model: "test",
  sources: {},
  replacement: REPL,
  players: {
    "g-1": H("Gee Short", ["SS"], 60, 10),
    "j-1": H("Jay Slugger", ["1B"], 150, 30),
    "j-2": P("Jay Arm", "SP", 90, 18),
    [SS]: H("Free Shortstop", ["SS"], 90, 18),
    [SP]: P("Free Starter", "SP", 100, 20),
    [CORNER]: H("Free Corner", ["3B"], 50, 9),
    [OF]: H("Free Outfielder", ["OF"], 40, 8),
  },
};
const player = (pid: string, name: string, contract: Record<string, ContractCell>): BaseballRosterPlayer => ({ id: pid, name, milb: false, positions: [], status: "active", statusText: "active", section: "active", contract });
const team = (name: string, players: BaseballRosterPlayer[], payroll: number): BaseballRosterPage => ({
  team: name,
  teamId: `${name}-id`,
  counts: { "40-Man": { n: 30, max: 40 } },
  financials: { "Total Payroll": { "2027": payroll } },
  years: ["2027"],
  players,
  deadCap: [],
  sections: [],
});
const rosters = {
  readAt: "2026-12-13T16:43:00.000Z",
  teams: [
    team(ME, [player("g-1", "Gee Short", { "2027": 5_000_000 })], 202_000_000),
    team(JAX, [player("j-1", "Jay Slugger", { "2027": 20_000_000 }), player("j-2", "Jay Arm", { "2027": 15_000_000 })], 200_000_000),
    team(DUR, [], 150_000_000),
  ],
};

/** Gwinnett's plan: two primaries, a backup (the Dec 11 plan file's shape with these targets). */
const plan: OffseasonMovesPlan = {
  ...fixturePlan,
  bids: [
    { player: "Free Shortstop", fodsId: SS, role: "primary", open: "now", years: 2, aav: 12_000_000, walkAwayAav: 13_000_000 },
    { player: "Free Starter", fodsId: SP, role: "primary", open: "now", years: 3, aav: 8_500_000, walkAwayAav: 9_000_000 },
    { player: "Free Outfielder", fodsId: OF, role: "backup", open: "answer", years: 2, aav: 5_000_000, walkAwayAav: 5_500_000 },
  ],
};

const bid = (playerId: string, player: string, teamName: string, years: number, aav: number, at: string): LeagueBid => ({ playerId, player, league: "AAA", team: teamName, years, aav, points: Math.round(years * aav * ({ 1: 2, 2: 1.8, 3: 1.6, 4: 1.4, 5: 1.2 } as Record<number, number>)[years]! / 1e4) / 100, at });
const plus48 = (at: string) => new Date(Date.parse(at) + 48 * 3_600_000).toISOString();
const history: LeagueBid[] = [
  // An earlier season's auction on the same page: not a bid now.
  bid(SS, "Free Shortstop", "Round Rock Express", 1, 3_000_000, "2026-02-23T13:59:49.000Z"),
  bid(SS, "Free Shortstop", ME, 2, 12_000_000, "2027-01-01T18:00:00.000Z"),
  bid(SS, "Free Shortstop", JAX, 2, 14_000_000, "2027-01-02T18:00:00.000Z"),
  bid(SP, "Free Starter", DUR, 3, 9_200_000, "2027-01-02T20:00:00.000Z"),
  bid(CORNER, "Free Corner", JAX, 2, 5_000_000, "2027-01-02T21:00:00.000Z"),
];
const pending: PendingAuction[] = [
  { playerId: SS, name: "Free Shortstop", league: "AAA", highBidder: JAX, points: 50.4, years: 2, aav: 14_000_000, endsAt: plus48("2027-01-02T18:00:00.000Z") },
  { playerId: SP, name: "Free Starter", league: "AAA", highBidder: DUR, points: 44.16, years: 3, aav: 9_200_000, endsAt: plus48("2027-01-02T20:00:00.000Z") },
  { playerId: CORNER, name: "Free Corner", league: "AAA", highBidder: JAX, points: 18, years: 2, aav: 5_000_000, endsAt: plus48("2027-01-02T21:00:00.000Z") },
];
const NOW = new Date("2027-01-02T22:00:00Z");
const watch = (over: Partial<Parameters<typeof watchBids>[0]> = {}) => watchBids({ now: NOW, pass: "2027-01-02 12:30", config, plan, read: { readAt: NOW.toISOString(), pending, history, missed: [] }, values, rosters, ...over });

describe("the settings", () => {
  it("are Kyle's card: 20% past the walk-away, only against the competing division rival", () => {
    expect(config.stretch.maxOver).toBe(0.2);
    expect(config.stretch.decided).toMatch(/Up to 20% past, vs Jacksonville/);
    expect(stretchRivals(config)).toEqual([JAX]);
    expect(stretchCap(13_000_000, 0.2)).toBe(15_600_000);
    expect(stretchCap(23_480_000, 0.2)).toBe(28_170_000);
    expect(config.offseasonFrom).toBe("2026-12-12T10:25:00Z");
  });

  it("refuses a stretch past half or a missing slot list", () => {
    const raw = json("leagues/baseball/bid-watch.json") as Record<string, unknown>;
    expect(() => parseBidWatchConfig({ ...raw, stretch: { maxOver: 0.8, denyWeight: 1, decided: "x" } }, config.rivals)).toThrow(/stretch\.maxOver/);
    expect(() => parseBidWatchConfig({ ...raw, passes: undefined }, config.rivals)).toThrow(/passes/);
  });
});

describe("the auctions", () => {
  it("keep this offseason's bids only", () => {
    expect(offseasonBids(history, config.offseasonFrom, "AAA").map((b) => b.team)).toEqual([ME, JAX, DUR, JAX]);
  });

  it("are the pending page's rows with each one's bids, the high from the history's exact row", () => {
    const a = auctionsOf(pending, offseasonBids(history, config.offseasonFrom, "AAA"), "AAA");
    expect(a.map((x) => [x.player, x.high.team, x.high.points, x.bids.length, x.pending])).toEqual([
      ["Free Shortstop", JAX, 50.4, 2, true],
      ["Free Starter", DUR, 44.16, 1, true],
      ["Free Corner", JAX, 18, 1, true],
    ]);
    // Off the pending page: closed (the signing is read the next morning).
    const closed = auctionsOf(pending.slice(1), offseasonBids(history, config.offseasonFrom, "AAA"), "AAA").find((x) => x.player === "Free Shortstop")!;
    expect(closed).toMatchObject({ pending: false, high: { team: JAX, points: 50.4 } });
  });

  it("read AAA's clock: 48 hours from the last bid, one fixed close, or not yet known", () => {
    const a = auctionsOf(pending, offseasonBids(history, config.offseasonFrom, "AAA"), "AAA");
    expect(readClock(a, NOW)).toMatchObject({ kind: "rolling", hours: 48 });
    const fixedEnd = "2027-01-05T07:59:00.000Z";
    expect(readClock(a.map((x) => ({ ...x, endsAt: fixedEnd })), NOW)).toEqual({ kind: "fixed", closeAt: fixedEnd, note: expect.stringMatching(/fixed time \(Mon, Jan 4, 11:59 PM PT\)/) });
    expect(readClock([], NOW)).toMatchObject({ kind: "unknown" });
  });

  it("never calls the clock fixed on one odd auction or mixed evidence, nor on a close already past (audit D-15)", () => {
    const a = auctionsOf(pending, offseasonBids(history, config.offseasonFrom, "AAA"), "AAA");
    // The audit's case: one auction's newest bid is missing from the history, so its end reads 80 hours after its last.
    const odd = a.map((x) => (x.playerId === SP ? { ...x, bids: x.bids.map((b) => ({ ...b, at: "2027-01-01T12:00:00.000Z" })) } : x));
    expect(readClock(odd, NOW)).toMatchObject({ kind: "unknown" });
    // One auction alone far past 48 hours: unknown, no longer "fixed".
    expect(readClock(odd.filter((x) => x.playerId === SP), NOW)).toMatchObject({ kind: "unknown" });
    // Two sharing an end, but one of them 48 hours after its last bid: mixed, unknown.
    const shared = plus48("2027-01-02T21:00:00.000Z");
    expect(readClock(a.filter((x) => x.playerId !== SS).map((x) => ({ ...x, endsAt: shared })), NOW)).toMatchObject({ kind: "unknown" });
    // A fixed close that has passed: no live auction, unknown.
    const fixedEnd = "2027-01-05T07:59:00.000Z";
    expect(readClock(a.map((x) => ({ ...x, endsAt: fixedEnd })), new Date("2027-01-05T08:30:00Z"))).toMatchObject({ kind: "unknown" });
  });

  it("lay the newest pages over the morning's read, keep a signing, and mark a closed auction ended", () => {
    const ssEnd = plus48("2027-01-02T18:00:00.000Z");
    const morning = [
      { player: "Free Shortstop", found: true, fodsId: SS, high: { team: ME, points: 43.2 }, endsAt: ssEnd },
      { player: "Free Starter", found: true, fodsId: SP },
      { player: "Free Outfielder", found: true, fodsId: OF, fantasyTeam: DUR },
    ];
    const a = auctionsOf(pending.slice(1), offseasonBids(history, config.offseasonFrom, "AAA"), "AAA");
    const m = overlayMarket(morning, plan, a, new Date(Date.parse(ssEnd) + 60_000));
    expect(m.find((x) => x.player === "Free Shortstop")).toMatchObject({ high: { team: JAX, points: 50.4, years: 2, aav: 14_000_000 }, ended: true });
    expect(m.find((x) => x.player === "Free Starter")).toMatchObject({ high: { team: DUR, points: 44.16 }, endsAt: plus48("2027-01-02T20:00:00.000Z") });
    expect(m.find((x) => x.player === "Free Starter")!.ended).toBeUndefined();
    expect(m.find((x) => x.player === "Free Outfielder")).toEqual(morning[2]);
  });

  it("never takes an auction as closed only because he is gone from the pending page (audit X-09)", () => {
    const ssEnd = plus48("2027-01-02T18:00:00.000Z");
    const bids = offseasonBids(history, config.offseasonFrom, "AAA");
    // The pending page read empty (FODS changed its table, or a bad read) while his auction has a day to go.
    const none = auctionsOf([], bids, "AAA");
    const before = new Date(Date.parse(ssEnd) - 24 * 3_600_000);
    const known = overlayMarket([{ player: "Free Shortstop", found: true, fodsId: SS, endsAt: ssEnd }], plan, none, before);
    expect(known.find((x) => x.player === "Free Shortstop")).toMatchObject({ high: { team: JAX, points: 50.4 }, endsAt: ssEnd });
    expect(known.find((x) => x.player === "Free Shortstop")!.ended).toBeUndefined();
    // No end FODS ever showed for him: he stays open, with the history's high bid.
    const unknown = overlayMarket([{ player: "Free Shortstop", found: true, fodsId: SS }], plan, none, new Date(Date.parse(ssEnd) + 86_400_000));
    expect(unknown.find((x) => x.player === "Free Shortstop")!.ended).toBeUndefined();
    // Past the end he showed: closed.
    expect(overlayMarket([{ player: "Free Shortstop", found: true, fodsId: SS, endsAt: ssEnd }], plan, none, new Date(Date.parse(ssEnd) + 1)).find((x) => x.player === "Free Shortstop")).toMatchObject({ ended: true });
  });
});

describe("watchBids", () => {
  it("prices the model's point above replacement from its own values", () => {
    const perPar = valuePerPar(values)!;
    expect(perPar).toBeGreaterThan(150_000);
    expect(perPar).toBeLessThan(250_000);
  });

  it("says where each target stands and what beating the high bid takes", () => {
    const w = watch();
    const ss = w.targets.find((t) => t.player === "Free Shortstop")!;
    expect(ss).toMatchObject({ state: "rival high", high: { team: JAX, points: 50.4 }, rival: { team: JAX, division: true, direction: "compete" } });
    // A point over 50.40 at 2 years is $14.28M: past the $13.00M walk-away, inside Kyle's 20% against Jacksonville ($15.60M).
    expect(ss.answer).toEqual({ points: 51.4, aav: 14_280_000, within: "stretch" });
    expect(ss.stretch).toMatchObject({ rival: JAX, capAav: 15_600_000 });
    expect(ss.stretch!.aav).toBeLessThanOrEqual(15_600_000);
    expect(ss.stretch!.aav).toBeGreaterThanOrEqual(14_280_000);
    expect(ss.stretch!.gain).toBeGreaterThan(20);
    expect(w.stretch.freeshortstop).toMatchObject({ rival: JAX, aav: ss.stretch!.aav });
    // Durham is not in the division: no stretch, and past the walk-away means let go.
    const sp = w.targets.find((t) => t.player === "Free Starter")!;
    expect(sp.answer).toEqual({ points: 45.16, aav: 9_410_000, within: "past" });
    expect(sp.stretch).toBeUndefined();
    expect(w.targets.find((t) => t.player === "Free Outfielder")!.state).toBe("no bids");
  });

  it("closes a target only when the pending page read, he left it and the end it showed has passed (audit X-09)", () => {
    const ssEnd = plus48("2027-01-02T18:00:00.000Z");
    const gone = pending.slice(1);
    const previous = { seen: [], clock: { kind: "rolling" as const, hours: 48, note: "" }, builtAt: "2027-01-02T17:30:00.000Z", live: [{ player: "Free Shortstop", endsAt: ssEnd, high: JAX, mine: false }] };
    const state = (o: { pending?: PendingAuction[]; now: Date; prev?: typeof previous }) => watchBids({ now: o.now, pass: "p", config, plan, read: { readAt: o.now.toISOString(), ...(o.pending ? { pending: o.pending } : {}), history, missed: [] }, values, rosters, ...(o.prev ? { previous: o.prev } : {}) }).targets.find((t) => t.player === "Free Shortstop")!;
    // Gone from a page that read, a day before the end he showed: still Jacksonville's high bid, with the answer priced.
    expect(state({ pending: gone, now: NOW, prev: previous })).toMatchObject({ state: "rival high", endsAt: ssEnd, answer: { points: 51.4 } });
    // The pending page did not read: never closed, whatever the clock says.
    expect(state({ now: new Date(Date.parse(ssEnd) + 60_000), prev: previous }).state).toBe("rival high");
    // No end ever shown for him: not closed on the page's word alone.
    expect(state({ pending: gone, now: NOW }).state).toBe("rival high");
    // Past the end he showed, gone from a page that read: closed.
    expect(state({ pending: gone, now: new Date(Date.parse(ssEnd) + 60_000), prev: previous }).state).toBe("closed");
  });

  it("never stretches past the race value: a player worth little to Jacksonville gets little past the walk-away", () => {
    // About 2 points above a replacement shortstop: worth about $0.25M a year to keep from Jacksonville.
    const cheap = { ...values, players: { ...values.players, [SS]: H("Free Shortstop", ["SS"], -8, 18) } };
    const ss = watch({ values: cheap }).targets.find((t) => t.player === "Free Shortstop")!;
    expect(ss.stretch === undefined || ss.stretch.aav < 13_400_000).toBe(true);
    expect(ss.answer!.within).toBe("past");
  });

  it("lists each team's bids and its money after its leading bids", () => {
    const w = watch();
    expect(w.teams.map((t) => [t.team, t.division, t.bids, t.leads.map((l) => l.player)])).toEqual([
      [JAX, true, 2, ["Free Shortstop", "Free Corner"]],
      [DUR, false, 1, ["Free Starter"]],
    ]);
    const jax = w.teams[0]!;
    expect(jax.leadingAav).toBe(19_000_000);
    expect(jax.roomLeft).toBe(jax.room! - 19_000_000);
  });

  it("says what matters: a rival on a target, a competing rival's lead on a player worth it, the clock", () => {
    const w = watch();
    expect(w.matters[0]).toMatch(/^Jacksonville Jumbo Shrimp \(NL East\) bid on Free Shortstop \(your primary\): 50\.40 points, 2y \$14\.00M, .* PT\. Beating it takes 2y \$14\.28M, past your walk-away \$13\.00M but inside the \$\d+\.\d\dM you allowed against Jacksonville Jumbo Shrimp\. He adds about \d+ points to Jacksonville Jumbo Shrimp\.$/);
    expect(w.matters[1]).toMatch(/^Durham Bulls bid on Free Starter \(your primary\): 44\.16 points.* past your walk-away \$9\.00M: let go\. He adds about 100 points to Durham Bulls\.$/);
    expect(w.matters.some((m) => /^Jacksonville Jumbo Shrimp leads the bidding on Free Corner \(not in your plan\)/.test(m))).toBe(true);
    expect(w.matters.at(-1)).toMatch(/^AAA's clock: each auction ends 48 hours after its last bid/);
    expect(w.live.map((l) => [l.player, l.high, l.mine])).toEqual([
      ["Free Shortstop", JAX, false],
      ["Free Starter", DUR, false],
    ]);
    expect(w.sections.map((s) => s.title)).toEqual(["Your targets", "Live auctions in AAA", "Who is bidding", "Bids this offseason", "The market"]);
  });

  it("tells only what is new since the last read", () => {
    const first = watch();
    const again = watch({ previous: { seen: first.seen, clock: first.clock, builtAt: first.builtAt } });
    expect(again.fresh).toEqual([]);
    expect(again.matters).toEqual([]);
    const later = [...history, bid(SP, "Free Starter", JAX, 3, 9_400_000, "2027-01-02T23:00:00.000Z")];
    const third = watch({ read: { readAt: NOW.toISOString(), pending: pending.map((p) => (p.playerId === SP ? { ...p, highBidder: JAX, points: 45.12, aav: 9_400_000 } : p)), history: later, missed: [] }, previous: { seen: first.seen, clock: first.clock, builtAt: first.builtAt } });
    expect(third.fresh.map((b) => [b.team, b.player])).toEqual([[JAX, "Free Starter"]]);
    expect(third.matters).toHaveLength(1);
    expect(third.matters[0]).toMatch(/^Jacksonville Jumbo Shrimp \(NL East\) bid on Free Starter/);
  });

  it("reads a fixed close for the planner's last call", () => {
    const fixedEnd = "2027-01-05T07:59:00.000Z";
    const w = watch({ read: { readAt: NOW.toISOString(), pending: pending.map((p) => ({ ...p, endsAt: fixedEnd })), history, missed: [] } });
    expect(w.clock.kind).toBe("fixed");
    expect(w.closeAt).toBe(fixedEnd);
    expect(w.matters.at(-1)).toMatch(/Your "answer" targets nobody has bid on open 36 hours before it\./);
  });

  it("names a target Kyle has bid on as live when he holds the high bid", () => {
    const mine = pending.map((p) => (p.playerId === SS ? { ...p, highBidder: ME, points: 52.2, aav: 14_500_000 } : p));
    const w = watch({ read: { readAt: NOW.toISOString(), pending: mine, history: [...history, bid(SS, "Free Shortstop", ME, 2, 14_500_000, "2027-01-02T21:30:00.000Z")], missed: [] } });
    expect(w.targets.find((t) => t.player === "Free Shortstop")).toMatchObject({ state: "yours" });
    expect(w.live.find((l) => l.player === "Free Shortstop")).toMatchObject({ mine: true });
  });
});

describe("when a pass runs", () => {
  const settings = { passes: config.passes };
  const day = "2027-01-02";
  const monthStart = pacificInstant("2027-01-01", "00:00");
  const at = (hhmm: string) => pacificInstant(day, hhmm);

  it("reads Pacific clock times in winter and summer", () => {
    expect(pacificInstant("2027-01-02", "12:30").toISOString()).toBe("2027-01-02T20:30:00.000Z");
    expect(pacificInstant("2027-07-02", "12:30").toISOString()).toBe("2027-07-02T19:30:00.000Z");
  });

  it("only after the morning, only while something is live, at the newest slot not run, inside the caps", () => {
    const base = { live: true, morningDone: true, history: { passes: [] as Array<{ key: string; at: Date }> }, monthStart };
    expect(passDue(at("12:00"), day, settings, base)).toEqual({ skip: "no slot yet today" });
    expect(passDue(at("12:45"), day, settings, base)).toEqual({ slot: "12:30" });
    expect(passDue(at("12:45"), day, settings, { ...base, morningDone: false })).toEqual({ skip: "the morning's read comes first" });
    expect(passDue(at("12:45"), day, settings, { ...base, live: false })).toMatchObject({ skip: expect.stringMatching(/no live auction/) });
    const ran = { ...base, history: { passes: [{ key: `${day} 12:30`, at: at("12:31") }] } };
    expect(passDue(at("13:00"), day, settings, ran)).toEqual({ skip: "the 12:30 pass ran" });
    expect(passDue(at("16:45"), day, settings, ran)).toEqual({ slot: "16:30" });
    // A booked end-game pass a moment ago: the slot waits for the gap.
    const recent = { ...base, history: { passes: [{ key: `${day} end x`, at: at("16:00") }] } };
    expect(passDue(at("16:45"), day, settings, recent)).toEqual({ skip: "a pass ran a moment ago" });
    const full = { ...base, history: { passes: Array.from({ length: 75 }, (_, i) => ({ key: `2027-01-01 x${i}`, at: pacificInstant("2027-01-01", "09:00") })) } };
    expect(passDue(at("12:45"), day, settings, full)).toEqual({ skip: "this month's 75 passes are used" });
  });

  it("books the end-game pass three hours before the first live end, unless a slot is that close", () => {
    const end = "2027-01-04T18:00:00.000Z"; // 10:00 AM PST
    expect(endGameBooking(NOW, [{ player: "Free Shortstop", endsAt: end, high: JAX, mine: false }], settings)).toEqual({ at: new Date("2027-01-04T15:00:00.000Z"), key: `2027-01-04 end ${end}`, endsAt: end });
    // An end at 3:30 PM PT: the pass would be 12:30 PM, the slot's own time.
    expect(endGameBooking(NOW, [{ player: "Free Shortstop", endsAt: "2027-01-04T23:30:00.000Z", high: JAX, mine: false }], settings)).toBeUndefined();
    expect(endGameBooking(NOW, [{ player: "Free Shortstop", high: JAX, mine: false }], settings)).toBeUndefined();
  });
});

describe("the push", () => {
  it("leaves out a player a new ask covers, names each withdrawn ask, and is quiet with nothing new", () => {
    const w = watch();
    const p = bidWatchPush(w, { asked: ["Free Shortstop"], superseded: [{ player: "Free Starter", why: "Durham Bulls bid 44.16 points since" }] })!;
    expect(p.body).not.toMatch(/bid on Free Shortstop/);
    expect(p.body).toMatch(/Durham Bulls bid on Free Starter/);
    expect(p.body).toMatch(/Withdrew the ask on Free Starter: Durham Bulls bid 44\.16 points since\./);
    expect(p.body).toMatch(/A bid is on your to-do: Free Shortstop\./);
    expect(bidWatchPush({ matters: [] })).toBeUndefined();
    const first = bidWatchPush({ matters: [] }, { first: true, summary: "Watching 3 targets." })!;
    expect(first).toEqual({ title: "Gwinnett: the rival bid watch is on", body: "Watching 3 targets." });
  });
});
