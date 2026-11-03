/**
 * One player, many ids. Every source names players differently (Yahoo id, Sleeper id, gsis id,
 * FantasyPros id, plain names), so everything in the system speaks the canonical id and this
 * package translates at the edges.
 *
 * Canonical id: the gsis id ("00-0033119") when the player has one, else "sleeper:<id>", else
 * "yahoo:<id>", else "name:<normalized name>|<pos>". Defenses are "DEF:<team>".
 */
export * from "./teams";
export * from "./load";
export * from "./overrides";
export * from "./names";
import { normalizeName } from "./names";
import { normalizeTeam, type NflTeam } from "./teams";

export const FANTASY_POSITIONS = ["QB", "RB", "WR", "TE", "K", "DEF"] as const;
export type FantasyPosition = (typeof FANTASY_POSITIONS)[number];

export interface PlayerRecord {
  id: string;
  name: string;
  position: FantasyPosition;
  team?: NflTeam;
  gsisId?: string;
  sleeperId?: string;
  yahooId?: string;
  fantasyprosId?: string;
  espnId?: string;
  pfrId?: string;
}


const SUFFIX_NORMALIZED_POSITIONS: Record<string, FantasyPosition> = {
  QB: "QB", RB: "RB", WR: "WR", TE: "TE", K: "K", PK: "K", DEF: "DEF", DST: "DEF", "D/ST": "DEF",
  FB: "RB", HB: "RB",
};
export function normalizePosition(pos: string | undefined | null): FantasyPosition | undefined {
  if (!pos) return undefined;
  return SUFFIX_NORMALIZED_POSITIONS[pos.trim().toUpperCase()];
}

export type IdKind = "gsis" | "sleeper" | "yahoo" | "fantasypros" | "espn" | "pfr";

export interface Resolution {
  player: PlayerRecord;
  /** How the match was made; "name" matches are weaker and are reported so the import can show them. */
  via: IdKind | "name" | "canonical";
}

/** An in-memory index over a set of player records. Build it from the crosswalk CSV or from snapshots. */
export class PlayerIndex {
  private readonly byCanonical = new Map<string, PlayerRecord>();
  private readonly byKey = new Map<string, PlayerRecord>();
  /**
   * Id keys ("espn:2582138") that two different players carry, a crosswalk error: never resolved, since either answer
   * would be a guess (audit BUG-054). `sharedIdConflicts` reports them at build time.
   */
  private readonly ambiguousKeys = new Set<string>();
  private readonly byName = new Map<string, PlayerRecord[]>();

  constructor(records: Iterable<PlayerRecord>) {
    for (const r of records) this.add(r);
  }

  get size(): number {
    return this.byCanonical.size;
  }

  private add(r: PlayerRecord): void {
    const existing = this.byCanonical.get(r.id);
    const merged: PlayerRecord = existing ? { ...existing, ...stripUndefined(r) } : r;
    // A merge replaces the earlier record everywhere: its name entry (the name or position may have changed) and its id
    // entries, so no lookup keeps returning the stale object (audit BUG-054).
    if (existing) this.forget(existing);
    this.byCanonical.set(r.id, merged);
    for (const [kind, value] of idPairs(merged)) {
      const key = `${kind}:${value}`;
      const holder = this.byKey.get(key);
      if (holder && holder.id !== merged.id) this.ambiguousKeys.add(key);
      else this.byKey.set(key, merged);
    }
    const names = this.byName.get(nameKey(merged)) ?? [];
    names.push(merged);
    this.byName.set(nameKey(merged), names);
  }

  private forget(old: PlayerRecord): void {
    const key = nameKey(old);
    const list = (this.byName.get(key) ?? []).filter((p) => p.id !== old.id);
    if (list.length) this.byName.set(key, list);
    else this.byName.delete(key);
    for (const [kind, value] of idPairs(old)) if (this.byKey.get(`${kind}:${value}`) === old) this.byKey.delete(`${kind}:${value}`);
  }

  all(): PlayerRecord[] {
    return [...this.byCanonical.values()];
  }

  get(canonicalId: string): PlayerRecord | undefined {
    return this.byCanonical.get(canonicalId);
  }

