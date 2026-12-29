/**
 * The G-League sentence of the Autopilot page's limits (audit B-34, Dec 17 2026), from the data the engine reads:
 * `leagues/autopilot.json` limits (the per-bid and monthly guards lift a bid to Approve, the season budget refuses
 * it: `@fa/autopilot` decide) and `leagues/hawks/front-office.json` gLeague (the must-have ceiling and the season's
 * budget the bidder plans with). The page used to print only the per-bid and monthly guards, which read as a looser
 * rule than Kyle's "$15k a player, $25k for a must-have, the full $100k each season". Pure, so it is tested.
 */
import { type GwinnettLineupHold, gwinnettLineupHolds, gwinnettLineupUntil, heldLineupTier } from "@fa/autopilot";

/**
 * Gwinnett's lineups as the site words them (audit BUG-032): from the two files the worker's gate reads, the tier shown
 * in place of the file's "Auto" while a hold applies, its note, and the Lineup card's line before the first run.
 */
export function gwinnettLineupWords(ruleset: { status?: string | null }, lineups: { gameDayCapture?: string | null }): { holds: GwinnettLineupHold[]; tier?: string; note?: string; firstRun: string } {
  const holds = gwinnettLineupHolds({ rulesetStatus: ruleset.status ?? null, gameDayCapture: lineups.gameDayCapture ?? null });
  const tier = heldLineupTier(holds);
  if (!tier) return { holds, firstRun: "Each run saves the best lineup on FODS by itself and the push lists what changed." };
  const until = gwinnettLineupUntil(holds);
  return {
    holds,
    tier,
    note: `Held for now: every lineup waits for your Approve until ${until} (leagues/baseball/ruleset.v1.json status, leagues/baseball/lineups.json gameDayCapture). Then the file's tier, Auto, is in force: each run saves by itself.`,
    firstRun: `Each run plans the best lineup and, until ${until}, waits for your Approve (the push has the button). After that each run saves it on FODS by itself and the push lists what changed.`,
  };
}

export interface GLeagueLimits {
  gleagueBidMax?: number;
  gleagueMonthMax?: number;
  gleagueBudget?: number;
}
export interface GLeagueRules {
  mustHaveMaxBid?: number;
  seasonBudget?: number;
}

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;

export function gLeagueLimitsLine(limits: GLeagueLimits | undefined, rules: GLeagueRules | undefined): string {
  const bid = limits?.gleagueBidMax;
  const mustHave = rules?.mustHaveMaxBid;
  const season = limits?.gleagueBudget ?? rules?.seasonBudget;
  const month = limits?.gleagueMonthMax;
  const parts: string[] = [];
  if (bid !== undefined) parts.push(`up to ${usd(bid)} a bid${mustHave !== undefined && mustHave !== bid ? ` (${usd(mustHave)} for a must-have)` : ""}`);
  if (season !== undefined) parts.push(`${usd(season)} a season`);
  // The monthly guard is only news when it is not the season's budget itself.
  if (month !== undefined && month !== season) parts.push(`a bid that takes a month past ${usd(month)} waits for your Approve`);
  return parts.length ? `G-League bids ${parts.join(", ")}` : "G-League bids: no limit set";
}

/**
 * The limits in the policy file that no code checks (audit H-03; `@fa/autopilot` NOT_ENFORCED), one line per league
 * that sets one, so the page never shows a number as a protection that is not there. Empty when there is none.
 */
export function notEnforcedLines(leagues: Record<string, { limits: Record<string, unknown> }>, notEnforced: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  for (const [league, p] of Object.entries(leagues)) {
    for (const [limit, why] of Object.entries(notEnforced)) {
      if (why && p.limits[limit] !== undefined) out.push(`${league} ${limit} (${String(p.limits[limit])}): ${why}`);
    }
  }
  return out;
}
