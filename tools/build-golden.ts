/**
 * Builds fixtures/hypeseason/golden-2026.json: Yahoo's posted points for every HypeSeason-league
 * player-week saved by the ATMFL repo, next to the raw nflverse box-score rows for the same
 * player-week. The golden test re-scores those rows and must match Yahoo to the cent.
 *
 * Usage (files from https://github.com/nflverse/nflverse-data/releases and
 * https://github.com/dynastyprocess/data/tree/master/files):
 *   pnpm golden:build --atmfl ../atmfl --nflverse ./data/raw
 * where ./data/raw holds stats_player_week_2026.csv, stats_team_week_2026.csv, games.csv, db_playerids.csv.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parse } from "csv-parse/sync";
import { defensiveFumbleReturnTds, opponentScore, type CsvRow } from "@fa/data-nflverse";

const SEASON = 2026;

/** Games whose Yahoo points were saved mid-game; their rows can't be a golden reference. */
const EXCLUDED_GAMES = [
  { week: 4, teams: ["ATL", "NO"], reason: "Monday night game still in progress when the ATMFL repo saved Yahoo's Week 4 points" },
];

const DEF_TEAMS: Record<string, string> = {
  Cardinals: "ARI", Falcons: "ATL", Ravens: "BAL", Bills: "BUF", Panthers: "CAR", Bears: "CHI",
  Bengals: "CIN", Browns: "CLE", Cowboys: "DAL", Broncos: "DEN", Lions: "DET", Packers: "GB",
  Texans: "HOU", Colts: "IND", Jaguars: "JAX", Chiefs: "KC", Raiders: "LV", Chargers: "LAC",
  Rams: "LA", Dolphins: "MIA", Vikings: "MIN", Patriots: "NE", Saints: "NO", Giants: "NYG",
  Jets: "NYJ", Eagles: "PHI", Steelers: "PIT", "49ers": "SF", Seahawks: "SEA", Buccaneers: "TB",
  Titans: "TEN", Commanders: "WAS",
  // Yahoo sometimes labels a defense by city instead of nickname.
  Arizona: "ARI", Atlanta: "ATL", Baltimore: "BAL", Buffalo: "BUF", Carolina: "CAR", Chicago: "CHI",
  Cincinnati: "CIN", Cleveland: "CLE", Dallas: "DAL", Denver: "DEN", Detroit: "DET", "Green Bay": "GB",
  Houston: "HOU", Indianapolis: "IND", Jacksonville: "JAX", "Kansas City": "KC", "Las Vegas": "LV",
  Miami: "MIA", Minnesota: "MIN", "New England": "NE", "New Orleans": "NO", Philadelphia: "PHI",
  Pittsburgh: "PIT", "San Francisco": "SF", Seattle: "SEA", "Tampa Bay": "TB", Tennessee: "TEN",
  Washington: "WAS",
};

const PLAYER_COLUMNS = [
  "player_id", "player_display_name", "position", "position_group", "team", "week",
  "attempts", "completions", "passing_yards", "passing_tds", "passing_interceptions", "passing_2pt_conversions",
  "carries", "rushing_yards", "rushing_tds", "rushing_2pt_conversions",
  "targets", "receptions", "receiving_yards", "receiving_tds", "receiving_2pt_conversions",
  "special_teams_tds", "fumble_recovery_tds", "sack_fumbles_lost", "rushing_fumbles_lost", "receiving_fumbles_lost",
  "fg_made_0_19", "fg_made_20_29", "fg_made_30_39", "fg_made_40_49", "fg_made_50_59", "fg_made_60_",
  "fg_missed_0_19", "fg_missed_20_29", "fg_missed_30_39", "fg_missed_40_49", "fg_missed_50_59", "fg_missed_60_",
  "pat_made", "pat_missed",
];
const TEAM_COLUMNS = [
  "team", "week", "opponent_team", "def_sacks", "def_interceptions", "fumble_recovery_opp", "def_tds",
  "def_safeties", "def_punt_blocks", "def_fg_blocks", "def_pat_blocks", "special_teams_tds", "def_2pt_made",
];

