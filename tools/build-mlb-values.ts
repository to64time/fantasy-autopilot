/**
 * The baseball model's player values in the shape the TypeScript jobs read (`@fa/planner` mlb/strength.ts): the weekly
 * Gwinnett report's team strength and farm (docs/BASEBALL-REPORT.md). The model runs in Python (mlb/, `fa-mlb values`
 * and `fa-mlb prospects`) and writes its tables to the project's files; this reads three of them and writes
 * `fixtures/models/mlb-values-<season>.json`. Run it after the model's values or prospect board change, and commit the file:
 *   pnpm mlb:values [--values <values-YYYY-rule-league.csv>] [--summary <values-YYYY-rule-summary.json>]
 *                   [--prospects <prospects-YYYY-league.csv>] [--prospects-summary <summary.json>]
 *                   [--allow-price-gap] [--date YYYY-MM-DD] [--out <file>]
 *
 * The prospect board's own summary (by default `summary.json` beside its CSV) must price a point as the values summary
 * does (audit BUG-023: the Dec 24 file carried the Dec 17 board at $158,018 against $157,683): one file, one model run.
 * Inputs from two runs are refused unless `--allow-price-gap`, and both prices are kept in the file (`prices`).
 *
 * Kept per player (FODS id): eligibility; a hitter's points and games (his PAR at any slot is points − games × the slot's
 * replacement rate, the model's own formula, so the games come back exactly from his PAR at his best slot); a pitcher's
 * PAR; a two-way player's PAR at UT; the 2027 value; the prospect board's value, level and club. Only players with PAR
 * or a prospect value are kept: anyone else counts as replacement anyway. Players on no AAA roster at the model's run
 * (free agents with PAR, prospects worth $1M or more) are kept by name (`freeAgents`), so a signing after the run counts
 * at once; a name two of them share is left out. `known` lists the first 8 characters of every rostered player's FODS id
 * at the run, so a rostered player is never matched by name.
 */
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseCsv } from "@fa/ingest";
import { modelDateArg } from "./lib/cli-args";
import { modelStampProblems, prospectPriceProblem, readJsonIfThere } from "./lib/model-stamp";
import { type MlbValue, type MlbValuesFile, playerNameKey } from "@fa/planner/mlb-strength";

const { values: args } = parseArgs({
  options: {
    values: { type: "string", default: "/mnt/project-files/mlb-valuation/values-2027-rule-league.csv" },
    summary: { type: "string", default: "/mnt/project-files/mlb-valuation/values-2027-rule-summary.json" },
    prospects: { type: "string", default: "/mnt/project-files/mlb-prospects/prospects-2026-league.csv" },
    "prospects-summary": { type: "string" },
    "allow-price-gap": { type: "boolean", default: false },
    date: { type: "string" },
    out: { type: "string" },
  },
});

const HITTER_SLOTS = new Set(["C", "1B", "2B", "SS", "3B", "OF", "UT"]);
const PITCHER_SLOTS = new Set(["SP", "RP", "SP(relief)", "RP(starts)"]);
const n = (s: string | undefined) => (s === undefined || s.trim() === "" ? undefined : Number(s));
const r2 = (x: number) => Math.round(x * 100) / 100;

