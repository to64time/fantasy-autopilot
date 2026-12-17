/**
 * The G-League sentence of the Autopilot page's limits (audit B-34, Dec 17 2026), from the data the engine reads:
 * `leagues/autopilot.json` limits (the per-bid and monthly guards lift a bid to Approve, the season budget refuses
 * it: `@fa/autopilot` decide) and `leagues/hawks/front-office.json` gLeague (the must-have ceiling and the season's
 * budget the bidder plans with). The page used to print only the per-bid and monthly guards, which read as a looser
 * rule than Kyle's "$15k a player, $25k for a must-have, the full $100k each season". Pure, so it is tested.
 */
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
