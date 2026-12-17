/**
 * Operations' session-start check (docs/HAWKS-FRONT-OFFICE.md): the Hawks' deadlines within 14 days, then every later
 * dated one and the undated ones, each with its CBA citation.
 *   pnpm hawks:deadlines [--today YYYY-MM-DD] [--days 14]
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { numberArg } from "./lib/cli-args";
import { pacificDay, parseHawksCalendar, upcomingDeadlines, whenText } from "@fa/planner";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const cal = parseHawksCalendar(JSON.parse(readFileSync(join(process.cwd(), "leagues/hawks/calendar.json"), "utf8")));
const today = arg("today") ?? pacificDay(new Date());
const days = numberArg("days", arg("days") ?? "14", { integer: true, min: 0, max: 366 });
const soon = upcomingDeadlines(cal, today, days);
const later = upcomingDeadlines(cal, today).filter((d) => d.daysLeft > days);
console.log(`Hawks deadlines, ${cal.season}, as of ${today} (Pacific)`);
console.log(soon.length ? `Within ${days} days:` : `Nothing within ${days} days.`);
for (const d of soon) console.log(`  ${whenText(d)}: ${d.title} [${d.owner ?? "Operations"}; ${d.source.locator}]`);
if (later.length) console.log("Later:");
for (const d of later) console.log(`  ${whenText(d)}: ${d.title} [${d.owner ?? "Operations"}; ${d.source.locator}]`);
if (cal.undated.length) console.log("Undated (announced on Slack):");
for (const d of cal.undated) console.log(`  ${d.title} [${d.owner ?? "Operations"}; ${d.source.locator}]`);
