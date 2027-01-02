/**
 * Gwinnett's pickups and IL moves (Kyle, Dec 11 2026, his card "Lineups auto, pickups on Approve": "every bid, claim,
 * call-up or IL move waits for your one tap"; docs/BASEBALL-LINEUPS.md). Pure: the ideas, never a move. The worker
 * records each as a ledger row for Kyle's Approve (`fa_bid` for a free agent, `roster_move` for an IL move and its
 * call-up; a waiver claim is told, `alerted`, because FODS's claim button has not been seen yet).
 *
 * A pickup's worth is what he adds to Gwinnett's projected points for the rest of the season, against the man he would
 * replace, from the projection model's 2027 values (`DayRate.pts`):
 * - a hitter: the best season lineup (C, 1B, 2B, 3B, SS, 3 OF, UT, `@fa/decisions` `optimizeLineup` on season points)
 *   with him, less the best without him;
 * - a pitcher, when the worker passes `pitcherGain` (`@fa/planner/mlb-pitching` `slotAwareGain`, docs/BASEBALL-PITCHING.md):
 *   what he adds to Gwinnett's SP and RP slots over the rest of the season, given the slots a day, the six starters FODS
 *   allows and who makes room; else
 * - a starter: his points less the fifth-best active starter's (a five-man rotation);
 * - a reliever: his points less the fourth-best active reliever's (four RP slots a day).
 * Fixed rules, not a forecast: a free agent is a one-year bid at the league minimum (in-season deals are one year, CBA
 * "Free Agency"), walking away at 2 or 4 times it for a big gain, inside the money Kyle allowed (up to $20M over the
 * 2027 tax line, his card Dec 10 2026). Two ideas at most at a time, each worth 15 points or more.
 */
import { optimizeLineup, type ValuedPlayer } from "@fa/decisions";
import type { Ruleset } from "@fa/rules";
import type { DayRate } from "./lineup";

export type GwinnettStatus = "active" | "forty-minors" | "minors" | "il";

export interface GwinnettPlayer {
  fodsId: string;
  name: string;
  status: GwinnettStatus;
  rate?: DayRate;
  mlbam?: number;
  /** He can still be optioned down (FODS's options column). */
  optionable?: boolean;
  /** FODS's positions for him on the roster page ("SP", "RP", "OF"), when read. */
  positions?: readonly string[];
}

export interface PickupCandidate {
  name: string;
  fodsId?: string;
  mlbam?: number;
  rate: DayRate;
  source: "fa" | "waivers";
  /** A waiver claim takes his contract as it is: this year's salary ($M). */
  salaryM?: number;
}

export interface RosterCounts {
  active: number;
  activeMax: number;
  forty: number;
  fortyMax: number;
}

export interface PickupMoney {
  /** This season's payroll as FODS counts it ($M). */
  payrollM: number;
  taxLineM: number;
  /** How far over the line Kyle allowed ($M; 20 for 2027). */
  overAllowedM: number;
  /** The league minimum salary ($, 780,000 in 2027). */
  minAav: number;
  /** Gwinnett's free-agent bids already out and not on FODS's payroll yet ($M; audit B-56): they use the same room. */
  outM?: number;
}

/** The room under Kyle's ceiling for pickups ($M): the line, the overage he allowed, less the payroll and the bids out. */
export function pickupRoomM(money: PickupMoney): number {
  return money.taxLineM + money.overAllowedM - money.payrollM - (money.outM ?? 0);
}

export interface PickupInput {
  roster: readonly GwinnettPlayer[];
  candidates: readonly PickupCandidate[];
  ruleset: Ruleset;
  counts: RosterCounts;
  money: PickupMoney;
  /** The share of the season still to play (1 on opening day). */
  restOfSeason: number;
  /** FODS ids, MLBAM ids or names already bid on or proposed: left out. */
  skip?: ReadonlySet<string>;
  maxIdeas?: number;
  minGain?: number;
  /** A pitcher's rest-of-season worth to the slots and who he replaces (already for the season left), or undefined to
   * use the fifth-starter / fourth-reliever rule. */
  pitcherGain?: (c: PickupCandidate) => { gain: number; replaces?: { name: string; fodsId: string; pts: number }; why: string } | undefined;
}

