/**
 * Reads for the Hawks' cap sheet and trades (Kyle, Oct 27 2026): the salaries from FODS (My Team and the league's
 * Rosters page, nightly and on request) and another team's roster from Fantrax (on request, for a trade grade). Both
 * go through Browserless with Kyle's cookie, never straight from Trigger.dev (CLAUDE.md hard rule 7), and both only
 * read. The site asks with a `read_requests` row and starts `hawks-read` with the token in `task_tokens`; the
 * quarter-hour executor pass starts any request the site could not.
 */
import { BrowserFodsBrowser, FODS_ORIGIN, FodsBrowserUnavailableError, type FodsBrowser, type FodsLogin, type FodsWriteKind, FodsMyTeamIncompleteError, FodsSignInRefusedError, FodsSignInStoppedError, type FodsCapPage, type FodsRemoteBrowser, type FodsRostersTeam, LoginRequiredError as FodsLoginRequiredError, readLeagueCap, readPickLedger, readTeamCapTable, rereadCapTables, scrubLogin } from "@fa/connector-fods";
import { FantraxBrowserUnavailableError, LoginRequiredError as FantraxLoginRequiredError, TeamRosterUnsupportedError, fetchTeamRosterInfo } from "@fa/connector-fantrax";
import { type Db, type ReadRequest, claimReadRequest, finishReadRequest, raiseException, resolveOpenExceptions, saveTaskToken, snapshots, stalePendingReads } from "@fa/db";
import { easternDay, saveSnapshot } from "@fa/ingest";
import { type FeePush, GM_REQUEST_KIND } from "@fa/planner";
import { auth } from "@trigger.dev/sdk";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { connectBrowserless } from "./browserless";
import { FodsSignInHeldError, type FodsSessionState, fodsLogin, fodsSignInMessage } from "./fods-session";
import { env } from "./env";
import { type FantraxSession, type HawksSources, MissingBrowserlessTokenError, MissingFantraxCookieError, archiveFantraxRoster, hawksConfig, hawksTeamValues } from "./hawks";
import { PICK_LEDGER_KIND } from "./hawks-brainstorm";
import { refreshContractBoard } from "./hawks-contracts";
import { fodsFeeCheck } from "./hawks-fees";
import { refreshDynastyPlan } from "./hawks-dynasty-plan";
import { refreshOffseasonPlan } from "./hawks-offseason";

export const HAWKS_LEAGUE = "hawks";
/** The task the site starts for a read. */
export const HAWKS_READ = "hawks-read";
/** How long a minted start token lives: past the next nightly mint, so one missed run leaves no gap. */
export const READ_TOKEN_TTL_MS = 26 * 3_600_000;

export class MissingFodsCookieError extends Error {
  constructor() {
    super("Missing FODS_USERNAME / FODS_PASSWORD (Kyle's FODS login) and FODS_COOKIE on Trigger.dev (docs/SETUP.md §10)");
    this.name = "MissingFodsCookieError";
  }
}

export { fodsLogin };

/**
 * Kyle's FODS session for a cloud read: page loads in a Browserless browser holding the session an earlier run's
 * sign-in left (`state.cookies`, kept sealed: audit O-04), else FODS_COOKIE, signing in with the stored login when
 * FODS asks (once per run, on FODS's own sign-in page); GETs only, unless `writes` names the G-League bid or the
 * two-way switch (the executor, after Kyle's Approve). With `state.held` (FODS refused the stored login and Kyle has
 * not cleared it: audit R-05) the login is not given to the browser at all; with no cookie either, nothing is opened.
 * `close()` keeps the cookies of a sign-in made in this run, and drops a kept session FODS no longer took.
 */
export function openFods(opts: { connect?: () => Promise<FodsRemoteBrowser>; env?: Record<string, string | undefined>; writes?: ReadonlyArray<Exclude<FodsWriteKind, "lineup">>; state?: FodsSessionState } = {}): BrowserFodsBrowser {
  const e = opts.env ?? process.env;
  const state = opts.state;
  const cookie = e.FODS_COOKIE?.trim() || undefined;
  const stored = fodsLogin(e);
  const login = state?.held ? undefined : stored;
  const kept = state?.cookies?.length ? state.cookies : undefined;
  if (!cookie && !kept && !login) {
    if (state?.held && stored) throw new FodsSignInHeldError(state.held.since);
    throw new MissingFodsCookieError();
  }
  if (!opts.connect && !e.BROWSERLESS_TOKEN) throw new MissingBrowserlessTokenError();
  const browser = new BrowserFodsBrowser({ connect: opts.connect ?? ((() => connectBrowserless({ label: "fods" })) as unknown as () => Promise<FodsRemoteBrowser>), cookie, ...(kept ? { cookies: kept } : {}), login, userAgent: env.fantraxUserAgent(), ...(opts.writes?.length ? { writes: opts.writes } : {}) });
  if (!state?.save && !state?.clear) return browser;
  const close = browser.close.bind(browser);
  let settled = false;
  let dropped = false;
  // The jobs close the browser when their work is done: the session is kept (or dropped) once, then. The browser also
  // closes itself between connections, so a run-out jar is dropped before the sign-in that replaces it: dropping it
  // leaves the new one still to be kept. Never throws.
  browser.close = async () => {
    await close();
    if (settled) return;
    try {
      const fresh = browser.sessionCookies();
      if (fresh) {
        settled = true;
        await state.save?.(fresh);
      } else if (kept && browser.signInSeen && !dropped) {
        dropped = true;
        await state.clear?.();
      }
    } catch {
      // Keeping the session is a saving, never a reason to fail a read or a write.
    }
  };
  return browser;
}

