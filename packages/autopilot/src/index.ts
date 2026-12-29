/**
 * The autopilot's policy engine (Kyle, Dec 6 2026: "you build this so you can run it yourself"; the plan:
 * https://claude.ai/artifact/1FfiTC67CH219TpozDf6WS). Every move any part of the system proposes goes through
 * `decide` before it can run: the policy file (`leagues/autopilot.json`) gives its kind a tier, and the limits are
 * checked here, in code, never by judgment. Pure: the caller reads the state (pauses, spend, counts, the platform's
 * freshness) and records the verdict in the journal (`@fa/db` recordDecision).
 *
 * Tiers, from least to most of Kyle:
 *   auto     → act now; the push says what changed;
 *   veto     → push first; act at the deadline unless Kyle taps Stop;
 *   approve  → wait for one tap;
 *   kyle     → the system drafts, Kyle does it himself;
 *   never    → refused;
 *   shadow   → decide and log what would have happened, never act (every new kind starts here).
 */
import { isProtectedPlayer } from "@fa/core";
import { z } from "zod";

export const TIERS = ["shadow", "auto", "veto", "approve", "kyle", "never"] as const;
export type Tier = (typeof TIERS)[number];

/** What the system can do for Kyle, across both leagues. The ledger's action types plus the moves it has no row for yet. */
export const MOVE_KINDS = [
  "set_lineup",
  "late_swap",
  "add_drop",
  "stream_kdef",
  "read_refresh",
  "gleague_bid",
  "two_way_convert",
  "gleague_drop",
  "commish_question",
  "offer_decline",
  "trade_pitch",
  "trade_counter",
  "trade_accept",
  "dm_reply",
  "extension",
  "renounce",
  "fa_offer",
  "dpe_use",
  "fee_payment",
  "league_post",
  "call_up",
  "commissioner_control",
  // The baseball league (Gwinnett Stripers on FODS). The offseason autopilot (Kyle, Dec 11 2026: "Offseason autopilot",
  // each bid and tender on his Approve): a planned free-agent bid, a team-control or arbitration decision, the restructure.
  "offseason_bid",
  "tender",
  "restructure",
  // Gwinnett's lineups and pickups (the lineups thread): an in-season bid, a waiver claim, a roster move.
  "fa_bid",
  "waiver_claim",
  "roster_move",
] as const;
export type MoveKind = (typeof MOVE_KINDS)[number];

/** What a verdict tells the caller to do. `wait` = allowed later (quiet hours, a follow-up too soon); `until` says when. */
export const OUTCOMES = ["act", "veto", "ask", "kyle", "refuse", "log", "wait"] as const;
export type Outcome = (typeof OUTCOMES)[number];

const tierMap = z.partialRecord(z.enum(MOVE_KINDS), z.enum(TIERS));
const hour = z.number().int().min(0).max(23);

const limitsSchema = z
  .object({
    gleagueBidMax: z.number().nonnegative().optional(),
    gleagueMonthMax: z.number().nonnegative().optional(),
    gleagueBudget: z.number().nonnegative().optional(),
    /** The payroll line no move may cross without Approve: a ruleset line's name ("tax", "apron1", "apron2"). */
    payrollCeiling: z.enum(["tax", "apron1", "apron2"]).optional(),
    /** Players never sent away, matched on the name by `@fa/core` `matchesProtected` (case, accents, a suffix and an initial set aside; a last name alone matches). */
    untouchable: z.array(z.string().min(1)).optional(),
    /** The least dynasty value a trade may leave the Hawks with, on the front office's weights (0 = never lose value). */
    tradeValueFloor: z.number().optional(),
    pitchesPerOwnerPerDay: z.number().int().nonnegative().optional(),
    followUpQuietHours: z.number().nonnegative().optional(),
    /** [start, end) in Pacific hours when no message goes out, e.g. [23, 8]. */
    quietHoursPT: z.tuple([hour, hour]).optional(),
    autoMovesPerDay: z.number().int().nonnegative().optional(),
    /**
     * Not enforced (audit H-03): HypeSeason's pickups are made by the Yahoo executor, which never asks `decide`, and
     * every one of them waits for Kyle's Approve (`add_drop` at approve). Kept as his number for the day a pickup may
     * go by itself; `NOT_ENFORCED` says so on the autopilot page.
     */
    addDropsPerWeek: z.number().int().nonnegative().optional(),
    /**
     * The tank guard (Kyle, Dec 10 2026, the tank tracker; docs/TANK-TRACKER.md): a move that costs at least this much
     * bottom-3 chance (0.02 = 2 points) or adds this many expected wins never goes by itself: it waits for Approve, and
     * the journal says why. Lineups are left out (Kyle, Dec 6 2026: "Keep best lineups on auto").
     */
    tankGuard: z.object({ bottomThreeDrop: z.number().nonnegative(), winsAdded: z.number().nonnegative() }).strict().optional(),
  })
  .strict();
