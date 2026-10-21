/**
 * NBA team codes. Canonical = the usual three-letter codes (BKN, GSW, NOP, NYK, PHX, SAS, UTA, WAS). ESPN's files
 * (sportsdataverse) spell a few differently (GS, NO, NY, SA, UTAH, WSH, BKN), FODS's tonight-games feed uses the
 * canonical ones (BOS, DET, PHI, NYK, OKC, SAS seen Oct 20 2026), and Sleeper has its own (GS, NO, NY, SA, UTA...).
 */
export const NBA_TEAMS = [
  "ATL", "BOS", "BKN", "CHA", "CHI", "CLE", "DAL", "DEN", "DET", "GSW", "HOU", "IND", "LAC", "LAL", "MEM",
  "MIA", "MIL", "MIN", "NOP", "NYK", "OKC", "ORL", "PHI", "PHX", "POR", "SAC", "SAS", "TOR", "UTA", "WAS",
] as const;
export type NbaTeam = (typeof NBA_TEAMS)[number];

const ALIASES: Record<string, NbaTeam> = {
  GS: "GSW", GSW: "GSW", NO: "NOP", NOP: "NOP", NOH: "NOP", NY: "NYK", NYK: "NYK", SA: "SAS", SAS: "SAS", UTAH: "UTA", UTA: "UTA",
  WSH: "WAS", WAS: "WAS", BRK: "BKN", BKN: "BKN", NJN: "BKN", PHO: "PHX", PHX: "PHX", CHO: "CHA", CHA: "CHA", OKC: "OKC",
};

/** Any source's spelling -> canonical, or undefined when it is not an NBA team code. */
export function normalizeNbaTeam(code: string | undefined | null): NbaTeam | undefined {
  if (!code) return undefined;
  const c = code.trim().toUpperCase();
  if (ALIASES[c]) return ALIASES[c];
  return (NBA_TEAMS as readonly string[]).includes(c) ? (c as NbaTeam) : undefined;
}

/** ESPN team ids (sportsdataverse `team_id`, `home_id`) -> canonical code. */
export const ESPN_TEAM_IDS: Record<number, NbaTeam> = {
  1: "ATL", 2: "BOS", 17: "BKN", 30: "CHA", 4: "CHI", 5: "CLE", 6: "DAL", 7: "DEN", 8: "DET", 9: "GSW", 10: "HOU",
  11: "IND", 12: "LAC", 13: "LAL", 29: "MEM", 14: "MIA", 15: "MIL", 16: "MIN", 3: "NOP", 18: "NYK", 25: "OKC",
  19: "ORL", 20: "PHI", 21: "PHX", 22: "POR", 23: "SAC", 24: "SAS", 28: "TOR", 26: "UTA", 27: "WAS",
};