/** The page without its scripts, styles and runs of blank space: what is kept to check an unverified parser. */
export function slimHtml(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "<script></script>")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "<style></style>")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, "<svg></svg>")
    .replace(/\s+/g, " ");
}

/** Whether a raw Rosters page was kept in the last week (one a week is kept even when the read checks out). */
async function rawRostersKeptSince(db: Db, since: Date): Promise<boolean> {
  const rows = await db
    .select({ id: snapshots.id })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS_LEAGUE), eq(snapshots.kind, "fods-rosters"), gte(snapshots.fetchedAt, since), sql`${snapshots.payload} ? 'html'`))
    .limit(1);
  return rows.length > 0;
}

/**
 * The picks of the newest My Team read that listed any, for a read that lists none (the cap table has no picks; FODS's
 * My Team stopped listing them on Nov 22 2026). Picks change only with a trade or a draft. `at` is when they were really
 * read: a read that carried them keeps that date (`picksFrom`), so carrying them again never re-dates them (audit
 * BUG-175).
 */
async function lastPicks(db: Db): Promise<{ picks: FodsCapPage["picks"]; at: Date } | undefined> {
  const rows = await db
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS_LEAGUE), eq(snapshots.kind, "fods-my-team"), sql`jsonb_array_length(${snapshots.payload} -> 'page' -> 'picks') > 0`))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const row = rows[0];
  if (!row) return undefined;
  const payload = row.payload as { page: FodsCapPage; picksFrom?: string };
  return { picks: payload.page.picks, at: payload.picksFrom ? new Date(payload.picksFrom) : row.fetchedAt };
}

/** How often every team's cap table is read (Kyle, Oct 31 2026: "maybe monthly"): contract years change only with a move. */
export const CAP_TABLES_EVERY_DAYS = 30;
/** The cap-table pages are read inside this much time, so the read ends well inside the task's 5 minutes. */
const CAP_TABLES_BUDGET_MS = 150_000;

/** One team's cap table as read: the page as the My Team reader sees it, or why it was not read. */
export interface CapTableRead {
  name: string;
  teamId: string;
  at?: string;
  page?: FodsCapPage;
  error?: string;
}

/**
 * The `fods-cap-tables` snapshot: every team's contract years. The raw page rides along for each page that does not
 * check out (every page until Nov 22 2026, when the reader was checked on the real pages of Nov 21).
 */
export interface CapTablesSnapshot {
  teams: CapTableRead[];
  /** Pages that loaded (status below 400), of the teams tried. A read counts (the next waits a month) at five in six. */
  loaded: number;
  of: number;
  /** Every page that loaded checks out (its contract count and Year Total, `parseCapTablePage`'s `check`). */
  verified: boolean;
  html?: Record<string, string>;
}

/**
 * Every team's cap table from a `fods-cap-tables` snapshot, read again from its kept page where the page in the
 * snapshot did not check out (the reads before Nov 22 2026 kept every page and parsed none), with why one still fails.
 */
export function capTablePages(snap: CapTablesSnapshot): CapTableRead[] {
  return rereadCapTables(snap.teams, snap.html);
}

/** Whether a cap-table read with five in six pages loaded was made since `since`. */
async function capTablesReadSince(db: Db, since: Date): Promise<boolean> {
  const rows = await db
    .select({ id: snapshots.id })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS_LEAGUE), eq(snapshots.kind, "fods-cap-tables"), gte(snapshots.fetchedAt, since), sql`(${snapshots.payload}->>'loaded')::int * 6 >= (${snapshots.payload}->>'of')::int * 5`))
    .limit(1);
  return rows.length > 0;
}

