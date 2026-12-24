/**
 * Turn parsed rows into a validated roster snapshot in canonical ids, checked against the league's
 * ruleset. Unresolved players are reported, never guessed.
 */
import type { Period } from "@fa/core";
import { PlayerIndex, type FantasyPosition, type PlayerRecord, defenseRecord, defenseTeam, normalizePosition, normalizeTeam } from "@fa/players";
import { type RosterPlayer, type Ruleset, type SlotAssignment, type Violation, validateLineup } from "@fa/rules";
import type { PasteRow } from "./paste";
import type { ScrapeRow } from "./scrape";

export interface ImportedPlayer extends RosterPlayer {
  name: string;
  slot: string;
  position: FantasyPosition;
  /** Today's NFL team: the source row's when it shows one (Yahoo's label), else the crosswalk's (audit BUG-006). */
  team?: string;
  yahooId?: string;
  yahooProjected?: number;
  yahooPoints?: number;
  bye: boolean;
  /** How the player was matched to the canonical id. */
  matchedVia: string;
  /** Set when the source's position list does not contain the player file's position (audit D-23); the lineup uses the source's. */
  positionMismatch?: string;
}

export interface Unresolved {
  name: string;
  slot: string;
  yahooId?: string;
  position?: string;
  reason: string;
}

/** Where a roster snapshot came from. "yahoo-page" is the browser connector reading Yahoo's own HTML. */
export type RosterSource = "atmfl-scrape" | "yahoo-paste" | "yahoo-page";

export interface RosterSnapshot {
  leagueId: string;
  period: Period;
  source: RosterSource;
  players: ImportedPlayer[];
  lineup: SlotAssignment[];
  unresolved: Unresolved[];
  violations: Violation[];
  /** True when every player resolved and the lineup has no rule errors. */
  ok: boolean;
}

/** Yahoo slot label -> ruleset slot. Bench and IR are the rules package's reserved names. */
function mapSlot(rs: Ruleset, slot: string): string | undefined {
  if (slot === "BN") return "BN";
  if (slot === "IR" || slot === "IR+" || slot === "IL") return "IR";
  return rs.roster.starters.some((s) => s.slot === slot) ? slot : undefined;
}

/** Yahoo's row position is not in the scrape; infer it from the index, else from a strict slot. */
function positionFromSlot(rs: Ruleset, slot: string): FantasyPosition | undefined {
  const spec = rs.roster.starters.find((s) => s.slot === slot);
  if (spec && spec.eligible.length === 1) return normalizePosition(spec.eligible[0]);
  return undefined;
}

/** One roster row as any source reports it, before resolution to canonical ids. */
export interface SourceRow {
  slot: string;
  name: string;
  yahooId?: string;
  position?: string;
  /** Every position the source lists for the player ("WR,TE" on Yahoo's team page); `position` is the one used to find him (audit D-23). */
  positions?: string;
  team?: string;
  status: string;
  bye: boolean;
  projected?: number;
  points?: number;
}

/**
 * The positions a lineup may use for a player (audit D-23): the source's own list when it gave one (Yahoo's page is
 * what accepts or refuses a slot), else the crosswalk's single position. `mismatch` says so when the source's list
 * does not contain the crosswalk's position.
 */
export function listedPositions(listed: string | undefined, crosswalk: FantasyPosition): { positions: FantasyPosition[]; mismatch?: string } {
  const own = [...new Set((listed ?? "").split(",").map((x) => normalizePosition(x.trim().replace("D/ST", "DEF"))).filter((x): x is FantasyPosition => !!x))];
  if (!own.length) return { positions: [crosswalk] };
  return own.includes(crosswalk) ? { positions: own } : { positions: own, mismatch: `Yahoo lists ${own.join(", ")}; the player file has ${crosswalk}` };
}

function resolveRow(index: PlayerIndex, rs: Ruleset, r: SourceRow): { player: PlayerRecord; via: string } | { reason: string } {
  if (r.yahooId?.startsWith("DEF:") || r.position === "DEF") {
    // The label is the "DEF:<name>" key's name when there is one, else the row's name. A paste names Los Angeles and New
    // York defenses by city alone, which fits two teams, so the team code the row already holds decides (audit BUG-052).
    const label = r.yahooId?.startsWith("DEF:") ? r.yahooId.slice(4) : r.name;
    const team = defenseTeam(label) ?? normalizeTeam(r.team);
    if (!team) return { reason: `unknown defense "${r.yahooId ?? r.name}"` };
    return { player: defenseRecord(team), via: "defense-name" };
  }
  const position = normalizePosition(r.position) ?? positionFromSlot(rs, r.slot);
  if (r.yahooId) {
    const p = index.byId("yahoo", r.yahooId);
    if (p) return { player: p, via: "yahoo-id" };
  }
  // No Yahoo id match (rookies): exact name within the position. Flex/bench rows try each eligible position.
  const candidates: FantasyPosition[] = position
    ? [position]
    : (["QB", "RB", "WR", "TE", "K"] as FantasyPosition[]);
  const found = candidates
    .map((pos) => index.byExactName(r.name, pos, r.team as never))
    .filter((p): p is PlayerRecord => !!p);
  if (found.length === 1) {
    const p = found[0]!;
    // Yahoo ids are one per player: a row whose id is not in the crosswalk is not the record that carries another id,
    // whatever the name (a new "Mike Williams" WR is not the veteran). Unresolved, never guessed (audit BUG-019).
    if (r.yahooId && p.yahooId && p.yahooId !== r.yahooId) {
      return { reason: `name "${r.name}" matches ${p.name} (${p.id}), whose Yahoo id is ${p.yahooId}, not ${r.yahooId}; a different player, add his id to the crosswalk` };
    }
    return { player: p, via: "exact-name" };
  }
  if (found.length > 1) return { reason: `name "${r.name}" matches ${found.length} players; add the Yahoo id` };
  return { reason: `no player named "${r.name}"${position ? ` at ${position}` : ""}${r.yahooId ? ` (Yahoo id ${r.yahooId})` : ""}` };
}