export type Limits = z.infer<typeof limitsSchema>;

const leaguePolicySchema = z.object({ tiers: tierMap, tierNotes: z.partialRecord(z.enum(MOVE_KINDS), z.string()).optional(), limits: limitsSchema }).strict();
export const policySchema = z.object({ version: z.literal(1), note: z.string().optional(), leagues: z.record(z.string(), leaguePolicySchema) }).strict();
export type Policy = z.infer<typeof policySchema>;
export type LeaguePolicy = z.infer<typeof leaguePolicySchema>;

/** Kinds that no policy file can lift above `never` (CLAUDE.md; Kyle, Dec 6 2026 on call-ups). */
export const HARD_NEVER: ReadonlySet<MoveKind> = new Set(["call_up", "commissioner_control"]);
/** Kinds that send something to another person: quiet hours and per-owner counts apply. */
export const MESSAGE_KINDS: ReadonlySet<MoveKind> = new Set(["trade_pitch", "trade_counter", "offer_decline", "trade_accept", "dm_reply"]);
/** Kinds where a player leaves the team: the untouchable list and the value floor apply. */
export const TRADE_KINDS: ReadonlySet<MoveKind> = new Set(["trade_pitch", "trade_counter", "trade_accept"]);

/** Kinds the tank guard leaves alone: the lineup (Kyle, Dec 6 2026: "Keep best lineups on auto") and the reads. */
export const TANK_EXEMPT: ReadonlySet<MoveKind> = new Set(["set_lineup", "late_swap", "read_refresh"]);

/**
 * Kinds the daily count of automatic moves leaves alone (audit H-03): the lineup saves itself at every run of the day
 * (Kyle, Oct 24 2026: lineups auto; three runs a day and more on an early tip or a refresh) and a read changes nothing,
 * so neither counts toward `autoMovesPerDay` or is held by it.
 */
export const DAILY_CAP_EXEMPT: ReadonlySet<MoveKind> = TANK_EXEMPT;

/**
 * The G-League money limits on one bid (audit H-03), for `decide` and for the G-League plan, which records its bids by
 * the levels in `leagues.json`: `refuse` when the bid would pass the season's budget, `lifts` for each reason it may
 * not go by itself (over the bid maximum, over the month's maximum, or a spend figure nobody read: a limit whose state
 * is missing holds the move for Approve rather than letting it pass).
 */
export function gleagueBidLimits(limits: Limits, amount: number, state: Pick<State, "gleagueBudgetUsed" | "gleagueMonthSpent">): { refuse?: string; lifts: string[] } {
  const usd = (n: number) => `$${n.toLocaleString("en-US")}`;
  const lifts: string[] = [];
  if (limits.gleagueBudget !== undefined) {
    if (state.gleagueBudgetUsed === undefined) lifts.push(`the G-League budget's spend is not known (limit ${usd(limits.gleagueBudget)})`);
    else if (state.gleagueBudgetUsed + amount > limits.gleagueBudget) return { refuse: `over the G-League budget of ${usd(limits.gleagueBudget)}`, lifts };
  }
  if (limits.gleagueBidMax !== undefined && amount > limits.gleagueBidMax) lifts.push(`bid over ${usd(limits.gleagueBidMax)}`);
  if (limits.gleagueMonthMax !== undefined) {
    if (state.gleagueMonthSpent === undefined) lifts.push(`the month's G-League bids are not known (limit ${usd(limits.gleagueMonthMax)})`);
    else if (state.gleagueMonthSpent + amount > limits.gleagueMonthMax) lifts.push(`over ${usd(limits.gleagueMonthMax)} this month`);
  }
  return { lifts };
}

/** Whether a move's tank effect is over the guard. */
export function hurtsTank(t: { winsAdded: number; bottomThreeDrop: number }, guard: { winsAdded: number; bottomThreeDrop: number }): boolean {
  return t.bottomThreeDrop >= guard.bottomThreeDrop - 1e-9 || t.winsAdded >= guard.winsAdded - 1e-9;
}

