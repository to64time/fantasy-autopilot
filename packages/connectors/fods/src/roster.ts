/**
 * Read part: fetch the Lineup page and turn it into what the rules package checks. Players in the G-League
 * unit (MINORS) are reported separately: they are not part of the daily lineup and the validator must not
 * see them as unassigned.
 */
import type { Period } from "@fa/core";
import { type RosterPlayer, type Ruleset, type SlotAssignment, type Violation, validateLineup } from "@fa/rules";
import { type FetchedPage, type FodsBrowser, isSignInPage, LoginRequiredError } from "./browser";
import { type FodsRosterPlayer, type LineupPage, lineupFromPage, parseLineupPage, positionTokens } from "./lineup-page";
import { lineupUrl } from "./urls";

/** The injury designation the connector reports for a player FODS flags `on_il`; the ruleset's IR eligibleStatuses lists it. */
export const IL_STATUS = "IL";

export interface FodsRosterSnapshot {
  leagueId: string;
  period: Period;
  source: "fods-lineup-page";
  teamId: string;
  /** Main-roster players (starters, bench, IR) as the rules package sees them. */
  players: Array<RosterPlayer & { name: string; fodsSlot: FodsRosterPlayer["slot"] }>;
  /** The G-League unit, outside the daily lineup. */
  minors: FodsRosterPlayer[];
  lineup: SlotAssignment[];
  violations: Violation[];
  /** True when the page's own lineup has no rule errors. */
  ok: boolean;
  fetchedAt: Date;
}

export function toRulesPlayers(page: LineupPage): FodsRosterSnapshot["players"] {
  return page.roster
    .filter((p) => p.slot !== "MINORS")
    .map((p) => ({
      id: p.id,
      name: p.name,
      positions: positionTokens(p.position),
      status: p.onIl ? IL_STATUS : undefined,
      locked: p.locked,
      fodsSlot: p.slot,
    }));
}

export function snapshotFromPage(input: { leagueId: string; season: number; page: LineupPage; ruleset: Ruleset; fetchedAt?: Date }): FodsRosterSnapshot {
  const { page } = input;
  const players = toRulesPlayers(page);
  const lineup = lineupFromPage(page);
  const violations = validateLineup(input.ruleset, players, lineup);
  return {
    leagueId: input.leagueId,
    period: { season: input.season, date: page.date },
    source: "fods-lineup-page",
    teamId: page.teamId,
    players,
    minors: page.roster.filter((p) => p.slot === "MINORS"),
    lineup,
    violations,
    ok: !violations.some((v) => v.severity === "error"),
    fetchedAt: input.fetchedAt ?? new Date(),
  };
}

/** GET the Lineup page for a team and day; throws LoginRequiredError on a sign-in bounce. */
export async function fetchLineupPage(browser: FodsBrowser, ref: { teamId?: string; date?: string } = {}): Promise<{ page: LineupPage; fetched: FetchedPage; url: string }> {
  const url = lineupUrl(ref);
  const fetched = await browser.get(url);
  if (isSignInPage(fetched)) throw new LoginRequiredError(fetched.finalUrl);
  if (fetched.status >= 400) throw new Error(`FODS answered ${fetched.status} for ${url}`);
  return { page: parseLineupPage(fetched.html), fetched, url };
}

export async function importRoster(
  browser: FodsBrowser,
  input: { leagueId: string; season: number; ruleset: Ruleset; teamId?: string; date?: string },
): Promise<FodsRosterSnapshot> {
  const { page, fetched } = await fetchLineupPage(browser, { teamId: input.teamId, date: input.date });
  return snapshotFromPage({ leagueId: input.leagueId, season: input.season, page, ruleset: input.ruleset, fetchedAt: fetched.fetchedAt });
}
