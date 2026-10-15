/**
 * The plan values the free agents on the rank page in the same `restOfSeason` call as the rosters (`extra`). Guard for
 * that path on an input with a real pool (the Week 5 page, one roster): a free agent's pooled value is the value he gets
 * when he sits on a roster instead, so a pooling bug cannot hide behind a golden whose pool is empty.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type ImportedPlayer } from "@fa/connector-manual";
import { parseTeamPage, rosterFromTeamPage } from "@fa/connector-yahoo";
import { parseCsv, parseGames, parseWeeklyEcr, teamGames } from "@fa/ingest";
import type { PlayerWeekFact } from "@fa/models";
import { type FantasyPosition, fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { type LiveFit, makeForecaster, restOfSeason } from "../src/index";

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const fit = JSON.parse(readFileSync(`${root}fixtures/models/nfl-v1.json`, "utf8")) as LiveFit;
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const games = parseGames(parseCsv(readFileSync(`${root}fixtures/ingest/games-2026-w01-w06.csv`, "utf8")));
const ecr = parseWeeklyEcr(parseCsv(readFileSync(`${root}fixtures/ingest/fp-weekly-2026-10-10.csv`, "utf8")));
const page = parseTeamPage(readFileSync(`${root}fixtures/hypeseason/yahoo/team-6-w05.html`, "utf8"));
const snap = rosterFromTeamPage({ leagueId: "hypeseason", period: { season: 2026, week: 5 }, rows: page.rows, ruleset, index });
const base = {
  leagueId: "hypeseason", ruleset, fit, index, period: { season: 2026, week: 5 }, now: new Date("2026-10-10T18:00:00Z"),
  rosters: new Map([[6, snap.players]]), myTeam: 6, factsThisSeason: [] as PlayerWeekFact[], factsLastSeason: [] as PlayerWeekFact[],
  ecr, injuries: [], teamGames: teamGames(games.filter((g) => g.season === 2026)), draws: 200,
};

describe("the free-agent pool valued in one rest-of-season call", () => {
  // The pool exactly as finishPlan builds it: ranked this week, not rostered, not K or DEF.
  const rostered = new Set(snap.players.map((p) => p.id));
  const pool: Array<{ id: string; name: string; position: FantasyPosition; team?: string }> = [];
  for (const [id, r] of makeForecaster(base).ecrById) {
    if (rostered.has(id) || r.position === "K" || r.position === "DEF") continue;
    pool.push({ id, name: index.get(id)?.name ?? r.name, position: r.position, team: index.get(id)?.team ?? r.team });
  }
  const pooled = restOfSeason(base, { extra: pool }).players;

  it("is a real pool, every member valued", () => {
    expect(pool.length).toBeGreaterThan(100);
    for (const p of pool) expect(pooled.has(p.id)).toBe(true);
    expect(pool.filter((p) => (pooled.get(p.id)?.total ?? 0) > 0).length).toBeGreaterThan(pool.length / 2);
  });

  it("gives each free agent the value he gets on a roster", () => {
    const sample = (["QB", "RB", "WR", "TE"] as const).flatMap((pos) => pool.filter((p) => p.position === pos).slice(0, 3));
    expect(sample.length).toBe(12);
    for (const p of sample) {
      const asRostered: ImportedPlayer = { ...p, positions: [p.position], slot: "BN", bye: false, matchedVia: "test" };
      const solo = restOfSeason({ ...base, rosters: new Map([...base.rosters, [3, [asRostered]]]) }).players.get(p.id)!;
      expect(pooled.get(p.id), p.name).toEqual(solo);
    }
  });
});
