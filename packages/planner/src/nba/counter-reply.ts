/**
 * The counter-offer autopilot (Kyle, Dec 6 2026, from the autopilot brainstorm: "Counter-offer autopilot: when someone
 * counters a pitch, it drafts a short reply for your one tap"; "build them all"). When another owner answers one of
 * Kyle's offers in a DM with an offer of his own, the reply is drafted here from the Brainstorm's own grades, and the
 * worker puts it behind Kyle's Approve (one tap, sent from his Slack as him; nothing goes out without it):
 *
 * - **accept** when a version of their counter is legal by the CBA's salary check, gains the Hawks at least the floor by
 *   Kyle's weights (the tank is in the weights: this season counts 0.5), sends no untouchable player and was read whole
 *   (every name and pick matched; read only in part, no draft: Kyle reads it): "Deal: X for Y. Send it over and I'll
 *   accept."
 * - **counter** otherwise, with the Brainstorm's versions for the Hawks player Kyle offered (ask / expected / walk-away,
 *   else the best one for him): the legal one that gains him at least the floor and gives them the most, never the trade
 *   Kyle already offered nor theirs: "Can't do that one. Would you do X for Y?"
 * - **decline** when no such counter exists: "That's more than I can do. My offer stands." (their counter fails the
 *   salary check: "That one doesn't work under the cap for me."; it asks for an untouchable player: "<name> isn't
 *   available.").
 *
 * Short and to the point (Kyle, Dec 6 2026: "when you send the message i want them to be short and to the point"). Every
 * reason is a line for Kyle's push, never in the message. Templates over the grades, no model; nothing is sent here.
 */
import { protectedAmong } from "@fa/core";
import { type BrainstormInput, type CounterVersion, gradeTrade, inquiryCounters } from "./brainstorm";
import type { OfferVersion } from "./trade-offers";
import { conditionLine } from "./league";

export type CounterReplyKind = "accept" | "counter" | "decline";

export interface CounterDraft {
  reply: CounterReplyKind;
  /** The DM to send, as Kyle. */
  message: string;
  /** Their counter's version the draft judged (the best of theirs for Kyle), graded. */
  theirs?: CounterVersion;
  /** The Hawks' counter, for a counter. */
  ours?: CounterVersion;
  /** The trade the message proposes or accepts (Kyle's side first), for the ledger and the autopilot. */
  give: string[];
  get: string[];
  giveNames: string[];
  getNames: string[];
  /** Lines for Kyle's push: why this reply, the grades. */
  why: string[];
  /** The trade's legal holds only if the other team's mid-level is unused (`SalaryVerdict.condition`, audit D-16). */
  condition?: string;
}

/** An offer's pick key (`<year>|<round>|<from>`) as the Brainstorm's asset id. */
export const pickAssetId = (key: string) => `pick:${key}`;

/** A version of an offer as the Brainstorm's ids: players, then picks. */
const ids = (v: OfferVersion) => ({ give: [...v.give, ...v.givePicks.map(pickAssetId)], get: [...v.get, ...v.getPicks.map(pickAssetId)] });

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
const sameTrade = (a: { give: readonly string[]; get: readonly string[] }, b: { give: readonly string[]; get: readonly string[] }) => sameSet(a.give, b.give) && sameSet(a.get, b.get);

/** The first of a trade's names on the untouchable list, by the system's one matcher (`@fa/core`; audit H-17). */
export const untouchableIn = (names: readonly string[], list: readonly string[]): string | undefined => protectedAmong(names, list);

/** My gain a game: after salary when it is weighed, else the gross. */
export const gainOf = (v: Pick<CounterVersion, "mePerGame" | "mePerGameNet">) => v.mePerGameNet ?? v.mePerGame;

const sign = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`;
const tradeText = (giveNames: readonly string[], getNames: readonly string[]) => `${giveNames.join(" + ")} for ${getNames.join(" + ")}`;
const gradeLine = (label: string, v: CounterVersion) =>
  `${label}: ${tradeText(v.giveNames, v.getNames)}: ${sign(gainOf(v))}/g for you (${sign(v.mePerGameToday)}/g this season), ${sign(v.themPerGame)}/g for them; salary ${v.salary.verdict}${v.salary.note ? ` (${v.salary.note})` : ""}.`;

/** The message for an accept: the trade named, so a counter with several versions is never ambiguous. */
export function acceptMessage(v: Pick<CounterVersion, "giveNames" | "getNames">): string {
  return `Deal: ${tradeText(v.giveNames, v.getNames)}. Send it over and I'll accept.`;
}

/** The message for a counter of ours. */
export function counterMessage(v: Pick<CounterVersion, "giveNames" | "getNames">): string {
  return `Can't do that one. Would you do ${tradeText(v.giveNames, v.getNames)}?`;
}

export interface CounterInput {
  teamId: string;
  teamName: string;
  /** Their counter's versions (Kyle's side as `give`), as the offer reader read them. */
  theirs: readonly OfferVersion[];
  /** Kyle's offer they answered (its first version), when read. */
  pitched?: OfferVersion;
  /** Names or picks in their counter the reader could not match (never guessed): no accept while any is left. */
  unread?: readonly string[];
  /** Kyle's untouchable list (front-office.json and the autopilot's limits). */
  untouchable: readonly string[];
  /** The least gain a game to accept or counter with (the autopilot's `tradeValueFloor`; 0). */
  floor?: number;
}

