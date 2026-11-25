/**
 * The salary read (Kyle, Oct 27 2026: salaries from FODS, read in the cloud): My Team (Kyle's payroll, units, picks;
 * verified parser) and the league's Rosters page (every franchise; unverified parser). One browser, two page loads.
 * My Team failing stops the read (a sign-in page is `LoginRequiredError`); the Rosters page failing or reading
 * nothing is kept as an error beside the raw page, so the first real one can be checked against the parser.
 * A My Team page whose rows miss its own meters (FODS served 1 row of 13 from Nov 22 2026) takes its contracts from the
 * team's cap table instead (a third load), when that table checks out and matches the meters.
 */
import { type FodsBrowser, LoginRequiredError } from "./browser";
import { type FodsCapPage, FodsCapPageError, type FodsRostersPage, myTeamProblem, parseCapTablePage, parseMyTeamPage, parseRostersPage } from "./cap-page";
import { MY_TEAM_URL, ROSTERS_URL, capTableUrl } from "./urls";

export interface LeagueCapRead {
  myTeam: FodsCapPage;
  myTeamAt: Date;
  /**
   * "cap-table" when My Team's rows did not check out and the contracts (units, seasons, dead money) are the team's cap
   * table's, under My Team's own summary (payroll, space, meters, exceptions): amounts cut down to the $0.1M, no picks.
   */
  myTeamFrom?: "cap-table";
  /** Why My Team's own rows were not used (with `myTeamFrom`). */
  myTeamProblem?: string;
  rosters?: FodsRostersPage;
  rostersAt?: Date;
  /** The Rosters page as served, kept while its parser is unverified. */
  rostersHtml?: string;
  rostersError?: string;
}

/** My Team came back incomplete twice (`myTeamProblem`) and no cap table stood in; `html` is the second page as served. */
export class FodsMyTeamIncompleteError extends Error {
  constructor(
    message: string,
    readonly html: string,
  ) {
    super(message);
    this.name = "FodsMyTeamIncompleteError";
  }
}

/**
 * My Team parsed and checked: the page, or why it does not check out (no active unit, or a meter its rows miss) with
 * the page as read (`partial`: its summary stands, its rows do not) when it has an active unit.
 */
function checkedMyTeam(html: string): { page?: FodsCapPage; partial?: FodsCapPage; problem?: string } {
  try {
    const page = parseMyTeamPage(html);
    const problem = myTeamProblem(page);
    return problem ? { problem, partial: page } : { page };
  } catch (e) {
    if (e instanceof FodsCapPageError) return { problem: e.message };
    throw e;
  }
}

async function loadMyTeam(browser: FodsBrowser) {
  const mine = await browser.get(MY_TEAM_URL);
  if (mine.status >= 400) throw new Error(`FODS answered ${mine.status} for My Team`);
  return { ...mine, ...checkedMyTeam(mine.html) };
}

/**
 * My Team's summary with the cap table's contracts: units, seasons and dead money from the table (its own count and
 * Year Total checked), the active unit's totals from My Team's Total row (exact dollars) when it has them.
 */
export function withCapTableContracts(partial: FodsCapPage, table: FodsCapPage): FodsCapPage {
  const totals = partial.units.find((u) => u.unit === "active")?.totals;
  const units = table.units.map((u) => (u.unit === "active" && totals?.length ? { ...u, totals } : u));
  return {
    ...partial,
    seasons: table.seasons,
    ...(partial.payroll === undefined && table.payroll !== undefined ? { payroll: table.payroll } : {}),
    units,
    ...(table.deadMoney ? { deadMoney: table.deadMoney } : {}),
    ...(table.yearTotals ? { yearTotals: table.yearTotals } : {}),
    ...(table.check ? { check: table.check } : {}),
  };
}

