/**
 * The week in review (docs/BUILD-QUEUE.md item 2b): for one period, the plans that ran, every move the planner put in
 * the ledger with what Kyle decided and what the platform confirmed (or why not), and the graded lineup's points
 * against the lineup Kyle had saved on Yahoo. `grade-week` builds it right after the week's grade, once the open moves
 * have expired, and stores it as a `week-review` snapshot (shown on the Scorecard), so the decisions that wait on a
 * week's results (an `auto` level, the later-week rank, ATMFL's scans) are taken from numbers. Reads only.
 */
import type { ActionStatus, ActionType } from "@fa/core";
import type { ImportedPlayer } from "@fa/connector-manual";
import { type Db, actionEvents, actions, snapshots } from "@fa/db";
import type { PlayerWeekFact } from "@fa/models";
import type { Ruleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Grade } from "./grade";
import type { Plan } from "./index";

/** What happened to a recommendation: Kyle's tap, the ladder (observe mode, auto), a newer plan, or the week ending. */
export type ReviewDecision = "approved" | "auto" | "rejected" | "reported_done" | "observed" | "superseded" | "expired" | "open";
/** What the platform says: confirmed by a re-read, failed, never run, Kyle's word only, or still on its way. */
export type ReviewResult = "confirmed" | "failed" | "not_run" | "unverified" | "waiting";

export interface ReviewMove {
  actionId: string;
  type: ActionType;
  summary: string;
  recommendedAt: string;
  status: ActionStatus;
  decision: ReviewDecision;
  decidedBy?: string;
  decidedAt?: string;
  result: ReviewResult;
  /** The failure, cancel or expiry note. */
  note?: string;
}

export interface ReviewLineup {
  /** The graded plan's lineup, scored on the box scores. */
  planned: number;
  hindsightBest: number;
  /** The lineup saved on Yahoo at the period's last roster import, scored the same way. */
  yours?: { points: number; importedAt: string; differs: boolean };
  /** planned − yours: what following the plan would have gained (negative: lost). */
  vsYours?: number;
}

export interface WeekReview {
  leagueId: string;
  periodKey: string;
  generatedAt: string;
  plans: Array<{ at: string; changes: number; intents: number }>;
  moves: ReviewMove[];
  counts: Record<ReviewDecision | ReviewResult, number>;
  lineup?: ReviewLineup;
  won?: boolean;
  /** The recommendations line of the same Tuesday (pickups and trades graded on what the players scored). */
  recommendations?: string;
}

type EventRow = { actionId: string; fromStatus: ActionStatus | null; toStatus: ActionStatus; actor: string; note: string | null; at: Date };
type ActionRow = { id: string; type: ActionType; status: ActionStatus; explanation: unknown; createdAt: Date };

const isKyle = (actor: string) => /^kyle\b/i.test(actor);
const isPolicy = (actor: string) => /^policy\b/i.test(actor);

/** One ledger row's path, from its events: who decided and what the platform said. */
export function reviewMove(a: ActionRow, events: readonly EventRow[]): ReviewMove {
  const evs = [...events].sort((x, y) => x.at.getTime() - y.at.getTime());
  const last = (to: ActionStatus) => [...evs].reverse().find((e) => e.toStatus === to);
  const summary = (a.explanation as { summary?: string } | null)?.summary ?? a.type;
  const base = { actionId: a.id, type: a.type, summary, recommendedAt: a.createdAt.toISOString(), status: a.status };
  const decided = (decision: ReviewDecision, e: EventRow | undefined, result: ReviewResult, note?: string | null): ReviewMove => ({
    ...base, decision, ...(e ? { decidedBy: e.actor, decidedAt: e.at.toISOString() } : {}), result, ...(note ? { note } : {}),
  });
  const submitted = evs.find((e) => e.toStatus === "submitted");
  const approval = (): ReviewDecision => (submitted && !isKyle(submitted.actor) ? "auto" : "approved");
  switch (a.status) {
    case "confirmed":
      return decided(approval(), submitted, "confirmed", last("confirmed")?.note);
    case "failed":
      return decided(approval(), submitted, "failed", last("failed")?.note ?? "executor failed");
    case "submitted":
      return decided(approval(), submitted, "waiting");
    case "reported_done":
      return decided("reported_done", last("reported_done"), "unverified");
    case "expired": {
      const e = last("expired");
      return decided("expired", e, "not_run", e?.note);
    }
    case "cancelled": {
      const e = last("cancelled");
      if (!e) return decided("rejected", undefined, "not_run");
      // A newer move replaced it: a newer plan's (the planner or the executor cancels), or Kyle's own lineup saved on the
      // site, which cancels the open plan lineups as kyle:site. Checked before the actor, so that one is not counted as
      // Kyle rejecting the plan (audit BUG-069).
      if (/supersed|replac|newer/i.test(e.note ?? "")) return decided("superseded", e, "not_run", e.note);
      if (isKyle(e.actor)) return decided("rejected", e, "not_run", e.note);
      if (isPolicy(e.actor) && /observe/i.test(e.note ?? "")) return decided("observed", e, "not_run", e.note);
      return decided("rejected", e, "not_run", e.note);
    }
    default:
      return decided("open", undefined, "waiting");
  }
}

