/**
 * Assemble a league's planning context from live sources (fetched and snapshotted) and the latest
 * roster import in the database. One place that knows where everything comes from.
 */
import { existsSync, readFileSync } from "node:fs";
import { and, desc, eq, gte, lt } from "drizzle-orm";
import { type Db, heldLineup, leagues, snapshots } from "@fa/db";
import { type EcrRow, SOURCES, ecrOtherWeek, type InputAge, type SnapRow, fetchText, isNotFound, parseCsv, parseEcrHistoryWeekly, parseExpectedPoints, parseGames, parseInjuries, parseRosPositional, parseSnapCounts, parseWeeklyEcr, saveSnapshot, scrapeDateAsOf, teamGames } from "@fa/ingest";
import { type MarketSnapshot, periodKey, sha256Hex } from "@fa/core";
import { type PlayerWeekFact, defenseFacts, expectedUsageFacts, playerFacts } from "@fa/models";
import { crosswalkRelativePath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import type { ImportedPlayer } from "@fa/connector-manual";
import type { LiveFit, PlanInput } from "@fa/planner";
import { env, repoFile } from "./env";

export interface LeagueConfig {
  id: string;
  myTeam: number;
  rulesetPath: string;
  fitPath: string;
  /** When to send the "file your claims tonight" alert (leagues.json → waivers.alert), league local time. */
  waivers?: { alert?: { day: "Sun" | "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat"; time: string } };
  /** week -> [[a, b], ...] matchups, from the imported league schedule. */
  schedule: Record<string, Array<[number, number]>>;
}

async function pull(db: Db, leagueId: string | undefined, key: keyof typeof SOURCES, p: { season: number; week?: number }) {
  const spec = SOURCES[key];
  const f = await fetchText(spec.url(p), { cacheDir: env.rawDir(), cacheName: `${key}-${p.season}.csv`, maxAgeMs: 30 * 60_000 });
  if (!f.fromCache) await saveSnapshot(db, { leagueId, source: spec.id, kind: spec.kind, periodKey: p.week ? `${p.season}-w${String(p.week).padStart(2, "0")}` : undefined, fetchedAt: f.fetchedAt, payload: { url: f.url, bytes: f.text.length, ...(f.lastModified ? { lastModified: f.lastModified.toISOString() } : {}) }, sha256: f.sha256 });
  return f;
}

/**
 * An input's age for the freshness gate: from the data's own time when it says it (a scrape date in the rows, else the
 * file's Last-Modified), never later than the download; from the download time otherwise (audit BUG-023).
 */
export function inputAge(source: InputAge["source"], f: { fetchedAt: Date; lastModified?: Date }, scraped?: Date): InputAge {
  const cap = (d: Date) => (d.getTime() > f.fetchedAt.getTime() ? f.fetchedAt : d);
  if (scraped) return { source, fetchedAt: f.fetchedAt, asOf: cap(scraped), basis: "scrape-date" };
  if (f.lastModified) return { source, fetchedAt: f.fetchedAt, asOf: cap(f.lastModified), basis: "last-modified" };
  return { source, fetchedAt: f.fetchedAt };
}

/**
 * The latest roster import for every team in the league, with when it was read and for which week (the source log needs
 * both). `oldestReadAt` is the oldest team page in it: after a lineup-only re-read the other teams are carried over
 * from the import before (audit O-07), so the stale check goes by that time, not by when the snapshot was written.
 */
export async function latestRosterImport(db: Db, leagueId: string): Promise<{ rosters: Map<number, ImportedPlayer[]>; fetchedAt: Date; oldestReadAt: Date; periodKey: string }> {
  const rows = await db
    .select()
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "roster-import")))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const latest = rows[0];
  if (!latest) throw new Error(`No roster import for ${leagueId}; paste the Yahoo page or run the scrape import first.`);
  const payload = latest.payload as { rosters: Record<string, ImportedPlayer[]>; oldestReadAt?: string };
  const fetchedAt = new Date(latest.fetchedAt);
  const oldest = typeof payload.oldestReadAt === "string" ? new Date(payload.oldestReadAt) : undefined;
  // Only an older time counts: a missing, unreadable or later one leaves the snapshot's own time.
  const oldestReadAt = oldest && !Number.isNaN(oldest.getTime()) && oldest.getTime() < fetchedAt.getTime() ? oldest : fetchedAt;
  return { rosters: new Map(Object.entries(payload.rosters).map(([t, ps]) => [Number(t), ps])), fetchedAt, oldestReadAt, periodKey: latest.periodKey ?? "" };
}

/** The latest roster import for every team in the league (the manual connector writes these snapshots). */
export async function latestRosters(db: Db, leagueId: string): Promise<Map<number, ImportedPlayer[]>> {
  return (await latestRosterImport(db, leagueId)).rosters;
}