/**
 * Every team's cap table (`/nba/team/<uuid>/cap-table`, the uuids from the League Index cards), the Hawks' own too so
 * the unverified reader can be checked against My Team. One page failing is noted and the rest go on; a sign-in page
 * stops the pass (the next night's My Team read raises it). Saved as one `fods-cap-tables` snapshot.
 */
export async function readCapTables(db: Db, deps: { fods: FodsBrowser; now: Date; teams: readonly FodsRostersTeam[]; clock?: () => number; budgetMs?: number }): Promise<string> {
  const clock = deps.clock ?? Date.now;
  const start = clock();
  const out: CapTableRead[] = [];
  const html: Record<string, string> = {};
  let stopped: string | undefined;
  for (const t of deps.teams) {
    if (!t.teamId) continue;
    if (stopped || clock() - start > (deps.budgetMs ?? CAP_TABLES_BUDGET_MS)) {
      out.push({ name: t.name, teamId: t.teamId, error: stopped ?? "not read: the pass ran out of time" });
      continue;
    }
    try {
      const r = await readTeamCapTable(deps.fods, t.teamId);
      out.push({ name: t.name, teamId: t.teamId, at: r.at.toISOString(), ...(r.page ? { page: r.page } : {}), ...(r.error ? { error: r.error } : {}) });
      // The page is kept only when it does not check out, so a changed layout can be read again once fixed.
      if (r.html && r.error) html[t.teamId] = slimHtml(r.html);
    } catch (e) {
      // Every sign-in stop, the refused and stopped sign-ins too (subclasses with their own names: audit BUG-173).
      if (e instanceof FodsLoginRequiredError) stopped = "not read: FODS asked for a sign-in";
      out.push({ name: t.name, teamId: t.teamId, error: (e as Error).message });
    }
  }
  const loadedReads = out.filter((t) => t.at && !/FODS answered/.test(t.error ?? ""));
  const loaded = loadedReads.length;
  const checked = loadedReads.filter((t) => t.page && !t.error).length;
  const payload: CapTablesSnapshot = { teams: out, loaded, of: out.length, verified: loaded > 0 && checked === loaded, ...(Object.keys(html).length ? { html } : {}) };
  await saveSnapshot(db, { leagueId: HAWKS_LEAGUE, source: "fods", kind: "fods-cap-tables", periodKey: easternDay(deps.now), fetchedAt: deps.now, payload });
  return `cap tables: ${loaded} of ${out.length} loaded, ${checked} check out${loaded * 6 >= out.length * 5 ? ` (next in ${CAP_TABLES_EVERY_DAYS} days)` : " (tried again next night)"}`;
}

/**
 * The salary read: My Team (`fods-my-team` snapshot) and the Rosters page (`fods-rosters`: the parsed franchises, and
 * the slimmed page itself when the read did not check out (`verified`: all 30 cards, each matching its own count) or
 * none was kept this week); then, once a month, every team's cap table (`readCapTables`). Returns the line the
 * request is closed with.
 */
