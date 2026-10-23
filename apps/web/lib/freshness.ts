/**
 * The strip on every page: how old the data is and whether an executor is around to carry out approved moves. Pure,
 * so the wording and the thresholds are tested without a database; `lib/data.ts` loads the rows.
 */
import { describeCloudCheck } from "./executor-state";
import { ago, when } from "./format";

export type Tone = "ok" | "warn" | "bad" | "none";

export interface Chip {
  key: string;
  leagueId: string | null;
  tone: Tone;
  text: string;
  /** The longer explanation, shown on hover and read by screen readers. */
  title?: string;
}

export interface FreshnessInput {
  leagues: ReadonlyArray<{ id: string; name: string; platform: string }>;
  /** The latest roster read per league (Yahoo `roster-import`; Fantrax `fantrax-roster`). */
  rosterReads: ReadonlyMap<string, Date>;
  /** The latest plan per league (`plan`; `hawks-plan`). */
  plans: ReadonlyMap<string, Date>;
  leases: ReadonlyArray<{ leagueId: string; holder: string; expiresAt: Date; lastPassAt: Date | null }>;
  cloud?: { lastCheck: string | null; lastCheckedAt: Date | null };
  now: Date;
}

/** The PC loop runs a pass every 5 minutes: two missed passes is "late", six hours is "not running". */
const PASS_LATE_MS = 12 * 60_000;
const PASS_GONE_MS = 6 * 3_600_000;
const ROSTER_OLD_MS = 24 * 3_600_000;
const PLAN_OLD_MS = 36 * 3_600_000;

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

export function describeFreshness(input: FreshnessInput): Chip[] {
  const { now } = input;
  const chips: Chip[] = [];
  for (const l of input.leagues) {
    const read = input.rosterReads.get(l.id);
    const plan = input.plans.get(l.id);
    if (l.platform === "yahoo") {
      chips.push(executorChip(l.id, input.leases.find((x) => x.leagueId === l.id), now));
      chips.push(read
        ? { key: `read:${l.id}`, leagueId: l.id, tone: now.getTime() - read.getTime() > ROSTER_OLD_MS ? "warn" : "ok", text: `${l.name} rosters ${when(read, now)}`, title: `Last read from Yahoo ${ago(read, now)}.` }
        : { key: `read:${l.id}`, leagueId: l.id, tone: "warn", text: `${l.name}: rosters never read`, title: "Run read --week N on the PC once." });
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
