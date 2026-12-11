/**
 * The weekly GM report (Kyle, Dec 6 2026): the tank first, short lines, a push of one line a section. The numbers are
 * the real ones of Sat Dec 5 - Sun Dec 6 2026 (Hawks 13-32 tied 3rd-7th worst, bottom 3 38.8%; six G-League bids
 * leading; HypeSeason 9-3).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FinishOdds } from "../src/nba/finish-odds";
import { parseHawksCalendar } from "../src/nba/calendar";
import type { GleaguePlan } from "../src/nba/gleague";
import type { OfferRow } from "../src/nba/open-offers";
import { type WeeklyReportInput, buildWeeklyReport, worstRank } from "../src/weekly-report";

const root = join(__dirname, "../../../");
const calendar = parseHawksCalendar(JSON.parse(readFileSync(join(root, "leagues/hawks/calendar.json"), "utf8")));
const NOW = new Date("2026-12-07T02:00:00Z"); // Sun Dec 6, 6:00 PM PST

const team = (teamId: string, name: string, wins: number, losses: number, extra: Partial<FinishOdds> = {}): FinishOdds => ({
  teamId, name, conference: "East", division: "X", wins, losses, expectedWins: wins + 9, expectedLosses: losses + 28, seeds: [], pTop6: 0, pPlayIn: 0, pPlayoffs: 0, pThreeBalls: 0, pBottomThree: 0, pLineTie: 0, pLottery: 1, expectedBalls: 2, pFirstPick: 0, pickDist: [], ...extra,
});
const odds = [
  team("cha", "Charlotte Hornets", 6, 39, { expectedWins: 13 }),
  team("cle", "Cleveland Cavaliers", 7, 38, { expectedWins: 15 }),
  team("atl", "Atlanta Hawks", 13, 32, { expectedWins: 21.81, expectedLosses: 60.19, pBottomThree: 0.3882, pThreeBalls: 0.57715, pPlayIn: 0.03465, pFirstPick: 0.0697 }),
  team("was", "Washington Wizards", 13, 32, { expectedWins: 23 }),
  team("bkn", "Brooklyn Nets", 13, 32, { expectedWins: 24 }),
  team("tor", "Toronto Raptors", 13, 32, { expectedWins: 25 }),
  team("uta", "Utah Jazz", 13, 32, { expectedWins: 26 }),
  team("bos", "Boston Celtics", 30, 15, { expectedWins: 55 }),
];
const weekAgo = odds.map((o) => (o.teamId === "atl" ? { ...o, wins: 11, losses: 28, pBottomThree: 0.37925 } : o));

const thread = (teamName: string, by: "me" | "them", text: string) => ({ key: teamName, teamId: teamName, teamName, channel: { id: "D1", kind: "dm" }, offers: [{ id: "o", at: "2026-12-06T20:54:41Z", by }], last: { id: "l", at: "2026-12-07T01:21:21Z", by, text } });
const offers = [
  { thread: thread("Denver Nuggets", "them", "Meh Precious doesn't do much for me"), by: "me", status: "open", move: "me", conflicts: [] },
  { thread: thread("Los Angeles Lakers", "me", "I'm gonna try to find a draft asset for him for now"), by: "them", status: "open", move: "them", conflicts: [] },
  { thread: thread("Minnesota Timberwolves", "them", "not super interested"), by: "me", status: "dead", move: "me", conflicts: [], closed: { key: "m", offerId: "o", teamId: "m", teamName: "Minnesota Timberwolves", how: "dead", at: "2026-12-06T20:00:00Z", by: "kyle:site" } },
] as unknown as OfferRow[];

const standing = (player: string, high: number): GleaguePlan["standing"][number] => ({ player, status: "leading", high, mine: high, closesAt: "2026-12-08T01:33:26Z" });
const gleague: GleaguePlan = {
  date: "2026-12-06",
  bids: [],
  twoWays: [],
  spots: { used: 4, leading: 6, open: 0, max: 10 },
  money: { budget: 100_000, spent: 0, leading: 9_000, limit: 100_000, spendable: 91_000 },
  standing: [standing("Juan Nunez", 2000), standing("Kennedy Chandler", 2000), standing("Trentyn Flowers", 2000), standing("Ulrich Chomche", 1000), standing("Lachlan Olbrich", 1000), standing("Tyler Smith", 1000)],
  notes: [],
};

const base = (over: Partial<WeeklyReportInput> = {}): WeeklyReportInput => ({
  now: NOW,
  leagueNames: { hawks: "Atlanta Hawks", hypeseason: "HypeSeason" },
  hawks: {
    finish: { date: "2026-12-05", myTeamId: "atl", odds, picks: [{ year: 2027, round: 1, from: "CLE", fromName: "Cleveland Cavaliers", pLottery: 1, pFirstPick: 0.0547 }, { year: 2027, round: 1, from: "LAC", fromName: "Los Angeles Clippers", pLottery: 0, pFirstPick: 0 }] },
    finishWeekAgo: { date: "2026-11-28", myTeamId: "atl", odds: weekAgo },
    offers,
    gleague,
    twoWay: { used: 0, max: 3 },
    twoWayBy: "2026-12-31",
    calendar,
  },
  nfl: {
    leagueId: "hypeseason",
    name: "HypeSeason",
    myTeam: 6,
    plan: {
      week: 13,
      winProbability: 0.5406,
      opponent: "Team 4",
      playoffs: { spots: 6, playoffWeeks: [15, 16, 17], mine: { playoff: 1, champion: 0.3438 }, teams: [{ team: 6, record: { wins: 9, losses: 3, ties: 0, pointsFor: 1170.6 } }, { team: 11, record: { wins: 9, losses: 3, ties: 0, pointsFor: 1201.71 } }, { team: 2, record: { wins: 7, losses: 5, ties: 0 } }] },
    },
  },
  waiting: [],
  settled: [{ leagueId: "hawks", type: "set_lineup", status: "confirmed", updatedAt: NOW }, { leagueId: "hawks", type: "set_lineup", status: "confirmed", updatedAt: NOW }, { leagueId: "hypeseason", type: "set_lineup", status: "confirmed", updatedAt: NOW }],
  decisions: [],
  ...over,
});

describe("worstRank", () => {
  it("names a tie as the span of ranks it covers", () => {
    expect(worstRank(odds, "atl")?.text).toBe("tied 3rd-7th worst");
    expect(worstRank(odds, "cha")?.text).toBe("1st-worst");
    expect(worstRank(odds, "nope")).toBeUndefined();
  });
});

describe("buildWeeklyReport", () => {
  const r = buildWeeklyReport(base());
  const section = (id: string) => r.sections.find((s) => s.id === id)!;

  it("leads with the tank: record, rank, the bottom-3 chance and its move over the week", () => {
    expect(r.sections[0]!.id).toBe("hawks");
    expect(section("hawks").headline).toBe("Hawks 13-32, tied 3rd-7th worst; bottom 3 39% (+1 pts this week).");
    expect(section("hawks").lines.join("\n")).toContain("Projected 3rd-worst at about 22-60");
    expect(section("hawks").lines.join("\n")).toContain("The 3 worst now: Charlotte Hornets 6-39, Cleveland Cavaliers 7-38, you 13-32");
    // Only the other firsts with a lottery chance.
    expect(section("hawks").lines.join("\n")).toContain("Cleveland Cavaliers (#1 5%)");
    expect(section("hawks").lines.join("\n")).not.toContain("Clippers");
  });

  it("adds the tank tracker's line and the call-ups that would cost the tank, only from the same night or later", () => {
    const cost = { wins: [15.6, 17.0] as [number, number], bottomThree: [0.975, 0.88] as [number, number], firstPick: [0.05, 0.05] as [number, number], hurts: true, line: "Hurts the tank: +1.4 wins, bottom 3 98% → 88%." };
    const tank = { date: "2026-12-05", line: { rank: { from: 3, to: 7, text: "tied 3rd-7th worst" }, status: "tied" as const, line: { teamId: "okc", name: "Oklahoma City Thunder", wins: 13, losses: 32, expectedWins: 21.7 }, cushion: 0, projectedCushion: 6.1, magic: 37, gamesLeft: 36 }, callUps: [{ id: "p", name: "Darryn Peterson", nbaTeam: "UTA", perGame: 31, pPlay: 0.9, cost }] };
    const lines = buildWeeklyReport(base({ hawks: { ...base().hawks, tank } })).sections.find((s) => s.id === "hawks")!.lines.join("\n");
    expect(lines).toContain("The line: level (0 games) against Oklahoma City Thunder (13-32), 6.1 projected wins of cushion; magic number 37.");
    expect(lines).toContain("A call-up would cost the tank: Darryn Peterson (+1.4 wins, bottom 3 98% → 88%).");
    const stale = buildWeeklyReport(base({ hawks: { ...base().hawks, tank: { ...tank, date: "2026-12-01" } } })).sections.find((s) => s.id === "hawks")!.lines.join("\n");
    expect(stale).not.toContain("The line:");
    expect(stale).not.toContain("A call-up");
  });

  it("lists the open talks with whose move it is and the week's closes", () => {
    expect(section("trades").headline).toBe("Trades: 2 open; your move: Denver Nuggets.");
    expect(section("trades").lines.some((l) => l.startsWith("Closed this week: Minnesota Timberwolves, dead"))).toBe(true);
  });

  it("gives the G League's spots, bids, budget and the two-way deadline; never a call-up", () => {
    expect(section("gleague").headline).toBe("G League: 4/10, 6 bids leading ($9k), two-way 0/3.");
    expect(section("gleague").lines.join("\n")).toContain("first closes Mon 5:33 PM");
    expect(section("gleague").lines.join("\n")).toContain("Two-way switches by Dec 31");
  });

  it("lists the next deadlines with days left: extensions, two-ways, the trade deadline", () => {
    expect(section("deadlines").headline).toBe("Next: Dec 31 extensions (25 d), Jan 1 two-ways (26 d), Jan 15 trade deadline (40 d).");
  });

  it("covers HypeSeason: record, seat, playoff and title odds, the week's chance", () => {
    expect(section("hypeseason").headline).toBe("HypeSeason 9-3, playoffs locked, title 34%.");
    expect(section("hypeseason").lines[0]).toBe("9-3, 2nd of 3; playoffs locked, title 34% (6 make it, weeks 15-17).");
    expect(section("hypeseason").lines[1]).toBe("Week 13 vs Team 4: 54% to win on the last plan.");
  });

  it("counts the week's moves and what waits on Kyle", () => {
    expect(section("autopilot").headline).toBe("Autopilot: 3 moves done, 0 waiting on you.");
    const w = buildWeeklyReport(base({ stopped: true, waiting: [{ leagueId: "hypeseason", type: "set_lineup", status: "awaiting_approval", summary: "Set lineup: A→B", updatedAt: NOW }, { leagueId: "hawks", type: "trade_propose", status: "awaiting_approval", summary: "Pitch Denver: Achiuwa for Poeltl", updatedAt: NOW }] }));
    const s = (id: string) => w.sections.find((x) => x.id === id)!;
    expect(s("autopilot").headline).toBe("Autopilot: STOPPED, 3 moves done, 2 waiting on you.");
    expect(s("hypeseason").headline).toContain("1 lineup to approve");
    expect(s("trades").headline).toContain("1 pitch to approve");
  });

  it("is short: one push line a section, under the Slack and app limits", () => {
    expect(r.push.title).toBe("Weekly GM report, Dec 6");
    expect(r.push.body.split("\n")).toHaveLength(r.sections.length);
    expect(r.push.body.length).toBeLessThan(700);
  });

  it("says so when a part is missing instead of guessing", () => {
    const empty = buildWeeklyReport({ now: NOW, hawks: {}, waiting: [], settled: [], decisions: [] });
    expect(empty.sections.find((s) => s.id === "hawks")!.headline).toMatch(/no finish odds on record yet/);
    expect(empty.sections.find((s) => s.id === "gleague")!.headline).toMatch(/no plan on record yet/);
    expect(empty.sections.find((s) => s.id === "trades")!.lines).toEqual(["No open trade talks."]);
    expect(empty.sections.some((s) => s.id === "hypeseason")).toBe(false);
  });
});
