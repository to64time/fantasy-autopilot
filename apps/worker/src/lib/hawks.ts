/**
 * The Hawks' daily plan for the cloud jobs: the live Fantrax roster (cookie-signed fetch) + the free NBA sources
 * (sportsdataverse, cached in DATA_RAW_DIR) → the availability baseline per player → the best legal lineup.
 * `planHawksDay` is pure given its inputs so a test can run it on the fixtures; `loadHawksInputs` does the fetching.
 */
import { readFileSync } from "node:fs";
import { CookieFantraxTransport, FantraxClient, type FantraxRoster, fetchRoster, toRulesRoster } from "@fa/connector-fantrax";
import {
  SOURCES,
  fetchBytes,
  fetchText,
  gamesOn,
  latestNbaDepth,
  latestNbaInjuries,
  matchNbaNames,
  type NbaGame,
  type NbaInjuryRow,
  type NbaPlayerGame,
  type NbaRosterPlayer,
  parseCsv,
  parseNbaDepthCharts,
  parseNbaInjuries,
  parseNbaPlayerBox,
  parseNbaRosters,
  parseNbaSchedule,
  parseParquet,
} from "@fa/ingest";
import { type DailyPlan, type DailyPlayer, dailyExpectation, planDailyLineup } from "@fa/planner";
import { type Ruleset, requireRuleset } from "@fa/rules";
import { env, repoFile } from "./env";

export interface HawksSources {
  schedule: NbaGame[];
  espnRosters: NbaRosterPlayer[];
  history: Map<string, NbaPlayerGame[]>;
  injuries: ReturnType<typeof latestNbaInjuries>;
  depth: ReturnType<typeof latestNbaDepth>;
  fetchedAt: Date;
}

export interface HawksPlanInput {
  ruleset: Ruleset;
  roster: FantraxRoster;
  sources: HawksSources;
  /** Eastern calendar day being planned (YYYY-MM-DD). */
  date: string;
  aliases?: Record<string, string>;
}

export interface HawksDayPlan {
  date: string;
  fantraxPeriod: number;
  teamId: string;
  players: DailyPlayer[];
  plan: DailyPlan;
  games: NbaGame[];
  unmatched: string[];
  /** Human text for the alert and the ledger explanation. */
  text: string;
  sourcesAsOf: { injuries?: string; depth?: string; fetchedAt: string };
}

export function hawksConfig(): { ruleset: Ruleset; aliases: Record<string, string> } {
  const ruleset = requireRuleset(JSON.parse(readFileSync(repoFile("leagues/hawks/ruleset.v1.json"), "utf8")));
  const aliases = (JSON.parse(readFileSync(repoFile("leagues/hawks/name-aliases.json"), "utf8")) as { aliases?: Record<string, string> }).aliases ?? {};
  return { ruleset, aliases };
}

export function fantraxClient(opts: { allowWrites?: boolean } = {}): FantraxClient {
  const cookie = process.env.FANTRAX_COOKIE;
  if (!cookie) throw new Error("Missing environment variable FANTRAX_COOKIE (Kyle's Fantrax session cookie; docs/SETUP.md)");
  const leagueId = process.env.FANTRAX_LEAGUE_ID ?? "42tulb4qmo1jpsta";
  return new FantraxClient(new CookieFantraxTransport({ cookie }), leagueId, opts);
}

const DAY = 24 * 3_600_000;

/** The free sources, cached for a day (box scores of last season for a month). */
export async function loadHawksSources(season: number): Promise<HawksSources> {
  const cacheDir = env.rawDir();
  const text = async (key: keyof typeof SOURCES, s: number, maxAgeMs = DAY) => (await fetchText(SOURCES[key].url({ season: s }), { cacheDir, cacheName: `${key}-${s}.csv`, maxAgeMs })).text;
  const schedule = parseNbaSchedule(parseCsv(await text("sdvNbaSchedule", season)));
  const espnRosters = parseNbaRosters(parseCsv(await text("sdvNbaRosters", season)));
  const box = [...parseNbaPlayerBox(parseCsv(await text("sdvNbaPlayerBox", season - 1, 30 * DAY))), ...parseNbaPlayerBox(parseCsv(await text("sdvNbaPlayerBox", season, 6 * 3_600_000)))];
  const history = new Map<string, NbaPlayerGame[]>();
  for (const g of box) {
    const list = history.get(g.athleteId);
    if (list) list.push(g);
    else history.set(g.athleteId, [g]);
  }
  for (const list of history.values()) list.sort((a, b) => a.gameDate.localeCompare(b.gameDate));
  const injuries = latestNbaInjuries(parseNbaInjuries(await parseParquet((await fetchBytes(SOURCES.sdvNbaInjuries.url({ season }))).bytes)));
  const depth = latestNbaDepth(parseNbaDepthCharts(await parseParquet((await fetchBytes(SOURCES.sdvNbaDepthCharts.url({ season }))).bytes)));
  return { schedule, espnRosters, history, injuries, depth, fetchedAt: new Date() };
}