export async function readHawksCap(db: Db, deps: { fods: FodsBrowser; now: Date; franchises?: readonly string[]; season?: number; clock?: () => number }): Promise<string> {
  const date = easternDay(deps.now);
  let read: Awaited<ReturnType<typeof readLeagueCap>>;
  try {
    read = await readLeagueCap(deps.fods, { franchises: deps.franchises });
  } catch (e) {
    // My Team incomplete twice: nothing replaces the last good read; the page is kept (slimmed) to see why.
    if (e instanceof FodsMyTeamIncompleteError) {
      await saveSnapshot(db, { leagueId: HAWKS_LEAGUE, source: "fods", kind: "fods-my-team-refused", periodKey: date, fetchedAt: deps.now, payload: { problem: e.message, html: slimHtml(e.html) } });
    }
    throw e;
  }
  // No picks on this read (the cap table has none; My Team listed none from Nov 22 2026): the picks of the newest read
  // that listed them, with the date they were read. An empty list is never "the Hawks own no picks" (audit BUG-174).
  let picksFrom: Date | undefined;
  if (!read.myTeam.picks.length) {
    const prev = await lastPicks(db);
    if (prev) {
      read.myTeam = { ...read.myTeam, picks: prev.picks };
      picksFrom = prev.at;
    }
  }
  // The ruleset rides along so the site checks salaries under the rules the read was made with (no file reads on Vercel).
  await saveSnapshot(db, { leagueId: HAWKS_LEAGUE, source: "fods", kind: "fods-my-team", periodKey: date, fetchedAt: read.myTeamAt, payload: { page: read.myTeam, ruleset: hawksConfig().ruleset, ...(read.myTeamFrom ? { from: read.myTeamFrom, problem: read.myTeamProblem } : {}), ...(picksFrom ? { picksFrom: picksFrom.toISOString() } : {}) } });
  const teams = read.rosters?.teams.length ?? 0;
  const verified = read.rosters?.verified ?? false;
  const keepRaw = !!read.rostersHtml && (!verified || !(await rawRostersKeptSince(db, new Date(deps.now.getTime() - 7 * 86_400_000))));
  await saveSnapshot(db, {
    leagueId: HAWKS_LEAGUE,
    source: "fods",
    kind: "fods-rosters",
    periodKey: date,
    fetchedAt: read.rostersAt ?? read.myTeamAt,
    payload: { verified, ...(read.rosters ? { page: read.rosters } : {}), ...(read.rostersError ? { error: read.rostersError } : {}), ...(keepRaw ? { html: slimHtml(read.rostersHtml!) } : {}) },
  });
  // Every pick in the league with its protections, swaps and freezes (FODS's Pick Ledger, Dec 2026; one more page in
  // the same session). The trade ideas price and offer picks from the newest read (docs/TRADE-BRAINSTORM.md).
  const ledger = await readHawksPickLedger(db, { fods: deps.fods, date });
  // Every team's contract years, once a month (the League Index carries this season's salary only).
  let capTables = "cap tables not due";
  const withIds = read.rosters?.teams.filter((t) => t.teamId) ?? [];
  if (withIds.length && !(await capTablesReadSince(db, new Date(deps.now.getTime() - CAP_TABLES_EVERY_DAYS * 86_400_000)))) {
    capTables = await readCapTables(db, { fods: deps.fods, now: deps.now, teams: withIds, ...(deps.clock ? { clock: deps.clock } : {}) });
  }
  const payroll = read.myTeam.payroll !== undefined ? `$${(read.myTeam.payroll / 1e6).toFixed(3)}M` : "not shown";
  // The contracts board from the new salaries and the newest values (the league map's, else the plan's).
  let board: string;
  try {
    const b = await refreshContractBoard(db, { now: deps.now, ruleset: hawksConfig().ruleset, season: deps.season ?? env.nbaSeason(deps.now) });
    board = b ? `contracts board: ${b.cards.length} contracts, ${b.sell.length} to sell` : "no contracts board";
  } catch (e) {
    board = `contracts board failed: ${(e as Error).message}`;
  }
  // The 2027 offseason plan from the new board (docs/OFFSEASON-PLANNER.md).
  try {
    const o = await refreshOffseasonPlan(db, { now: deps.now, ruleset: hawksConfig().ruleset });
    if (o) board += `; offseason plan: ${o.rows.length} contracts, ${o.picks.length} picks, ${o.freeAgentCount} free agents`;
  } catch (e) {
    board += `; offseason plan failed: ${(e as Error).message}`;
  }
  // The living dynasty plan from the new board (docs/DYNASTY-PLAN.md).
  try {
    const { ruleset, dynastyFit } = hawksConfig();
    const d = await refreshDynastyPlan(db, { now: deps.now, ruleset, dynastyFit });
    if (d) board += `; dynasty plan: ${d.flip.status}`;
  } catch (e) {
    board += `; dynasty plan failed: ${(e as Error).message}`;
  }
  const from = read.myTeamFrom ? ` from the ${read.myTeam.team ?? "team's"} cap table (${read.myTeamProblem})` : "";
  return `My Team read (payroll ${payroll}, ${read.myTeam.units.reduce((s, u) => s + u.contracts.length, 0)} contracts${from}, billing ${read.myTeam.needBilling ? "needed" : "paid"}); Rosters page: ${read.rostersError ?? `${teams} franchises${verified ? "" : " (not all checked out)"}`}; ${ledger}; ${capTables}; ${board}`;
}

// The kind (`fods-pick-ledger`) and its reader for the ideas live with the brainstorm (`latestPickLedger`).
export { PICK_LEDGER_KIND };

/**
 * FODS's Pick Ledger (`fods-pick-ledger`): the parsed page, or, when it does not check out, the error and the slimmed
 * page to see why (the newest read with a page stays in force). A failure here never stops the salary read.
 */
export async function readHawksPickLedger(db: Db, deps: { fods: FodsBrowser; date: string }): Promise<string> {
  try {
    const l = await readPickLedger(deps.fods);
    await saveSnapshot(db, { leagueId: HAWKS_LEAGUE, source: "fods", kind: PICK_LEDGER_KIND, periodKey: deps.date, fetchedAt: l.at, payload: l.page ? { page: l.page } : { error: l.error, html: slimHtml(l.html) } });
    if (!l.page) return `pick ledger not used (${l.error})`;
    const terms = l.page.picks.filter((p) => p.swap || p.protected || p.frozen).length;
    return `pick ledger: ${l.page.picks.length} picks, ${l.page.encumbrances ?? terms} encumbrance${(l.page.encumbrances ?? terms) === 1 ? "" : "s"}`;
  } catch (e) {
    return `pick ledger failed (${(e as Error).message})`;
  }
}