const STARTER_EXCLUDED = new Set(["BN", "IR", "BENCH", "IL"]);

/** Points of a saved Yahoo lineup (every non-bench, non-IR slot) on the week's box scores. */
export function lineupPoints(rs: Ruleset, roster: readonly ImportedPlayer[], facts: readonly PlayerWeekFact[], season: number, week: number): number {
  const byId = new Map<string, PlayerWeekFact>();
  for (const f of facts) if (f.season === season && f.week === week) byId.set(f.id, f);
  let total = 0;
  for (const p of roster) {
    if (STARTER_EXCLUDED.has(p.slot.toUpperCase())) continue;
    const f = byId.get(p.id);
    if (f?.played) total += scoreStatLine(rs, f.position, f.stats).total;
  }
  return total;
}

export interface WeekReviewInput {
  leagueId: string;
  periodKey: string;
  season: number;
  week: number;
  plans: ReadonlyArray<{ fetchedAt: Date; plan: Pick<Plan, "changes" | "intents"> }>;
  actions: readonly ActionRow[];
  events: readonly EventRow[];
  grade?: Grade;
  /** My team's roster at the period's last import, with the slots saved on Yahoo. */
  lastImport?: { fetchedAt: Date; roster: readonly ImportedPlayer[] };
  /** The graded plan's lineup, to tell whether Kyle's saved lineup was the same one. */
  plannedLineup?: ReadonlyArray<{ playerId: string; slot: string }>;
  ruleset: Ruleset;
  facts: readonly PlayerWeekFact[];
  recommendations?: string;
  now?: Date;
}

export function buildWeekReview(input: WeekReviewInput): WeekReview {
  const eventsOf = new Map<string, EventRow[]>();
  for (const e of input.events) {
    if (!eventsOf.has(e.actionId)) eventsOf.set(e.actionId, []);
    eventsOf.get(e.actionId)!.push(e);
  }
  const moves = [...input.actions].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map((a) => reviewMove(a, eventsOf.get(a.id) ?? []));
  const counts = Object.fromEntries(
    (["approved", "auto", "rejected", "reported_done", "observed", "superseded", "expired", "open", "confirmed", "failed", "not_run", "unverified", "waiting"] as const).map((k) => [k, 0]),
  ) as WeekReview["counts"];
  for (const m of moves) {
    counts[m.decision]++;
    counts[m.result]++;
  }
  let lineup: ReviewLineup | undefined;
  if (input.grade) {
    lineup = { planned: input.grade.actualTotal, hindsightBest: input.grade.hindsightBest };
    if (input.lastImport) {
      const points = lineupPoints(input.ruleset, input.lastImport.roster, input.facts, input.season, input.week);
      const starters = (xs: ReadonlyArray<{ id: string; slot: string }>) => xs.filter((x) => !STARTER_EXCLUDED.has(x.slot.toUpperCase())).map((x) => `${x.id}@${x.slot}`).sort().join(",");
      const differs = input.plannedLineup ? starters(input.plannedLineup.map((s) => ({ id: s.playerId, slot: s.slot }))) !== starters(input.lastImport.roster) : true;
      lineup.yours = { points, importedAt: input.lastImport.fetchedAt.toISOString(), differs };
      lineup.vsYours = input.grade.actualTotal - points;
    }
  }
  return {
    leagueId: input.leagueId,
    periodKey: input.periodKey,
    generatedAt: (input.now ?? new Date()).toISOString(),
    plans: input.plans.map((p) => ({ at: p.fetchedAt.toISOString(), changes: p.plan.changes.length, intents: p.plan.intents.length })),
    moves,
    counts,
    ...(lineup ? { lineup } : {}),
    ...(input.grade?.won !== undefined ? { won: input.grade.won } : {}),
    ...(input.recommendations ? { recommendations: input.recommendations } : {}),
  };
}

