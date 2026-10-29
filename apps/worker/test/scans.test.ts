/**
 * The custom scans in the worker, on an in-memory database: which scans are due (by league), and a league's run: one
 * plan for every due scan, findings stored once, one push per scan for the new ones, the outcome kept on each scan; a
 * plan that cannot be built runs the trade watch's ideas only; an NBA league's scans are refused with a note.
 */
import { describe, expect, it } from "vitest";
import { createScan, leagues, listScans, openScanHits } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { openMemoryDb } from "@fa/db/testing";
import type { Plan, PlayerForecast } from "@fa/planner";
import { dueScansByLeague, runLeagueScans } from "../src/lib/scans";

const TZ = "America/Los_Angeles";
const made = new Date("2026-10-29T15:00:00Z"); // Thu 8 AM PDT
const at = (iso: string) => new Date(iso);

function forecast(id: string, name: string, extra: Partial<PlayerForecast> = {}): PlayerForecast {
  return { id, name, position: "WR", team: "BUF", status: "", onBye: false, kickoff: at("2026-11-01T17:00:00Z"), locked: false, pPlay: 1, pPlaySim: 1, meanIfPlays: 10, sdIfPlays: 4, expected: 10, baseMean: 10, parts: { market: 0 }, ...extra };
}

const plan = {
  leagueId: "hypeseason", period: { season: 2026, week: 8 }, periodKey: "2026-w08", forecasts: { a: forecast("a", "Out Guy", { status: "O", pPlay: 0, expected: 0 }), b: forecast("b", "Bench Guy") },
  previousLineup: [{ slot: "WR", playerId: "a" }, { slot: "BN", playerId: "b" }], lineup: [{ slot: "WR", playerId: "b" }, { slot: "BN", playerId: "a" }],
  myTotal: { mean: 90, sd: 20, p10: 70, p50: 90, p90: 115 }, opponentTotal: { mean: 100, sd: 20, p10: 80, p50: 100, p90: 125 }, winProbability: 0.35,
  streaming: [], tradeOffers: [], intents: [], notes: [], changes: [], scratches: [],
} as unknown as Plan;

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([
    { id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" },
    { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" },
  ]);
  const thu9 = { days: ["Thu" as const], times: ["09:00"] };
  const trouble = await createScan(h.db, { leagueId: "hypeseason", kind: "starter-trouble", schedule: thu9, by: "kyle:site", now: made });
  const matchup = await createScan(h.db, { leagueId: "hypeseason", kind: "matchup-check", schedule: thu9, params: { below: 0.4 }, by: "kyle:site", now: made });
  const trades = await createScan(h.db, { leagueId: "hypeseason", kind: "trade-watch", schedule: thu9, params: { minGain: 2 }, by: "kyle:site", now: made });
  const later = await createScan(h.db, { leagueId: "hypeseason", kind: "waiver-gem", schedule: { days: ["Thu"], times: ["20:00"] }, params: { margin: 2 }, by: "kyle:site", now: made });
  const nba = await createScan(h.db, { leagueId: "hawks", kind: "starter-trouble", schedule: thu9, by: "kyle:site", now: made });
  return { ...h, trouble, matchup, trades, later, nba };
}

const league = { id: "hypeseason", name: "HypeSeason", sport: "nfl" as const, teamNames: { "4": "Team Four" } };

describe("custom scans in the worker", () => {
  it("groups the scans due now by league, with the newest slot", async () => {
    const { db, close, trouble, matchup, trades, nba } = await setup();
    const scans = await listScans(db);
    expect(dueScansByLeague(scans, at("2026-10-29T15:30:00Z"), TZ)).toEqual([]);
    const due = dueScansByLeague(scans, at("2026-10-29T16:10:00Z"), TZ);
    expect(due).toEqual([
      { leagueId: "hypeseason", scanIds: [trouble.id, matchup.id, trades.id], slot: at("2026-10-29T16:00:00Z") },
      { leagueId: "hawks", scanIds: [nba.id], slot: at("2026-10-29T16:00:00Z") },
    ]);
    await close();
  });

  it("runs a league's due scans on one plan, stores and pushes the new findings once, and notes each outcome", async () => {
    const { db, close, trouble, matchup, trades, later } = await setup();
    await saveSnapshot(db, { leagueId: "hypeseason", source: "planner", kind: "trade-ideas", periodKey: "2026-w08", fetchedAt: made, payload: { periodKey: "2026-w08", ideas: [{ team: 4, giveNames: ["X"], getNames: ["Y"], grade: { mine: { perWeek: 2.5 }, theirs: { perWeek: 0 } } }] } });
    let plans = 0;
    const pushes: Array<{ title: string; body: string; path: string }> = [];
    const deps = { now: at("2026-10-29T16:10:00Z"), tz: TZ, league, plan: async () => (plans++, plan), notify: async (p: { title: string; body: string; path: string }) => void pushes.push(p) };
    const ids = [trouble.id, matchup.id, trades.id, later.id];
    const r = await runLeagueScans(db, ids, deps);
    expect(plans).toBe(1);
    expect(r.map((x) => [x.kind, x.found, x.fresh, x.note])).toEqual([
      ["starter-trouble", 1, 1, "1 found, 1 new"],
      ["matchup-check", 1, 1, "1 found, 1 new"],
      ["trade-watch", 1, 1, "1 found, 1 new"],
    ]);
    expect(pushes.map((p) => p.title)).toEqual(["HypeSeason: starter in trouble", "HypeSeason: matchup check", "HypeSeason: trade watch"]);
    expect(pushes[2]!.body).toBe("Give X, get Y: +2.5 a week for you, +0.0 for them. 👍 or 👎 it on the Trades page.");
    const open = await openScanHits(db, "hypeseason");
    expect(open).toHaveLength(3);
    expect(open.every((h) => h.pushedAt)).toBe(true);
    const stored = await listScans(db, "hypeseason");
    expect(stored.find((s) => s.id === trouble.id)).toMatchObject({ lastRunAt: deps.now, lastNote: "1 found, 1 new" });
    expect(stored.find((s) => s.id === later.id)!.lastRunAt).toBeNull(); // not due until 8 PM
    // The same slot again: nothing is due any more; at the next slot the same findings are not new and not pushed.
    expect(await runLeagueScans(db, ids, deps)).toEqual([]);
    const nextWeek = await runLeagueScans(db, ids, { ...deps, now: at("2026-11-05T17:05:00Z") });
    expect(nextWeek.filter((x) => x.kind !== "waiver-gem").map((x) => x.note)).toEqual(["1 found, 0 new", "1 found, 0 new", "1 found, 0 new"]);
    expect(pushes).toHaveLength(3);
    await close();
  });

  it("without a plan: the trade watch still reads the ideas; the others say why they did not run; a failed push keeps the to-do", async () => {
    const { db, close, trouble, trades } = await setup();
    await saveSnapshot(db, { leagueId: "hypeseason", source: "planner", kind: "trade-ideas", periodKey: "2026-w08", fetchedAt: made, payload: { periodKey: "2026-w08", ideas: [{ team: 4, giveNames: ["X"], getNames: ["Y"], grade: { mine: { perWeek: 2.5 }, theirs: { perWeek: 0 } } }] } });
    const r = await runLeagueScans(db, [trouble.id, trades.id], {
      now: at("2026-10-29T16:10:00Z"),
      tz: TZ,
      league,
      plan: async () => {
        throw new Error("Data too old: injuries 3 days");
      },
      notify: async () => {
        throw new Error("ntfy 500");
      },
    });
    expect(r.map((x) => x.note)).toEqual([
      "Not run: the plan could not be built (Data too old: injuries 3 days).",
      "1 found, 1 new (offers not checked: Data too old: injuries 3 days); the push failed (ntfy 500), the to-do has them",
    ]);
    const open = await openScanHits(db, "hypeseason");
    expect(open).toHaveLength(1);
    expect(open[0]!.pushedAt).toBeNull();
    await close();
  });

  it("an NBA league's scans are noted, not run", async () => {
    const { db, close, nba } = await setup();
    const r = await runLeagueScans(db, [nba.id], { now: at("2026-10-29T16:10:00Z"), tz: TZ, league: { id: "hawks", name: "Hawks", sport: "nba", teamNames: {} }, plan: async () => plan, notify: async () => undefined });
    expect(r).toEqual([{ scanId: nba.id, kind: "starter-trouble", found: 0, fresh: 0, note: "Scans run for NFL leagues only." }]);
    await close();
  });
});
