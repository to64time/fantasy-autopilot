/**
 * The college watch list (the rookie draft board, part 2; docs/PROSPECT-RATING.md, study B passed Dec 6 2026; Kyle, Dec
 * 6 2026, on the card: "Yes, but wait until mid-January"): this college season's players scored by the shipped watch
 * model, listed once they have 15 games. Read nightly in the league sweep from sportsdataverse's free files (GitHub
 * releases, CC BY; no Browserless unit): this season's file and the three before it, for each player's season count.
 */
import { readFileSync } from "node:fs";
import { SOURCES, fetchBytes, parquetColumnRows } from "@fa/ingest";
import { COLLEGE_BOX_COLUMNS, type CollegeSeason, type ProspectModel, collegeSeasons, numberSeasons, prospectScore, qualifiesWith } from "@fa/models";
import type { WatchList, WatchRow } from "@fa/planner/nba-draft-board";
import { repoFile } from "./env";

/** Kyle's minimum (Dec 6 2026): shown once a player has 15 games. */
export const WATCH_MIN_GAMES = 15;
export const WATCH_SIZE = 30;

export function prospectModel(): ProspectModel {
  return JSON.parse(readFileSync(repoFile("fixtures/models/prospect-rating-v1.json"), "utf8")) as ProspectModel;
}

/** Pure: the list from the seasons' lines (the current one last), the model and the minimum. */
export function watchList(bySeason: ReadonlyMap<number, CollegeSeason[]>, season: number, model: ProspectModel, minGames = WATCH_MIN_GAMES, size = WATCH_SIZE): WatchList {
  numberSeasons(bySeason);
  const now = bySeason.get(season) ?? [];
  const eligible = now.filter((s) => qualifiesWith(s, minGames, model.minMpg));
  const per40 = (s: CollegeSeason, x: number) => Math.round((10 * 40 * x) / s.min) / 10;
  const rows: WatchRow[] = eligible
    .map((s) => ({ s, score: prospectScore(model, s) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, size)
    .map(({ s, score }, i) => ({ rank: i + 1, name: s.name, athleteId: s.athleteId, ...(s.teamName ? { team: s.teamName } : {}), seasonsSoFar: s.seasonsSoFar, games: s.games, mpg: Math.round((10 * s.min) / s.games) / 10, pts40: per40(s, s.pts), reb40: per40(s, s.reb), ast40: per40(s, s.ast), score: Math.round(score) }));
  const mostGames = Math.max(0, ...now.map((s) => s.games));
  return {
    season,
    model: model.version,
    minGames,
    rows,
    note: rows.length
      ? `${eligible.length} players with ${minGames}+ games and ${model.minMpg}+ minutes a game; overseas and high-school prospects are not in the data`
      : `no player has ${minGames} games yet (the most: ${mostGames}); the list starts once they do, around mid-January`,
  };
}

/** One season's lines from its file, reading only the columns `collegeSeasons` uses (see `parquetColumnRows`). */
export async function collegeSeasonsFromParquet(bytes: Uint8Array | ArrayBuffer, season: number): Promise<CollegeSeason[]> {
  const read = await parquetColumnRows(bytes, COLLEGE_BOX_COLUMNS);
  return collegeSeasons(read.rows(), season);
}

/**
 * Fetches this season's file and the three before it, then builds the list. One season at a time, each only the
 * columns it needs: the whole files as rows (about 1.4 GB a season) OOM-killed the nightly league sweep on its 1 GB
 * machine on Dec 6 and Dec 7 2026, the nights after the watch list shipped.
 */
export async function refreshWatchList(season: number, model: ProspectModel = prospectModel()): Promise<WatchList> {
  const bySeason = new Map<number, CollegeSeason[]>();
  for (let s = season - 3; s <= season; s++) {
    bySeason.set(s, await collegeSeasonsFromParquet((await fetchBytes(SOURCES.sdvMbbPlayerBox.url({ season: s }))).bytes, s));
  }
  return watchList(bySeason, season, model);
}
