/**
 * One cloud-browser pass on Yahoo, used by the `yahoo-cloud` job (trigger/yahoo-cloud.ts) and its tests:
 *   probe  load my team page once and record whether the session still shows it (no lease, nothing written to Yahoo);
 *   read   import every roster (`readPass`, under the executor lease);
 *   run    the approved moves (`runPass`: re-import when stale, run, re-read after a confirmed move).
 * The same ledger, ladder, guardrails and re-read as the PC (the passes are shared). What a pass finds is recorded on the
 * session row (`SessionCheck`), and Kyle gets one push when it changes for the worse, not one per pass:
 *   - a sign-in page stops cloud passes until he exports a fresh session from his PC. It does NOT open the league's
 *     login-challenge exception: the PC's own session may be fine, and that exception would stop the PC and the alerts;
 *   - a failed pass (a page Yahoo would not show, anything unexpected), an unreadable session or an unreachable
 *     Browserless is recorded and pushed once; the dispatcher waits before trying again.
 * Nothing here ever types a password or answers a CAPTCHA or 2FA prompt.
 */
import { type Db, type SessionCheck, leagues, loadBrowserSession, recordSessionCheck, saveRefreshedSession } from "@fa/db";
import { type PassContext, type PassResult, PageUnavailableError, ProviderUnavailableError, TabYahooBrowser, type YahooBrowser, isSignInPage, openSession, planWeek, readPass, runPass, sealSession, teamPageUrl } from "@fa/connector-yahoo";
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
  | { outcome: SessionCheck | "busy"; connections: number; pass?: PassResult; detail?: string };

/**
 * The cloud's page loads: a load that fails or a status >= 400 is a PageUnavailableError, so a move whose page Yahoo
 * would not show from Browserless stops the pass before it posts and stays approved for the PC. Saves pass through.
 */
function cloudPages(browser: TabYahooBrowser): YahooBrowser {
  return {
    get: async (url) => {
      let page;
      try {
        page = await browser.get(url);
      } catch (e) {
        if (e instanceof ProviderUnavailableError) throw e;
        throw new PageUnavailableError(`${url}: ${(e as Error).message}`);
      }
      if (page.status >= 400) throw new PageUnavailableError(`Yahoo returned ${page.status} for ${url}`);
      return page;
    },
    post: (url, body) => browser.post(url, body),
  };
}

export const SIGN_IN_AGAIN =
  "Yahoo asked the cloud browser to sign in, so cloud passes have stopped. Your PC executor and the alerts are not affected. To restart the cloud: on your PC stop a running `run --loop` (Ctrl+C), run `pnpm --filter @fa/pc-executor start export-session` (run `login` first if it says you are signed out), then start the loop again.";

