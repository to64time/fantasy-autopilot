/**
 * An executor pass's time budget (audit R-15, Dec 17 2026). A pass runs its sections one after another inside one run
 * with a hard limit (`maxDuration`, 300 s): the Hawks' lineup, up to four FODS sessions, two Slack send loops, the
 * baseball starts. On a full morning the sum could pass the limit, and the platform then killed the run wherever it
 * stood. The kill is safe for the row in flight (the next pass reads the platform before it writes), but it is better
 * not to start what cannot finish: a section, and each row inside one, starts only when the time left covers it.
 * What is not started stays `submitted` for the next pass. Nothing in flight is ever cut short by this.
 */
export interface PassBudget {
  /** Milliseconds left before the limit. */
  left(): number;
  /** Whether `roomMs` is still left: false means "do not start this now". */
  canStart(roomMs: number): boolean;
  /** What was not started for want of time, by name, in order (each name once). */
  readonly leftOver: string[];
  /** `canStart`, and when not: the name noted in `leftOver`. */
  start(name: string, roomMs: number): boolean;
}

/** The pass's limit, as trigger.config.ts sets it for every task without its own. */
export const PASS_LIMIT_MS = 300_000;
/** Room one FODS row needs to start: the session (a sign-in at worst), the form, the post and the re-read. */
export const FODS_ROW_ROOM_MS = 75_000;
/** Room a Slack send loop needs to start (one send and its re-read take seconds). */
export const SLACK_SEND_ROOM_MS = 20_000;
/** The note on a row a pass did not start for want of time. */
export const LEFT_FOR_NEXT_PASS = "left for the next pass: this one is near its time limit";

export function passBudget(limitMs: number = PASS_LIMIT_MS, now: () => number = Date.now): PassBudget {
  const began = now();
  const leftOver: string[] = [];
  const left = () => limitMs - (now() - began);
  const canStart = (roomMs: number) => left() >= roomMs;
  return {
    left,
    canStart,
    leftOver,
    start(name, roomMs) {
      if (canStart(roomMs)) return true;
      if (!leftOver.includes(name)) leftOver.push(name);
      return false;
    },
  };
}