/**
 * Another team's roster from Fantrax (archived as a `fantrax-roster` read "trade"), then its rest-of-season and
 * dynasty values (`hawks-team-values`), computed like the Hawks' own. The Fantrax connection closes before the sources load.
 */
export async function readHawksTeam(db: Db, deps: { teamId: string; now: Date; openFantrax: () => FantraxSession; sources: () => Promise<HawksSources> }): Promise<string> {
  const date = easternDay(deps.now);
  const fx = deps.openFantrax();
  let read: Awaited<ReturnType<typeof fetchTeamRosterInfo>>;
  try {
    read = await fetchTeamRosterInfo(fx.client, deps.teamId);
  } finally {
    await fx.close();
  }
  await archiveFantraxRoster(db, { data: read.data, date, now: deps.now, teamId: read.roster.teamId, read: "trade" });
  const { ruleset, fit, crosswalk, aliases, dynastyFit } = hawksConfig();
  const sources = await deps.sources();
  sources.ruleset = ruleset;
  const values = hawksTeamValues({ roster: read.roster, sources, fit, date, crosswalk, aliases, dynastyFit });
  await saveSnapshot(db, { leagueId: HAWKS_LEAGUE, source: "fantrax", kind: "hawks-team-values", periodKey: date, fetchedAt: deps.now, payload: { ...values, generatedAt: deps.now.toISOString(), teams: read.roster.teams } });
  return `${values.teamName}: ${values.ros.length} players valued${values.unmatched.length ? `; no ESPN match for ${values.unmatched.join(", ")}` : ""}`;
}

/**
 * A failed read in one line for the site, and whether it is FODS asking for a sign-in (an exception for Kyle). The
 * stored FODS login (`login`, by default FODS_USERNAME / FODS_PASSWORD) is cut out of the line whatever threw: the note
 * goes to the database, the site and the run log (audit BUG-159).
 */
export function readFailure(e: unknown, login: FodsLogin | undefined = fodsLogin()): { note: string; fodsSignIn?: boolean } {
  const f = failureOf(e);
  return { ...f, note: scrubLogin(f.note, login) };
}

function failureOf(e: unknown): { note: string; fodsSignIn?: boolean } {
  if (e instanceof MissingFodsCookieError) return { note: "No FODS login on Trigger.dev (Production): add FODS_USERNAME and FODS_PASSWORD (or FODS_COOKIE) (docs/SETUP.md §10)", fodsSignIn: true };
  if (e instanceof FodsSignInRefusedError || e instanceof FodsSignInStoppedError) return { note: `Nothing was read. ${e.message} (docs/SETUP.md §10)`, fodsSignIn: true };
  if (e instanceof FodsLoginRequiredError) return { note: `FODS asked for a sign-in, so nothing was read: add FODS_USERNAME / FODS_PASSWORD on Trigger.dev, or refresh FODS_COOKIE (docs/SETUP.md §10). ${e.message}`, fodsSignIn: true };
  if (e instanceof FodsMyTeamIncompleteError) return { note: `FODS's My Team page came back incomplete, so the salaries and the contracts board keep the last good read. ${e.message}` };
  if (e instanceof FodsBrowserUnavailableError || e instanceof FantraxBrowserUnavailableError) return { note: `Browserless could not open a browser, so nothing was read; ask again later. ${e.message}` };
  if (e instanceof MissingFantraxCookieError || e instanceof FantraxLoginRequiredError) return { note: `Fantrax asked for a sign-in, so nothing was read: refresh FANTRAX_COOKIE (docs/SETUP.md §8); the Hawks plan run raises it too. ${(e as Error).message}` };
  if (e instanceof MissingBrowserlessTokenError) return { note: e.message };
  if (e instanceof TeamRosterUnsupportedError) return { note: e.message };
  return { note: (e as Error).message ?? String(e) };
}

export interface ReadDeps {
  now?: () => Date;
  openFods: () => FodsBrowser & { close(): Promise<void> };
  openFantrax: () => FantraxSession;
  sources: () => Promise<HawksSources>;
  /**
   * One push to Kyle: an exception's first time (the FODS sign-in, by default; `about` names another, a failed FODS read,
   * with the page a tap opens).
   */
  notify?: (title: string, body: string, about?: { kind: string; path: string }) => Promise<void>;
  /** The stored FODS login, cut out of every note (default: FODS_USERNAME / FODS_PASSWORD, what `openFods` signs in with). */
  login?: FodsLogin;
  /**
   * The same-day refresh's league sweep (`league-refresh`, Kyle, Dec 3 2026): the nightly sweep without ESPN's news,
   * then the trades it covers (lib/hawks-refresh.ts); `failed` puts the trades it was asked for back to waiting.
   */
  refresh?: { sweep: (now: Date) => Promise<string>; failed?: (now: Date) => Promise<void> };
  /** The fee after a trade's push (lib/hawks-fees.ts): a fee FODS shows owed, a nudge due. */
  feeNotify?: (p: FeePush) => Promise<void>;
  /** The daily GM session's intake (`gm-session`, lib/gm-session.ts): the draft snapshot's id, the request's; the note. */
  gm?: (draftId: string | null, requestId: string) => Promise<string>;
}

