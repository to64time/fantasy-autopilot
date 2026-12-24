/**
 * The Odds API v4 -> per-game spread and total, averaged across bookmakers.
 * Shape: [{ id, commence_time, home_team, away_team, bookmakers: [{ key, markets: [{ key, outcomes: [{ name, price, point }] }] }] }]
 * NOTE: needs ODDS_API_KEY; unreachable from the build sandbox. 500 credits/month on the free key.
 * NOT WIRED (audit H-12): no job calls this and no key is set; the plans take their lines from nflverse's games file.
 */
import { type NflTeam, normalizeTeam } from "@fa/players";

export const ODDS_TEAM_NAMES: Record<string, NflTeam> = {
  "Arizona Cardinals": "ARI", "Atlanta Falcons": "ATL", "Baltimore Ravens": "BAL", "Buffalo Bills": "BUF",
  "Carolina Panthers": "CAR", "Chicago Bears": "CHI", "Cincinnati Bengals": "CIN", "Cleveland Browns": "CLE",
  "Dallas Cowboys": "DAL", "Denver Broncos": "DEN", "Detroit Lions": "DET", "Green Bay Packers": "GB",
  "Houston Texans": "HOU", "Indianapolis Colts": "IND", "Jacksonville Jaguars": "JAX", "Kansas City Chiefs": "KC",
  "Las Vegas Raiders": "LV", "Los Angeles Chargers": "LAC", "Los Angeles Rams": "LA", "Miami Dolphins": "MIA",
  "Minnesota Vikings": "MIN", "New England Patriots": "NE", "New Orleans Saints": "NO", "New York Giants": "NYG",
  "New York Jets": "NYJ", "Philadelphia Eagles": "PHI", "Pittsburgh Steelers": "PIT", "San Francisco 49ers": "SF",
  "Seattle Seahawks": "SEA", "Tampa Bay Buccaneers": "TB", "Tennessee Titans": "TEN", "Washington Commanders": "WAS",
};

export interface GameLine {
  eventId: string;
  commenceTime: Date;
  home: NflTeam;
  away: NflTeam;
  /** Positive when the home team is favored (same convention as nflverse). */
  homeSpread?: number;
  total?: number;
  books: number;
}

interface Outcome { name: string; price?: number; point?: number }
interface Market { key: string; outcomes: Outcome[] }
interface Bookmaker { key: string; markets: Market[] }
interface Event { id: string; commence_time: string; home_team: string; away_team: string; bookmakers: Bookmaker[] }

/** Not wired (audit H-16): no job calls this; kept, with its test, for the Odds API, a keyed service that needs Kyle's OK first (hard rule 1). */
export function parseOddsApi(json: unknown): GameLine[] {
  if (!Array.isArray(json)) throw new Error("Odds API payload is not an array");
  const out: GameLine[] = [];
  for (const e of json as Event[]) {
    const home = ODDS_TEAM_NAMES[e.home_team] ?? normalizeTeam(e.home_team);
    const away = ODDS_TEAM_NAMES[e.away_team] ?? normalizeTeam(e.away_team);
    if (!home || !away) continue;
    const spreads: number[] = [];
    const totals: number[] = [];
    for (const b of e.bookmakers ?? []) {
      for (const m of b.markets ?? []) {
        if (m.key === "spreads") {
          const h = m.outcomes.find((o) => o.name === e.home_team);
          // Book spread is negative for the favorite; flip to "home favored by".
          if (h?.point !== undefined) spreads.push(-h.point);
        } else if (m.key === "totals") {
          const o = m.outcomes.find((x) => x.name === "Over");
          if (o?.point !== undefined) totals.push(o.point);
        }
      }
    }
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
    out.push({ eventId: e.id, commenceTime: new Date(e.commence_time), home, away, homeSpread: mean(spreads), total: mean(totals), books: (e.bookmakers ?? []).length });
  }
  return out;
}

/**
 * NOT WIRED: nothing calls this (audit S-12, H-16), and the Odds API is a keyed service that needs Kyle's OK first
 * (hard rule 1). The API takes its key only in the query string, so before any caller uses this: never log the URL
 * (`fetchText` already drops the query from its errors, `redactUrl`), and keep it out of snapshots and the ledger.
 */
export function oddsApiUrl(apiKey: string): string {
  return `https://api.the-odds-api.com/v4/sports/americanfootball_nfl/odds?regions=us&markets=spreads,totals&oddsFormat=american&apiKey=${encodeURIComponent(apiKey)}`;
}
