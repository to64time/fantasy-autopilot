/**
 * Summer 2027 (Kyle's build F, Dec 5 2026; docs/OFFSEASON-PLANNER.md → Summer 2027): the nightly sweep's grades of every
 * use of next summer's room (`@fa/planner` `summerUses`: contracts taken for picks, free agents, Kyle's holds re-signed),
 * on the brainstorm's own input, saved as `hawks-summer` for the Cap tab, which puts them in order with Kyle's Keep /
 * Renounce switches (`summerPlan`). Reads only what the sweep already read: no site is asked anything.
 */
import { type Db, holdChoicesOf, leagues, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import type { DraftBoard } from "@fa/planner/nba-draft-board";
import { type BrainstormAsset, type ContractCard, type GoingRate, type OffseasonPlan, type SummerHold, type SummerPlan, type SummerUses, SUMMER_CHARGE, SUMMER_END_BY, summerPlan, summerUses } from "@fa/planner";
import type { Cap, Ruleset } from "@fa/rules";
import { and, desc, eq } from "drizzle-orm";
import { type BuildContext, brainstormInput } from "./hawks-brainstorm";
import { frontOfficeConfig } from "./hawks-contracts";

const HAWKS = "hawks";
export const SUMMER_KIND = "hawks-summer";

export interface HawksSummerSnapshot extends SummerUses {
  date: string;
  generatedAt: string;
  /** The switches the grades were made with (the Cap tab says when they differ from today's). */
  holdChoices: Record<string, "keep" | "renounce" | "sign-and-trade">;
}

/** Kyle's Keep / Renounce on his cap holds (the Cap tab; `leagues.settings.holdChoices`). */
export async function hawksHoldChoices(db: Db): Promise<Record<string, "keep" | "renounce" | "sign-and-trade">> {
  const [row] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, HAWKS));
  return holdChoicesOf(row?.settings);
}

/** Kyle's cap holds next season from the contracts board: a UFA with a hold, by his Fantrax id. */
export function summerHolds(cards: readonly Pick<ContractCard, "name" | "unit" | "fantraxId" | "through" | "after" | "quote">[]): SummerHold[] {
  return cards
    .filter((c) => c.unit !== "g-league" && c.fantraxId && c.through && c.after?.status === "UFA" && (c.after.hold ?? 0) > 0)
    .map((c) => ({ id: c.fantraxId!, name: c.name, hold: c.after!.hold!, through: c.through!, ...(c.quote ? { quote: c.quote } : {}) }));
}

/**
 * My picks in the coming draft valued as the draft board expects them (its four career years from next season: the
 * finish odds and the lottery), in place of the round's value by today's rank; a pick the board lacks keeps its own.
 */
export function drafteesOnBoard(draftees: readonly BrainstormAsset[], board: Pick<DraftBoard, "picks"> | undefined, seasons: number): BrainstormAsset[] {
  return draftees.map((d) => {
    const b = d.pick ? board?.picks.find((p) => p.year === d.pick!.year && p.round === d.pick!.round && p.from === d.pick!.from) : undefined;
    if (!b?.byYear.length) return d;
    return { ...d, values: Array.from({ length: seasons }, (_, s) => (s === 0 ? 0 : Math.round(b.byYear[Math.min(s, b.byYear.length) - 1] ?? 0))) };
  });
}

/** The room the free-agency plan fills: under the soft cap before the room step, by the plan and Kyle's switches. */
export function roomBeforeUses(plan: OffseasonPlan | undefined, cap: Cap, choices: Record<string, "keep" | "renounce" | "sign-and-trade">, uses: SummerUses): number | undefined {
  if (!plan?.rows) return undefined;
  const sp = summerPlan({ plan, cap, choices, uses: { endBy: uses.endBy, uses: uses.uses } });
  // A step with nothing in it is left out of the steps: the payroll is the last step's before the room, else the books.
  const before = new Set(["options", "resign-first", "renounce", "sign-and-trade"]);
  const last = sp.steps.filter((s) => before.has(s.id)).pop();
  return cap.bands.softCap - (last ? last.payroll[0]! : sp.start);
}

/** Grades and saves tonight's uses; returns the run's line. */
export async function refreshSummerUses(db: Db, deps: { now: Date; date: string; ctx: BuildContext; ruleset: Ruleset; cards: readonly ContractCard[]; rate?: GoingRate; holdChoices: Record<string, "keep" | "renounce" | "sign-and-trade"> }): Promise<string> {
  const cap = deps.ruleset.cap;
  if (!deps.rate) return "no summer uses: no going rate on the contracts board tonight";
  if (!cap) return "no summer uses: the ruleset has no cap block";
  const base = brainstormInput(deps.ctx);
  if (!base) return "no summer uses: no dynasty values for the Hawks tonight";
  const [plan, odds] = await Promise.all([latest<OffseasonPlan>(db, "hawks-offseason"), latest<{ board?: DraftBoard }>(db, "hawks-finish-odds")]);
  const seasons = base.rules.weights.length;
  const input = base.me.draftees ? { ...base, me: { ...base.me, draftees: drafteesOnBoard(base.me.draftees, odds?.board, seasons) } } : base;
  const charge = frontOfficeConfig().summer?.charge ?? SUMMER_CHARGE;
  const uses = summerUses({
    brainstorm: input,
    rate: deps.rate,
    cap,
    endBy: SUMMER_END_BY,
    holds: summerHolds(deps.cards),
    charge,
    ...(plan?.restricted ? { restricted: plan.restricted } : {}),
    room: (u) => roomBeforeUses(plan, cap, deps.holdChoices, u),
  });
  const snap: HawksSummerSnapshot = { ...uses, date: deps.date, generatedAt: deps.now.toISOString(), holdChoices: deps.holdChoices };
  await saveSnapshot(db, { leagueId: HAWKS, source: "planner:hawks", kind: SUMMER_KIND, periodKey: deps.date, fetchedAt: deps.now, payload: snap });
  const by = (k: string) => uses.uses.filter((u) => u.kind === k && u.me > 0).length;
  const fill = uses.fill ? `; free-agency plan: ${uses.fill.steps.length} uses of the ${(uses.fill.room / 1e6).toFixed(1)}M room` : "";
  return `summer uses (${charge}): ${uses.looked.absorbs} contracts for picks, ${uses.looked.freeAgents} free agents, ${uses.looked.holds} holds graded (${by("absorb")} + ${by("free-agent")} gain after salary)${fill}`;
}

async function latest<T>(db: Db, kind: string): Promise<T | undefined> {
  const [row] = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row?.payload as T | undefined;
}

/** The summer in order as the Cap tab shows it now (the newest plan and grades, today's switches); undefined without a plan. */
export async function currentSummerPlan(db: Db, cap: Cap): Promise<SummerPlan | undefined> {
  const [plan, uses, choices] = await Promise.all([latest<OffseasonPlan>(db, "hawks-offseason"), latest<HawksSummerSnapshot>(db, SUMMER_KIND), hawksHoldChoices(db)]);
  if (!plan?.rows) return undefined;
  return summerPlan({ plan, cap, choices, ...(uses?.uses ? { uses } : {}) });
}