export interface PickupIdea {
  name: string;
  fodsId?: string;
  mlbam?: number;
  source: "fa" | "waivers";
  role: string;
  eligible: string[];
  /** Rest-of-season FODS points he adds. */
  gain: number;
  pts: number;
  replaces?: { name: string; fodsId: string; pts: number };
  /** A free agent's bid: one year at the minimum, the walk-away for a raise when outbid. */
  bid?: { years: 1; aav: number; points: number; maxAav: number };
  /** What has to happen first, in Kyle's hands (a 40-man spot), or along with it. */
  needs: string[];
  why: string;
}

/** FODS's bid points for one year (CBA: years × AAV × 2.0 for a one-year deal, per $1M). */
export function oneYearBidPoints(aav: number): number {
  return Math.round(((aav * 2.0) / 1_000_000) * 100) / 100;
}

const HITTER_SLOTS = new Set(["C", "1B", "2B", "3B", "SS", "OF", "UT"]);
export const PICKUP_MIN_GAIN = 15;
export const PICKUP_MAX_IDEAS = 2;
const r1 = (x: number) => Math.round(x * 10) / 10;

function hitterLineupTotal(rs: Ruleset, players: readonly { id: string; eligible: string[]; pts: number }[]): { total: number; starters: Set<string> } {
  const starters = rs.roster.starters.filter((s) => HITTER_SLOTS.has(s.slot));
  const hrs: Ruleset = { ...rs, roster: { ...rs.roster, starters, bench: players.length, ir: { ...rs.roster.ir, count: 0 } } };
  const valued: ValuedPlayer[] = players.map((p) => ({ id: p.id, positions: p.eligible, value: p.pts }));
  const best = optimizeLineup(hrs, valued);
  return { total: best.total, starters: new Set(best.starters.map((a) => a.playerId)) };
}

const roleOf = (r?: DayRate) => r?.role ?? (r?.hit ? "H" : r?.sp ? "SP" : r?.rp ? "RP" : "");
/** Kyle tendered Pedro Pages as the backup catcher (his card "Tender all four", Dec 16 2026): no move sends a catcher down
 * for a non-catcher when that would leave the 26-man with fewer than two. */
const MIN_CATCHERS = 2;
const isCatcher = (r?: DayRate) => (r?.eligible ?? []).includes("C");
const keepsCatchers = (down: GwinnettPlayer, up: DayRate | undefined, activeCatchers: number) =>
  !isCatcher(down.rate) || isCatcher(up) || activeCatchers > MIN_CATCHERS;