/** The push for a check that got worse; none for signed-in. */
const PUSH: Record<Exclude<SessionCheck, "signed-in">, string> = {
  "login-page": "Yahoo wants the cloud browser to sign in again",
  "page-error": "Cloud browser: a pass failed",
  "bad-key": "Cloud browser: the Yahoo session does not open",
  "browser-unavailable": "Cloud browser: Browserless is unavailable",
};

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

  /** Record what this pass found (unless a newer export replaced the session meanwhile) and push once when it got worse. */
  const record = async (check: SessionCheck, body: string): Promise<void> => {
    const written = await recordSessionCheck(db, { platform: "yahoo", check, exportedAt: stored.exportedAt });
    if (!written) {
      input.log("a newer export-session replaced the session during this pass; its result is not recorded");
      return;
    }
    if (check !== "signed-in" && stored.lastCheck !== check) await input.notify(PUSH[check], body);
  };

  let state;
  try {
    state = openSession(stored.sealed, input.sessionKey);
  } catch (e) {
    const detail = `the stored Yahoo session does not open (${(e as Error).message}); YAHOO_SESSION_KEY on Trigger.dev must match the PC's`;
    await record("bad-key", detail);
    return { outcome: "bad-key", connections: 0, detail };
  }

  const ref = { leagueId: league.platformLeagueId, team: Number(league.platformTeamId) };
  const session = new CloudSession(input.connect, state, stored.userAgent ?? undefined);
  const browser = new TabYahooBrowser((purpose) => session.tab(purpose), input.politeDelayMs);
  let check: SessionCheck | undefined;
  let detail: string | undefined;
  let pass: PassResult | undefined;
  let failure: unknown;
  try {
    if (input.mode === "probe") {
      try {
        const page = await browser.get(teamPageUrl(ref, ref.team));
        // Signed in only when Yahoo actually shows the team page (as export-session checks), not on any non-login page.
        check = isSignInPage(page) ? "login-page" : page.status < 400 && /statTable/.test(page.html) ? "signed-in" : "page-error";
        detail = `${page.status} ${page.finalUrl}`;
      } catch (e) {
        if (!(e instanceof ProviderUnavailableError)) throw e;
        check = "browser-unavailable";
        detail = e.message;
      }
      input.log(`probe: ${check} (${detail})`);
    } else {
      const ctx: PassContext = {
        db, browser: cloudPages(browser), leagueId: input.leagueId, ref, season: input.season, ruleset: input.ruleset, index: input.index, teams: input.teams, holder: input.holder,
        actor: "executor:yahoo-cloud", loginBlocks: false, ready: () => session.fresh(), log: input.log, error: input.error,
      };
      if (input.mode === "read") {
        const week = input.week ?? (await planWeek(db, input.leagueId, input.season));
        if (!week) return { outcome: "skipped", reason: "no week given and no plan recorded yet" };
        pass = await readPass(ctx, week);
      } else {
        pass = await runPass(ctx, { week: input.week, reimportHours: 6 });
      }
      if (pass.outcome === "done") check = "signed-in";
      else if (pass.outcome === "login-required") (check = "login-page"), (detail = pass.message);
      else if (pass.outcome === "unavailable") (check = "browser-unavailable"), (detail = pass.message);
      else if (pass.outcome === "page-unavailable") (check = "page-error"), (detail = pass.message);
    }
  } catch (e) {
    // A page Yahoo would not show (a block page, a 999, a 5xx) or anything else unexpected: recorded and pushed once,
    // then thrown so the run shows as failed on Trigger.dev.
    failure = e;
    check = "page-error";
    detail = (e as Error).message;
    input.error(`cloud ${input.mode} failed: ${detail}`);
  } finally {
    const latest = await session.close();
    // Yahoo refreshes its cookies as pages load: keep the newest, unless they are the ones it just refused.
    if (session.connections > 0 && check !== "login-page" && check !== "browser-unavailable") {
      await saveRefreshedSession(db, { platform: "yahoo", sealed: sealSession(latest, input.sessionKey), savedBy: input.holder, exportedAt: stored.exportedAt });
    }
  }
  // A save the re-read could not confirm opened an unverified-write exception, which pauses every move and the alerts
  // until Kyle checks the team page. Nobody is watching the cloud, so say so at once.
  const unconfirmed = pass?.outcome === "done" ? (pass.report?.results ?? []).filter((r) => r.outcome === "failed" && r.note.startsWith("posted")) : [];
  if (unconfirmed.length) {
    await input.notify(
      "Cloud browser: a save could not be confirmed",
      `${unconfirmed.map((r) => `${r.type}: ${r.note}`).join("; ")}. Check your team page on Yahoo, then resolve the unverified-write on the site's Exceptions page; moves and alerts are paused until then.`,
    );
  }
  if (!check) return { outcome: "busy", connections: session.connections, pass };
  await record(check, check === "login-page" ? SIGN_IN_AGAIN : `The cloud ${input.mode} stopped: ${detail}. Approved moves not yet run stay queued; your PC executor can run them.`);
  if (failure) throw failure;
  return { outcome: check, connections: session.connections, pass, detail };
}
