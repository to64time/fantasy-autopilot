/**
 * The tank tracker in the worker (Kyle, Dec 10 2026: "ok lets start with 1"; docs/TANK-TRACKER.md). After every build
 * of the finish odds (the nightly sweep and each same-day refresh), `refreshTank` builds the `hawks-tank` snapshot from
 * them, the runs before them and tonight's trade ideas (`@fa/planner/nba-tank` buildTank), sends the night's alerts as
 * one push and saves the snapshot with the keys pushed, so an alert goes once. `tankGameFor` gives the lineup run the
 * day's game split on its result; `tradeTankCost` and `pickupTankCost` give a move's cost to the trade agent, the counter
 * replies and the pickups. Reads only stored data: no site, no Browserless unit.
 */
import { type Db, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { FINISH_KIND, type FinishPlayer, type FinishSnapshot } from "@fa/planner/nba-finish-odds";
import { DEFAULT_TANK_GUARD, TANK_KIND, type TankCost, type TankGame, type TankGuard, type TankHistoryPoint, type TankIdeaInput, type TankSnapshot, buildTank, rosterAddCost, tankCostOfView, tankGame, tankPush } from "@fa/planner/nba-tank";
import type { FinishTrade } from "@fa/planner/nba-finish-odds";
import { finishReplayer, parseIdeaPick } from "@fa/planner/nba-finish-odds";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { autopilotPolicy } from "./autopilot";
import { frontOfficeConfig } from "./hawks-contracts";

const HAWKS = "hawks";
const DAY = 86_400_000;
/** Runs of history the trend reads (one a night, the refreshes too). */
const HISTORY_DAYS = 45;

/** The guard on moves (leagues/autopilot.json hawks limits.tankGuard), else the default. */
export function tankGuard(): TankGuard {
  try {
    return autopilotPolicy().leagues[HAWKS]?.limits.tankGuard ?? DEFAULT_TANK_GUARD;
  } catch {
    return DEFAULT_TANK_GUARD;
  }
}

async function latest<T>(db: Db, kind: string): Promise<T | undefined> {
  const [row] = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row?.payload as T | undefined;
}

/** The newest finish odds (the tank's input), or undefined. */
export const latestFinish = (db: Db) => latest<FinishSnapshot>(db, FINISH_KIND);

/**
 * The finish odds of the last `HISTORY_DAYS` days, only the fields the trend and the week-ago columns read (the whole
 * snapshot is about 150 KB): every team's record, expected wins and bottom-3 chance, and μ for the runs 5-10 days back.
 */
export async function tankHistory(db: Db, now: Date): Promise<TankHistoryPoint[]> {
  const since = new Date(now.getTime() - HISTORY_DAYS * DAY);
  const muFrom = new Date(now.getTime() - 10 * DAY);
  const muTo = new Date(now.getTime() - 5 * DAY);
  const rows = await db
    .select({
      date: sql<string>`${snapshots.payload}->>'date'`,
      odds: sql<TankHistoryPoint["odds"]>`(select jsonb_agg(jsonb_build_object('teamId', o->'teamId', 'wins', o->'wins', 'losses', o->'losses', 'expectedWins', o->'expectedWins', 'pBottomThree', o->'pBottomThree')) from jsonb_array_elements(${snapshots.payload}->'odds') o)`,
      mu: sql<Record<string, number[]> | null>`case when ${snapshots.fetchedAt} between ${muFrom.toISOString()} and ${muTo.toISOString()} then ${snapshots.payload}->'inputs'->'mu' else null end`,
    })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, FINISH_KIND), gte(snapshots.fetchedAt, since)))
    .orderBy(snapshots.fetchedAt);
  return rows.filter((r) => r.date && Array.isArray(r.odds)).map((r) => ({ date: r.date, odds: r.odds, ...(r.mu ? { mu: r.mu } : {}) }));
}

