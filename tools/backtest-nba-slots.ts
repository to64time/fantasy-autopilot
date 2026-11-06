/**
 * The brainstorm study's B2 (docs/BRAINSTORM-STUDY.md, rules fixed Nov 5 2026 before the first run): a team's own
 * first by its strength now (R1) against the round's mean slot (R0), per horizon 0-3, on ESPN's box scores 2005-2026
 * and the league's lottery as read for the study.
 *   pnpm backtest:nba:slots [--raw ./data/raw/nba/history] [--out docs/backtest/brainstorm-b2.json] [--floor force|nba]
 * Inputs (gitignored): player_box_<2005-2026>.parquet.
 * `--write-fit fixtures/models/nba-dynasty-v1.json --version <above the live> --floor nba` (Kyle, Nov 5 2026: "Scale by
 * ratio", "Build it, PR, merge, deploy") writes the passing horizons' ratios as the fit's `draft.byRank`, built on the
 * live fit; refused without the NBA's draw or a version above the live one (audit BUG-075).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { SLOTS_STUDY, type TeamSeason, earlyRanks, finalRanks, lotteryExpectation, secondRoundSlot, slotsVariant } from "@fa/backtest";
import { ESPN_TEAM_IDS, parseParquet } from "@fa/ingest";
import { type DynastyFit, draftSlotValue } from "@fa/models";
import { guardFitWrite, readFixture } from "./lib/fit-guard";

const { values } = parseArgs({
  options: {
    raw: { type: "string", default: "./data/raw/nba/history" },
    fit: { type: "string", default: "fixtures/models/nba-dynasty-v1.json" },
    out: { type: "string", default: "docs/backtest/brainstorm-b2.json" },
    /** "force" (the pre-registered reading) or "nba" (the NBA's published draw, Kyle Nov 5 2026). */
    floor: { type: "string", default: "force" },
    /** 1 (B2) or 2 (B2-2nd: a team's own second, its slot by `secondRoundSlot`). */
    round: { type: "string", default: "1" },
    "write-fit": { type: "string" },
    version: { type: "string" },
  },
});
if (values["write-fit"] && (!values.version || values.floor !== "nba")) {
  console.error("--write-fit needs --version (above the fixture it replaces) and --floor nba (the NBA's own draw)");
  process.exit(1);
}
guardFitWrite(values["write-fit"], values.version ?? "");
const t0 = Date.now();
const FIRST = 2005;
const LAST = 2026;

// Team seasons: one row per (game, team) from the player rows, regular season, the 30 NBA teams.
const seasons = new Map<number, TeamSeason[]>();
const dataLog: Array<{ season: number; teams: number; games: [number, number] }> = [];
for (let s = FIRST; s <= LAST; s++) {
  const rows = await parseParquet(readFileSync(join(values.raw!, `player_box_${s}.parquet`)));
  const byTeam = new Map<string, Map<string, { date: string; gameId: string; diff: number; win: boolean }>>();
  for (const r of rows) {
    if (String(r.season_type) !== "2" || ESPN_TEAM_IDS[Number(r.team_id)] === undefined) continue;
    const team = String(r.team_id);
    const gameId = String(r.game_id);
    const games = byTeam.get(team) ?? byTeam.set(team, new Map()).get(team)!;
    if (games.has(gameId)) continue;
    const diff = Number(r.team_score) - Number(r.opponent_team_score);
    if (!Number.isFinite(diff)) continue;
    games.set(gameId, { date: String(r.game_date_time ?? r.game_date), gameId, diff, win: diff > 0 });
  }
  const list = [...byTeam].map(([teamId, g]) => ({ teamId, season: s, games: [...g.values()] }));
  seasons.set(s, list);
  const counts = list.map((t) => t.games.length);
  dataLog.push({ season: s, teams: list.length, games: [Math.min(...counts), Math.max(...counts)] });
}
console.log(`seasons ${FIRST}-${LAST} read (${Date.now() - t0} ms): ${dataLog.map((d) => `${d.season}:${d.teams}t/${d.games[0]}-${d.games[1]}g`).join(" ")}`);
const bad = dataLog.filter((d) => d.teams !== SLOTS_STUDY.teams);
if (bad.length) console.log(`warning: seasons without 30 teams: ${bad.map((d) => d.season).join(", ")}`);

