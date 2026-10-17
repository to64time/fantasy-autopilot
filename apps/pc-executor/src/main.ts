/**
 * The executor that runs on Kyle's own machine (Kyle's decision: Yahoo moves come from his browser,
 * not a cloud IP). It reads the ledger in Supabase, acts on Yahoo through a persistent Chromium
 * profile he signed in to once, and writes back what the re-read showed.
 *
 *   pnpm --filter @fa/pc-executor start login            open the window; sign in to Yahoo once
 *   pnpm --filter @fa/pc-executor start read --week 7    import all 12 rosters as a roster-import snapshot
 *   ... read --week 7 --market-psv market_w7.psv       also store Yahoo's ranks (ATMFL's scripts/yahoo_market.js psv) as a market snapshot
 *   pnpm --filter @fa/pc-executor start run              execute approved (submitted) moves once
 *   pnpm --filter @fa/pc-executor start run --loop 300   ...then every 5 minutes until stopped; in the loop the rosters are
 *                                                        re-imported when the latest import is older than --reimport-hours
 *                                                        (default 6) or from another week (item E: Yahoo's projection
 *                                                        scored beside ours needs a fresh number before every kickoff)
 *
 * Environment: DATABASE_URL (Supabase), YAHOO_PROFILE_DIR (default ./.yahoo-profile, gitignored),
 * SEASON (2026), optional CHROME_PATH, HEADLESS=1. No Yahoo password anywhere.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { and, desc, eq, sql } from "drizzle-orm";
import { leagues, openPostgres, raiseException, snapshots } from "@fa/db";
import { LoginRequiredError, executeSubmitted, importRosters, latestImport, leagueUrl, parseMarketPsv, resolveMarket, saveMarketSnapshot } from "@fa/connector-yahoo";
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

/** Open the ledger and prove it answers before any browser opens: a bad connection string must never cost a Yahoo page load. */
async function requireDb() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (see docs/SETUP.md)");
  const handle = openPostgres(url);
  try {
    await handle.db.execute(sql`select 1`);
    const row = await handle.db.select({ id: leagues.id }).from(leagues).where(eq(leagues.id, leagueCfg!.id)).limit(1);
    if (row.length === 0) throw new Error(`league ${leagueCfg!.id} is not in the database yet: run \`pnpm db:seed\` first (docs/SETUP.md §1)`);
  } catch (e) {
    await handle.close().catch(() => undefined);
    throw e;
  }
  return handle;
}

type Db = Awaited<ReturnType<typeof requireDb>>["db"];

async function readRosters(db: Db, week: number): Promise<void> {
  const teams = Array.from({ length: Number(values.teams) }, (_, i) => i + 1);
  const r = await importRosters(db, browser, { ref, teams, leagueId: leagueCfg!.id, period: { season, week }, ruleset, index });
  console.log(`imported ${r.teams} rosters -> snapshot ${r.snapshotId}; ${r.problems.length} with problems; ${r.detectedOverrides.length} manual override(s) detected`);
  for (const p of r.problems) console.error(`  team ${p.team}:`, p.unresolved, p.violations);
  for (const o of r.detectedOverrides) console.log(`  override: ${o.playerId} ${o.from} -> ${o.to}`);
  for (const c of r.confirmed) console.log(`  confirmed from the page: ${c.type} ${c.actionId}`);
  console.log(`  ${r.tradeOffers.length} trade offer(s) pending on the team page${r.tradeOffers.length ? " (the next plan grades them)" : ""}`);
  for (const o of r.tradeOffers) console.log(`  offer ${o.id}: team ${o.otherTeam ?? "?"} give ${o.give.join(", ") || "-"} get ${o.get.join(", ") || "-"}${o.unresolved.length ? ` unresolved ${o.unresolved.join(", ")}` : ""}${o.reviewUrl ? "" : " (no review link)"}`);
}

