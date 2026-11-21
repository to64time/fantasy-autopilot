import { describe, expect, it } from "vitest";
import type { TalkPost } from "@fa/planner/nba-league-talk";
import { CAP_STALE_MS, millions, abbrev, callSegments, lastName, shortTitle, teamColor, lineupState, shortDate, teamLabel, dayFlag, daysTo, myInjuries, nflInjuries, plainSlack, standingsAround, tabLabel, tabOrder, talkForMe, wl } from "../lib/today";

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