export interface TankRunDeps {
  now: Date;
  ruleset: Ruleset;
  /** Tonight's finish odds (read when left out). */
  finish?: FinishSnapshot;
  /** Tonight's ideas with their lottery effect (the brainstorm's and the League tab's). */
  ideas?: readonly TankIdeaInput[];
  /** The push; left out, the alerts are kept on the snapshot and nothing is sent. */
  notify?: (p: { title: string; body: string }) => Promise<unknown>;
  warn?: (m: string, d?: Record<string, unknown>) => void;
}

/** Build tonight's tank snapshot, push its alerts once, save it. Returns a note for the run's summary. */
export async function refreshTank(db: Db, deps: TankRunDeps): Promise<{ note: string; snapshot?: TankSnapshot; pushed: boolean }> {
  const finish = deps.finish ?? (await latestFinish(db));
  if (!finish) return { note: "tank: no finish odds yet", pushed: false };
  const previous = await latest<TankSnapshot>(db, TANK_KIND);
  const history = await tankHistory(db, deps.now);
  const config = frontOfficeConfig().tank;
  const snap = buildTank({ finish, ruleset: deps.ruleset, now: deps.now, history, ...(previous ? { previous } : {}), ...(deps.ideas ? { ideas: deps.ideas } : {}), guard: tankGuard(), ...(config ? { alerts: config.alerts } : {}) });
  let pushed = false;
  const push = tankPush(snap.alerts);
  if (push && deps.notify) {
    try {
      await deps.notify(push);
      snap.pushed = [...snap.pushed, ...snap.alerts.map((a) => a.key)];
      pushed = true;
    } catch (e) {
      // Not noted as pushed: the next build tries again.
      deps.warn?.("tank push failed; the next build tries again", { error: (e as Error).message });
    }
  }
  await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: TANK_KIND, periodKey: snap.date, fetchedAt: deps.now, payload: snap });
  const me = snap.me;
  return {
    note: `tank: bottom 3 ${(100 * me.pBottomThree).toFixed(0)}%${snap.line ? `, ${snap.line.rank.text}, cushion ${snap.line.cushion} games (${snap.line.projectedCushion.toFixed(1)} projected)` : ""}; ${snap.callUps.length} call-up cost${snap.callUps.length === 1 ? "" : "s"}; ${snap.ideas.length} idea${snap.ideas.length === 1 ? "" : "s"} that hurt it${snap.alerts.length ? `; ${snap.alerts.length} alert${snap.alerts.length === 1 ? "" : "s"}${pushed ? " pushed" : " not pushed"}` : ""}`,
    snapshot: snap,
    pushed,
  };
}

/** The ideas of tonight's League tab and brainstorm as the tank reads them (each with its lottery effect, when played). */
export function tankIdeas(input: {
  league?: ReadonlyArray<{ teamId: string; teamName?: string; give: readonly string[]; get: readonly string[]; giveNames?: readonly string[]; getNames?: readonly string[]; lottery?: TankIdeaInput["lottery"] }>;
  brainstorm?: ReadonlyArray<{ key: string; teamName: string; versions: ReadonlyArray<{ label: string; giveNames: readonly string[]; getNames: readonly string[] }>; lottery?: TankIdeaInput["lottery"] }>;
}): TankIdeaInput[] {
  const out: TankIdeaInput[] = [];
  for (const i of input.brainstorm ?? []) {
    const v = i.versions.find((x) => x.label === "expected") ?? i.versions[0];
    if (!v || !i.lottery) continue;
    out.push({ key: i.key, team: i.teamName, give: v.giveNames, get: v.getNames, source: "brainstorm", lottery: i.lottery });
  }
  for (const i of input.league ?? []) {
    if (!i.lottery) continue;
    out.push({ key: `idea:${i.teamId}:${i.give.join(",")}:${i.get.join(",")}`, team: i.teamName ?? i.teamId, give: i.giveNames ?? i.give, get: i.getNames ?? i.get, source: "league", lottery: i.lottery });
  }
  return out;
}