/** The week the planner is working on: --week, else the latest recorded plan's. */
async function currentWeek(db: Db): Promise<number | undefined> {
  if (values.week) return Number(values.week);
  const rows = await db.select({ periodKey: snapshots.periodKey }).from(snapshots).where(and(eq(snapshots.leagueId, leagueCfg!.id), eq(snapshots.kind, "plan"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const m = rows[0]?.periodKey?.match(/^(\d{4})-w(\d{2})$/);
  return m && Number(m[1]) === season ? Number(m[2]) : undefined;
}

/**
 * In the loop: re-import the rosters when the latest import is older than --reimport-hours or from another week, so
 * the source log carries Yahoo's current number before each kickoff (and the planner sees the rosters as they are).
 */
async function reimportIfStale(db: Db): Promise<void> {
  const hours = Number(values["reimport-hours"]);
  if (!(hours > 0)) return;
  const week = await currentWeek(db);
  if (!week) return;
  const latest = await latestImport(db, leagueCfg!.id);
  const key = `${season}-w${String(week).padStart(2, "0")}`;
  const ageHours = latest ? (Date.now() - latest.fetchedAt.getTime()) / 3_600_000 : Infinity;
  if (latest && latest.periodKey === key && ageHours < hours) return;
  console.log(`${new Date().toISOString()} re-importing rosters for week ${week}: latest import ${latest ? `${latest.periodKey} ${ageHours.toFixed(1)} h old` : "none"}`);
  await readRosters(db, week);
}

async function once(opts: { loop: boolean } = { loop: false }): Promise<void> {
  const { db, close } = await requireDb();
  try {
    if (command === "read") {
      if (!values.week) throw new Error("--week is required for read");
      await readRosters(db, Number(values.week));
      if (values["market-psv"]) {
        // Yahoo's market (preseason / current ranks) from the psv ATMFL's browser script writes; the HTML parser waits for a capture.
        const week = Number(values.week);
        const market = resolveMarket(parseMarketPsv(readFileSync(values["market-psv"], "utf8")), index, { season, week, fetchedAt: new Date(), source: "atmfl-psv" });
        const id = await saveMarketSnapshot(db, leagueCfg!.id, market);
        console.log(`market: ${market.rows.length} players ranked -> snapshot ${id}; ${market.unresolved.length} unresolved`);
        for (const u of market.unresolved) console.error(`  market: ${u.name} (${u.owner}): ${u.reason}`);
      }
    } else {
      if (opts.loop) {
        // A bad Yahoo page (maintenance, rate limit) must not stop the loop: the approved moves still run.
        try {
          await reimportIfStale(db);
        } catch (e) {
          if (e instanceof LoginRequiredError) throw e;
          console.error(`${new Date().toISOString()} roster re-import failed, continuing: ${(e as Error).message}`);
        }
      }
      const week = values.week ? Number(values.week) : await currentWeek(db);
      const report = await executeSubmitted(db, browser, { leagueId: leagueCfg!.id, ref, season, ruleset, index, currentWeek: week });
      console.log(`${new Date().toISOString()} considered ${report.considered} approved move(s)`);
      for (const r of report.results) console.log(`  ${r.outcome.padEnd(9)} ${r.type} ${r.actionId}: ${r.note}`);
      // A confirmed write changed the roster: re-read it now, so the next plan (a T-90 an hour later) starts from what
      // Yahoo shows, not from the import taken before the save.
      if (week && report.results.some((r) => r.outcome === "confirmed")) {
        try {
          await readRosters(db, week);
        } catch (e) {
          if (e instanceof LoginRequiredError) throw e;
          console.error(`${new Date().toISOString()} roster re-read after the save failed, continuing: ${(e as Error).message}`);
        }
      }
    }
  } catch (e) {
    if (e instanceof LoginRequiredError) {
      await raiseException(db, { leagueId: leagueCfg!.id, kind: "login-challenge", message: e.message });
      console.error(e.message);
    } else throw e;
  } finally {
    await close();
  }
}

try {
  if (command === "login") {
    const ok = await browser.waitForLogin(`${leagueUrl(ref)}/${ref.team}`);
    console.log(ok ? "Signed in: the profile now holds your Yahoo session." : "Timed out waiting for a signed-in team page.");
  } else if (command === "read" || command === "run") {
    const every = values.loop ? Number(values.loop) : 0;
    await once({ loop: every > 0 });
    while (every > 0) {
      await new Promise((r) => setTimeout(r, every * 1000));
      // In the loop a pass that throws (the database or the network gone for a moment) is logged and tried again on the
      // next interval: the game-day loop must not end on one bad pass. A one-shot command still fails loudly.
      try {
        await once({ loop: true });
      } catch (e) {
        console.error(`${new Date().toISOString()} the pass failed, trying again in ${every} s: ${(e as Error).message}`);
      }
    }
  } else {
    throw new Error(`unknown command ${command}; use login, read or run`);
  }
} finally {
  await browser.close();
}
