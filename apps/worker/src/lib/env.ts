import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type PushChannels, ntfyOn, vapidKeysFrom } from "@fa/notify";

/**
 * The directory the repo files are read from at run time: `leagues/leagues.json`, the rulesets,
 * `fixtures/models/*.json` and the player crosswalk. Deployed on Trigger.dev they are copied next to
 * the bundle (trigger.config.ts → additionalFiles) and the container runs from that directory; in
 * `trigger dev` or a test the working directory may be apps/worker or the repo root. So: `FA_ROOT`
 * when set, else the nearest directory at or above the working directory that holds
 * `leagues/leagues.json`, else the working directory itself.
 */
export function findRepoRoot(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, "leagues", "leagues.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** A repo file by its repo-relative path (an absolute path is returned unchanged). */
export function repoFile(relative: string): string {
  return resolve(env.root(), relative);
}

/** Every secret comes from the hosting platform's encrypted environment, never from the repo or the database. */
function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

/** The NBA season (end year: 2027 = 2026-27) a moment falls in, by its Pacific date: from July on, the next one. */
export function nbaSeasonAt(now: Date): number {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" }).format(now).split("-").map(Number);
  return y! + (m! >= 7 ? 1 : 0);
}

/**
 * The MLB season (the year it is played) a moment falls in, by its Pacific date: from November on, the winter belongs
 * to the next season (a dynasty baseball league's offseason moves start after the World Series). Dec 8 2026 → 2027.
 */
export function mlbSeasonAt(now: Date): number {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" }).format(now).split("-").map(Number);
  return y! + (m! >= 11 ? 1 : 0);
}

/**
 * The NFL season (its start year: 2026 = 2026-27) a moment falls in, by its Pacific date: from March on (the NFL's league
 * year), that year's; January and February belong to the season that began the September before.
 */
export function nflSeasonAt(now: Date): number {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" }).format(now).split("-").map(Number);
  return y! - (m! < 3 ? 1 : 0);
}

/**
 * A whole number from the environment (audit BUG-226): `fallback` when the variable is unset or empty (`Number("")` is 0,
 * so an empty SEASON booked nothing and an empty YAHOO_TEAMS read no roster, silently); a throw naming the variable when
 * it is set to anything else but a whole number from `min` to `max`.
 */
function wholeNumber(name: string, fallback: () => number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback();
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Environment variable ${name} is "${raw}": expected a whole number from ${min} to ${max} (or unset)`);
  return n;
}

export const env = {
  /**
   * The NBA season the Hawks jobs plan (audit BUG-098): the date's season, so the window rolls in July by itself;
   * `NBA_SEASON` still overrides it (a re-run of a past season), and `nbaSeasonMismatch` says when it disagrees.
   */
  nbaSeason: (now: Date = new Date()): number => {
    const set = Number(process.env.NBA_SEASON);
    return Number.isInteger(set) && set > 2000 ? set : nbaSeasonAt(now);
  },
  /** When NBA_SEASON is set to another season than the date's: what to say (the Hawks run raises it). */
  nbaSeasonMismatch: (now: Date = new Date()): string | undefined => {
    const set = Number(process.env.NBA_SEASON);
    const dated = nbaSeasonAt(now);
    return Number.isInteger(set) && set > 2000 && set !== dated ? `NBA_SEASON is ${set} but today's date is in the ${dated} season (${dated - 1}-${String(dated).slice(2)}): the Hawks jobs plan ${set}. Remove NBA_SEASON on Trigger.dev (the date sets it) or set it to ${dated}.` : undefined;
  },
  databaseUrl: () => req("DATABASE_URL"),
  approvalSecret: () => req("APPROVAL_SECRET"),
  approvalBaseUrl: () => req("APPROVAL_BASE_URL"),
  ntfyServer: () => process.env.NTFY_SERVER ?? "https://ntfy.sh",
  /**
   * The ntfy topic: required only while ntfy is on. With it off (Nov 13 2026) every message still carries a topic field,
   * so a missing one is "" rather than a throw in every job that builds a push (audit BUG-103).
   */
  ntfyTopic: () => (ntfyOn(process.env) ? req("NTFY_TOPIC") : (process.env.NTFY_TOPIC ?? "")),
  slackBotToken: () => process.env.SLACK_BOT_TOKEN,
  slackChannel: () => process.env.SLACK_CHANNEL,
  /**
   * Where pushes go: the Slack DM when both Slack settings are set (docs/SETUP.md §5); ntfy only when NTFY_ON is set
   * (off since Nov 13 2026: its shared-IP quota refused every push). The app's phones join in `lib/push.ts`.
   */
  pushChannels: (): PushChannels => {
    const token = process.env.SLACK_BOT_TOKEN;
    const channel = process.env.SLACK_CHANNEL;
    return { ...(ntfyOn(process.env) ? { ntfyServer: process.env.NTFY_SERVER ?? "https://ntfy.sh" } : {}), ...(token && channel ? { slack: { token, channel } } : {}) };
  },
  /**
   * The app's web push keys (docs/NOTIFICATIONS-APP.md step 2), by the site's rule (`@fa/notify` `vapidKeysFrom`):
   * VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY when both are set, otherwise the pair derived from APPROVAL_SECRET (the same on
   * Vercel). The app channel joins every push once a phone has signed up. The subject is the site.
   */
  vapid: (): { publicKey: string; privateKey: string; subject: string } | undefined => vapidKeysFrom(process.env, "https://fantasy-autopilot-nine.vercel.app"),
  /** Kyle's own Slack user token for the league workspace, read scopes only (docs/SETUP.md §11; docs/SLACK-INTEL.md). */
  slackUserToken: () => process.env.SLACK_USER_TOKEN || undefined,
  /**
   * Kyle's user token for the baseball league's own workspace ("AAA"), from a second read-only app, "Baseball league
   * reader" (docs/SETUP.md §16; Kyle, Dec 9 2026). Never the Hawks' token: the read refuses a token of another workspace.
   */
  slackBaseballToken: () => process.env.SLACK_BASEBALL_USER_TOKEN || undefined,
  /** The send token (docs/SETUP.md §15): a second Slack app, chat:write + im:write + im:history only; pitches Kyle approved. */
  slackSendToken: () => process.env.SLACK_SEND_TOKEN || undefined,
  /**
   * The baseball workspace's send token (docs/SETUP.md §17; Kyle, Dec 11 2026, his card "Slack DM as you"): a third
   * Slack app in the AAA workspace, chat:write + im:write + im:history only; Gwinnett's trade pitches he approved.
   */
  slackBaseballSendToken: () => process.env.SLACK_BASEBALL_SEND_TOKEN || undefined,
  rawDir: () => process.env.DATA_RAW_DIR ?? "/tmp/fa-raw",
  /**
   * The NFL season the jobs plan: `SEASON` when set (docs/SETUP.md sets 2026), else the date's (`nflSeasonAt`); an empty
   * value is unset, never season 0 (audit BUG-226). A SEASON left at last year's is caught by the daily planner, which
   * finds no game ahead from August on (`noGameAheadError`).
   */
  season: (now: Date = new Date()): number => wholeNumber("SEASON", () => nflSeasonAt(now), 2000, 2100),
  timezone: () => process.env.TZ_LOCAL ?? "America/Los_Angeles",
  root: () => process.env.FA_ROOT ?? findRepoRoot(process.cwd()) ?? process.cwd(),
  leaguesFile: () => process.env.LEAGUES_FILE ?? repoFile("leagues/leagues.json"),
  /** The cloud browser (docs/SETUP.md §9): Browserless's region endpoint and Kyle's token there. */
  browserlessUrl: () => process.env.BROWSERLESS_URL ?? "wss://production-sfo.browserless.io",
  browserlessToken: () => req("BROWSERLESS_TOKEN"),
  /** Optional: the user agent the Fantrax browser presents (Kyle's Chrome's, from chrome://version; not a secret). */
  fantraxUserAgent: () => process.env.FANTRAX_USER_AGENT || undefined,
  /** Teams in the Yahoo league, imported 1..N: 12 when unset or empty, never 0 (audit BUG-226). */
  yahooTeams: (): number => wholeNumber("YAHOO_TEAMS", () => 12, 1, 32),
};
