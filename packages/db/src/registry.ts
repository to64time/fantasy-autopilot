/**
 * The league registry. What used to live only in leagues/leagues.json (mode, my team, ruleset and fit paths, team
 * names, the schedule, the waiver alert) is kept in `leagues.registry`; the jobs and the site read it from there.
 *
 * Who wins, key by key:
 * - Keys the site cannot edit (mode, myTeam, rulesetPath, fitPath, schedule) always follow the file: `pnpm db:seed`
 *   writes them on every run, so changing them stays "edit leagues.json, commit, run Set up database".
 * - Keys the site can edit (teamNames, the waiver alert; the league's name lives in `leagues.name`) are written from
 *   the file only while the database has none, so an edit made on the site survives a re-seed. `--registry-from-file`
 *   (the workflow's `registry_from_file` input) puts the file's values back over the site's.
 */
import { eq } from "drizzle-orm";
import { boundWaits } from "./locks";
import type { Db } from "./client";
import { LEAGUE_MODES, type LeagueMode, type LeagueRegistry, WEEKDAYS, type Weekday, leagues, type platformEnum, type sportEnum } from "./schema";

/** A leagues.json entry, as far as the registry goes (the file carries more: preferences, automation, notes). */
export interface RegistryFileEntry {
  id: string;
  mode?: string;
  myTeam?: number | null;
  rulesetPath?: string;
  fitPath?: string | null;
  teamNames?: Record<string, string>;
  schedule?: Record<string, Array<[number, number]>>;
  waivers?: { alert?: { day: string; time: string } };
}

/** The keys the site may change; everything else follows the file. */
export const SITE_EDITABLE_KEYS = ["teamNames", "waivers"] as const;
const FILE_KEYS = ["mode", "myTeam", "rulesetPath", "fitPath", "schedule"] as const;

export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_NAME = 60;

function teamNumber(key: string, where: string): number {
  const n = Number(key);
  if (!/^\d+$/.test(key) || !Number.isInteger(n) || n < 1 || n > 40) throw new RegistryError(`${where}: "${key}" is not a team number (1-40)`);
  return n;
}

/** A display name: trimmed, 1-60 characters, no control characters. */
export function cleanTeamName(name: unknown, where: string): string {
  if (typeof name !== "string") throw new RegistryError(`${where}: the name must be text`);
  const t = name.trim();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
  if (!t || t.length > MAX_NAME || /[\u0000-\u001f\u007f]/.test(t)) throw new RegistryError(`${where}: a name is 1-${MAX_NAME} characters`);
  return t;
}

/** The waiver alert, checked: a weekday and a 24-hour HH:MM time. */
export function parseWaiverAlert(x: unknown, where: string): { day: Weekday; time: string } {
  const a = x as { day?: unknown; time?: unknown } | null;
  if (!a || typeof a !== "object") throw new RegistryError(`${where}: the waiver alert needs a day and a time`);
  if (!(WEEKDAYS as readonly unknown[]).includes(a.day)) throw new RegistryError(`${where}: the day must be one of ${WEEKDAYS.join(", ")}`);
  if (typeof a.time !== "string" || !TIME.test(a.time)) throw new RegistryError(`${where}: the time must be HH:MM on a 24-hour clock`);
  return { day: a.day as Weekday, time: a.time };
}

function repoPath(x: unknown, where: string): string {
  if (typeof x !== "string" || !x.trim()) throw new RegistryError(`${where}: a repo path is required`);
  if (x.startsWith("/") || x.includes("\\") || x.split("/").includes("..")) throw new RegistryError(`${where}: "${x}" is not a path inside the repo`);
  return x;
}

