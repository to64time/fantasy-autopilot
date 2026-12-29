/**
 * The Autopilot page's G-League limits (audit B-34) and the home-screen app's start address (audit O-06), each read
 * from the files the engine and the tabs use.
 */
import { describe, expect, it } from "vitest";
import policyFile from "../../../leagues/autopilot.json" with { type: "json" };
import frontOffice from "../../../leagues/hawks/front-office.json" with { type: "json" };
import registry from "../../../leagues/leagues.json" with { type: "json" };
import manifest, { APP_START_LEAGUE } from "../app/manifest";
import { NOT_ENFORCED } from "@fa/autopilot";
import baseballRuleset from "../../../leagues/baseball/ruleset.v1.json" with { type: "json" };
import baseballLineups from "../../../leagues/baseball/lineups.json" with { type: "json" };
import { gLeagueLimitsLine, gwinnettLineupWords, notEnforcedLines } from "../lib/autopilot-limits";
import { tabOrder } from "../lib/today";

describe("gLeagueLimitsLine", () => {
  it("says Kyle's rule as the files hold it: per bid, the must-have ceiling, the season's budget", () => {
    expect(gLeagueLimitsLine(policyFile.leagues.hawks.limits, frontOffice.gLeague)).toBe("G-League bids up to $15,000 a bid ($25,000 for a must-have), $100,000 a season");
  });
  it("names the monthly guard only when it is not the season's budget, and never calls the budget monthly", () => {
    expect(gLeagueLimitsLine({ gleagueBidMax: 5000, gleagueMonthMax: 20000, gleagueBudget: 100000 }, { mustHaveMaxBid: 25000 })).toBe("G-League bids up to $5,000 a bid ($25,000 for a must-have), $100,000 a season, a bid that takes a month past $20,000 waits for your Approve");
    expect(gLeagueLimitsLine({ gleagueBidMax: 5000 }, { seasonBudget: 100000 })).toBe("G-League bids up to $5,000 a bid, $100,000 a season");
    expect(gLeagueLimitsLine(undefined, undefined)).toBe("G-League bids: no limit set");
  });
});

describe("the app's start address", () => {
  it("is the first tab's own page, with the same app id as before", () => {
    const first = tabOrder((registry as { leagues: Array<{ id: string; sport: string }> }).leagues)[0]!;
    expect(first.id).toBe(APP_START_LEAGUE);
    expect(manifest().start_url).toBe(`/app/${first.id}`);
    expect(manifest().id).toBe("/inbox");
  });
});

describe("notEnforcedLines (audit H-03)", () => {
  it("names HypeSeason's add/drop count as a number no code checks, and nothing else", () => {
    const lines = notEnforcedLines(policyFile.leagues, NOT_ENFORCED);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^hypeseason addDropsPerWeek \(2\): not enforced/);
    expect(notEnforcedLines({ hawks: { limits: { autoMovesPerDay: 3 } } }, NOT_ENFORCED)).toEqual([]);
  });
});

describe("Gwinnett's lineups on the site (audit BUG-032)", () => {
  it("show Approve, not a green Auto, while the worker's gate holds each save, from the same two files", () => {
    const words = gwinnettLineupWords(baseballRuleset, baseballLineups);
    expect(policyFile.leagues.gwinnett.tiers.set_lineup).toBe("auto");
    if (baseballRuleset.status !== "accepted" && !baseballLineups.gameDayCapture) {
      expect(words.tier).toBe("Approve (until the ruleset is accepted and a game-day page is captured)");
      expect(words.note).toMatch(/^Held for now: every lineup waits for your Approve until the ruleset is accepted and a game-day page is captured/);
      expect(words.firstRun).toMatch(/until the ruleset is accepted and a game-day page is captured, waits for your Approve/);
    }
    const open = gwinnettLineupWords({ status: "accepted" }, { gameDayCapture: "fixtures/baseball/fods/lineup-game-day.html" });
    expect(open.tier).toBeUndefined();
    expect(open.note).toBeUndefined();
    expect(open.firstRun).toBe("Each run saves the best lineup on FODS by itself and the push lists what changed.");
  });
});
