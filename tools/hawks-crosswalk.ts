/**
 * Rebuild leagues/hawks/espn-ids.json (Fantrax scorerId -> ESPN athlete id) from a roster capture and ESPN's rosters.
 *   pnpm hawks:crosswalk [--roster fixtures/hawks/fantrax/team-roster-2026-10-21.json] [--season 2027] [--write]
 * Only unique full-name matches are added (aliases from name-aliases.json applied); existing entries are kept unless
 * ESPN now resolves the name to a different id, which is reported and NOT changed. Nothing is ever guessed. Without
 * --write the result is printed only.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseRosterInfo } from "@fa/connector-fantrax";
import { SOURCES, fetchText, matchNbaNames, parseCsv, parseNbaRosters } from "@fa/ingest";
import type { NbaIdCrosswalk } from "@fa/planner";

function arg(name: string, fallback = ""): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const root = process.cwd();

export function mergeCrosswalk(
  existing: NbaIdCrosswalk,
  players: ReadonlyArray<{ id: string; name: string }>,
  matches: ReadonlyArray<{ name: string; athleteId?: string; via: string }>,
): { ids: NbaIdCrosswalk["ids"]; added: string[]; kept: string[]; conflicts: string[]; unmatched: string[] } {
  const ids: NbaIdCrosswalk["ids"] = { ...existing.ids };
  const added: string[] = [];
  const kept: string[] = [];
  const conflicts: string[] = [];
  const unmatched: string[] = [];
  for (const p of players) {
    const m = matches.find((x) => x.name === p.name);
    const found = m?.via === "unique" ? m.athleteId : undefined;
    const have = ids[p.id];
    if (have) {
      if (found && found !== have.espnId) conflicts.push(`${p.name} (${p.id}): file says ${have.espnId}, ESPN's name match says ${found}; left as is`);
      else kept.push(p.name);
      continue;
    }
    if (found) {
      ids[p.id] = { name: p.name, espnId: found };
      added.push(`${p.name} (${p.id}) -> ${found}`);
    } else unmatched.push(`${p.name} (${p.id}): ${m?.via ?? "none"}`);
  }
  return { ids, added, kept, conflicts, unmatched };
}

async function main(): Promise<void> {
  const season = Number(arg("season", "2027"));
  const path = join(root, "leagues/hawks/espn-ids.json");
  const existing = JSON.parse(readFileSync(path, "utf8")) as NbaIdCrosswalk & { note: string };
  const aliases = JSON.parse(readFileSync(join(root, "leagues/hawks/name-aliases.json"), "utf8")).aliases as Record<string, string>;
  const captured = JSON.parse(readFileSync(join(root, arg("roster", "fixtures/hawks/fantrax/team-roster-2026-10-21.json")), "utf8")) as { responses?: Array<{ data: unknown }> };
  const roster = parseRosterInfo(captured.responses ? captured.responses[0]!.data : captured);
  const rosters = parseNbaRosters(parseCsv((await fetchText(SOURCES.sdvNbaRosters.url({ season }), { cacheDir: join(root, "data/raw/nba"), cacheName: `rosters_${season}.csv`, maxAgeMs: 86_400_000 })).text));
  const players = roster.players.map((p) => ({ id: p.scorerId, name: p.name }));
  const result = mergeCrosswalk(existing, players, matchNbaNames(players.map((p) => p.name), rosters, { aliases }));
  console.log(`kept ${result.kept.length}; added ${result.added.length}${result.added.length ? ": " + result.added.join(", ") : ""}`);
  if (result.conflicts.length) console.log("CONFLICTS (check the ESPN player page, fix by hand):\n  " + result.conflicts.join("\n  "));
  if (result.unmatched.length) console.log("unmatched (not on an NBA roster in ESPN's file, or ambiguous):\n  " + result.unmatched.join("\n  "));
  if (process.argv.includes("--write")) {
    writeFileSync(path, JSON.stringify({ note: existing.note, ids: result.ids }, null, 2) + "\n");
    console.log(`wrote ${path}`);
  } else console.log("dry run; add --write to save");
}

if (process.argv[1] && /hawks-crosswalk/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
