import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type PushChannels, ntfyOn } from "@fa/notify";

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
   * The app's web push keys (docs/NOTIFICATIONS-APP.md step 2; made once with `pnpm vapid:keys` on Kyle's PC, the same
   * pair on Vercel): undefined until both are set, and then the app channel joins every push. The subject is the site.
   */
  vapid: (): { publicKey: string; privateKey: string; subject: string } | undefined => {
    const publicKey = process.env.VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    if (!publicKey || !privateKey) return undefined;
    return { publicKey, privateKey, subject: process.env.VAPID_SUBJECT || process.env.APPROVAL_BASE_URL || "https://fantasy-autopilot-nine.vercel.app" };
  },
  /** Kyle's own Slack user token for the league workspace, read scopes only (docs/SETUP.md §11; docs/SLACK-INTEL.md). */
  slackUserToken: () => process.env.SLACK_USER_TOKEN || undefined,
  rawDir: () => process.env.DATA_RAW_DIR ?? "/tmp/fa-raw",
  season: () => Number(process.env.SEASON ?? "2026"),
  timezone: () => process.env.TZ_LOCAL ?? "America/Los_Angeles",
  root: () => process.env.FA_ROOT ?? findRepoRoot(process.cwd()) ?? process.cwd(),
  leaguesFile: () => process.env.LEAGUES_FILE ?? repoFile("leagues/leagues.json"),
  /** The cloud browser (docs/SETUP.md §9): Browserless's region endpoint and Kyle's token there. */
  browserlessUrl: () => process.env.BROWSERLESS_URL ?? "wss://production-sfo.browserless.io",
  browserlessToken: () => req("BROWSERLESS_TOKEN"),
  /** Optional: the user agent the Fantrax browser presents (Kyle's Chrome's, from chrome://version; not a secret). */
  fantraxUserAgent: () => process.env.FANTRAX_USER_AGENT || undefined,
  /** Teams in the Yahoo league, imported 1..N. */
  yahooTeams: () => Number(process.env.YAHOO_TEAMS ?? "12"),
};