/** My team's waiver priority from the latest Yahoo page import, when the header showed it. */
export async function latestWaiverPriority(db: Db, leagueId: string, team: number): Promise<number | undefined> {
  const rows = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "roster-import"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return (rows[0]?.payload as { standings?: Record<string, { waiverPriority?: number }> } | undefined)?.standings?.[String(team)]?.waiverPriority;
}

/** Trade offers pending on our team page at the latest Yahoo import, when the connector read any. */
export async function latestTradeOffers(db: Db, leagueId: string): Promise<PlanInput["tradeOffers"]> {
  const rows = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "roster-import"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const offers = (rows[0]?.payload as { tradeOffers?: PlanInput["tradeOffers"] } | undefined)?.tradeOffers;
  return offers?.length ? offers : undefined;
}

/** Yahoo's market (preseason / current ranks) from the latest `market` snapshot this season, when the executor stored one. */
export async function latestMarket(db: Db, leagueId: string, season: number): Promise<MarketSnapshot | undefined> {
  const rows = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "market"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const market = rows[0]?.payload as MarketSnapshot | undefined;
  return market && market.season === season && market.rows?.length ? market : undefined;
}

/** Records from the latest Yahoo page import (each team page shows its own record), when present. */
export async function latestStandings(db: Db, leagueId: string): Promise<PlanInput["standings"]> {
  const rows = await db
    .select()
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "roster-import")))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const standings = (rows[0]?.payload as { standings?: Record<string, { record?: { wins: number; losses: number; ties: number }; pointsFor?: number }> } | undefined)?.standings;
  if (!standings) return undefined;
  const out: NonNullable<PlanInput["standings"]> = {};
  for (const [t, s] of Object.entries(standings)) if (s.record) out[t] = { ...s.record, pointsFor: s.pointsFor };
  return Object.keys(out).length ? out : undefined;
}

/** The fields of a consensus row worth keeping week to week (what the later-week forecast needs). */
const compactEcr = (r: EcrRow): EcrRow => ({ scrapeDate: r.scrapeDate, fantasyprosId: r.fantasyprosId, name: r.name, position: r.position, team: r.team, ecr: r.ecr });

/** The rest-of-season rows the later-week rank read, kept as an "ecr-ros" snapshot once per distinct file (recorded inputs). */
export async function rememberRos(db: Db, leagueId: string, periodKey: string, rows: EcrRow[]): Promise<void> {
  if (!rows.length) return;
  const compact = rows.map(compactEcr);
  const sha256 = sha256Hex(JSON.stringify(compact));
  const same = await db.select({ id: snapshots.id }).from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "ecr-ros"), eq(snapshots.sha256, sha256))).limit(1);
  if (!same[0]) await saveSnapshot(db, { leagueId, source: "fantasypros", kind: "ecr-ros", periodKey, fetchedAt: new Date(), sha256, payload: { scrapeDate: compact.reduce((m, r) => (r.scrapeDate > m ? r.scrapeDate : m), ""), rows: compact } });
}

/**
 * This week's consensus rows are kept as an "ecr-weekly" snapshot (once per distinct file), and the earlier
 * weeks' rows come back as `priorEcr`: the stored snapshots of earlier periods, plus the committed seed
 * (`fixtures/ingest/fp-ecr-weekly-<season>-seed.csv`, the season's scrapes before the system went live) for the
 * weeks no snapshot covers. Players on bye or inactive are missing from the weekly page; this is what values
 * them for the rest of the season.
 */
/** How many earlier weeks' consensus pages come back as `priorEcr` (one file each, the week's newest). */
export const PRIOR_ECR_WEEKS = 6;

export async function rememberEcr(db: Db, leagueId: string, season: number, periodKey: string, rows: EcrRow[]): Promise<EcrRow[]> {
  const compact = rows.map(compactEcr);
  const scrape = compact.reduce((m, r) => (r.scrapeDate > m ? r.scrapeDate : m), "");
  const sha256 = sha256Hex(JSON.stringify(compact));
  const same = await db.select({ id: snapshots.id }).from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "ecr-weekly"), eq(snapshots.sha256, sha256))).limit(1);
  if (!same[0]) await saveSnapshot(db, { leagueId, source: "fantasypros", kind: "ecr-weekly", periodKey, fetchedAt: new Date(), sha256, payload: { scrapeDate: scrape, rows: compact } });
  // The newest file of each of the six earlier weeks of this season, not the six newest files: a week holds 4 to 8
  // files (one per distinct page), so six files reached back about a week and a player off the page for two weeks
  // had no earlier rank at all, against the planner's 31 days (audit, Dec 1 2026; docs/MODEL.md asks for six weeks).
  const earlier = await db
    .selectDistinctOn([snapshots.periodKey], { payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "ecr-weekly"), lt(snapshots.periodKey, periodKey), gte(snapshots.periodKey, `${season}-w00`)))
    .orderBy(desc(snapshots.periodKey), desc(snapshots.fetchedAt))
    .limit(PRIOR_ECR_WEEKS);
  const prior: EcrRow[] = earlier.flatMap((s) => (s.payload as { rows: EcrRow[] }).rows);
  const seedPath = repoFile(`fixtures/ingest/fp-ecr-weekly-${season}-seed.csv`);
  if (existsSync(seedPath)) {
    const covered = new Set(prior.map((r) => r.scrapeDate));
    for (const r of parseEcrHistoryWeekly(parseCsv(readFileSync(seedPath, "utf8")))) if (r.scrapeDate < scrape && !covered.has(r.scrapeDate)) prior.push(compactEcr(r));
  }
  return prior;
}

