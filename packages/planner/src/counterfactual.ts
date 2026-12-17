/**
 * Counterfactual grading of recommendations (docs/MODEL.md → "C. Live scorecard"): every pickup and
 * trade the planner put in the ledger, the top ideas of each Tuesday trade-ideas snapshot and the
 * offers held for Kyle's call, each with an outcome read from the ledger's events and the later roster
 * imports, graded on what the players added minus the players dropped actually scored from the week
 * the move was first recommended. Repeats of the same move collapse to one record whose clock starts
 * at the first week. Rebuilt from scratch every Tuesday and stored as a `recommendations` snapshot.
 *
 * Nothing here changes a forecast; the `expected` numbers come from the plan that made the intent.
 */
import { type ActionStatus, type ActionType, WAIVER_CLAIM_SETTLE_MS, isKyleActor, isWaiverClaimNote } from "@fa/core";
import { type ImportedPlayer, knownPlayers, moveShowsOnRoster, waiverClaimOutcome } from "@fa/connector-manual";
import { type Db, actionEvents, actions, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import type { PlayerWeekFact } from "@fa/models";
import type { Ruleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import { and, asc, eq, inArray, like, max, sql } from "drizzle-orm";
import type { ExpectedGain, Plan } from "./index";
import type { TradeIdeasSnapshot } from "./trades";

export const RECOMMENDATION_KINDS = ["pickup", "trade_respond", "trade_propose", "trade_idea", "trade_offer"] as const;
export type RecommendationKind = (typeof RECOMMENDATION_KINDS)[number];

/**
 * taken_*: the move happened (confirmed from the platform; Kyle's Done tap; a later import showing it).
 * declined: Kyle rejected it. ignored: nobody acted before the week ended (expireOpen), or the system closed it.
 * superseded: a newer plan's move (or Kyle's own identical move) replaced it (audit BUG-193). observed: observe
 * mode recorded it only. failed: the executor could not make it. pending: still open. not_sent: an idea
 * that was listed but never proposed.
 */
export const RECOMMENDATION_OUTCOMES = ["taken_confirmed", "taken_reported", "taken_by_hand", "declined", "ignored", "superseded", "observed", "failed", "pending", "not_sent"] as const;
export type RecommendationOutcome = (typeof RECOMMENDATION_OUTCOMES)[number];
export const TAKEN_OUTCOMES: ReadonlySet<RecommendationOutcome> = new Set(["taken_confirmed", "taken_reported", "taken_by_hand"]);

/** Ledger types that are recommendations (a lineup is graded by the week grade, not here). */
export const RECOMMENDATION_TYPES: ReadonlySet<ActionType> = new Set(["add", "add_drop", "drop", "waiver_claim", "trade_respond", "trade_propose"]);

export interface RecommendationRepeat {
  week: number;
  periodKey: string;
  actionId?: string;
  snapshotId?: string;
  status?: ActionStatus;
  outcome: RecommendationOutcome;
  at: string;
}

export interface Recommendation {
  /** `${type}|${add}|${drop}`: the same move recommended again collapses onto this. */
  key: string;
  kind: RecommendationKind;
  type: ActionType;
  leagueId: string;
  season: number;
  /** The first week it was recommended: where the grading clock starts. */
  week: number;
  periodKey: string;
  actionId?: string;
  snapshotId?: string;
  summary: string;
  /** Canonical ids joining my roster (a pickup's add, a trade's get) and leaving it. */
  add: string[];
  drop: string[];
  expected?: ExpectedGain;
  approval?: string;
  status?: ActionStatus;
  outcome: RecommendationOutcome;
  /** How the outcome was read: the ledger event, or the import that showed the move. */
  evidence: string;
  /** When it was first recommended. */
  firstAt: string;
  /** The same move recommended again later (each with its own outcome). */
  repeats: RecommendationRepeat[];
}

const OUTCOME_PRIORITY: readonly RecommendationOutcome[] = ["taken_confirmed", "taken_reported", "taken_by_hand", "declined", "failed", "pending", "ignored", "superseded", "observed", "not_sent"];

function weekOf(periodKey: string | null | undefined): number | undefined {
  const m = /-w(\d+)$/.exec(periodKey ?? "");
  return m ? Number(m[1]) : undefined;
}
function seasonOf(periodKey: string | null | undefined): number | undefined {
  const m = /^(\d{4})-/.exec(periodKey ?? "");
  return m ? Number(m[1]) : undefined;
}

export function recommendationKey(type: ActionType, add: readonly string[], drop: readonly string[]): string {
  return `${type}|${[...add].sort().join(",")}|${[...drop].sort().join(",")}`;
}

/** The players a ledger payload moves in and out, for pickups and trades. */
export function movedPlayers(type: ActionType, payload: unknown): { add: string[]; drop: string[] } {
  const p = (payload ?? {}) as { add?: string | null; drop?: string | null; give?: string[]; get?: string[]; decision?: string };
  // A rejected offer keeps `give` and forgoes `get`: its realized delta is points kept minus points forgone, the same
  // sign as the planner's `expected` for a reject (what rejecting saves).
  if (type === "trade_respond" && p.decision === "reject") return { add: [...(p.give ?? [])], drop: [...(p.get ?? [])] };
  if (type === "trade_propose" || type === "trade_respond") return { add: [...(p.get ?? [])], drop: [...(p.give ?? [])] };
  return { add: p.add ? [p.add] : [], drop: p.drop ? [p.drop] : [] };
}

export interface RosterImport {
  id: string;
  periodKey: string | null;
  fetchedAt: Date;
  roster: readonly ImportedPlayer[];
  /** The read's unresolved rows for my team: while there are any, a missing player is not taken for a drop (audit BUG-051). */
  unresolved?: readonly unknown[];
}

/** The first import after `after` whose roster shows the move, if any. */
/** A claim placed while the player is on waivers has resolved after the league's 2-day waiver period, plus a day. */
export const CLAIM_SETTLED_MS = WAIVER_CLAIM_SETTLE_MS;

export function shownByImport(a: { type: ActionType; payload: unknown }, imports: readonly RosterImport[], after: Date): RosterImport | undefined {
  // An unresolved row hides a drop only when it could be the dropped player, as the other imports name him (audit
  // BUG-114); an import that missed my team (no roster) shows nothing (audit BUG-113).
  const known = knownPlayers(imports.map((i) => i.roster));
  return imports.find((i) => i.fetchedAt.getTime() > after.getTime() && i.roster.length > 0 && moveShowsOnRoster(a, i.roster, { unresolved: i.unresolved, known }));
}

/**
 * The outcome of a ledger row from its status and its events: actor "policy" cancels are observe mode; a cancel whose
 * note says a newer move replaced it is superseded, checked before the actor as in the week review (audit BUG-193,
 * BUG-069); a Kyle reject is declined; any other system cancel is ignored, never declined.
 */
export function outcomeFromLedger(status: ActionStatus, events: ReadonlyArray<{ toStatus: ActionStatus; actor: string; note: string | null }>): { outcome: RecommendationOutcome; evidence: string } {
  switch (status) {
    case "confirmed":
      return { outcome: "taken_confirmed", evidence: "confirmed from the platform" };
    case "reported_done":
      return { outcome: "taken_reported", evidence: "Kyle reported it done (unverified)" };
    case "failed":
      return { outcome: "failed", evidence: events.find((e) => e.toStatus === "failed")?.note ?? "executor failed" };
    case "expired":
      return { outcome: "ignored", evidence: events.find((e) => e.toStatus === "expired")?.note ?? "expired" };
    case "cancelled": {
      const ev = [...events].reverse().find((e) => e.toStatus === "cancelled");
      if (ev && /^policy\b/i.test(ev.actor)) return { outcome: "observed", evidence: ev.note ?? "observe mode" };
      const evidence = ev ? `${ev.actor}${ev.note ? `: ${ev.note}` : ""}` : "cancelled";
      if (ev && /supersed|replac|newer/i.test(ev.note ?? "")) return { outcome: "superseded", evidence };
      if (ev && !isKyleActor(ev.actor)) return { outcome: "ignored", evidence };
      return { outcome: "declined", evidence };
    }
    default:
      return { outcome: "pending", evidence: `status ${status}` };
  }
}

/**
 * Collapse repeats of the same move (same type, add and drop) to one record: the first keeps the clock,
 * the outcome is the most settled one across the repeats, and a ledger kind wins over an idea or a held offer.
 */
export function collapseRecommendations(recs: readonly Recommendation[]): Recommendation[] {
  const sorted = [...recs].sort((a, b) => a.week - b.week || a.firstAt.localeCompare(b.firstAt));
  const byKey = new Map<string, Recommendation>();
  for (const r of sorted) {
    const first = byKey.get(r.key);
    if (!first) {
      byKey.set(r.key, { ...r, repeats: [...r.repeats] });
      continue;
    }
    first.repeats.push({ week: r.week, periodKey: r.periodKey, actionId: r.actionId, snapshotId: r.snapshotId, status: r.status, outcome: r.outcome, at: r.firstAt });
    if (OUTCOME_PRIORITY.indexOf(r.outcome) < OUTCOME_PRIORITY.indexOf(first.outcome)) {
      first.outcome = r.outcome;
      first.evidence = `${r.evidence} (week ${r.week})`;
      first.status = r.status;
    }
    if ((first.kind === "trade_idea" || first.kind === "trade_offer") && r.kind !== "trade_idea" && r.kind !== "trade_offer") {
      first.kind = r.kind;
      first.actionId = r.actionId;
      first.approval = r.approval;
    }
    if (!first.expected && r.expected) first.expected = r.expected;
  }
  return [...byKey.values()];
}

/** A JSON part selected with an operator: parsed by the driver, or still text with a driver that leaves it so. */
function jsonPart<T>(v: unknown): T | undefined {
  if (v === null || v === undefined) return undefined;
  return (typeof v === "string" ? JSON.parse(v) : v) as T;
}

/**
 * The newest season the league's recommendation rows and plan / trade-ideas snapshots carry, 0 when none (audit
 * BUG-071), from three one-row queries: a period key starts with its four-digit season, so the greatest key is the
 * newest season's.
 */
async function newestSeason(db: Db, leagueId: string, types: ActionType[]): Promise<number> {
  const seasonKey = sql`~ '^[0-9]{4}-'`;
  const [a] = await db.select({ key: max(actions.periodKey) }).from(actions).where(and(eq(actions.leagueId, leagueId), inArray(actions.type, types), sql`${actions.periodKey} ${seasonKey}`));
  const [s] = await db
    .select({ key: max(snapshots.periodKey) })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), inArray(snapshots.kind, ["trade-ideas", "plan"]), sql`${snapshots.periodKey} ${seasonKey}`));
  return Math.max(0, seasonOf(a?.key) ?? 0, seasonOf(s?.key) ?? 0);
}

