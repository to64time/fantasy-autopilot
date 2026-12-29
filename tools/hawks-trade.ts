/**
 * Grade an NBA trade for the Hawks: the five-season dynasty grade (docs/NBA-DYNASTY.md) and this season's rest-of-season
 * grade beside it (nothing is sent; every trade is Kyle's own move on WordPress). Picks are not taken here (the site
 * adds the ones Kyle sends from FODS); contracts and the cap are the site's (FODS's salaries).
 *   pnpm hawks:trade --give <fantrax ids, comma-separated> --get <ids> --their <getTeamRosterInfo capture of their team>
 *                    [--roster <capture of Kyle's team>] [--date YYYY-MM-DD] [--season <end year>]
 * Kyle's side: `--roster`, else the newest plan read the worker stored (needs DATABASE_URL), else it stops (audit BUG-034:
 * the Oct 21 2026 capture was the silent default); the printout names the roster used and its date. The season: the
 * date's (`env.nbaSeason`, July rollover), not a fixed 2027.
 * Their capture: the same getTeamRosterInfo JSON saved from Fantrax with their team displayed (docs/fantrax-survey.md).
 * Ids are Fantrax scorer ids (leagues/hawks/espn-ids.json lists the Hawks'); the printout shows every id first.
 *
 * Both teams are valued by the worker's own builder (apps/worker/src/lib/hawks.ts `hawksTeamValues`, what a site read
 * stores): the same id matching and namesake handling, the same newest-wins injury report (ESPN's report against the
 * Fantrax tag in the capture; the live ESPN list needs the cloud browser, so ESPN's daily file stands in, as in the
 * worker when that read fails), the dynasty values with the current season's start (audit BUG-077: this tool had its
 * own copy, with neither). Sources are cached in data/raw/nba (DATA_RAW_DIR).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type FantraxRoster, parseRosterInfo } from "@fa/connector-fantrax";
import { easternDay } from "@fa/ingest";
import { type DynastyFit, type NbaFit, windowWeights } from "@fa/models";
import { type DynastyAsset, type NbaIdCrosswalk, type RosPlayerValue, gradeNbaDynastyTrade, gradeNbaTrade, seasonLabel } from "@fa/planner";
import { requireRuleset } from "@fa/rules";
import { env } from "../apps/worker/src/lib/env";
import { type HawksTeamValues, hawksTeamValues, loadHawksSources } from "../apps/worker/src/lib/hawks";
import { hawksToolRoster } from "./lib/hawks-roster";

function arg(name: string, fallback = ""): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const root = process.cwd();
process.env.DATA_RAW_DIR ??= join(root, "data/raw/nba");

function loadCapture(path: string): FantraxRoster {
  const captured = JSON.parse(readFileSync(join(root, path), "utf8")) as { responses?: Array<{ data: unknown }> };
  return parseRosterInfo(captured.responses ? captured.responses[0]!.data : captured);
}

/** Each roster player's values over the window, as the site builds them (apps/web/lib/hawks-trade.ts `dynastyAssets`). */
function assets(v: HawksTeamValues, seasons: number): DynastyAsset[] {
  return v.players.map((p) => {
    const ros = v.ros.find((r) => r.id === p.id)?.ros ?? 0;
    const d = v.dynasty?.values.find((x) => x.id === p.id);
    return { id: p.id, name: p.name, kind: "player" as const, values: [ros, ...Array.from({ length: seasons - 1 }, (_, i) => d?.later[i] ?? 0)], ...(d ? { note: `${d.basis}: ${d.note}`, flags: d.flags } : {}) };
  });
}

/** A G-League player has no rest-of-season value; he is added at 0 only when he is in the trade (the site's `withMinors`). */
function withMinors(v: HawksTeamValues, ids: readonly string[]): RosPlayerValue[] {
  const extra = ids
    .filter((id) => !v.ros.some((r) => r.id === id))
    .map((id) => v.players.find((p) => p.id === id))
    .filter((p): p is HawksTeamValues["players"][number] => !!p && p.status === "minors")
    .map((p) => ({ id: p.id, name: p.name, gamesRemaining: 0, perGame: 0, pPlay: 0, ros: 0, horizonGames: 0, horizon: 0, note: "G-League unit: no rest-of-season value" }));
  return [...v.ros, ...extra];
}

