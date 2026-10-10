/**
 * Dry run of the weekly plan from local files:
 *   pnpm plan:week --week 6 [--roster fixtures/hypeseason/scrape-2026-w05.txt] [--now 2026-10-15T12:00:00Z] [--standings file.json]
 * Inputs: data/raw (nflverse 2025/2026 stats, injuries, games.csv, fp_latest_weekly.csv), fixtures/models/nfl-v1.json.
 */
import { parseArgs } from "node:util";
import { describePlan, planWeek } from "@fa/planner";
import { localPlanInput } from "./lib/local-plan-input";

const { values } = parseArgs({
  options: {
    week: { type: "string" },
    season: { type: "string", default: "2026" },
    roster: { type: "string", default: "fixtures/hypeseason/scrape-2026-w05.txt" },
    raw: { type: "string", default: "./data/raw" },
    now: { type: "string" },
    team: { type: "string", default: "6" },
    opponent: { type: "string" },
    standings: { type: "string" },
    json: { type: "boolean", default: false },
  },
});
const week = Number(values.week);
if (!week) throw new Error("--week is required");
const plan = planWeek(localPlanInput({ season: Number(values.season), week, roster: values.roster!, raw: values.raw!, team: Number(values.team), opponent: values.opponent ? Number(values.opponent) : undefined, now: values.now ? new Date(values.now) : undefined, standings: values.standings }));
if (values.json) console.log(JSON.stringify(plan, null, 1));
else {
  console.log(describePlan(plan));
  console.log("\nIntents:");
  for (const i of plan.intents) console.log(`  [${i.type}] ${i.summary}`);
}