const FANTRAX_TEAM_ID = /^[a-z0-9]{16}$/;

/**
 * A FODS salary read that failed for another reason than a sign-in (My Team incomplete, Browserless or FODS down, a
 * page error): one open exception, whatever the reason each night, so Kyle is pushed once while it lasts (Kyle, Nov 24
 * 2026, audit BUG-177). Informational: it holds nothing. The next good read closes it.
 */
export const FODS_READ_FAILED = "fods-read-failed";
const FODS_READ_FAILED_MESSAGE =
  "The FODS salary read is failing (not a sign-in), so the salaries, the contracts board and the offseason plan keep the last good read. The latest reason is beside the Cap tab's Read button; the next read that works closes this.";

/**
 * The request id in a `hawks-read` payload. The site starts the task over Trigger.dev's REST API with the payload as a
 * JSON string (`apps/web/lib/reads.ts`), and Trigger.dev delivers that string as it is, not parsed (Session 3x,
 * Oct 30 2026: the first "Read from FODS now" failed in 3 s, `payload.requestId` undefined), so a string is parsed
 * here; the SDK's own starts (`startStaleReads`, the executor pass) arrive as an object. No id: refused by name.
 */
export function readRequestIdOf(payload: unknown): string {
  let p: unknown = payload;
  if (typeof payload === "string") {
    try {
      p = JSON.parse(payload);
    } catch {
      throw new Error(`hawks-read: the payload is not JSON (${payload.slice(0, 60)})`);
    }
  }
  const id = p !== null && typeof p === "object" ? (p as { requestId?: unknown }).requestId : undefined;
  if (typeof id !== "string" || !id) throw new Error("hawks-read: the payload has no requestId");
  return id;
}

/** The salary read from FODS, and the sign-in and failed-read exceptions it closes when FODS let it in. */
async function capRead(db: Db, deps: ReadDeps, now: () => Date): Promise<string> {
  const fods = deps.openFods();
  let note: string;
  try {
    note = await readHawksCap(db, { fods, now: now() });
  } finally {
    await fods.close();
  }
  // The fees (Kyle, Dec 3 2026: "Trade + FODS"): what this read shows paid, a payroll rise with no trade behind it.
  note += `; ${await fodsFeeCheck(db, { now: now(), ...(deps.feeNotify ? { notify: deps.feeNotify } : {}) })}`;
  // FODS let the read in: the sign-in its exception was waiting for has happened (the stored login or a fresh
  // FODS_COOKIE), so it closes by itself instead of waiting on the Exceptions page (Nov 21 2026).
  const n = await resolveOpenExceptions(db, HAWKS_LEAGUE, "fods-login-required", "FODS read signed in again");
  if (n) note += `; closed ${n} FODS sign-in exception(s)`;
  const failed = await resolveOpenExceptions(db, HAWKS_LEAGUE, FODS_READ_FAILED, "FODS read worked again");
  if (failed) note += `; closed ${failed} failed FODS read exception(s)`;
  return note;
}

/**
 * The FODS pages a `fods-page` read may keep whole (Kyle, Dec 7 2026: the cloud drops G-League players, each on his
 * Approve; the owner's waive form had never been read): My Team, the G-League page, one player's page and his waive
 * form; on the baseball side (Dec 10 2026) the AAA league's read pages, saved with no league. GETs only, in the read-only browser (every POST refused), so a capture can never change anything on FODS.
 */
