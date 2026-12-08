/**
 * The Hawks' 2027 offseason plan (docs/OFFSEASON-PLANNER.md; Kyle, Nov 23 2026): built from the newest reads after each
 * contracts board (the nightly sweep and every salary read) and saved as `hawks-offseason` for the Cap tab, the app's
 * front office and the trade ideas' next-summer line. Reads only snapshots: no site is asked anything.
 */
import { type FodsCapPage, rereadCapTables } from "@fa/connector-fods";
import { type Db, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { type BoardContractInput, type OffseasonBoardPick, type OffseasonPlan, offseasonPlan, rookieScale, seasonText } from "@fa/planner";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq } from "drizzle-orm";
import { type ContractsSnapshot, type TeamValuesLike, HAWKS, boardValues, franchiseKey, frontOfficeConfig } from "./hawks-contracts";

export const OFFSEASON_KIND = "hawks-offseason";

async function latest<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

/** What the league map snapshot carries that the plan reads. */
interface LeagueSnapshotLike {
  myTeamId: string;
  values: Record<string, TeamValuesLike>;
  map?: Array<{ teamId: string; name: string; picks?: { list?: Array<{ year: number; round: 1 | 2; from: string; fromTeamId?: string }> } }>;
  standings?: Array<{ teamId: string; rank: number }>;
}

export interface HawksOffseasonSnapshot extends OffseasonPlan {
  generatedAt: string;
  sources: { boardAt: string; myTeamAt?: string; leagueAt?: string; capTablesAt?: string };
}

/** FODS's own exact total for `season`'s active unit, when no dead money is owed that season (the cap table's counts it). */
function exactTotal(page: FodsCapPage, season: string): number | undefined {
  const i = page.seasons.indexOf(season);
  const dead = (page.deadMoney ?? []).some((d) => (d.years.find((y) => y.season === season)?.salary ?? 0) > 0);
  return i >= 0 && !dead ? page.units.find((u) => u.unit === "active")?.totals?.[i] : undefined;
}

