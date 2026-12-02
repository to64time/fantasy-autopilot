/**
 * One executor pass, the same on Kyle's PC (`apps/pc-executor`) and in the cloud browser (`apps/worker` yahoo-cloud):
 * read the rosters, or run the approved moves and re-read after a confirmed one. Every pass holds the league's executor
 * lease (`@fa/db` withLease), so the PC and the cloud never act at the same time; the lease is renewed before each move.
 * A Yahoo sign-in page met before a move posts, a lost lease, or a browser that cannot be reached stops the pass with the
 * remaining moves still approved; a page Yahoo will not show holds only the move that needed it. On the PC a sign-in page
 * opens a `login-challenge` exception; nothing ever tries to sign in.
 */
import type { MarketSnapshot } from "@fa/core";
import { type Db, LeaseLostError, raiseException, snapshots, withLease } from "@fa/db";
import type { PlayerIndex } from "@fa/players";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq } from "drizzle-orm";
import { LoginRequiredError, PageUnavailableError, ProviderUnavailableError, type YahooBrowser } from "./browser";
import { OutOfTimeError, executeSubmitted, type ExecuteReport } from "./execute";
import { saveMarketSnapshot } from "./market";
import { importRosters, latestImportStamp } from "./roster";
import type { YahooLeagueRef } from "./urls";

export interface PassContext {
  db: Db;
  browser: YahooBrowser;
  /** Our league id ("hypeseason"). */
  leagueId: string;
  ref: YahooLeagueRef;
  season: number;
  ruleset: Ruleset;
  index: PlayerIndex;
  /** Yahoo team numbers to import (1..12). */
  teams: number[];
  /** Lease holder, unique per process: "pc:<host>:<pid>", "cloud:<run id>". */
  holder: string;
  /** Ledger actor for the moves this executor runs. */
  actor?: string;
  /**
   * Whether a Yahoo sign-in page opens the league's `login-challenge` exception, which stops every executor and the plan
   * alerts until Kyle signs in (default true: the PC's own session is the one that failed). The cloud passes false: its
   * session is marked instead, so a sign-in prompt seen only from the cloud never blocks the PC or the alerts.
   */
  loginBlocks?: boolean;
  /** Called before each move, after the lease is renewed (the cloud opens a fresh connection here). */
  ready?: () => Promise<void>;
  /**
   * No move (and no re-read after a save) starts after this time: the cloud's run is killed at its platform's time limit,
   * and a kill between a save and its ledger write would leave the move looking unsent. The moves not run stay approved.
   */
  deadline?: Date;
  log: (line: string) => void;
  error: (line: string) => void;
}

const pastDeadline = (ctx: PassContext) => !!ctx.deadline && Date.now() >= ctx.deadline.getTime();
/**
 * A save may still go out this long past the deadline (the move's page loads took a while), and no later: from the save
 * to its ledger write is at most about a minute and a half, inside the room the deadline leaves.
 */
export const SAVE_GRACE_MS = 45_000;

export type PassResult =
  | { outcome: "done"; report?: ExecuteReport; imported: number }
  | { outcome: "out-of-time"; message: string }
  | { outcome: "busy"; holder: string; expiresAt?: Date }
  | { outcome: "login-required"; message: string }
  | { outcome: "unavailable"; message: string }
  | { outcome: "page-unavailable"; message: string };