export const FODS_PAGE_KIND = "fods-page";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** The baseball side's read pages a capture may name (nothing there acts on a GET), and the query keys they take. */
const BASEBALL_READ_PAGES = ["activity", "bids/pending", "bids/history", "waivers", "trade-block", "calendar", "standings", "team-control", "team-options", "qualifying-offers", "arbitration", "draft-room", "rule5-draft", "rule5/eligible", "fypd-lottery", "free-agents", "player-database", "lineup", "league/irl-financials", "prospects", "trophy-room", "matchups", "rotations", "stats/hitting", "stats/pitching", "past-standings", "past-brackets"];
const BASEBALL_QUERY = "(league_id|year|transaction_type|team_id|sort|season|page|position|type|q|pos)=[A-Za-z0-9_%.-]*";
export const FODS_CAPTURE_PATHS: readonly RegExp[] = [
  /^\/nba\/my-team$/,
  /^\/nba\/gleague-fa$/,
  // The Pick Ledger (Dec 2026): a whole capture checks the nightly parser against the real page.
  /^\/nba\/pick-ledger(\?encumbered=1)?$/,
  new RegExp(`^/nba/player/${UUID}$`),
  new RegExp(`^/nba/waive\\?player=${UUID}$`),
  // The baseball side (Kyle, Dec 10 2026: his Gwinnett Stripers in the AAA league; docs/BASEBALL-DESK.md): a team's
  // roster, a player, and the league's read pages, with a plain query (league, year, type, team) at most.
  new RegExp(`^/baseball/(roster|player)/${UUID}$`),
  new RegExp(`^/baseball(/(${BASEBALL_READ_PAGES.join("|")}))?(\\?${BASEBALL_QUERY}(&${BASEBALL_QUERY})*)?$`),
];

/** A captured page's league: the baseball side's have none (no league row yet), the NBA side's are the Hawks'. */
export const captureLeague = (path: string): string | undefined => (path.startsWith("/baseball") ? undefined : HAWKS_LEAGUE);

/** The FODS path a `fods-page` request names, or a refusal: only the pages listed above, on FODS's own origin. */
export function fodsCapturePath(target: string | null | undefined): string {
  const t = (target ?? "").trim();
  if (!FODS_CAPTURE_PATHS.some((re) => re.test(t))) throw new Error(`not a FODS page a capture may read: ${t || "(none)"}`);
  return t;
}

/**
 * A captured page with the session's anti-forgery values cut (a hidden input or meta tag whose name or id says csrf /
 * token / nonce keeps its name, not its value) and the stored login cut, so nothing a session could reuse is kept.
 * Every `name` and `id` on the tag is looked at, not only the first (audit S-05: `<input id="x" name="csrf_token" ...>`
 * kept its value).
 */
