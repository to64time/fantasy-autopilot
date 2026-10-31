/**
 * Grade an NBA trade for the Hawks: the five-season dynasty grade (docs/NBA-DYNASTY.md) and this season's rest-of-season
 * grade beside it (nothing is sent; every trade is Kyle's own move on WordPress). Picks are not taken here (the site
 * adds the ones Kyle sends from FODS); contracts and the cap are the site's (FODS's salaries).
 *   pnpm hawks:trade --give <fantrax ids, comma-separated> --get <ids> --their <getTeamRosterInfo capture of their team>
 *                    [--roster fixtures/hawks/fantrax/team-roster-2026-10-21.json] [--date YYYY-MM-DD] [--season 2027]
 * Their capture: the same getTeamRosterInfo JSON saved from Fantrax with their team displayed (docs/fantrax-survey.md).
 * Ids are Fantrax scorer ids (leagues/hawks/espn-ids.json lists the Hawks'); the printout shows every id first.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type FantraxRoster, parseRosterInfo } from "@fa/connector-fantrax";
import { ESPN_TEAM_IDS, SOURCES, easternDay, fetchBytes, fetchText, latestNbaDepth, latestNbaInjuries, type NbaPlayerGame, parseCsv, parseNbaDepthCharts, parseNbaDraft, parseNbaInjuries, parseNbaPlayerBox, parseNbaRosters, parseNbaSchedule, parseParquet } from "@fa/ingest";
import { type DynastyFit, type DynastySeason, type NbaFit, buildDynastySeason, windowWeights } from "@fa/models";
import { DEPTH_RANK_MINUTES, type DynastyAsset, type DynastySources, type NbaIdCrosswalk, type RosPlayerInput, type RosPlayerValue, dynastyPlayerInputs, gradeNbaDynastyTrade, gradeNbaTrade, nbaAppearances, parseTradeRules, nbaDynastyValues, nbaRestOfSeason, resolveNbaIds, seasonLabel } from "@fa/planner";
import { requireRuleset } from "@fa/rules";

function arg(name: string, fallback = ""): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const root = process.cwd();
const cacheDir = join(root, "data/raw/nba");
const DAY = 24 * 3_600_000;

function loadCapture(path: string): FantraxRoster {
  const captured = JSON.parse(readFileSync(join(root, path), "utf8")) as { responses?: Array<{ data: unknown }> };
  return parseRosterInfo(captured.responses ? captured.responses[0]!.data : captured);
}

async function main(): Promise<void> {
  const season = Number(arg("season", "2027"));
  const date = arg("date", easternDay(new Date()));
  const give = arg("give").split(",").filter(Boolean);
  const get = arg("get").split(",").filter(Boolean);
  const theirPath = arg("their");
  if (!theirPath) throw new Error("--their <capture> is required (their getTeamRosterInfo JSON)");
  const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
  const fit = JSON.parse(readFileSync(join(root, "fixtures/models/nba-v1.json"), "utf8")) as NbaFit;
  const aliases = JSON.parse(readFileSync(join(root, "leagues/hawks/name-aliases.json"), "utf8")).aliases as Record<string, string>;
  const crosswalk = JSON.parse(readFileSync(join(root, "leagues/hawks/espn-ids.json"), "utf8")) as NbaIdCrosswalk;
  const mine = loadCapture(arg("roster", "fixtures/hawks/fantrax/team-roster-2026-10-21.json"));
  const theirs = loadCapture(theirPath);

  const text = async (key: keyof typeof SOURCES, s: number, maxAgeMs = DAY) => (await fetchText(SOURCES[key].url({ season: s }), { cacheDir, cacheName: `${key === "sdvNbaPlayerBox" ? "player_box" : key === "sdvNbaSchedule" ? "nba_schedule" : "rosters"}_${s}.csv`, maxAgeMs })).text;
  const schedule = parseNbaSchedule(parseCsv(await text("sdvNbaSchedule", season)));
  const rosters = parseNbaRosters(parseCsv(await text("sdvNbaRosters", season)));
  const box = [...parseNbaPlayerBox(parseCsv(await text("sdvNbaPlayerBox", season - 1, 30 * DAY))), ...parseNbaPlayerBox(parseCsv(await text("sdvNbaPlayerBox", season, 6 * 3_600_000)))];
  const history = new Map<string, NbaPlayerGame[]>();
  for (const g of box) (history.get(g.athleteId) ?? history.set(g.athleteId, []).get(g.athleteId)!).push(g);
  for (const list of history.values()) list.sort((a, b) => a.gameDate.localeCompare(b.gameDate));
  const injuries = latestNbaInjuries(parseNbaInjuries(await parseParquet((await fetchBytes(SOURCES.sdvNbaInjuries.url({ season }))).bytes)));
  const depth = latestNbaDepth(parseNbaDepthCharts(await parseParquet((await fetchBytes(SOURCES.sdvNbaDepthCharts.url({ season }))).bytes)));

  const inputs = (r: FantraxRoster): RosPlayerInput[] => {
    const resolved = resolveNbaIds(r.players.map((p) => ({ id: p.scorerId, name: p.name })), rosters, { crosswalk, aliases });
    return r.players
      .filter((p) => p.status !== "minors")
      .map((p) => {
        const m = resolved.get(p.scorerId)!;
        const espn = m.athleteId ? rosters.find((x) => x.athleteId === m.athleteId) : undefined;
        const rank = m.athleteId ? depth.byAthlete.get(m.athleteId)?.rank : undefined;
        return { id: p.scorerId, name: p.name, team: espn?.team, position: p.positions[0] ?? "G", history: m.athleteId ? history.get(m.athleteId) ?? [] : [], injury: m.athleteId ? injuries.byAthlete.get(m.athleteId) : undefined, onIl: p.status === "ir", appearances: m.athleteId ? nbaAppearances(history.get(m.athleteId) ?? [], espn?.team, schedule, date) : undefined, priorMinutes: rank !== undefined ? DEPTH_RANK_MINUTES[rank] ?? 2 : undefined };
      });
  };
  const myRos = nbaRestOfSeason({ ruleset, fit, schedule, date, players: inputs(mine) });
  const theirRos = nbaRestOfSeason({ ruleset, fit, schedule, date, players: inputs(theirs) });
  // Dynasty inputs, as the worker loads them (apps/worker/src/lib/hawks.ts → loadDynastySources).
  const dynastyFit = JSON.parse(readFileSync(join(root, "fixtures/models/nba-dynasty-v1.json"), "utf8")) as DynastyFit;
  const seasons = new Map<number, DynastySeason>();
  for (let s = season - 3; s <= season - 1; s++) {
    const rows = (await parseParquet((await fetchBytes(SOURCES.sdvNbaPlayerBoxParquet.url({ season: s }))).bytes)).filter((r) => ESPN_TEAM_IDS[Number(r.team_id)] !== undefined);
    seasons.set(s, buildDynastySeason(s, parseNbaPlayerBox(rows), ruleset));
  }
  const csv = async (key: "sdvNbaDraft" | "sdvNbaRosters", s: number) => (await fetchText(SOURCES[key].url({ season: s }), { cacheDir, cacheName: `${key === "sdvNbaDraft" ? "draft" : "rosters"}_${s}.csv`, maxAgeMs: 30 * DAY })).text;
  const dynasty: DynastySources = {
    currentSeason: season,
    seasons,
    draft: [...parseNbaDraft(parseCsv(await csv("sdvNbaDraft", season - 1))), ...parseNbaDraft(parseCsv(await csv("sdvNbaDraft", season - 2)))],
    birthDates: new Map(parseNbaRosters(parseCsv(await csv("sdvNbaRosters", season - 1))).filter((r) => r.dateOfBirth).map((r) => [r.athleteId, r.dateOfBirth!])),
  };
  const assets = (r: FantraxRoster, ros: readonly RosPlayerValue[]): DynastyAsset[] => {
    const resolved = resolveNbaIds(r.players.map((p) => ({ id: p.scorerId, name: p.name })), rosters, { crosswalk, aliases });
    const values = nbaDynastyValues({ fit: dynastyFit, currentSeason: season, seasons, draft: dynasty.draft }, dynastyPlayerInputs(r.players.map((p) => ({ id: p.scorerId, name: p.name, athleteId: resolved.get(p.scorerId)?.athleteId })), { dynasty, espnRosters: rosters, history }, aliases));
    return r.players.map((p) => {
      const v = values.find((x) => x.id === p.scorerId)!;
      return { id: p.scorerId, name: p.name, kind: "player" as const, values: [ros.find((x) => x.id === p.scorerId)?.ros ?? 0, ...v.later], note: `${v.basis}: ${v.note}`, flags: v.flags };
    });
  };
  const myAssets = assets(mine, myRos);
  const theirAssets = assets(theirs, theirRos);
  const seasonsList = Array.from({ length: dynastyFit.window.seasons }, (_, i) => season + i);
  const show = (title: string, rows: DynastyAsset[], ros: readonly RosPlayerValue[]) => {
    console.log(`\n${title}`);
    console.log(`  ${"id".padEnd(6)} ${"name".padEnd(22)} ${seasonsList.map((s) => seasonLabel(s).padStart(8)).join(" ")}`);
    for (const a of [...rows].sort((x, y) => y.values[0]! - x.values[0]!)) console.log(`  ${a.id.padEnd(6)} ${a.name.padEnd(22)} ${a.values.map((v) => v.toFixed(0).padStart(8)).join(" ")}  ${ros.find((x) => x.id === a.id)?.note ?? "no rest-of-season value"} | ${a.note}${a.flags?.length ? ` | ${a.flags.join("; ")}` : ""}`);
  };
  show(`Hawks (${mine.teamId}), ${date}, ${fit.version} + ${dynastyFit.version} (first column: rest of season):`, myAssets, myRos);
  show(`Their team (${theirs.teamId}):`, theirAssets, theirRos);
  if (!give.length && !get.length) {
    console.log("\nNo --give / --get: values only.");
    return;
  }
  const g = gradeNbaTrade({ roster: myRos, gives: give }, { roster: theirRos, gives: get });
  const r1 = (x: number) => (x >= 0 ? "+" : "") + (Math.round(x * 10) / 10).toFixed(1);
  // Kyle's trade weights (Oct 31 2026, front-office.json trades.weights) as on the site, today's × decay beside.
  const tradeWeights = parseTradeRules(JSON.parse(readFileSync(join(root, "leagues/hawks/front-office.json"), "utf8")).trades, dynastyFit.window.seasons)?.weights;
  const gamesLeft = Math.max(0, ...myRos.map((r) => r.gamesRemaining));
  const today = gradeNbaDynastyTrade({ roster: myAssets, gives: give }, { roster: theirAssets, gives: get }, { seasons: seasonsList, weights: windowWeights(dynastyFit), gamesLeft });
  const d = tradeWeights ? gradeNbaDynastyTrade({ roster: myAssets, gives: give }, { roster: theirAssets, gives: get }, { seasons: seasonsList, weights: tradeWeights, gamesLeft }) : today;
  console.log(`\nDynasty (${seasonsList.length} seasons, weighted ${d.weights.map((w) => w.toFixed(2)).join(" / ")}): ${d.verdict.toUpperCase()} — ${d.reasons.join("; ")}`);
  console.log(`  me per game ${r1(d.my.perGame)} (weighted ${r1(d.my.delta)}); them per game ${r1(d.their.perGame)}`);
  if (tradeWeights) console.log(`  by today's weights (× ${dynastyFit.window.decay} each): ${today.verdict} · me per game ${r1(today.my.perGame)}; them ${r1(today.their.perGame)}`);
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