/** Import every team's roster for `week` (the roster-import snapshot the planner reads), logging what was found. */
export async function readRosters(ctx: PassContext, week: number): Promise<void> {
  const r = await importRosters(ctx.db, ctx.browser, { ref: ctx.ref, teams: ctx.teams, leagueId: ctx.leagueId, period: { season: ctx.season, week }, ruleset: ctx.ruleset, index: ctx.index });
  ctx.log(`imported ${r.teams} rosters -> snapshot ${r.snapshotId}; ${r.problems.length} with problems; ${r.detectedOverrides.length} manual override(s) detected`);
  for (const p of r.problems) ctx.error(`  team ${p.team}: ${JSON.stringify(p.unresolved)} ${JSON.stringify(p.violations)}`);
  for (const o of r.detectedOverrides) ctx.log(`  override: ${o.playerId} ${o.from} -> ${o.to}`);
  for (const c of r.confirmed) ctx.log(`  confirmed from the page: ${c.type} ${c.actionId}`);
  ctx.log(`  ${r.tradeOffers.length} trade offer(s) pending on the team page${r.tradeOffers.length ? " (the next plan grades them)" : ""}`);
  for (const o of r.tradeOffers) ctx.log(`  offer ${o.id}: team ${o.otherTeam ?? "?"} give ${o.give.join(", ") || "-"} get ${o.get.join(", ") || "-"}${o.unresolved.length ? ` unresolved ${o.unresolved.join(", ")}` : ""}${o.reviewUrl ? "" : " (no review link)"}`);
}

/** The week the planner is working on: the latest recorded plan's, when it is this season's. */
export async function planWeek(db: Db, leagueId: string, season: number): Promise<number | undefined> {
  const rows = await db.select({ periodKey: snapshots.periodKey }).from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "plan"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const m = rows[0]?.periodKey?.match(/^(\d{4})-w(\d{2})$/);
  return m && Number(m[1]) === season ? Number(m[2]) : undefined;
}

/**
 * Re-import the rosters when the latest import is older than `hours` or from another week than `week`, so the source
 * log carries Yahoo's current number before each kickoff (and the planner sees the rosters as they are).
 */
export async function reimportIfStale(ctx: PassContext, week: number | undefined, hours: number): Promise<boolean> {
  if (!(hours > 0) || !week) return false;
  const latest = await latestImportStamp(ctx.db, ctx.leagueId);
  const key = `${ctx.season}-w${String(week).padStart(2, "0")}`;
  const ageHours = latest ? (Date.now() - latest.fetchedAt.getTime()) / 3_600_000 : Infinity;
  if (latest && latest.periodKey === key && ageHours < hours) return false;
  ctx.log(`${new Date().toISOString()} re-importing rosters for week ${week}: latest import ${latest ? `${latest.periodKey} ${ageHours.toFixed(1)} h old` : "none"}`);
  await readRosters(ctx, week);
  return true;
}

/**
 * `runsMoves`: whether this pass runs the approved moves. Only such a pass stamps the lease's `last_pass_at`, which the PC's
 * quick wake reads as "every Approve before this was handled"; a read pass stamping it would hide a tap made just before
 * it (audit BUG-049).
 */
async function leased(ctx: PassContext, fn: (renew: () => Promise<void>) => Promise<PassResult>, opts: { runsMoves: boolean }): Promise<PassResult> {
  try {
    const r = await withLease(ctx.db, ctx.leagueId, ctx.holder, fn, { runsMoves: opts.runsMoves });
    if (!r.ran) {
      ctx.log(`${new Date().toISOString()} another executor (${r.holder}) holds the lease until ${r.expiresAt.toISOString()}; nothing done`);
      return { outcome: "busy", holder: r.holder, expiresAt: r.expiresAt };
    }
    return r.value;
  } catch (e) {
    // Each of these stops the pass before its next move: the moves not yet run stay approved for the next pass.
    if (e instanceof LeaseLostError) {
      ctx.log(`${new Date().toISOString()} ${e.message}`);
      return { outcome: "busy", holder: e.holder };
    }
    if (e instanceof OutOfTimeError) {
      ctx.log(`${new Date().toISOString()} ${e.message}`);
      return { outcome: "out-of-time", message: e.message };
    }
    if (e instanceof ProviderUnavailableError) {
      ctx.error(`${new Date().toISOString()} the browser is unavailable: ${e.message}`);
      return { outcome: "unavailable", message: e.message };
    }
    if (e instanceof PageUnavailableError) {
      ctx.error(`${new Date().toISOString()} Yahoo did not show a page: ${e.message}`);
      return { outcome: "page-unavailable", message: e.message };
    }
    if (!(e instanceof LoginRequiredError)) throw e;
    if (ctx.loginBlocks !== false) await raiseException(ctx.db, { leagueId: ctx.leagueId, kind: "login-challenge", message: e.message });
    ctx.error(e.message);
    return { outcome: "login-required", message: e.message };
  }
}

