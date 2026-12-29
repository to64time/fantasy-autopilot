/**
 * One cloud-browser pass on Yahoo, used by the `yahoo-cloud` job (trigger/yahoo-cloud.ts) and its tests:
 *   probe  load my team page once and record whether the session still shows it (no lease, nothing written to Yahoo);
 *   read   import every roster (`readPass`, under the executor lease);
 *   run    the approved moves (`runPass`: re-import when stale, run, re-read after a confirmed move).
 * The same ledger, ladder, guardrails and re-read as the PC (the passes are shared). What a pass finds is recorded on the
 * session row (`SessionCheck`), and Kyle gets one push when it changes for the worse, not one per pass:
 *   - a sign-in page anywhere in the pass (even on the re-read after a save) stops cloud passes until he exports a fresh
 *     session from his PC, and the cookies of that pass are never sealed back. It does NOT open the league's
 *     login-challenge exception: the PC's own session may be fine, and that exception would stop the PC and the alerts;
 *   - a page Yahoo would not show (a move held with its approval kept, or a read that could not finish), anything
 *     unexpected, an unreadable session or an unreachable Browserless is recorded and pushed once; the dispatcher waits
 *     before trying again.
 * A save the re-read could not confirm is pushed at once, however the pass ended.
 * Nothing here ever types a password or answers a CAPTCHA or 2FA prompt.
 */
import { randomUUID } from "node:crypto";
import { type Db, type SessionCheck, leagues, loadBrowserSession, recordSessionCheck, saveRefreshedSession } from "@fa/db";
import { type ExecuteReport, type PassContext, type PassResult, PageUnavailableError, ProviderUnavailableError, TabYahooBrowser, type YahooBrowser, isSignInPage, lostSignInCookies, moveSummaries, openSession, outcomePushes, passWeek, readPass, runPass, sealSession, teamPageUrl } from "@fa/connector-yahoo";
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
  /** The schedule's upcoming week, for a season with no plan yet (`PassContext.scheduleWeek`, audit BUG-067). */
  scheduleWeek?: () => Promise<number | undefined>;
  /** No move starts after this (the task's platform time limit, with room for a move to finish). */
  deadline?: Date;
  /**
   * A push to Kyle's phone; `signal` aborts an attempt that took too long, so it never lands twice; `about` is its inbox
   * group and kind (a session check is a system warning, a move's result an outcome) and `noticeId`, the same on every
   * try of one push: its inbox row is written once, and a try whose row shows an earlier one got through after all (the
   * abort stops `fetch` only, not a web push under way) sends nothing (audit BUG-105).
   */
  notify: (title: string, body: string, signal?: AbortSignal, about?: { group: "warning" | "outcome"; kind: string; noticeId?: string }) => Promise<void>;
  /** Waits between push attempts (tests pass 0). */
  pushRetryMs?: number;
  /** How long one push attempt may take (default 10 s). */
  pushTimeoutMs?: number;
  log: (line: string) => void;
  error: (line: string) => void;
  politeDelayMs?: number;
}

export type CloudPassResult =
  | { outcome: "skipped"; reason: string }
  | { outcome: SessionCheck | "busy"; connections: number; pass?: PassResult; detail?: string };

/**
 * The cloud's page loads, watched for Yahoo's sign-in page: any one seen, even on a re-read the connectors catch after a
 * save, makes the pass a `login-page` (cloud passes stop, its cookies are not sealed back). Everything else passes
 * through: a load that fails or times out is already a PageUnavailableError (TabYahooBrowser), and the connectors turn
 * an error status into one.
 */
function cloudPages(browser: TabYahooBrowser, signIn: { seen?: string }): YahooBrowser {
  return {
    get: async (url) => {
      const page = await browser.get(url);
      if (isSignInPage(page)) signIn.seen ??= url;
      return page;
    },
    post: (url, body) => browser.post(url, body),
  };
}

export const SIGN_IN_AGAIN =
  "Yahoo asked the cloud browser to sign in, so cloud passes have stopped. This prompt does not stop your PC executor or the alerts. To restart the cloud: on your PC stop a running `run --loop` (Ctrl+C), run `pnpm --filter @fa/pc-executor start export-session` (run `login` first if it says you are signed out), then start the loop again.";

/** The push for a check that got worse; none for signed-in. */
const PUSH: Record<Exclude<SessionCheck, "signed-in">, string> = {
  "login-page": "Yahoo wants the cloud browser to sign in again",
  "page-error": "Cloud browser: a pass failed",
  "bad-key": "Cloud browser: the Yahoo session does not open",
  "browser-unavailable": "Cloud browser: Browserless is unavailable",
};

