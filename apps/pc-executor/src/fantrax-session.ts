/**
 * The Hawks' Fantrax session for the cloud jobs, refreshed from Kyle's PC without DevTools (Kyle, Oct 22 2026). He
 * signs in to Fantrax once in a Playwright profile window; the cookie is read from that profile, proven by a plain
 * server-side roster read (the Hawks among `myTeamIds`), and written to Trigger.dev's Production environment as
 * FANTRAX_COOKIE. The value is never printed, logged or saved anywhere else, so it never enters a chat. Nothing here
 * logs in, types a password or answers a CAPTCHA or 2FA prompt.
 */
import { CookieFantraxTransport, FantraxClient, type FantraxTransport, LoginRequiredError, fetchRosterInfo } from "@fa/connector-fantrax";
import { type Db, openExceptions, resolveException } from "@fa/db";

export const HAWKS_LEAGUE = "hawks";
export const HAWKS_TEAM_ID = "ey8ec4urmo1jpsti";
export const FANTRAX_LEAGUE_ID = "42tulb4qmo1jpsta";
export const FANTRAX_ROSTER_PAGE = `https://www.fantrax.com/fantasy/league/${FANTRAX_LEAGUE_ID}/team/roster`;
/** The URL the jobs post to: the cookies a browser would send there are the session. */
export const FANTRAX_API_URL = "https://www.fantrax.com/fxpa/req";
export const COOKIE_ENV_VAR = "FANTRAX_COOKIE";

/** A cookie as Playwright's `context.cookies(url)` returns it (already matched to the url's domain and path). */
export interface BrowserCookie {
  name: string;
  value: string;
  /** Seconds since epoch; -1 for a session cookie. */
  expires: number;
}

/** The Cookie header a request to `FANTRAX_API_URL` would carry: expired and empty cookies left out. */
export function cookieHeader(cookies: BrowserCookie[], nowMs = Date.now()): string {
  return cookies
    .filter((c) => c.value !== "" && (c.expires === -1 || c.expires * 1000 > nowMs))
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
}

export type CookieCheck = { ok: true; players: number } | { ok: false; reason: string };

/**
 * Does this cookie sign a server-side read in as Kyle, the way the cloud jobs will use it? One allow-listed
 * `getTeamRosterInfo`; signed in only when the answer lists the Hawks among `myTeamIds` (a signed-out answer does not).
 */
export async function verifyFantraxCookie(cookie: string, opts: { transport?: FantraxTransport } = {}): Promise<CookieCheck> {
  if (!cookie.trim()) return { ok: false, reason: "no Fantrax cookies in the profile yet" };
  const client = new FantraxClient(opts.transport ?? new CookieFantraxTransport({ cookie }), FANTRAX_LEAGUE_ID);
  try {
    const { data, roster } = await fetchRosterInfo(client);
    const mine = (data as { myTeamIds?: unknown }).myTeamIds;
    if (!Array.isArray(mine) || !mine.includes(HAWKS_TEAM_ID)) return { ok: false, reason: "Fantrax answered, but not as the Hawks' owner: not signed in yet" };
    return { ok: true, players: roster.players.length };
  } catch (e) {
    if (e instanceof LoginRequiredError) return { ok: false, reason: e.message };
    throw e;
  }
}

/** The two calls of the Trigger.dev SDK's `envvars` this needs (a fake in the tests). */
export interface EnvVarsApi {
  update(projectRef: string, slug: string, name: string, params: { value: string }): Promise<unknown>;
  create(projectRef: string, slug: string, params: { name: string; value: string }): Promise<unknown>;
}

/**
 * Write FANTRAX_COOKIE to the project's Production environment: update it, or create it the first time (a 404 on the
 * update). The next run picks it up without a redeploy: Trigger.dev hands a run its environment when the attempt
 * starts (`envVars` in the run-attempt start response of @trigger.dev/core 4.7.3).
 */
export async function pushFantraxCookie(api: EnvVarsApi, projectRef: string, cookie: string): Promise<"updated" | "created"> {
  try {
    await api.update(projectRef, "prod", COOKIE_ENV_VAR, { value: cookie });
    return "updated";
  } catch (e) {
    if ((e as { status?: number }).status !== 404) throw e;
  }
  await api.create(projectRef, "prod", { name: COOKIE_ENV_VAR, value: cookie });
  return "created";
}

/**
 * Close the Hawks' open `login-required` exceptions once a fresh cookie has been verified and pushed: their cause is
 * fixed, and the jobs hold while one is open. Other kinds (an unverified write, an illegal plan) stay for Kyle.
 */
export async function resolveFantraxSignIn(db: Db, note: string): Promise<number> {
  const open = (await openExceptions(db, HAWKS_LEAGUE)).filter((e) => e.leagueId === HAWKS_LEAGUE && e.kind === "login-required");
  for (const e of open) await resolveException(db, e.id, note);
  return open.length;
}

/** The credentials for the push, checked before any browser opens. */
export function triggerCredentials(env: Record<string, string | undefined>): { token: string; projectRef: string } {
  const token = env.TRIGGER_SECRET_KEY || env.TRIGGER_ACCESS_TOKEN;
  if (!token) throw new Error("Put the Trigger.dev Production secret key (tr_prod_..., project → API keys) in .env as TRIGGER_SECRET_KEY first (docs/SETUP.md §8).");
  if (!/^tr_(prod|pat)_/.test(token)) throw new Error("TRIGGER_SECRET_KEY must be the Production secret key (tr_prod_...) or TRIGGER_ACCESS_TOKEN a personal access token (tr_pat_...): the cookie goes to Production only.");
  const projectRef = env.TRIGGER_PROJECT_REF;
  if (!projectRef || !projectRef.startsWith("proj_")) throw new Error("Put the Trigger.dev project ref (proj_..., project → Settings) in .env as TRIGGER_PROJECT_REF first.");
  return { token, projectRef };
}
