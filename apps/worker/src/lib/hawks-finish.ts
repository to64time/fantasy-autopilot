/**
 * The finish odds and lottery chances, nightly in the league sweep (Kyle, Nov 30 2026; docs/NBA-FINISH-ODDS.md, model
 * `nba-finish-v1` from study FO-1b). From tonight's standings, every roster's values and the NBA schedule: each team's
 * μ for each period left (`teamPeriodMean` × its habit ratio), the season played out (`simulateFinish`), and the lottery
 * chances of every 2027 first the Hawks hold. The habit totals start from the fit and grow by one period each night a
 * period ends (`foldPending`). One `hawks-finish-odds` snapshot per run; reads nothing from any site.
 */
import { readFileSync } from "node:fs";
import type { MatchupPeriod, StandingsRow } from "@fa/connector-fantrax";
import { type Db, snapshots } from "@fa/db";
import { type NbaGame, gamesOn, saveSnapshot } from "@fa/ingest";
import { FINISH_MODEL, type FinishFit, type FinishPick, type FinishPlayer, type FinishSnapshot, type PendingPeriod, type TradeLotteryView, finishReplayer, foldPending, parseIdeaPick, tradeLotteryView, habitRatios, remainingPeriods, simulateFinish, teamPeriodMean } from "@fa/planner/nba-finish-odds";
import { type WatchList, buildDraftBoard } from "@fa/planner/nba-draft-board";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq } from "drizzle-orm";
import { repoFile } from "./env";
import type { HawksTeamValues } from "./hawks";

export { FINISH_KIND, type FinishPick, type FinishSnapshot } from "@fa/planner/nba-finish-odds";
import { FINISH_KIND } from "@fa/planner/nba-finish-odds";
export const FINISH_LEAGUE_ID = "hawks";

export function finishFit(): FinishFit {
  return JSON.parse(readFileSync(repoFile("fixtures/models/nba-finish-v1.json"), "utf8")) as FinishFit;
}

type Values = Pick<HawksTeamValues, "teamId" | "teamName" | "ros" | "players" | "picks">;

/** A roster as the finish odds read it: Fantrax's positions and status, the projection's per game and P(plays). */
export function finishPlayers(v: Values): FinishPlayer[] {
  const ros = new Map(v.ros.map((r) => [r.id, r]));
  return v.players.map((p) => {
    const r = ros.get(p.id);
    const nbaTeam = r?.team ?? p.nbaTeam;
    return { id: p.id, name: p.name, positions: p.positions, status: p.status, ...(nbaTeam ? { nbaTeam } : {}), perGame: r?.perGame ?? 0, pPlay: r?.pPlay ?? 0 };
  });
}

const gamesOf = (s: StandingsRow) => s.wins + s.losses + s.ties;
const round2 = (x: number) => Math.round(x * 100) / 100;

