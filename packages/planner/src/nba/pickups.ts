/**
 * The Hawks' pickups and drops, run by the system (Kyle, Dec 7 2026: "Auto NBA waivers: picks up and drops players
 * within your rules, which while tanking means young upside, not wins"; docs/PICKUPS.md). Pure: the worker hands it the
 * free agents the nightly lists valued (`hawks-free-agents`), which of them are in FODS's pool, the Hawks' main roster
 * with each contract (`hawks-contracts`, FODS's My Team), the cap lines, the offers already open, and Kyle's pickup
 * rules (`front-office.json` `pickups`); it returns the offers to send and, when the roster is full, the one waive worth
 * Kyle's look.
 *
 * In this league a pickup is an offer through the player's agency on FODS, who accepts, rejects or counters (CBA Pg. 7,
 * 11); a drop is a waiver, posted by Kyle on WordPress, and the full remaining contract stays as dead money (ruled Nov 30
 * 2026, `waivers-dead-money`); FODS's waiver wire is not built yet. So the plan:
 * - offers the **minimum** only (no exception spent; the minimum by tenure is FODS's own figure, read at the send);
 * - takes **young upside**: 25 or under, by projected value in the compete season (2029-30), never a player who would
 *   make the best six now (the Hawks are tanking for a bottom-3 finish: Kyle, Dec 6 2026);
 * - leaves every player still G-League eligible (under 82 NBA games, or not counted) to the G-League plan: a bid costs
 *   no salary and fills a G-League spot, not one of the 15;
 * - keeps payroll under apron #1 (CBA Pg. 7-8; `autopilot.json` payrollCeiling) with the cap's worst case;
 * - never touches the untouchable (Peterson) or a keeper, and never calls anyone up;
 * - proposes a waive only as an idea for Kyle (he posts waivers himself), and only when the dead money is small.
 */
import { pacificDay } from "./calendar";
import { nameKey } from "./gleague";

export interface PickupPolicy {
  /** Age on June 30 of this season's end year, at most. */
  maxAge: number;
  /** The least projected compete-season value a pickup must have (points over an 82-game season). */
  minCompeteValue: number;
  /** Offers open with agencies at one time (sent, not yet answered). */
  maxOpenOffers: number;
  /** Offers sent in any 7 days. */
  offersPerWeek: number;
  /** The deal asked: years (FODS allows at most 2 at the minimum) and the last year's option. */
  years: number;
  finalYearOption: "" | "team" | "player";
  /** No starting salary above this, whatever FODS's minimum for the player (a check on the page's figure). */
  maxSalary: number;
  /** Main-roster spots left empty on purpose. */
  keepOpenSpots: number;
  /** Tanking: never add a player who would make the best six now. */
  tank: boolean;
  /** A waive idea only when the dead money (everything still owed) is at most this. */
  waiveMaxDeadMoney: number;
  /** ... and the free agent projects at least this much more in the compete season than the player waived. */
  waiveMargin: number;
  exclude: string[];
}

export const DEFAULT_PICKUP_POLICY: PickupPolicy = {
  maxAge: 25,
  minCompeteValue: 300,
  maxOpenOffers: 1,
  offersPerWeek: 2,
  years: 2,
  finalYearOption: "team",
  maxSalary: 3_500_000,
  keepOpenSpots: 0,
  tank: true,
  waiveMaxDeadMoney: 3_000_000,
  waiveMargin: 100,
  exclude: [],
};

export interface PickupCandidate {
  name: string;
  /** Fantrax scorer id, when the list came from Fantrax. */
  fantraxId?: string;
  age?: number;
  nbaTeam?: string;
  /** Projected points in the compete season. */
  competeValue: number;
  perGame: number;
  /** He would be among the best six now. */
  wouldStart: boolean;
  windowGain: number;
  /** The G-League route on the lists: "no" = 82+ NBA games (a standard contract is the only way). */
  gleagueRoute: "yes" | "check" | "no";
  /** His row in FODS's free-agent pool, when there. */
  fods?: { id: string; status?: string };
}

export interface PickupRosterPlayer {
  name: string;
  competeValue?: number;
  /** A keeper on the contracts board (projected at starter level in the compete season). */
  keeper?: boolean;
  /** This season's salary and everything still owed, this season included (the dead money of a waiver). */
  salary: number;
  owed: number;
}

