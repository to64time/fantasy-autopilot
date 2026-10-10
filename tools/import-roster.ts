/**
 * Import a league's rosters from an ATMFL scrape dump (or a pasted Yahoo page for one team) and store
 * them as a "roster-import" snapshot the planner reads.
 *   DATABASE_URL=... pnpm roster:import --file fixtures/hypeseason/scrape-2026-w05.txt [--league hypeseason]
 *   DATABASE_URL=... pnpm roster:import --paste my-team.txt --team 6 --week 6
 * Without DATABASE_URL it validates and prints the import instead of saving it.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parseScrape, parseYahooTeamPaste, rosterFromPaste, rosterFromScrape, type ImportedPlayer } from "@fa/connector-manual";
import { openPostgres } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";

const { values } = parseArgs({
  options: {
    file: { type: "string" },
    paste: { type: "string" },
    team: { type: "string", default: "6" },
    week: { type: "string" },
    season: { type: "string", default: "2026" },
    league: { type: "string", default: "hypeseason" },
  },
});
const season = Number(values.season);
const ruleset = requireRuleset(JSON.parse(readFileSync(`leagues/${values.league}/ruleset.v1.json`, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(season));
const rosters: Record<string, ImportedPlayer[]> = {};
let week: number | undefined;
let problems = 0;
if (values.file) {
  const rows = parseScrape(readFileSync(values.file, "utf8")).rows;
  for (const t of new Set(rows.map((r) => r.team))) {
    const snap = rosterFromScrape({ leagueId: values.league!, season, team: t, rows, ruleset, index });
    week = snap.period.week;
    if (!snap.ok) {
      problems++;
      console.error(`team ${t}:`, snap.unresolved, snap.violations.filter((v) => v.severity === "error"));
    }
    rosters[String(t)] = snap.players;
  }
} else if (values.paste) {
  if (!values.week) throw new Error("--week is required with --paste");
  week = Number(values.week);
  const snap = rosterFromPaste({ leagueId: values.league!, period: { season, week }, rows: parseYahooTeamPaste(readFileSync(values.paste, "utf8")), ruleset, index });
  if (!snap.ok) {
    problems++;
    console.error("paste:", snap.unresolved, snap.violations.filter((v) => v.severity === "error"));
  }
  rosters[values.team!] = snap.players;
} else throw new Error("--file or --paste is required");

console.log(`${Object.keys(rosters).length} roster(s) for ${values.league}, week ${week}, ${problems} with problems`);
for (const [t, ps] of Object.entries(rosters)) console.log(`  team ${t}: ${ps.length} players, ${ps.filter((p) => p.slot !== "BN" && p.slot !== "IR").length} starters`);
if (problems) process.exit(1);
if (process.env.DATABASE_URL) {
  const { db, close } = openPostgres(process.env.DATABASE_URL);
  try {
    const id = await saveSnapshot(db, { leagueId: values.league!, source: values.file ? "atmfl-scrape" : "yahoo-paste", kind: "roster-import", periodKey: `${season}-w${String(week).padStart(2, "0")}`, fetchedAt: new Date(), payload: { rosters } });
    console.log(`saved roster-import snapshot ${id}`);
  } finally {
    await close();
  }
} else console.log("DATABASE_URL not set: validated only, nothing saved");