/** The ideas worth Kyle's tap, best first. */
export function pickupIdeas(input: PickupInput): PickupIdea[] {
  const { roster, ruleset, counts, money } = input;
  const rest = Math.max(0, Math.min(1, input.restOfSeason));
  const minGain = input.minGain ?? PICKUP_MIN_GAIN;
  const skip = input.skip ?? new Set<string>();
  const active = roster.filter((p) => p.status === "active" && p.rate?.pts !== undefined);
  const hitters = active.filter((p) => roleOf(p.rate) === "H").map((p) => ({ id: p.fodsId, name: p.name, eligible: p.rate!.eligible ?? ["UT"], pts: p.rate!.pts! }));
  const base = hitterLineupTotal(ruleset, hitters);
  const pitchers = (role: string) => active.filter((p) => roleOf(p.rate) === role).sort((a, b) => b.rate!.pts! - a.rate!.pts!);
  const sps = pitchers("SP");
  const rps = pitchers("RP");
  // Each idea is priced against this room; the worker takes each bid it records off it before the next (audit B-56).
  const roomM = pickupRoomM(money);
  const onRoster = new Set(roster.flatMap((p) => [p.fodsId, ...(p.mlbam ? [String(p.mlbam)] : [])]));

  const ideas: PickupIdea[] = [];
  for (const c of input.candidates) {
    const keys = [c.fodsId, c.mlbam !== undefined ? String(c.mlbam) : undefined, c.name].filter((k): k is string => !!k);
    if (keys.some((k) => skip.has(k) || onRoster.has(k))) continue;
    const pts = c.rate.pts;
    const role = roleOf(c.rate);
    if (pts === undefined || !role) continue;
    let gain = 0;
    let replaces: PickupIdea["replaces"];
    const slotAware = role !== "H" ? input.pitcherGain?.(c) : undefined;
    if (slotAware) {
      gain = slotAware.gain;
      replaces = slotAware.replaces;
    } else if (role === "H") {
      const me = { id: "__candidate", name: c.name, eligible: c.rate.eligible ?? ["UT"], pts };
      const withHim = hitterLineupTotal(ruleset, [...hitters, me]);
      gain = withHim.total - base.total;
      const out = hitters.filter((h) => !withHim.starters.has(h.id)).sort((a, b) => a.pts - b.pts)[0];
      if (out) replaces = { name: out.name, fodsId: out.id, pts: out.pts };
    } else {
      const group = role === "SP" ? sps : rps;
      const k = role === "SP" ? 5 : 4;
      const kth = group[k - 1]?.rate?.pts ?? 0;
      gain = pts - kth;
      const weakest = group[group.length - 1];
      if (weakest) replaces = { name: weakest.name, fodsId: weakest.fodsId, pts: weakest.rate!.pts! };
    }
    gain = slotAware ? r1(gain) : r1(gain * rest);
    if (gain < minGain) continue;

    const needs: string[] = [];
    let bid: PickupIdea["bid"];
    if (c.source === "fa") {
      const step = gain >= 80 ? 4 : gain >= 40 ? 2 : 1;
      const aav = money.minAav;
      const maxAav = Math.max(aav, Math.min(aav * step, Math.floor(roomM * 1_000_000)));
      if (aav / 1_000_000 > roomM) continue;
      bid = { years: 1, aav, points: oneYearBidPoints(aav), maxAav };
    } else {
      if ((c.salaryM ?? 0) > roomM) continue;
      needs.push("Claim him on FODS yourself: the claim button has not been read yet");
    }
    if (counts.forty >= counts.fortyMax) {
      const off = roster
        .filter((p) => p.status !== "minors" && p.status !== "il" && p.rate?.pts !== undefined)
        .sort((a, b) => a.rate!.pts! - b.rate!.pts!)[0];
      needs.push(`A 40-man spot (${counts.forty}/${counts.fortyMax}): release or DFA someone yourself${off ? `, the least projected is ${off.name}` : ""}`);
    }
    if (counts.active >= counts.activeMax && replaces) {
      const who = roster.find((p) => p.fodsId === replaces!.fodsId);
      needs.push(`A 26-man spot (${counts.active}/${counts.activeMax}): ${who?.optionable ? `option ${replaces.name} down` : `${replaces.name} off the 26-man`}`);
    }
    const what = slotAware ? slotAware.why : role === "H" ? `adds ${gain} pts to the best lineup` : `${gain} pts over the ${role === "SP" ? "fifth starter" : "fourth reliever"}`;
    ideas.push({
      name: c.name,
      ...(c.fodsId ? { fodsId: c.fodsId } : {}),
      ...(c.mlbam !== undefined ? { mlbam: c.mlbam } : {}),
      source: c.source,
      role,
      eligible: c.rate.eligible ?? [],
      gain,
      pts,
      ...(replaces ? { replaces } : {}),
      ...(bid ? { bid } : {}),
      needs,
      why: `${role} projected ${r1(pts)} pts for 2027: ${what}${replaces ? ` (replaces ${replaces.name}, ${r1(replaces.pts)})` : ""}`,
    });
  }
  return ideas.sort((a, b) => b.gain - a.gain).slice(0, input.maxIdeas ?? PICKUP_MAX_IDEAS);
}

