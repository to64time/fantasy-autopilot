/**
 * Dry-run the Hawks' daily lineup from local files and the free sources (nothing is posted anywhere).
 *
 *   pnpm hawks:today [--roster fixtures/hawks/fantrax/team-roster-2026-10-21.json | --page <fods lineup html>]
 *                    [--date YYYY-MM-DD] [--season 2027] [--baseline]   (--baseline: the v0 availability baseline instead of the fit)
 *
 * Reads the roster from a saved Fantrax getTeamRosterInfo capture (the live platform; the fixture by default) or a
 * saved FODS Lineup page, matches the roster names to ESPN ids,
 * pulls sportsdataverse's schedule, injuries, depth charts, this and last season's box scores (cached in
 * data/raw/nba for a day), builds each player's availability-baseline expectation and prints the best legal
 * lineup with the moves from the page's current one. docs/FODS-CONNECTOR.md → "Next slices".
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseRosterInfo, toRulesRoster } from "@fa/connector-fantrax";
import { parseLineupPage, positionTokens } from "@fa/connector-fods";
import {
  SOURCES,
  easternDay,
  fetchBytes,
  fetchText,
  gamesOn,
  latestNbaDepth,
  latestNbaInjuries,
  type NbaPlayerGame,
  parseCsv,
  parseNbaDepthCharts,
  parseNbaInjuries,
  parseNbaPlayerBox,
  parseNbaRosters,
  parseNbaSchedule,
  parseParquet,
} from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { DEPTH_RANK_MINUTES, type DailyPlayer, type NbaIdCrosswalk, type RosPlayerInput, dailyExpectation, nbaAppearances, nbaDayContexts, nbaRestOfSeason, planDailyLineup, resolveNbaIds } from "@fa/planner";
import { requireRuleset } from "@fa/rules";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const root = process.cwd();
const cacheDir = join(root, "data/raw/nba");
const DAY = 24 * 3_600_000;

async function main(): Promise<void> {
  const season = Number(arg("season", "2027"));
  const date = arg("date", easternDay(new Date()));
  const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
  const fit = process.argv.includes("--baseline") ? undefined : (JSON.parse(readFileSync(join(root, "fixtures/models/nba-v1.json"), "utf8")) as NbaFit);
  const aliases = JSON.parse(readFileSync(join(root, "leagues/hawks/name-aliases.json"), "utf8")).aliases as Record<string, string>;
  const crosswalk = JSON.parse(readFileSync(join(root, "leagues/hawks/espn-ids.json"), "utf8")) as NbaIdCrosswalk;
  // One roster shape for both platforms: id, name, position string, ruleset slot, locked, on IL, and the platform's own
  // "has a game today" hint (Fantrax's opponent cell), used as a cross-check against the ESPN schedule.
  interface RosterRow { id: string; name: string; position: string; slot: string; locked: boolean; onIl: boolean; minors: boolean; platformOpponent?: string }
  let rows: RosterRow[];
  let shown: string;
  const pagePath = arg("page", "");
  if (pagePath) {
    const page = parseLineupPage(readFileSync(join(root, pagePath), "utf8"));
    shown = `FODS page of ${page.date}`;
    rows = page.roster.map((p) => ({ id: p.id, name: p.name, position: p.position, slot: p.slot === "BENCH" ? "BN" : p.slot, locked: p.locked, onIl: p.onIl, minors: p.slot === "MINORS" }));
  } else {
    const rosterPath = arg("roster", "fixtures/hawks/fantrax/team-roster-2026-10-21.json");
    const captured = JSON.parse(readFileSync(join(root, rosterPath), "utf8")) as { responses?: Array<{ data: unknown }> };
    const roster = parseRosterInfo(captured.responses ? captured.responses[0]!.data : captured);
    const rules = toRulesRoster(roster);
    shown = `Fantrax lineup period ${roster.period}, team ${roster.teamId}`;
    rows = roster.players.map((p) => ({ id: p.scorerId, name: p.name, position: p.position, slot: rules.players.find((x) => x.id === p.scorerId)?.currentSlot ?? "", locked: p.locked, onIl: p.status === "ir", minors: p.status === "minors", platformOpponent: p.opponent }));
  }
  console.log(`Hawks lineup dry run for ${date} (${shown}; ${rows.length} players; ruleset ${ruleset.status}; ${fit ? `projection ${fit.version}` : "availability baseline v0"})`);

  const text = async (key: keyof typeof SOURCES, name: string) =>
    (await fetchText(SOURCES[key].url({ season }), { cacheDir, cacheName: name, maxAgeMs: DAY })).text;
  const schedule = parseNbaSchedule(parseCsv(await text("sdvNbaSchedule", `nba_schedule_${season}.csv`)));
  const rosters = parseNbaRosters(parseCsv(await text("sdvNbaRosters", `rosters_${season}.csv`)));
  const boxThis = parseNbaPlayerBox(parseCsv(await text("sdvNbaPlayerBox", `player_box_${season}.csv`)));
  const boxLast = parseNbaPlayerBox(parseCsv((await fetchText(SOURCES.sdvNbaPlayerBox.url({ season: season - 1 }), { cacheDir, cacheName: `player_box_${season - 1}.csv`, maxAgeMs: 30 * DAY })).text));
  const injuries = latestNbaInjuries(parseNbaInjuries(await parseParquet((await fetchBytes(SOURCES.sdvNbaInjuries.url({ season }))).bytes)));
  const depth = latestNbaDepth(parseNbaDepthCharts(await parseParquet((await fetchBytes(SOURCES.sdvNbaDepthCharts.url({ season }))).bytes)));
  console.log(`sources: schedule ${schedule.length} games, rosters ${rosters.length}, box ${boxLast.length}+${boxThis.length} lines, injuries as of ${injuries.asOf}, depth as of ${depth.asOf}`);

  const day = gamesOn(schedule, date, { regularSeasonOnly: true });
  console.log(`${day.games.length} NBA games on ${date}: ${day.games.map((g) => `${g.away}@${g.home}`).join(", ")}`);

  const history = new Map<string, NbaPlayerGame[]>();
  for (const g of [...boxLast, ...boxThis]) {
    const list = history.get(g.athleteId);
    if (list) list.push(g);
    else history.set(g.athleteId, [g]);
  }
  for (const list of history.values()) list.sort((a, b) => a.gameDate.localeCompare(b.gameDate));

  // Fantrax ids resolve through the crosswalk; FODS uuids (and anyone not in it) by name.
  const resolved = resolveNbaIds(rows.map((p) => ({ id: p.id, name: p.name })), rosters, { crosswalk, aliases });
  const contexts = fit ? nbaDayContexts(schedule, date, [...boxLast, ...boxThis], ruleset) : undefined;
  const players: DailyPlayer[] = [];
  const skipped: string[] = [];
  const rosInputs: RosPlayerInput[] = [];
  for (const p of rows) {
    if (p.minors) continue;
    const m = resolved.get(p.id)!;
    const espn = m.athleteId ? rosters.find((r) => r.athleteId === m.athleteId) : undefined;
    const tipoff = espn?.team ? day.teams.get(espn.team) : undefined;
    const e = dailyExpectation({
      ruleset,
      position: positionTokens(p.position)[0] ?? "G",
      history: m.athleteId ? history.get(m.athleteId) ?? [] : [],
      tipoff,
      injury: m.athleteId ? injuries.byAthlete.get(m.athleteId) : undefined,
      onIl: p.onIl,
      depthRank: m.athleteId ? depth.byAthlete.get(m.athleteId)?.rank : undefined,
      fit,
      context: espn?.team ? contexts?.get(espn.team) : undefined,
      appearances: fit && m.athleteId ? nbaAppearances(history.get(m.athleteId) ?? [], espn?.team, schedule, date) : undefined,
    });
    let note = m.athleteId ? `${espn?.team ?? "?"}: ${e.note}` : `no ESPN match (${m.via}); treated as no game`;
    if (!m.athleteId) skipped.push(p.name);
    // Cross-check: the platform's own opponent cell says whether he plays in this period.
    if (p.platformOpponent !== undefined) {
      const platformSaysGame = p.platformOpponent.trim() !== "";
      if (platformSaysGame !== !!tipoff) note += ` [platform ${platformSaysGame ? "shows a game" : "shows no game"}: ${p.platformOpponent.replace(/<br\/?>/g, " ") || "-"}]`;
    }
    players.push({ id: p.id, name: p.name, positions: positionTokens(p.position), status: p.onIl ? "IL" : undefined, locked: p.locked, currentSlot: p.slot, expected: e.expected, note, tipoff });
    const depthRank = m.athleteId ? depth.byAthlete.get(m.athleteId)?.rank : undefined;
    rosInputs.push({ id: p.id, name: p.name, team: espn?.team, position: positionTokens(p.position)[0] ?? "G", history: m.athleteId ? history.get(m.athleteId) ?? [] : [], injury: m.athleteId ? injuries.byAthlete.get(m.athleteId) : undefined, onIl: p.onIl, appearances: fit && m.athleteId ? nbaAppearances(history.get(m.athleteId) ?? [], espn?.team, schedule, date) : undefined, priorMinutes: depthRank !== undefined ? DEPTH_RANK_MINUTES[depthRank] ?? 2 : undefined });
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
    for (const r of nbaRestOfSeason({ ruleset, fit, schedule, date, players: rosInputs })) console.log(`  ${r.name.padEnd(20)} ${String(r.ros).padStart(7)}  next 7d ${String(r.horizon).padStart(5)} (${r.horizonGames}g)  ${r.note}`);
  }
  const errors = plan.violations.filter((v) => v.severity === "error");
  if (errors.length) console.log("VIOLATIONS: " + errors.map((v) => v.message).join("; "));
  const unitHint = players.some((p) => /minutes stand in/.test(p.note)) ? "\nunits are minutes per game until the scoring weights are fitted (pnpm fods:fit-scoring)." : "";
  console.log(unitHint + "\nNothing was posted. The Approve alert and the executor come in the next slice.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
