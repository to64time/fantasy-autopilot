/**
 * FO-1 (docs/NBA-FINISH-ODDS.md → Study FO-1, pre-registered Nov 30 2026): which forecast of a team's period score the
 * finish odds use.
 *   pnpm backtest:nba:fo1 [--raw ./data/raw/hawks] [--schedule ./data/raw/nba/nba_schedule_2027.csv]
 *                         [--out docs/backtest/nba-fo1.json] [--record]
 * Inputs (gitignored, exported from the database's nightly `hawks-league` snapshots, Oct 28 - Nov 30 2026):
 * `standings-history.json` ([{ fetched_at, st: standings }]) and `values-history.json` (one row per snapshot, team and
 * player: f, team, id, pos, st, nba, pg, pp); the season's schedule from sportsdataverse. Without `--record`: the data
 * checks only (which periods have both reads, team-periods per period). `--record` is the one scored run.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { FO1_CANDIDATES, FO1_OPTIONS, type Fo1Snapshot, fo1Bootstrap, fo1cDecision, fo1Decision, fo1Score, fo1Tau, fo1TeamPeriods } from "@fa/backtest";
import { parseMatchupPeriods } from "@fa/connector-fantrax";
import { gamesOn, normalizeNbaTeam, parseCsv, parseNbaSchedule } from "@fa/ingest";
import type { FinishPlayer } from "@fa/planner/nba-finish-odds";
import { requireRuleset } from "@fa/rules";

const { values: args } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/hawks" },
    schedule: { type: "string", default: "./data/raw/nba/nba_schedule_2027.csv" },
    study: { type: "string", default: "fo1" },
    out: { type: "string" },
    record: { type: "boolean", default: false },
    "write-fit": { type: "string" },
    // An existing fit file (the live one) is replaced only on purpose (audit, Dec 1 2026: this tool alone wrote a fit
    // with no guard; the fit carries no version to compare, so the guard is the flag).
    force: { type: "boolean", default: false },
  },
});

const options = FO1_OPTIONS[args.study!];
if (!options) throw new Error(`--study must be one of ${Object.keys(FO1_OPTIONS).join(", ")}`);
const outFile = args.out ?? `docs/backtest/nba-${args.study}.json`;
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const read = (p: string) => readFileSync(p, "utf8");
const standingsText = read(join(args.raw!, "standings-history.json"));
const valuesText = read(join(args.raw!, "values-history.json"));
const scheduleText = read(args.schedule!);
const standingsRows = JSON.parse(standingsText) as Array<{ fetched_at: string; st: Fo1Snapshot["standings"] }>;
const valueRows = JSON.parse(valuesText) as Array<{ f: string; team: string; id: string; pos: string[]; st: string; nba: string | null; pg: number | null; pp: number | null }>;

const iso = (t: string) => t.replace(" ", "T");
const valuesBy = new Map<string, Map<string, FinishPlayer[]>>();
for (const r of valueRows) {
  const at = iso(r.f);
  const teams = valuesBy.get(at) ?? new Map<string, FinishPlayer[]>();
  const list = teams.get(r.team) ?? [];
  const nbaTeam = normalizeNbaTeam(r.nba);
  list.push({ id: r.id, positions: r.pos, status: r.st, ...(nbaTeam ? { nbaTeam } : {}), perGame: r.pg ?? 0, pPlay: r.pp ?? 0 });
  teams.set(r.team, list);
  valuesBy.set(at, teams);
}
const snapshots: Fo1Snapshot[] = standingsRows.map((s) => ({ at: iso(s.fetched_at), standings: s.st, values: valuesBy.get(iso(s.fetched_at)) ?? new Map() }));

const root = new URL("../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(read(`${root}leagues/hawks/ruleset.v1.json`)));
const periods = parseMatchupPeriods(JSON.parse(read(`${root}fixtures/hawks/fantrax/standings-2026-10-21.json`)).responses[0].data, 2026);
const schedule = parseNbaSchedule(parseCsv(scheduleText));
const playing = new Map<string, Set<string>>();
const playingOn = (d: string): ReadonlySet<string> => {
  let s = playing.get(d);
  if (!s) {
    s = new Set(gamesOn(schedule, d, { regularSeasonOnly: true }).teams.keys());
    playing.set(d, s);
  }
  return s;
};

const rows = fo1TeamPeriods({ ruleset, snapshots, periods, playingOn, options });
const perPeriod = [...new Set(rows.map((r) => r.period))].sort((a, b) => a - b).map((p) => {
  const here = rows.filter((r) => r.period === p);
  return { period: p, teams: here.length, days: here[0]?.days, results: here.reduce((s, r) => s + r.results, 0) / here.length, withValues: here.filter((r) => r.mu.M > 0).length, nbaTeamsPlaying: periods.find((x) => x.period === p)!.dates.map((d) => playingOn(d).size) };
});
console.log(`${options.study} data checks (score target: ${options.target})`);
console.log(`snapshots ${snapshots.length} (with values ${snapshots.filter((s) => s.values.size).length}); team-periods ${rows.length}`);
for (const p of perPeriod) console.log(`  period ${p.period}: ${p.teams} teams, ${p.days} day(s), ${p.results} result(s) each, μ(M) > 0 for ${p.withValues}, NBA teams playing ${p.nbaTeamsPlaying.join("/")}`);
const missing = [...options.warmUp, ...options.scored].filter((p) => !perPeriod.some((x) => x.period === p));
if (missing.length) throw new Error(`periods without both reads: ${missing.join(", ")} (the pre-registration expects all of them)`);
if (!args.record) {
  console.log("Data checks only; --record runs the scored comparison once.");
  process.exit(0);
}

const scored = fo1Score(rows, options);
// FO-1c is a confirmation with its own rule (M2 vs B1 on Brier only); FO-1 and FO-1b use the gate.
const decision = options.study === "FO-1c" ? fo1cDecision(scored) : fo1Decision(scored);
const shipped = decision.shipped === "none" ? undefined : scored[decision.shipped];
const vsB1 = Object.fromEntries((["M", "M2", "B0"] as const).map((c) => [c, fo1Bootstrap(scored[c], scored.B1)]));
const table = FO1_CANDIDATES.map((c) => ({ candidate: c, brier: scored[c].brier, results: scored[c].results, rmse: scored[c].rmse, rmseLevelled: scored[c].rmseLevelled, coverage80: scored[c].coverage80, lastC: scored[c].rows.at(-1)?.c }));
console.log(`\n${options.study} results (scored periods ${options.scored.join(", ")})`);
for (const t of table) console.log(`  ${t.candidate.padEnd(3)} Brier ${t.brier.toFixed(4)} over ${t.results} results; score RMSE ${t.rmse.toFixed(1)} (levelled ${t.rmseLevelled.toFixed(1)}); 80% range holds ${(100 * t.coverage80).toFixed(1)}%; c ${t.lastC?.toFixed(3)}`);
for (const [c, b] of Object.entries(vsB1)) console.log(`  ${c} − B1 Brier ${b.diff.toFixed(4)} (90% ${b.lo.toFixed(4)} to ${b.hi.toFixed(4)})`);
const tau = shipped ? fo1Tau(shipped) : undefined;
// The production spread: the shipped candidate's c over every scored team-period (the run's own c used only earlier ones).
const fitC = shipped ? Math.sqrt(shipped.rows.reduce((x, r) => x + (r.mu > 0 ? (r.actual / r.mu - 1) ** 2 : 1), 0) / shipped.rows.length) : undefined;
console.log(`Decision: ${decision.shipped} — ${decision.reason}${tau !== undefined ? `; τ ${tau.toFixed(3)}, c ${fitC!.toFixed(3)}` : ""}`);

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(
  outFile,
  `${JSON.stringify(
    {
      study: options.study,
      target: options.target,
      ranAt: new Date().toISOString(),
      inputs: { standings: sha(standingsText), values: sha(valuesText), schedule: sha(scheduleText) },
      dataChecks: perPeriod,
      table,
      vsB1,
      decision,
      ...(shipped ? { fit: { candidate: decision.shipped, c: fitC, tau } } : {}),
    },
    null,
    2,
  )}\n`,
);
console.log(`Recorded ${outFile}`);

// After FO-1b's pass (docs/NBA-FINISH-ODDS.md → FO-1b, decision): the live model's fit. Each team's habit ratio is
// seeded from every period read (warm-up and scored), and the worker extends it nightly.
if (args["write-fit"]) {
  if (options.study !== "FO-1b" || decision.shipped !== "M2") throw new Error("--write-fit is for FO-1b's M2 only");
  if (existsSync(args["write-fit"]) && !args.force) throw new Error(`${args["write-fit"]} exists (the live finish fit): pass --force to replace it`);
  const teams: Record<string, { actual: number; m: number; periods: number }> = {};
  for (const r of rows) {
    const t = (teams[r.teamId] ??= { actual: 0, m: 0, periods: 0 });
    t.actual += r.actual;
    t.m += r.mu.M;
    t.periods += 1;
  }
  const lastPeriod = Math.max(...rows.map((r) => r.period));
  writeFileSync(
    args["write-fit"],
    `${JSON.stringify({ model: "nba-finish-v1", study: "FO-1b", fittedAt: new Date().toISOString(), c: fitC, tau, shrinkPeriods: 4, throughPeriod: lastPeriod, teams }, null, 2)}\n`,
  );
  console.log(`Wrote the fit ${args["write-fit"]}`);
}