export function scrubCapturedPage(html: string, login: FodsLogin | undefined): string {
  const secretName = /csrf|xsrf|token|nonce|authenticity/i;
  const cut = (tag: string) =>
    [...tag.matchAll(/(?:^|[\s"'])(?:name|id)\s*=\s*(["'])([^"']*)\1/gi)].some((m) => secretName.test(m[2]!)) ? tag.replace(/\b(value|content)\s*=\s*(["'])[^"']*\2/gi, '$1="[cut]"') : tag;
  return scrubLogin(html.replace(/<input\b[^>]*>/gi, cut).replace(/<meta\b[^>]*>/gi, cut), login);
}

/** One FODS page kept whole (`fods-page`), for building a write against FODS's real form. */
async function capturePage(db: Db, deps: ReadDeps, target: string | null, now: () => Date): Promise<string> {
  const path = fodsCapturePath(target);
  const fods = deps.openFods();
  try {
    const page = await fods.get(new URL(path, FODS_ORIGIN).toString());
    const finalPath = (() => {
      const u = new URL(page.finalUrl, FODS_ORIGIN);
      return `${u.pathname}${u.search}`;
    })();
    if (page.status >= 400) throw new Error(`FODS answered HTTP ${page.status} for ${path}`);
    const html = scrubCapturedPage(page.html, deps.login ?? fodsLogin());
    await saveSnapshot(db, { leagueId: captureLeague(path), source: "fods", kind: FODS_PAGE_KIND, periodKey: path, fetchedAt: now(), payload: { path, finalPath, status: page.status, html } });
    const forms = [...html.matchAll(/<form\b[^>]*\baction\s*=\s*["']([^"']*)["']/gi)].map((m) => m[1]!.replace(new RegExp(UUID, "g"), "<id>"));
    return `kept ${path} (HTTP ${page.status}${finalPath !== path ? `, ended at ${finalPath}` : ""}, ${Math.round(html.length / 1024)} KB; forms: ${forms.length ? [...new Set(forms)].join(", ") : "none"})`;
  } finally {
    await fods.close();
  }
}

/** Run one request: claim it (once), read, close it with what was found or why not. Never throws for a failed read. */
export async function runReadRequest(db: Db, id: string, deps: ReadDeps): Promise<{ status: "done" | "failed" | "skipped"; note: string; request?: ReadRequest }> {
  const now = deps.now ?? (() => new Date());
  const req = await claimReadRequest(db, id, now());
  if (!req) return { status: "skipped", note: "not pending (already started, finished, or unknown)" };
  try {
    let note: string;
    if (req.kind === "fods-cap") {
      note = await capRead(db, deps, now);
    } else if (req.kind === "fantrax-team") {
      if (!req.target || !FANTRAX_TEAM_ID.test(req.target)) throw new Error(`not a Fantrax team id: ${req.target ?? "(none)"}`);
      note = await readHawksTeam(db, { teamId: req.target, now: now(), openFantrax: deps.openFantrax, sources: deps.sources });
    } else if (req.kind === FODS_PAGE_KIND) {
      note = await capturePage(db, deps, req.target, now);
    } else if (req.kind === GM_REQUEST_KIND) {
      // The daily GM session's output (docs/GM-SESSION.md): no page is read; the intake checks and records it.
      if (!deps.gm) throw new Error("this runner has no GM session intake");
      note = await deps.gm(req.target, req.id);
    } else if (req.kind === "league-refresh") {
      if (!deps.refresh) throw new Error("this runner has no league sweep for a refresh");
      // The salaries first, which the sweep checks every trade idea with; their failure is noted (the nightly read raises
      // it), and the sweep stands on Fantrax as at night.
      let cap: string;
      try {
        cap = await capRead(db, deps, now);
      } catch (e) {
        cap = `salaries not read (${readFailure(e, deps.login ?? fodsLogin()).note})`;
      }
      note = `${cap}; ${await deps.refresh.sweep(now())}`;
    } else throw new Error(`unknown read kind ${req.kind}`);
    await finishReadRequest(db, id, { ok: true, note, now: now() });
    return { status: "done", note, request: req };
  } catch (e) {
    const f = readFailure(e, deps.login ?? fodsLogin());
    await finishReadRequest(db, id, { ok: false, note: f.note, now: now() });
    if (req.kind === "league-refresh") await deps.refresh?.failed?.(now()).catch(() => undefined);
    if (f.fodsSignIn) {
      // Not blocking: a stale FODS cookie stops the salary reads, never the lineups.
      // A refused login carries its tag, so no job types it again while this is open (audit R-05; lib/fods-session.ts).
      // On hold already: the exception that holds it is open, and Kyle was told then.
      const raised = e instanceof FodsSignInHeldError ? { created: false } : await raiseException(db, { leagueId: HAWKS_LEAGUE, kind: "fods-login-required", message: fodsSignInMessage(e, f.note), blocks: false });
      if (raised.created) await deps.notify?.("Hawks: FODS needs a sign-in", `The salary read could not sign in to FODS: ${f.note} Lineups are not affected.`).catch(() => undefined);
    } else if (req.kind === "fods-cap") {
      // Not a sign-in: told once while it lasts instead of only in the request's note (audit BUG-177). Not blocking.
      const raised = await raiseException(db, { leagueId: HAWKS_LEAGUE, kind: FODS_READ_FAILED, message: FODS_READ_FAILED_MESSAGE, blocks: false });
      if (raised.created) {
        await deps
          .notify?.("Hawks: the FODS salary read failed", `${f.note} The salaries, the contracts board and the offseason plan keep the last good read until a read works. Lineups are not affected.`, { kind: FODS_READ_FAILED, path: `/l/${HAWKS_LEAGUE}/cap` })
          .catch(() => undefined);
      }
    }
    return { status: "failed", note: f.note, request: req };
  }
}

export type MintTaskToken = (taskId: string, expiresAt: Date) => Promise<string>;
/** A multi-use token that may start `taskId` and nothing else, signed inside the run with the environment's key. */
export const mintReadToken: MintTaskToken = (taskId, expiresAt) => auth.createTriggerPublicToken(taskId, { expirationTime: expiresAt, multipleUse: true });

/** Store a fresh start token for `hawks-read`. Never throws: without one, requests wait for the quarter-hour pass. */
export async function armReadToken(db: Db, opts: { now?: Date; mint?: MintTaskToken; warn?: (message: string, data: Record<string, unknown>) => void } = {}): Promise<boolean> {
  try {
    const expiresAt = new Date((opts.now ?? new Date()).getTime() + READ_TOKEN_TTL_MS);
    await saveTaskToken(db, { taskId: HAWKS_READ, token: await (opts.mint ?? mintReadToken)(HAWKS_READ, expiresAt), expiresAt });
    return true;
  } catch (e) {
    opts.warn?.("read token not stored; requests wait for the quarter-hour pass", { error: (e as Error).message });
    return false;
  }
}

/** Start the requests nobody started (the site's start failed, or there was no token). */
export async function startStaleReads(db: Db, start: (requestId: string) => Promise<unknown>, opts: { now?: Date } = {}): Promise<string[]> {
  const started: string[] = [];
  for (const r of await stalePendingReads(db, { now: opts.now })) {
    try {
      await start(r.id);
      started.push(r.id);
    } catch {
      // the next pass tries again
    }
  }
  return started;
}
