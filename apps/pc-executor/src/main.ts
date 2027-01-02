/**
 * The executor that runs on Kyle's own machine. It reads the ledger in Supabase, acts on Yahoo through a persistent
 * Chromium profile he signed in to once, and writes back what the re-read showed. The pass itself is shared with the
 * cloud browser (`@fa/connector-yahoo` readPass / runPass) and holds the league's executor lease, so the PC and the
 * cloud never act at the same time.
 *
 *   pnpm --filter @fa/pc-executor start login            open the window; sign in to Yahoo once
 *   pnpm --filter @fa/pc-executor start read --week 7    import all 12 rosters as a roster-import snapshot
 *   ... read --week 7 --market-psv market_w7.psv       also store Yahoo's ranks (ATMFL's scripts/yahoo_market.js psv) as a market snapshot
 *   pnpm --filter @fa/pc-executor start run              execute approved (submitted) moves once
 *   pnpm --filter @fa/pc-executor start run --loop 300   ...then every 5 minutes until stopped, and at once when a move is
 *                                                        approved (the ledger is checked every --wake-seconds, default 15;
 *                                                        0 turns it off); in the loop the rosters are
 *                                                        re-imported when the latest import is older than --reimport-hours
 *                                                        (default 6) or from another week (item E: Yahoo's projection
 *                                                        scored beside ours needs a fresh number before every kickoff)
 *   pnpm --filter @fa/pc-executor start export-session   seal this profile's Yahoo session for the cloud browser
 *                                                        (needs YAHOO_SESSION_KEY)
 *
 * One command at a time: the profile can only be open in one process, so stop a running loop (Ctrl+C) before `login`,
 * `read`, `run` or `export-session`. A second command meets the open profile, stops before any move and leaves the
 * approved moves as they are.
 *
 * Environment: DATABASE_URL (Supabase), YAHOO_PROFILE_DIR (default ./.yahoo-profile, gitignored), optional SEASON
 * (default: the date's NFL season), CHROME_PATH, HEADLESS=1, YAHOO_SESSION_KEY (export-session). The Yahoo league id is
 * the league row's (`platformLeagueId`, from leagues.json by Set up database; YAHOO_LEAGUE_ID only when neither has
 * one). A pass needs the season's crosswalk (`pnpm crosswalk:build`). No Yahoo password anywhere. Audit BUG-041.
 */
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { eq, sql } from "drizzle-orm";
import { approvedSinceLastPass, currentLease, leagues, openPostgres, ownLeaguePause, ownStoppedLease, releaseLease, resolveOpenExceptions, saveExportedSession } from "@fa/db";
import { type PassContext, leagueUrl, parseMarketPsv, readPass, resolveMarket, runPass, scheduleWeek, sealSession, teamPageUrl, yahooCookieCount } from "@fa/connector-yahoo";
import { type PlayerIndex, fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { PlaywrightYahooBrowser } from "./playwright-browser";
import { parseExecutorArgs } from "./args";
import { SetupError, type Wake, loopEvery } from "./loop";
import { recordExecutorVersion, recordVersionIfDue } from "./version";
import { outcomeNotifier, passWithPushes } from "./outcomes";
import { crosswalkGate, defaultSeason, seasonNote, yahooLeagueId } from "./season";

// Relative paths (leagues/, fixtures/, .yahoo-profile/, .env) are the repo root's, whichever directory
// `pnpm --filter @fa/pc-executor start` is launched from.
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
process.chdir(repoRoot);
// A gitignored .env in the repo root holds DATABASE_URL on the PC (docs/SETUP.md §7). Shell variables win.
if (existsSync(join(repoRoot, ".env"))) process.loadEnvFile(join(repoRoot, ".env"));

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    week: { type: "string" },
    loop: { type: "string" },
    league: { type: "string", default: "hypeseason" },
    season: { type: "string", default: defaultSeason(process.env.SEASON, new Date()) },
    teams: { type: "string", default: "12" },
    "reimport-hours": { type: "string", default: "6" },
    "wake-seconds": { type: "string", default: "15" },
    "market-psv": { type: "string" },
  },
});
const command = positionals[0] ?? "run";
// Checked before the league file, the browser or the database is opened: a typo stops here (audit R-25).
const args = parseExecutorArgs(command, values);
const season = args.season;
const leagueCfg = (JSON.parse(readFileSync("leagues/leagues.json", "utf8")) as { leagues: Array<{ id: string; myTeam: number; rulesetPath: string; platformLeagueId?: string }> }).leagues.find((l) => l.id === values.league);
if (!leagueCfg) throw new Error(`league ${values.league} is not in leagues/leagues.json`);
// The file's id until the database is read (`login` never reads it); `requireDb` sets the league row's.
const ref = { leagueId: yahooLeagueId(leagueCfg.id, { file: leagueCfg.platformLeagueId, env: process.env.YAHOO_LEAGUE_ID }), team: leagueCfg.myTeam };
const ruleset = requireRuleset(JSON.parse(readFileSync(leagueCfg.rulesetPath, "utf8")));
const note = seasonNote(season, new Date());
if (note) console.log(note);
// The season's crosswalk, read when the first pass needs it (`crosswalkGate`): missing, a pass refuses unless the league
// is paused for the offseason.
let index: PlayerIndex | undefined;
let idleSaid = false;
const browser = new PlaywrightYahooBrowser({
  profileDir: process.env.YAHOO_PROFILE_DIR ?? ".yahoo-profile",
  headless: process.env.HEADLESS === "1",
  executablePath: process.env.CHROME_PATH,
});
const holder = `pc:${hostname()}:${process.pid}`;
const versionState: { lastAt?: number } = {};