/** Builds and saves the plan from the newest board, league map, My Team and cap tables; undefined without a board. */
export async function refreshOffseasonPlan(db: Db, deps: { now: Date; ruleset: Ruleset }): Promise<HawksOffseasonSnapshot | undefined> {
  const board = await latest<ContractsSnapshot>(db, "hawks-contracts");
  const cap = deps.ruleset.cap;
  if (!board || !cap) return undefined;
  const mine = await latest<{ page: FodsCapPage; from?: "cap-table" }>(db, "fods-my-team");
  const league = await latest<LeagueSnapshotLike>(db, "hawks-league");
  const tablesRead = await latest<{ teams: Array<{ name: string; teamId: string; page?: FodsCapPage; error?: string }>; html?: Record<string, string> }>(db, "fods-cap-tables");
  // The draft board (the finish odds and the lottery, Dec 6 2026): each pick's expected slot and first-year salary.
  const odds = await latest<{ board?: { picks?: OffseasonBoardPick[] } }>(db, "hawks-finish-odds");
  const draftBoard = (odds?.payload.board?.picks ?? []).map((p) => ({ year: p.year, round: p.round, from: p.from, expectedSlot: p.expectedSlot, ...(p.likelySlot !== undefined ? { likelySlot: p.likelySlot } : {}), ...(p.range ? { range: p.range } : {}), ...(p.salary !== undefined ? { salary: p.salary } : {}) }));
  const tables = tablesRead ? rereadCapTables(tablesRead.payload.teams, tablesRead.payload.html).filter((t) => t.page && !t.error) : [];
  const contractsOf = (p: FodsCapPage): BoardContractInput[] => p.units.flatMap((u) => u.contracts);
  const b = board.payload;
  const myName = league ? league.payload.map?.find((t) => t.teamId === league.payload.myTeamId)?.name : undefined;
  // Every other team: its cap table's contracts and its players' values from the league map, matched by franchise.
  const valuesByFranchise = new Map<string, TeamValuesLike>();
  for (const [teamId, v] of Object.entries(league?.payload.values ?? {})) {
    const name = v.teamName ?? league?.payload.map?.find((t) => t.teamId === teamId)?.name;
    if (name) valuesByFranchise.set(franchiseKey(name), v);
  }
  const others = tables
    .filter((t) => !myName || franchiseKey(t.name) !== franchiseKey(myName))
    .map((t) => {
      const v = valuesByFranchise.get(franchiseKey(t.name));
      return { team: t.name, contracts: contractsOf(t.page!), values: v ? boardValues(v) : [] };
    })
    .filter((t) => t.values.length);
  // The Hawks' picks from the league map, each with its original team's place in today's standings.
  const rank = new Map((league?.payload.standings ?? []).map((s) => [s.teamId, s.rank]));
  const myMap = league?.payload.map?.find((t) => t.teamId === league.payload.myTeamId);
  const picks = (myMap?.picks?.list ?? []).map((p) => ({ year: p.year, round: p.round, from: p.from, ...(p.fromTeamId && rank.has(p.fromTeamId) ? { fromRank: rank.get(p.fromTeamId)! } : {}) }));
  const page = mine?.payload.page;
  // With the cap table standing in for My Team every amount is cut down to the $0.1M (audit BUG-221): the plan is told,
  // with FODS's own exact total for next season's active unit (My Team's Total row, else the table's Year Total, which
  // also counts dead money: so only when none is owed that season).
  const fodsTotal = page ? exactTotal(page, seasonText(b.currentSeason + 1)) : undefined;
  const cut = mine?.payload.from === "cap-table" ? { ...(fodsTotal !== undefined ? { fodsTotal } : {}) } : undefined;
  const scale = rookieScale(tables.map((t) => ({ contracts: contractsOf(t.page!) })), b.currentSeason);
  const fo = frontOfficeConfig();
  // The league's size: the standings' rows, never fewer than the worst rank in them (30 without standings).
  const teams = Math.max(league?.payload.standings?.length ?? 0, ...(league?.payload.standings ?? []).map((s) => s.rank)) || 30;
  // A class from fewer teams than the league has (a partial league map, cap tables missing) says so (audit BUG-233).
  const otherTables = tables.filter((t) => !myName || franchiseKey(t.name) !== franchiseKey(myName)).length;
  const otherValues = Object.keys(league?.payload.values ?? {}).filter((id) => id !== league?.payload.myTeamId).length;
  const partialNote = others.length < teams - 1 ? `The free-agent class is from ${others.length} of the ${teams - 1} other teams (cap tables for ${otherTables}, the league map's values for ${otherValues}): a partial class, the other teams' free agents are not in it.` : undefined;
  const plan = offseasonPlan({
    date: b.date,
    currentSeason: b.currentSeason,
    competeSeason: b.competeSeason,
    cap,
    cards: b.cards,
    ...(b.rate ? { rate: b.rate } : {}),
    exceptions: {
      ...(page?.mle ? { mle: (page.mle.used ?? 0) + (page.mle.remaining ?? 0) } : {}),
      ...(page?.bae ? { bae: (page.bae.used ?? 0) + (page.bae.remaining ?? 0), baeUsed: (page.bae.used ?? 0) > 0 } : {}),
    },
    ...(fo.offseason?.decided ? { decided: fo.offseason.decided } : {}),
    picks,
    teams,
    ...(scale ? { rookieScale: scale } : {}),
    ...(draftBoard.length ? { board: draftBoard } : {}),
    league: others,
    ...(cut ? { cut } : {}),
  });
  const snap: HawksOffseasonSnapshot = {
    ...plan,
    ...(partialNote ? { notes: [...plan.notes, partialNote] } : {}),
    generatedAt: deps.now.toISOString(),
    sources: { boardAt: board.fetchedAt.toISOString(), ...(mine ? { myTeamAt: mine.fetchedAt.toISOString() } : {}), ...(league ? { leagueAt: league.fetchedAt.toISOString() } : {}), ...(tablesRead ? { capTablesAt: tablesRead.fetchedAt.toISOString() } : {}) },
  };
  await saveSnapshot(db, { leagueId: HAWKS, source: "planner:hawks", kind: OFFSEASON_KIND, periodKey: b.date, fetchedAt: deps.now, payload: snap });
  return snap;
}