export async function loadHawksRoster(client: FantraxClient): Promise<FantraxRoster> {
  return fetchRoster(client);
}

/** Pure: the day's plan from a roster and the sources. */
export function planHawksDay(input: HawksPlanInput): HawksDayPlan {
  const { ruleset, roster, sources, date } = input;
  const day = gamesOn(sources.schedule, date, { regularSeasonOnly: true });
  const rules = toRulesRoster(roster);
  const names = roster.players.map((p) => p.name);
  const matches = new Map(matchNbaNames(names, sources.espnRosters, { aliases: input.aliases }).map((m) => [m.name, m]));
  const players: DailyPlayer[] = [];
  const unmatched: string[] = [];
  for (const p of roster.players) {
    if (p.status === "minors") continue;
    const current = rules.players.find((x) => x.id === p.scorerId)!;
    const m = matches.get(p.name)!;
    const espn = m.athleteId ? sources.espnRosters.find((r) => r.athleteId === m.athleteId) : undefined;
    const tipoff = espn?.team ? day.teams.get(espn.team) : undefined;
    const e = dailyExpectation({
      ruleset,
      position: p.positions[0] ?? "G",
      history: m.athleteId ? (sources.history.get(m.athleteId) ?? []) : [],
      tipoff,
      injury: m.athleteId ? sources.injuries.byAthlete.get(m.athleteId) : undefined,
      onIl: p.status === "ir",
      depthRank: m.athleteId ? sources.depth.byAthlete.get(m.athleteId)?.rank : undefined,
    });
    let note = m.via === "unique" ? `${espn?.team ?? "?"}: ${e.note}` : `no ESPN match (${m.via}); treated as no game`;
    if (m.via !== "unique") unmatched.push(p.name);
    const platformSaysGame = p.opponent.trim() !== "";
    if (platformSaysGame !== !!tipoff) note += ` [Fantrax ${platformSaysGame ? "shows a game" : "shows no game"}: ${p.opponent.replace(/<br\/?>/g, " ") || "-"}]`;
    players.push({ id: p.scorerId, name: p.name, positions: p.positions, status: p.status === "ir" ? "IL" : undefined, locked: p.locked, currentSlot: current.currentSlot, expected: e.expected, note, tipoff });
  }
  const plan = planDailyLineup(ruleset, players);
  const text = describeHawksPlan({ date, fantraxPeriod: roster.period, teamId: roster.teamId, players, plan, games: day.games, unmatched, sourcesAsOf: { injuries: sources.injuries.asOf, depth: sources.depth.asOf, fetchedAt: sources.fetchedAt.toISOString() }, text: "" });
  return { date, fantraxPeriod: roster.period, teamId: roster.teamId, players, plan, games: day.games, unmatched, text, sourcesAsOf: { injuries: sources.injuries.asOf, depth: sources.depth.asOf, fetchedAt: sources.fetchedAt.toISOString() } };
}

export function describeHawksPlan(p: HawksDayPlan): string {
  const lines: string[] = [];
  const gain = p.plan.expected - p.plan.currentExpected;
  lines.push(`Hawks ${p.date}: ${p.games.length} NBA games. Best lineup ${p.plan.expected.toFixed(1)} vs current ${p.plan.currentExpected.toFixed(1)} (+${gain.toFixed(1)}).`);
  if (p.plan.moves.length) lines.push("Moves: " + p.plan.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join("; "));
  else lines.push("No moves: the current lineup is already the best.");
  for (const s of p.plan.starters) lines.push(`  ${s.slot.padEnd(3)} ${s.player.name} ${s.player.expected.toFixed(1)} — ${s.player.note}`);
  const bench = p.players.filter((x) => !p.plan.starters.some((s) => s.player.id === x.id));
  if (bench.length) lines.push("Bench: " + bench.map((b) => `${b.name} ${b.expected.toFixed(1)}${b.expected === 0 ? ` (${b.note.split(";")[0]})` : ""}`).join(", "));
  if (p.plan.emptyValueSlots.length) lines.push(`Slots with nobody worth starting: ${p.plan.emptyValueSlots.join(", ")}`);
  if (p.unmatched.length) lines.push(`Not on an ESPN roster (no data): ${p.unmatched.join(", ")}`);
  const errors = p.plan.violations.filter((v) => v.severity === "error");
  if (errors.length) lines.push("RULE ERRORS: " + errors.map((v) => v.message).join("; "));
  lines.push(`Injuries as of ${p.sourcesAsOf.injuries ?? "?"}; availability baseline v0 (GTD at half).`);
  return lines.join("\n");
}
