/**
 * Import a league's rosters from an ATMFL scrape dump (or a pasted Yahoo page for one team) and store
 * them as a "roster-import" snapshot the planner reads.
 *   DATABASE_URL=... pnpm roster:import --file fixtures/hypeseason/scrape-2026-w05.txt [--league hypeseason]
 *   DATABASE_URL=... pnpm roster:import --paste my-team.txt --team 6 --week 6
 * Without DATABASE_URL it validates and prints the import instead of saving it. A pasted team is saved merged into the
 * latest full import (the other teams, standings and offers carried over), never alone: the worker reads the newest
 * import as the whole league (audit BUG-034); without a full import nothing is saved. Nor is a scrape with no team or
 * fewer teams than the league's, teams on different weeks, or a week outside 1-18 (audit BUG-184).
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parseScrape, parseYahooTeamPaste, rosterFromPaste, rosterFromScrape, type ImportedPlayer } from "@fa/connector-manual";
import { openPostgres } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { type RosterImportRow, latestFullImport, mergePastedTeam, rosterImportRefusal } from "./lib/roster-merge";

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
// The league's team count (its team names in leagues.json): what makes a roster import full.
const leagueEntry = (JSON.parse(readFileSync("leagues/leagues.json", "utf8")) as { leagues?: Array<{ id: string; teamNames?: Record<string, string> }> }).leagues?.find((l) => l.id === values.league);
const leagueTeams = leagueEntry?.teamNames ? Object.keys(leagueEntry.teamNames).length : undefined;
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(season));
const rosters: Record<string, ImportedPlayer[]> = {};
let week: number | undefined;
/** Each team's week (a scrape) or the --week given (a paste): one import is one week (audit BUG-184). */
const weeks: Array<number | undefined> = [];
let problems = 0;
if (values.file) {
  const { rows, skipped } = parseScrape(readFileSync(values.file, "utf8"));
  // Lines the parser could not read: a truncated or garbled dump shows here (audit BUG-184).
  console.log(`${rows.length} row(s) read, ${skipped.length} line(s) skipped${skipped.length ? ` (first: ${JSON.stringify(skipped[0]!.slice(0, 80))})` : ""}`);
  for (const t of new Set(rows.map((r) => r.team))) {
    const snap = rosterFromScrape({ leagueId: values.league!, season, team: t, rows, ruleset, index });
    week = snap.period.week;
    weeks.push(snap.period.week);
    if (!snap.ok) {
      problems++;
      console.error(`team ${t}:`, snap.unresolved, snap.violations.filter((v) => v.severity === "error"));
    }
    rosters[String(t)] = snap.players;
  }
} else if (values.paste) {
  if (!values.week) throw new Error("--week is required with --paste");
  week = Number(values.week);
  weeks.push(week);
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
// No team, fewer teams than the league's, a week outside 1-18 or teams on different weeks: the worker would read it as
// the whole league (audit BUG-184), so nothing is saved, and a validation run says so too.
const refusal = rosterImportRefusal({ teams: Object.keys(rosters).length, weeks, leagueTeams, pasted: !!values.paste });
if (refusal) {
  console.error(`not saved: ${refusal}`);
  process.exit(1);
}
if (process.env.DATABASE_URL) {
  const { db, close } = openPostgres(process.env.DATABASE_URL);
  try {
    let payload: Record<string, unknown> | undefined = { rosters };
    if (values.paste) {
      // One pasted team goes on top of the latest full import, never alone (audit BUG-034).
      const recent = await db.query.snapshots.findMany({
        where: (s, { and, eq }) => and(eq(s.leagueId, values.league!), eq(s.kind, "roster-import")),
        orderBy: (s, { desc }) => [desc(s.fetchedAt)],
        limit: 50,
      });
      const rows = recent.map((r) => ({ id: r.id, periodKey: r.periodKey, fetchedAt: r.fetchedAt, payload: r.payload as RosterImportRow<ImportedPlayer>["payload"] }));
      const merged = mergePastedTeam(latestFullImport(rows, leagueTeams), values.team!, rosters[values.team!]!, { season, teams: leagueTeams });
      if ("refusal" in merged) {
        console.error(`not saved: ${merged.refusal}`);
        process.exitCode = 1;
        payload = undefined;
      } else {
        payload = merged.payload;
        console.log(merged.note);
      }
    }
    if (payload) {
      const id = await saveSnapshot(db, { leagueId: values.league!, source: values.file ? "atmfl-scrape" : "yahoo-paste", kind: "roster-import", periodKey: `${season}-w${String(week).padStart(2, "0")}`, fetchedAt: new Date(), payload });
      console.log(`saved roster-import snapshot ${id}`);
    }
  } finally {
    await close();
  }
} else console.log(`DATABASE_URL not set: validated only, nothing saved${values.paste ? " (a save merges the pasted team into the latest full import, or refuses without one)" : ""}`);