/** Check a registry's shape (from the file or from the database) and return it in canonical form. Throws RegistryError. */
export function parseRegistry(x: RegistryFileEntry | LeagueRegistry, leagueId: string): LeagueRegistry {
  const where = `league ${leagueId}`;
  const mode = (x.mode ?? "observe") as LeagueMode;
  if (!(LEAGUE_MODES as readonly string[]).includes(mode)) throw new RegistryError(`${where}: mode must be one of ${LEAGUE_MODES.join(", ")}, got ${JSON.stringify(x.mode)}`);
  const myTeam = x.myTeam ?? null;
  if (myTeam !== null && (!Number.isInteger(myTeam) || myTeam < 0)) throw new RegistryError(`${where}: myTeam must be a team number, got ${JSON.stringify(x.myTeam)}`);
  const teamNames: Record<string, string> = {};
  for (const [k, v] of Object.entries(x.teamNames ?? {})) teamNames[String(teamNumber(k, `${where} teamNames`))] = cleanTeamName(v, `${where} team ${k}`);
  const schedule: Record<string, Array<[number, number]>> = {};
  for (const [week, pairs] of Object.entries(x.schedule ?? {})) {
    const w = Number(week);
    if (!/^\d+$/.test(week) || w < 1 || w > 30) throw new RegistryError(`${where}: schedule week "${week}" is not a week number`);
    if (!Array.isArray(pairs)) throw new RegistryError(`${where}: schedule week ${week} is not a list of pairs`);
    schedule[String(w)] = pairs.map((p, i) => {
      if (!Array.isArray(p) || p.length !== 2 || !p.every((t) => Number.isInteger(t) && t >= 1) || p[0] === p[1]) throw new RegistryError(`${where}: schedule week ${week} pair ${i + 1} is not two different team numbers`);
      return [p[0], p[1]] as [number, number];
    });
  }
  const out: LeagueRegistry = {
    mode,
    myTeam,
    rulesetPath: repoPath(x.rulesetPath, `${where} rulesetPath`),
    fitPath: x.fitPath == null ? null : repoPath(x.fitPath, `${where} fitPath`),
    teamNames,
    schedule,
  };
  if (x.waivers?.alert) out.waivers = { alert: parseWaiverAlert(x.waivers.alert, `${where} waivers.alert`) };
  const meta = x as LeagueRegistry;
  for (const k of ["seededAt", "editedAt", "editedBy"] as const) if (typeof meta[k] === "string") out[k] = meta[k];
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Write a league's registry from its leagues.json entry (see the file comment for which keys the file wins). Returns
 * the keys whose stored value changed and the site-edited keys that were kept.
 */
export async function seedRegistry(db: Db, entry: RegistryFileEntry, opts: { overwrite?: boolean; now?: Date } = {}): Promise<{ registry: LeagueRegistry; changed: string[]; kept: string[]; replacedUnreadable?: string }> {
  const fromFile = parseRegistry(entry, entry.id);
  // In one transaction holding the league's row, so a site edit saved at the same moment is not overwritten (audit BUG-050).
  return db.transaction(async (tx) => {
    await boundWaits(tx);
    const [row] = await tx.select({ registry: leagues.registry }).from(leagues).where(eq(leagues.id, entry.id)).for("update");
    if (!row) throw new RegistryError(`league ${entry.id} is not in the database`);
    // A stored registry the current code rejects (a field renamed in a later release, a hand edit): with `overwrite`
    // (`--registry-from-file`) it is replaced by the file's values, the tool meant to put them back (audit B-18; it used
    // to throw before the overwrite was looked at, and the way out was hand SQL). Without it the seed still stops, and
    // says which flag repairs it: site-edited names in that row would be lost, so it is never done unasked.
    let stored: LeagueRegistry | undefined;
    let replacedUnreadable: string | undefined;
    if (row.registry) {
      try {
        stored = parseRegistry(row.registry, entry.id);
      } catch (e) {
        if (!(e instanceof RegistryError)) throw e;
        if (!opts.overwrite) throw new RegistryError(`${e.message} (the registry stored for ${entry.id} no longer parses; --registry-from-file replaces it with the file's values, and any names edited on the site in it are lost)`);
        replacedUnreadable = e.message;
      }
    }
    const out = registrySeeded(stored, fromFile, opts);
    if (out.write) await tx.update(leagues).set({ registry: out.registry }).where(eq(leagues.id, entry.id));
    return { registry: out.registry, changed: out.changed, kept: out.kept, ...(replacedUnreadable ? { replacedUnreadable } : {}) };
  });
}

function registrySeeded(stored: LeagueRegistry | undefined, fromFile: LeagueRegistry, opts: { overwrite?: boolean; now?: Date }): { registry: LeagueRegistry; changed: string[]; kept: string[]; write: boolean } {
  const now = (opts.now ?? new Date()).toISOString();
  if (!stored || opts.overwrite) {
    const registry: LeagueRegistry = { ...fromFile, seededAt: stored?.seededAt ?? now };
    const changed = [...FILE_KEYS, ...SITE_EDITABLE_KEYS].filter((k) => !stored || !same(stored[k], registry[k]));
    return { registry, changed, kept: [], write: true };
  }
  const registry: LeagueRegistry = { ...stored };
  const changed: string[] = [];
  const kept: string[] = [];
  for (const k of FILE_KEYS) {
    if (!same(stored[k], fromFile[k])) changed.push(k);
    (registry as unknown as Record<string, unknown>)[k] = fromFile[k];
  }
  for (const k of SITE_EDITABLE_KEYS) {
    const has = k === "teamNames" ? Object.keys(stored.teamNames).length > 0 : stored.waivers?.alert !== undefined;
    if (has) {
      if (!same(stored[k], fromFile[k])) kept.push(k);
      continue;
    }
    if (fromFile[k] !== undefined && !same(stored[k], fromFile[k])) {
      (registry as unknown as Record<string, unknown>)[k] = fromFile[k];
      changed.push(k);
    }
  }
  return { registry, changed, kept, write: changed.length > 0 };
}

export interface RegisteredLeague {
  id: string;
  name: string;
  sport: (typeof sportEnum.enumValues)[number];
  platform: (typeof platformEnum.enumValues)[number];
  platformLeagueId: string | null;
  platformTeamId: string | null;
  timezone: string;
  /** Undefined until `pnpm db:seed` has written it (the jobs then fall back to leagues.json). */
  registry?: LeagueRegistry;
}

/**
 * Every league with its registry, in a stable order (the file's: HypeSeason, then the Hawks; others by id). A stored
 * registry that does not parse reads as not seeded (the jobs then use leagues.json for that league) and goes to `warn`:
 * it used to throw, which cost every league its registry (audit BUG-208).
 */
export async function readRegistry(db: Db, opts: { warn?: (message: string, data: Record<string, unknown>) => void } = {}): Promise<RegisteredLeague[]> {
  const rows = await db.select().from(leagues);
  const order = (id: string) => (id === "hypeseason" ? 0 : id === "hawks" ? 1 : 2);
  const parsed = (r: (typeof rows)[number]): LeagueRegistry | undefined => {
    if (!r.registry) return undefined;
    try {
      return parseRegistry(r.registry, r.id);
    } catch (e) {
      opts.warn?.("league registry does not parse; read as not seeded", { league: r.id, error: (e as Error).message });
      return undefined;
    }
  };
  return rows
    .map((r) => ({
      id: r.id,
      name: r.name,
      sport: r.sport,
      platform: r.platform,
      platformLeagueId: r.platformLeagueId,
      platformTeamId: r.platformTeamId,
      timezone: r.timezone,
      registry: parsed(r),
    }))
    .sort((a, b) => order(a.id) - order(b.id) || a.id.localeCompare(b.id));
}

/** A change made on the site: the league's name, team names (only teams the registry already lists), the waiver alert. */
export interface RegistryEdit {
  name?: string;
  teamNames?: Record<string, string>;
  /** null removes the alert (no evening claims run is booked). */
  waiverAlert?: { day: string; time: string } | null;
}

export async function updateRegistry(db: Db, leagueId: string, edit: RegistryEdit, actor: string, now: Date = new Date()): Promise<{ name: string; registry: LeagueRegistry }> {
  // Read and written in one transaction holding the league's row: two saves at the same moment both land (audit BUG-050).
  return db.transaction(async (tx) => {
    await boundWaits(tx);
    const [row] = await tx.select({ name: leagues.name, registry: leagues.registry }).from(leagues).where(eq(leagues.id, leagueId)).for("update");
    const out = registryEdited(row, leagueId, edit, actor, now);
    await tx.update(leagues).set(out).where(eq(leagues.id, leagueId));
    return out;
  });
}

function registryEdited(row: { name: string; registry: LeagueRegistry | null } | undefined, leagueId: string, edit: RegistryEdit, actor: string, now: Date): { name: string; registry: LeagueRegistry } {
  if (!row) throw new RegistryError(`league ${leagueId} is not in the database`);
  if (!row.registry) throw new RegistryError(`league ${leagueId} has no registry yet: run Set up database (pnpm db:seed) first`);
  const registry = parseRegistry(row.registry, leagueId);
  const name = edit.name === undefined ? row.name : cleanTeamName(edit.name, "the league's name");
  if (edit.teamNames) {
    const names = { ...registry.teamNames };
    for (const [k, v] of Object.entries(edit.teamNames)) {
      if (!(k in names)) throw new RegistryError(`team ${k} is not in this league`);
      names[k] = cleanTeamName(v, `team ${k}`);
    }
    registry.teamNames = names;
  }
  if (edit.waiverAlert === null) delete registry.waivers;
  else if (edit.waiverAlert) registry.waivers = { ...registry.waivers, alert: parseWaiverAlert(edit.waiverAlert, "the waiver alert") };
  registry.editedAt = now.toISOString();
  registry.editedBy = actor;
  return { name, registry };
}
