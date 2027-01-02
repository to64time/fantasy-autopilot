/**
 * Dry-run the Hawks' daily lineup from local files and the free sources (nothing is posted anywhere).
 *
 *   pnpm hawks:today [--roster <capture of Kyle's team> | --page <fods lineup html>]
 *                    [--date YYYY-MM-DD] [--season <end year>] [--baseline]   (--baseline: the v0 availability baseline instead of the fit)
 *
 * The roster: `--roster`, else the newest plan read the worker stored (needs DATABASE_URL), else it stops (audit BUG-034:
 * the Oct 21 2026 capture was the silent default); the printout names it and its date. The season: the date's.
 * Reads the roster from a saved Fantrax getTeamRosterInfo capture (the live platform; the fixture by default) or a
 * saved FODS Lineup page and pulls sportsdataverse's schedule, injuries, depth charts, this and last season's box scores
 * through the worker's own loader (cached in data/raw/nba, DATA_RAW_DIR). A Fantrax roster is planned by the worker's
 * own `planHawksDay` (apps/worker/src/lib/hawks.ts): the same id matching, the newest-wins injury report against the
 * capture's Fantrax tags, the same projection and lineup search (audit BUG-077: this tool had its own copy, reading
 * ESPN's daily file alone). ESPN's live injury list needs the cloud browser, so its daily file stands in, as in the
 * worker when that read fails. docs/FODS-CONNECTOR.md → "Next slices".
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseLineupPage, positionTokens } from "@fa/connector-fods";
import { easternDay, gamesOn, knownTipoff } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { DEPTH_RANK_MINUTES, type DailyPlayer, type NbaIdCrosswalk, type RosPlayerInput, dailyExpectation, nbaAppearances, nbaDayContexts, nbaRestOfSeason, planDailyLineup, resolveNbaIds } from "@fa/planner";
import { requireRuleset } from "@fa/rules";
import { env } from "../apps/worker/src/lib/env";
import { type HawksSources, boxThroughFor, espnInjury, loadHawksSources, newestInjury, planHawksDay } from "../apps/worker/src/lib/hawks";
import { hawksToolRoster } from "./lib/hawks-roster";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const root = process.cwd();
process.env.DATA_RAW_DIR ??= join(root, "data/raw/nba");

async function main(): Promise<void> {
  const season = Number(arg("season", String(env.nbaSeason())));
  const date = arg("date", easternDay(new Date()));
  const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
  const fit = process.argv.includes("--baseline") ? undefined : (JSON.parse(readFileSync(join(root, "fixtures/models/nba-v1.json"), "utf8")) as NbaFit);
  const aliases = JSON.parse(readFileSync(join(root, "leagues/hawks/name-aliases.json"), "utf8")).aliases as Record<string, string>;
  const crosswalk = JSON.parse(readFileSync(join(root, "leagues/hawks/espn-ids.json"), "utf8")) as NbaIdCrosswalk;
  const sources = await loadHawksSources(season);
  sources.ruleset = ruleset;
  const boxRows = [...sources.history.values()].reduce((n, l) => n + l.length, 0);
  console.log(`sources: schedule ${sources.schedule.length} games, rosters ${sources.espnRosters.length}, box ${boxRows} lines, injuries as of ${sources.injuries.asOf}, depth as of ${sources.depth.asOf}`);
  const pagePath = arg("page", "");
  if (pagePath) return fodsDryRun(pagePath, { ruleset, fit, aliases, crosswalk, sources, date });

  const got = await hawksToolRoster(root, arg("roster", "") || undefined);
  console.log(`roster: ${got.label}`);
  const roster = got.roster;
  console.log(`Hawks lineup dry run for ${date} (Fantrax lineup period ${roster.period}, team ${roster.teamId}; ${roster.players.length} players; ruleset ${ruleset.status}; ${fit ? `projection ${fit.version}` : "availability baseline v0"})\n`);
  // Today's games lock by the schedule as they tip off, as in the worker; another day is planned from Fantrax's flags.
  const now = date === easternDay(new Date()) ? new Date() : undefined;
  const plan = planHawksDay({ ruleset, roster, sources, date, aliases, fit, crosswalk, ...(now ? { now } : {}) });
  console.log(plan.text);
  if (fit) {
    console.log("\nrest of season (projection × remaining games; injury rules are assumptions, docs/NBA-MODEL.md):");
    for (const r of plan.ros) console.log(`  ${r.name.padEnd(20)} ${String(r.ros).padStart(7)}  next 7d ${String(r.horizon).padStart(5)} (${r.horizonGames}g)  ${r.note}`);
  }
  console.log("\nNothing was posted.");
}

/** A saved FODS Lineup page (FODS is not live yet): no Fantrax tags, so ESPN's report alone, through the worker's helper. */
function fodsDryRun(pagePath: string, c: { ruleset: ReturnType<typeof requireRuleset>; fit: NbaFit | undefined; aliases: Record<string, string>; crosswalk: NbaIdCrosswalk; sources: HawksSources; date: string }): void {
  const { ruleset, fit, sources, date } = c;
  const page = parseLineupPage(readFileSync(join(root, pagePath), "utf8"));
  const rows = page.roster.map((p) => ({ id: p.id, name: p.name, position: p.position, slot: p.slot === "BENCH" ? "BN" : p.slot, locked: p.locked, onIl: p.onIl, minors: p.slot === "MINORS" }));
  console.log(`Hawks lineup dry run for ${date} (FODS page of ${page.date}; ${rows.length} players; ruleset ${ruleset.status}; ${fit ? `projection ${fit.version}` : "availability baseline v0"})`);
  const day = gamesOn(sources.schedule, date, { regularSeasonOnly: true });
  console.log(`${day.games.length} NBA games on ${date}: ${day.games.map((g) => `${g.away}@${g.home}`).join(", ")}`);
  // FODS uuids (and anyone not in the crosswalk) resolve by name.
  const resolved = resolveNbaIds(rows.map((p) => ({ id: p.id, name: p.name })), sources.espnRosters, { crosswalk: c.crosswalk, aliases: c.aliases });
  const contexts = fit ? nbaDayContexts(sources.schedule, date, [...sources.history.values()].flat(), ruleset) : undefined;
  const players: DailyPlayer[] = [];
  const skipped: string[] = [];
  const rosInputs: RosPlayerInput[] = [];
  for (const p of rows) {
    if (p.minors) continue;
    const m = resolved.get(p.id)!;
    const espn = m.athleteId ? sources.espnRosters.find((r) => r.athleteId === m.athleteId) : undefined;
    const tipoff = espn?.team ? day.teams.get(espn.team) : undefined;
    const history = m.athleteId ? sources.history.get(m.athleteId) ?? [] : [];
    const injury = newestInjury(espnInjury(sources, m.athleteId), undefined, undefined).injury;
    const depthRank = m.athleteId ? sources.depth.byAthlete.get(m.athleteId)?.rank : undefined;
    const appearances = fit && m.athleteId ? nbaAppearances(history, espn?.team, sources.schedule, date, boxThroughFor(sources, date)) : undefined; // as the worker: a lagging box file is no miss (audit BUG-127)
    const e = dailyExpectation({ ruleset, position: positionTokens(p.position)[0] ?? "G", history, tipoff, injury, onIl: p.onIl, depthRank, fit, context: espn?.team ? contexts?.get(espn.team) : undefined, appearances });
    const note = m.athleteId ? `${espn?.team ?? "?"}: ${e.note}` : `no ESPN match (${m.via}); treated as no game`;
    if (!m.athleteId) skipped.push(p.name);
    players.push({ id: p.id, name: p.name, positions: positionTokens(p.position), status: p.onIl ? "IL" : undefined, locked: p.locked, currentSlot: p.slot, expected: e.expected, note, tipoff: knownTipoff(day, espn?.team) });
    rosInputs.push({ id: p.id, name: p.name, team: espn?.team, position: positionTokens(p.position)[0] ?? "G", history, injury, onIl: p.onIl, appearances, priorMinutes: depthRank !== undefined ? DEPTH_RANK_MINUTES[depthRank] ?? 2 : undefined });
  }
  const plan = planDailyLineup(ruleset, players);
  console.log(`\nbest lineup: ${plan.expected.toFixed(1)} expected (current ${plan.currentExpected.toFixed(1)}); ${plan.moves.length} moves; empty-value slots: ${plan.emptyValueSlots.join(", ") || "none"}`);
  for (const s of plan.starters) console.log(`  ${s.slot.padEnd(4)} ${s.player.name.padEnd(20)} ${String(s.player.expected).padStart(6)}  ${s.player.note}`);
  console.log("bench:");
  for (const p of players.filter((x) => !plan.starters.some((s) => s.player.id === x.id))) console.log(`  ${(p.currentSlot === "IR" ? "IR" : "BN").padEnd(4)} ${p.name.padEnd(20)} ${String(p.expected).padStart(6)}  ${p.note}`);
  if (plan.moves.length) console.log("moves: " + plan.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join("; "));
  if (skipped.length) console.log(`unmatched (not on an ESPN roster): ${skipped.join(", ")}`);
  if (fit) {
    console.log("\nrest of season (projection × remaining games; injury rules are assumptions, docs/NBA-MODEL.md):");
    for (const r of nbaRestOfSeason({ ruleset, fit, schedule: sources.schedule, date, players: rosInputs })) console.log(`  ${r.name.padEnd(20)} ${String(r.ros).padStart(7)}  next 7d ${String(r.horizon).padStart(5)} (${r.horizonGames}g)  ${r.note}`);
  }
  const errors = plan.violations.filter((v) => v.severity === "error");
  if (errors.length) console.log("VIOLATIONS: " + errors.map((v) => v.message).join("; "));
  console.log("\nNothing was posted.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
