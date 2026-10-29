/**
 * Platform player id -> ESPN athlete id for the NBA planner. The crosswalk file (`leagues/hawks/espn-ids.json`) wins;
 * a player not in it goes through `matchNbaNames` (unique full name, aliases applied). The result says which way each
 * player was resolved, so the alert can tell a crosswalk hit from a name match from a miss.
 */
import { type NameMatch, type NbaRosterPlayer, matchNbaNames } from "@fa/ingest";

export interface NbaIdCrosswalk {
  ids: Record<string, { name: string; espnId: string }>;
}

export interface NbaIdResolution {
  id: string;
  name: string;
  athleteId?: string;
  via: "crosswalk" | NameMatch["via"] | "namesake";
  /** Why a unique name match was refused (`via: "namesake"`). */
  refused?: string;
}

/**
 * The namesake guard for players nobody holds yet, the free-agent pool (Oct 29 2026: a guard on no NBA team called
 * "Jalen Johnson" took the Hawks star's record). A name match may not land on an ESPN player a rostered player already
 * resolves to (`taken`, ESPN ids), and a player the platform shows on no NBA team (`noTeam`, platform ids) may not take
 * one ESPN lists on a team. Every name path goes through it: ESPN's rosters here, the past seasons' lines in
 * `dynastyPlayerInputs`; the draft slot needs an ESPN id first. The crosswalk, checked by hand, is never refused.
 */
export interface NameGuard {
  taken: ReadonlySet<string>;
  noTeam: ReadonlySet<string>;
}

/** Why the guard refuses a name match of player `p` onto ESPN's `athleteId`; undefined when it may stand. */
export function namesakeReason(guard: NameGuard | undefined, p: { id: string; name: string }, athleteId: string, rosters: readonly NbaRosterPlayer[]): string | undefined {
  if (!guard) return undefined;
  if (guard.taken.has(athleteId)) return `the ${p.name} with an NBA record is on a roster`;
  const espn = guard.noTeam.has(p.id) ? rosters.find((r) => r.athleteId === athleteId && r.team) : undefined;
  if (espn) return `Fantrax shows him on no NBA team; ESPN's ${espn.name} plays for ${espn.team}`;
  return undefined;
}

export function resolveNbaIds(players: ReadonlyArray<{ id: string; name: string }>, rosters: readonly NbaRosterPlayer[], opts: { crosswalk?: NbaIdCrosswalk; aliases?: Record<string, string>; guard?: NameGuard } = {}): Map<string, NbaIdResolution> {
  const out = new Map<string, NbaIdResolution>();
  const byName = players.filter((p) => !opts.crosswalk?.ids[p.id]);
  const matched = new Map(matchNbaNames(byName.map((p) => p.name), rosters, { aliases: opts.aliases }).map((m) => [m.name, m]));
  for (const p of players) {
    const x = opts.crosswalk?.ids[p.id];
    if (x) {
      out.set(p.id, { id: p.id, name: p.name, athleteId: x.espnId, via: "crosswalk" });
      continue;
    }
    const m = matched.get(p.name)!;
    const refused = m.via === "unique" ? namesakeReason(opts.guard, p, m.athleteId!, rosters) : undefined;
    if (refused) out.set(p.id, { id: p.id, name: p.name, via: "namesake", refused });
    else out.set(p.id, { id: p.id, name: p.name, athleteId: m.via === "unique" ? m.athleteId : undefined, via: m.via });
  }
  return out;
}
