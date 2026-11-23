/**
 * The salary read (Kyle, Oct 27 2026: salaries from FODS, read in the cloud): My Team (Kyle's payroll, units, picks;
 * verified parser) and the league's Rosters page (every franchise; unverified parser). One browser, two page loads.
 * My Team failing stops the read (a sign-in page is `LoginRequiredError`); the Rosters page failing or reading
 * nothing is kept as an error beside the raw page, so the first real one can be checked against the parser.
 */
import { type FodsBrowser } from "./browser";
import { type FodsCapPage, FodsCapPageError, type FodsRostersPage, myTeamProblem, parseCapTablePage, parseMyTeamPage, parseRostersPage } from "./cap-page";
import { MY_TEAM_URL, ROSTERS_URL, capTableUrl } from "./urls";

export interface LeagueCapRead {
  myTeam: FodsCapPage;
  myTeamAt: Date;
  rosters?: FodsRostersPage;
  rostersAt?: Date;
  /** The Rosters page as served, kept while its parser is unverified. */
  rostersHtml?: string;
  rostersError?: string;
}

/** My Team came back incomplete twice (`myTeamProblem`); `html` is the second page as served, kept for a look. */
export class FodsMyTeamIncompleteError extends Error {
  constructor(
    message: string,
    readonly html: string,
  ) {
    super(message);
    this.name = "FodsMyTeamIncompleteError";
  }
}

/** My Team parsed and checked: the page, or why it does not check out (no active unit, or a meter its rows miss). */
function checkedMyTeam(html: string): { page?: FodsCapPage; problem?: string } {
  try {
    const page = parseMyTeamPage(html);
    const problem = myTeamProblem(page);
    return problem ? { problem } : { page };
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
 * My Team, loaded again once when it does not check out (Nov 22 2026: a page that ended after its first row), and
 * refused when the second load does not either: nothing is saved, so the contracts board keeps the last good read.
 */
export async function readLeagueCap(browser: FodsBrowser, opts: { franchises?: readonly string[] } = {}): Promise<LeagueCapRead> {
  let mine = await loadMyTeam(browser);
  if (!mine.page) mine = await loadMyTeam(browser);
  if (!mine.page) throw new FodsMyTeamIncompleteError(`${mine.problem}, on two loads in a row; nothing was saved, the last good read stands`, mine.html);
  const out: LeagueCapRead = { myTeam: mine.page, myTeamAt: mine.fetchedAt };
  try {
    const page = await browser.get(ROSTERS_URL);
    out.rostersAt = page.fetchedAt;
    out.rostersHtml = page.html;
    if (page.status >= 400) throw new Error(`FODS answered ${page.status} for the Rosters page`);
    out.rosters = parseRostersPage(page.html, opts.franchises);
    if (!out.rosters.teams.length) out.rostersError = "the Rosters page parser found no franchise blocks (unverified parser: check the archived page)";
  } catch (e) {
    if ((e as Error).name === "LoginRequiredError") throw e;
    out.rostersError = (e as Error).message;
  }
  return out;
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