export async function cloudPass(input: CloudPassInput): Promise<CloudPassResult> {
  const { db } = input;
  /**
   * A push, tried three times: a push service that refuses one (ntfy rate-limits by address, and Trigger.dev's are
   * shared) must not hide the pass's own result. A push that still fails is logged on the run.
   */
  const push = async (title: string, body: string, what: { group: "warning" | "outcome"; kind: string }): Promise<void> => {
    // One inbox row for the push, whatever the number of tries.
    const about = { ...what, noticeId: randomUUID() };
    for (let attempt = 1; ; attempt++) {
      try {
        const abort = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => (abort.abort(), reject(new Error("no answer in time"))), input.pushTimeoutMs ?? 10_000)));
        try {
          return await Promise.race([input.notify(title, body, abort.signal, about), timeout]);
        } finally {
          clearTimeout(timer);
        }
      } catch (e) {
        if (attempt === 3) return input.error(`push "${title}" failed after 3 tries: ${(e as Error).message}`);
        await new Promise((r) => setTimeout(r, (input.pushRetryMs ?? 5_000) * attempt));
      }
    }
  };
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
    if (check !== "signed-in" && stored.lastCheck !== check) await push(PUSH[check], body, { group: "warning", kind: `yahoo-cloud-${check}` });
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
  const signIn: { seen?: string } = {};
  // Filled as the moves run, so a save the re-read could not confirm is known however the pass ends.
  const report: ExecuteReport = { considered: 0, results: [] };
  /**
   * What Kyle must hear about the moves, once per pass, as soon as they are done (before the roster re-read) and again
   * at the end for a pass that stopped early (`outcomePushes`): the saves Yahoo's re-read confirmed, a save the re-read
   * could not confirm (an unverified-write pauses every move and the alerts), and an approved move that failed without
   * anything sent (it will not be tried again). A held move is told when it settles.
   */
  const told = new Set<string>();
  const tellAboutMoves = async (): Promise<void> => {
    const fresh = report.results.filter((r) => !told.has(r.actionId) && r.outcome !== "held");
    if (!fresh.length) return;
    for (const r of fresh) told.add(r.actionId);
    for (const m of outcomePushes(fresh, await moveSummaries(db, fresh.map((r) => r.actionId)), "Cloud browser")) await push(m.title, m.body, { group: "outcome", kind: "yahoo-outcome" });
  };
  try {
    if (input.mode === "probe") {
      try {
        const page = await browser.get(teamPageUrl(ref, ref.team));
        // Signed in only when Yahoo actually shows the team page (as export-session checks), not on any non-login page.
        check = isSignInPage(page) ? "login-page" : page.status < 400 && /statTable/.test(page.html) ? "signed-in" : "page-error";
        detail = `${page.status} ${page.finalUrl}`;
      } catch (e) {
        if (e instanceof PageUnavailableError) (check = "page-error"), (detail = e.message);
        else if (e instanceof ProviderUnavailableError) (check = "browser-unavailable"), (detail = e.message);
        else throw e;
      }
      input.log(`probe: ${check} (${detail})`);
    } else {
      const ctx: PassContext = {
        db, browser: cloudPages(browser, signIn), leagueId: input.leagueId, ref, season: input.season, ruleset: input.ruleset, index: input.index, teams: input.teams, holder: input.holder,
        actor: "executor:yahoo-cloud", loginBlocks: false, ready: () => session.fresh(), deadline: input.deadline, log: input.log, error: input.error,
        ...(input.scheduleWeek ? { scheduleWeek: input.scheduleWeek } : {}),
      };
      if (input.mode === "read") {
        const week = input.week ?? (await passWeek(ctx));
        if (!week) return { outcome: "skipped", reason: "no week given, no plan recorded this season and no game ahead on the schedule" };
        pass = await readPass(ctx, week);
      } else {
        pass = await runPass(ctx, { week: input.week, reimportHours: 6, report, onMovesDone: tellAboutMoves });
      }
      const held = report.results.find((r) => r.outcome === "held");
      // Out of time: the moves it reached ran as usual, the rest wait for the next dispatch.
      if (pass.outcome === "done" || pass.outcome === "out-of-time") (check = held ? "page-error" : "signed-in"), (detail = held && `${held.type} ${held.note}`);
      else if (pass.outcome === "login-required") (check = "login-page"), (detail = pass.message);
      else if (pass.outcome === "unavailable") (check = "browser-unavailable"), (detail = pass.message);
      else if (pass.outcome === "page-unavailable") (check = "page-error"), (detail = pass.message);
    }
  } catch (e) {
    // Anything unexpected: recorded as a failed pass and pushed once, then thrown so the run shows as failed on Trigger.dev.
    failure = e;
    check = "page-error";
    detail = (e as Error).message;
    input.error(`cloud ${input.mode} failed: ${detail}`);
  } finally {
    // A sign-in page anywhere in the pass, even on a re-read the connectors caught after a save, is a sign-in.
    if (signIn.seen && check !== "browser-unavailable" && check !== "login-page") (check = "login-page"), (detail = `Yahoo showed its sign-in page at ${signIn.seen}`);
    // Its own try (audit BUG-227): a failure here (the database, the seal) must not skip the pushes about the moves below
    // or the pass's own record; the stored session then stays as it was.
    try {
      const latest = await session.close();
      // Yahoo refreshes its cookies as pages load: keep the newest, unless they are the ones it just refused or the jar
      // lost the sign-in cookies it started with.
      if (session.connections > 0 && check !== "login-page" && check !== "browser-unavailable" && !lostSignInCookies(state, latest)) {
        await saveRefreshedSession(db, { platform: "yahoo", sealed: sealSession(latest, input.sessionKey), savedBy: input.holder, exportedAt: stored.exportedAt });
      }
    } catch (e) {
      // The first line only: a failed query's message can list its parameters (the sealed session) after it.
      input.error(`could not seal the refreshed session back: ${(e as Error).message.split("\n")[0]!.slice(0, 300)}`);
    }
  }
  // Nobody is watching the cloud: whatever the moves need Kyle to know goes out however the pass ended (a note starts
  // with "posted" exactly when something was sent). Usually already sent before the roster re-read.
  await tellAboutMoves();
  if (!check) return { outcome: "busy", connections: session.connections, pass };
  // A pass that loaded no Yahoo page (its only move was finished elsewhere or expired) learned nothing about the session:
  // an earlier failure mark, and the dispatcher's wait after it, stay as they are.
  if (check === "signed-in" && session.connections === 0) return { outcome: check, connections: 0, pass, detail };
  await record(check, check === "login-page" ? SIGN_IN_AGAIN : `The cloud ${input.mode} could not finish: ${detail}. Approved moves not yet saved stay approved; your PC executor can run them.`);
  if (failure) throw failure;
  return { outcome: check, connections: session.connections, pass, detail };
}