/* ---------------------------------------------------------------- IL moves ---------------------------------------------------------------- */

export type BaseballMoveName = "option" | "26man" | "40man" | "il" | "activate";

export interface RosterMoveStep {
  move: BaseballMoveName;
  playerId: string;
  player: string;
  /** IL length in days (10 hitters, 15 pitchers, 60), for `il`. */
  duration?: 10 | 15 | 60;
}

export interface IlMoveIdea {
  /** What MLB did, and when. */
  trigger: string;
  /** The steps, in order: one tap runs them all, stopping at the first FODS refuses. */
  steps: RosterMoveStep[];
  why: string;
  /** Something Kyle has to do first (no room to call anyone up). */
  needs: string[];
}

export interface IlInput {
  roster: readonly GwinnettPlayer[];
  counts: RosterCounts;
  /** MLB's latest IL state by MLBAM id (`@fa/ingest` `ilStates`). */
  mlbIl: ReadonlyMap<number, { on: boolean; days?: number; date: string; description: string }>;
  /** FODS ids already in an open IL move: left out. */
  skip?: ReadonlySet<string>;
  /**
   * Where MLB has each player now, by MLBAM id (`@fa/ingest` `parseMlbPeople`), when read (audit BUG-006): the call-up
   * for an injured player is then one MLB has on an active roster (a minor leaguer there scores nothing on FODS).
   */
  mlbLevel?: ReadonlyMap<number, { level: "mlb" | "il" | "minors" | "none"; teamId?: number }>;
  /** FODS's "SP on 26-Man" count and its limit, as the roster page shows them. Not read: a starter's activation is
   * never a one-tap idea (audit B-52). */
  spOnActive?: number;
  spMax?: number;
}

/** FODS's IL length for an MLB one: hitters 10, pitchers 15, 60 for 60 (the 7-day concussion list → 10). */
export function fodsIlDuration(mlbDays: number | undefined, role: string): 10 | 15 | 60 {
  if (mlbDays === 60) return 60;
  return role === "H" ? 10 : 15;
}

function sameNeed(a?: DayRate, b?: DayRate): number {
  const ra = roleOf(a);
  const rb = roleOf(b);
  if (ra !== rb) return 0;
  if (ra !== "H") return 1;
  const ea = new Set((a?.eligible ?? []).filter((x) => x !== "UT" && x !== "DH"));
  return (b?.eligible ?? []).some((x) => ea.has(x)) ? 2 : 1;
}

/**
 * A Gwinnett player MLB put on the IL: FODS's IL and the best call-up for his spot (a 40-man player in the minors who
 * plays his position, else one who shares his role; a call-up of a player off the 40-man only when the 40-man has a spot,
 * which a 60-day IL move makes). With where MLB has each player read (`mlbLevel`), only one MLB has on an active roster
 * comes up (audit BUG-006: one MLB has in the minors scores nothing, and the 3-day hold kept him up for days); when
 * none is, the IL move goes alone and says so. A Gwinnett player on FODS's IL whom MLB activated: back on, after optioning the least
 * projected optionable active player of his role when the 26-man is full (FODS: a refused activation leaves the whole
 * lineup scoring 0, so it is never tried without both rooms).
 */