/**
 * Every recommendation for the league through `throughWeek` of one season: the planner's ledger rows (any status),
 * the top three ideas of each trade-ideas snapshot and the incoming offers held for Kyle's call, with
 * outcomes from the ledger and the roster imports that came after each one. The season is `opts.season`, else the
 * newest season the league's rows and snapshots carry (audit BUG-071: filtered by week alone, last season's rows mixed in).
 */
export async function collectRecommendations(db: Db, league: { id: string; myTeam: number }, throughWeek: number, opts: { ideasPerSnapshot?: number; season?: number } = {}): Promise<Recommendation[]> {
  // Season and kind are filtered in SQL and only the fields read here are fetched (audit P-02): every action row and
  // every plan, trade-ideas and roster-import payload of the league, all seasons, used to come over each Tuesday.
  const types = [...RECOMMENDATION_TYPES];
  const season = opts.season ?? (await newestSeason(db, league.id, types));
  const ofSeason = `${season}-%`;
  const inScope = (periodKey: string | null) => seasonOf(periodKey) === season && (weekOf(periodKey) ?? Infinity) <= throughWeek;
  const rows = (
    await db
      .select({ id: actions.id, type: actions.type, periodKey: actions.periodKey, payload: actions.payload, explanation: actions.explanation, status: actions.status, createdAt: actions.createdAt })
      .from(actions)
      .where(and(eq(actions.leagueId, league.id), inArray(actions.type, types), like(actions.periodKey, ofSeason)))
  ).filter((a) => inScope(a.periodKey));
  const snapsOf = async (kind: "trade-ideas" | "plan", field: "ideas" | "tradeOffers") =>
    (
      await db
        .select({ id: snapshots.id, periodKey: snapshots.periodKey, fetchedAt: snapshots.fetchedAt, part: sql<unknown>`jsonb_extract_path(${snapshots.payload}, ${field})` })
        .from(snapshots)
        .where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, kind), like(snapshots.periodKey, ofSeason)))
        .orderBy(asc(snapshots.fetchedAt))
    ).filter((s) => inScope(s.periodKey));
  const ideaSnaps = await snapsOf("trade-ideas", "ideas");
  const planSnaps = await snapsOf("plan", "tradeOffers");
  const events = rows.length
    ? await db
        .select({ actionId: actionEvents.actionId, fromStatus: actionEvents.fromStatus, toStatus: actionEvents.toStatus, actor: actionEvents.actor, note: actionEvents.note, at: actionEvents.at })
        .from(actionEvents)
        .where(inArray(actionEvents.actionId, rows.map((r) => r.id)))
        .orderBy(asc(actionEvents.at))
    : [];
  const eventsOf = new Map<string, typeof events>();
  for (const e of events) {
    if (!eventsOf.has(e.actionId)) eventsOf.set(e.actionId, []);
    eventsOf.get(e.actionId)!.push(e);
  }
  // Every import of the league still counts (a move shows on any later one), but only my team's rows are fetched.
  const team = String(league.myTeam);
  const importRows = await db
    .select({
      id: snapshots.id,
      periodKey: snapshots.periodKey,
      fetchedAt: snapshots.fetchedAt,
      roster: sql<unknown>`jsonb_extract_path(${snapshots.payload}, 'rosters', ${team})`,
      unresolved: sql<unknown>`jsonb_extract_path(${snapshots.payload}, 'unresolved', ${team})`,
    })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, league.id), eq(snapshots.kind, "roster-import")))
    .orderBy(asc(snapshots.fetchedAt));
  const imports: RosterImport[] = importRows.map((s) => {
    const unresolved = jsonPart<unknown[]>(s.unresolved);
    return { id: s.id, periodKey: s.periodKey, fetchedAt: s.fetchedAt, roster: jsonPart<ImportedPlayer[]>(s.roster) ?? [], ...(unresolved?.length ? { unresolved } : {}) };
  });

  const out: Recommendation[] = [];
  for (const a of rows) {
    const evs = eventsOf.get(a.id) ?? [];
    const proposer = evs.find((e) => e.toStatus === "proposed" && e.fromStatus === null)?.actor ?? "";
    if (!/^planner\b/i.test(proposer)) continue;
    const week = weekOf(a.periodKey)!;
    const season = seasonOf(a.periodKey) ?? 0;
    const { add, drop } = movedPlayers(a.type, a.payload);
    const explanation = (a.explanation ?? {}) as { summary?: string; expected?: ExpectedGain; approval?: string };
    let { outcome, evidence } = outcomeFromLedger(a.status, evs);
    const claimEv = a.status === "confirmed" ? evs.find((e) => e.toStatus === "confirmed" && isWaiverClaimNote(e.note)) : undefined;
    if (claimEv) {
      // Confirmed as a claim placed: it is taken only once an import shows the player, and lost once an import from
      // after the waiver period still does not.
      const claim = waiverClaimOutcome(a, claimEv.at, imports, CLAIM_SETTLED_MS);
      if (claim.state === "won") {
        evidence = `waiver claim won: the ${claim.by!.periodKey ?? ""} import of ${claim.by!.fetchedAt.toISOString()} shows the move`;
      } else if (claim.state === "lost") {
        outcome = "failed";
        evidence = `waiver claim lost: the ${claim.by!.periodKey ?? ""} import of ${claim.by!.fetchedAt.toISOString()} does not show the move`;
      } else {
        outcome = "pending";
        evidence = "waiver claim placed; Yahoo has not run waivers yet";
      }
    }
    if (!TAKEN_OUTCOMES.has(outcome) && !claimEv) {
      const shown = shownByImport(a, imports, a.createdAt);
      if (shown) {
        outcome = "taken_by_hand";
        evidence = `the ${shown.periodKey ?? ""} import of ${shown.fetchedAt.toISOString()} shows the move (ledger: ${a.status})`;
      }
    }
    out.push({
      key: recommendationKey(a.type, add, drop), kind: a.type === "trade_propose" ? "trade_propose" : a.type === "trade_respond" ? "trade_respond" : "pickup",
      type: a.type, leagueId: league.id, season, week, periodKey: a.periodKey, actionId: a.id, summary: explanation.summary ?? `${a.type} ${add.join(",")}${drop.length ? ` for ${drop.join(",")}` : ""}`,
      add, drop, expected: explanation.expected, approval: explanation.approval, status: a.status, outcome, evidence, firstAt: a.createdAt.toISOString(), repeats: [],
    });
  }

  const top = opts.ideasPerSnapshot ?? 3;
  for (const s of ideaSnaps) {
    for (const idea of (jsonPart<TradeIdeasSnapshot["ideas"]>(s.part) ?? []).slice(0, top)) {
      const add = [...idea.offer.get];
      const drop = [...idea.offer.give];
      const payload = { team: idea.team, give: drop, get: add };
      const shown = shownByImport({ type: "trade_propose", payload }, imports, s.fetchedAt);
      out.push({
        key: recommendationKey("trade_propose", add, drop), kind: "trade_idea", type: "trade_propose", leagueId: league.id, season: seasonOf(s.periodKey) ?? 0, week: weekOf(s.periodKey)!, periodKey: s.periodKey!,
        snapshotId: s.id, summary: `Idea: team ${idea.team}, give ${idea.giveNames.join(", ")} for ${idea.getNames.join(", ")}`, add, drop,
        expected: { gainRos: idea.grade.mine.delta, perWeek: idea.grade.mine.perWeek },
        outcome: shown ? "taken_by_hand" : "not_sent", evidence: shown ? `the ${shown.periodKey ?? ""} import shows the trade` : "listed, never proposed", firstAt: s.fetchedAt.toISOString(), repeats: [],
      });
    }
  }

  for (const s of planSnaps) {
    for (const o of jsonPart<NonNullable<Plan["tradeOffers"]>>(s.part) ?? []) {
      if (o.decision || !o.graded || o.offer.otherTeam === undefined) continue;
      const add = [...o.offer.get];
      const drop = [...o.offer.give];
      const payload = { team: o.offer.otherTeam, give: drop, get: add, decision: "accept" as const };
      const shown = shownByImport({ type: "trade_respond", payload }, imports, s.fetchedAt);
      const later = imports.some((i) => i.fetchedAt.getTime() > s.fetchedAt.getTime());
      out.push({
        key: recommendationKey("trade_respond", add, drop), kind: "trade_offer", type: "trade_respond", leagueId: league.id, season: seasonOf(s.periodKey) ?? 0, week: weekOf(s.periodKey)!, periodKey: s.periodKey!,
        snapshotId: s.id, summary: `Offer from team ${o.offer.otherTeam}: give ${o.graded.giveNames.join(", ") || "nobody"}; get ${o.graded.getNames.join(", ") || "nobody"} (your call)`, add, drop,
        expected: { gainRos: o.graded.grade.mine.delta, perWeek: o.graded.grade.mine.perWeek },
        outcome: shown ? "taken_by_hand" : later ? "ignored" : "pending", evidence: shown ? `the ${shown.periodKey ?? ""} import shows the trade` : later ? "held for your call; later imports do not show it" : "held for your call; no later import yet",
        firstAt: s.fetchedAt.toISOString(), repeats: [],
      });
    }
  }
  return collapseRecommendations(out);
}