/** Pure: tonight's odds from tonight's reads and the last run's habit totals and pending period. */
export function buildFinishOdds(input: {
  ruleset: Ruleset;
  fit: FinishFit;
  date: string;
  now: Date;
  myTeamId: string;
  standings: readonly StandingsRow[];
  periods: readonly MatchupPeriod[];
  values: readonly Values[];
  schedule: readonly NbaGame[];
  previous?: Pick<FinishSnapshot, "habit" | "pending">;
  sims?: number;
  seed?: number;
  /** The rookie draft board's inputs (docs/DRAFT-BOARD.md): the slot curve and the rookie scale by slot. */
  board?: { slotValue: (n: number, y: number) => number; scale?: readonly number[]; watch?: WatchList };
  /** The Hawks' G-League unit projected as if called up (`stashProjections`): the tank tracker's call-up costs. */
  stash?: readonly FinishPlayer[];
}): FinishSnapshot {
  const notes: string[] = [];
  const playing = new Map<string, Set<string>>();
  const playingOn = (d: string): ReadonlySet<string> => {
    let s = playing.get(d);
    if (!s) {
      s = new Set(gamesOn(input.schedule, d, { regularSeasonOnly: true }).teams.keys());
      playing.set(d, s);
    }
    return s;
  };
  // The habit totals: the fit's, or last night's, plus the period that ended yesterday.
  const start = input.previous?.habit && input.previous.habit.throughPeriod >= input.fit.throughPeriod ? input.previous.habit : { throughPeriod: input.fit.throughPeriod, teams: input.fit.teams };
  const folded = foldPending(start, input.previous?.pending, input.standings, input.date);
  if (folded.folded) notes.push(`period ${folded.habit.throughPeriod} folded into each manager's habit`);
  const ratios = habitRatios(folded.habit.teams, input.fit.shrinkPeriods);
  const left = remainingPeriods(input.periods, input.date);
  const byTeam = new Map(input.values.map((v) => [v.teamId, finishPlayers(v)]));
  const missing = input.standings.filter((s) => !byTeam.has(s.teamId)).map((s) => s.name);
  if (missing.length) notes.push(`no roster read tonight for ${missing.join(", ")}: their μ is 0, so their odds are not meaningful`);
  const mOf = new Map<string, number[]>();
  for (const s of input.standings) {
    const players = byTeam.get(s.teamId) ?? [];
    mOf.set(s.teamId, left.map((p) => (p.dates.length ? teamPeriodMean(input.ruleset, players, p.dates, playingOn) : 0)));
  }
  const teams = input.standings.map((s) => ({ teamId: s.teamId, name: s.name, wins: s.wins, losses: s.losses, ties: s.ties, pointsFor: s.pointsFor, mu: (mOf.get(s.teamId) ?? []).map((m) => m * (ratios.get(s.teamId) ?? 1)) }));
  const result = simulateFinish({ teams, c: input.fit.c, tau: input.fit.tau, ...(input.sims ? { sims: input.sims } : {}), ...(input.seed !== undefined ? { seed: input.seed } : {}) });
  // The period that starts today: its M saved for tomorrow night's fold (only a period not begun yet: the study's rule).
  const next = left.find((p) => p.start === input.date);
  const pending: PendingPeriod | undefined =
    folded.keep ??
    (next
      ? {
          period: next.period,
          start: next.start,
          end: next.end,
          m: Object.fromEntries(input.standings.map((s) => [s.teamId, mOf.get(s.teamId)?.[left.indexOf(next)] ?? 0])),
          before: Object.fromEntries(input.standings.map((s) => [s.teamId, { pointsFor: s.pointsFor, games: gamesOf(s) }])),
        }
      : undefined);
  const inProgress = left.find((p) => p.start < input.date);
  if (inProgress) notes.push(`period ${inProgress.period} is under way: its days played are not counted toward its result (the pairings are not read)`);
  const odds = new Map(result.teams.map((t) => [t.teamId, t]));
  const nameOf = new Map(input.standings.map((s) => [s.teamId, s.name]));
  const mine = input.values.find((v) => v.teamId === input.myTeamId);
  const draftYear = Math.max(...input.periods.map((p) => Number(p.end.slice(0, 4))));
  const picks: FinishPick[] = (mine?.picks ?? [])
    .filter((p) => p.year === draftYear && p.round === 1)
    .map((p) => {
      const o = p.fromTeamId ? odds.get(p.fromTeamId) : undefined;
      return { year: p.year, round: p.round, from: p.from, ...(p.fromTeamId ? { fromTeamId: p.fromTeamId } : {}), ...(p.fromTeamId && nameOf.get(p.fromTeamId) ? { fromName: nameOf.get(p.fromTeamId)! } : {}), ...(o ? { pLottery: o.pLottery, pFirstPick: o.pFirstPick, pickDist: o.pickDist } : {}) };
    });
  const last = input.periods.find((p) => p.period === 62);
  // The rookie draft board (Kyle, Dec 6 2026, "Picks now, prospect model next"): every pick of that draft, both rounds.
  const board = input.board
    ? buildDraftBoard({
        year: draftYear,
        myTeamId: input.myTeamId,
        picks: (mine?.picks ?? []).map((p) => ({ ...p, ...(p.fromTeamId && nameOf.get(p.fromTeamId) ? { fromName: nameOf.get(p.fromTeamId)! } : {}) })),
        odds: result.teams,
        slotValue: input.board.slotValue,
        ...(input.board.scale ? { scale: input.board.scale } : {}),
        ...(input.board.watch ? { watch: input.board.watch } : {}),
      })
    : undefined;
  return {
    date: input.date,
    generatedAt: input.now.toISOString(),
    model: FINISH_MODEL,
    myTeamId: input.myTeamId,
    c: input.fit.c,
    tau: input.fit.tau,
    sims: result.sims,
    periodsLeft: result.periodsLeft,
    ...(last ? { seasonEnds: last.end } : {}),
    schedule: result.schedule,
    odds: result.teams,
    picks,
    habit: folded.habit,
    // What the Trades page needs to play a trade out against tonight's season (`tradeFinishEffect`).
    inputs: {
      standings: input.standings.map((s) => ({ teamId: s.teamId, name: s.name, wins: s.wins, losses: s.losses, ties: s.ties, pointsFor: s.pointsFor })),
      rosters: Object.fromEntries([...byTeam].map(([id, ps]) => [id, ps.map((p) => ({ ...p, perGame: round2(p.perGame), pPlay: round2(p.pPlay) }))])),
      ratios: Object.fromEntries([...ratios].map(([id, r]) => [id, Math.round(r * 1e4) / 1e4])),
      periods: left.map((p) => ({ period: p.period, dates: p.dates })),
      playing: Object.fromEntries(left.flatMap((p) => p.dates).map((d) => [d, [...playingOn(d)].sort()])),
      mu: Object.fromEntries(teams.map((t) => [t.teamId, t.mu.map(round2)])),
      ...(input.stash ? { stash: { [input.myTeamId]: input.stash.map((p) => ({ ...p, perGame: round2(p.perGame), pPlay: round2(p.pPlay) })) } } : {}),
    },
    ...(pending ? { pending } : {}),
    ...(board ? { board } : {}),
    notes,
  };
}

