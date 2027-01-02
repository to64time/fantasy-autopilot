/**
 * G-League drops, made by the cloud on Kyle's Approve (Kyle, Dec 7 2026, yes to "If I build drops into the cloud
 * system, you'll never need to sign in again, and each drop would still wait on your Approve"; docs/GLEAGUE.md → Drops).
 *
 * The drops Kyle names (`front-office.json` `gLeague.drop`, each with his words and date) become one `gleague_drop`
 * row each while the player is still a Hawks G-League signing: on Kyle's to-do with Approve / Reject and one push
 * (`gleague_drop` at `recommend`). The executor (`executeGleagueSubmitted`, lib/hawks-gleague.ts) sends FODS's owner
 * waive form from FODS's own page in the cloud browser, where the stored FODS login signs in, and says `confirmed`
 * only when a re-read shows him off the Hawks. Only a G-League free agent the Hawks won with a bid (no salary, no dead
 * money) is ever dropped: never a league-drafted UP/DOWN player, never a two-way, never Peterson, never the
 * commissioner's force-drop (the write gate refuses `/nba/player/<id>/drop`).
 */
import { executionPolicy, isProtectedPlayer } from "@fa/core";
import { type Db, actions, recordIntent, settingsInForce, snapshots } from "@fa/db";
import { nbaSeasonOfDay } from "@fa/models";
import { nameKey, pacificDay } from "@fa/planner";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { autoFirstStep, startAuto } from "./auto";
import { frontOfficeConfig } from "./hawks-contracts";
import { GLEAGUE_ACTOR, GLEAGUE_PLAN_KIND, GLEAGUE_READ_KIND, type GleagueFaSnapshot, HAWKS, gleagueMyTeam, hawksUntouchable, pendingPlayers, rosterFrom } from "./hawks-gleague";

export const DROP_TYPE = "gleague_drop" as const;
/** How long a drop waits for Kyle's Approve before it expires (the next run asks again while he is still named). */
export const DROP_APPROVAL_MS = 7 * 86_400_000;
/** A drop confirmed this recently keeps the name from being asked again while My Team still lists him (read nightly). */
const DROPPED_QUIET_MS = 30 * 86_400_000;
/** Never dropped, whatever the list says (Kyle: Peterson untouchable; CLAUDE.md → the front office). */
const NEVER_DROP = new Set([nameKey("Darryn Peterson")]);

export interface NamedDrop {
  player: string;
  /** Kyle's words and date. */
  source: string;
}

/** Kyle's named drops (front-office.json `gLeague.drop`): a name and his words for each, or a refusal. */
export function gleagueDrops(read: () => { gLeague?: unknown } = frontOfficeConfig): NamedDrop[] {
  const raw = (read().gLeague as { drop?: unknown } | undefined)?.drop;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error("front-office.json gLeague.drop must be a list of { player, source }");
  return raw.map((d, i) => {
    const o = d as Partial<NamedDrop>;
    if (typeof o.player !== "string" || !o.player.trim() || typeof o.source !== "string" || !o.source.trim()) throw new Error(`front-office.json gLeague.drop[${i}] needs a player and Kyle's words (source)`);
    return { player: o.player.trim(), source: o.source.trim() };
  });
}

async function latest<T>(db: Db, kind: string): Promise<T | undefined> {
  const [row] = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row?.payload as T | undefined;
}

/** Where the drop stands for one named player: his FODS id when he is a droppable Hawks G-League signing, else why not. */
export function dropTarget(
  named: NamedDrop,
  on: {
    /** My Team's G-League and two-way units (lib/hawks-gleague.ts `rosterFrom`). */
    players: Array<{ id: string; name: string; tags: string[]; unit: "g-league" | "two-way"; tagsKnown?: false; salaried?: boolean }>;
    /** FODS's G-League page read (his id from the live auctions or a search). */
    read?: GleagueFaSnapshot;
    /** The latest plan's auctions the Hawks won (newer than My Team's nightly read). */
    won?: string[];
    /** The autopilot's untouchable names (`leagues/autopilot.json`): never dropped (audit BUG-040). */
    untouchable?: readonly string[];
  },
): { fodsId: string; via: string } | { skip: string } {
  const key = nameKey(named.player);
  if (NEVER_DROP.has(key) || isProtectedPlayer(named.player, on.untouchable ?? [])) return { skip: `${named.player} is never dropped` };
  const mine = on.players.find((p) => nameKey(p.name) === key);
  if (mine) {
    if (mine.unit !== "g-league") return { skip: `${named.player} is on a two-way: not a G-League drop` };
    // League-drafted players (FODS's UP/DOWN ELIG) are on rookie deals: letting one go is a waiver with dead money,
    // which stays Kyle's own move on WordPress.
    if (mine.tags.some((t) => /UP\/DOWN/i.test(t))) return { skip: `${named.player} is a league-drafted player (UP/DOWN ELIG): waiving him is Kyle's own cap move` };
    // My Team read only from the cap table, with no full read of him: a rookie deal cannot be ruled out (audit X-03).
    if (mine.tagsKnown === false) return { skip: `${named.player}: My Team was last read from the cap table, which does not show a rookie deal, so his drop waits for a full My Team read` };
    // Past the rookie window FODS drops the badge while the rookie deal runs on: its salary still says so (audit BUG-040).
    if (mine.salaried === true) return { skip: `${named.player} is on a salaried contract (a rookie deal from the draft): waiving him is Kyle's own cap move` };
    return { fodsId: mine.id, via: "My Team" };
  }
  if (on.won?.some((w) => nameKey(w) === key)) {
    const live = on.read?.page.live.find((r) => nameKey(r.name) === key)?.id ?? on.read?.searched[key]?.id;
    if (live) return { fodsId: live, via: "won at auction (My Team not read since)" };
    return { skip: `${named.player} was won but FODS's id for him is not on record yet` };
  }
  return { skip: `${named.player} is not a Hawks G-League player on record (already gone, or never signed)` };
}

