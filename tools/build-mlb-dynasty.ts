/**
 * The baseball model's dynasty readings in the shape the TypeScript jobs read (`@fa/planner` mlb/deadline.ts, Gwinnett's
 * 2027 trade deadline plan; docs/BASEBALL-DEADLINE.md). The model runs in Python (mlb/, `fa-mlb values`): each rostered
 * player's 2027 surplus (value less salary, a guaranteed deal floored at its release cost) and his weighted surplus
 * over 2027-2031 for a team that competes, retools or rebuilds (the `directions` weights in the model's summary), and
 * his talent for a retooling team (value, salary aside). The deadline plan splits a reading into the 2027 part and the
 * part after it, so a deal in July counts only what is left of 2027. Run it after the model's values change, and commit
 * the file:
 *   pnpm mlb:dynasty [--values <values-YYYY-rule-league.csv>] [--summary <values-YYYY-rule-summary.json>] [--date YYYY-MM-DD] [--out <file>]
 *
 * Kept per rostered player (FODS id): [age, 2027 surplus, compete, retool, rebuild, retool talent], $M to two places.
 * Players on no roster are left out (the deadline trades only rostered players); prospects are valued from the values
 * file's prospect board (`mlb-values-<season>.json`).
 */
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseCsv } from "@fa/ingest";
import { modelDateArg } from "./lib/cli-args";
import { modelStampProblems, readJsonIfThere } from "./lib/model-stamp";
import type { MlbDynastyFile } from "@fa/planner/mlb-deadline";

const { values: args } = parseArgs({
  options: {
    values: { type: "string", default: "/mnt/project-files/mlb-valuation/values-2027-rule-league.csv" },
    summary: { type: "string", default: "/mnt/project-files/mlb-valuation/values-2027-rule-summary.json" },
    date: { type: "string" },
    out: { type: "string" },
  },
});

const summary = JSON.parse(readFileSync(args.summary!, "utf8")) as { season: number; variant?: string; playing_time?: string; rate_models?: string[]; replacement_source?: string; later_aging?: string; price_per_par: number; directions: Record<string, number[]> };
const n = (s: string | undefined) => (s === undefined || s.trim() === "" ? undefined : Number(s));
const r2 = (x: number | undefined) => Math.round((x ?? 0) * 100) / 100;
const players: MlbDynastyFile["players"] = {};
let kept = 0;
for (const row of parseCsv(readFileSync(args.values!, "utf8"))) {
  const id = row.fods_id?.trim().toLowerCase();
  if (!id) continue;
  const dyn = [n(row.dyn_compete_m), n(row.dyn_retool_m), n(row.dyn_rebuild_m)];
  if (dyn.every((d) => d === undefined)) continue;
  players[id] = [n(row.age) ?? 0, r2(n(row.surplus_m)), r2(dyn[0]), r2(dyn[1]), r2(dyn[2]), r2(n(row.talent_retool_m))];
  kept++;
}
const w = summary.directions;
if (!w.compete || !w.retool || !w.rebuild) throw new Error(`${args.summary}: no directions weights`);
const file: MlbDynastyFile = {
  season: summary.season,
  // The newest input's own day (Pacific) unless --date says otherwise: the same tables give the same file (audit H-27).
  modelDate: modelDateArg(args.date, [args.values!, args.summary!].map((p) => statSync(p).mtime)),
  model: `values-${summary.season}-${summary.variant ?? "rule"} (fa-mlb values${summary.playing_time ? `, playing time ${summary.playing_time}` : ""}${summary.rate_models?.length ? `, rates ${summary.rate_models.join(" + ")}` : ""}${summary.replacement_source ? `, replacement ${summary.replacement_source}` : ""}${summary.later_aging ? `, later seasons aged by ${summary.later_aging}` : ""}): 2027 surplus and the 2027-2031 dynasty readings`,
  source: args.values!,
  pricePerPar: summary.price_per_par,
  weights: { compete: w.compete, retool: w.retool, rebuild: w.rebuild },
  columns: ["age", "surplus2027M", "competeM", "retoolM", "rebuildM", "talentRetoolM"],
  players: Object.fromEntries(Object.entries(players).sort(([a], [b]) => a.localeCompare(b))),
};
if (!kept) throw new Error(`${args.values}: no rostered player with a dynasty reading; nothing written`);
const out = resolve(args.out ?? `fixtures/models/mlb-dynasty-${summary.season}.json`);
writeFileSync(out, `${JSON.stringify(file)}\n`);
console.log(`${out}: ${kept} rostered players; price per PAR $${summary.price_per_par.toLocaleString("en-US")}`);
// Are the values file and the deadline plan's price from this model too (audit B-15)? Said, never changed here.
const read = (p: string) => readFileSync(p, "utf8");
for (const problem of modelStampProblems({
  values: readJsonIfThere(resolve(`fixtures/models/mlb-values-${summary.season}.json`), read),
  dynasty: file,
  deadlinePrice: readJsonIfThere<{ value?: { pricePerPar?: number } }>(resolve(`leagues/baseball/deadline-${summary.season}.json`), read)?.value?.pricePerPar,
  summaryPrice: summary.price_per_par,
})) console.error(`OUT OF STEP: ${problem}`);
