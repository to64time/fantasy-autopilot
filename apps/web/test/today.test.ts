import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { TalkPost } from "@fa/planner/nba-league-talk";
import { conferenceRace } from "@fa/planner/nba-race";
import { requireRuleset } from "@fa/rules";
import { CAP_STALE_MS, capSummary, millions, abbrev, callSegments, games, lastName, lotteryLine, ordinal, raceGap, shortTitle, teamColor, lineupState, shortDate, teamLabel, dayFlag, daysTo, hawksPlanView, liveInjuryList, myInjuries, storedRuleset, nflInjuries, plainSlack, standingsAround, tabLabel, tabOrder, talkForMe, wl } from "../lib/today";

const post = (p: Partial<TalkPost> & { id: string; at: string }): TalkPost => ({
  channel: { id: "C1", name: "general", kind: "channel" },
  kind: "general",
  author: "someone",
  mine: false,
  text: "",
  shopping: [],
  wants: [],
  mentions: [],
  needs: [],
  offers: [],
  openToAll: false,
  unmatched: [],
  ...p,
} as TalkPost);

describe("the app's team pages (Step 4, Nov 21 2026)", () => {
  it("puts the Hawks' tab first and names a tab by its last word", () => {
    const order = tabOrder([{ id: "hypeseason", sport: "nfl" }, { id: "hawks", sport: "nba" }]);
    expect(order.map((l) => l.id)).toEqual(["hawks", "hypeseason"]);
    expect(tabLabel("Atlanta Hawks")).toBe("Hawks");
    expect(tabLabel("HypeSeason")).toBe("HypeSeason");
    expect(tabLabel("Atlanta Hawks (The Dynasty Association)")).toBe("Hawks");
    expect(teamLabel("Atlanta Hawks (The Dynasty Association)")).toBe("Atlanta Hawks");
  });

  it("reads a player's day from the plan's note", () => {
    expect(dayFlag({ note: "HOU: no game today", pPlay: 0 })).toBe("no game");
    expect(dayFlag({ note: "SAC: GTD (Left Lower Leg); 13.8 proj", pPlay: 0.5 })).toBe("GTD");
    expect(dayFlag({ note: "no ESPN match (none); treated as no game [Fantrax: Inactive]", pPlay: 0 })).toBe("no game");
    expect(dayFlag({ note: "NOP: P(plays) 0.91 from 3 team games; 14.3 proj", pPlay: 0.91 })).toBeUndefined();
  });

  it("matches my injured players by ESPN id only, starters first", () => {
    const rows = [
      { name: "A. Bench", athleteId: "2", status: "Out", injury: "Knee" },
      { name: "Achiuwa", athleteId: "1", status: "Day-To-Day", fantasyStatus: "GTD" },
      { name: "Same Name", status: "Out" },
    ];
    const players = [
      { name: "Bench Guy", athleteId: "2", slot: "BN" },
      { name: "Precious Achiuwa", athleteId: "1", slot: "C" },
      { name: "Same Name", slot: "G" },
    ];
    expect(myInjuries(players, rows).map((r) => [r.name, r.slot])).toEqual([["Precious Achiuwa", "C"], ["Bench Guy", "BN"]]);
  });

  it("reads a failed ESPN live read as no list and names its error, never a crash (audit BUG-162)", () => {
    const players = [{ name: "Precious Achiuwa", athleteId: "1", slot: "C" }];
    // As hawks-daily stores a failed read: no `rows` (lib/hawks.ts loadEspnLiveInjuries).
    const failed = liveInjuryList({ fetchedAt: "2026-11-19T17:00:00.000Z", error: "HTTP 403" });
    expect(failed).toEqual({ rows: [], error: "HTTP 403" });
    expect(myInjuries(players, failed.rows)).toEqual([]);
    expect(liveInjuryList({ fetchedAt: "2026-11-19T17:00:00.000Z", error: "unrecognized answer", raw: "{}" }).error).toBe("unrecognized answer");
    // A payload of any other shape is no list either.
    for (const p of [null, undefined, "x", 3, [], { rows: "nope" }, { rows: null }]) expect(liveInjuryList(p)).toEqual({ rows: [], error: "no list in the read" });
    // A good read: the rows, rows without a name left out.
    const good = liveInjuryList({ fetchedAt: "2026-11-19T17:00:00.000Z", players: 2, rows: [{ name: "Achiuwa", athleteId: "1", status: "Out" }, null, { athleteId: "9" }] });
    expect(good).toEqual({ rows: [{ name: "Achiuwa", athleteId: "1", status: "Out" }] });
    expect(myInjuries(players, good.rows).map((r) => r.name)).toEqual(["Precious Achiuwa"]);
  });

  it("labels yesterday's Hawks plan as the last plan, never tonight's, and never in the green tone (audit BUG-167)", () => {
    const saved = { status: "confirmed", updatedAt: new Date("2026-11-23T23:05:00Z") }; // 3:05 PM PST Nov 23
    const plan = { date: "2026-11-23", games: 9, moves: [] };
    // The same Pacific day: tonight's plan, the save in green with its time.
    const tonight = hawksPlanView(plan, saved, new Date("2026-11-24T05:00:00Z")); // 9 PM PST Nov 23
    expect(tonight).toEqual({ stale: false, heading: "Tonight", line: "Lineup saved on Fantrax at 3:05 PM PST · 9 NBA games today", tone: "good" });
    // The next morning before the 9 AM run, or a day whose runs all stopped at a sign-in: the last plan, dated.
    const nextDay = hawksPlanView(plan, saved, new Date("2026-11-24T18:00:00Z")); // 10 AM PST Nov 24
    expect(nextDay.stale).toBe(true);
    expect(nextDay.heading).toBe("Last plan · Nov 23: no plan today");
    expect(nextDay.line).toBe("Lineup saved on Fantrax Nov 23, 3:05 PM PST · 9 NBA games that day");
    expect(nextDay.line).not.toMatch(/today/);
    expect(nextDay.tone).toBe("warn");
    expect(hawksPlanView(plan, { status: "failed", updatedAt: null }, new Date("2026-11-25T18:00:00Z")).tone).toBe("warn");
    // Before the day's first run (9 AM PT) yesterday's plan is expected: said plainly, no warning (audit, Dec 1 2026).
    const early = hawksPlanView(plan, saved, new Date("2026-11-24T14:30:00Z")); // 6:30 AM PST Nov 24
    expect(early).toMatchObject({ stale: true, tone: "muted" });
    expect(early.heading).toMatch(/^Yesterday's plan · .*: today's runs at 9 AM$/);
    // A plan two days old is a warning at any hour.
    expect(hawksPlanView(plan, saved, new Date("2026-11-25T14:30:00Z")).tone).toBe("warn");
    expect(hawksPlanView(plan, { status: "failed", updatedAt: null }, new Date("2026-11-23T18:00:00Z")).tone).toBe("bad");
    expect(hawksPlanView({ ...plan, moves: [{}] }, undefined, new Date("2026-11-23T18:00:00Z")).line).toBe("Lineup changes planned · 9 NBA games today");
    expect(hawksPlanView(plan, undefined, new Date("2026-11-23T18:00:00Z"))).toMatchObject({ line: "No lineup change needed · 9 NBA games today", tone: "muted" });
    // A plan dated the next Eastern day (a run after 9 PM PT) is not stale.
    expect(hawksPlanView({ ...plan, date: "2026-11-24" }, undefined, new Date("2026-11-24T05:30:00Z")).stale).toBe(false);
  });

  it("takes Slack's markup out of a preview", () => {
    expect(plainSlack(":memo: *Indiana Pacers* requested to call up *Leaky Black* <https://x.y/z|here>")).toBe("Indiana Pacers requested to call up Leaky Black here");
    expect(plainSlack("<!channel>\n\nREMINDER: options due\n<@U09026E46GY>\nNikola Topic")).toBe("REMINDER: options due @owner Nikola Topic");
  });

  it("shows the talk about my team or players first, else the newest news, never my own posts", () => {
    const mineTeam = "me";
    const talk = {
      posts: [
        post({ id: "1", at: "2026-11-21T07:00:00Z", kind: "trade-block", text: "shopping X" }),
        post({ id: "2", at: "2026-11-21T08:00:00Z", kind: "general", mentions: [{ id: "p1", name: "My Guy", teamId: mineTeam, teamName: "Hawks" }] as TalkPost["mentions"] }),
        post({ id: "3", at: "2026-11-21T09:00:00Z", kind: "general", mine: true, mentions: [{ id: "p1", name: "My Guy", teamId: mineTeam, teamName: "Hawks" }] as TalkPost["mentions"] }),
      ],
    };
    expect(talkForMe(talk, mineTeam, new Set(["p1"]))).toEqual({ posts: [expect.objectContaining({ id: "2" })], aboutMe: true });
    const none = talkForMe(talk, "other", new Set());
    expect(none.aboutMe).toBe(false);
    expect(none.posts.map((p) => p.id)).toEqual(["1"]);
  });

  it("keeps the leader and the teams around mine, marking the gap", () => {
    const rows = Array.from({ length: 30 }, (_, k) => ({ teamId: `t${k + 1}`, name: `Team ${k + 1}`, rank: k + 1, wins: 30 - k, losses: k, ties: 0, pointsFor: 100 }));
    const t = standingsAround(rows, "t27");
    expect(t.rows.map((r) => r.rank)).toEqual([1, 25, 26, 27, 28, 29]);
    expect(t.rows.find((r) => r.me)?.teamId).toBe("t27");
    expect(t.rows[1]!.gapBefore).toBe(true);
    expect(t.mine?.rank).toBe(27);
    expect(standingsAround(rows, "t2").rows.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
    expect(wl({ wins: 10, losses: 25, ties: 0 })).toBe("10-25");
  });

  it("counts days to a deadline and lists the NFL roster's injury statuses, starters first", () => {
    expect(daysTo("2026-11-21", "2026-11-28")).toBe(7);
    expect(daysTo("2026-11-29", "2026-11-28")).toBe(-1);
    const f = (name: string, status: string) => ({ name, position: "WR", status, expected: 1, onBye: false, locked: false, meanIfPlays: 1, sdIfPlays: 1, pPlay: 1 });
    const plan = { lineup: [{ slot: "BN", playerId: "a" }, { slot: "WR", playerId: "b" }, { slot: "WR", playerId: "c" }], forecasts: { a: f("Bench Q", "Q"), b: f("Healthy", ""), c: f("Starter O", "O") } };
    expect(nflInjuries(plan).map((x) => [x.name, x.status])).toEqual([["Starter O", "O"], ["Bench Q", "Q"]]);
    expect(CAP_STALE_MS).toBe(2 * 86_400_000);
    expect(lineupState("confirmed", "Fantrax")).toBe("saved on Fantrax");
    expect(lineupState("awaiting_approval", "Yahoo")).toBe("waiting for your Approve");
    expect(shortDate("2026-11-22")).toBe("Nov 22");
  });

  it("gives the redesign's pieces: team colors, scorebug abbreviations, the contracts bar, short titles", () => {
    expect(teamColor("hawks")).toBe("#C8102E");
    expect(teamColor("someone-else")).toBe("#3A4766");
    expect(abbrev("Charlotte Hornets", "CHA")).toBe("CHA");
    expect(abbrev("MoneyLine Mafia")).toBe("MM");
    expect(abbrev("HypeSeason")).toBe("HYPE");
    const segs = callSegments([{ call: "keeper" }, { call: "sell-by-deadline" }, { call: "sell-by-deadline" }, { call: "develop" }]);
    expect(segs.map((x) => [x.call, x.count])).toEqual([["sell-by-deadline", 2], ["keeper", 1], ["develop", 1]]);
    expect(shortTitle("Rookie-scale team options due: Nikola Topic and Noa Essengue undecided")).toBe("Rookie-scale team options due");
    expect(shortTitle("Trade deadline on Fantrax (Thu Dec 31, 8:59 PM PST); the CBA says Jan 15")).toBe("Trade deadline on Fantrax");
    expect(lastName("Precious Achiuwa")).toBe("Achiuwa");
    expect(millions(199446757)).toBe("$199.4M");
    expect(millions(-34485757)).toBe("−$34.5M");
  });
});

describe("the East race's words (Kyle, Nov 21 2026)", () => {
  // Nov 20 2026, all 30 (the lottery counts the 10 teams outside the play-in, both conferences).
  const rows = `New York Knicks|ntqrpbj7mo1jpstj|25;Boston Celtics|n506h542mo1jpstj|24;Orlando Magic|nc9617e5mo1jpsti|24;Philadelphia 76ers|jm9endj9mo1jpstj|24;Washington Wizards|wl5cs2g9mo1jpstj|23;Toronto Raptors|ajywxgydmo1jpstj|19;Milwaukee Bucks|arndseb2mo1jpsti|18;Indiana Pacers|81imbx1nmo1jpstj|16;Detroit Pistons|vahjirtkmo1jpstj|13;Miami Heat|5plpm1skmo1jpstj|12;Chicago Bulls|4cdfwzztmo1jpsti|10;Atlanta Hawks|ey8ec4urmo1jpsti|10;Brooklyn Nets|swa0oyyamo1jpsti|10;Cleveland Cavaliers|z76sg6tsmo1jpsti|4;Charlotte Hornets|xrzweflomo1jpstj|3;Portland Trail Blazers|o2w0x90tmo1jpsti|14;Sacramento Kings|n4w6rz9kmo1jpstj|14;Oklahoma City Thunder|7mrroyt3mo1jpsti|11;Utah Jazz|qdkzaiycmo1jpstj|10;Houston Rockets|chbdztyimo1jpstj|10;New Orleans Pelicans|r0rf6p3bmo1jpstj|32;Memphis Grizzlies|w5swaj3gmo1jpstj|30;Los Angeles Clippers|83t7atzdmo1jpstj|27;San Antonio Spurs|pfs3odd6mo1jpstj|25;Denver Nuggets|n8oc3tr2mo1jpstj|21;Phoenix Suns|zq9qshezmo1jpstj|20;Minnesota Timberwolves|el70y9qdmo1jpstj|20;Golden State Warriors|o7bgp8f3mo1jpstj|19;Los Angeles Lakers|moll1pqfmo1jpstj|19;Dallas Mavericks|xi63kixomo1jpstj|18`
    .split(";")
    .map((r, i) => {
      const [name, teamId, w] = r.split("|") as [string, string, string];
      return { name, teamId, wins: Number(w), losses: 35 - Number(w), ties: 0, pointsFor: name === "Atlanta Hawks" ? 3156 : 3000 - i };
    });

  it("says the Hawks' seed, how far back of the play-in, and where the lottery stands", () => {
    const race = conferenceRace(rows, "ey8ec4urmo1jpsti")!;
    expect(ordinal(race.mine!.seed)).toBe("11th");
    expect(raceGap(race)).toEqual({ big: "2 GB", text: "of the play-in (Heat, 10th)", behind: true });
    expect(lotteryLine(race)).toBe(
      "Tied for the 3rd-worst record outside the play-in, with Bulls, Nets, Jazz, Rockets. The 3 worst get 2 balls and pick no lower than 12th; the next 7 get 3. The CBA does not say how a tie on that line is broken (Pg. 10).",
    );
  });

  it("in the top six it counts the lead on the 7th seed, in the play-in the gap to the 6th", () => {
    const up = conferenceRace(rows.map((r) => (r.name === "Atlanta Hawks" ? { ...r, wins: 21, losses: 14 } : r)), "ey8ec4urmo1jpsti")!;
    expect(raceGap(up)).toEqual({ big: "+2", text: "on the 7th seed (Raptors): the top 6 skip the play-in", behind: false });
    expect(lotteryLine(up)).toBeUndefined();
    const low = conferenceRace(rows.map((r) => (r.name === "Atlanta Hawks" ? { ...r, wins: 11, losses: 24 } : r)), "ey8ec4urmo1jpsti")!;
    expect(lotteryLine(low)).toBe("Tied for the 7th-worst record outside the play-in, with Thunder. That is 3 balls, the most, and no pick lower than 16th (CBA Pg. 10).");
    const mid = conferenceRace(rows.map((r) => (r.name === "Atlanta Hawks" ? { ...r, wins: 17, losses: 18 } : r)), "ey8ec4urmo1jpsti")!;
    expect(mid.mine!.seed).toBe(8);
    expect(raceGap(mid)).toEqual({ big: "2 GB", text: "of the 6th seed (Raptors); in the play-in now", behind: true });
  });

  it("writes ordinals and half games", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "101st", "111th"]);
    expect([0, 2, 2.5].map(games)).toEqual(["0", "2", "2.5"]);
  });
});

