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
 *   pnpm --filter @fa/pc-executor start run --loop 300   ...then every 5 minutes until stopped; in the loop the rosters are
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
 * Environment: DATABASE_URL (Supabase), YAHOO_PROFILE_DIR (default ./.yahoo-profile, gitignored),
 * SEASON (2026), optional CHROME_PATH, HEADLESS=1, YAHOO_SESSION_KEY (export-session). No Yahoo password anywhere.
 */
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { eq, sql } from "drizzle-orm";
import { currentLease, leagues, openPostgres, ownStoppedLease, releaseLease, resolveOpenExceptions, saveExportedSession } from "@fa/db";
import { type PassContext, leagueUrl, parseMarketPsv, readPass, resolveMarket, runPass, sealSession, teamPageUrl, yahooCookieCount } from "@fa/connector-yahoo";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { PlaywrightYahooBrowser } from "./playwright-browser";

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
    season: { type: "string", default: process.env.SEASON ?? "2026" },
    teams: { type: "string", default: "12" },
    "reimport-hours": { type: "string", default: "6" },
    "market-psv": { type: "string" },
  },
});
const command = positionals[0] ?? "run";
const season = Number(values.season);
const leagueCfg = (JSON.parse(readFileSync("leagues/leagues.json", "utf8")) as { leagues: Array<{ id: string; myTeam: number; rulesetPath: string }> }).leagues.find((l) => l.id === values.league);
if (!leagueCfg) throw new Error(`league ${values.league} is not in leagues/leagues.json`);
const ref = { leagueId: process.env.YAHOO_LEAGUE_ID ?? "751011", team: leagueCfg.myTeam };
const ruleset = requireRuleset(JSON.parse(readFileSync(leagueCfg.rulesetPath, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(season));
const browser = new PlaywrightYahooBrowser({
  profileDir: process.env.YAHOO_PROFILE_DIR ?? ".yahoo-profile",
  headless: process.env.HEADLESS === "1",
  executablePath: process.env.CHROME_PATH,
});
const holder = `pc:${hostname()}:${process.pid}`;

/** Open the ledger and prove it answers before any browser opens: a bad connection string must never cost a Yahoo page load. */
async function requireDb() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (see docs/SETUP.md)");
  const handle = openPostgres(url);
  try {
    await handle.db.execute(sql`select 1`);
    const row = await handle.db.select({ id: leagues.id }).from(leagues).where(eq(leagues.id, leagueCfg!.id)).limit(1);
    if (row.length === 0) throw new Error(`league ${leagueCfg!.id} is not in the database yet: run \`pnpm db:seed\` first (docs/SETUP.md §1)`);
    // The lease and session tables came with migration 0002: say so plainly instead of failing on a missing relation.
    const [tables] = (await handle.db.execute(sql`select to_regclass('public.executor_leases') is not null as leases, to_regclass('public.browser_sessions') is not null as sessions`)) as unknown as Array<{ leases: boolean; sessions: boolean }>;
    if (!tables?.leases || !tables?.sessions) throw new Error("the database is missing the executor tables: run GitHub → Actions → Set up database (or `pnpm db:seed`) first (docs/SETUP.md §8)");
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

function passContext(db: Db): PassContext {
  const teams = Array.from({ length: Number(values.teams) }, (_, i) => i + 1);
  return { db, browser, leagueId: leagueCfg!.id, ref, season, ruleset, index, teams, holder, log: (l) => console.log(l), error: (l) => console.error(l) };
}

async function once(opts: { loop: boolean } = { loop: false }): Promise<void> {
  const { db, close } = await requireDb();
  try {
    await releaseOwnStoppedLease(db);
    const ctx = passContext(db);
    if (command === "read") {
      if (!values.week) throw new Error("--week is required for read");
      const week = Number(values.week);
      // Yahoo's market (preseason / current ranks) from the psv ATMFL's browser script writes; the HTML parser waits for a capture.
      const market = values["market-psv"] ? resolveMarket(parseMarketPsv(readFileSync(values["market-psv"], "utf8")), index, { season, week, fetchedAt: new Date(), source: "atmfl-psv" }) : undefined;
      const r = await readPass(ctx, week, market);
      if (r.outcome !== "done" && !opts.loop) process.exitCode = 1;
    } else {
      // In the loop a bad Yahoo page (maintenance, rate limit) must not stop the moves: runPass logs a failed re-import and goes on.
      const r = await runPass(ctx, { week: values.week ? Number(values.week) : undefined, reimportHours: opts.loop ? Number(values["reimport-hours"]) : undefined });
      if (r.outcome !== "done" && !opts.loop) process.exitCode = 1;
    }
  } finally {
    await close();
  }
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

/** Seal this profile's signed-in Yahoo session into the database for the cloud browser (docs/SETUP.md §8). */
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
    const ok = await browser.waitForLogin(`${leagueUrl(ref)}/${ref.team}`);
    console.log(ok ? "Signed in: the profile now holds your Yahoo session." : "Timed out waiting for a signed-in team page.");
    if (ok) await resolveAfterLogin();
  } else if (command === "export-session") {
    await exportSession();
  } else if (command === "read" || command === "run") {
    const every = values.loop ? Number(values.loop) : 0;
    if (every <= 0) await once();
    // In the loop a pass that throws (the database or the network gone for a moment), the first one included, is logged
    // and tried again on the next interval: the game-day loop must not end on one bad pass. A one-shot command still
    // fails loudly.
    for (let first = true; every > 0; first = false) {
      if (!first) await new Promise((r) => setTimeout(r, every * 1000));
      try {
        await once({ loop: true });
      } catch (e) {
        console.error(`${new Date().toISOString()} the pass failed, trying again in ${every} s: ${(e as Error).message}`);
      }
    }
  } else {
    throw new Error(`unknown command ${command}; use login, read, run or export-session`);
  }
} finally {
  await browser.close();
}