/** Open the ledger and prove it answers before any browser opens: a bad connection string must never cost a Yahoo page load. */
async function requireDb() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new SetupError("DATABASE_URL is not set (see docs/SETUP.md)");
  const handle = openPostgres(url);
  try {
    await handle.db.execute(sql`select 1`);
    const row = await handle.db.select({ id: leagues.id, platformLeagueId: leagues.platformLeagueId }).from(leagues).where(eq(leagues.id, leagueCfg!.id)).limit(1);
    if (row.length === 0) throw new SetupError(`league ${leagueCfg!.id} is not in the database yet: run \`pnpm db:seed\` first (docs/SETUP.md §1)`);
    // The league row's Yahoo id: a new season's league moves with Set up database, not with this PC (audit BUG-041).
    ref.leagueId = yahooLeagueId(leagueCfg!.id, { row: row[0]!.platformLeagueId, file: leagueCfg!.platformLeagueId, env: process.env.YAHOO_LEAGUE_ID });
    // The lease and session tables came with migration 0003: say so plainly instead of failing on a missing relation.
    const [tables] = (await handle.db.execute(sql`select to_regclass('public.executor_leases') is not null as leases, to_regclass('public.browser_sessions') is not null as sessions`)) as unknown as Array<{ leases: boolean; sessions: boolean }>;
    if (!tables?.leases || !tables?.sessions) throw new SetupError("the database is missing the executor tables: run GitHub → Actions → Set up database (or `pnpm db:seed`) first (docs/SETUP.md §9)");
  } catch (e) {
    await handle.close().catch(() => undefined);
    throw e;
  }
  return handle;
}

type Db = Awaited<ReturnType<typeof requireDb>>["db"];

/**
 * A lease left by an earlier run of this executor on this PC that was stopped mid-pass (Ctrl+C, a closed window, Task
 * Scheduler): released now instead of waiting up to 15 minutes. Only this machine's own holders, and only when that
 * process is gone; a live one (or a reused pid) is left alone, and the cloud's lease is never touched.
 */
async function releaseOwnStoppedLease(db: Db): Promise<void> {
  const lease = await currentLease(db, leagueCfg!.id);
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code !== "ESRCH";
    }
  };
  if (!lease || !ownStoppedLease(lease, { host: hostname(), pid: process.pid }, alive)) return;
  await releaseLease(db, leagueCfg!.id, lease.holder);
  console.log(`released the lease left by a stopped run on this PC (${lease.holder})`);
}

function passContext(db: Db, index: PlayerIndex): PassContext {
  const teams = Array.from({ length: args.teams }, (_, i) => i + 1);
  // A new season with no plan yet: the schedule's upcoming week, from nflverse (cached in data/raw), so the loop's first
  // re-import happens by itself (audit BUG-067).
  const week = () => scheduleWeek(season, new Date(), { cacheDir: process.env.DATA_RAW_DIR ?? "data/raw" });
  return { db, browser, leagueId: leagueCfg!.id, ref, season, ruleset, index, teams, holder, scheduleWeek: week, log: (l) => console.log(l), error: (l) => console.error(l) };
}

/** The season's crosswalk for a pass, or undefined to skip it (the file not built and the league paused as a whole). */
async function crosswalkFor(db: Db): Promise<PlayerIndex | undefined> {
  if (index) return index;
  const path = fixtureCrosswalkPath(season);
  if (crosswalkGate(season, path, !!(await ownLeaguePause(db, leagueCfg!.id))) === "idle") {
    if (!idleSaid) console.log(`${leagueCfg!.id} is paused for the offseason and the ${season} crosswalk is not built yet: no pass until it is (pnpm crosswalk:build) and the league is unpaused.`);
    idleSaid = true;
    return undefined;
  }
  index = indexFromCrosswalkFile(path);
  return index;
}