// W(n): a first at slot n over its first four career years, the live fit's S1 curve.
const fit = JSON.parse(readFileSync(values.fit!, "utf8")) as DynastyFit;
const slotFit = { ...fit, draft: { rule: fit.draft.rule, years: fit.draft.years } } as DynastyFit;
const W = (n: number) => Array.from({ length: SLOTS_STUDY.windowYears }, (_, i) => SLOTS_STUDY.decay ** i * draftSlotValue(slotFit, n, i + 1)).reduce((a, b) => a + b, 0);
const round = values.round === "2" ? 2 : 1;
// Round 1: the first's own slot; round 2: the second's slot from the first's (`secondRoundSlot`, the NBA's order).
const slotValue = (s1: number) => (round === 1 ? W(s1) : W(secondRoundSlot(s1)));
const R0 = Array.from({ length: 30 }, (_, i) => W(i + 1 + (round === 1 ? 0 : 30))).reduce((a, b) => a + b, 0) / 30;
const floorRule = (values.floor === "nba" ? "nba" : "force") as "nba" | "force";
const V = lotteryExpectation(slotValue, SLOTS_STUDY.draws, SLOTS_STUDY.lotterySeed, floorRule);
const expectedSlot = lotteryExpectation((n) => n, SLOTS_STUDY.draws, SLOTS_STUDY.lotterySeed, floorRule);
console.log(`lottery floor rule: ${floorRule}; round ${round}`);
console.log(`W(n): 1st ${W(1).toFixed(0)}, 8th ${W(8).toFixed(0)}, 16th ${W(16).toFixed(0)}, 30th ${W(30).toFixed(0)}; R0 (round mean) ${R0.toFixed(0)}`);
console.log(`V by final rank, worst first: ${V.map((v) => v.toFixed(0)).join(" ")}`);
console.log(`expected slot, worst first: ${expectedSlot.map((v) => v.toFixed(1)).join(" ")}`);

const variants = [
  slotsVariant("early 10 games, buckets of 5 (primary)", seasons, V, R0, (t) => earlyRanks(seasons.get(t)!)),
  slotsVariant("early 10 games, buckets of 10", seasons, V, R0, (t) => earlyRanks(seasons.get(t)!), 10),
  slotsVariant("prior season's final rank, buckets of 5", seasons, V, R0, (t) => (seasons.has(t - 1) ? finalRanks(seasons.get(t - 1)!) : undefined)),
];
for (const v of variants) {
  console.log(`\n${v.label}`);
  for (const h of v.horizons)
    console.log(`  k=${h.k}: train ${h.trainPairs}, test ${h.testPairs}; RMSE R0 ${h.rmse.R0.toFixed(1)}, R1 ${h.rmse.R1.toFixed(1)}; R1 − R0 ${h.bootstrap.diff.mean.toFixed(1)} [${h.bootstrap.diff.lo.toFixed(1)}, ${h.bootstrap.diff.hi.toFixed(1)}] -> ${h.decision}; table (best bucket first) ${h.table.map((x) => x.toFixed(0)).join(" / ")}`);
}

// The shipped form (Kyle, Nov 5 2026: "Scale by ratio"): per horizon that passed, every pair's table over the round mean.
const primary = variants[0]!;
const ratios = primary.horizons.filter((h) => h.decision === "R1").map((h) => ({ k: h.k, ratios: h.allTable.map((x) => Math.round((x / R0) * 1000) / 1000) }));
console.log(`\nshipped ratios (all seasons, primary): ${ratios.map((r) => `k=${r.k}: ${r.ratios.join(" / ")}`).join("; ")}`);
const report = { study: "docs/BRAINSTORM-STUDY.md → B2", ranAt: new Date().toISOString(), rules: SLOTS_STUDY, floorRule, fit: fit.version, data: dataLog, W: Array.from({ length: 30 }, (_, i) => W(i + 1)), R0, V, expectedSlot, round, variants, ratios };
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\nreport -> ${values.out} (${Date.now() - t0} ms)`);

if (values["write-fit"]) {
  const live = readFixture<DynastyFit>(values["write-fit"]);
  if (!live) {
    console.error(`no fit at ${values["write-fit"]}`);
    process.exit(1);
  }
  const out: DynastyFit = {
    ...live,
    version: values.version!,
    fittedAt: new Date().toISOString().slice(0, 10),
    // This round's rows replace the live ones for the round; the other round's rows stay (v1.3 firsts, v1.4 seconds).
    draft: { ...live.draft, byRank: { rule: "own-first-by-rank", bucket: SLOTS_STUDY.bucket, horizons: [...(live.draft.byRank?.horizons ?? []).filter((h) => (h.round ?? 1) !== round), ...ratios.map((r) => (round === 2 ? { ...r, round: 2 as const } : r))], source: [...(live.draft.byRank?.source ?? "").split(" | ").filter((x) => x && !x.startsWith(`round ${round}:`)), `round ${round}: B2${round === 2 ? "-2nd" : ""} (docs/BRAINSTORM-STUDY.md): NBA box scores ${FIRST}-${LAST}, early 10-game rank, the NBA's 3-2-1 draw, every season's pairs; ratio = bucket mean of V / the round mean ${R0.toFixed(1)}`].join(" | ") } },
    notes: [...(live.notes ?? []), `draft.byRank round ${round} (B2${round === 2 ? "-2nd" : ""}; Kyle Nov 5 2026 "Scale by ratio"${round === 2 ? ', "Yes, add it to the PR"' : ""}): a ${round === 1 ? "first" : "second"} this season and next × the ratio for its original team's map rank (${ratios.map((r) => `k=${r.k}: ${r.ratios.join(" / ")}`).join("; ")}); built on ${live.version}`],
  };
  writeFileSync(values["write-fit"], `${JSON.stringify(out, null, 2)}\n`);
  console.log(`fit -> ${values["write-fit"]} (${out.version}, on ${live.version})`);
}