export interface WeeklyDelta {
  week: number;
  added: number;
  dropped: number;
  /** added minus dropped (a trade: received minus given); 0 on a bye. */
  delta: number;
  /** Players whose team played but who have no box-score row (inactive, IR, or data not yet posted): counted as 0. */
  noBoxScore: string[];
}

export interface GradedRecommendation extends Recommendation {
  weeks: number[];
  weekly: WeeklyDelta[];
  cumulative: number;
  perWeek: number;
  winWeeks: number;
  noBoxScore: number;
  /** What the planner expected per week (perWeek, else this week's gain). */
  expectedPerWeek?: number;
  realizedMinusExpected?: number;
  names: Record<string, string>;
}

/**
 * Weekly deltas for every record from its first week through `throughWeek`: the points the added
 * players scored minus the dropped ones, under the league's rules. A player with no row whose team
 * played is counted as 0 and listed under noBoxScore; a bye is 0. A one-week move (a K / DEF stream, whose only
 * expectation is `gainThisWeek`) is graded over its own week alone (audit BUG-066).
 */
export function gradeRecommendations(rs: Ruleset, recs: readonly Recommendation[], facts: readonly PlayerWeekFact[], throughWeek: number): GradedRecommendation[] {
  const byKey = new Map<string, PlayerWeekFact>();
  const teamPlayed = new Set<string>();
  const teamOf = new Map<string, { week: number; team: string }>();
  const names = new Map<string, string>();
  for (const f of facts) {
    byKey.set(`${f.season}|${f.week}|${f.id}`, f);
    teamPlayed.add(`${f.season}|${f.week}|${f.team}`);
    const t = teamOf.get(`${f.season}|${f.id}`);
    if (!t || t.week < f.week) teamOf.set(`${f.season}|${f.id}`, { week: f.week, team: f.team });
    if (f.name) names.set(f.id, f.name);
  }
  const points = (season: number, week: number, id: string, missing: string[]): number => {
    const f = byKey.get(`${season}|${week}|${id}`);
    if (f) return f.played ? scoreStatLine(rs, f.position, f.stats).total : 0;
    const team = id.startsWith("DEF:") ? id.slice(4) : teamOf.get(`${season}|${id}`)?.team;
    if (team && teamPlayed.has(`${season}|${week}|${team}`)) missing.push(id);
    return 0;
  };
  return recs.map((r) => {
    const weeks: number[] = [];
    const oneWeek = isOneWeekMove(r.expected);
    for (let w = r.week; w <= (oneWeek ? Math.min(r.week, throughWeek) : throughWeek); w++) weeks.push(w);
    const weekly: WeeklyDelta[] = weeks.map((w) => {
      const missing: string[] = [];
      const added = r.add.reduce((t, id) => t + points(r.season, w, id, missing), 0);
      const dropped = r.drop.reduce((t, id) => t + points(r.season, w, id, missing), 0);
      return { week: w, added, dropped, delta: added - dropped, noBoxScore: missing };
    });
    const cumulative = weekly.reduce((t, w) => t + w.delta, 0);
    const perWeek = weeks.length ? cumulative / weeks.length : 0;
    const expectedPerWeek = r.expected?.perWeek ?? r.expected?.gainThisWeek;
    const recNames: Record<string, string> = {};
    for (const id of [...r.add, ...r.drop]) if (names.has(id)) recNames[id] = names.get(id)!;
    return {
      ...r, weeks, weekly, cumulative, perWeek, winWeeks: weekly.filter((w) => w.delta > 0).length, noBoxScore: weekly.reduce((t, w) => t + w.noBoxScore.length, 0),
      expectedPerWeek, realizedMinusExpected: expectedPerWeek !== undefined && weeks.length ? perWeek - expectedPerWeek : undefined, names: recNames,
    };
  });
}

