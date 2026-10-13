/**
 * The Yahoo market: ATMFL's three psv captures (weeks 3-5 of 2026) as fixtures. Offline claims from
 * docs/MODEL.md item B: B1 the season-to-date points rank rebuilt from nflverse under the league's
 * rules agrees with Yahoo's current rank (≤ 2% discordant pairs); B2 ≥ 97% of rows resolve to
 * canonical ids with the rest named. Plus the owner column against the Week 5 roster scrape.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScrape } from "@fa/connector-manual";
import { parseCsv } from "@fa/ingest";
import { playerFacts } from "@fa/models";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import { type MarketRow, marketPageOffsets, marketUrl, parseMarketPage, parseMarketPsv, resolveMarket } from "../src/index";

const root = new URL("../../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const WEEKS = [3, 4, 5] as const;
const fixture = (w: number) => readFileSync(`${root}fixtures/hypeseason/yahoo/market-w0${w}.psv`, "utf8");
const snapshots = new Map(WEEKS.map((w) => [w, resolveMarket(parseMarketPsv(fixture(w)), index, { season: 2026, week: w, fetchedAt: "2026-10-13T00:00:00.000Z" })]));

// The full nflverse file when a session has it (every row matches), else the committed subset (rows it covers).
const statsPath = existsSync(`${root}data/raw/stats_player_week_2026.csv`) ? `${root}data/raw/stats_player_week_2026.csv` : `${root}fixtures/worker/stats-player-week-2026.csv`;
const scored = playerFacts(parseCsv(readFileSync(statsPath, "utf8")), 2026).map((f) => ({ id: f.id, week: f.week, team: f.team, pts: scoreStatLine(ruleset, f.position, f.stats).total }));
const known = new Set(scored.map((f) => f.id));

describe("parseMarketPsv", () => {
  it("reads ATMFL's psv with or without the header and the MV_BEGIN/MV_END wrapper", () => {
    const rows = parseMarketPsv(fixture(5));
    expect(rows.length).toBe(165);
    expect(rows[0]).toEqual({ yahooId: "40059", name: "Jahmyr Gibbs", owner: "No lights No problems", fanPts: 80, preRank: 1, curRank: 4, pctRostered: 100 });
    const wrapped = parseMarketPsv(`MV_BEGIN\n40059|Jahmyr Gibbs|No lights No problems|80.00|1|4|100%\n40059|Jahmyr Gibbs|dup|1|1|1|1%\n30977|Josh Allen|Pocket Rockets|96.23|23|1|100%\nMV_END\n`);
    expect(wrapped.map((r) => r.yahooId)).toEqual(["40059", "30977"]);
    expect(() => parseMarketPsv("40059|Jahmyr Gibbs|x|80|1\n")).toThrow(/7 fields/);
    expect(() => parseMarketPsv("abc|Jahmyr Gibbs|x|80|1|4|100%\n")).toThrow(/Yahoo id/);
  });
  it("names ATMFL's page address and the 25-a-page offsets", () => {
    expect(marketUrl({ leagueId: "751011" }, { season: 2026, count: 25 })).toBe("https://football.fantasysports.yahoo.com/f1/751011/players?status=T&pos=O&cut_type=9&stat1=S_S_2026&myteam=0&sort=OR&sdir=1&count=25");
    expect(marketPageOffsets()).toEqual([0, 25, 50, 75, 100, 125, 150, 175, 200]);
  });
});

describe("parseMarketPage (unverified markup: a synthetic table in the players-page shape)", () => {
  const html = `<html><body><table id="statTable0"><thead><tr><th>Offense</th><th>Owner</th><th>Pre-Season</th><th>Current</th><th>% Rostered</th><th>Fan Pts</th></tr></thead><tbody>
    <tr><td><a href="https://sports.yahoo.com/nfl/players/40059">Jahmyr Gibbs</a> <span>Det - RB</span></td><td><a href="/f1/751011/11">No lights No problems</a></td><td>1</td><td>4</td><td>100%</td><td>80.00</td></tr>
    <tr><td><a href="https://sports.yahoo.com/nfl/players/30977">Josh Allen</a> <span>Buf - QB</span></td><td><a href="/f1/751011/1">Pocket Rockets</a></td><td>23</td><td>1</td><td>100%</td><td>96.23</td></tr>
    <tr><td><a href="https://sports.yahoo.com/nfl/players/12345">Broken Row</a></td><td>-</td><td>–</td><td>x</td><td>50%</td><td>1.0</td></tr>
  </tbody></table></body></html>`;
  it("reads the columns by header text and the owner from the team link, skipping rows it cannot read", () => {
    const page = parseMarketPage(html);
    expect(page.loginRequired).toBe(false);
    expect(page.rows).toEqual([
      { yahooId: "40059", name: "Jahmyr Gibbs", owner: "No lights No problems", fanPts: 80, preRank: 1, curRank: 4, pctRostered: 100 },
      { yahooId: "30977", name: "Josh Allen", owner: "Pocket Rockets", fanPts: 96.23, preRank: 23, curRank: 1, pctRostered: 100 },
    ] satisfies MarketRow[]);
    expect(page.skipped).toHaveLength(1);
    expect(page.skipped[0]).toMatch(/Broken Row/);
  });
});

describe("B2: resolution to canonical ids", () => {
  it.each(WEEKS)("week %i: ≥ 97% of rows resolve, the unresolved are named", (w) => {
    const rows = parseMarketPsv(fixture(w));
    const snap = snapshots.get(w)!;
    expect(snap.rows.length / rows.length).toBeGreaterThanOrEqual(0.97);
    // Measured Oct 13 2026: every row resolves on all three files (134-135 by Yahoo id, 30-31 by exact name).
    expect(snap.unresolved.map((u) => u.name)).toEqual([]);
    expect(snap.rows.filter((r) => r.via === "yahoo-id").length).toBeGreaterThanOrEqual(130);
    for (const r of snap.rows) expect(["QB", "RB", "WR", "TE"]).toContain(r.position);
    expect(snap.rows.map((r) => r.curRank)).toEqual([...snap.rows.map((r) => r.curRank)].sort((a, b) => a - b));
    expect(snap).toMatchObject({ season: 2026, week: w, source: "atmfl-psv", fetchedAt: "2026-10-13T00:00:00.000Z" });
  });
  it("lists a name it cannot match and keeps the better rank when two rows share a player", () => {
    const snap = resolveMarket([
      { yahooId: "1", name: "Nobody Here", owner: "x", fanPts: 0, preRank: 300, curRank: 300, pctRostered: 1 },
      { yahooId: "40059", name: "Jahmyr Gibbs", owner: "x", fanPts: 80, preRank: 1, curRank: 4, pctRostered: 100 },
      { yahooId: "99999999", name: "Jahmyr Gibbs", owner: "x", fanPts: 80, preRank: 1, curRank: 2, pctRostered: 100 },
    ], index, { season: 2026, week: 5 });
    expect(snap.unresolved).toEqual([{ name: "Nobody Here", yahooId: "1", owner: "x", reason: 'no player named "Nobody Here" (Yahoo id 1 not in the crosswalk)' }]);
    expect(snap.rows).toHaveLength(1);
    expect(snap.rows[0]).toMatchObject({ name: "Jahmyr Gibbs", curRank: 2, via: "exact-name" });
  });
});

/**
 * B1. Yahoo's current rank is the season-to-date points rank at the moment of capture, and each
 * file was saved during its week after the Thursday game (week 3: ATL-GB; week 5: DAL-TB; week 4
 * after all but the Monday game). Which week-w games Yahoo had counted is read off its own posted
 * points: a team's week-w game is in when a row of that team matches through w and not through
 * w-1. The rebuilt total then has to match the posted points and order the rows as Yahoo does.
 */
