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
  via: "crosswalk" | NameMatch["via"];
}

export function resolveNbaIds(players: ReadonlyArray<{ id: string; name: string }>, rosters: readonly NbaRosterPlayer[], opts: { crosswalk?: NbaIdCrosswalk; aliases?: Record<string, string> } = {}): Map<string, NbaIdResolution> {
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
    out.set(p.id, { id: p.id, name: p.name, athleteId: m.via === "unique" ? m.athleteId : undefined, via: m.via });
  }
  return out;
}
