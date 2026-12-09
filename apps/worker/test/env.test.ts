import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { env, findRepoRoot, mlbSeasonAt, nflSeasonAt, repoFile } from "../src/lib/env";

const root = resolve(new URL("../../../", import.meta.url).pathname);

describe("the MLB season", () => {
  it("is the year played, and from November the next one (Pacific dates)", () => {
    expect(mlbSeasonAt(new Date("2026-12-08T22:00:00Z"))).toBe(2027);
    expect(mlbSeasonAt(new Date("2026-10-31T20:00:00Z"))).toBe(2026);
    expect(mlbSeasonAt(new Date("2026-11-01T06:30:00Z"))).toBe(2026); // Oct 31, 11:30 PM PDT
    expect(mlbSeasonAt(new Date("2027-04-01T19:00:00Z"))).toBe(2027);
  });
});

describe("repo root", () => {
  it("is found from the repo root, from apps/worker and from a deeper directory", () => {
    expect(findRepoRoot(root)).toBe(root);
    expect(findRepoRoot(join(root, "apps", "worker"))).toBe(root);
    expect(findRepoRoot(join(root, "apps", "worker", "src", "trigger"))).toBe(root);
  });
  it("is undefined outside the repo, and FA_ROOT wins when set", () => {
    const tmp = mkdtempSync(join(tmpdir(), "fa-env-"));
    try {
      expect(findRepoRoot(tmp)).toBeUndefined();
      const before = process.env.FA_ROOT;
      process.env.FA_ROOT = tmp;
      expect(env.root()).toBe(tmp);
      expect(repoFile("leagues/leagues.json")).toBe(join(tmp, "leagues", "leagues.json"));
      expect(repoFile("/abs/file.json")).toBe("/abs/file.json");
      if (before === undefined) delete process.env.FA_ROOT; else process.env.FA_ROOT = before;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
  it("resolves the files the jobs read from the repo root when run there", () => {
    const before = process.env.FA_ROOT;
    delete process.env.FA_ROOT;
    expect(env.root()).toBe(root);
    expect(env.leaguesFile()).toBe(join(root, "leagues", "leagues.json"));
    if (before !== undefined) process.env.FA_ROOT = before;
  });
  it("needs NTFY_TOPIC only while ntfy is on (audit BUG-103)", () => {
    const saved = { topic: process.env.NTFY_TOPIC, on: process.env.NTFY_ON };
    try {
      delete process.env.NTFY_TOPIC;
      delete process.env.NTFY_ON;
      expect(env.ntfyTopic()).toBe("");
      process.env.NTFY_ON = "1";
      expect(() => env.ntfyTopic()).toThrow(/NTFY_TOPIC/);
    } finally {
      for (const [k, v] of [["NTFY_TOPIC", saved.topic], ["NTFY_ON", saved.on]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
  it("reads SEASON and YAHOO_TEAMS with a validity check: empty is unset, never 0; anything else but a whole number throws (audit BUG-226)", () => {
    const saved = { season: process.env.SEASON, teams: process.env.YAHOO_TEAMS };
    try {
      for (const unset of [undefined, "", "  "]) {
        if (unset === undefined) delete process.env.SEASON;
        else process.env.SEASON = unset;
        // Unset: the date's NFL season, rolling in March (the league year), so Jan 2027 is still 2026.
        expect(env.season(new Date("2026-11-24T20:00:00Z"))).toBe(2026);
        expect(env.season(new Date("2027-01-10T20:00:00Z"))).toBe(2026);
        expect(env.season(new Date("2027-09-10T20:00:00Z"))).toBe(2027);
      }
      expect(nflSeasonAt(new Date("2027-03-01T08:30:00Z"))).toBe(2027); // Mar 1, 00:30 PST
      expect(nflSeasonAt(new Date("2027-03-01T07:30:00Z"))).toBe(2026); // still Feb 28 in Pacific time
      process.env.SEASON = "2026";
      expect(env.season(new Date("2027-09-10T20:00:00Z"))).toBe(2026);
      for (const bad of ["0", "abc", "2026.5", "-2026"]) {
        process.env.SEASON = bad;
        expect(() => env.season()).toThrow(/SEASON/);
      }
      for (const unset of [undefined, ""]) {
        if (unset === undefined) delete process.env.YAHOO_TEAMS;
        else process.env.YAHOO_TEAMS = unset;
        expect(env.yahooTeams()).toBe(12);
      }
      process.env.YAHOO_TEAMS = "10";
      expect(env.yahooTeams()).toBe(10);
      for (const bad of ["0", "twelve", "-3"]) {
        process.env.YAHOO_TEAMS = bad;
        expect(() => env.yahooTeams()).toThrow(/YAHOO_TEAMS/);
      }
    } finally {
      for (const [k, v] of [["SEASON", saved.season], ["YAHOO_TEAMS", saved.teams]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
  it("plans the date's NBA season, rolling in July, unless NBA_SEASON overrides it, and says when that disagrees (audit BUG-098)", () => {
    const saved = process.env.NBA_SEASON;
    try {
      delete process.env.NBA_SEASON;
      expect(env.nbaSeason(new Date("2026-11-19T20:00:00Z"))).toBe(2027);
      expect(env.nbaSeason(new Date("2027-06-30T20:00:00Z"))).toBe(2027);
      expect(env.nbaSeason(new Date("2027-07-01T20:00:00Z"))).toBe(2028);
      // July 1, 00:30 UTC is still June 30 in Pacific time.
      expect(env.nbaSeason(new Date("2027-07-01T00:30:00Z"))).toBe(2027);
      expect(env.nbaSeasonMismatch(new Date("2027-10-20T20:00:00Z"))).toBeUndefined();
      process.env.NBA_SEASON = "2027";
      expect(env.nbaSeason(new Date("2027-10-20T20:00:00Z"))).toBe(2027);
      expect(env.nbaSeasonMismatch(new Date("2027-10-20T20:00:00Z"))).toMatch(/NBA_SEASON is 2027 but today's date is in the 2028 season \(2027-28\)/);
      expect(env.nbaSeasonMismatch(new Date("2026-11-19T20:00:00Z"))).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env.NBA_SEASON;
      else process.env.NBA_SEASON = saved;
    }
  });
});
