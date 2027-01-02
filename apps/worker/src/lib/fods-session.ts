/**
 * What every FODS job shares about signing in (audits R-05, S-06, O-04), so the stored login (Kyle, Nov 21 2026: "Store
 * my login") is typed as seldom as it can be and never again after FODS turned it down:
 *
 * - **The refusal is remembered.** When FODS refuses the stored login, or its sign-in asks for something only Kyle can
 *   give (a CAPTCHA, a 2-step code), the open `fods-login-required` exception the reads already raise carries a tag of
 *   the login that was tried. While that exception is open, no job types that login again (`fodsSessionState` says
 *   `held`, and `openFods` then opens a browser without the login, or stops when there is no cookie either). It clears
 *   when Kyle resolves the exception on the site, when a read gets into FODS again (a fresh FODS_COOKIE: `capRead`
 *   closes it), or when FODS_USERNAME / FODS_PASSWORD change (another tag). The tag is an HMAC under APPROVAL_SECRET, a
 *   few characters of it: never the login, and no use for guessing it.
 * - **The executors say so.** A sign-in stop while an approved move is being sent raises that same exception and one
 *   push that names the move (`noteFodsSignIn`); before, the row just stayed approved in silence.
 * - **The signed-in session is kept** (O-04): after a sign-in the cookie jar is sealed (AES-256-GCM under
 *   YAHOO_SESSION_KEY, as Yahoo's cloud session is) into `browser_sessions` (platform `fods`) and the next run starts
 *   from it instead of signing in again. Without the key nothing is stored and every run behaves as before. A stored
 *   jar FODS no longer takes is deleted, so the next run falls back to FODS_COOKIE. Only the sealed text is ever stored
 *   or logged.
 */
import { createHmac } from "node:crypto";
import { type FodsLogin, FodsSignInRefusedError, FodsSignInStoppedError, LoginRequiredError as FodsLoginRequiredError, FODS_ORIGIN, scrubLogin } from "@fa/connector-fods";
import { MIN_SESSION_KEY_LENGTH, openSession, sealSession } from "@fa/connector-yahoo";
import { type Db, browserSessions, exceptions, loadBrowserSession, raiseException } from "@fa/db";
import { and, eq } from "drizzle-orm";

/** The league the FODS sign-in exception is filed under (the reads' own: `HAWKS_LEAGUE`). */
const SIGN_IN_LEAGUE = "hawks";
export const FODS_LOGIN_REQUIRED = "fods-login-required";

/**
 * Kyle's FODS login from Trigger.dev (FODS_USERNAME / FODS_PASSWORD; Kyle, Nov 21 2026: "could i give you my log in
 * details so you could just log in when needed", then "Store my login"), or none. Both or nothing: half a login is no
 * login.
 */
export function fodsLogin(e: Record<string, string | undefined> = process.env): FodsLogin | undefined {
  const username = e.FODS_USERNAME?.trim();
  const password = e.FODS_PASSWORD;
  return username && password ? { username, password } : undefined;
}

/** A short tag of the stored login, to tell "the same login that was refused" from a changed one. Never the login. */
export function fodsLoginTag(login: FodsLogin, e: Record<string, string | undefined> = process.env): string {
  const secret = e.APPROVAL_SECRET;
  // Without the secret there is nothing safe to key it with: one fixed tag, so the hold still works (it then clears
  // on Kyle's tap or a good read only, not on a changed login).
  if (!secret) return "untagged";
  return createHmac("sha256", secret).update(`fods-login\0${login.username.trim()}\0${login.password}`).digest("hex").slice(0, 10);
}

const mark = (tag: string) => `[stored login ${tag}]`;

/** The stored login was refused earlier and is not typed again until that is cleared. */
export class FodsSignInHeldError extends FodsLoginRequiredError {
  constructor(since: Date) {
    super(`${FODS_ORIGIN}/login`);
    this.message = `FODS turned the stored login down on ${since.toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} PT, so it is not typed again: sign in to FODS yourself and refresh FODS_COOKIE, or fix FODS_USERNAME / FODS_PASSWORD on Trigger.dev, or resolve the "FODS needs a sign-in" exception to let it try once more.`;
    this.name = "FodsSignInHeldError";
  }
}

export interface FodsSessionState {
  /** The stored login was refused (or stopped) and that is still open: it is not typed. */
  held?: { since: Date };
  /** The cookie jar an earlier run's sign-in left, opened from its seal. */
  cookies?: Array<{ name: string; value: string }>;
  /** Keep a jar for the next run (sealed), or drop the stored one. Absent without the sealing key. */
  save?: (cookies: Array<{ name: string; value: string }>) => Promise<void>;
  clear?: () => Promise<void>;
}

/**
 * When the oldest open FODS sign-in exception opened, whatever login it names (audit BUG-031: a push that says why a
 * read is missing names it, the one thing Kyle has to clear). Undefined with none open; never throws.
 */
export async function openFodsSignInSince(db: Db): Promise<Date | undefined> {
  try {
    const open = await db
      .select({ createdAt: exceptions.createdAt })
      .from(exceptions)
      .where(and(eq(exceptions.status, "open"), eq(exceptions.kind, FODS_LOGIN_REQUIRED), eq(exceptions.leagueId, SIGN_IN_LEAGUE)));
    return open.map((x) => new Date(x.createdAt)).sort((a, b) => a.getTime() - b.getTime())[0];
  } catch {
    return undefined;
  }
}