/** Tonight's odds, saved; the last run's habit and pending period read from the database. */
export async function refreshFinishOdds(db: Db, input: Omit<Parameters<typeof buildFinishOdds>[0], "previous" | "fit"> & { fit?: FinishFit }): Promise<FinishSnapshot> {
  const [prev] = await db
    .select({ payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, FINISH_LEAGUE_ID), eq(snapshots.kind, FINISH_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const previous = prev?.payload as FinishSnapshot | undefined;
  // The rookie scale by slot for the board: the newest offseason plan's (built from every team's cap table).
  let board = input.board;
  if (board && !board.scale) {
    const [off] = await db
      .select({ payload: snapshots.payload })
      .from(snapshots)
      .where(and(eq(snapshots.leagueId, FINISH_LEAGUE_ID), eq(snapshots.kind, "hawks-offseason")))
      .orderBy(desc(snapshots.fetchedAt))
      .limit(1);
    const scale = (off?.payload as { rookieScale?: { bySlot?: number[] } } | undefined)?.rookieScale?.bySlot;
    if (scale?.length) board = { ...board, scale };
  }
  const snap = buildFinishOdds({ ...input, fit: input.fit ?? finishFit(), ...(previous ? { previous } : {}), ...(board ? { board } : {}) });
  await saveSnapshot(db, { leagueId: FINISH_LEAGUE_ID, source: "worker", kind: FINISH_KIND, periodKey: input.date, fetchedAt: input.now, payload: snap });
  return snap;
}

/** One idea's trade, as the ideas write it: my players and picks ("pick:2027|1|OKC") out, theirs in. */
export interface IdeaTrade {
  key: string;
  teamId: string;
  give: readonly string[];
  get: readonly string[];
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const pair = (p: readonly [number, number]): [number, number] => [r3(p[0]), r3(p[1])];

/**
 * The lottery effect of each nightly idea (Kyle, Nov 30 2026: "build the lottery effect into the trade ideas"): the season
 * without a trade played once on tonight's finish-odds inputs, then each idea's own (`finishReplayer`, 2,000 seasons on
 * one seed), the same trade twice computed once. Ideas past the time budget get none; the count says so.
 */
export function ideaLotteries(input: {
  finish: FinishSnapshot;
  ruleset: Ruleset;
  trades: readonly IdeaTrade[];
  /** The other team's Fantrax picks (for the firsts an idea gets). */
  theirPicks: (teamId: string) => ReadonlyArray<{ year: number; round: 1 | 2; from: string; fromTeamId?: string; fromName?: string }>;
  sims?: number;
  budgetMs?: number;
  clock?: () => number;
}): { byKey: Map<string, TradeLotteryView>; done: number; skipped: number } {
  const byKey = new Map<string, TradeLotteryView>();
  const f = input.finish;
  if (!f.inputs) return { byKey, done: 0, skipped: input.trades.length };
  const clock = input.clock ?? (() => Date.now());
  const start = clock();
  const budget = input.budgetMs ?? 60_000;
  const replay = finishReplayer({ inputs: f.inputs, ruleset: input.ruleset, c: f.c, tau: f.tau, sims: input.sims ?? 2000 });
  const year = f.seasonEnds ? Number(f.seasonEnds.slice(0, 4)) : (f.picks[0]?.year ?? 0);
  const seen = new Map<string, TradeLotteryView>();
  let done = 0;
  let skipped = 0;
  for (const t of input.trades) {
    const players = (ids: readonly string[]) => ids.filter((id) => !id.startsWith("pick:"));
    // A protected 1st or a swap may not convey: only a plain 1st changes hands in the lottery view.
    const firsts = (ids: readonly string[]) => ids.map(parseIdeaPick).filter((p): p is NonNullable<typeof p> => !!p && !p.term && p.year === year && p.round === 1);
    const sig = `${t.teamId}|${[...t.give].sort().join(",")}|${[...t.get].sort().join(",")}`;
    const cached = seen.get(sig);
    if (cached) {
      byKey.set(t.key, cached);
      continue;
    }
    if (clock() - start > budget) {
      skipped += 1;
      continue;
    }
    const after = replay.after({ a: f.myTeamId, b: t.teamId, aGives: players(t.give), bGives: players(t.get) });
    const getCodes = new Set(firsts(t.get).map((p) => p.from));
    const getFirsts = input.theirPicks(t.teamId).filter((p) => p.year === year && p.round === 1 && getCodes.has(p.from));
    const v = tradeLotteryView({ before: replay.before, after, myTeamId: f.myTeamId, theirTeamId: t.teamId, myFirsts: f.picks, giveCodes: firsts(t.give).map((p) => p.from), getFirsts, year });
    const view: TradeLotteryView = {
      sims: v.sims,
      teams: v.teams.map((x) => ({ ...x, wins: pair(x.wins), playoffs: pair(x.playoffs), playIn: pair(x.playIn), threeBalls: pair(x.threeBalls), bottomThree: pair(x.bottomThree), firstPick: pair(x.firstPick) })),
      picks: v.picks.map((p) => ({ ...p, inLottery: pair(p.inLottery), firstPick: pair(p.firstPick), avgSlot: [p.avgSlot[0] === undefined ? undefined : r3(p.avgSlot[0]), p.avgSlot[1] === undefined ? undefined : r3(p.avgSlot[1])] })),
    };
    seen.set(sig, view);
    byKey.set(t.key, view);
    done += 1;
  }
  return { byKey, done, skipped };
}

