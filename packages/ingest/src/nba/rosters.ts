/**
 * sportsdataverse espn_nba_rosters/rosters_<season>.csv -> the ESPN player universe (id, name, team, position),
 * and the name match from FODS's roster (names only, uuids of its own) to ESPN athlete ids.
 * A name that matches zero or several ESPN players is reported, never guessed.
 */
import type { Row } from "../csv";
import { ESPN_TEAM_IDS, type NbaTeam, normalizeNbaTeam } from "./teams";

export interface NbaRosterPlayer {
  athleteId: string;
  name: string;
  team?: NbaTeam;
  /** G, F, C, PG, SG, SF, PF. */
  position: string;
  status: string;
  /** "YYYY-MM-DD" (ESPN's `date_of_birth`), when the file has it: the dynasty value's age. */
  dateOfBirth?: string;
  /** NBA seasons before this one (ESPN's `experience_years`; 0 = a rookie), when the file has it. */
  experienceYears?: number;
}

export function parseNbaRosters(rows: Iterable<Row>): NbaRosterPlayer[] {
  const out: NbaRosterPlayer[] = [];
  for (const r of rows) {
    if (!r.athlete_id) continue;
    const teamId = Number(r.team_id);
    out.push({
      athleteId: r.athlete_id,
      name: r.full_name ?? r.display_name ?? "",
      team: ESPN_TEAM_IDS[teamId] ?? normalizeNbaTeam(r.team_abbreviation),
      position: (r.position_abbreviation ?? "").toUpperCase(),
      status: r.status_name ?? "",
      ...(r.date_of_birth && /^\d{4}-\d{2}-\d{2}/.test(r.date_of_birth) ? { dateOfBirth: r.date_of_birth.slice(0, 10) } : {}),
      ...(r.experience_years !== undefined && /^\d+$/.test(r.experience_years) ? { experienceYears: Number(r.experience_years) } : {}),
    });
  }
  return out;
}

/** Lower-case, accents and punctuation gone, suffixes dropped: "Bogdan Bogdanović" and "Gary Trent Jr." match FODS's spellings. */
/**
 * Letters NFD does not split into a base letter and a mark, folded as most sources write them in ASCII (audit, Nov 24:
 * "Nikola Đurišić" kept its Đ). A source writing Đ as "Dj" still does not match: unmatched, never a guess.
 */
const UNSPLIT: Record<string, string> = { đ: "d", ł: "l", ø: "o", æ: "ae", œ: "oe", ß: "ss", þ: "th", ð: "d", ı: "i" };

export function normalizeNbaName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[đłøæœßþðı]/g, (c) => UNSPLIT[c] ?? c)
    .replace(/[.'’]/g, "")
    .replace(/-/g, " ")
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface NameMatch {
  name: string;
  athleteId?: string;
  candidates: NbaRosterPlayer[];
  /** "unique" when exactly one ESPN player carries the name; "none" / "ambiguous" otherwise. */
  via: "unique" | "none" | "ambiguous";
}

/**
 * Match FODS names (or any names) to ESPN ids by normalized full name. `aliases` maps a source spelling to ESPN's
 * ("Cameron Thomas" -> "Cam Thomas"; leagues/hawks/name-aliases.json), applied before normalizing.
 */
export function matchNbaNames(names: readonly string[], roster: readonly NbaRosterPlayer[], opts: { aliases?: Record<string, string> } = {}): NameMatch[] {
  const index = new Map<string, NbaRosterPlayer[]>();
  for (const p of roster) {
    const k = normalizeNbaName(p.name);
    const list = index.get(k);
    if (list) list.push(p);
    else index.set(k, [p]);
  }
  return names.map((name) => {
    const candidates = index.get(normalizeNbaName(opts.aliases?.[name] ?? name)) ?? [];
    if (candidates.length === 1) return { name, athleteId: candidates[0]!.athleteId, candidates, via: "unique" };
    return { name, candidates, via: candidates.length ? "ambiguous" : "none" };
  });
}