/** The team's cap table standing in for My Team's rows, or why it cannot. */
async function capTableStandIn(browser: FodsBrowser, partial: FodsCapPage | undefined, rosters: FodsRostersPage | undefined): Promise<{ page: FodsCapPage } | { why: string }> {
  if (!partial?.team) return { why: "My Team showed no summary to keep (no active unit or no team name)" };
  const teamId = rosters?.teams.find((t) => t.name === partial.team && t.teamId)?.teamId;
  if (!teamId) return { why: `no cap table link for ${partial.team} on the Rosters page` };
  const res = await browser.get(capTableUrl(teamId));
  if (res.status >= 400) return { why: `FODS answered ${res.status} for the ${partial.team} cap table` };
  const table = parseCapTablePage(res.html);
  const problem = capTableProblem(table);
  if (problem) return { why: `the ${partial.team} cap table: ${problem}` };
  const page = withCapTableContracts(partial, table);
  const still = myTeamProblem(page);
  if (still) return { why: `the ${partial.team} cap table does not match My Team's meters either (${still})` };
  return { page };
}

/**
 * My Team, loaded again once when it does not check out (Nov 22 2026: FODS served the page with 1 row of 13), then its
 * rows taken from the team's cap table (`myTeamFrom`), else refused: nothing is saved, the last good read stands.
 */
export async function readLeagueCap(browser: FodsBrowser, opts: { franchises?: readonly string[] } = {}): Promise<LeagueCapRead> {
  let mine = await loadMyTeam(browser);
  if (!mine.page) mine = await loadMyTeam(browser);
  const league: Omit<LeagueCapRead, "myTeam" | "myTeamAt"> = {};
  try {
    const page = await browser.get(ROSTERS_URL);
    league.rostersAt = page.fetchedAt;
    league.rostersHtml = page.html;
    if (page.status >= 400) throw new Error(`FODS answered ${page.status} for the Rosters page`);
    league.rosters = parseRostersPage(page.html, opts.franchises);
    if (!league.rosters.teams.length) league.rostersError = "the Rosters page parser found no franchise blocks (unverified parser: check the archived page)";
  } catch (e) {
    // Every sign-in stop (the refused and stopped sign-ins are subclasses with their own names: audit BUG-173).
    if (e instanceof LoginRequiredError) throw e;
    league.rostersError = (e as Error).message;
  }
  if (mine.page) return { myTeam: mine.page, myTeamAt: mine.fetchedAt, ...league };
  const standIn = await capTableStandIn(browser, mine.partial, league.rosters);
  if ("page" in standIn) return { myTeam: standIn.page, myTeamAt: mine.fetchedAt, myTeamFrom: "cap-table", myTeamProblem: mine.problem!, ...league };
  throw new FodsMyTeamIncompleteError(`${mine.problem}, on two loads in a row, and ${standIn.why}; nothing was saved, the last good read stands`, mine.html);
}

/** Why a parsed cap table does not check out (no units, or its own count and Year Total check failed), else nothing. */
export function capTableProblem(page: FodsCapPage): string | undefined {
  if (!page.units.length) return "no roster units on the cap table page (check the archived page)";
  if (page.check && !page.check.ok) return `the cap table does not check out: ${page.check.problems.join("; ")}`;
  return undefined;
}

/**
 * Cap tables as a read saved them, each read again from its kept page where the saved page does not check out (the
 * reads before Nov 22 2026 kept every page and parsed none), with why one still fails.
 */
export function rereadCapTables<T extends { teamId: string; page?: FodsCapPage; error?: string }>(teams: readonly T[], html: Readonly<Record<string, string>> | undefined): T[] {
  return teams.map((t) => {
    const raw = html?.[t.teamId];
    if (!raw || (t.page && !capTableProblem(t.page))) return t;
    const page = parseCapTablePage(raw);
    const problem = capTableProblem(page);
    const { error: _old, ...rest } = t;
    return { ...rest, page, ...(problem ? { error: problem } : {}) } as T;
  });
}

/** One team's cap table: the units, the years and the Year Total, with the raw page and why it does not check out. */
export async function readTeamCapTable(browser: FodsBrowser, teamId: string): Promise<{ page?: FodsCapPage; html: string; at: Date; error?: string }> {
  const res = await browser.get(capTableUrl(teamId));
  if (res.status >= 400) return { html: res.html, at: res.fetchedAt, error: `FODS answered ${res.status} for the cap table` };
  const page = parseCapTablePage(res.html);
  const problem = capTableProblem(page);
  return { page, html: res.html, at: res.fetchedAt, ...(problem ? { error: problem } : {}) };
}