/** `read`: import all rosters for `week`, and store Yahoo's market ranks when given. */
export async function readPass(ctx: PassContext, week: number, market?: MarketSnapshot): Promise<PassResult> {
  return leased(ctx, async () => {
    await readRosters(ctx, week);
    if (market) {
      const id = await saveMarketSnapshot(ctx.db, ctx.leagueId, market);
      ctx.log(`market: ${market.rows.length} players ranked -> snapshot ${id}; ${market.unresolved.length} unresolved`);
      for (const u of market.unresolved) ctx.error(`  market: ${u.name} (${u.owner}): ${u.reason}`);
    }
    return { outcome: "done", imported: 1 };
  }, { runsMoves: false });
}

/**
 * `run`: execute the approved (submitted) moves. With `reimportHours`, first re-import stale rosters (a bad Yahoo page
 * must not stop the moves; a sign-in page or a browser that is gone does). After any confirmed move the rosters are
 * re-read, so the next plan (a T-90 an hour later) starts from what Yahoo shows, not from the import taken before the
 * save. `report` is filled as the moves run, so a caller still has their results when the pass stops early.
 */
export async function runPass(
  ctx: PassContext,
  opts: { week?: number; reimportHours?: number; report?: ExecuteReport; now?: Date; onMovesDone?: (report: ExecuteReport) => Promise<void> } = {},
): Promise<PassResult> {
  return leased(ctx, async (renew) => {
    let imported = 0;
    if (opts.reimportHours !== undefined) {
      try {
        if (await reimportIfStale(ctx, opts.week ?? (await planWeek(ctx.db, ctx.leagueId, ctx.season)), opts.reimportHours)) imported++;
      } catch (e) {
        if (e instanceof LoginRequiredError || e instanceof ProviderUnavailableError) throw e;
        ctx.error(`${new Date().toISOString()} roster re-import failed, continuing: ${(e as Error).message}`);
      }
    }
    const week = opts.week ?? (await planWeek(ctx.db, ctx.leagueId, ctx.season));
    const beforeMove = async () => {
      if (pastDeadline(ctx)) throw new OutOfTimeError();
      await renew();
      await ctx.ready?.();
    };
    // Right before each save: not too close to the platform's time limit, and the lease renewed again, so a pass that
    // stalled after its page loads (a sleeping PC) and lost the lease meanwhile stops there, with nothing sent.
    const beforePost = async () => {
      if (ctx.deadline && Date.now() > ctx.deadline.getTime() + SAVE_GRACE_MS) throw new OutOfTimeError();
      await renew();
    };
    const report = await executeSubmitted(ctx.db, ctx.browser, { leagueId: ctx.leagueId, ref: ctx.ref, season: ctx.season, ruleset: ctx.ruleset, index: ctx.index, currentWeek: week, actor: ctx.actor, beforeMove, beforePost, beforeWrite: renew, report: opts.report, now: opts.now });
    ctx.log(`${new Date().toISOString()} considered ${report.considered} approved move(s)`);
    for (const r of report.results) ctx.log(`  ${r.outcome.padEnd(9)} ${r.type} ${r.actionId}: ${r.note}`);
    // Before the roster re-read, which can take a while: the cloud pushes what Kyle must hear about now.
    await opts.onMovesDone?.(report);
    if (week && report.results.some((r) => r.outcome === "confirmed") && !pastDeadline(ctx)) {
      try {
        await renew();
        await readRosters(ctx, week);
        imported++;
      } catch (e) {
        if (e instanceof LoginRequiredError) throw e;
        ctx.error(`${new Date().toISOString()} roster re-read after the save failed, continuing: ${(e as Error).message}`);
      }
    }
    return { outcome: "done", report, imported };
  }, { runsMoves: true });
}
