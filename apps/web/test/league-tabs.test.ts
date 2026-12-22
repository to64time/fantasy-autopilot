/**
 * The Hawks' tabs in groups (audit U-04, Dec 21 2026): five groups that fit a phone's width, every page of the league in
 * exactly one, the group of the page you are on open when it loads. The football and baseball teams keep one strip.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { groupOf, isCurrent, leagueTabs } from "../lib/league-tabs";

vi.stubGlobal("React", React);
const nav = vi.hoisted(() => ({ path: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path }));
const { TabGroups } = await import("../components/TabGroups");

const leagueDir = join(import.meta.dirname, "..", "app", "l", "[league]");
/** Every page of a league's layout: its own page and each folder with a page.tsx (an activity row's page sits under Activity). */
const pages = ["", ...readdirSync(leagueDir).filter((d) => statSync(join(leagueDir, d)).isDirectory() && readdirSync(join(leagueDir, d)).includes("page.tsx"))];

const hawks = leagueTabs("nba", "/l/hawks");
if (hawks.kind !== "grouped") throw new Error("the Hawks' tabs are grouped");
const groups = hawks.groups;

describe("the Hawks' tab groups (audit U-04)", () => {
  it("hold every page of the league once, and nothing else", () => {
    const hrefs = groups.flatMap((g) => g.links.map((l) => l.href));
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect([...hrefs].sort()).toEqual(pages.map((p) => (p ? `/l/hawks/${p}` : "/l/hawks")).sort());
  });

  it("fit a phone: five short group names, at most four pages in each", () => {
    expect(groups.map((g) => g.label)).toEqual(["Week", "Trades", "Money", "Future", "More"]);
    for (const g of groups) {
      expect(g.label.length).toBeLessThanOrEqual(6);
      expect(g.links.length).toBeGreaterThanOrEqual(2);
      expect(g.links.length).toBeLessThanOrEqual(4);
    }
    // The pages Kyle opens most lead their groups: the week, the trades, the cap and the tank.
    expect(groups.map((g) => g.links[0]!.label)).toEqual(["This week", "Trades", "Cap", "Tank", "Admin"]);
  });

  it("find the group of the page you are on", () => {
    const exact = ["/l/hawks"];
    expect(groupOf(groups, "/l/hawks", exact)).toBe(0);
    expect(groupOf(groups, "/l/hawks/matchup", exact)).toBe(0);
    expect(groupOf(groups, "/l/hawks/deadline", exact)).toBe(1);
    expect(groupOf(groups, "/l/hawks/contracts", exact)).toBe(2);
    expect(groupOf(groups, "/l/hawks/plan", exact)).toBe(3);
    expect(groupOf(groups, "/l/hawks/activity/42", exact)).toBe(4);
    expect(groupOf(groups, "/l/hawks/nowhere", exact)).toBe(-1);
    // The league's own page matches only itself, not every page under it.
    expect(isCurrent("/l/hawks", "/l/hawks/tank", exact)).toBe(false);
    expect(isCurrent("/l/hawks/tank", "/l/hawks/tanking", exact)).toBe(false);
  });

  it("open the page's group with the page marked, and switch groups with buttons, not links", () => {
    nav.path = "/l/hawks/odds";
    const html = renderToStaticMarkup(React.createElement(TabGroups, { label: "League", groups, exact: ["/l/hawks"] }));
    const buttons = [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map((m) => ({ attrs: m[1]!, label: m[2]! }));
    expect(buttons.map((b) => b.label)).toEqual(["Week", "Trades", "Money", "Future", "More"]);
    for (const b of buttons) expect(b.attrs).toContain('type="button"');
    expect(buttons.filter((b) => b.attrs.includes('aria-expanded="true"')).map((b) => b.label)).toEqual(["Future"]);
    expect(buttons.filter((b) => b.attrs.includes('aria-current="true"')).map((b) => b.label)).toEqual(["Future"]);
    const links = [...html.matchAll(/<a([^>]*)>([^<]*)<\/a>/g)].map((m) => ({ attrs: m[1]!, label: m[2]! }));
    expect(links.map((l) => l.label)).toEqual(["Tank", "Odds", "Draft", "Plan"]);
    expect(links.filter((l) => l.attrs.includes('aria-current="page"')).map((l) => l.label)).toEqual(["Odds"]);
    // The pages' row is the one the buttons control.
    const controls = /aria-controls="([^"]+)"/.exec(buttons[0]!.attrs)?.[1];
    expect(html).toContain(`id="${controls}"`);
  });

  it("open the first group on a page no group holds, with nothing marked", () => {
    nav.path = "/l/hawks/nowhere";
    const html = renderToStaticMarkup(React.createElement(TabGroups, { label: "League", groups, exact: ["/l/hawks"] }));
    expect(html).not.toContain('aria-current="');
    expect([...html.matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((m) => m[1])).toEqual(["This week", "Lineup", "Matchup"]);
  });

  it("are styled: one row that never scrolls, the open group underlined", () => {
    const css = readFileSync(join(import.meta.dirname, "..", "app", "globals.css"), "utf8");
    expect(css).toMatch(/\.tg-row \{ display: grid;/);
    expect(css).toMatch(/\.tg-group\[aria-expanded="true"\] \{[^}]*border-bottom-color: #FFFFFF/);
    expect(css).toMatch(/\.tg-pages \{ display: flex; flex-wrap: wrap;/);
    const layout = readFileSync(join(leagueDir, "layout.tsx"), "utf8");
    expect(layout).toContain("<TabGroups ");
  });
});

describe("the other teams' tabs", () => {
  it("stay one strip: the football team's seven, the baseball team's five", () => {
    const nfl = leagueTabs("nfl", "/l/hypeseason");
    expect(nfl.kind).toBe("flat");
    if (nfl.kind === "flat") expect(nfl.links.map((l) => l.label)).toEqual(["This week", "Lineup", "Matchup", "Trades", "Scorecard", "Activity", "Settings"]);
    const mlb = leagueTabs("mlb", "/l/gwinnett");
    expect(mlb.kind).toBe("flat");
    if (mlb.kind === "flat") expect(mlb.links.map((l) => l.href)).toEqual(["/l/gwinnett", "/l/gwinnett/lineup", "/baseball", "/l/gwinnett/activity", "/l/gwinnett/settings"]);
  });
});
