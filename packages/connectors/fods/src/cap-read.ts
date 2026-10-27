/**
 * The salary read (Kyle, Oct 27 2026: salaries from FODS, read in the cloud): My Team (Kyle's payroll, units, picks;
 * verified parser) and the league's Rosters page (every franchise; unverified parser). One browser, two page loads.
 * My Team failing stops the read (a sign-in page is `LoginRequiredError`); the Rosters page failing or reading
 * nothing is kept as an error beside the raw page, so the first real one can be checked against the parser.
 */
import { type FodsBrowser } from "./browser";
import { type FodsCapPage, type FodsRostersPage, parseCapTablePage, parseMyTeamPage, parseRostersPage } from "./cap-page";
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

export async function readLeagueCap(browser: FodsBrowser, opts: { franchises?: readonly string[] } = {}): Promise<LeagueCapRead> {
  const mine = await browser.get(MY_TEAM_URL);
  if (mine.status >= 400) throw new Error(`FODS answered ${mine.status} for My Team`);
  const out: LeagueCapRead = { myTeam: parseMyTeamPage(mine.html), myTeamAt: mine.fetchedAt };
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

/** One team's cap table (unverified page): the units and payroll when it reads like My Team, with the raw page. */
export async function readTeamCapTable(browser: FodsBrowser, teamId: string): Promise<{ page?: FodsCapPage; html: string; at: Date; error?: string }> {
  const res = await browser.get(capTableUrl(teamId));
  if (res.status >= 400) return { html: res.html, at: res.fetchedAt, error: `FODS answered ${res.status} for the cap table` };
  const page = parseCapTablePage(res.html);
  return { page, html: res.html, at: res.fetchedAt, ...(page.units.length ? {} : { error: "no roster units on the cap table page (unverified parser: check the archived page)" }) };
}
