/**
 * The NFL custom scans in the worker (Kyle, Oct 29 2026; docs/DASHBOARD.md step 6). `scans-dispatch` (every 15 minutes,
 * the smallest machine) finds the scans due (`dueScansByLeague`) and starts one `scans-run` per league; `runLeagueScans`
 * builds one fresh plan from the latest roster read and the free feeds (Kyle's choice: no Yahoo visit; nothing written
 * to the ledger), reads Tuesday's trade ideas when a trade watch is due, evaluates each scan (`@fa/planner`
 * `evaluateScan`), stores what it found (`recordFindings`: a key found before is not new) and pushes the new findings,
 * one ntfy push per scan (Kyle: push + to-do; no Slack). Each scan's run time and outcome are kept on it for the site.
 */
import { type Db, type Scan, enabledScans, markHitsPushed, markScanRun, ownLeaguePause, recordFindings, snapshots } from "@fa/db";
import type { Plan, ScanFinding, TradeIdeasSnapshot } from "@fa/planner";
import { dueSlot, evaluateScan, scanPush } from "@fa/planner";
import { and, desc, eq } from "drizzle-orm";

export interface DueLeague {
  leagueId: string;
  scanIds: string[];
  /** The newest slot among them: the run's idempotency key carries it. */
  slot: Date;
}

/** The scans due now, grouped by league. */
export function dueScansByLeague(scans: readonly Scan[], now: Date, tz: string): DueLeague[] {
  const out = new Map<string, DueLeague>();
  for (const s of scans) {
    if (!s.enabled) continue;
    const slot = dueSlot(s, now, tz);
    if (!slot) continue;
    const d = out.get(s.leagueId) ?? { leagueId: s.leagueId, scanIds: [], slot };
    d.scanIds.push(s.id);
    if (slot > d.slot) d.slot = slot;
    out.set(s.leagueId, d);
  }
  return [...out.values()];
}

/**
 * The scans due now, leaving out a league paused as a whole on its settings page (its own pause, never the global Stop:
 * a scan makes no move). That pause is the offseason switch, "everything in the league" (Kyle, Dec 27 2026), so a scan
 * left on pushes nothing until Unpause (audit BUG-053); its latest slot runs once after.
 */
export async function dueLeagues(db: Db, now: Date, tz: string): Promise<DueLeague[]> {
  const due = dueScansByLeague(await enabledScans(db), now, tz);
  const out: DueLeague[] = [];
  for (const d of due) if (!(await ownLeaguePause(db, d.leagueId))) out.push(d);
  return out;
}

export interface LeagueScanDeps {
  now: Date;
  tz: string;
  league: { id: string; name: string; sport: "nfl" | "nba" | "mlb"; teamNames: Record<string, string> };
  /** A fresh plan for the current week; throws with the reason when it cannot be built (stale data, no week). */
  plan: () => Promise<Plan>;
  notify: (p: { title: string; body: string; path: string }) => Promise<void>;
  warn?: (message: string, data?: Record<string, unknown>) => void;
}

export interface ScanRunResult {
  scanId: string;
  kind: Scan["kind"];
  found: number;
  fresh: number;
  note: string;
}

async function latestTradeIdeas(db: Db, leagueId: string): Promise<TradeIdeasSnapshot | undefined> {
  const [row] = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "trade-ideas"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row?.payload as TradeIdeasSnapshot | undefined;
}

/** Runs one league's due scans (re-checked against the clock, so a late or repeated start does no double work). */
export async function runLeagueScans(db: Db, scanIds: readonly string[], deps: LeagueScanDeps): Promise<ScanRunResult[]> {
  const scans = (await enabledScans(db)).filter((s) => scanIds.includes(s.id) && s.leagueId === deps.league.id && dueSlot(s, deps.now, deps.tz));
  if (!scans.length) return [];
  const results: ScanRunResult[] = [];
  const done = async (s: Scan, found: number, fresh: number, note: string) => {
    await markScanRun(db, s.id, deps.now, note);
    results.push({ scanId: s.id, kind: s.kind, found, fresh, note });
  };
  if (deps.league.sport !== "nfl") {
    for (const s of scans) await done(s, 0, 0, "Scans run for NFL leagues only.");
    return results;
  }
  // A run started before the league was paused (audit BUG-053): its slot is spent, nothing is read or pushed.
  const off = await ownLeaguePause(db, deps.league.id);
  if (off) {
    for (const s of scans) await done(s, 0, 0, `Not run: the league is paused (${off.reason}).`);
    return results;
  }
  let plan: Plan | undefined;
  let planError: string | undefined;
  try {
    plan = await deps.plan();
  } catch (e) {
    planError = (e as Error).message;
    deps.warn?.("scans: no plan", { league: deps.league.id, error: planError });
  }
  const tradeIdeas = scans.some((s) => s.kind === "trade-watch") ? await latestTradeIdeas(db, deps.league.id) : undefined;
  for (const s of scans) {
    if (!plan && s.kind !== "trade-watch") {
      await done(s, 0, 0, `Not run: the plan could not be built (${planError}).`);
      continue;
    }
    const slot = dueSlot(s, deps.now, deps.tz);
    const findings: ScanFinding[] = evaluateScan(s.kind, s.params, { leagueId: deps.league.id, plan, tradeIdeas, teamNames: deps.league.teamNames, ...(slot ? { slot } : {}), now: deps.now, tz: deps.tz });
    const fresh = await recordFindings(db, s, findings, deps.now);
    let note = findings.length ? `${findings.length} found, ${fresh.length} new` : "Nothing found";
    if (!plan) note += ` (offers not checked: ${planError})`;
    if (fresh.length) {
      try {
        await deps.notify(scanPush(deps.league.name, s.kind, fresh.map((h) => ({ key: h.key, title: h.title, body: h.body, path: h.path }))));
        await markHitsPushed(db, fresh.map((h) => h.id), deps.now);
      } catch (e) {
        note += `; the push failed (${(e as Error).message}), the to-do has them`;
        deps.warn?.("scans: push failed", { scan: s.id, error: (e as Error).message });
      }
    }
    await done(s, findings.length, fresh.length, note);
  }
  return results;
}