describe("B1: the current rank is the rebuilt season-to-date points rank", () => {
  const total = (id: string, through: number, extra: ReadonlySet<string>) => scored.filter((f) => f.id === id && (f.week <= through || (f.week === through + 1 && extra.has(f.team)))).reduce((a, f) => a + f.pts, 0);
  it.each(WEEKS)("week %i: ≤ 2% discordant pairs and the posted points match", (w) => {
    const rows = snapshots.get(w)!.rows.filter((r) => known.has(r.id));
    expect(rows.length).toBeGreaterThanOrEqual(140);
    const counted = new Set<string>();
    for (const r of rows) {
      const team = scored.find((f) => f.id === r.id && f.week === w)?.team;
      if (team && Math.abs(r.fanPts - total(r.id, w - 1, new Set())) >= 0.5 && Math.abs(r.fanPts - total(r.id, w, new Set())) < 0.011) counted.add(team);
    }
    const rebuilt = rows.map((r) => ({ cur: r.curRank, pts: total(r.id, w - 1, counted), posted: r.fanPts }));
    const exact = rebuilt.filter((r) => Math.abs(r.pts - r.posted) < 0.011).length;
    let discordant = 0, pairs = 0;
    for (let i = 0; i < rebuilt.length; i++) for (let j = i + 1; j < rebuilt.length; j++) {
      pairs++;
      if ((rebuilt[i]!.cur - rebuilt[j]!.cur) * (rebuilt[j]!.pts - rebuilt[i]!.pts) < 0) discordant++;
    }
    // Measured Oct 13 2026 on the full file: 165/165, 164/164, 165/165 exact; 1, 2 and 0 discordant pairs (ties broken by Yahoo).
    expect(exact / rebuilt.length).toBeGreaterThanOrEqual(0.98);
    expect(discordant / pairs).toBeLessThanOrEqual(0.02);
    expect(discordant / pairs).toBeLessThanOrEqual(0.001);
  });
});

describe("the owner column against the Week 5 roster scrape", () => {
  const scrape = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
  const teamOfYahooId = new Map(scrape.map((r) => [r.yahooId, r.team]));
  const names = (JSON.parse(readFileSync(`${root}leagues/leagues.json`, "utf8")) as { leagues: Array<{ id: string; teamNames?: Record<string, string> }> }).leagues.find((l) => l.id === "hypeseason")!.teamNames!;
  const teamOfName = new Map(Object.entries(names).map(([t, n]) => [n, Number(t)]));
  const check = (w: (typeof WEEKS)[number]) => {
    let seen = 0, same = 0;
    for (const r of snapshots.get(w)!.rows) {
      const t = teamOfYahooId.get(r.yahooId);
      if (t === undefined) continue;
      seen++;
      if (teamOfName.get(r.owner) === t) same++;
    }
    return { seen, same };
  };
  it("week 5 and week 4 owners are the scrape's teams for every player on both; week 3 differs only by the moves since", () => {
    expect(teamOfName.size).toBe(12);
    for (const r of snapshots.get(5)!.rows) expect(teamOfName.has(r.owner), r.owner).toBe(true);
    expect(check(5)).toEqual({ seen: 162, same: 162 });
    expect(check(4)).toEqual({ seen: 156, same: 156 });
    const w3 = check(3);
    expect(w3.seen).toBe(149);
    expect(w3.seen - w3.same).toBe(5); // five players changed hands between the week 3 capture and the Week 5 scrape (Daniels, Juwan Johnson, Herbert, Shakir, Johnston)
  });
});