/** A move the planner valued for this week alone: an expectation carrying only `gainThisWeek` (a K / DEF stream). */
export function isOneWeekMove(expected: ExpectedGain | undefined): boolean {
  return !!expected && expected.gainThisWeek !== undefined && expected.gainRos === undefined && expected.perWeek === undefined;
}

export interface SummaryRow {
  kind: RecommendationKind;
  outcome: RecommendationOutcome;
  count: number;
  /** Graded record-weeks behind the means. */
  weeks: number;
  meanPerWeek: number;
  meanCumulative: number;
  /** Share of graded weeks with a positive delta. */
  winRate: number;
  /** Over the records that carried an expectation. */
  expectedCount: number;
  meanExpectedPerWeek?: number;
  meanRealizedMinusExpected?: number;
}

export interface RecommendationSummary {
  throughWeek: number;
  rows: SummaryRow[];
  /** The headline: pickups and trades the ledger carried (ideas never sent are listed in rows, not here). */
  headline: {
    recommended: number;
    taken: number;
    declined: number;
    ignored: number;
    /** Replaced by a newer plan's move (or Kyle's own identical one): out of the declined numbers (audit BUG-193). */
    superseded: number;
    observed: number;
    pending: number;
    failed: number;
    takenPerWeek?: number;
    takenExpectedPerWeek?: number;
    declinedPerWeek?: number;
    ideasNotSent: number;
  };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);