export function ilMoveIdeas(input: IlInput): IlMoveIdea[] {
  const { roster, counts, mlbIl } = input;
  const skip = input.skip ?? new Set<string>();
  const out: IlMoveIdea[] = [];
  const used = new Set<string>();
  for (const p of roster) {
    if (skip.has(p.fodsId) || p.mlbam === undefined) continue;
    const mlb = mlbIl.get(p.mlbam);
    if (!mlb) continue;
    const role = roleOf(p.rate) || "H";
    if (mlb.on && p.status === "active") {
      const duration = fodsIlDuration(mlb.days, role);
      const steps: RosterMoveStep[] = [{ move: "il", playerId: p.fodsId, player: p.name, duration }];
      const needs: string[] = [];
      const fortyAfter = counts.forty - (duration === 60 ? 1 : 0);
      const levels = input.mlbLevel;
      const where = (q: GwinnettPlayer) => (levels && q.mlbam !== undefined ? levels.get(q.mlbam)?.level : undefined);
      const fits = (status: GwinnettStatus) => roster.filter((q) => q.status === status && !used.has(q.fodsId) && q.rate?.pts !== undefined && sameNeed(p.rate, q.rate) > 0);
      const pick = (status: GwinnettStatus) =>
        fits(status)
          .filter((q) => !levels || where(q) === "mlb")
          .sort((a, b) => sameNeed(p.rate, b.rate) - sameNeed(p.rate, a.rate) || b.rate!.pts! - a.rate!.pts!)[0];
      const up = pick("forty-minors") ?? (fortyAfter < counts.fortyMax ? pick("minors") : undefined);
      if (up) {
        used.add(up.fodsId);
        // FODS's 40man move puts a minor leaguer on the 40-man's minors; the call-up is the 26man move after it.
        if (up.status === "minors") steps.push({ move: "40man", playerId: up.fodsId, player: up.name });
        steps.push({ move: "26man", playerId: up.fodsId, player: up.name });
      } else if (levels && (fits("forty-minors").length || (fortyAfter < counts.fortyMax && fits("minors").length))) {
        needs.push("Nobody who fits his spot is on an MLB active roster (one MLB has in the minors scores nothing): a pickup may (the pickup list)");
      } else needs.push("Nobody in the minors fits his spot: a pickup may (the pickup list)");
      const upWhere = up ? (levels ? ", on his club's active roster" : ", his MLB level not read") : "";
      out.push({
        trigger: mlb.description,
        steps,
        needs,
        why: `${p.name} is on MLB's ${mlb.days ?? ""}-day IL (${mlb.date}): FODS's ${duration}-day IL${up ? `, ${up.name} up (${Math.round(up.rate!.pts!)} pts projected${upWhere})` : ""}`.replace("'s -day", "'s"),
      });
    } else if (!mlb.on && p.status === "il") {
      const steps: RosterMoveStep[] = [];
      const needs: string[] = [];
      // The rooms the sender checks before it posts (`@fa/connector-fods` baseballMoveProblems: the 26-man, the 40-man
      // and, for a pitcher FODS lists at SP, the six starters), said here so the idea is one tap only when it can go
      // through (audit B-52: at 40/40 it used to be a clean activation that failed after Kyle's Approve).
      if (counts.forty >= counts.fortyMax) needs.push(`A 40-man spot (${counts.forty}/${counts.fortyMax}): FODS refuses an activation with the 40-man full, so make room yourself`);
      let down: GwinnettPlayer | undefined;
      if (counts.active >= counts.activeMax) {
        const catchers = roster.filter((q) => q.status === "active" && isCatcher(q.rate)).length;
        down = roster
          .filter((q) => q.status === "active" && q.optionable && !used.has(q.fodsId) && roleOf(q.rate) === role && q.rate?.pts !== undefined && keepsCatchers(q, p.rate, catchers))
          .sort((a, b) => a.rate!.pts! - b.rate!.pts!)[0];
        if (!down) needs.push(`A 26-man spot (${counts.active}/${counts.activeMax}): nobody of his role can be optioned, so make room yourself`);
      }
      const startsOnFods = p.positions ? p.positions.some((x) => x.toUpperCase() === "SP") : (p.rate?.eligible ?? []).includes("SP") || !p.rate;
      if (startsOnFods) {
        if (input.spOnActive === undefined || input.spMax === undefined) needs.push("The 26-man's starting pitcher count was not read: check it on FODS before activating him");
        else if (input.spOnActive - (down && fodsSpCounts(down.rate) ? 1 : 0) >= input.spMax) needs.push(`A starter's spot (${input.spOnActive}/${input.spMax} starting pitchers on the 26-man): send a starter down yourself first`);
      }
      if (down && !needs.length) {
        used.add(down.fodsId);
        steps.push({ move: "option", playerId: down.fodsId, player: down.name });
      }
      if (needs.length) {
        out.push({ trigger: mlb.description, steps: [], needs, why: `${p.name} is off MLB's IL (${mlb.date}): FODS's activation waits for room (a refused one scores the whole lineup 0)` });
        continue;
      }
      steps.push({ move: "activate", playerId: p.fodsId, player: p.name });
      out.push({ trigger: mlb.description, steps, needs, why: `${p.name} is off MLB's IL (${mlb.date}): back on the 26-man${steps.length > 1 ? `, ${steps[0]!.player} optioned down first` : ""}` });
    }
  }
  return out;
}