/** Whether the stored login is on hold: an open sign-in exception carries its tag. */
export async function fodsSignInHold(db: Db, e: Record<string, string | undefined> = process.env): Promise<{ since: Date } | undefined> {
  const login = fodsLogin(e);
  if (!login) return undefined;
  const open = await db
    .select({ message: exceptions.message, createdAt: exceptions.createdAt })
    .from(exceptions)
    .where(and(eq(exceptions.status, "open"), eq(exceptions.kind, FODS_LOGIN_REQUIRED), eq(exceptions.leagueId, SIGN_IN_LEAGUE)));
  const hit = open.find((x) => x.message.includes(mark(fodsLoginTag(login, e))));
  return hit ? { since: hit.createdAt } : undefined;
}

const sessionKey = (e: Record<string, string | undefined>) => (e.YAHOO_SESSION_KEY && e.YAHOO_SESSION_KEY.length >= MIN_SESSION_KEY_LENGTH ? e.YAHOO_SESSION_KEY : undefined);
const FODS_HOST = new URL(FODS_ORIGIN).hostname;

/**
 * What a job needs before it opens a FODS browser: whether the login is on hold, and the kept session. Never throws:
 * a database or seal problem leaves that part out (the job then runs as it did before this existed), said in `warn`.
 */
export async function fodsSessionState(db: Db, opts: { env?: Record<string, string | undefined>; warn?: (message: string, data?: Record<string, unknown>) => void; savedBy?: string } = {}): Promise<FodsSessionState> {
  const e = opts.env ?? process.env;
  const state: FodsSessionState = {};
  try {
    const held = await fodsSignInHold(db, e);
    if (held) state.held = held;
  } catch (err) {
    opts.warn?.("fods: the sign-in hold could not be read", { error: (err as Error).message });
  }
  const key = sessionKey(e);
  if (!key) return state;
  const clear = async () => {
    await db.delete(browserSessions).where(eq(browserSessions.platform, "fods"));
  };
  try {
    const stored = await loadBrowserSession(db, "fods");
    if (stored) {
      try {
        const cookies = openSession(stored.sealed, key).cookies.map((c) => ({ name: c.name, value: c.value }));
        if (cookies.length) state.cookies = cookies;
      } catch (err) {
        // A jar that does not open under this key is no use to anyone: dropped, never used.
        opts.warn?.("fods: the kept session does not open and was dropped", { error: (err as Error).message });
        await clear().catch(() => undefined);
      }
    }
  } catch (err) {
    opts.warn?.("fods: the kept session could not be read", { error: (err as Error).message });
  }
  state.save = async (cookies) => {
    if (!cookies.length) return;
    const now = new Date();
    const sealed = sealSession({ cookies: cookies.map((c) => ({ name: c.name, value: c.value, domain: FODS_HOST, path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const })), origins: [] }, key);
    const row = { platform: "fods" as const, sealed, userAgent: null, savedBy: opts.savedBy ?? "cloud:fods-sign-in", savedAt: now, exportedAt: now, lastCheck: "signed-in", lastCheckedAt: now };
    await db.insert(browserSessions).values(row).onConflictDoUpdate({ target: browserSessions.platform, set: row });
  };
  state.clear = clear;
  return state;
}

/** The exception's message for a sign-in stop: the note, and the tag of the login when it was the login FODS stopped. */
export function fodsSignInMessage(e: unknown, note: string, env: Record<string, string | undefined> = process.env): string {
  const login = fodsLogin(env);
  const typed = e instanceof FodsSignInRefusedError || e instanceof FodsSignInStoppedError;
  return typed && login ? `${note} ${mark(fodsLoginTag(login, env))}` : note;
}

export interface FodsSignInNotice {
  /** The exception was opened by this call (false: it was open already, or the login is on hold): push only then. */
  created: boolean;
  title: string;
  body: string;
}

/**
 * A sign-in stop met while sending an approved move (audit R-05), or with `read`, while reading a page (the draft
 * room: audit S-01): the reads' own exception, opened once, and the push for it. Undefined for any other error.
 * `waiting` names the move that stays approved, or the page that was not read.
 */
export async function noteFodsSignIn(db: Db, e: unknown, opts: { waiting: string; read?: boolean; env?: Record<string, string | undefined> }): Promise<FodsSignInNotice | undefined> {
  if (!(e instanceof FodsLoginRequiredError)) return undefined;
  const env = opts.env ?? process.env;
  const title = "Hawks: FODS needs a sign-in";
  const said = scrubLogin((e as Error).message, fodsLogin(env));
  const body = opts.read
    ? `${opts.waiting} could not be read: FODS asked for a sign-in. ${said} It is read again once FODS lets the cloud in again. Lineups on Fantrax are not affected.`
    : `${opts.waiting} could not be sent: FODS asked for a sign-in. ${said} It stays approved and is sent once FODS lets the cloud in again (until its approval runs out). Lineups on Fantrax are not affected.`;
  // On hold: the exception that holds it is open already, and Kyle was told when it opened.
  if (e instanceof FodsSignInHeldError) return { created: false, title, body };
  const typed = e instanceof FodsSignInRefusedError || e instanceof FodsSignInStoppedError;
  const done = opts.read ? "read" : "sent";
  const note = typed ? `Nothing was ${done}. ${said} (docs/SETUP.md §10)` : `FODS asked for a sign-in, so nothing was ${done}: add FODS_USERNAME / FODS_PASSWORD on Trigger.dev, or refresh FODS_COOKIE (docs/SETUP.md §10). ${said}`;
  // Not blocking, as the reads' own: a FODS sign-in never stops the Fantrax lineups.
  const raised = await raiseException(db, { leagueId: SIGN_IN_LEAGUE, kind: FODS_LOGIN_REQUIRED, message: fodsSignInMessage(e, note, env), blocks: false });
  return { created: raised.created, title, body };
}
