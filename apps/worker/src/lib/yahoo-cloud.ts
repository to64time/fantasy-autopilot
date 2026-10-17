/**
 * One cloud-browser pass on Yahoo, used by the `yahoo-cloud` job (trigger/yahoo-cloud.ts) and its tests:
 *   probe  load my team page once and record whether the session is still signed in (no lease, nothing written to Yahoo);
 *   read   import every roster (`readPass`, under the executor lease);
 *   run    the approved moves (`runPass`: re-import when stale, run, re-read after a confirmed move).
 * The same ledger, ladder, guardrails and re-read as the PC (the passes are shared). A sign-in page stops it: the
 * session is marked, Kyle gets a push, and no cloud pass touches Yahoo again until he exports a fresh session from his
 * PC. Nothing here ever types a password or answers a CAPTCHA or 2FA prompt.
 */
import { type Db, leagues, loadBrowserSession, recordSessionCheck, saveRefreshedSession } from "@fa/db";
import { type PassContext, type PassResult, TabYahooBrowser, looksLikeLogin, openSession, planWeek, readPass, runPass, sealSession, teamPageUrl } from "@fa/connector-yahoo";
import type { PlayerIndex } from "@fa/players";
import type { Ruleset } from "@fa/rules";
import { eq } from "drizzle-orm";
import { CloudSession, type CloudMode, type RemoteBrowser, cloudPermits } from "./cloud-browser";

export interface CloudPassInput {
  db: Db;
  leagueId: string;
  mode: "probe" | "read" | "run";
  week?: number;
  /** YAHOO_CLOUD. */
  setting: CloudMode;
  /** YAHOO_SESSION_KEY, the same as on Kyle's PC. */
  sessionKey: string | undefined;
  /** Opens a browser at Browserless. */
  connect: () => Promise<RemoteBrowser>;
  /** "cloud:<run id>". */
  holder: string;
  season: number;
  ruleset: Ruleset;
  index: PlayerIndex;
  teams: number[];
  /** A push to Kyle's phone. */
  notify: (title: string, body: string) => Promise<void>;
  log: (line: string) => void;
  error: (line: string) => void;
  politeDelayMs?: number;
}

export type CloudPassResult =
  | { outcome: "skipped"; reason: string }
  | { outcome: "signed-in" | "login-required"; connections: number; pass?: PassResult };

export const SIGN_IN_AGAIN =
  "Yahoo asked for a sign-in, so the cloud browser has stopped. On your PC run `pnpm --filter @fa/pc-executor start login`, sign in, then `pnpm --filter @fa/pc-executor start export-session`. Until then the PC executor still works.";

export async function cloudPass(input: CloudPassInput): Promise<CloudPassResult> {
  const { db } = input;
  if (!cloudPermits(input.setting, input.mode)) return { outcome: "skipped", reason: `YAHOO_CLOUD is ${input.setting}; a ${input.mode} pass is not allowed` };
  const [league] = await db.select().from(leagues).where(eq(leagues.id, input.leagueId));
  if (!league || league.platform !== "yahoo" || !league.platformLeagueId || !league.platformTeamId) return { outcome: "skipped", reason: `${input.leagueId} is not a Yahoo league in the database` };
  const stored = await loadBrowserSession(db, "yahoo");
  if (!stored) return { outcome: "skipped", reason: "no Yahoo session exported yet: run export-session on the PC" };
  // A fresh export from the PC clears the mark (saveExportedSession), so no clock is compared here.
  if (stored.lastCheck === "login-page") {
    return { outcome: "skipped", reason: `Yahoo asked for a sign-in at ${stored.lastCheckedAt?.toISOString() ?? "an earlier pass"}; waiting for a fresh export-session from the PC` };
  }
  let state;
  try {
    state = openSession(stored.sealed, input.sessionKey);
  } catch (e) {
    const reason = `the stored Yahoo session does not open (${(e as Error).message}); YAHOO_SESSION_KEY on Trigger.dev must match the PC's`;
    await input.notify("Cloud browser: session does not open", reason);
    return { outcome: "skipped", reason };
  }

  const ref = { leagueId: league.platformLeagueId, team: Number(league.platformTeamId) };
  const session = new CloudSession(input.connect, state, stored.userAgent ?? undefined);
  const browser = new TabYahooBrowser((purpose) => session.tab(purpose), input.politeDelayMs);
  let signedIn = true;
  let pass: PassResult | undefined;
  try {
    if (input.mode === "probe") {
      const page = await browser.get(teamPageUrl(ref, ref.team));
      signedIn = !looksLikeLogin(page);
      input.log(`probe: ${signedIn ? "signed in" : "Yahoo shows a sign-in page"} (${page.status} ${page.finalUrl})`);
    } else {
      const ctx: PassContext = { db, browser, leagueId: input.leagueId, ref, season: input.season, ruleset: input.ruleset, index: input.index, teams: input.teams, holder: input.holder, actor: "executor:yahoo-cloud", log: input.log, error: input.error };
      if (input.mode === "read") {
        const week = input.week ?? (await planWeek(db, input.leagueId, input.season));
        if (!week) return { outcome: "skipped", reason: "no week given and no plan recorded yet" };
        pass = await readPass(ctx, week);
      } else {
        pass = await runPass(ctx, { week: input.week, reimportHours: 6 });
      }
      signedIn = pass.outcome !== "login-required";
    }
  } finally {
    const latest = await session.close();
    // Yahoo refreshes its cookies as pages load: keep the newest, unless they are the ones it just refused.
    if (signedIn && session.connections > 0) await saveRefreshedSession(db, { platform: "yahoo", sealed: sealSession(latest, input.sessionKey), savedBy: input.holder });
  }
  if (session.connections > 0) await recordSessionCheck(db, "yahoo", signedIn ? "signed-in" : "login-page");
  if (!signedIn) await input.notify("Yahoo wants you to sign in again", SIGN_IN_AGAIN);
  return { outcome: signedIn ? "signed-in" : "login-required", connections: session.connections, pass };
}