/**
 * A trade's tank cost on the newest finish odds: the Hawks (`a`) send `give`, get `get` (player ids; pick ids
 * "pick:2027|1|OKC" move no strength), both seasons on the same 2,000 runs. Undefined without finish inputs.
 */
export function tradeTankCost(input: { finish: FinishSnapshot | undefined; ruleset: Ruleset; teamId: string; give: readonly string[]; get: readonly string[]; guard?: TankGuard; sims?: number }): TankCost | undefined {
  const f = input.finish;
  if (!f?.inputs) return undefined;
  const players = (ids: readonly string[]) => ids.filter((id) => !parseIdeaPick(id));
  const trade: FinishTrade = { a: f.myTeamId, b: input.teamId, aGives: players(input.give), bGives: players(input.get) };
  if (!trade.aGives.length && !trade.bGives.length) return undefined;
  const replay = finishReplayer({ inputs: f.inputs, ruleset: input.ruleset, c: f.c, tau: f.tau, sims: input.sims ?? 2000 });
  const after = replay.after(trade);
  const b = replay.before.teams.find((t) => t.teamId === f.myTeamId);
  const a = after.teams.find((t) => t.teamId === f.myTeamId);
  if (!b || !a) return undefined;
  return tankCostOfView({ sims: replay.before.sims, picks: [], teams: [{ teamId: f.myTeamId, name: b.name, me: true, wins: [b.expectedWins, a.expectedWins], playoffs: [b.pPlayoffs, a.pPlayoffs], playIn: [b.pPlayIn, a.pPlayIn], threeBalls: [b.pThreeBalls, a.pThreeBalls], bottomThree: [b.pBottomThree, a.pBottomThree], firstPick: [b.pFirstPick, a.pFirstPick] }] }, input.guard ?? tankGuard());
}

/**
 * A pickup's tank cost: the free agent added to the Hawks' bench on the newest finish odds. His P(plays) is his
 * rest-of-season value over his per-game points and his NBA team's games left (capped at 1); without his team or a
 * value, he counts as playing every game (an upper bound).
 */
export function pickupTankCost(input: { finish: FinishSnapshot | undefined; ruleset: Ruleset; player: { id?: string; name: string; positions?: readonly string[]; nbaTeam?: string; perGame: number; ros?: number }; guard?: TankGuard }): TankCost | undefined {
  const f = input.finish;
  if (!f?.inputs || !input.player.nbaTeam || !(input.player.perGame > 0)) return undefined;
  const team = input.player.nbaTeam;
  const games = f.inputs.periods.flatMap((p) => p.dates).filter((d) => (f.inputs!.playing[d] ?? []).includes(team)).length;
  const pPlay = input.player.ros !== undefined && games > 0 ? Math.min(1, Math.max(0, input.player.ros / (input.player.perGame * games))) : 1;
  const add: FinishPlayer = { id: input.player.id ?? `fa:${input.player.name}`, name: input.player.name, positions: input.player.positions?.length ? input.player.positions : ["G", "F", "C"], status: "reserve", nbaTeam: team, perGame: input.player.perGame, pPlay };
  return rosterAddCost({ finish: f, ruleset: input.ruleset, add: [add], guard: input.guard ?? tankGuard() });
}

/** The day's game for the lineup run: the newest finish odds split on its result (Undefined without them). */
export function tankGameFor(finish: FinishSnapshot | undefined, m: { date: string; opponentTeamId: string; opponentName: string; period?: number; pWin?: number }, rivalMin?: number): TankGame | undefined {
  if (!finish) return undefined;
  return tankGame({ finish, date: m.date, opponentId: m.opponentTeamId, opponentName: m.opponentName, ...(m.period !== undefined ? { period: m.period } : {}), ...(m.pWin !== undefined ? { pWin: m.pWin } : {}), ...(rivalMin !== undefined ? { rivalMin } : {}) });
}