/* ---------------------------------------------------------------- call-ups ---------------------------------------------------------------- */

/** A pitcher counts against the six starters on the 26-man when FODS lists him at SP, one listed at SP and RP too: the
 * commissioner's answer of Dec 29 2026 (a pitcher is an SP or an RP, never both; Nick Martinez counts as an SP until he
 * moves to a real-life bullpen). The stricter count: FODS's own counter left Martinez out on Dec 16 2026 (5/6)
 * (leagues/baseball/spring-2027.json `roster.spCount`). */
export function fodsSpCounts(r?: DayRate): boolean {
  return (r?.eligible ?? []).includes("SP");
}

export interface CallUpInput {
  roster: readonly GwinnettPlayer[];
  counts: RosterCounts;
  /** Where MLB has each player now, by MLBAM id (`@fa/ingest` `parseMlbPeople`): missing = unknown, left alone. */
  mlbLevel: ReadonlyMap<number, { level: "mlb" | "il" | "minors" | "none"; teamId?: number }>;
  /** Starting pitchers allowed on the 26-man (6, CBA "Rosters"), every pitcher listed at SP counted (`fodsSpCounts`). */
  spMax: number;
  /** FODS's own "SP on 26-Man" count, when the roster page shows it. */
  spOnActive?: number;
  /** The share of the season still to play (1 on Opening Day and before). */
  restOfSeason: number;
  /** FODS ids already in an open roster move: left out. */
  skip?: ReadonlySet<string>;
  minGain?: number;
  maxIdeas?: number;
  /**
   * Before Opening Day (audit BUG-042): MLB's "A" then means the 40-man and not optioned, not the 26-man, so the words
   * say that. The spring mornings only show these ideas; none is proposed until the season's rosters are set.
   */
  spring?: boolean;
}

export const CALL_UP_MIN_GAIN = 15;
export const CALL_UP_MAX_IDEAS = 3;

/**
 * Gwinnett's minor leaguers MLB has on an active roster, brought up for those who score less (Kyle's card Dec 11 2026:
 * every call-up waits for his tap; docs/BASEBALL-SPRING.md). The same each spring morning before Opening Day and each
 * season morning: a player MLB has in the minors or without a club scores nothing, so he goes first; then the least
 * projected of the same side (hitters for a hitter, pitchers for a pitcher; a starter FODS counts for one when the six
 * are full). Worth it when the season left times the points between them is `minGain` or more.
 *
 * The steps, in order, one tap: option the one going down (only an optionable player: anyone else is Kyle's DFA or
 * release, said as a need, and the idea has no steps), the 40-man for a minor leaguer off it (only with a spot open:
 * an option keeps its 40-man spot), then the call-up (26man). Fixed rules on the projection model's season points, not
 * a forecast; the spring plan (`fa-mlb spring`) shows the whole 26-man behind them.
 */