/** Any source's rows -> validated snapshot. The scrape, paste and Yahoo-page importers all end here. */
export function rosterFromRows(input: {
  source: RosterSource;
  leagueId: string;
  period: Period;
  ruleset: Ruleset;
  index: PlayerIndex;
  rows: SourceRow[];
}): RosterSnapshot {
  return build(input.source, input.leagueId, input.period, input.ruleset, input.index, input.rows);
}

function build(
  source: RosterSource,
  leagueId: string,
  period: Period,
  rs: Ruleset,
  index: PlayerIndex,
  rows: SourceRow[],
): RosterSnapshot {
  const players: ImportedPlayer[] = [];
  const lineup: SlotAssignment[] = [];
  const unresolved: Unresolved[] = [];
  for (const r of rows) {
    const slot = mapSlot(rs, r.slot);
    if (!slot) {
      unresolved.push({ name: r.name, slot: r.slot, yahooId: r.yahooId, position: r.position, reason: `unknown slot "${r.slot}"` });
      continue;
    }
    const res = resolveRow(index, rs, r);
    if ("reason" in res) {
      unresolved.push({ name: r.name, slot: r.slot, yahooId: r.yahooId, position: r.position, reason: res.reason });
      continue;
    }
    const p = res.player;
    const eligible = listedPositions(r.positions, p.position);
    players.push({
      id: p.id,
      name: p.name,
      positions: eligible.positions,
      ...(eligible.mismatch ? { positionMismatch: eligible.mismatch } : {}),
      position: p.position,
      // The team the source row shows (Yahoo's label, a paste's code) is today's; the crosswalk's is from its last build
      // and misses every trade or signing since, which moves the player's game, bye and lock (audit BUG-006). A defense is
      // its own team.
      team: (p.position === "DEF" ? undefined : normalizeTeam(r.team)) ?? p.team,
      status: r.status || undefined,
      slot,
      yahooId: r.yahooId?.startsWith("DEF:") ? undefined : (r.yahooId ?? p.yahooId),
      yahooProjected: r.projected,
      yahooPoints: r.points,
      bye: r.bye,
      matchedVia: res.via,
    });
    lineup.push({ slot, playerId: p.id });
  }
  const violations = validateLineup(rs, players, lineup);
  const ok = unresolved.length === 0 && !violations.some((v) => v.severity === "error");
  return { leagueId, period, source, players, lineup, unresolved, violations, ok };
}

/** One team's rows from an ATMFL scrape -> snapshot. */
export function rosterFromScrape(input: {
  leagueId: string;
  season: number;
  team: number;
  rows: ScrapeRow[];
  ruleset: Ruleset;
  index: PlayerIndex;
}): RosterSnapshot {
  const mine = input.rows.filter((r) => r.team === input.team);
  const weeks = new Set(mine.map((r) => r.week));
  if (weeks.size !== 1) throw new Error(`Scrape rows for team ${input.team} cover ${weeks.size} weeks; expected exactly one.`);
  const week = [...weeks][0]!;
  return build(
    "atmfl-scrape",
    input.leagueId,
    { season: input.season, week },
    input.ruleset,
    input.index,
    mine.map((r) => ({ slot: r.slot, name: r.name, yahooId: r.yahooId, status: r.status, bye: r.bye, projected: r.projected, points: r.points })),
  );
}

/** A pasted Yahoo "My Team" page -> snapshot. */
export function rosterFromPaste(input: {
  leagueId: string;
  period: Period;
  rows: PasteRow[];
  ruleset: Ruleset;
  index: PlayerIndex;
}): RosterSnapshot {
  return build(
    "yahoo-paste",
    input.leagueId,
    input.period,
    input.ruleset,
    input.index,
    input.rows.map((r) => ({ slot: r.slot, name: r.name, position: r.position, team: r.team, status: r.status, bye: r.bye })),
  );
}