/** Loads the period's plans, ledger rows with their events, and my team's last import, then builds the review. */
export async function collectWeekReview(
  db: Db,
  league: { id: string; myTeam: number },
  input: Pick<WeekReviewInput, "periodKey" | "season" | "week" | "grade" | "plannedLineup" | "ruleset" | "facts" | "recommendations" | "now">,
): Promise<WeekReview> {
  const planRows = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "plan"), eq(snapshots.periodKey, input.periodKey))).orderBy(asc(snapshots.fetchedAt));
  const rows = await db.select().from(actions).where(and(eq(actions.leagueId, league.id), eq(actions.periodKey, input.periodKey)));
  const events = rows.length ? await db.select().from(actionEvents).where(inArray(actionEvents.actionId, rows.map((r) => r.id))) : [];
  const [imp] = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "roster-import"), eq(snapshots.periodKey, input.periodKey))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const roster = imp ? (imp.payload as { rosters?: Record<string, ImportedPlayer[]> }).rosters?.[String(league.myTeam)] : undefined;
  return buildWeekReview({
    ...input,
    leagueId: league.id,
    plans: planRows.map((r) => ({ fetchedAt: r.fetchedAt, plan: r.payload as Plan })),
    actions: rows,
    events,
    ...(imp && roster ? { lastImport: { fetchedAt: imp.fetchedAt, roster } } : {}),
  });
}

const pacific = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const signed = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
const DECISION_TEXT: Record<ReviewDecision, string> = {
  approved: "you approved", auto: "ran on auto", rejected: "rejected", reported_done: "you made it by hand", observed: "observe only",
  superseded: "replaced by a newer move", expired: "nobody acted", open: "still open",
};
const RESULT_TEXT: Record<ReviewResult, string> = { confirmed: "confirmed on Yahoo", failed: "FAILED", not_run: "not run", unverified: "not verified", waiting: "waiting" };

export function describeWeekReview(r: WeekReview): string[] {
  const c = r.counts;
  const lines = [`Week review ${r.periodKey}`];
  lines.push(r.plans.length ? `Plans: ${r.plans.length} (${r.plans.map((p) => pacific(p.at)).join("; ")})` : "Plans: none recorded");
  lines.push(
    r.moves.length
      ? `Moves: ${r.moves.length} recommended · ${c.approved + c.auto} approved${c.auto ? ` (${c.auto} auto)` : ""} · ${c.reported_done} by hand · ${c.rejected} rejected · ${c.expired} unanswered · ${c.confirmed} confirmed · ${c.failed} failed`
      : "Moves: none recommended",
  );
  for (const m of r.moves) {
    lines.push(`  ${pacific(m.recommendedAt)} ${m.summary} → ${DECISION_TEXT[m.decision]}${m.result === "not_run" || (m.result === "waiting" && m.decision === "open") ? "" : `, ${RESULT_TEXT[m.result]}`}${m.note && m.result !== "confirmed" ? ` (${m.note})` : ""}`);
  }
  if (r.lineup) {
    const l = r.lineup;
    const yours = l.yours
      ? l.yours.differs
        ? `; your saved lineup (Yahoo import ${pacific(l.yours.importedAt)}) scored ${l.yours.points.toFixed(1)}, so the plan's was ${signed(l.vsYours!)}`
        : `; your saved lineup (Yahoo import ${pacific(l.yours.importedAt)}) was the plan's`
      : "; no import of your lineup this week";
    lines.push(`Lineup: the plan's scored ${l.planned.toFixed(1)} (hindsight best ${l.hindsightBest.toFixed(1)})${yours}${r.won === undefined ? "" : r.won ? "; won" : "; lost"}`);
  }
  if (r.recommendations) lines.push(r.recommendations);
  return lines;
}