export function callUpIdeas(input: CallUpInput): IlMoveIdea[] {
  const { roster, counts, mlbLevel } = input;
  const rest = Math.max(0, Math.min(1, input.restOfSeason));
  const minGain = input.minGain ?? CALL_UP_MIN_GAIN;
  const skip = input.skip ?? new Set<string>();
  const lvl = (p: GwinnettPlayer) => (p.mlbam !== undefined ? mlbLevel.get(p.mlbam)?.level : undefined);
  const scoresNow = (p: GwinnettPlayer) => (lvl(p) === "minors" || lvl(p) === "none" ? 0 : p.rate!.pts!);
  const side = (p: GwinnettPlayer) => (roleOf(p.rate) === "H" ? "H" : "P");
  const active = roster.filter((p) => p.status === "active" && p.rate?.pts !== undefined && !skip.has(p.fodsId));
  let activeN = counts.active;
  let fortyN = counts.forty;
  let spN = input.spOnActive ?? roster.filter((p) => p.status === "active" && fodsSpCounts(p.rate)).length;
  let cN = roster.filter((p) => p.status === "active" && isCatcher(p.rate)).length;
  const used = new Set<string>();
  const ups = roster
    .filter((p) => (p.status === "forty-minors" || p.status === "minors") && lvl(p) === "mlb" && p.rate?.pts !== undefined && !skip.has(p.fodsId))
    .sort((a, b) => b.rate!.pts! - a.rate!.pts!);
  const out: IlMoveIdea[] = [];
  for (const u of ups) {
    const upSp = fodsSpCounts(u.rate);
    const spFull = upSp && spN >= input.spMax;
    let down: GwinnettPlayer | undefined;
    if (activeN >= counts.activeMax || spFull) {
      down = active
        .filter((d) => !used.has(d.fodsId) && side(d) === side(u) && (!spFull || fodsSpCounts(d.rate)) && keepsCatchers(d, u.rate, cN))
        .sort((a, b) => scoresNow(a) - scoresNow(b) || Number(!!b.optionable) - Number(!!a.optionable) || a.rate!.pts! - b.rate!.pts!)[0];
      if (!down) continue;
    }
    const gain = r1((u.rate!.pts! - (down ? scoresNow(down) : 0)) * rest);
    if (gain < minGain) continue;
    const needs: string[] = [];
    const steps: RosterMoveStep[] = [];
    if (down) {
      if (down.optionable) steps.push({ move: "option", playerId: down.fodsId, player: down.name });
      else needs.push(`${down.name} cannot be optioned (a guaranteed contract, his last arbitration year or no option left): DFA or release him yourself, or keep ${u.name} down`);
    }
    if (u.status === "minors") {
      if (fortyN >= counts.fortyMax) needs.push(`A 40-man spot (${fortyN}/${counts.fortyMax}): release or DFA someone yourself`);
      else steps.push({ move: "40man", playerId: u.fodsId, player: u.name });
    }
    steps.push({ move: "26man", playerId: u.fodsId, player: u.name });
    used.add(u.fodsId);
    if (down) used.add(down.fodsId);
    const words = input.spring
      ? { mlb: "on his club's 40-man and not optioned (spring: the 26-man is not set yet)", il: "on his club's IL", minors: "optioned or not on his club's 40-man (spring)", none: "without a club" }
      : { mlb: "on his club's active roster", il: "on his club's IL", minors: "in the minors", none: "without a club" };
    const where = (p: GwinnettPlayer) => words[lvl(p) ?? "mlb"] ?? "";
    const why =
      `${u.name} is ${where(u)} (${r1(u.rate!.pts!)} pts projected for 2027)` +
      (down ? `: up for ${down.name}, ${where(down)}${scoresNow(down) ? ` (${r1(down.rate!.pts!)})` : ", scoring nothing there"}` : ": the 26-man has a spot") +
      `, +${gain} pts for the season left`;
    if (needs.length) {
      out.push({ trigger: `${u.name} up in MLB`, steps: [], needs, why });
      continue;
    }
    activeN += down ? 0 : 1;
    if (u.status === "minors") fortyN += 1;
    spN += (upSp ? 1 : 0) - (down && fodsSpCounts(down.rate) ? 1 : 0);
    cN += (isCatcher(u.rate) ? 1 : 0) - (down && isCatcher(down.rate) ? 1 : 0);
    out.push({ trigger: `${u.name} up in MLB`, steps, needs, why });
  }
  return out.slice(0, input.maxIdeas ?? CALL_UP_MAX_IDEAS);
}
