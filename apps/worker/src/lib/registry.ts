/**
 * The leagues the jobs run, from the league registry in the database (`@fa/db` readRegistry). A league whose registry
 * the seed has not written yet (Set up database not run since the registry shipped) is taken from its leagues.json
 * entry instead, and so is every league when the database read fails, with a warning: a deploy that lands before the
 * seed changes nothing.
 */
import { readFileSync } from "node:fs";
import { type Db, type LeagueMode, type RegistryFileEntry, parseRegistry, readRegistry } from "@fa/db";
import type { LeagueConfig } from "./context";
import { env } from "./env";

export interface JobLeague {
  id: string;
  sport: "nfl" | "nba" | "mlb";
  mode: LeagueMode;
  myTeam: number | null;
  rulesetPath: string;
  fitPath: string | null;
  waivers?: LeagueConfig["waivers"];
  schedule: LeagueConfig["schedule"];
  teamNames: Record<string, string>;
  /** Where this entry came from: the registry, or leagues.json while the registry is not seeded. */
  source: "database" | "file";
}

type FileLeague = RegistryFileEntry & { sport?: "nfl" | "nba" | "mlb" };

function fromFile(l: FileLeague): JobLeague {
  const r = parseRegistry(l, l.id);
  return { id: l.id, sport: l.sport ?? "nfl", mode: r.mode, myTeam: r.myTeam, rulesetPath: r.rulesetPath, fitPath: r.fitPath, waivers: r.waivers, schedule: r.schedule, teamNames: r.teamNames, source: "file" };
}

export function readLeagueFile(path: string = env.leaguesFile()): FileLeague[] {
  return (JSON.parse(readFileSync(path, "utf8")) as { leagues: FileLeague[] }).leagues;
}

/**
 * Every league to run, in the registry's order. `file` is read only when a league lacks a registry or the database
 * read fails; `warn` hears about each fallback.
 */
export async function loadJobLeagues(db: Db, opts: { file?: () => FileLeague[]; warn?: (message: string, data?: Record<string, unknown>) => void } = {}): Promise<JobLeague[]> {
  const file = opts.file ?? (() => readLeagueFile());
  const warn = opts.warn ?? (() => undefined);
  let rows: Awaited<ReturnType<typeof readRegistry>>;
  try {
    rows = await readRegistry(db);
  } catch (e) {
    warn("league registry unreadable; using leagues.json", { error: (e as Error).message });
    return file().map(fromFile);
  }
  if (rows.length === 0) {
    warn("no leagues in the database; using leagues.json (run Set up database)");
    return file().map(fromFile);
  }
  let fileLeagues: FileLeague[] | undefined;
  const out: JobLeague[] = [];
  for (const row of rows) {
    if (row.registry) {
      const r = row.registry;
      out.push({ id: row.id, sport: row.sport, mode: r.mode, myTeam: r.myTeam, rulesetPath: r.rulesetPath, fitPath: r.fitPath, waivers: r.waivers, schedule: r.schedule, teamNames: r.teamNames, source: "database" });
      continue;
    }
    fileLeagues ??= file();
    const entry = fileLeagues.find((l) => l.id === row.id);
    if (!entry) {
      warn("league has no registry and no leagues.json entry; skipped", { league: row.id });
      continue;
    }
    warn("league registry not seeded yet; using leagues.json (run Set up database)", { league: row.id });
    out.push(fromFile(entry));
  }
  return out;
}

/** The planner's view of an NFL league; a league without a team number or a fit cannot be planned. */
export function planLeague(l: JobLeague): LeagueConfig {
  if (l.myTeam === null || l.myTeam < 1) throw new Error(`league ${l.id}: no team number in the registry`);
  if (!l.fitPath) throw new Error(`league ${l.id}: no model fit in the registry`);
  return { id: l.id, myTeam: l.myTeam, rulesetPath: l.rulesetPath, fitPath: l.fitPath, waivers: l.waivers, schedule: l.schedule };
}
