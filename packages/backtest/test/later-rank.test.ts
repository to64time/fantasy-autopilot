/**
 * The later-week rank harness (docs/MODEL.md → "The later-week rank — deep dive (round 2 item 10)"): the ROS page filter,
 * the arms' rank maps, and the rows: later weeks only, byes skipped, arms identical wherever their ranks agree.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { EcrRow, TeamGameView } from "@fa/ingest";
import type { PlayerWeekFact } from "@fa/models";
import { PlayerIndex } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { type Loaded, type SeasonData, isRosPositionalRow, laterRankAt, originRows } from "../src/index";
import type { LiveFit } from "../src/run";

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const fit = JSON.parse(readFileSync(`${root}fixtures/models/nfl-v1.json`, "utf8")) as LiveFit;

const TEAMS_NFL = ["BUF", "LA", "DET", "KC", "NYJ", "MIA", "SEA", "ARI"] as const;
const POS = ["QB", "RB", "WR", "TE", "K"] as const;

/** A synthetic season: 8 NFL teams, 14 weeks, every week a page of 5 × 16 skill players + 8 defenses, lines on every game. */
function season(year: number): SeasonData {
  const teamGames = new Map<string, TeamGameView>();
  const weeks = Array.from({ length: 14 }, (_, i) => i + 1);
  for (const w of weeks) {
    for (let i = 0; i < TEAMS_NFL.length; i += 2) {
      const [h, a] = [TEAMS_NFL[i]!, TEAMS_NFL[i + 1]!];
      if (w === 7 && h === "BUF") continue; // a bye
      const base = { kickoff: new Date(Date.UTC(year, 8, 7 + 7 * (w - 1), 17)), gameId: `${year}_${String(w).padStart(2, "0")}_${a}_${h}`, total: 46, final: w < 14 };
      teamGames.set(`${year}|${w}|${h}`, { ...base, team: h as never, opponent: a as never, home: true, impliedTotal: 24, favoredBy: 2, pointsAllowed: 20 });
      teamGames.set(`${year}|${w}|${a}`, { ...base, team: a as never, opponent: h as never, home: false, impliedTotal: 22, favoredBy: -2, pointsAllowed: 24 });
    }
  }
  const facts: PlayerWeekFact[] = [];
  const ecr: SeasonData["ecr"] = new Map();
  let n = 0;
  const players: Array<{ id: string; name: string; position: (typeof POS)[number]; team: string; rank: number }> = [];
  for (const pos of POS) for (let r = 1; r <= 2 * TEAMS_NFL.length; r++) players.push({ id: `p${++n}`, name: `Player ${n}`, position: pos, team: TEAMS_NFL[(r - 1) % TEAMS_NFL.length]!, rank: r });
  for (const w of weeks) {
    const page = new Map<string, EcrRow & { id: string }>();
    for (const p of players) {
      page.set(p.id, { id: p.id, scrapeDate: `${year}-09-${String(w).padStart(2, "0")}`, fantasyprosId: String(1000 + n), name: p.name, position: p.position, team: p.team as never, ecr: p.rank });
      if (teamGames.has(`${year}|${w}|${p.team}`)) facts.push({ season: year, week: w, id: p.id, name: p.name, position: p.position, team: p.team as never, stats: { rec: 4, rec_yd: 50 }, played: true });
    }
    for (const t of TEAMS_NFL) page.set(`DEF:${t}`, { id: `DEF:${t}`, scrapeDate: `${year}-09-${String(w).padStart(2, "0")}`, fantasyprosId: "", name: `${t} D/ST`, position: "DEF", team: t as never, ecr: TEAMS_NFL.indexOf(t) + 1 });
    ecr.set(w, page);
  }
  const byWeek = new Map<number, Map<string, PlayerWeekFact>>();
  const byPlayer = new Map<string, PlayerWeekFact[]>();
  for (const f of facts) {
    if (!byWeek.has(f.week)) byWeek.set(f.week, new Map());
    byWeek.get(f.week)!.set(f.id, f);
    if (!byPlayer.has(f.id)) byPlayer.set(f.id, []);
    byPlayer.get(f.id)!.push(f);
  }
  return { season: year, facts, byWeek, byPlayer, expected: [], expectedByPlayer: new Map(), injuries: [], rosters: new Map(), ecr, ros: new Map(), espn: new Map(), teamGames, weeks };
}
/** The same season with a rest-of-season page every week: the WR order reversed (WR16 is the ROS WR1). */
function withRos(s: SeasonData): SeasonData {
  const ros: SeasonData["ros"] = new Map();
  for (const [w, page] of s.ecr) {
    const m = new Map<string, EcrRow & { id: string }>();
    for (const [id, r] of page) m.set(id, r.position === "WR" ? { ...r, ecr: 17 - r.ecr } : r);
    ros.set(w, m);
  }
  return { ...s, ros };
}
const data: Loaded = { ruleset, index: new PlayerIndex([]), games: [], seasons: new Map([[2022, season(2022)], [2023, withRos(season(2023))]]) };

