/**
 * A new NFL season's first plans (audit BUG-048): before the first kickoff nflverse has not published this season's
 * stats and injury files, and a 404 on them is planned as empty and said in the plan's notes; after it, a 404 still
 * fails the run. The downloads are the context test's cache files; the three missing ones answer 404 here.
 */
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseScrape, rosterFromScrape } from "@fa/connector-manual";
import { leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";

const season = 2026;
const missing = vi.hoisted(() => new Set<string>());

vi.mock("@fa/ingest", async (importOriginal) => {
  const real = await importOriginal<typeof import("@fa/ingest")>();
  return {
    ...real,
    fetchText: vi.fn(async (url: string, opts: Parameters<typeof real.fetchText>[1]) => {
      if (missing.has(url)) throw new real.HttpStatusError(`GET ${url} -> 404 Not Found`, 404);
      return real.fetchText(url, opts);
    }),
  };
});

const { SOURCES, saveSnapshot } = await import("@fa/ingest");
const { buildPlanInput } = await import("../src/lib/context");
const { planWeek } = await import("@fa/planner");

const root = new URL("../../../", import.meta.url).pathname;
const cacheFiles: Record<string, string> = {
  [`nflverseSchedule-${season}.csv`]: "fixtures/ingest/games-2026-w01-w06.csv",
  [`nflversePlayerWeek-${season - 1}.csv`]: "fixtures/worker/stats-player-week-2025.csv",
  [`nflverseTeamWeek-${season - 1}.csv`]: "fixtures/worker/stats-team-week-2025.csv",
  [`fantasyprosWeekly-${season}.csv`]: "fixtures/ingest/fp-weekly-2026-10-10.csv",
  [`fantasyprosRos-${season}.csv`]: "fixtures/ingest/fp-ros-2026-10-30.csv",
};
const leagueFile = (JSON.parse(readFileSync(`${root}leagues/leagues.json`, "utf8")) as { leagues: Array<{ id: string; myTeam: number; rulesetPath: string; fitPath: string; schedule: Record<string, Array<[number, number]>> }> }).leagues[0]!;
const cfg = { id: leagueFile.id, myTeam: leagueFile.myTeam, rulesetPath: `${root}${leagueFile.rulesetPath}`, fitPath: `${root}${leagueFile.fitPath}`, schedule: leagueFile.schedule };

let rawDir: string;
let handle: Awaited<ReturnType<typeof openMemoryDb>>;

beforeAll(async () => {
  rawDir = mkdtempSync(join(tmpdir(), "fa-worker-season-"));
  for (const [name, src] of Object.entries(cacheFiles)) copyFileSync(`${root}${src}`, join(rawDir, name));
  process.env.DATA_RAW_DIR = rawDir;
  process.env.SEASON = String(season);
  for (const key of ["nflversePlayerWeek", "nflverseTeamWeek", "nflverseInjuries"] as const) missing.add(SOURCES[key].url({ season }));
  handle = await openMemoryDb();
  const index = indexFromCrosswalkFile(fixtureCrosswalkPath(season));
  const ruleset = requireRuleset(JSON.parse(readFileSync(cfg.rulesetPath, "utf8")));
  const rows = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
  const rosters = Object.fromEntries([...new Set(rows.map((r) => r.team))].map((t) => [String(t), rosterFromScrape({ leagueId: cfg.id, season, team: t, rows, ruleset, index }).players]));
  await handle.db.insert(leagues).values({ id: cfg.id, name: "HypeSeason", sport: "nfl", platform: "yahoo", settings: { automation: { set_lineup: "observe" } } });
  await saveSnapshot(handle.db, { leagueId: cfg.id, source: "yahoo-browser", kind: "roster-import", periodKey: "2026-w01", fetchedAt: new Date("2026-09-01T20:00:00Z"), payload: { rosters } });
});
afterAll(async () => {
  await handle.close();
  rmSync(rawDir, { recursive: true, force: true });
});

describe("a new NFL season before its first kickoff (audit BUG-048)", () => {
  it("plans week 1 with this season's stats and injuries empty, last season's as the prior, and says so", async () => {
    const now = new Date("2026-09-02T16:00:00Z"); // a week before the Sept 9 opener
    const input = await buildPlanInput(handle.db, cfg, 1, now);
    expect(input.factsThisSeason).toEqual([]);
    expect(input.injuries).toEqual([]);
    expect(input.factsLastSeason.length).toBeGreaterThan(1000);
    expect(input.inputNotes).toEqual([
      "nflverse's player stats file for 2026 is not published yet (the season has not kicked off): planned as empty, with 2025's as the prior.",
      "nflverse's team stats file for 2026 is not published yet (the season has not kicked off): planned as empty, with 2025's as the prior.",
      "nflverse's injury report for 2026 is not published yet (the season has not kicked off): planned as empty.",
    ]);
    // An empty file is no stale input: it is aged from this run.
    expect(input.inputAges.find((a) => a.source === "nflverseInjuries")!.fetchedAt).toEqual(now);
    const plan = planWeek(input);
    expect(plan.notes.slice(0, 3)).toEqual(input.inputNotes);
  });

  it("after the first kickoff a missing file fails the run, as before", async () => {
    await expect(buildPlanInput(handle.db, cfg, 2, new Date("2026-09-16T16:00:00Z"))).rejects.toThrow(/404 Not Found/);
  });
});