/**
 * The reply to their counter. Undefined when nothing can be graded (the team or every player missing from the input):
 * the worker then pushes nothing to approve, and the DM read pushes their words as for any DM.
 */
export function draftCounterReply(input: BrainstormInput, c: CounterInput): CounterDraft | undefined {
  const floor = c.floor ?? 0;
  const why: string[] = [];
  const graded = c.theirs.map((v) => ({ v, g: gradeTrade(input, { teamId: c.teamId, ...ids(v) }) }));
  const read = graded.filter((x) => x.g.version).map((x) => ({ ...x, version: x.g.version! }));
  if (!read.length && !c.pitched) return undefined;
  const missing = [...new Set(graded.flatMap((x) => x.g.missing)), ...(c.unread ?? [])];
  if (missing.length) why.push(`Not read in their counter (never guessed): ${missing.join(", ")}.`);

  // Their versions, best for Kyle first; the untouchable and the illegal ones can never be accepted.
  const ranked = [...read].sort((a, b) => gainOf(b.version) - gainOf(a.version));
  const asksUntouchable = ranked.map((x) => untouchableIn(x.version.giveNames, c.untouchable)).find((n): n is string => !!n);
  const acceptable = ranked.filter((x) => !untouchableIn(x.version.giveNames, c.untouchable) && x.version.salary.verdict === "legal" && gainOf(x.version) >= floor);
  const best = ranked[0]?.version;
  if (best) why.push(gradeLine(ranked.length > 1 ? `Their best version for you` : "Their counter", best));

  // Acceptable as far as it was read, but not read whole: Kyle reads it himself (no draft; the DM push has their words).
  if (acceptable.length && missing.length) return undefined;
  if (acceptable.length) {
    const v = acceptable[0]!.version;
    why.unshift(`Accept: their counter is legal and gains you ${sign(gainOf(v))} a game by your weights (floor ${floor}).`);
    const condition = v.salary.condition;
    if (condition) why.splice(1, 0, conditionLine(condition));
    return { reply: "accept", message: acceptMessage(v), theirs: v, give: v.give, get: v.get, giveNames: v.giveNames, getNames: v.getNames, why, ...(condition ? { condition } : {}) };
  }

  // Our counter: the Brainstorm's versions for the Hawks player Kyle offered (else the first of ours they asked for).
  const focusId = c.pitched?.give[0] ?? c.theirs.find((v) => v.give.length)?.give[0];
  const counter = focusId ? inquiryCounters(input, { teamId: c.teamId, focusId }) : undefined;
  const pitched = c.pitched ? ids(c.pitched) : undefined;
  const options = [...(counter?.versions ?? []), ...(counter?.bestForYou ? [counter.bestForYou] : [])]
    .filter((v) => v.salary.verdict === "legal" && !v.withheld && gainOf(v) >= floor && !untouchableIn(v.giveNames, c.untouchable))
    .filter((v) => !(pitched && sameTrade(v, pitched)) && !read.some((x) => sameTrade(v, x.version)))
    .sort((a, b) => b.themPerGame - a.themPerGame || gainOf(b) - gainOf(a));
  const reason = asksUntouchable
    ? `It asks for ${asksUntouchable}, who is untouchable.`
    : best && best.salary.verdict === "illegal"
      ? `It fails the CBA's salary check${best.salary.note ? ` (${best.salary.note})` : ""}.`
      : best && gainOf(best) < floor
        ? `It costs you ${Math.abs(gainOf(best)).toFixed(2)} a game by your weights.`
        : best && best.salary.verdict !== "legal"
          ? `Its salary check is ${best.salary.verdict}${best.salary.note ? ` (${best.salary.note})` : ""}: not accepted without the commissioner.`
          : "Their counter could not be graded.";
  const ours = options[0];
  if (ours) {
    why.unshift(`Counter: ${reason[0]!.toLowerCase()}${reason.slice(1)}`);
    why.push(gradeLine(`Your counter (${ours.label === "best-for-you" ? "the best for you" : `the Brainstorm's ${ours.label}`})`, ours));
    const condition = ours.salary.condition;
    if (condition) why.splice(1, 0, conditionLine(condition));
    return { reply: "counter", message: counterMessage(ours), ...(best ? { theirs: best } : {}), ours, give: ours.give, get: ours.get, giveNames: ours.giveNames, getNames: ours.getNames, why, ...(condition ? { condition } : {}) };
  }
  why.unshift(`Decline: ${reason[0]!.toLowerCase()}${reason.slice(1)} No other version with ${c.teamName} gains you anything that you haven't offered.`);
  const message = asksUntouchable ? `${asksUntouchable} isn't available.` : best && best.salary.verdict === "illegal" ? "That one doesn't work under the cap for me." : c.pitched ? "That's more than I can do. My offer stands." : "That's more than I can do.";
  return { reply: "decline", message, ...(best ? { theirs: best } : {}), give: [], get: [], giveNames: [], getNames: [], why };
}