  byId(kind: IdKind, value: string | number): PlayerRecord | undefined {
    const key = `${kind}:${value}`;
    return this.ambiguousKeys.has(key) ? undefined : this.byKey.get(key);
  }

  /**
   * Exact normalized-name match within a position. Returns undefined when nothing matches or
   * when two different players share the name (ambiguous: never guess). A single match is returned whatever `team`
   * says: the crosswalk's team goes stale when a player moves (audit BUG-006), so a team that differs is no proof of a
   * namesake. A caller that holds a stronger id (a Yahoo id) must compare it with the match's own (audit BUG-019,
   * `@fa/connector-manual` `resolveRow`).
   */
  byExactName(name: string, position: FantasyPosition, team?: NflTeam): PlayerRecord | undefined {
    const list = this.byName.get(`${normalizeName(name)}|${position}`) ?? [];
    if (list.length === 1) return list[0];
    if (list.length > 1 && team) {
      const onTeam = list.filter((p) => p.team === team);
      if (onTeam.length === 1) return onTeam[0];
    }
    return undefined;
  }

  /** Resolve a source's reference to a player: by id first, then by exact name within the position. */
  resolve(ref: { kind?: IdKind; id?: string | number; name?: string; position?: string; team?: string }): Resolution | undefined {
    if (ref.kind && ref.id !== undefined && ref.id !== null && ref.id !== "") {
      const p = this.byId(ref.kind, ref.id);
      if (p) return { player: p, via: ref.kind };
    }
    const pos = normalizePosition(ref.position);
    if (ref.name && pos) {
      const p = this.byExactName(ref.name, pos, normalizeTeam(ref.team));
      if (p) return { player: p, via: "name" };
    }
    return undefined;
  }
}

function nameKey(r: Pick<PlayerRecord, "name" | "position">): string {
  return `${normalizeName(r.name)}|${r.position}`;
}

function idPairs(r: PlayerRecord): Array<[IdKind, string]> {
  const out: Array<[IdKind, string]> = [];
  if (r.gsisId) out.push(["gsis", r.gsisId]);
  if (r.sleeperId) out.push(["sleeper", r.sleeperId]);
  if (r.yahooId) out.push(["yahoo", r.yahooId]);
  if (r.fantasyprosId) out.push(["fantasypros", r.fantasyprosId]);
  if (r.espnId) out.push(["espn", r.espnId]);
  if (r.pfrId) out.push(["pfr", r.pfrId]);
  return out;
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "")) as Partial<T>;
}

export function canonicalId(r: { gsisId?: string; sleeperId?: string; yahooId?: string; name: string; position: string }): string {
  if (r.gsisId) return r.gsisId;
  if (r.sleeperId) return `sleeper:${r.sleeperId}`;
  if (r.yahooId) return `yahoo:${r.yahooId}`;
  return `name:${normalizeName(r.name)}|${r.position}`;
}

const na = (v: string | undefined): string | undefined => (v === undefined || v === "" || v === "NA" ? undefined : v);

/** The columns of fixtures/players/crosswalk-*.csv (also what the ingest writes from live sources). */
export interface CrosswalkRow {
  id?: string;
  name: string;
  position: string;
  team?: string;
  gsis_id?: string;
  sleeper_id?: string;
  yahoo_id?: string;
  fantasypros_id?: string;
  espn_id?: string;
  pfr_id?: string;
}

export function recordFromRow(row: CrosswalkRow): PlayerRecord | undefined {
  const position = normalizePosition(row.position);
  if (!position) return undefined;
  const base = {
    name: row.name,
    position,
    gsisId: na(row.gsis_id),
    sleeperId: na(row.sleeper_id),
    yahooId: na(row.yahoo_id),
  };
  return stripUndefined({
    ...base,
    id: na(row.id) ?? canonicalId(base),
    team: normalizeTeam(na(row.team)),
    fantasyprosId: na(row.fantasypros_id),
    espnId: na(row.espn_id),
    pfrId: na(row.pfr_id),
  }) as PlayerRecord;
}

/** Build a record for a team defense. */
export function defenseRecord(team: NflTeam): PlayerRecord {
  return { id: `DEF:${team}`, name: `${team} D/ST`, position: "DEF", team };
}