async function once(opts: { loop: boolean } = { loop: false }): Promise<void> {
  const { db, close } = await requireDb();
  try {
    await releaseOwnStoppedLease(db);
    // Which code this is, for the watchdog and the System page (version.ts, audit X-01): at the start, then every 6 hours.
    if (command === "run") await recordVersionIfDue(versionState, { now: new Date(), host: hostname(), leagueId: leagueCfg!.id, record: (v) => recordExecutorVersion(db, v), log: (l) => console.log(l) });
    const crosswalk = await crosswalkFor(db);
    if (!crosswalk) return;
    const ctx = passContext(db, crosswalk);
    if (command === "read") {
      const week = args.week!;
      // Yahoo's market (preseason / current ranks) from the psv ATMFL's browser script writes; the HTML parser waits for a capture.
      const market = values["market-psv"] ? resolveMarket(parseMarketPsv(readFileSync(values["market-psv"], "utf8")), crosswalk, { season, week, fetchedAt: new Date(), source: "atmfl-psv" }) : undefined;
      const r = await readPass(ctx, week, market);
      if (r.outcome !== "done" && !opts.loop) process.exitCode = 1;
    } else {
      // In the loop a bad Yahoo page (maintenance, rate limit) must not stop the moves: runPass logs a failed re-import and goes on.
      // The moves fill a shared report, told however the pass ends: a save followed by a sign-in page or a lost lease on the
      // next move still gets its "Saved on Yahoo" push (audit BUG-013).
      const notify = outcomeNotifier(db, { env: process.env, leagueId: ctx.leagueId, error: (l) => console.error(l) });
      const r = await passWithPushes(
        notify,
        (report, onMovesDone) => runPass(ctx, { week: args.week, reimportHours: opts.loop ? args.reimportHours : undefined, report, onMovesDone }),
        (l) => console.error(l),
      );
      if (r.outcome !== "done" && !opts.loop) process.exitCode = 1;
    }
  } finally {
    await close();
  }
}

/**
 * `run --loop`: between passes, ask the ledger whether Kyle approved a move since the latest pass started, so his
 * Approve is carried out within seconds instead of at the next interval. One connection for the loop's life
 * (postgres-js reconnects after an idle drop); without DATABASE_URL the first pass already stopped the loop.
 */
let wakeHandle: ReturnType<typeof openPostgres> | undefined;
function approvalWake(): Wake | undefined {
  const every = args.wakeSeconds;
  const url = process.env.DATABASE_URL;
  if (command !== "run" || !(every > 0) || !url) return undefined;
  return { everySeconds: every, check: () => approvedSinceLastPass((wakeHandle ??= openPostgres(url)).db, leagueCfg!.id) };
}

/**
 * After a signed-in team page loaded in this profile: resolve the league's open login-challenge exceptions, so the
 * moves they held run on the next pass.
 */
async function resolveSignInExceptions(db: Db, resolution: string): Promise<void> {
  const n = await resolveOpenExceptions(db, leagueCfg!.id, "login-challenge", resolution);
  if (n) console.log(`Resolved ${n} sign-in exception(s); waiting moves run on the next pass.`);
}

/** `login`: the same, opening the database itself, and saying so if it cannot. */
async function resolveAfterLogin(): Promise<void> {
  try {
    const { db, close } = await requireDb();
    try {
      await resolveSignInExceptions(db, "signed in again on the PC (login)");
    } finally {
      await close();
    }
  } catch (e) {
    console.error(`Could not check for a sign-in exception (${(e as Error).message}); if one is open, resolve it on the site's Exceptions page.`);
  }
}

/** Seal this profile's signed-in Yahoo session into the database for the cloud browser (docs/SETUP.md §9). */
async function exportSession(): Promise<void> {
  const key = process.env.YAHOO_SESSION_KEY;
  sealSession({ cookies: [], origins: [] }, key); // fails now, before any page load, when the key is missing or short
  const { db, close } = await requireDb();
  try {
    const exported = await browser.exportSession(teamPageUrl(ref, ref.team));
    if (!exported) {
      console.error("Yahoo did not show your team page signed in. Run `login` first, then export-session again.");
      process.exitCode = 1;
      return;
    }
    await saveExportedSession(db, { platform: "yahoo", sealed: sealSession(exported.state, key), userAgent: exported.userAgent });
    console.log(`Exported: ${yahooCookieCount(exported.state)} Yahoo cookies, sealed; user agent ${exported.userAgent}.`);
    // A signed-in page just loaded: the sign-in a login-challenge exception was waiting for has happened.
    await resolveSignInExceptions(db, "signed in again on the PC; fresh session exported");
  } finally {
    await close();
  }
}

try {
  if (command === "login") {
    const outcome = await browser.waitForLogin(`${leagueUrl(ref)}/${ref.team}`);
    console.log(
      outcome === "signed-in"
        ? "Signed in: the profile now holds your Yahoo session."
        : outcome === "closed"
          ? "The window was closed before a signed-in team page loaded; run login again to sign in."
          : "Timed out waiting for a signed-in team page.",
    );
    if (outcome === "signed-in") await resolveAfterLogin();
  } else if (command === "export-session") {
    await exportSession();
  } else if (command === "read" || command === "run") {
    const every = args.loop;
    // A one-shot command fails loudly; the loop logs a pass that throws and tries again (loop.ts).
    if (every > 0) await loopEvery(every, () => once({ loop: true }), { wake: approvalWake() });
    else await once();
  } else {
    throw new Error(`unknown command ${command}; use login, read, run or export-session`);
  }
} finally {
  await wakeHandle?.close().catch(() => undefined);
  await browser.close();
}
