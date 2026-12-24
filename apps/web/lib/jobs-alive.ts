/**
 * The site's own check that the jobs are alive (audit R-03, Dec 22 2026): Vercel calls `/api/cron/jobs-alive` a few
 * times a day (apps/web/vercel.json; the Hobby plan allows each cron once a day, at some minute of its hour), and when
 * the dispatcher's heartbeat is over an hour old the site opens one notice on the to-do and rings the phones signed up
 * to the app. It is the one alert that does not need Trigger.dev. Pure here; the route does the reading and sending.
 */
import { timingSafeEqual } from "node:crypto";
import { type JobsAlive, jobsAlive } from "@fa/db";

const PT = "America/Los_Angeles";
const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: PT }).format(d);
const clock = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: PT, weekday: "short", hour: "numeric", minute: "2-digit" }).format(d);

/**
 * Vercel sends `Authorization: Bearer <CRON_SECRET>` with a cron's request when that variable is set on the project.
 * Without it set the route answers nobody: the path is public (no session cookie on a cron), so it is never open.
 */
export function cronAllowed(authorization: string | null | undefined, secret: string | undefined): boolean {
  if (!secret || !authorization) return false;
  const want = Buffer.from(`Bearer ${secret}`);
  const got = Buffer.from(authorization);
  return want.length === got.length && timingSafeEqual(want, got);
}

export interface JobsAlert {
  title: string;
  body: string;
  /** The exception's message: it carries the Pacific day, so one notice and one push a day while it lasts. */
  message: string;
}

/** What to tell Kyle, or nothing while the jobs run (or before any heartbeat exists). */
export function jobsAlert(lastBeat: Date | null, now: Date): { alive: JobsAlive; alert?: JobsAlert } {
  const alive = jobsAlive(lastBeat, now);
  if (alive.state !== "stopped") return { alive };
  const hours = Math.max(1, Math.round(alive.ageMs / 3_600_000));
  return {
    alive,
    alert: {
      title: "The jobs have stopped",
      body: `No scheduled job has run since ${clock(alive.lastBeat)} PT (about ${hours} hour${hours === 1 ? "" : "s"}). No plans, lineup asks, lineup saves or alerts are going out, so silence does not mean nothing is due. Check your lineups yourself. This check runs on the site, not on Trigger.dev.`,
      message: `The scheduled jobs stopped: none has run since ${clock(alive.lastBeat)} PT (checked ${day(now)}).`,
    },
  };
}