const pick = (row: CsvRow, cols: string[]) => Object.fromEntries(cols.map((c) => [c, row[c] ?? ""]));
const readCsv = (path: string): CsvRow[] => parse(readFileSync(path, "utf8"), { columns: true, skip_empty_lines: true });
const norm = (name: string) =>
  name.toLowerCase().replace(/[.']/g, "").replace(/-/g, " ").replace(/\b(jr|sr|ii|iii|iv|v)\b/g, "").replace(/\s+/g, " ").trim();

const { values } = parseArgs({
  options: {
    atmfl: { type: "string", default: "../atmfl" },
    nflverse: { type: "string", default: "./data/raw" },
    out: { type: "string", default: "fixtures/hypeseason/golden-2026.json" },
  },
});
const atmfl = values.atmfl!;
const raw = values.nflverse!;

const players = readCsv(join(raw, `stats_player_week_${SEASON}.csv`)).filter((r) => r.season_type === "REG");
const teams = readCsv(join(raw, `stats_team_week_${SEASON}.csv`)).filter((r) => r.season_type === "REG");
const games = readCsv(join(raw, "games.csv"));
const ids = readCsv(join(raw, "db_playerids.csv"));
const lineups = readCsv(join(atmfl, "data/yahoo/lineups_2026.csv"));
const yahooNames = new Map(
  readFileSync(join(atmfl, "data/yahoo/players_rostered.psv"), "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => l.split("|").slice(0, 2) as [string, string]),
);

const yahooToGsis = new Map<string, string>();
for (const r of ids) if (r.yahoo_id && r.gsis_id && r.gsis_id !== "NA") yahooToGsis.set(r.yahoo_id, r.gsis_id);
const byName = new Map<string, Set<string>>();
for (const r of players) {
  const key = norm(r.player_display_name ?? "");
  if (!byName.has(key)) byName.set(key, new Set());
  byName.get(key)!.add(r.player_id!);
}
const playerWeek = new Map(players.map((r) => [`${r.player_id}|${r.week}`, r]));
const teamWeek = new Map(teams.map((r) => [`${r.team}|${r.week}`, r]));

const rows: unknown[] = [];
const excluded: unknown[] = [];
for (const l of lineups) {
  if (!l.pts) continue; // not yet scored when saved
  const week = Number(l.w);
  const yahooId = l.yid!;
  const yahooPoints = Number(l.pts);
  const isExcluded = (team: string | undefined) =>
    EXCLUDED_GAMES.find((g) => g.week === week && team !== undefined && g.teams.includes(team));

  if (yahooId.startsWith("DEF:")) {
    const team = DEF_TEAMS[yahooId.slice(4)];
    const name = yahooId.slice(4);
    if (!team) { excluded.push({ week, yahooId, name, yahooPoints, reason: "unknown defense name" }); continue; }
    const ex = isExcluded(team);
    if (ex) { excluded.push({ week, yahooId, name, yahooPoints, reason: ex.reason }); continue; }
    const teamRow = teamWeek.get(`${team}|${week}`);
    const opp = opponentScore(games, team, SEASON, week);
    if (!teamRow || opp === undefined) { excluded.push({ week, yahooId, name, yahooPoints, reason: "bye or no final score" }); continue; }
    rows.push({
      kind: "dst", week, yahooId, name, yahooPoints, team,
      nflverseTeam: pick(teamRow, TEAM_COLUMNS),
      opponentScore: opp,
      defensiveFumbleReturnTds: defensiveFumbleReturnTds(players, team, week),
    });
    continue;
  }

  const name = yahooNames.get(yahooId) ?? "?";
  const candidates = byName.get(norm(name));
  const gsis = yahooToGsis.get(yahooId) ?? (candidates?.size === 1 ? [...candidates][0] : undefined);
  if (!gsis) { excluded.push({ week, yahooId, name, yahooPoints, reason: "no nflverse id match" }); continue; }
  const row = playerWeek.get(`${gsis}|${week}`);
  if (row && isExcluded(row.team)) { excluded.push({ week, yahooId, name, yahooPoints, reason: isExcluded(row.team)!.reason }); continue; }
  rows.push({
    kind: "player", week, yahooId, name, yahooPoints, gsisId: gsis,
    position: row?.position ?? null,
    nflverse: row ? pick(row, PLAYER_COLUMNS) : null,
  });
}

const out = {
  description:
    "Yahoo's posted fantasy points for HypeSeason's league (ATMFL2013), 2026 Weeks 1-4, beside nflverse box-score rows. Built by tools/build-golden.ts.",
  sources: {
    yahooPoints: "to64time/atmfl data/yahoo/lineups_2026.csv (Yahoo league pages saved during the season)",
    boxScores: "nflverse-data releases stats_player_week_2026.csv, stats_team_week_2026.csv, games.csv (CC-BY-4.0)",
    ids: "dynastyprocess/data files/db_playerids.csv, with exact-name fallback",
  },
  builtAt: new Date().toISOString().slice(0, 10),
  rows,
  excluded,
};
writeFileSync(values.out!, `${JSON.stringify(out, null, 1)}\n`);
console.log(`wrote ${rows.length} rows, ${excluded.length} excluded -> ${values.out}`);
for (const e of excluded) console.log("  excluded:", JSON.stringify(e));
