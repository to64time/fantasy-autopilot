/**
 * The living dynasty plan (Kyle, Dec 7 2026; docs/DYNASTY-PLAN.md): rebuilt from the newest snapshots after every
 * offseason plan, so after the nightly league sweep, every same-day refresh (a trade) and every FODS salary read: a move
 * shows on it the next time either runs. Saved as `hawks-dynasty-plan` with what changed since the last one. Reads only
 * snapshots: no site is asked anything, no Browserless unit spent.
 */
import { type Db, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { pickWindowValues } from "@fa/planner";
import { DYNASTY_PLAN_KIND, type DynastyPlan, type PlanTeamInput, dynastyPlan } from "@fa/planner/nba-dynasty-plan";
import type { FinishSnapshot } from "@fa/planner/nba-finish-odds";
import { and, desc, eq } from "drizzle-orm";
import { type ContractsSnapshot, type TeamValuesLike, HAWKS, boardValues, frontOfficeConfig } from "./hawks-contracts";
import type { HawksOffseasonSnapshot } from "./hawks-offseason";
import type { DynastyFit } from "@fa/models";
import type { Ruleset } from "@fa/rules";

export interface HawksDynastyPlanSnapshot extends DynastyPlan {
  generatedAt: string;
  sources: { boardAt: string; leagueAt: string; finishAt?: string; offseasonAt?: string };
}

interface LeagueLike {
  myTeamId: string;
  currentSeason?: number;
  values: Record<string, TeamValuesLike & { picks?: Array<{ year: number; round: 1 | 2; from: string; fromTeamId?: string }> }>;
  map?: Array<{ teamId: string; name: string; nowRank: number; standing?: { wins: number; losses: number }; picks?: { list?: Array<{ year: number; round: 1 | 2; from: string; fromTeamId?: string }> } }>;
}

async function latest<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

/** Builds and saves the plan; undefined without a contracts board or a league map. */
export async function refreshDynastyPlan(db: Db, deps: { now: Date; ruleset: Ruleset; dynastyFit: DynastyFit }): Promise<HawksDynastyPlanSnapshot | undefined> {
  const board = await latest<ContractsSnapshot>(db, "hawks-contracts");
  const league = await latest<LeagueLike>(db, "hawks-league");
  const cap = deps.ruleset.cap;
  if (!board || !league?.payload.map || !cap) return undefined;
  const { dynastyFit } = deps;
  const finish = await latest<FinishSnapshot>(db, "hawks-finish-odds");
  const offseason = await latest<HawksOffseasonSnapshot>(db, "hawks-offseason");
  const previous = await latest<HawksDynastyPlanSnapshot>(db, DYNASTY_PLAN_KIND);
  const fo = frontOfficeConfig();
  const b = board.payload;
  const l = league.payload;
  const currentSeason = b.currentSeason;
  const seasons = dynastyFit.window.seasons;
  const rankOf = new Map(l.map!.map((t) => [t.teamId, t.nowRank]));
  const codeToTeam = new Map<string, string>();
  for (const t of l.map!) for (const p of t.picks?.list ?? []) if (p.fromTeamId) codeToTeam.set(p.from, p.fromTeamId);
  // The 2027 draft board's picks (landing odds, four-year values, salaries) beat the round's value for the Hawks.
  const boardPick = new Map((finish?.payload.board?.picks ?? []).map((p) => [`${p.year}|${p.round}|${p.from}`, p]));
  const scale = finish?.payload.board?.scale ?? offseason?.payload.rookieScale?.bySlot;
  const midFirst = scale?.length ? scale[Math.floor(scale.length / 2)] : undefined;

  const teams: PlanTeamInput[] = l.map!.map((t) => {
    const isMine = t.teamId === l.myTeamId;
    const v = l.values[t.teamId];
    const players = v ? boardValues(v).filter((p) => p.id).map((p) => ({ id: p.id!, name: p.name, ...(p.age !== undefined ? { age: p.age } : {}), values: Array.from({ length: seasons }, (_, i) => p.seasons[i] ?? 0) })) : [];
    const picks = (t.picks?.list ?? []).map((p) => {
      const bp = isMine ? boardPick.get(`${p.year}|${p.round}|${p.from}`) : undefined;
      // A board pick's four years are its rookie seasons (the window's seasons from year + 1).
      const values = bp ? Array.from({ length: seasons }, (_, i) => bp.byYear[currentSeason + i - p.year - 1] ?? 0) : pickWindowValues(dynastyFit, p, currentSeason, rankOf.get(p.fromTeamId ?? codeToTeam.get(p.from) ?? ""));
      const salary = isMine ? (p.round === 2 ? 2_000_000 : (bp?.salary ?? midFirst)) : undefined;
      return { year: p.year, round: p.round, from: p.from, values, ...(salary !== undefined ? { salary } : {}) };
    });
    return { teamId: t.teamId, name: t.name, players, picks };
  });

  const me = l.map!.find((t) => t.teamId === l.myTeamId);
  const odds = finish?.payload.odds.find((o) => o.teamId === l.myTeamId);
  const planScenario = offseason?.payload.scenarios.find((s) => s.id === "plan")?.cases.find((c) => c.growth === 0);
  const plan = dynastyPlan({
    date: b.date,
    currentSeason,
    competeSeason: b.competeSeason,
    myTeamId: l.myTeamId,
    teams,
    contracts: b.cards.map((c) => ({ name: c.name, ...(c.fantraxId ? { fantraxId: c.fantraxId } : {}), unit: c.unit, kind: c.kind, ...(c.age !== undefined ? { age: c.age } : {}), ...(c.keeper !== undefined ? { keeper: c.keeper } : {}), call: c.call, years: c.years, ...(c.values ? { values: c.values } : {}), ...(c.after ? { after: c.after } : {}) })),
    cap: { softCap: cap.bands.softCap, luxuryTax: cap.bands.luxuryTax, apron1: cap.bands.apron1, apron2: cap.bands.apron2 },
    ...(b.rate ? { rate: { intercept: b.rate.intercept, perPoint: b.rate.perPoint, min: b.rate.min, max: b.rate.max } } : {}),
    ...(b.starterLine ? { starterValue: b.starterLine.value } : {}),
    untouchable: fo.trades?.untouchable ?? [],
    ...(odds ? { tank: { pBottomThree: odds.pBottomThree, pThreeBalls: odds.pThreeBalls, ...(me?.standing ? { record: `${me.standing.wins}-${me.standing.losses}` } : {}) } } : {}),
    ...(planScenario ? { summerRoom: planScenario.capRoomBeforePicks } : {}),
    ...(previous ? { previous: previous.payload } : {}),
  });
  const snap: HawksDynastyPlanSnapshot = {
    ...plan,
    generatedAt: deps.now.toISOString(),
    sources: { boardAt: board.fetchedAt.toISOString(), leagueAt: league.fetchedAt.toISOString(), ...(finish ? { finishAt: finish.fetchedAt.toISOString() } : {}), ...(offseason ? { offseasonAt: offseason.fetchedAt.toISOString() } : {}) },
  };
  await saveSnapshot(db, { leagueId: HAWKS, source: "planner:hawks", kind: DYNASTY_PLAN_KIND, periodKey: b.date, fetchedAt: deps.now, payload: snap });
  return snap;
}
