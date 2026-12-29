/**
 * The strip on every page: how old the data is and whether an executor is around to carry out approved moves. Pure,
 * so the wording and the thresholds are tested without a database; `lib/data.ts` loads the rows.
 */
import { jobsAlive } from "@fa/db";
import { describeCloudCheck } from "./executor-state";
import { ago, when } from "./format";

export type Tone = "ok" | "warn" | "bad" | "none";

export interface Chip {
  key: string;
  leagueId: string | null;
  tone: Tone;
  text: string;
  /**
   * The longer explanation. The strip prints it under the chips when the chip is amber or red (audit U-02: a phone
   * has no hover, and the red chip's only instruction lived here); screen readers always get it.
   */
  title?: string;
}

export interface FreshnessInput {
  leagues: ReadonlyArray<{ id: string; name: string; platform: string; sport?: string }>;
  /** The latest roster read per league (Yahoo `roster-import`; Fantrax `fantrax-roster`). */
  rosterReads: ReadonlyMap<string, Date>;
  /** The latest plan per league (`plan`; `hawks-plan`). */
  plans: ReadonlyMap<string, Date>;
  /** A baseball league's newest GM desk read (`baseball-desk-read`), the job that reads it every morning. */
  deskReads?: ReadonlyMap<string, Date>;
  /** A baseball league's newest lineup run (`gwinnett-lineup`), written only in MLB's season. */
  lineupRuns?: ReadonlyMap<string, Date>;
  leases: ReadonlyArray<{ leagueId: string; holder: string; expiresAt: Date; lastPassAt: Date | null }>;
  cloud?: { lastCheck: string | null; lastCheckedAt: Date | null };
  /** When the jobs' dispatcher last finished a pass (`@fa/db` `newestDispatchBeat`); absent or null: no chip. */
  jobsBeat?: Date | null;
  /** The leagues paused as a whole on their settings page (the offseason switch), with when each was paused. */
  paused?: ReadonlyMap<string, Date>;
  now: Date;
}

/** The PC loop runs a pass every 5 minutes: two missed passes is "late", six hours is "not running". */
const PASS_LATE_MS = 12 * 60_000;
const PASS_GONE_MS = 6 * 3_600_000;
const ROSTER_OLD_MS = 24 * 3_600_000;
/** The worker's freshness gate holds a Yahoo league's plans on a roster read older than this (audit BUG-083). */
const ROSTER_HOLDS_MS = 36 * 3_600_000;
const PLAN_OLD_MS = 36 * 3_600_000;
/** A Yahoo league plans at each T-90, the Sunday plan and the waiver evening: four days without one is late, eight is stopped. */
const NFL_PLAN_LATE_MS = 4 * 86_400_000;
const NFL_PLAN_GONE_MS = 8 * 86_400_000;

/** The desk reads each morning and the lineup run each game day: a day and a half without one is late. */
const BASEBALL_READ_OLD_MS = 36 * 3_600_000;
/** A lineup run older than this is last season's (or spring's): the offseason has no lineup chip at all. */
const LINEUP_SEASON_MS = 7 * 86_400_000;

/**
 * A baseball league's chips (audit B-33): it has no plan kind, so until Dec 17 2026 it showed an amber "no plan yet"
 * for ever. Its freshness is what its jobs really write: the morning desk read and, in season, the lineup run. With
 * neither on record there is no chip, never a warning about a plan that no job makes.
 */
export function baseballChips(l: { id: string; name: string }, desk: Date | undefined, lineup: Date | undefined, now: Date): Chip[] {
  const chips: Chip[] = [];
  if (desk) {
    const old = now.getTime() - desk.getTime() > BASEBALL_READ_OLD_MS;
    chips.push({ key: `desk:${l.id}`, leagueId: l.id, tone: old ? "warn" : "ok", text: `${l.name} desk read ${when(desk, now)}${old ? ` (${ago(desk, now)})` : ""}`, title: old ? "The GM desk reads FODS every morning and has not for over a day: check the notices on the to-do and Trigger.dev's runs." : undefined });
  }
  if (lineup && now.getTime() - lineup.getTime() <= LINEUP_SEASON_MS) {
    const old = now.getTime() - lineup.getTime() > BASEBALL_READ_OLD_MS;
    chips.push({ key: `lineup:${l.id}`, leagueId: l.id, tone: old ? "warn" : "ok", text: `${l.name} lineup run ${when(lineup, now)}${old ? ` (${ago(lineup, now)})` : ""}`, title: old ? "No lineup run for over a day in the season: check the notices on the to-do and Trigger.dev's runs." : undefined });
  }
  return chips;
}