/** Kind × outcome table and the headline numbers. */
export function summarize(graded: readonly GradedRecommendation[], throughWeek: number): RecommendationSummary {
  const groups = new Map<string, GradedRecommendation[]>();
  for (const g of graded) {
    const k = `${g.kind}|${g.outcome}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(g);
  }
  const rows: SummaryRow[] = [...groups.entries()].map(([k, gs]) => {
    const [kind, outcome] = k.split("|") as [RecommendationKind, RecommendationOutcome];
    const withExp = gs.filter((g) => g.expectedPerWeek !== undefined && g.weeks.length);
    const weeks = gs.reduce((t, g) => t + g.weeks.length, 0);
    return {
      kind, outcome, count: gs.length, weeks,
      meanPerWeek: mean(gs.filter((g) => g.weeks.length).map((g) => g.perWeek)) ?? 0,
      meanCumulative: mean(gs.map((g) => g.cumulative)) ?? 0,
      winRate: weeks ? gs.reduce((t, g) => t + g.winWeeks, 0) / weeks : 0,
      expectedCount: withExp.length,
      meanExpectedPerWeek: mean(withExp.map((g) => g.expectedPerWeek!)),
      meanRealizedMinusExpected: mean(withExp.map((g) => g.realizedMinusExpected!)),
    };
  }).sort((a, b) => RECOMMENDATION_KINDS.indexOf(a.kind) - RECOMMENDATION_KINDS.indexOf(b.kind) || RECOMMENDATION_OUTCOMES.indexOf(a.outcome) - RECOMMENDATION_OUTCOMES.indexOf(b.outcome));
  const ledger = graded.filter((g) => g.kind !== "trade_idea" && g.kind !== "trade_offer");
  const taken = ledger.filter((g) => TAKEN_OUTCOMES.has(g.outcome));
  const declined = ledger.filter((g) => g.outcome === "declined");
  const perWeekOf = (gs: GradedRecommendation[]) => mean(gs.filter((g) => g.weeks.length).map((g) => g.perWeek));
  return {
    throughWeek, rows,
    headline: {
      recommended: ledger.length, taken: taken.length, declined: declined.length,
      ignored: ledger.filter((g) => g.outcome === "ignored").length, superseded: ledger.filter((g) => g.outcome === "superseded").length, observed: ledger.filter((g) => g.outcome === "observed").length,
      pending: ledger.filter((g) => g.outcome === "pending").length, failed: ledger.filter((g) => g.outcome === "failed").length,
      takenPerWeek: perWeekOf(taken), takenExpectedPerWeek: mean(taken.filter((g) => g.expectedPerWeek !== undefined && g.weeks.length).map((g) => g.expectedPerWeek!)),
      declinedPerWeek: perWeekOf(declined), ideasNotSent: graded.filter((g) => g.kind === "trade_idea" && g.outcome === "not_sent").length,
    },
  };
}

const signed = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;

/** One line for the Tuesday alert and the Scorecard headline. */
export function describeRecommendations(s: RecommendationSummary): string {
  const h = s.headline;
  if (!h.recommended && !h.ideasNotSent) return `Recommendations through wk${s.throughWeek}: none yet.`;
  const parts: string[] = [];
  if (h.taken) parts.push(`${h.taken} taken${h.takenPerWeek !== undefined ? ` ${signed(h.takenPerWeek)}/wk realized${h.takenExpectedPerWeek !== undefined ? ` vs ${signed(h.takenExpectedPerWeek)} expected` : ""}` : ""}`);
  if (h.declined) parts.push(`${h.declined} declined${h.declinedPerWeek !== undefined ? ` ${signed(h.declinedPerWeek)}/wk had they been taken` : ""}`);
  if (h.ignored) parts.push(`${h.ignored} ignored`);
  if (h.superseded) parts.push(`${h.superseded} superseded by a newer plan`);
  if (h.observed) parts.push(`${h.observed} observed only`);
  if (h.pending) parts.push(`${h.pending} pending`);
  if (h.failed) parts.push(`${h.failed} failed`);
  const tail = h.ideasNotSent ? `; ${h.ideasNotSent} trade idea${h.ideasNotSent === 1 ? "" : "s"} never sent (not in the numbers)` : "";
  return `Recommendations through wk${s.throughWeek}: ${h.recommended} recommended (${parts.join(", ") || "none settled"})${tail}.`;
}

export interface RecommendationsSnapshot {
  leagueId: string;
  periodKey: string;
  throughWeek: number;
  generatedAt: string;
  records: GradedRecommendation[];
  summary: RecommendationSummary;
  headline: string;
}

/** Store the Tuesday rebuild as a `recommendations` snapshot; a second run for the same period keeps the first. */
export async function recordRecommendationGrades(db: Db, input: { leagueId: string; periodKey: string; throughWeek: number; now?: Date }, records: GradedRecommendation[], summary: RecommendationSummary): Promise<{ snapshotId: string; created: boolean }> {
  const existing = await db.select({ id: snapshots.id }).from(snapshots).where(and(eq(snapshots.leagueId, input.leagueId), eq(snapshots.kind, "recommendations"), eq(snapshots.periodKey, input.periodKey))).limit(1);
  if (existing[0]) return { snapshotId: existing[0].id, created: false };
  const now = input.now ?? new Date();
  const payload: RecommendationsSnapshot = { leagueId: input.leagueId, periodKey: input.periodKey, throughWeek: input.throughWeek, generatedAt: now.toISOString(), records, summary, headline: describeRecommendations(summary) };
  const snapshotId = await saveSnapshot(db, { leagueId: input.leagueId, source: "grader", kind: "recommendations", periodKey: input.periodKey, fetchedAt: now, payload });
  return { snapshotId, created: true };
}
