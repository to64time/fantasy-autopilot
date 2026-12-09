/**
 * The Lahman Baseball Database (seasons 1871 to last year; CC BY-SA 3.0, Sean Lahman / SABR), read from the Lahman R
 * package's data files (`SOURCES.lahmanRData`) into canonical season lines. History only: the database is released
 * once a year, in the winter after the season.
 */
import { type RCell } from "./rdata";
import { type MlbPerson, type MlbPosition, type MlbSeasonLine, emptyBat, emptyPit, plateAppearances } from "./lines";

/** The tables the projection reads (each an `.RData` file of the package). */
export const LAHMAN_TABLES = ["Batting", "Pitching", "People", "Appearances", "Teams"] as const;
export type LahmanTable = (typeof LAHMAN_TABLES)[number];

type Row = Record<string, RCell>;
const num = (v: RCell | undefined): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const numOrNull = (v: RCell | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: RCell | undefined): string | null => (typeof v === "string" && v !== "" ? v : null);

export function lahmanPeople(rows: readonly Row[]): Map<string, MlbPerson> {
  const out = new Map<string, MlbPerson>();
  for (const r of rows) {
    const id = str(r.playerID);
    if (!id) continue;
    out.set(id, {
      id,
      name: [str(r.nameFirst), str(r.nameLast)].filter(Boolean).join(" "),
      birthYear: numOrNull(r.birthYear),
      birthMonth: numOrNull(r.birthMonth),
      birthDay: numOrNull(r.birthDay),
      bats: str(r.bats),
      throws: str(r.throws),
      debut: str(r.debut),
    });
  }
  return out;
}

const POSITION_COLUMNS: Record<MlbPosition, string> = { p: "G_p", c: "G_c", "1b": "G_1b", "2b": "G_2b", "3b": "G_3b", ss: "G_ss", lf: "G_lf", cf: "G_cf", rf: "G_rf", of: "G_of", dh: "G_dh" };

/**
 * One line per player and season from `fromSeason` on: every stint summed (a traded player's teams in stint order), the
 * batting line when he batted (any plate appearance), the pitching line when he pitched (any out or batter faced).
 */
export function lahmanSeasonLines(tables: { Batting: readonly Row[]; Pitching: readonly Row[]; Appearances: readonly Row[] }, fromSeason: number): MlbSeasonLine[] {
  const lines = new Map<string, MlbSeasonLine & { stints: Array<{ stint: number; team: string }> }>();
  const get = (id: string, season: number) => {
    const key = `${id}|${season}`;
    let l = lines.get(key);
    if (!l) {
      l = { playerId: id, season, teams: [], team: "", games: 0, positions: {}, bat: null, pit: null, stints: [] };
      lines.set(key, l);
    }
    return l;
  };
  const addStint = (l: { stints: Array<{ stint: number; team: string }> }, stint: number, team: string | null) => {
    if (team && !l.stints.some((s) => s.stint === stint)) l.stints.push({ stint, team });
  };

  for (const r of tables.Batting) {
    const id = str(r.playerID);
    const season = num(r.yearID);
    if (!id || season < fromSeason) continue;
    const l = get(id, season);
    addStint(l, num(r.stint), str(r.teamID));
    const b = l.bat ?? emptyBat();
    const h = num(r.H), d = num(r.X2B), t = num(r.X3B), hr = num(r.HR);
    b.b_g += num(r.G);
    b.b_ab += num(r.AB);
    b.b_h += h;
    b.b_1b += h - d - t - hr;
    b.b_2b += d;
    b.b_3b += t;
    b.b_hr += hr;
    b.b_r += num(r.R);
    b.b_rbi += num(r.RBI);
    b.b_sb += num(r.SB);
    b.b_cs += num(r.CS);
    b.b_bb += num(r.BB);
    b.b_ibb += num(r.IBB);
    b.b_so += num(r.SO);
    b.b_hbp += num(r.HBP);
    b.b_sh += num(r.SH);
    b.b_sf += num(r.SF);
    b.b_gidp += num(r.GIDP);
    b.b_pa = plateAppearances(b);
    l.bat = b;
  }
  for (const r of tables.Pitching) {
    const id = str(r.playerID);
    const season = num(r.yearID);
    if (!id || season < fromSeason) continue;
    const l = get(id, season);
    addStint(l, num(r.stint), str(r.teamID));
    const p = l.pit ?? emptyPit();
    p.p_g += num(r.G);
    p.p_gs += num(r.GS);
    p.p_gf += num(r.GF);
    p.p_w += num(r.W);
    p.p_l += num(r.L);
    p.p_sv += num(r.SV);
    p.p_cg += num(r.CG);
    p.p_sho += num(r.SHO);
    p.p_outs += num(r.IPouts);
    p.p_bf += num(r.BFP);
    p.p_h += num(r.H);
    p.p_r += num(r.R);
    p.p_er += num(r.ER);
    p.p_hr += num(r.HR);
    p.p_bb += num(r.BB);
    p.p_ibb += num(r.IBB);
    p.p_so += num(r.SO);
    p.p_hbp += num(r.HBP);
    p.p_wp += num(r.WP);
    p.p_bk += num(r.BK);
    l.pit = p;
  }
  for (const r of tables.Appearances) {
    const id = str(r.playerID);
    const season = num(r.yearID);
    if (!id || season < fromSeason) continue;
    const l = lines.get(`${id}|${season}`);
    if (!l) continue;
    l.games += num(r.G_all);
    for (const [pos, col] of Object.entries(POSITION_COLUMNS) as Array<[MlbPosition, string]>) {
      const g = num(r[col]);
      if (g > 0) l.positions[pos] = (l.positions[pos] ?? 0) + g;
    }
  }
  const out: MlbSeasonLine[] = [];
  for (const l of lines.values()) {
    if (l.bat && l.bat.b_pa === 0 && l.bat.b_g === 0) l.bat = null;
    if (l.pit && l.pit.p_outs === 0 && l.pit.p_bf === 0) l.pit = null;
    const stints = [...l.stints].sort((a, b) => a.stint - b.stint);
    const { stints: _s, ...line } = l;
    out.push({ ...line, teams: stints.map((s) => s.team), team: stints[stints.length - 1]?.team ?? "" });
  }
  return out.sort((a, b) => a.season - b.season || a.playerId.localeCompare(b.playerId));
}
