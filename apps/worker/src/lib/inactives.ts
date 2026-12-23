/**
 * The inactives check (audit D-01, Dec 22 2026). NFL teams name their inactives about 90 minutes before kickoff, and
 * the T-90 run's last look at a player is the roster read 15 minutes before it. A Questionable starter keeps most of
 * his projection and stays in, so a starter made inactive after the T-90 scored 0 with nothing said.
 *
 * When the T-90 run's plan starts a Questionable player in the slot it checks, Kyle hears who and who would replace
 * him, and, where the cloud browser may read Yahoo, one more roster read and plan run are booked before the kickoff:
 * that run is a late check like the T-90 (it alerts only on a new move), so it rings only when the read shows him out.
 * Without the cloud read a second plan would stand on the same roster read, so none is booked and the push says to
 * check him by hand.
 *
 * Pure: the run (trigger/plan-and-alert.ts) sends and books what this returns.
 */
import { type QuestionableStarter, describeQuestionable } from "@fa/planner";
import { CLOUD_READ_LEAD_MINUTES } from "./bookings";

/** How long before the kickoff the follow-up plan runs: after the inactives are out, before the 30-minute lock check. */
export const INACTIVES_CHECK_MINUTES = 50;
/** The follow-up is booked only when it is at least this far ahead (its read needs to run first). */
const MIN_LEAD_MS = 60_000;

const T90 = "T-90 ";
const INACTIVES = "Inactives check ";

/** A run that alerts only on something new: the T-90 and the inactives check after it. */
export function isLateCheck(reason: string): boolean {
  return reason.startsWith("T-90") || reason.startsWith(INACTIVES);
}

export interface InactivesFollowUp {
  players: QuestionableStarter[];
  push: { title: string; body: string };
  /** The follow-up plan run and the roster read before it; absent when the cloud may not read or the time is too short. */
  plan?: { at: Date; reason: string; idempotencyKey: string };
  read?: { at: Date; reason: string; idempotencyKey: string };
}

const clock = (d: Date, tz: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);

/**
 * What a T-90 run does about the Questionable starters of the slot it checks. Undefined for any other run, a run with
 * no kickoff, or a slot with no Questionable starter of mine.
 */
export function inactivesFollowUp(input: {
  reason: string;
  lockAt?: string;
  now: Date;
  tz: string;
  leagueId: string;
  questionable: readonly QuestionableStarter[];
  /** Whether the cloud browser may read Yahoo (YAHOO_CLOUD read or run). */
  cloudRead: boolean;
  /** Set when the follow-up could not be booked: the push then says no further read is coming. */
  bookingFailed?: boolean;
}): InactivesFollowUp | undefined {
  if (!input.reason.startsWith(T90) || !input.lockAt) return undefined;
  const lock = new Date(input.lockAt);
  if (Number.isNaN(lock.getTime()) || lock <= input.now) return undefined;
  // Only the starters of this kickoff slot: a later slot has its own T-90.
  const players = input.questionable.filter((q) => q.kickoff && new Date(q.kickoff).getTime() === lock.getTime());
  if (!players.length) return undefined;
  const games = input.reason.slice(T90.length);
  const at = new Date(lock.getTime() - INACTIVES_CHECK_MINUTES * 60_000);
  const readAt = new Date(Math.max(input.now.getTime(), at.getTime() - CLOUD_READ_LEAD_MINUTES * 60_000));
  const book = input.cloudRead && !input.bookingFailed && at.getTime() - input.now.getTime() >= MIN_LEAD_MS;
  const names = players.map((p) => p.name).join(", ");
  const next = book
    ? `Teams name their inactives about now. Yahoo is read again and the plan runs once more at ${clock(at, input.tz)}: if ${players.length > 1 ? "one of them" : "he"} is out by then, you get the swap to approve. The kickoff is ${clock(lock, input.tz)}.`
    : `Teams name their inactives about now, and no further read of Yahoo is booked before the ${clock(lock, input.tz)} kickoff${input.bookingFailed ? " (it could not be booked)" : input.cloudRead ? "" : " (the cloud browser is off)"}: check ${players.length > 1 ? "them" : "him"} on Yahoo yourself.`;
  return {
    players,
    push: { title: `${players.every((p) => p.tag === "D") ? "Doubtful" : players.some((p) => p.tag === "D") ? "Doubtful and Questionable" : "Questionable"} starter${players.length > 1 ? "s" : ""} before ${games}: ${names}`, body: `${describeQuestionable(players).join("\n")}\n\n${next}` },
    ...(book
      ? {
          plan: { at, reason: `${INACTIVES}${games}`, idempotencyKey: `${input.leagueId}|inactives-check|${lock.toISOString()}` },
          read: { at: readAt, reason: `Yahoo read before ${INACTIVES}${games}`, idempotencyKey: `${input.leagueId}|yahoo-read|${at.toISOString()}` },
        }
      : {}),
  };
}
