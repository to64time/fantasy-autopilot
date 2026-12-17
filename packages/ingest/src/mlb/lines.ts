/**
 * The canonical MLB season line (docs/MLB-DATA-SOURCES.md): one player's season, all teams summed, batting and pitching
 * kept apart by prefix so a two-way player (Ohtani) carries both. Every source (the Lahman database for history, MLB's
 * Stats API for the current season once it is read) maps into this shape, and the projection model reads only it.
 *
 * Batting keys: b_g b_pa b_ab b_h b_1b b_2b b_3b b_hr b_r b_rbi b_sb b_cs b_bb b_ibb b_so b_hbp b_sh b_sf b_gidp.
 * Pitching keys: p_g p_gs p_gf p_w p_l p_sv p_cg p_sho p_outs p_bf p_h p_r p_er p_hr p_bb p_ibb p_so p_hbp p_wp p_bk
 * (p_hld holds and p_qs quality starts come only from a source that has them: Lahman has neither).
 * b_bb counts every walk, intentional ones included (b_ibb is the part that was intentional), as Lahman and MLB do.
 */
export const MLB_BAT_KEYS = ["b_g", "b_pa", "b_ab", "b_h", "b_1b", "b_2b", "b_3b", "b_hr", "b_r", "b_rbi", "b_sb", "b_cs", "b_bb", "b_ibb", "b_so", "b_hbp", "b_sh", "b_sf", "b_gidp"] as const;
export const MLB_PIT_KEYS = ["p_g", "p_gs", "p_gf", "p_w", "p_l", "p_sv", "p_cg", "p_sho", "p_outs", "p_bf", "p_h", "p_r", "p_er", "p_hr", "p_bb", "p_ibb", "p_so", "p_hbp", "p_wp", "p_bk"] as const;
export type MlbBatKey = (typeof MLB_BAT_KEYS)[number];
export type MlbPitKey = (typeof MLB_PIT_KEYS)[number];
export type MlbBatLine = Record<MlbBatKey, number>;
export type MlbPitLine = Record<MlbPitKey, number>;

/** Games at each fielding position (Lahman Appearances; MLB's own position eligibility comes from the league's site). */
export const MLB_POSITIONS = ["p", "c", "1b", "2b", "3b", "ss", "lf", "cf", "rf", "of", "dh"] as const;
export type MlbPosition = (typeof MLB_POSITIONS)[number];

export interface MlbPerson {
  /** The source's own id (Lahman's playerID, which is Baseball-Reference's id for every modern player). */
  id: string;
  name: string;
  birthYear: number | null;
  birthMonth: number | null;
  birthDay: number | null;
  bats: string | null;
  throws: string | null;
  debut: string | null;
  mlbam?: number;
}

export interface MlbSeasonLine {
  playerId: string;
  season: number;
  /** Teams in stint order; `team` is the last one (where he ended the season). */
  teams: string[];
  team: string;
  /** Games played in all, and at each position. */
  games: number;
  positions: Partial<Record<MlbPosition, number>>;
  bat: MlbBatLine | null;
  pit: MlbPitLine | null;
}

export const emptyBat = (): MlbBatLine => Object.fromEntries(MLB_BAT_KEYS.map((k) => [k, 0])) as MlbBatLine;
export const emptyPit = (): MlbPitLine => Object.fromEntries(MLB_PIT_KEYS.map((k) => [k, 0])) as MlbPitLine;

/**
 * Baseball age: age on June 30 of the season (Baseball-Reference's convention, used by Marcel and most aging studies).
 * Null without a birth year.
 */
export function mlbSeasonAge(p: Pick<MlbPerson, "birthYear" | "birthMonth">, season: number): number | null {
  if (p.birthYear === null) return null;
  return season - p.birthYear - ((p.birthMonth ?? 1) >= 7 ? 1 : 0);
}

/** Plate appearances from their parts, as MLB counts them (catcher's interference is not in Lahman, a handful a season). */
export const plateAppearances = (b: Pick<MlbBatLine, "b_ab" | "b_bb" | "b_hbp" | "b_sh" | "b_sf">): number => b.b_ab + b.b_bb + b.b_hbp + b.b_sh + b.b_sf;

/**
 * Stats a league may score that are not on the line itself: total bases (b_tb), extra-base hits (b_xbh), net steals
 * (b_nsb), innings as a number (p_ip = outs / 3). Category rules name them like any other key (SLG = b_tb / b_ab).
 * Not wired (audit H-16): no job calls this; kept, with its test, for a category league (docs/LEAGUE-INTAKE.md); the points league's scoring needs no derived key.
 */
export function withDerivedMlbStats(stats: Readonly<Record<string, number>>): Record<string, number> {
  const g = (k: string) => stats[k] ?? 0;
  const out: Record<string, number> = { ...stats };
  if ("b_h" in stats || "b_1b" in stats) {
    out.b_tb = g("b_1b") + 2 * g("b_2b") + 3 * g("b_3b") + 4 * g("b_hr");
    out.b_xbh = g("b_2b") + g("b_3b") + g("b_hr");
    out.b_nsb = g("b_sb") - g("b_cs");
  }
  if ("p_outs" in stats) out.p_ip = g("p_outs") / 3;
  return out;
}