async function main(): Promise<void> {
  const season = Number(arg("season", String(env.nbaSeason())));
  const date = arg("date", easternDay(new Date()));
  const give = arg("give").split(",").filter(Boolean);
  const get = arg("get").split(",").filter(Boolean);
  const theirPath = arg("their");
  if (!theirPath) throw new Error("--their <capture> is required (their getTeamRosterInfo JSON)");
  const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
  const fit = JSON.parse(readFileSync(join(root, "fixtures/models/nba-v1.json"), "utf8")) as NbaFit;
  const dynastyFit = JSON.parse(readFileSync(join(root, "fixtures/models/nba-dynasty-v1.json"), "utf8")) as DynastyFit;
  const aliases = JSON.parse(readFileSync(join(root, "leagues/hawks/name-aliases.json"), "utf8")).aliases as Record<string, string>;
  const crosswalk = JSON.parse(readFileSync(join(root, "leagues/hawks/espn-ids.json"), "utf8")) as NbaIdCrosswalk;
  const my = await hawksToolRoster(root, arg("roster") || undefined);
  console.log(`my roster: ${my.label}`);
  const mine = my.roster;
  const theirs = loadCapture(theirPath);

  // The worker's sources and builder, as a site read uses them (apps/worker/src/trigger/hawks-read.ts).
  const sources = await loadHawksSources(season, { dynasty: ruleset });
  sources.ruleset = ruleset;
  if (sources.dynastyError) console.log(sources.dynastyError);
  const myValues = hawksTeamValues({ roster: mine, sources, fit, date, crosswalk, aliases, dynastyFit });
  const theirValues = hawksTeamValues({ roster: theirs, sources, fit, date, crosswalk, aliases, dynastyFit });
  const window = myValues.dynasty?.window ?? { seasons: dynastyFit.window.seasons, decay: dynastyFit.window.decay };
  const myAssets = assets(myValues, window.seasons);
  const theirAssets = assets(theirValues, window.seasons);
  const seasonsList = Array.from({ length: window.seasons }, (_, i) => season + i);
  const show = (title: string, rows: DynastyAsset[], ros: readonly RosPlayerValue[]) => {
    console.log(`\n${title}`);
    console.log(`  ${"id".padEnd(6)} ${"name".padEnd(22)} ${seasonsList.map((s) => seasonLabel(s).padStart(8)).join(" ")}`);
    for (const a of [...rows].sort((x, y) => y.values[0]! - x.values[0]!)) console.log(`  ${a.id.padEnd(6)} ${a.name.padEnd(22)} ${a.values.map((v) => v.toFixed(0).padStart(8)).join(" ")}  ${ros.find((x) => x.id === a.id)?.note ?? "no rest-of-season value"} | ${a.note ?? "no dynasty value"}${a.flags?.length ? ` | ${a.flags.join("; ")}` : ""}`);
  };
  show(`Hawks (${mine.teamId}), ${date}, ${fit.version} + ${dynastyFit.version} (first column: rest of season):`, myAssets, myValues.ros);
  show(`Their team (${theirs.teamId}):`, theirAssets, theirValues.ros);
  for (const v of [myValues, theirValues]) if (v.unmatched.length) console.log(`\n${v.teamName}: not on an ESPN roster (no data): ${v.unmatched.join(", ")}`);
  if (!give.length && !get.length) {
    console.log("\nNo --give / --get: values only.");
    return;
  }
  const g = gradeNbaTrade({ roster: withMinors(myValues, give), gives: give }, { roster: withMinors(theirValues, get), gives: get });
  const r1 = (x: number) => (x >= 0 ? "+" : "") + (Math.round(x * 10) / 10).toFixed(1);
  if (myValues.dynasty?.values.length && theirValues.dynasty?.values.length) {
    // Kyle's trade weights (Oct 31 2026, front-office.json trades.weights) as the plan carries them, today's × decay beside.
    const today = windowWeights(dynastyFit);
    const tradeWeights = window.weights?.length === seasonsList.length ? window.weights : undefined;
    const gamesLeft = Math.max(0, ...myValues.ros.map((r) => r.gamesRemaining));
    const byToday = gradeNbaDynastyTrade({ roster: myAssets, gives: give }, { roster: theirAssets, gives: get }, { seasons: seasonsList, weights: today, gamesLeft });
    const d = tradeWeights ? gradeNbaDynastyTrade({ roster: myAssets, gives: give }, { roster: theirAssets, gives: get }, { seasons: seasonsList, weights: tradeWeights, gamesLeft }) : byToday;
    console.log(`\nDynasty (${seasonsList.length} seasons, weighted ${d.weights.map((w) => w.toFixed(2)).join(" / ")}): ${d.verdict.toUpperCase()} — ${d.reasons.join("; ")}`);
    console.log(`  me per game ${r1(d.my.perGame)} (weighted ${r1(d.my.delta)}); them per game ${r1(d.their.perGame)}`);
    if (tradeWeights) console.log(`  by today's weights (× ${window.decay} each): ${byToday.verdict} · me per game ${r1(byToday.my.perGame)}; them ${r1(byToday.their.perGame)}`);
  } else console.log(`\nNo dynasty grade: ${myValues.dynasty?.note ?? theirValues.dynasty?.note ?? "the dynasty values could not be computed"}`);
  console.log("\nThis season only (rest of season):");
  console.log(`\nGive ${give.join(", ")} (ROS ${g.giveRos.toFixed(1)}) for ${get.join(", ")} (ROS ${g.getRos.toFixed(1)})`);
  console.log(`  me:   ${g.my.before.toFixed(1)} → ${g.my.after.toFixed(1)} (${r1(g.my.delta)}; next 7 days ${r1(g.my.horizonDelta)})`);
  console.log(`  them: ${g.their.before.toFixed(1)} → ${g.their.after.toFixed(1)} (${r1(g.their.delta)}; next 7 days ${r1(g.their.horizonDelta)})`);
  console.log(`  verdict: ${g.verdict.toUpperCase()} — ${g.reasons.join("; ")}`);
  console.log(`  (lineup-weighted: top ${g.weights.starters} in full, the rest × ${g.weights.benchWeight}; heuristic, docs/NBA-MODEL.md. The dynasty verdict adds the later seasons (docs/NBA-DYNASTY.md); contracts and the cap are on the site.)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
