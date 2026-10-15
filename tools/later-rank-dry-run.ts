/**
 * Dry run of the later-week rank rule on a real week (docs/MODEL.md → "The later-week rank" → the pass branch): the
 * plan from local files twice, the live rule and R1o (FantasyPros' rest-of-season rank on the weekly scale behind the
 * later weeks' mean), and what moves: the valuable list, the playoff odds, the stashes, my roster's rest-of-season values.
 *   pnpm later-rank:dry-run --week 6 [--ros data/raw/db_fpecr_latest.csv] [--roster fixtures/hypeseason/scrape-2026-w05.txt]
 * Nothing is recorded or sent.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { isRosPositionalRow } from "@fa/backtest";
import { parseCsv, parseWeeklyEcr } from "@fa/ingest";
import { type RankPage, laterRanks, makeForecaster, mapEcr, planWeek, restOfSeason } from "@fa/planner";
import type { FantasyPosition } from "@fa/players";
import { localPlanInput } from "./lib/local-plan-input";

const { values } = parseArgs({
  options: {
    week: { type: "string" },
    season: { type: "string", default: "2026" },
    roster: { type: "string", default: "fixtures/hypeseason/scrape-2026-w05.txt" },
    raw: { type: "string", default: "./data/raw" },
    ros: { type: "string", default: "./data/raw/db_fpecr_latest.csv" },
    team: { type: "string", default: "6" },
    now: { type: "string" },
  },
});
const week = Number(values.week);
if (!week) throw new Error("--week is required");
const input = localPlanInput({ season: Number(values.season), week, roster: values.roster!, raw: values.raw!, team: Number(values.team), now: values.now ? new Date(values.now) : undefined });
const SKILL = new Set<FantasyPosition>(["QB", "RB", "WR", "TE"]);
const page = (m: Map<string, { position: FantasyPosition; ecr: number }>): RankPage => new Map([...m].filter(([, r]) => SKILL.has(r.position)).map(([id, r]) => [id, { position: r.position, ecr: r.ecr }]));
const rosRaw = parseCsv(readFileSync(values.ros!, "utf8")).filter(isRosPositionalRow);
const rosRows = parseWeeklyEcr(rosRaw);
const rosById = mapEcr(rosRows, input.index, input.rosters);
const rosDates = [...new Set(rosRows.map((r) => r.scrapeDate))];
const skillRows = rosRows.filter((r) => SKILL.has(r.position)).length;
console.log(`ROS page: ${rosRows.length} rows scraped ${rosDates.join(", ")}; the planner's mapEcr resolves ${[...rosById.values()].filter((r) => SKILL.has(r.position)).length} of ${skillRows} skill rows (${((100 * [...rosById.values()].filter((r) => SKILL.has(r.position)).length) / skillRows).toFixed(1)}%; the backtest loader's rule resolved 99.4% or more in 2021-2025)`);
const fc = makeForecaster(input);
const laterRank = laterRanks("ros-order", { thisWeek: page(fc.ecrById as never), earlier: [], ros: page(rosById as never) });
console.log(`weekly page ${[...fc.ecrById.values()].filter((r) => SKILL.has(r.position)).length} skill rows (scraped ${[...new Set([...fc.ecrById.values()].map((r) => r.scrapeDate))].join(", ")}); R1o ranks ${laterRank.size} players`);
console.log(`Note: the newest ROS page ranks the week its scrape falls in; a page from before the last completed week's games is the lagged case, which the rule leaves on L0. This dry run applies it anyway to show the size of the change.`);

// The baseline is this week's rank explicitly (an empty override), so the comparison holds once the fixture's field is on.
const live = { ...input, laterRank: new Map<string, number>() };
const base = planWeek(live);
const withRule = planWeek({ ...input, laterRank });
const names = (p: typeof base) => new Map((p.valuable ?? []).map((v) => [v.name, v.reason]));
const v0 = names(base), v1 = names(withRule);
console.log(`\nValuable players (drop needs Kyle's approval): live ${v0.size}, R1o with the either-rule guardrail ${v1.size}`);
for (const [n, why] of v0) if (!v1.has(n)) console.log(`  loses the flag under R1o: ${n} (${why})`);
for (const [n, why] of v1) if (!v0.has(n)) console.log(`  gains the flag under R1o: ${n} (${why})`);
for (const [n, why] of v1) if (/either rule/.test(why)) console.log(`  kept by the either-rule guardrail (R1o alone would not flag him): ${n}`);
const po = (p: typeof base) => p.playoffs ? `${(100 * p.playoffs.mine.playoff).toFixed(1)}% playoffs, ${(100 * (p.playoffs.mine.champion ?? 0)).toFixed(1)}% title` : "no playoff odds";
console.log(`\nMy playoff odds: live ${po(base)} · R1o ${po(withRule)}`);
const st = (p: typeof base) => (p.stashes ?? []).map((s) => s.summary);
console.log(`\nStashes (waiver suggestions), live:\n${st(base).map((s) => `  ${s}`).join("\n") || "  none"}\nStashes, R1o:\n${st(withRule).map((s) => `  ${s}`).join("\n") || "  none"}`);
const same = JSON.stringify(base.lineup) === JSON.stringify(withRule.lineup) && base.winProbability === withRule.winProbability;
console.log(`\nThis week's lineup and win probability identical: ${same ? "yes" : "NO"}`);
const mine = input.rosters.get(input.myTeam) ?? [];
const r0 = restOfSeason(live).players, r1 = restOfSeason({ ...input, laterRank }).players;
const moves = mine.filter((p) => SKILL.has(p.position)).map((p) => ({ name: p.name, pos: p.position, live: r0.get(p.id)?.total ?? 0, r1o: r1.get(p.id)?.total ?? 0, rank: fc.forecastFor(p, week + 1).rank, later: laterRank.get(p.id) })).sort((a, b) => Math.abs(b.r1o - b.live) - Math.abs(a.r1o - a.live));
console.log(`\nMy roster, rest-of-season points through week 14 (live → R1o; weekly rank → R1o rank):`);
for (const m of moves) console.log(`  ${m.name.padEnd(24)} ${m.pos}  ${m.live.toFixed(1).padStart(6)} → ${m.r1o.toFixed(1).padStart(6)}  (${m.rank?.toFixed(1) ?? "-"} → ${m.later?.toFixed(0) ?? "live"})`);
