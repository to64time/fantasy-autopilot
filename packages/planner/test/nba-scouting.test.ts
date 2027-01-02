/**
 * Scouting reports on the other GMs (Kyle, Dec 27 2026: "Hawks GM scouting reports": what they buy, what they turn down,
 * what they need, used to aim the pitches). Every team, player, owner and message here is made up: the real reports hold
 * owners' words and live only in the database.
 */
import { describe, expect, it } from "vitest";
import { type Buyers, type MarketTrade, type OfferRow, type ScoutOffer, type ScoutingInput, type SentOffer, type TalkPost, type TradeOffer, mergeScoutHistory, offerOutcome, ordinal, parseMarketTrade, readTrade, scoutBuys, scoutingBonus, scoutingLine, scoutingReports, tradeLine } from "../src";

const NOW = new Date("2026-12-27T20:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

const VALUES: Record<string, { value: number; age?: number }> = {
  "Star Guard": { value: 2400, age: 29 },
  "Bench Wing": { value: 900, age: 31 },
  "Young Big": { value: 1100, age: 22 },
  "Vet Forward": { value: 1500, age: 33 },
  "Role Center": { value: 1000, age: 27 },
  "Spare Guard": { value: 600, age: 30 },
};
const playerValue = (n: string) => VALUES[n];
const trade = (line: string, d: number): MarketTrade => parseMarketTrade(`:left_right_arrow: *Trade* — ${line} /nba/trades`, daysAgo(d))!;

describe("reading a league trade from one side", () => {
  it("a first sent for a better player is a buy; the other side sold", () => {
    const t = trade("Denver Nuggets send Bench Wing, 2028 1st (DEN) to Utah Jazz for Star Guard.", 10);
    const den = readTrade(t, "a", playerValue);
    expect(den.role).toBe("bought");
    expect(den.firstsSent).toBe(1);
    expect(den.bestGot).toEqual({ name: "Star Guard", value: 2400, age: 29 });
    expect(readTrade(t, "b", playerValue).role).toBe("sold");
    expect(tradeLine({ ...den, partner: "Utah Jazz" })).toBe("Bought: Star Guard from Utah Jazz for Bench Wing, 2028 1st (DEN)");
  });

  it("picks paid with a player for a lesser one is a dump; the other side took the salary on", () => {
    const t = trade("Denver Nuggets send Vet Forward, 2029 2nd (DEN) to Utah Jazz for Spare Guard.", 10);
    expect(readTrade(t, "a", playerValue).role).toBe("dumped");
    expect(readTrade(t, "b", playerValue).role).toBe("absorbed");
  });

  it("players close in value with no picks either way are a swap; an unknown player leaves the picks to decide", () => {
    expect(readTrade(trade("Denver Nuggets send Young Big to Utah Jazz for Role Center.", 5), "a", playerValue).role).toBe("swap");
    const gone = readTrade(trade("Denver Nuggets send Nobody Known to Utah Jazz for Role Center, 2027 1st (UTA).", 5), "a", playerValue);
    expect(gone.valued).toBe(false);
    expect(gone.role).toBe("sold");
  });
});

describe("what their trades say they buy", () => {
  it("counts the roles and keeps their price for a first", () => {
    const den = [trade("Denver Nuggets send Bench Wing, 2028 1st (DEN) to Utah Jazz for Star Guard.", 10), trade("Denver Nuggets send Spare Guard, 2027 1st (DEN), 2029 1st (MIA) to Utah Jazz for Vet Forward.", 40)].map((t) => ({ ...readTrade(t, "a", playerValue), partner: "Utah Jazz", withHawks: false }));
    const b = scoutBuys(den, NOW);
    expect(b.roles.bought).toBe(2);
    expect(b.firstsSent).toBe(3);
    expect(b.paidFirst).toMatchObject({ firsts: 2, player: "Vet Forward" });
    expect(b.firstFloor).toMatchObject({ player: "Vet Forward", value: 1500 });
    expect(b.headline).toMatch(/^A buyer: 2 of 2 trades brought in the better player \(2 in the last 90 days\); paid 2 1sts for Vet Forward\.$/);
    expect(scoutBuys([], NOW).headline).toMatch(/No trades/);
  });
});

const dm = { id: "D1", kind: "dm" as const };
const sent = (o: Partial<SentOffer> & { at: string }): SentOffer =>
  ({ id: `D1:${o.at}`, channel: dm, kind: "dm", teamId: "den", teamName: "Denver Nuggets", author: "me", text: "Would you do Bench Wing for Role Center?", sent: true, versions: [{ give: ["h1"], get: ["d1"], givePicks: [], getPicks: [], giveNames: ["Bench Wing"], getNames: ["Role Center"], unresolvedPicks: [] }], notes: [], unresolved: [], typos: [], ...o }) as SentOffer;

describe("what became of Kyle's offers", () => {
  const ctx = { now: NOW, theirOffers: [] as TradeOffer[] };
  it("a pass, an answer, no answer, still waiting", () => {
    expect(offerOutcome(sent({ at: daysAgo(10), answers: [{ id: "a", at: daysAgo(9.9), text: "nah I'm good" }] }), ctx)).toMatchObject({ outcome: "passed", hours: 2.4 });
    expect(offerOutcome(sent({ at: daysAgo(10), answers: [{ id: "a", at: daysAgo(9), text: "ok" }, { id: "b", at: daysAgo(8), text: "let me think about it" }] }), ctx)).toMatchObject({ outcome: "answered", answer: { text: "let me think about it" } });
    expect(offerOutcome(sent({ at: daysAgo(10) }), ctx).outcome).toBe("no-answer");
    expect(offerOutcome(sent({ at: daysAgo(1) }), ctx).outcome).toBe("waiting");
  });
  it("their own offer after it is a counter; Done or Dead on the open offers list wins", () => {
    const o = sent({ at: daysAgo(5), answers: [{ id: "a", at: daysAgo(4), text: "what about Young Big instead" }] });
    expect(offerOutcome(o, { now: NOW, theirOffers: [{ at: daysAgo(4), teamId: "den", channel: dm } as TradeOffer] }).outcome).toBe("countered");
    const row = { thread: { offers: [{ id: o.id, at: o.at, by: "me" }] }, status: "dead" } as unknown as OfferRow;
    expect(offerOutcome(o, { ...ctx, rows: [row] }).outcome).toBe("dead");
  });
});

describe("talks carried from night to night", () => {
  it("tonight's win, last night's stay, an old wait becomes no answer, a year-old talk goes", () => {
    const item = (id: string, at: string, outcome: ScoutOffer["outcome"]): ScoutOffer => ({ id, at, summary: id, players: [], outcome });
    const m = mergeScoutHistory({ sent: [item("a", daysAgo(2), "passed")], theirs: [], inquiries: [] }, { sent: [item("a", daysAgo(2), "waiting"), item("b", daysAgo(40), "waiting"), item("c", daysAgo(400), "answered")] }, NOW);
    expect(m.sent.map((x) => [x.id, x.outcome])).toEqual([["a", "passed"], ["b", "no-answer"]]);
  });
});

const map: ScoutingInput["map"] = [
  { teamId: "atl", name: "Atlanta Hawks", timeline: "rebuilder", nowRank: 28, laterRank: 3, needs: [] },
  { teamId: "den", name: "Denver Nuggets", timeline: "contender", nowRank: 4, laterRank: 12, standing: { rank: 3, wins: 10, losses: 5, ties: 0, pointsFor: 1 }, ageTop8: 28.44, needs: ["F"] },
  { teamId: "uta", name: "Utah Jazz", timeline: "rebuilder", nowRank: 25, laterRank: 6, needs: [] },
];
const post = (p: Partial<TalkPost>): TalkPost => ({ id: "x", at: daysAgo(3), channel: { id: "C1", kind: "channel" }, kind: "trade-block", author: "Owner D", mine: false, text: "", shopping: [], wants: [], mentions: [], needs: [], offers: [], openToAll: false, unmatched: [], ...p });
const buyers = {
  teams: [
    { teamId: "den", name: "Denver Nuggets", timeline: "contender", needs: ["F"], payroll: 221_000_000, band: "apron1", picks: [{ id: "p1", name: "2028 1st (DEN)", year: 2028, round: 1 }, { id: "p2", name: "2029 1st (DEN)", year: 2029, round: 1, locked: "stepien" }, { id: "p3", name: "2027 2nd (DEN)", year: 2027, round: 2 }], shopping: [] },
    { teamId: "uta", name: "Utah Jazz", timeline: "rebuilder", needs: [], picks: [], shopping: [] },
  ],
  screens: [
    {
      focus: { id: "h2", name: "Vet Forward" },
      rows: [
        { teamId: "den", deal: "expected", version: { giveNames: ["Vet Forward"], getNames: ["Role Center", "2027 2nd (DEN)"] }, firsts: 0, seconds: 1, pickValue: 1, me: 0.4, fits: ["F"], takeBack: [], notes: [] },
        { teamId: "uta", deal: "none", firsts: 0, seconds: 0, pickValue: 0, fits: [], takeBack: [], notes: [] },
      ],
    },
  ],
} as unknown as Buyers;

const input = (over: Partial<ScoutingInput> = {}): ScoutingInput => ({
  now: NOW,
  myTeamId: "atl",
  map,
  trades: [trade("Denver Nuggets send Bench Wing, 2028 1st (DEN) to Utah Jazz for Star Guard.", 10)],
  playerValue,
  buyers,
  talk: {
    since: "2026-11-27",
    posts: [post({ id: "p1", teamId: "den", needs: ["F"], wants: [{ id: "h2", name: "Vet Forward", teamId: "atl", teamName: "Atlanta Hawks" }] })],
    teams: [{ teamId: "den", name: "Denver Nuggets", owners: ["Owner D"], ownerIds: ["U1"], posts: 1, shopping: [], needs: ["F"], offers: ["picks"], openToAll: false, deals: [], dms: 0 }],
    sent: [],
    offers: [],
    inquiries: [],
  },
  hawksPlayers: ["Vet Forward", "Bench Wing"],
  untouchable: ["Franchise Kid"],
  ...over,
});

describe("the reports", () => {
  it("a contender that asked about our forward, needs one and buys with firsts leads the list, with an angle to pitch on", () => {
    const s = scoutingReports(input());
    expect(s.reports.map((r) => r.teamId)).toEqual(["den", "uta"]);
    const den = s.reports[0]!;
    expect(den.aim.tone).toBe("warm");
    expect(den.aim.askedAbout).toEqual([{ name: "Vet Forward", at: daysAgo(3), how: "post" }]);
    expect(den.aim.fits).toEqual([{ player: "Vet Forward", slots: ["F"] }]);
    expect(den.aim.deals[0]).toMatchObject({ source: "buyers", kind: "expected", rank: 1, deal: "Vet Forward for Role Center + 2027 2nd (DEN)" });
    expect(den.aim.angle).toBe("They asked about Vet Forward (Dec 24): lead there. Has paid a 1st for ~2,400 pts.");
    expect(den.aim.priceNote).toMatch(/^Has paid a 1st for a player of about 2,400 points a season \(Star Guard, Dec 17\)/);
    expect(den.reachable).toBe(true);
    expect(den.owners).toEqual(["Owner D"]);
    expect(den.needs.lines).toEqual([
      "Contender: 4th in the league now, 12th later; 10-5, 3rd in the standings; best 8 average 28.4.",
      "Thin at forward (their best there rank in the league's bottom 8).",
      "Asked on Slack for a forward (Dec 24).",
      "Payroll $221.0M, over the first apron.",
      "1 1st and 1 2nd they can trade alone; 1 more 1st locked by the Stepien rule.",
      "Says on Slack: picks to offer.",
    ]);
    const uta = s.reports[1]!;
    expect(uta.buys.roles.sold).toBe(1);
    expect(uta.aim.angle).toBe("No clear fit tonight. Never paid a 1st here.");
    expect(uta.reachable).toBe(false);
    // The worker passes the trade agent's own route test (a DM on record or one owner named): it wins.
    const routed = scoutingReports(input({ reachable: (id) => id === "uta" }));
    expect(routed.reports.find((r) => r.teamId === "uta")!.reachable).toBe(true);
    expect(routed.reports.find((r) => r.teamId === "den")!.reachable).toBe(false);
  });

  it("recent passes and silence cool a team; an untouchable player asked about is never the lead", () => {
    const passOffer = sent({ at: daysAgo(6), answers: [{ id: "a", at: daysAgo(5.9), text: "pass" }] });
    const quiet = [sent({ id: "D1:q1", at: daysAgo(12) }), sent({ id: "D1:q2", at: daysAgo(20) })];
    const s = scoutingReports(input({ talk: { ...input().talk, posts: [post({ id: "p2", teamId: "den", wants: [{ id: "k", name: "Franchise Kid", teamId: "atl", teamName: "Atlanta Hawks" }] })], sent: [passOffer, ...quiet] }, buyers: { teams: buyers.teams, screens: [] } }));
    const den = s.reports.find((r) => r.teamId === "den")!;
    expect(den.aim.askedAbout).toEqual([]);
    expect(den.withYou.sent.map((o) => o.outcome)).toEqual(["passed", "no-answer", "no-answer"]);
    expect(den.aim.reasons).toContain("-1 passed on Bench Wing in the last 30 days");
    expect(den.aim.angle).toContain("Passed on Bench Wing for Role Center (Dec 21).");
    expect(den.withYou.lines[0]).toBe("You offered them 3 trades: 1 answered (median 2 hours to answer).");
  });

  it("the trade agent's nudge is the score clamped, a quarter point a game each; the pitch line names the tone", () => {
    const s = scoutingReports(input());
    const bonus = scoutingBonus(s);
    expect(bonus.get("den")).toBe(0.5);
    expect(bonus.get("uta")).toBe(0);
    expect(scoutingLine(s, "den")).toMatch(/^Scouting \(warm\): They asked about Vet Forward/);
    expect(scoutingLine(s, "nope")).toBeUndefined();
    expect(scoutingBonus(undefined).size).toBe(0);
  });

  it("last night's talks carry over", () => {
    const first = scoutingReports(input({ talk: { ...input().talk, sent: [sent({ at: daysAgo(6), answers: [{ id: "a", at: daysAgo(5), text: "no thanks" }] })] } }));
    const next = scoutingReports(input({ previous: first }));
    expect(next.reports.find((r) => r.teamId === "den")!.withYou.sent).toHaveLength(1);
  });

  it("ordinals", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 30].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "30th"]);
  });
});
