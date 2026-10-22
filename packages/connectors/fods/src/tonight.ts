/**
 * `/nba/home/tonight-games`: FODS's own JSON feed of the day's NBA games, with the Hawks players in each
 * one (`your_players`). Read-only, signed-in. It is the cheapest "who plays today" check there is, and it
 * comes from the site that scores the league, so it is the tie-breaker when an outside schedule disagrees.
 * Captured Oct 20 2026 in fixtures/hawks/fods/tonight-games-2026-10-20.json.
 */
import type { FodsBrowser } from "./browser";
import { TONIGHT_GAMES_URL } from "./urls";

export interface TonightGame {
  awayAbbr: string;
  homeAbbr: string;
  matchup: string;
  status: "scheduled" | "in_progress" | "final" | string;
  /** ISO instant of the tip-off as FODS reports it. */
  tipoff: string;
  awayScore: number;
  homeScore: number;
  period: number;
  /** Names of my players in this game, as FODS lists them. */
  yourPlayers: string[];
}

export interface TonightGames {
  games: TonightGame[];
  refreshed?: string;
}

export function parseTonightGames(json: string): TonightGames {
  const raw = JSON.parse(json) as { games?: unknown; refreshed?: unknown };
  if (!Array.isArray(raw.games)) throw new Error("tonight-games: no games array");
  const games = raw.games.map((g: unknown): TonightGame => {
    const o = g as Record<string, unknown>;
    const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
    const num = (k: string) => (typeof o[k] === "number" ? (o[k] as number) : 0);
    return {
      awayAbbr: str("away_abbr"),
      homeAbbr: str("home_abbr"),
      matchup: str("matchup"),
      status: str("status"),
      tipoff: str("tipoff"),
      awayScore: num("away_score"),
      homeScore: num("home_score"),
      period: num("period"),
      yourPlayers: Array.isArray(o.your_players) ? (o.your_players as unknown[]).filter((x): x is string => typeof x === "string") : [],
    };
  });
  return { games, refreshed: typeof raw.refreshed === "string" ? raw.refreshed : undefined };
}

export async function fetchTonightGames(browser: FodsBrowser): Promise<TonightGames> {
  const page = await browser.get(TONIGHT_GAMES_URL);
  if (page.status >= 400) throw new Error(`FODS answered ${page.status} for tonight-games`);
  return parseTonightGames(page.html);
}

/** Team codes with a game today, and the tip-off instant per code. */
export function teamsPlaying(t: TonightGames): Map<string, Date> {
  const out = new Map<string, Date>();
  for (const g of t.games) {
    const when = new Date(g.tipoff);
    out.set(g.awayAbbr, when);
    out.set(g.homeAbbr, when);
  }
  return out;
}
