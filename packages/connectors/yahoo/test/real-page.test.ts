/**
 * The connector against a real saved Yahoo team page (Kyle's team 6, Week 6), once it exists at
 * fixtures/hypeseason/yahoo/team-6-w06.html (captured from a signed-in browser and run through
 * `pnpm yahoo:sanitize`). Until the file is there this suite is skipped, so CI stays honest about
 * what has been verified: nothing here is asserted against synthetic markup.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { buildLineupBody, isLoginPage, parseRosterForm, parseTeamPage, residualTokens, rosterFromTeamPage } from "../src/index";

const root = new URL("../../../../", import.meta.url).pathname;
export const REAL_PAGE = `${root}fixtures/hypeseason/yahoo/team-6-w06.html`;
const WEEK = 6;

describe.skipIf(!existsSync(REAL_PAGE))("the real HypeSeason team 6 page (Week 6)", () => {
  const html = existsSync(REAL_PAGE) ? readFileSync(REAL_PAGE, "utf8") : "";
  const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
  const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
  const page = parseTeamPage(html);

  it("carries no crumb or session token", () => {
    expect(residualTokens(html)).toEqual([]);
  });
  it("is a team page, not a login page, with a full 16-man roster and nothing skipped", () => {
    expect(isLoginPage(html)).toBe(false);
    expect(page.loginRequired).toBe(false);
    expect(page.skipped).toEqual([]);
    expect(page.week).toBe(WEEK);
    expect(page.rows).toHaveLength(ruleset.roster.starters.reduce((n, s) => n + s.count, 0) + ruleset.roster.bench + ruleset.roster.ir.count);
    const slots = page.rows.filter((r) => r.slot !== "BN" && r.slot !== "IR").map((r) => r.slot).sort();
    expect(slots).toEqual(["DEF", "K", "QB", "RB", "RB", "TE", "W/R", "W/T", "WR", "WR"]);
    for (const r of page.rows) {
      expect(r.name, r.key).not.toBe("");
      expect(r.key, r.name).toMatch(/^(\d+|DEF:.+)$/);
      if (!r.bye) expect(r.projected, r.name).toBeDefined();
    }
  });
  it("resolves every row to a canonical player and passes the ruleset's roster checks", () => {
    const snap = rosterFromTeamPage({ leagueId: "hypeseason", period: { season: 2026, week: WEEK }, rows: page.rows, ruleset, index });
    expect(snap.unresolved).toEqual([]);
    expect(snap.violations.filter((v) => v.severity === "error")).toEqual([]);
    expect(snap.ok).toBe(true);
    expect(snap.players).toHaveLength(page.rows.length);
  });
  it("has the roster edit form with one slot control per unlocked row, posting to editroster with Save Changes", () => {
    const form = parseRosterForm(html);
    expect(form).toBeDefined();
    expect(form!.action).toMatch(/\/f1\/751011\/6\/editroster/);
    expect(form!.method).toBe("post");
    expect(form!.fields.find((f) => f.name === "crumb")).toEqual({ name: "crumb", value: "" });
    expect(form!.submit).toEqual({ name: "jsubmit", value: "Save Changes" });
    const unlocked = page.rows.filter((r) => !r.locked);
    expect(form!.controls.map((c) => c.key).sort()).toEqual(unlocked.map((r) => r.key).sort());
    for (const c of form!.controls) {
      const row = page.rows.find((r) => r.key === c.key)!;
      const current = c.options.find((o) => o.value === c.current);
      expect(current, `${row.name} current option`).toBeDefined();
      expect([current!.value, current!.label], `${row.name} control shows the page slot`).toContain(row.slot);
      expect(c.options.some((o) => o.value === "BN" || o.label === "BN"), `${row.name} can be benched`).toBe(true);
    }
    // Re-posting what the page shows moves nothing.
    const identity = buildLineupBody(form!, new Map(unlocked.map((r) => [r.key, r.slot])));
    expect(identity.problems).toEqual([]);
    expect(identity.moves).toEqual([]);
    expect([...identity.body.keys()].pop()).toBe("jsubmit");
  });
});