const summary = JSON.parse(readFileSync(args.summary!, "utf8")) as {
  season: number;
  price_per_par?: number;
  variant?: string;
  playing_time?: string;
  rate_models?: string[];
  replacement_source?: string;
  later_aging?: string;
  replacement_points_per_opportunity: Record<string, number>;
};
const rate = summary.replacement_points_per_opportunity;
// The prospect board's run (audit BUG-023): its price per point must be the values run's, or the file mixes two runs.
const prospectsSummaryPath = args["prospects-summary"] ?? join(dirname(args.prospects!), "summary.json");
const prospectsSummary = readJsonIfThere<{ price_per_par?: number }>(prospectsSummaryPath, (p) => readFileSync(p, "utf8"));
const gap = prospectPriceProblem(summary.price_per_par, prospectsSummary?.price_per_par, prospectsSummaryPath);
if (gap && !args["allow-price-gap"]) throw new Error(`${gap}. Rebuild the board (fa-mlb prospects) on the values run, or pass --allow-price-gap; nothing written`);
if (gap) console.error(`OUT OF STEP (allowed): ${gap}`);
const players: Record<string, MlbValue> = {};
const known = new Set<string>();
/** Players on no roster, by name key: every entry with its MLBAM id (one person may sit in both tables). */
const unrostered = new Map<string, Array<{ mlbam?: string; value: MlbValue }>>();
const addUnrostered = (name: string, mlbam: string | undefined, value: MlbValue) => {
  const k = playerNameKey(name);
  unrostered.set(k, [...(unrostered.get(k) ?? []), { ...(mlbam ? { mlbam } : {}), value }]);
};
let hitters = 0;
let pitchers = 0;
for (const row of parseCsv(readFileSync(args.values!, "utf8"))) {
  const id = row.fods_id?.trim().toLowerCase();
  if (id) known.add(id.slice(0, 8));
  const par = n(row.par) ?? 0;
  const pts = n(row.pts) ?? 0;
  const slot = row.slot ?? "";
  if (par <= 0) continue;
  const v: MlbValue = { name: row.name ?? "?", elig: (row.eligible ?? "").split(",").map((s) => s.trim()).filter(Boolean) };
  if (slot.startsWith("UT+")) v.utPar = par;
  else if (HITTER_SLOTS.has(slot)) {
    v.hit = [pts, r2((pts - par) / rate[slot]!)];
    hitters++;
  } else if (PITCHER_SLOTS.has(slot)) {
    v.pitchPar = par;
    pitchers++;
  } else continue;
  const value = n(row.value_m);
  if (value && value > 0) v.valueM = value;
  if (id) players[id] = v;
  else addUnrostered(v.name, row.mlbam_id?.trim() || undefined, v);
}
let prospects = 0;
for (const row of parseCsv(readFileSync(args.prospects!, "utf8"))) {
  const id = row.fods_id?.trim().toLowerCase();
  const valueM = n(row.value_m) ?? 0;
  if (valueM <= 0 || (!id && valueM < 1)) continue;
  const age = n(row.age_2026);
  const prospect = { valueM, ...(row.level ? { level: row.level } : {}), ...(row.mlb_org ? { org: row.mlb_org } : {}), ...(age !== undefined ? { age } : {}) };
  if (id) players[id] = { ...(players[id] ?? { name: row.name ?? "?", elig: [] }), prospect };
  else addUnrostered(row.name ?? "?", row.mlbam_id?.trim() || undefined, { name: row.name ?? "?", elig: [], prospect });
  prospects++;
}
// One person per name (his entries from both tables merged by MLBAM id); a name two people share is left out.
const freeAgents: Record<string, MlbValue> = {};
let ambiguous = 0;
for (const [k, entries] of [...unrostered].sort(([a], [b]) => a.localeCompare(b))) {
  const people = new Set(entries.map((e) => e.mlbam ?? `?${entries.indexOf(e)}`));
  if (people.size > 1) {
    ambiguous++;
    continue;
  }
  freeAgents[k] = entries.reduce<MlbValue>((m, e) => ({ ...m, ...e.value, elig: m.elig.length ? m.elig : e.value.elig }), { name: entries[0]!.value.name, elig: [] });
}

// The newest input's own day (Pacific) unless --date says otherwise: the same tables give the same file (audit H-27).
const date = modelDateArg(args.date, [args.values!, args.summary!, args.prospects!].map((p) => statSync(p).mtime));
const file: MlbValuesFile = {
  season: summary.season,
  modelDate: date,
  model:
    `values-${summary.season}-${summary.variant ?? "rule"} (fa-mlb values` +
    (summary.playing_time && summary.playing_time !== "marcel" ? `, playing time ${summary.playing_time}` : "") +
    (summary.rate_models?.length ? `, rates ${summary.rate_models.join(" + ")}` : "") +
    (summary.replacement_source && summary.replacement_source !== "projections"
      ? `, replacement from ${summary.replacement_source}`
      : "") +
    (summary.later_aging ? `, later seasons aged by ${summary.later_aging}` : "") +
    `) and the prospect board (fa-mlb prospects)`,
  sources: { values: args.values!, summary: args.summary!, prospects: args.prospects! },
  replacement: rate,
  players: Object.fromEntries(Object.entries(players).sort(([a], [b]) => a.localeCompare(b))),
  freeAgents,
  known: [...known].sort(),
  ...(summary.price_per_par !== undefined || prospectsSummary?.price_per_par !== undefined
    ? { prices: { ...(summary.price_per_par !== undefined ? { values: summary.price_per_par } : {}), ...(prospectsSummary?.price_per_par !== undefined ? { prospects: prospectsSummary.price_per_par } : {}) } }
    : {}),
};
// An empty league table (a values run that failed, audit R-32) must never become a fixture with no values.
if (!Object.keys(players).length) throw new Error(`${args.values}: no player with points above replacement or a prospect value; nothing written`);
const out = resolve(args.out ?? `fixtures/models/mlb-values-${summary.season}.json`);
writeFileSync(out, `${JSON.stringify(file)}\n`);
console.log(`${out}: ${Object.keys(players).length} rostered and ${Object.keys(file.freeAgents ?? {}).length} free agents (${hitters} hitters, ${pitchers} pitchers with PAR; ${prospects} prospect values); ${known.size} rostered ids known; ${ambiguous} shared names left out`);
// Are the dynasty file and the deadline plan's price from this model too (audit B-15)? Said, never changed here.
const read = (p: string) => readFileSync(p, "utf8");
for (const problem of modelStampProblems({
  values: file,
  dynasty: readJsonIfThere(resolve(`fixtures/models/mlb-dynasty-${summary.season}.json`), read),
  deadlinePrice: readJsonIfThere<{ value?: { pricePerPar?: number } }>(resolve(`leagues/baseball/deadline-${summary.season}.json`), read)?.value?.pricePerPar,
  summaryPrice: summary.price_per_par,
  money: readJsonIfThere<{ pricePerPar?: number; modelDate?: string }>(resolve(`fixtures/models/mlb-money-${summary.season}.json`), read),
})) console.error(`OUT OF STEP: ${problem}`);
