/**
 * Waiver timing and the pickup alert. HypeSeason's waivers are a 2-day rolling list (ruleset): a
 * dropped player clears two days later, and players who were rostered at kickoff sit on waivers
 * after their game. Yahoo runs claims overnight, so the useful alert is the evening before they
 * process: "these are the pickups the plan wants; file the claims tonight". The alert day and time
 * are league configuration (leagues.json → waivers.alert), not something the code assumes.
 */
import type { ActionType } from "@fa/core";
import type { Plan } from "./index";

export const PICKUP_TYPES: ReadonlySet<ActionType> = new Set(["add", "add_drop", "waiver_claim"]);

export interface WaiverAlertSpec {
  /** Three-letter weekday ("Tue") in the league's local time zone. */
  day: "Sun" | "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat";
  /** "HH:MM" local. */
  time: string;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function localParts(d: Date, tz: string): { date: string; weekday: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, weekday: get("weekday"), hour: Number(get("hour")), minute: Number(get("minute")) };
}

/** The instant at which `time` local reads on calendar day `date` in `tz` (DST-safe through Intl). */
export function localInstant(date: string, time: string, tz: string): Date {
  const [h, m] = time.split(":").map(Number) as [number, number];
  let guess = new Date(`${date}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`);
  for (let i = 0; i < 3; i++) {
    const lp = localParts(guess, tz);
    const diffMin = (h - lp.hour) * 60 + (m - lp.minute) + (lp.date < date ? 1440 : lp.date > date ? -1440 : 0);
    if (!diffMin) break;
    guess = new Date(guess.getTime() + diffMin * 60_000);
  }
  return guess;
}

/** The next waiver alert at or after `now`, in the league's time zone. */
export function nextWaiverAlert(now: Date, spec: WaiverAlertSpec, tz: string): Date {
  const today = localParts(now, tz);
  const want = DAYS.indexOf(spec.day);
  const have = DAYS.indexOf(today.weekday as (typeof DAYS)[number]);
  for (let ahead = 0; ahead < 8; ahead++) {
    if ((have + ahead) % 7 !== want) continue;
    const day = new Date(localInstant(today.date, "12:00", tz).getTime() + ahead * 86_400_000);
    const at = localInstant(localParts(day, tz).date, spec.time, tz);
    if (at.getTime() >= now.getTime()) return at;
  }
  throw new Error("no waiver alert within a week");
}

export function pickupIntents(plan: Plan): Plan["intents"] {
  return plan.intents.filter((i) => PICKUP_TYPES.has(i.type));
}

/** The alert text for the waiver run: the plan's pickups, with the roster's priority and the clear rule. */
export function describePickups(plan: Plan, ctx: { waiverPriority?: number; clearDays?: number } = {}): string {
  const picks = pickupIntents(plan);
  const lines: string[] = [];
  if (!picks.length) lines.push("No pickups recommended this week.");
  for (const p of picks) lines.push(`• ${p.summary}`);
  const tail: string[] = [];
  if (ctx.waiverPriority !== undefined) tail.push(`waiver priority ${ordinal(ctx.waiverPriority)}`);
  if (ctx.clearDays !== undefined) tail.push(`dropped players clear after ${ctx.clearDays} day${ctx.clearDays === 1 ? "" : "s"}`);
  if (tail.length) lines.push(`(${tail.join("; ")})`);
  lines.push("A pickup for the rest of the season becomes a claim when the player is on waivers; a free agent is added at once. A K/DEF swap for this week only is made with free agents: one whose player is on waivers fails without posting.");
  return lines.join("\n");
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}