export interface PickupRoster {
  main: { used: number; max: number };
  payroll: number;
  /** The cap lines (CBA Pg. 7-8): apron #1 is the ceiling. */
  apron1: number;
  taxLine?: number;
  /** The league fee for each $1M added at this payroll (the free-agent lists' figure). */
  feePerMillion?: number;
  players: PickupRosterPlayer[];
}

export interface PlannedOffer {
  player: string;
  fodsId: string;
  fantraxId?: string;
  age?: number;
  competeValue: number;
  years: number;
  finalYearOption: PickupPolicy["finalYearOption"];
  maxSalary: number;
  why: string;
  /** Payroll after it at the cap's worst case (the salary FODS fills in is at most `maxSalary`). */
  payrollAfterMax: number;
}

export interface WaiveIdea {
  player: string;
  owed: number;
  competeValue?: number;
  /** The free agent the spot would go to. */
  for: string;
  why: string;
}

export interface PickupPlan {
  date: string;
  offers: PlannedOffer[];
  waives: WaiveIdea[];
  /** The best free agents left out, and why (the top few, for the page and the journal). */
  passed: Array<{ player: string; why: string }>;
  notes: string[];
}

export interface PickupPlanInput {
  candidates: readonly PickupCandidate[];
  roster: PickupRoster;
  policy: PickupPolicy;
  now: Date;
  /** Kyle's untouchables (`autopilot.json`), matched by name. */
  untouchable: readonly string[];
  /** Players with an open, recent failed or turned-down row (left alone). */
  pending: ReadonlySet<string>;
  /** Offers open with agencies now (sent, not answered), and offers sent in the last 7 days. */
  openOffers: number;
  sentThisWeek: number;
}

const M = (d: number) => `$${(d / 1e6).toFixed(2)}M`;

/** Why a free agent is not a pickup, or undefined when he is one. */
export function pickupRefusal(c: PickupCandidate, policy: PickupPolicy): string | undefined {
  if (policy.exclude.some((n) => nameKey(n) === nameKey(c.name))) return "on Kyle's exclude list";
  if (c.gleagueRoute !== "no") return "still G-League eligible: left to the G-League plan (a bid, no salary)";
  if (!c.fods) return "not in FODS's free-agent pool (no offer can go to him there)";
  if (c.fods.status === "RFA") return "a restricted free agent: his team may match";
  if (c.age === undefined) return "his age is not known";
  if (c.age > policy.maxAge) return `${c.age}, over ${policy.maxAge}: not young upside`;
  if (policy.tank && c.wouldStart) return "he would start now: wins while tanking";
  if (c.competeValue < policy.minCompeteValue) return `${Math.round(c.competeValue)} projected in the compete season, under ${policy.minCompeteValue}`;
  return undefined;
}

function untouchable(name: string, list: readonly string[]): boolean {
  const p = nameKey(name);
  return list.some((u) => nameKey(u) === p || (!u.trim().includes(" ") && p.endsWith(nameKey(u))));
}