/**
 * Limits in the policy file that no code checks today (audit H-03), with why. The autopilot page shows the line under
 * the league's limits, so the file never reads as a protection that is not there.
 */
export const NOT_ENFORCED: Partial<Record<keyof Limits, string>> = {
  addDropsPerWeek: "not enforced: HypeSeason's pickups never go by themselves (each waits for Approve) and the Yahoo executor does not count them",
};

/**
 * Tiers in the policy file that no job obeys (audit Dec 22 2026, H-04): the ladder in `leagues/leagues.json` and the
 * database (`@fa/db` settingsInForce) decides these moves. Hawks lineups ask `decide` and only journal the verdict
 * ("Phase 0"); HypeSeason never asks it (the Yahoo executor goes by the ladder alone). The autopilot page says so beside
 * the tier, so an edit to the file never reads as a change. Obeying the verdict instead needs Kyle's word.
 */
export const TIER_SET_ELSEWHERE: Readonly<Record<string, { kinds: readonly MoveKind[] | "all"; why: string }>> = {
  hawks: { kinds: ["set_lineup"], why: "Hawks lineups go by the ladder in leagues/leagues.json and the database (set_lineup auto); this tier is written to the journal and not obeyed" },
  hypeseason: { kinds: "all", why: "HypeSeason's moves go by the ladder in leagues/leagues.json and the database (every lineup waits for your Approve); the Yahoo executor never reads these tiers" },
};

/**
 * What holds Gwinnett's automatic lineup save for Kyle's Approve (audit B-10, X-04; his card of Dec 17 2026, "Ask me
 * until it's accepted"): a baseball ruleset he has not accepted (`leagues/baseball/ruleset.v1.json` `status`), and no
 * game day's FODS Lineup page captured and tested (`leagues/baseball/lineups.json` `gameDayCapture`). One rule for the
 * worker's gate (`lineupSaveAsks`) and the site's words (audit BUG-032), in the order the push says them.
 */
export type GwinnettLineupHold = "draft-ruleset" | "no-game-day-page";

export function gwinnettLineupHolds(input: { rulesetStatus?: string | null; gameDayCapture?: string | null }): GwinnettLineupHold[] {
  const holds: GwinnettLineupHold[] = [];
  if (input.rulesetStatus !== "accepted") holds.push("draft-ruleset");
  if (!input.gameDayCapture) holds.push("no-game-day-page");
  return holds;
}

/** "the ruleset is accepted and a game-day page is captured": what each hold waits for, in words. */
export function gwinnettLineupUntil(holds: readonly GwinnettLineupHold[]): string {
  return holds.map((h) => (h === "draft-ruleset" ? "the ruleset is accepted" : "a game-day page is captured")).join(" and ");
}

/**
 * The tier the site shows for Gwinnett's lineups while a hold applies (audit BUG-032; its recommended reading, Kyle's
 * "fix it all", Dec 28 2026): "Approve (until the ruleset is accepted and a game-day page is captured)". Undefined once
 * neither holds: the policy file's tier (auto) is then the one in force.
 */
export function heldLineupTier(holds: readonly GwinnettLineupHold[]): string | undefined {
  return holds.length ? `Approve (until ${gwinnettLineupUntil(holds)})` : undefined;
}

/** Why a league's tier for a move is decided elsewhere (`TIER_SET_ELSEWHERE`), or undefined when this file's tier is the one in force. */
export function tierSetElsewhere(leagueId: string, kind: MoveKind): string | undefined {
  const e = TIER_SET_ELSEWHERE[leagueId];
  return e && (e.kinds === "all" || e.kinds.includes(kind)) ? e.why : undefined;
}

