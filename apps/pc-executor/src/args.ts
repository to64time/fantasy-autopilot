/**
 * The PC executor's command-line values, checked before anything opens (audit R-25). They are typed by hand or pasted
 * from a session's one-liner, so a typo must stop the command with a plain message: `--week abc` used to become
 * `?week=NaN` (Yahoo then shows its own week) saved under period `2026-wNaN` as the newest import, and `--loop abc`
 * ran once and exited, which on a game day looks like a loop that stopped.
 */
import { SetupError } from "./loop";

export interface RawExecutorArgs {
  week?: string;
  loop?: string;
  season?: string;
  teams?: string;
  "reimport-hours"?: string;
  "wake-seconds"?: string;
}

export interface ExecutorArgs {
  /** 1-18, when given. */
  week?: number;
  /** Seconds between passes; 0 or absent runs once. */
  loop: number;
  season: number;
  /** How many teams the league has (pages 1..teams are read). */
  teams: number;
  /** Hours after which the loop reads the rosters again; 0 turns it off. */
  reimportHours: number;
  /** Seconds between checks for a new Approve; 0 turns it off. */
  wakeSeconds: number;
}

/** A whole number written in plain digits within [min, max], or a SetupError that names the flag and the value. */
function whole(flag: string, raw: string, min: number, max: number): number {
  const v = raw.trim();
  const n = /^\d+$/.test(v) ? Number(v) : Number.NaN;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new SetupError(`--${flag} must be a whole number from ${min} to ${max}, got "${raw}"`);
  return n;
}

export function parseExecutorArgs(command: string, raw: RawExecutorArgs): ExecutorArgs {
  const week = raw.week === undefined ? undefined : whole("week", raw.week, 1, 18);
  if (command === "read" && week === undefined) throw new SetupError("--week is required for read");
  return {
    week,
    // A day at most between passes; `--loop 0` is the same as no loop.
    loop: raw.loop === undefined ? 0 : whole("loop", raw.loop, 0, 86_400),
    season: whole("season", raw.season ?? "", 2020, 2100),
    teams: whole("teams", raw.teams ?? "", 2, 20),
    reimportHours: whole("reimport-hours", raw["reimport-hours"] ?? "", 0, 168),
    wakeSeconds: whole("wake-seconds", raw["wake-seconds"] ?? "", 0, 3_600),
  };
}