describe("isRosPositionalRow", () => {
  it("keeps a positional ROS page's own-position rows only", () => {
    const row = (fp_page: string, pos: string, ecr_type = "rp") => ({ fp_page, pos, ecr_type });
    expect(isRosPositionalRow(row("/nfl/rankings/ros-ppr-rb.php", "RB"))).toBe(true);
    expect(isRosPositionalRow(row("ros-ppr-wr", "WR"))).toBe(true); // 2020's bare spelling
    expect(isRosPositionalRow(row("/nfl/rankings/ros-dst.php", "DST"))).toBe(true);
    expect(isRosPositionalRow(row("/nfl/rankings/ros-ppr-wr.php", "RB"))).toBe(false); // a back listed on the WR page
    expect(isRosPositionalRow(row("/nfl/rankings/ros-ppr-overall.php", "WR", "ro"))).toBe(false);
    expect(isRosPositionalRow(row("/nfl/rankings/ppr-rb-cheatsheets.php", "RB"))).toBe(false); // preseason draft ranks
    expect(isRosPositionalRow(row("/nfl/rankings/ros-lb.php", "LB"))).toBe(false);
    expect(isRosPositionalRow(row("/nfl/rankings/ppr-rb.php", "RB", "wp"))).toBe(false);
  });
});

describe("laterRankAt", () => {
  it("builds each arm's map from the season's pages at the origin", () => {
    const s = data.seasons.get(2023)!;
    const m4 = laterRankAt(s, 6, "median4");
    expect(m4.get("p1")).toBe(1); // the synthetic ranks never move
    const ros = laterRankAt(s, 6, "ros");
    const wr1 = [...s.ecr.get(6)!.values()].find((r) => r.position === "WR" && r.ecr === 1)!;
    expect(ros.get(wr1.id)).toBe(16);
    expect(laterRankAt(data.seasons.get(2022)!, 6, "ros").size).toBe(0); // no ROS page: everyone keeps the live rule
  });
});

describe("originRows", () => {
  const { rows } = originRows(data, 2023, 6, fit);
  it("forecasts the weeks after the origin only, skips byes, and keeps P(play) and the expectation's tier on the live rule", () => {
    expect(Math.min(...rows.map((r) => r.week))).toBe(7);
    expect(rows.every((r) => r.k === r.week - 6)).toBe(true);
    const buf = rows.filter((r) => r.week === 7);
    expect(buf.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.week === 7 && r.id === "p1")).toBe(false); // p1 plays for BUF, on bye in week 7
  });
  it("gives every arm the live forecast where its rank is the live one, and moves the WR means where the ROS order differs", () => {
    const qb = rows.filter((r) => r.position === "QB");
    expect(qb.every((r) => r.mean.M4 === r.mean.L0 && r.mean.R1 === r.mean.L0 && r.mean.R1o === r.mean.L0)).toBe(true);
    const wr = rows.filter((r) => r.position === "WR");
    expect(wr.some((r) => r.mean.R1 !== r.mean.L0)).toBe(true);
    expect(wr.every((r) => r.mean.M4 === r.mean.L0)).toBe(true);
    expect(rows.every((r) => r.ruled.L0 === false && r.ruled.M4 && r.ruled.R1)).toBe(true);
    // R1o on a page where the two pages list the same players is R1 itself.
    expect(wr.every((r) => r.mean.R1o === r.mean.R1)).toBe(true);
  });
});
