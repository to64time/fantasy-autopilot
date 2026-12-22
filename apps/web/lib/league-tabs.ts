/**
 * A league's tabs (audit U-04, Kyle Dec 21 2026: "do all 4", item 4 "group the tabs so the page is easier to use on
 * your phone"). The Hawks had 17 tabs in one sideways strip, about four on a phone's screen at once, so their pages are
 * in five groups: a row of the groups, and under it the pages of one group. Every page keeps its address. The football
 * team (7 tabs) and the baseball team (5) keep one strip.
 */
export type TabLink = { href: string; label: string };
export type TabGroup = { label: string; links: TabLink[] };
export type LeagueTabs = { kind: "flat"; links: TabLink[] } | { kind: "grouped"; groups: TabGroup[] };

/** The tabs of one league, by its sport. `base` is `/l/<league>`, its own page ("This week" or "To-do"). */
export function leagueTabs(sport: string, base: string): LeagueTabs {
  // The baseball team (Dec 11 2026): only the pages built for it; the NFL and Hawks pages do not apply.
  if (sport === "mlb") {
    return {
      kind: "flat",
      links: [
        { href: base, label: "To-do" },
        { href: `${base}/lineup`, label: "Lineup" },
        { href: "/baseball", label: "Desk" },
        { href: `${base}/activity`, label: "Activity" },
        { href: `${base}/settings`, label: "Settings" },
      ],
    };
  }
  if (sport === "nba") {
    // In the order a tanking season uses them: the day's games, the trade desk to the Jan 15 deadline, the money, the
    // seasons ahead, then the rest. A group's first page is the one opened most.
    return {
      kind: "grouped",
      groups: [
        { label: "Week", links: [{ href: base, label: "This week" }, { href: `${base}/lineup`, label: "Lineup" }, { href: `${base}/matchup`, label: "Matchup" }] },
        { label: "Trades", links: [{ href: `${base}/trades`, label: "Trades" }, { href: `${base}/deadline`, label: "Deadline" }, { href: `${base}/brainstorm`, label: "Brainstorm" }, { href: `${base}/league`, label: "League" }] },
        { label: "Money", links: [{ href: `${base}/cap`, label: "Cap" }, { href: `${base}/contracts`, label: "Contracts" }] },
        { label: "Future", links: [{ href: `${base}/tank`, label: "Tank" }, { href: `${base}/odds`, label: "Odds" }, { href: `${base}/draft`, label: "Draft" }, { href: `${base}/plan`, label: "Plan" }] },
        { label: "More", links: [{ href: `${base}/admin`, label: "Admin" }, { href: `${base}/scorecard`, label: "Scorecard" }, { href: `${base}/activity`, label: "Activity" }, { href: `${base}/settings`, label: "Settings" }] },
      ],
    };
  }
  return {
    kind: "flat",
    links: [
      { href: base, label: "This week" },
      { href: `${base}/lineup`, label: "Lineup" },
      { href: `${base}/matchup`, label: "Matchup" },
      { href: `${base}/trades`, label: "Trades" },
      { href: `${base}/scorecard`, label: "Scorecard" },
      { href: `${base}/activity`, label: "Activity" },
      { href: `${base}/settings`, label: "Settings" },
    ],
  };
}

/** Whether `href` is the page at `path`: an `exact` link only itself, any other its own pages under it too. */
export function isCurrent(href: string, path: string, exact: readonly string[] = []): boolean {
  return href === "/" || exact.includes(href) ? path === href : path === href || path.startsWith(`${href}/`);
}

/** The group holding the page at `path` (an activity row's page is in Activity's group), or -1 when none does. */
export function groupOf(groups: readonly TabGroup[], path: string, exact: readonly string[] = []): number {
  return groups.findIndex((g) => g.links.some((l) => isCurrent(l.href, path, exact)));
}
