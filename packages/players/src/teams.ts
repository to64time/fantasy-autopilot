/**
 * NFL team codes. The canonical code is nflverse's (LA for the Rams, LV, WAS, JAX, GB, KC...).
 * Every other source's spelling maps onto it here.
 */
export const NFL_TEAMS = [
  "ARI", "ATL", "BAL", "BUF", "CAR", "CHI", "CIN", "CLE", "DAL", "DEN", "DET", "GB", "HOU", "IND", "JAX", "KC",
  "LA", "LAC", "LV", "MIA", "MIN", "NE", "NO", "NYG", "NYJ", "PHI", "PIT", "SEA", "SF", "TB", "TEN", "WAS",
] as const;
export type NflTeam = (typeof NFL_TEAMS)[number];

const ALIASES: Record<string, NflTeam> = {
  // Sleeper / ESPN / DynastyProcess / FantasyPros / Yahoo spellings
  LAR: "LA", RAM: "LA", STL: "LA",
  LVR: "LV", OAK: "LV",
  WSH: "WAS",
  JAC: "JAX",
  GBP: "GB", KCC: "KC", NEP: "NE", NOS: "NO", SFO: "SF", TBB: "TB", SDC: "LAC", SD: "LAC",
};

/** Canonical team code, or undefined for free agents / unknown codes. */
export function normalizeTeam(code: string | undefined | null): NflTeam | undefined {
  if (!code) return undefined;
  const c = code.trim().toUpperCase();
  if ((NFL_TEAMS as readonly string[]).includes(c)) return c as NflTeam;
  return ALIASES[c];
}

/** Yahoo labels a defense by nickname ("Bills") or sometimes by city ("Buffalo"). */
export const DEFENSE_NAMES: Record<string, NflTeam> = {
  Cardinals: "ARI", Falcons: "ATL", Ravens: "BAL", Bills: "BUF", Panthers: "CAR", Bears: "CHI", Bengals: "CIN",
  Browns: "CLE", Cowboys: "DAL", Broncos: "DEN", Lions: "DET", Packers: "GB", Texans: "HOU", Colts: "IND",
  Jaguars: "JAX", Chiefs: "KC", Raiders: "LV", Chargers: "LAC", Rams: "LA", Dolphins: "MIA", Vikings: "MIN",
  Patriots: "NE", Saints: "NO", Giants: "NYG", Jets: "NYJ", Eagles: "PHI", Steelers: "PIT", "49ers": "SF",
  Seahawks: "SEA", Buccaneers: "TB", Titans: "TEN", Commanders: "WAS",
  Arizona: "ARI", Atlanta: "ATL", Baltimore: "BAL", Buffalo: "BUF", Carolina: "CAR", Chicago: "CHI",
  Cincinnati: "CIN", Cleveland: "CLE", Dallas: "DAL", Denver: "DEN", Detroit: "DET", "Green Bay": "GB",
  Houston: "HOU", Indianapolis: "IND", Jacksonville: "JAX", "Kansas City": "KC", "Las Vegas": "LV",
  "Los Angeles Rams": "LA", "Los Angeles Chargers": "LAC", Miami: "MIA", Minnesota: "MIN", "New England": "NE",
  "New Orleans": "NO", "New York Giants": "NYG", "New York Jets": "NYJ", Philadelphia: "PHI", Pittsburgh: "PIT",
  "San Francisco": "SF", Seattle: "SEA", "Tampa Bay": "TB", Tennessee: "TEN", Washington: "WAS",
};

export function defenseTeam(label: string): NflTeam | undefined {
  const t = label.trim();
  return DEFENSE_NAMES[t] ?? normalizeTeam(t);
}

/** Canonical id for a team defense/special teams unit as a "player". */
export const defenseId = (team: NflTeam): string => `DEF:${team}`;