export function planPickups(input: PickupPlanInput): PickupPlan {
  const { policy, roster } = input;
  const date = pacificDay(input.now);
  const notes: string[] = [];
  const passed: PickupPlan["passed"] = [];
  const ok: PickupCandidate[] = [];
  const seen = new Set<string>();
  for (const c of [...input.candidates].sort((a, b) => b.competeValue - a.competeValue || b.windowGain - a.windowGain)) {
    const k = nameKey(c.name);
    if (seen.has(k)) continue;
    seen.add(k);
    const why = input.pending.has(k) ? "an offer for him is open, failed lately, or Kyle turned it down" : pickupRefusal(c, policy);
    if (why) passed.push({ player: c.name, why });
    else ok.push(c);
  }
  const offers: PlannedOffer[] = [];
  const waives: WaiveIdea[] = [];
  const spots = roster.main.max - roster.main.used - input.openOffers - policy.keepOpenSpots;
  const byOpen = policy.maxOpenOffers - input.openOffers;
  const byWeek = policy.offersPerWeek - input.sentThisWeek;
  const room = Math.min(spots, byOpen, byWeek);
  if (byOpen <= 0) notes.push(`${input.openOffers} offer${input.openOffers === 1 ? "" : "s"} already with an agency (at most ${policy.maxOpenOffers} at a time).`);
  else if (byWeek <= 0) notes.push(`${input.sentThisWeek} offers sent in the last 7 days (at most ${policy.offersPerWeek}).`);
  let payroll = roster.payroll;
  for (const c of ok) {
    if (offers.length >= room) break;
    const after = payroll + policy.maxSalary;
    if (after > roster.apron1) {
      notes.push(`An offer to ${c.name} could take payroll to ${M(after)}, over apron #1 (${M(roster.apron1)}): none sent.`);
      break;
    }
    const fee = roster.feePerMillion !== undefined ? `; about $${(roster.feePerMillion * policy.maxSalary / 1e6).toFixed(2)} in league fees at most` : "";
    const tax = roster.taxLine !== undefined && after > roster.taxLine ? "; over the tax line" : "";
    offers.push({
      player: c.name,
      fodsId: c.fods!.id,
      ...(c.fantraxId ? { fantraxId: c.fantraxId } : {}),
      ...(c.age !== undefined ? { age: c.age } : {}),
      competeValue: Math.round(c.competeValue),
      years: policy.years,
      finalYearOption: policy.finalYearOption,
      maxSalary: policy.maxSalary,
      why: `${c.age}, ${Math.round(c.competeValue)} projected in the compete season, ${c.perGame.toFixed(1)} a game now (no lineup spot taken while tanking); the minimum, ${policy.years} year${policy.years > 1 ? "s" : ""}${policy.years > 1 && policy.finalYearOption ? ` with a ${policy.finalYearOption} option` : ""}${tax}${fee}`,
      payrollAfterMax: after,
    });
    payroll = after;
  }
  // A full roster: the one waive worth a look, for the best pickup left (Kyle posts waivers himself).
  const best = ok.find((c) => !offers.some((o) => o.player === c.name));
  if (best && spots <= 0 && byOpen > 0 && byWeek > 0) {
    const weakest = roster.players
      .filter((p) => !p.keeper && !untouchable(p.name, input.untouchable) && p.owed <= policy.waiveMaxDeadMoney)
      .filter((p) => (p.competeValue ?? 0) + policy.waiveMargin <= best.competeValue)
      .sort((a, b) => (a.competeValue ?? 0) - (b.competeValue ?? 0) || a.owed - b.owed)[0];
    if (weakest) {
      waives.push({
        player: weakest.name,
        owed: weakest.owed,
        ...(weakest.competeValue !== undefined ? { competeValue: Math.round(weakest.competeValue) } : {}),
        for: best.name,
        why: `${weakest.name} projects ${Math.round(weakest.competeValue ?? 0)} in the compete season against ${best.name}'s ${Math.round(best.competeValue)}; waiving keeps his ${M(weakest.owed)} as dead money (CBA Pg. 10, ruled Nov 30 2026). Try a trade first; a waiver is yours to post on WordPress`,
      });
    } else notes.push(`The main roster is full (${roster.main.used} of ${roster.main.max}): no one to waive for ${best.name} at ${M(policy.waiveMaxDeadMoney)} of dead money or less.`);
  }
  if (!ok.length) notes.push("No free agent fits the pickup rules tonight.");
  return { date, offers, waives, passed: passed.slice(0, 8), notes };
}

/** Kyle's push for the night's plan (only when it asks something of him). */
export function pickupPlanPush(plan: PickupPlan, approve: boolean): { title: string; body: string } | undefined {
  if (!plan.offers.length && !plan.waives.length) return undefined;
  const lines = [
    ...plan.offers.map((o) => `• Offer ${o.player} the minimum (${o.years} yr${o.years > 1 ? "s" : ""}): ${o.why}.`),
    ...plan.waives.map((w) => `• Idea: waive ${w.player} for ${w.for}. ${w.why}.`),
  ];
  return {
    title: `Hawks pickups: ${plan.offers.length ? `${plan.offers.length} offer${plan.offers.length > 1 ? "s" : ""}` : "a waive idea"}${approve && plan.offers.length ? " to approve" : ""}`,
    body: `${lines.join("\n")}${approve && plan.offers.length ? "\nApprove on the to-do to send it on FODS." : ""}`,
  };
}