/** Parse a policy file; throws with every problem named, so a bad edit never loads half a policy. */
export function loadPolicy(input: unknown): Policy {
  const r = policySchema.safeParse(input);
  if (!r.success) throw new Error(`autopilot policy: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  for (const [league, p] of Object.entries(r.data.leagues)) {
    for (const k of HARD_NEVER) {
      const t = p.tiers[k];
      if (t && t !== "never") throw new Error(`autopilot policy: ${league}.${k} must stay never (it is ${t})`);
    }
  }
  return r.data;
}

/** The tier a kind has in a league: the file's, `shadow` when the file does not list it, `never` for the hard nevers. */
export function tierOf(policy: Policy, leagueId: string, kind: MoveKind): Tier {
  if (HARD_NEVER.has(kind)) return "never";
  return policy.leagues[leagueId]?.tiers[kind] ?? "shadow";
}

/** A move as the caller sees it. Only the facts a check needs; anything missing skips that check's "can act" path. */
export interface Move {
  leagueId: string;
  kind: MoveKind;
  /** One line for the journal and the push: "Bid $2,000 on Chandler", "Pitch Achiuwa for Poeltl + 2032 2nd to Sam". */
  subject: string;
  /** Dollars this move spends from a budget (a G-League bid). */
  amount?: number;
  /** Payroll after the move, and the ceiling line's value, in dollars. */
  payrollAfter?: number;
  ceiling?: number;
  /** Players the Hawks send away. */
  outgoing?: readonly string[];
  /** Dynasty value the move leaves the Hawks with (theirs in minus ours out, the front office's weights). */
  valueDelta?: number;
  /** The other owner, for message counts. */
  counterparty?: string;
  /** The CBA validators' verdict, when the move has one: unclear or illegal never acts. */
  legal?: "legal" | "illegal" | "unclear";
  /** The move's effect on the tank (`@fa/planner/nba-tank` tankGuardFacts): wins it adds, bottom-3 chance it costs. */
  tank?: { winsAdded: number; bottomThreeDrop: number; line?: string };
}

/** What the caller read before asking. */
export interface State {
  now: Date;
  /** A global or league pause (the Stop button) covering this move. */
  paused: boolean;
  /** Any reason the system cannot see well enough to act alone: a stale read, a sign-in prompt, a low budget. */
  blind?: string;
  /**
   * Moves this league's autopilot already made today, lineups and reads aside (`DAILY_CAP_EXEMPT`). Left out, a move
   * the daily count applies to waits for Approve: a count nobody read is not zero (audit H-03).
   */
  autoMovesToday?: number;
  /** G-League dollars bid this month (open + won), and dollars spent of the season's budget. Left out, a bid waits for Approve. */
  gleagueMonthSpent?: number;
  gleagueBudgetUsed?: number;
  /** Messages to this counterparty today, and when the last one went. */
  messagesToCounterpartyToday?: number;
  lastMessageToCounterparty?: Date;
}

export interface Verdict {
  outcome: Outcome;
  tier: Tier;
  /** Every reason the verdict is what it is, in the order checked; the journal stores them. */
  reasons: string[];
  /** For `wait`: the earliest time the move may go. */
  until?: Date;
}

/** Order of how much of Kyle a tier asks; a limit can only move a move up this ladder, never down. */
const RANK: Record<Exclude<Tier, "shadow">, number> = { auto: 0, veto: 1, approve: 2, kyle: 3, never: 4 };
const OUTCOME_OF: Record<Tier, Outcome> = { shadow: "log", auto: "act", veto: "veto", approve: "ask", kyle: "kyle", never: "refuse" };

/**
 * Whether a player is on the untouchable list, by the one matcher every part of the system uses (`@fa/core`
 * `matchesProtected`; audit H-17, B-17): another spelling of his name ("D. Peterson", "Darryn Peterson Jr.") is still
 * him, and a name that could be him is refused rather than let through.
 */
export function isUntouchable(player: string, list: readonly string[]): boolean {
  return isProtectedPlayer(player, list);
}

/** The Pacific hour of a time (0-23). */
export function pacificHour(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(d));
}

/** Whether a Pacific hour is inside [start, end), wrapping past midnight. */
export function inQuietHours(h: number, [start, end]: readonly [number, number]): boolean {
  return start <= end ? h >= start && h < end : h >= start || h < end;
}

/** The next whole hour at which quiet hours end. */
export function quietEnds(now: Date, end: number): Date {
  const t = new Date(now.getTime());
  t.setUTCMinutes(0, 0, 0);
  for (let i = 0; i < 25; i++) {
    t.setTime(t.getTime() + 3_600_000);
    if (pacificHour(t) === end) return t;
  }
  return t;
}

/**
 * The verdict on one move. Order: refusals first (a hard never, the tier, the CBA, the untouchable list, the value
 * floor, the budget), then the Stop button (everything left becomes `log`), then what lifts a move to Approve (blind,
 * the daily count, a limit), then timing (quiet hours, one pitch a day, the follow-up gap).
 */
export function decide(policy: Policy, move: Move, state: State): Verdict {
  const reasons: string[] = [];
  const lp = policy.leagues[move.leagueId];
  const limits: Limits = lp?.limits ?? {};
  let tier = tierOf(policy, move.leagueId, move.kind);
  reasons.push(lp ? `tier ${tier} for ${move.kind}` : `no policy for league ${move.leagueId}: shadow`);
  const refuse = (why: string): Verdict => ({ outcome: "refuse", tier, reasons: [...reasons, why] });

  if (tier === "never") return { outcome: "refuse", tier, reasons };
  if (move.legal === "illegal") return refuse("the CBA validators reject it");
  if (move.legal === "unclear") return refuse("a rule it rests on is unclear (ask the commissioner first)");
  if (TRADE_KINDS.has(move.kind)) {
    const hit = (move.outgoing ?? []).find((p) => isUntouchable(p, limits.untouchable ?? []));
    if (hit) return refuse(`${hit} is untouchable`);
    if (limits.tradeValueFloor !== undefined && move.valueDelta !== undefined && move.valueDelta < limits.tradeValueFloor) {
      return refuse(`value ${move.valueDelta.toFixed(1)} is under the floor ${limits.tradeValueFloor}`);
    }
  }
  const gleague = move.kind === "gleague_bid" && move.amount !== undefined ? gleagueBidLimits(limits, move.amount, state) : undefined;
  if (gleague?.refuse) return refuse(gleague.refuse);

  if (state.paused) return { outcome: "log", tier, reasons: [...reasons, "Stop is on: logged, not done"] };
  if (tier === "shadow" || tier === "kyle") return { outcome: OUTCOME_OF[tier], tier, reasons };

  const lift = (to: Tier, why: string) => {
    if (tier !== "shadow" && RANK[to as Exclude<Tier, "shadow">] > RANK[tier as Exclude<Tier, "shadow">]) {
      tier = to;
      reasons.push(why);
    }
  };
  if (state.blind) lift("approve", `blind: ${state.blind}`);
  if (limits.autoMovesPerDay !== undefined && !DAILY_CAP_EXEMPT.has(move.kind)) {
    if (state.autoMovesToday === undefined) lift("approve", `the day's count of automatic moves is not known (limit ${limits.autoMovesPerDay})`);
    else if (state.autoMovesToday >= limits.autoMovesPerDay) lift("approve", `${limits.autoMovesPerDay} automatic moves already today`);
  }
  for (const why of gleague?.lifts ?? []) lift("approve", why);
  if (move.payrollAfter !== undefined && move.ceiling !== undefined && move.payrollAfter > move.ceiling) lift("approve", `payroll after it passes ${limits.payrollCeiling ?? "the ceiling"}`);
  if (move.payrollAfter !== undefined && move.ceiling === undefined && limits.payrollCeiling) lift("approve", `payroll ceiling ${limits.payrollCeiling} not known for this move`);
  if (move.tank && limits.tankGuard && !TANK_EXEMPT.has(move.kind) && hurtsTank(move.tank, limits.tankGuard)) {
    const why = `hurts the tank: ${move.tank.line ?? `+${move.tank.winsAdded.toFixed(1)} wins, bottom 3 -${Math.round(100 * move.tank.bottomThreeDrop)} points`}`;
    const was = tier;
    lift("approve", why);
    // Already at Approve or above: the journal still says it, and the push carries the same line.
    if (tier === was) reasons.push(why);
  }

  if (MESSAGE_KINDS.has(move.kind)) {
    if (limits.quietHoursPT && inQuietHours(pacificHour(state.now), limits.quietHoursPT)) {
      return { outcome: "wait", tier, reasons: [...reasons, "quiet hours"], until: quietEnds(state.now, limits.quietHoursPT[1]) };
    }
    if (move.kind === "trade_pitch") {
      if (limits.pitchesPerOwnerPerDay !== undefined && (state.messagesToCounterpartyToday ?? 0) >= limits.pitchesPerOwnerPerDay) {
        return { outcome: "wait", tier, reasons: [...reasons, `already pitched ${move.counterparty ?? "this owner"} today`], until: new Date(state.now.getTime() + 86_400_000) };
      }
      if (limits.followUpQuietHours !== undefined && state.lastMessageToCounterparty) {
        const next = state.lastMessageToCounterparty.getTime() + limits.followUpQuietHours * 3_600_000;
        if (next > state.now.getTime()) return { outcome: "wait", tier, reasons: [...reasons, `${limits.followUpQuietHours} hours since the last message not yet passed`], until: new Date(next) };
      }
    }
  }
  return { outcome: OUTCOME_OF[tier], tier, reasons };
}