describe("a ruleset stored with a snapshot (audit section 5, item 9)", () => {
  it("is read without throwing: a ruleset the site's schema no longer accepts is none, and the page degrades", () => {
    const stored = JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")) as Record<string, unknown>;
    expect(storedRuleset(stored)?.cap?.season).toBeDefined();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // A snapshot written before a field became required, or anything else.
    const { scoring: _dropped, ...older } = stored;
    expect(() => requireRuleset(older)).toThrow(/Invalid ruleset/); // what the pages called: a 500
    for (const x of [older, {}, null, undefined, "x"]) expect(storedRuleset(x, "fods-my-team")).toBeUndefined();
    expect(String(log.mock.calls[0]?.[0])).toMatch(/fods-my-team/);
    log.mockRestore();
  });
});

describe("the app's cap summary (Kyle's \"Payroll fix\", Dec 3 2026)", () => {
  it("counts the payroll as FODS does (its space to the lines), not My Team's unit total", () => {
    const rs = requireRuleset(JSON.parse(readFileSync(new URL("../../../leagues/hawks/ruleset.v1.json", import.meta.url), "utf8")));
    const b = rs.cap!.bands;
    const counted = 201_578_270;
    // Wed Dec 2 2026: the unit total $204,908,100, FODS's own count $201,578,270.
    const page = { seasons: [], space: { softCap: b.softCap - counted, luxuryTax: b.luxuryTax - counted, apron1: b.apron1 - counted, apron2: b.apron2 - counted }, payroll: 204_908_100, tradeRestrictions: [], capacity: {}, units: [], picks: [] };
    const now = new Date("2026-12-03T20:00:00Z");
    const c = capSummary({ page, cap: rs.cap, fetchedAt: now, now })!;
    expect(c.payroll).toBe(counted);
    expect(c.lines.find((l) => l.label.includes("#1"))!.room).toBe(7_436_730);
    expect(capSummary({ page: { ...page, space: {}, payroll: undefined }, cap: rs.cap, fetchedAt: now, now })).toBeUndefined();
  });
});
