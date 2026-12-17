/**
 * Player-week facts: what actually happened, in canonical stats, for every fantasy-relevant
 * player and team defense. Built from nflverse box scores; the same rows the golden test scores.
 */
import type { StatLine } from "@fa/core";
import { type CsvRow, defensiveFumbleReturnTds, playerWeekStats, teamDefenseStats } from "@fa/data-nflverse";
import { type FantasyPosition, type NflTeam, normalizeName, normalizePosition, normalizeTeam } from "@fa/players";
import { type ExpectedPointsRow, type ScheduleGame, type SnapRow } from "@fa/ingest";

export interface PlayerWeekFact {
  season: number;
  week: number;
  id: string;
  name: string;
  position: FantasyPosition;
  team: NflTeam;
  opponent?: NflTeam;
  stats: StatLine;
  /** True when the player appeared in the box score (offense: any attempt/target/snap; K: any kick; DEF: team played). */
  played: boolean;
  offenseSnaps?: number;
  /** Share of the team's offensive snaps (nflverse snap counts, joined by name + team + position); absent when unknown or ambiguous. */
  snapShare?: number;
}

const OFFENSE = new Set(["QB", "RB", "WR", "TE", "K"]);

export function playerFacts(rows: readonly CsvRow[], season: number): PlayerWeekFact[] {
  const out: PlayerWeekFact[] = [];
  for (const r of rows) {
    if (r.season_type !== "REG") continue;
    const position = normalizePosition(r.position);
    if (!position || !OFFENSE.has(position) || !r.player_id) continue;
    const team = normalizeTeam(r.team);
    if (!team) continue;
    const stats = playerWeekStats(r);
    const played = Object.keys(stats).length > 0 || Number(r.attempts ?? 0) + Number(r.carries ?? 0) + Number(r.targets ?? 0) > 0;
    out.push({
      season,
      week: Number(r.week),
      id: r.player_id,
      name: r.player_display_name ?? "",
      position,
      team,
      opponent: normalizeTeam(r.opponent_team),
      stats,
      played,
    });
  }
  return out;
}

export function defenseFacts(teamRows: readonly CsvRow[], playerRows: readonly CsvRow[], games: readonly ScheduleGame[], season: number): PlayerWeekFact[] {
  const out: PlayerWeekFact[] = [];
  const finals = new Map<string, ScheduleGame>();
  for (const g of games) if (g.season === season && g.gameType === "REG" && g.homeScore !== undefined) {
    finals.set(`${g.week}|${g.home}`, g);
    finals.set(`${g.week}|${g.away}`, g);
  }
  const defPlayers = playerRows.filter((r) => r.season_type === "REG" && ["DL", "LB", "DB"].includes(r.position_group ?? ""));
  for (const t of teamRows) {
    if (t.season_type !== "REG") continue;
    const team = normalizeTeam(t.team);
    const week = Number(t.week);
    if (!team) continue;
    const g = finals.get(`${week}|${team}`);
    if (!g) continue;
    const opponentScore = g.home === team ? g.awayScore! : g.homeScore!;
    out.push({
      season,
      week,
      id: `DEF:${team}`,
      name: `${team} D/ST`,
      position: "DEF",
      team,
      opponent: g.home === team ? g.away : g.home,
      stats: teamDefenseStats({ teamRow: t, opponentScore, defensiveFumbleReturnTds: defensiveFumbleReturnTds(defPlayers, team, week) }),
      played: true,
    });
  }
  return out;
}

/**
 * Expected-usage facts (docs/MODEL.md → "Expected points as the usage signal"): the same shape as the
 * box-score facts, with ffopportunity's expected yards, touchdowns, completions, interceptions and
 * receptions in place of the actual ones; attempts, carries and targets stay actual (they are the
 * opportunity itself), and the stats ffopportunity does not model (fumbles, two-point conversions,
 * return touchdowns) come from the actual fact of the same week. K and DEF have no expected line
 * and keep their actual facts, so the usage layer can read one list for every position.
 */
export function expectedUsageFacts(rows: readonly ExpectedPointsRow[], actual: readonly PlayerWeekFact[]): PlayerWeekFact[] {
  const byKey = new Map(actual.map((f) => [`${f.week}|${f.id}`, f]));
  const seen = new Set<string>();
  const out: PlayerWeekFact[] = [];
  for (const r of rows) {
    const position = normalizePosition(r.position);
    if (!position || !["QB", "RB", "WR", "TE"].includes(position)) continue;
    const key = `${r.week}|${r.gsisId}`;
    if (seen.has(key)) continue;
    const f = byKey.get(key);
    const team = normalizeTeam(r.team) ?? f?.team;
    if (!team) continue;
    seen.add(key);
    const a = f?.stats ?? {};
    const stats: StatLine = {
      pass_att: r.passAttempts, pass_cmp: r.expPassCompletions, pass_yd: r.expPassYards, pass_td: r.expPassTd, pass_int: r.expPassInt, pass_2pt: a.pass_2pt ?? 0,
      rush_att: r.carries, rush_yd: r.expRushYards, rush_td: r.expRushTd, rush_2pt: a.rush_2pt ?? 0,
      targets: r.targets, rec: r.expReceptions, rec_yd: r.expRecYards, rec_td: r.expRecTd, rec_2pt: a.rec_2pt ?? 0,
      fum_lost: a.fum_lost ?? 0, ret_td: a.ret_td ?? 0,
    };
    out.push({ season: r.season, week: r.week, id: r.gsisId, name: r.name || f?.name || "", position, team, opponent: f?.opponent, stats, played: f?.played ?? r.passAttempts + r.carries + r.targets > 0, offenseSnaps: f?.offenseSnaps });
  }
  for (const f of actual) if (f.position === "K" || f.position === "DEF") out.push(f);
  return out;
}

/**
 * Attach nflverse snap counts to the box-score facts (`snapShare`, `offenseSnaps`). The snap file carries
 * PFR ids, not gsis ids, so rows are joined by normalised name + team + fantasy position within the week;
 * a key that matches more than one snap row or more than one fact sets nothing (ambiguous names are never
 * guessed). Returns new fact objects; the input is left as it is.
 */
export function attachSnaps(facts: readonly PlayerWeekFact[], snapRows: readonly SnapRow[]): PlayerWeekFact[] {
  const snaps = new Map<string, SnapRow | null>();
  for (const r of snapRows) {
    const position = normalizePosition(r.position);
    const team = normalizeTeam(r.team);
    if (!position || !team) continue;
    const key = `${r.season}|${r.week}|${normalizeName(r.name)}|${team}|${position}`;
    snaps.set(key, snaps.has(key) ? null : r);
  }
  const factKeys = new Map<string, number>();
  const keyOf = (f: PlayerWeekFact) => `${f.season}|${f.week}|${normalizeName(f.name)}|${f.team}|${f.position}`;
  for (const f of facts) factKeys.set(keyOf(f), (factKeys.get(keyOf(f)) ?? 0) + 1);
  return facts.map((f) => {
    const key = keyOf(f);
    const r = snaps.get(key);
    if (!r || factKeys.get(key) !== 1) return { ...f };
    return { ...f, offenseSnaps: r.offenseSnaps, snapShare: r.offensePct };
  });
}