function who(holder: string): string {
  return holder.startsWith("pc:") ? "your PC" : holder.startsWith("cloud:") ? "the cloud browser" : holder;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The executor for a Yahoo league, from its lease row. */
export function executorChip(leagueId: string, lease: FreshnessInput["leases"][number] | undefined, now: Date): Chip {
  if (!lease) return { key: `exec:${leagueId}`, leagueId, tone: "warn", text: "No executor has run yet", title: "Approved moves wait until your PC loop or the cloud browser runs a pass." };
  if (lease.expiresAt.getTime() > now.getTime()) return { key: `exec:${leagueId}`, leagueId, tone: "ok", text: `${cap(who(lease.holder))} is working now`, title: `Executor lease held by ${lease.holder} until ${when(lease.expiresAt, now)}.` };
  if (!lease.lastPassAt) return { key: `exec:${leagueId}`, leagueId, tone: "none", text: `Last executor: ${who(lease.holder)}`, title: "Its last pass time is recorded once the PC has the Oct 22 update." };
  const age = now.getTime() - lease.lastPassAt.getTime();
  const tone: Tone = age <= PASS_LATE_MS ? "ok" : age <= PASS_GONE_MS ? "warn" : "bad";
  const text = tone === "ok" ? `${cap(who(lease.holder))} online · pass ${ago(lease.lastPassAt, now)}` : `${cap(who(lease.holder))} last seen ${ago(lease.lastPassAt, now)}`;
  const title = tone === "ok" ? "Approved moves run within about 5 minutes." : "Approved moves wait until the PC loop runs again (or the cloud browser is switched on).";
  return { key: `exec:${leagueId}`, leagueId, tone, text, title };
}

/**
 * The scheduled jobs themselves (audit R-03): the dispatcher on Trigger.dev leaves a heartbeat every 15 minutes, and
 * this page runs on Vercel, so it can say what the jobs cannot say about themselves. Nothing while they are on time or
 * before the first heartbeat exists; amber after 45 minutes, red after an hour. First in the strip.
 */
export function jobsChip(lastBeat: Date | null | undefined, now: Date): Chip | undefined {
  const alive = jobsAlive(lastBeat, now);
  if (alive.state === "unknown" || alive.state === "ok") return undefined;
  const since = `${when(alive.lastBeat, now)} (${ago(alive.lastBeat, now)})`;
  return alive.state === "stopped"
    ? { key: "jobs", leagueId: null, tone: "bad", text: `The jobs have not run since ${since}`, title: `The scheduled jobs on Trigger.dev last ran ${since}: no plans, lineup asks, lineup saves or alerts are going out, and silence does not mean nothing is due. Check your lineups yourself until this clears.` }
    : { key: "jobs", leagueId: null, tone: "warn", text: `The jobs are late: last ran ${since}`, title: "The scheduled jobs run every 15 minutes; this turns red after an hour without one." };
}

export function describeFreshness(input: FreshnessInput): Chip[] {
  const { now } = input;
  const chips: Chip[] = [];
  const jobs = jobsChip(input.jobsBeat, now);
  if (jobs) chips.push(jobs);
  for (const l of input.leagues) {
    const read = input.rosterReads.get(l.id);
    const plan = input.plans.get(l.id);
    // A league paused as a whole reads nothing and plans nothing on purpose (audit BUG-033): one grey chip in place of
    // its red ones, so a red chip still means something is wrong.
    const pausedSince = input.paused?.get(l.id);
    if (pausedSince) {
      const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" }).format(pausedSince);
      chips.push({ key: `paused:${l.id}`, leagueId: l.id, tone: "none", text: `${l.name} paused since ${day}`, title: "Paused as a whole on its settings page: nothing is booked, read or alerted for it until you Unpause there." });
      continue;
    }
    if (l.sport === "mlb") {
      chips.push(...baseballChips(l, input.deskReads?.get(l.id), input.lineupRuns?.get(l.id), now));
    } else if (l.platform === "yahoo") {
      chips.push(executorChip(l.id, input.leases.find((x) => x.leagueId === l.id), now));
      if (read) {
        // The age in the text, not only on hover, and red once the plans hold on it (audit BUG-083: an 8-day-old read
        // looked the same amber as a 25-hour-old one).
        const age = now.getTime() - read.getTime();
        const tone: Tone = age > ROSTER_HOLDS_MS ? "bad" : age > ROSTER_OLD_MS ? "warn" : "ok";
        const title = tone === "bad" ? `Last read from Yahoo ${ago(read, now)}: plans hold until Yahoo is read again. Start the PC loop or the cloud browser.` : `Last read from Yahoo ${ago(read, now)}.`;
        chips.push({ key: `read:${l.id}`, leagueId: l.id, tone, text: `${l.name} rosters ${when(read, now)}${tone === "ok" ? "" : ` (${ago(read, now)})`}`, title });
      } else {
        chips.push({ key: `read:${l.id}`, leagueId: l.id, tone: "warn", text: `${l.name}: rosters never read`, title: "Run read --week N on the PC once." });
      }
      // The plan's age too, so a stopped planner shows while the PC keeps reading.
      if (plan) {
        const age = now.getTime() - plan.getTime();
        const tone: Tone = age > NFL_PLAN_GONE_MS ? "bad" : age > NFL_PLAN_LATE_MS ? "warn" : "ok";
        chips.push({ key: `plan:${l.id}`, leagueId: l.id, tone, text: `${l.name} plan ${when(plan, now)}${tone === "ok" ? "" : ` (${ago(plan, now)})`}`, title: tone === "ok" ? undefined : "No plan run for days: check the watchdog's notices on the to-do and Trigger.dev's runs." });
      }
    } else {
      chips.push(plan
        ? { key: `plan:${l.id}`, leagueId: l.id, tone: now.getTime() - plan.getTime() > PLAN_OLD_MS ? "warn" : "ok", text: `${l.name} plan ${when(plan, now)}`, title: read ? `Roster last read from ${l.platform} ${ago(read, now)}.` : undefined }
        : { key: `plan:${l.id}`, leagueId: l.id, tone: "warn", text: `${l.name}: no plan yet`, title: l.platform === "fantrax" ? "The daily plan needs the Fantrax cookie and the Browserless token (SETUP §8)." : undefined });
    }
  }
  if (input.cloud) {
    const c = describeCloudCheck(input.cloud.lastCheck);
    chips.push({ key: "cloud", leagueId: null, tone: c.tone, text: `Cloud browser: ${c.label.split(":")[0]}`, title: [c.label, input.cloud.lastCheckedAt ? `checked ${ago(input.cloud.lastCheckedAt, now)}` : undefined, c.todo].filter(Boolean).join(". ") });
  }
  return chips;
}