/** Players with a drop confirmed lately (My Team may still list them until its nightly read). */
async function recentlyDropped(db: Db, now: Date): Promise<Set<string>> {
  const rows = await db
    .select({ payload: actions.payload })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, DROP_TYPE), inArray(actions.status, ["confirmed", "reported_done"]), gte(actions.updatedAt, new Date(now.getTime() - DROPPED_QUIET_MS))));
  return new Set(rows.map((r) => nameKey(String((r.payload as { player?: string }).player ?? ""))));
}

export interface DropRunDeps {
  now: Date;
  notify: (p: { title: string; body: string; path?: string }) => Promise<void>;
  start?: (actionId: string) => Promise<unknown>;
  arm?: (actionId: string, expiresAt: Date) => Promise<unknown>;
  warn?: (message: string, data: Record<string, unknown>) => void;
  /** For tests: the named drops instead of front-office.json. */
  drops?: NamedDrop[];
}

/** Each named drop not yet made: one row on Kyle's to-do (Approve / Reject), one push for the new ones. */
export async function recordGleagueDrops(db: Db, deps: DropRunDeps): Promise<{ recorded: string[]; pushed: number; notes: string[] }> {
  const { now } = deps;
  const drops = deps.drops ?? gleagueDrops();
  const notes: string[] = [];
  if (!drops.length) return { recorded: [], pushed: 0, notes };
  const read = await latest<GleagueFaSnapshot>(db, GLEAGUE_READ_KIND);
  const myTeam = await gleagueMyTeam(db);
  const roster = rosterFrom(myTeam?.payload, read);
  const plan = await latest<{ standing?: Array<{ player: string; status: string }> }>(db, GLEAGUE_PLAN_KIND);
  const won = (plan?.standing ?? []).filter((s) => s.status === "won").map((s) => s.player);
  const pending = await pendingPlayers(db, now);
  const dropped = await recentlyDropped(db, now);
  const { settings } = await settingsInForce(db, HAWKS);
  const level = settings.automation?.[DROP_TYPE];
  const policyNow = executionPolicy(level);
  const season = nbaSeasonOfDay(pacificDay(now));
  const recorded: string[] = [];
  const fresh: string[] = [];
  for (const d of drops) {
    const key = nameKey(d.player);
    if (dropped.has(key)) {
      notes.push(`${d.player}: dropped already`);
      continue;
    }
    if (pending.has(key)) {
      notes.push(`${d.player}: a G-League row is open or just ended for him`);
      continue;
    }
    const t = dropTarget(d, { players: roster?.players ?? [], ...(read ? { read } : {}), won, untouchable: hawksUntouchable() });
    if ("skip" in t) {
      notes.push(t.skip);
      continue;
    }
    const expiresAt = new Date(now.getTime() + DROP_APPROVAL_MS);
    const r = await recordIntent(db, {
      leagueId: HAWKS,
      period: { season, date: pacificDay(now) },
      type: DROP_TYPE,
      payload: { player: d.player, fodsId: t.fodsId },
      actor: GLEAGUE_ACTOR,
      explanation: {
        source: d.source,
        via: t.via,
        summary: `G League: drop ${d.player}`,
        text: `Drop ${d.player} from the G League (${d.source}). A G-League signing: no salary and no dead money; his spot opens.`,
        todo: `Waive ${d.player} on FODS yourself (My Team → Actions → Waive, no stretch), then tap Done.`,
      },
      approvalExpiresAt: expiresAt,
      // One transaction with the insert; a row an earlier run left `proposed` takes the step now (audit R-01).
      firstStep:
        policyNow === "auto"
          ? autoFirstStep(`named drop: ${d.source}`)
          : policyNow === "after-approval"
            ? { to: "awaiting_approval", actor: "notifier", note: "on Kyle's to-do: Approve to drop him on FODS" }
            : { to: "alerted", actor: "notifier", note: `by hand (level ${level ?? "unset"}): waive him on FODS, then Done` },
    });
    recorded.push(r.action.id);
    if (!r.placed) continue;
    if (policyNow === "auto") await startAuto(r.action.id, { ...(deps.start ? { start: deps.start } : {}), ...(deps.warn ? { warn: deps.warn } : {}) });
    else if (policyNow === "after-approval") await deps.arm?.(r.action.id, expiresAt);
    fresh.push(d.player);
  }
  let pushed = 0;
  if (fresh.length) {
    const ask = policyNow === "after-approval" ? "Approve on the to-do and the system waives him on FODS itself; nothing happens until you tap." : policyNow === "auto" ? "It goes to FODS now." : "Make it on FODS yourself, then tap Done.";
    try {
      await deps.notify({ title: `Hawks G League: drop ${fresh.join(", ")}?`, body: `${fresh.map((p) => `• Drop ${p}: a G-League signing, no salary and no dead money.`).join("\n")}\n${ask}`, path: "/" });
      pushed = 1;
    } catch (e) {
      deps.warn?.("g-league drops: the push failed; the rows wait on the to-do", { error: (e as Error).message });
    }
  }
  return { recorded, pushed, notes };
}