export async function buildPlanInput(db: Db, cfg: LeagueConfig, week: number, now: Date): Promise<PlanInput & { inputAges: InputAge[] }> {
  const season = env.season();
  const [league] = await db.select().from(leagues).where(eq(leagues.id, cfg.id));
  if (!league) throw new Error(`League ${cfg.id} is not in the database`);
  const ruleset = requireRuleset(JSON.parse(readFileSync(repoFile(cfg.rulesetPath), "utf8")));
  const fit = JSON.parse(readFileSync(repoFile(cfg.fitPath), "utf8")) as LiveFit;
  const index = indexFromCrosswalkFile(repoFile(crosswalkRelativePath(season)));
  const settle = <T>(p: Promise<T>) => p.then((value) => ({ value }), (error: unknown) => ({ error }));
  const [games, thisStatsR, thisTeamsR, lastStats, lastTeams, injuriesR, ecr] = await Promise.all([
    pull(db, undefined, "nflverseSchedule", { season }),
    settle(pull(db, undefined, "nflversePlayerWeek", { season })),
    settle(pull(db, undefined, "nflverseTeamWeek", { season })),
    pull(db, undefined, "nflversePlayerWeek", { season: season - 1 }),
    pull(db, undefined, "nflverseTeamWeek", { season: season - 1 }),
    settle(pull(db, undefined, "nflverseInjuries", { season })),
    pull(db, undefined, "fantasyprosWeekly", { season, week }),
  ]);
  const allGames = parseGames(parseCsv(games.text));
  // This season's stats and injury files before its first kickoff (audit BUG-048 of Dec 27 2026): a 404 then is a file
  // not published yet, planned as empty (last season's stats carry the prior) and said in the plan's notes. After the
  // first kickoff, or any other failure, the run fails as before.
  const inputNotes: string[] = [];
  const kickedOff = allGames.some((g) => g.season === season && !!g.kickoff && g.kickoff.getTime() <= now.getTime());
  const untilKickoff = (r: { value: Awaited<ReturnType<typeof pull>> } | { error: unknown }, label: string): { text: string; fetchedAt: Date; lastModified?: Date } => {
    if ("value" in r) return r.value;
    if (kickedOff || !isNotFound(r.error)) throw r.error;
    inputNotes.push(`${label} for ${season} is not published yet (the season has not kicked off): planned as empty${label.includes("stats") ? `, with ${season - 1}'s as the prior` : ""}.`);
    return { text: "", fetchedAt: now };
  };
  const thisStats = untilKickoff(thisStatsR, "nflverse's player stats file");
  const thisTeams = untilKickoff(thisTeamsR, "nflverse's team stats file");
  const injuries = untilKickoff(injuriesR, "nflverse's injury report");
  const ecrRows = parseWeeklyEcr(parseCsv(ecr.text));
  const periodKeyNow = `${season}-w${String(week).padStart(2, "0")}`;
  const priorEcr = await rememberEcr(db, cfg.id, season, periodKeyNow, ecrRows);
  const thisRows = parseCsv(thisStats.text);
  const lastRows = parseCsv(lastStats.text);
  const factsThisSeason = [...playerFacts(thisRows, season), ...defenseFacts(parseCsv(thisTeams.text), thisRows, allGames, season)];
  // Breakout-alert inputs (item D): snap counts and expected points for the season. Optional: a failure here never blocks a plan.
  let snapRows: SnapRow[] | undefined;
  let expectedFacts: PlayerWeekFact[] | undefined;
  const rules = fit.breakouts as { target?: number | null; carry?: number | null; snap?: number | null; expectedTd?: number | null; transfer?: number | null } | undefined;
  const alertsOn = !!rules && [rules.target, rules.carry, rules.snap, rules.expectedTd, rules.transfer].some((t) => t !== null && t !== undefined);
  // Two large downloads nothing reads while every rule's threshold is null (the item-D study): skipped until one is enabled.
  if (alertsOn) {
    try {
      snapRows = parseSnapCounts(parseCsv((await pull(db, undefined, "nflverseSnapCounts", { season })).text));
    } catch (e) {
      console.warn(`snap counts unavailable for ${season}: ${(e as Error).message}`);
    }
    try {
      expectedFacts = expectedUsageFacts(parseExpectedPoints(parseCsv((await pull(db, undefined, "ffopportunity", { season })).text)), factsThisSeason);
    } catch (e) {
      console.warn(`expected points unavailable for ${season}: ${(e as Error).message}`);
    }
  }
  // The later-week rank (docs/MODEL.md → "The later-week rank"): the rest-of-season page, only when the fit's rule is
  // on. Optional: never an input age, so a missing or failed file never holds a plan (the planner notes it and keeps
  // this week's rank for the later weeks).
  let rosEcr: EcrRow[] | undefined;
  if (fit.laterRank) {
    try {
      rosEcr = parseRosPositional(parseCsv((await pull(db, undefined, "fantasyprosRos", { season, week })).text));
      await rememberRos(db, cfg.id, periodKeyNow, rosEcr);
    } catch (e) {
      console.warn(`rest-of-season page unavailable: ${(e as Error).message}`);
    }
  }
  const pair = (cfg.schedule[String(week)] ?? []).find(([a, b]) => a === cfg.myTeam || b === cfg.myTeam);
  const opponentTeam = pair ? (pair[0] === cfg.myTeam ? pair[1] : pair[0]) : undefined;
  // Each input's own age (audit BUG-023): nflverse's release assets by their Last-Modified header (an injury report
  // stays unchanged for days between reports, so its rows' week cannot date the file); FantasyPros by the newest scrape
  // date in the rows (DynastyProcess's raw file sends no Last-Modified). Without either, the download time, as before.
  const rosterImport = await latestRosterImport(db, cfg.id);
  // The roster read is an input like the others (audit BUG-083): too old, and the run holds with the stale push. Its
  // age is its oldest team page's (audit O-07): a lineup-only re-read carries the other teams from the import before.
  const ecrWeek = ecrOtherWeek(ecrRows, allGames.flatMap((g) => (g.season === season && g.week === week && g.gameType === "REG" && g.kickoff ? [g.kickoff] : [])), env.timezone());
  const inputAges: InputAge[] = [
    inputAge("nflverseSchedule", games),
    inputAge("nflverseInjuries", injuries),
    // The page's own week too (audit D-07): a page whose games are mostly another week's holds the run like a stale one.
    { ...inputAge("fantasyprosWeekly", ecr, scrapeDateAsOf(ecrRows)), ...(ecrWeek ? { otherPeriod: ecrWeek } : {}) },
    { source: "yahooRosterImport", fetchedAt: rosterImport.oldestReadAt },
  ];
  return {
    inputAges,
    leagueId: cfg.id,
    ruleset,
    fit,
    index,
    period: { season, week },
    now,
    rosters: rosterImport.rosters,
    rosterImport: { fetchedAt: rosterImport.fetchedAt, periodKey: rosterImport.periodKey },
    preferences: { protectedPlayerIds: league.settings?.protectedPlayerIds, hiddenPickupPositions: league.settings?.hiddenPickupPositions, declinedTrades: league.settings?.declinedTrades, pendingTrades: league.settings?.pendingTrades, valuableMargin: league.settings?.valuableMargin, stashMargin: league.settings?.stashMargin, breakouts: league.settings?.breakouts, injuryOverrides: league.settings?.injuryOverrides },
    schedule: cfg.schedule,
    standings: await latestStandings(db, cfg.id),
    tradeOffers: await latestTradeOffers(db, cfg.id),
    // Kyle's own lineup for the week holds (Oct 27 2026): the plan keeps it and only swaps out a starter ruled out.
    heldLineup: await heldLineup(db, cfg.id, periodKey({ season, week })),
    market: await latestMarket(db, cfg.id, season),
    myTeam: cfg.myTeam,
    opponentTeam,
    factsThisSeason,
    ...(inputNotes.length ? { inputNotes } : {}),
    snapRows,
    expectedFacts,
    factsLastSeason: [...playerFacts(lastRows, season - 1), ...defenseFacts(parseCsv(lastTeams.text), lastRows, allGames, season - 1)],
    ecr: ecrRows,
    priorEcr,
    rosEcr,
    injuries: parseInjuries(parseCsv(injuries.text)),
    teamGames: teamGames(allGames.filter((g) => g.season === season)),
    streamingThreshold: (league.settings as { streamingThreshold?: number }).streamingThreshold ?? 1.5,
  };
}
