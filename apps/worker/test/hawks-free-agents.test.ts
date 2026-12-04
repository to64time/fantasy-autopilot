/**
 * The free-agent lists in the worker, on an in-memory database and the fixture sources: Fantrax's pool valued like the
 * Hawks' own players (a rostered player in it dropped), ESPN's rosters standing in only when every roster was read, the
 * namesake guard (Oct 29 2026), and the push: a free agent who would start, once per player, never from a list built
 * before the guard. Nothing is signed.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type PoolPlayer, parseRosterInfo } from "@fa/connector-fantrax";
import { actions, leagues, recordIntent, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { latestNbaDepth, latestNbaInjuries, type NbaPlayerGame, parseCsv, parseNbaDepthCharts, parseNbaInjuries, parseNbaPlayerBox, parseNbaRosters, parseNbaSchedule, parseParquet, saveSnapshot } from "@fa/ingest";
import { resolveNbaIds } from "@fa/planner";
import { eq } from "drizzle-orm";
import { type HawksSources, hawksConfig, hawksTeamValues } from "../src/lib/hawks";
import { contractReminders } from "../src/lib/hawks-contracts";
import { type FreeAgentPush, type FreeAgentsSnapshot, buildFreeAgents, espnPool, freeAgentPush, heldAthletes, nbaGames, poolRoster, rosterState } from "../src/lib/hawks-free-agents";

const root = new URL("../../../", import.meta.url).pathname;
const fx = (p: string) => readFileSync(root + p, "utf8");
const roster = parseRosterInfo(JSON.parse(fx("fixtures/hawks/fantrax/team-roster-2026-10-21.json")).responses[0].data);
const now = new Date("2026-10-28T06:30:00Z");

async function sources(): Promise<HawksSources> {
  const box = parseNbaPlayerBox(parseCsv(fx("fixtures/ingest/nba/player-box-2027-2026-10-20.csv")));
  const history = new Map<string, NbaPlayerGame[]>();
  for (const g of box) history.set(g.athleteId, [...(history.get(g.athleteId) ?? []), g]);
  return {
    schedule: parseNbaSchedule(parseCsv(fx("fixtures/ingest/nba/schedule-2027-oct20-nov02.csv"))),
    espnRosters: parseNbaRosters(parseCsv(fx("fixtures/ingest/nba/rosters-2027-sample.csv"))),
    history,
    injuries: latestNbaInjuries(parseNbaInjuries(await parseParquet(new Uint8Array(readFileSync(root + "fixtures/ingest/nba/injuries-2027-2026-10-20.parquet"))))),
    depth: latestNbaDepth(parseNbaDepthCharts(await parseParquet(new Uint8Array(readFileSync(root + "fixtures/ingest/nba/depthcharts-2027-2026-10-20.parquet"))))),
    fetchedAt: new Date("2026-10-21T14:00:00Z"),
  };
}

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
  const src = await sources();
  const config = hawksConfig();
  src.ruleset = config.ruleset;
  const mine = hawksTeamValues({ roster, sources: src, fit: config.fit, date: "2026-10-28", crosswalk: config.crosswalk, aliases: config.aliases });
  const mineNames = new Set(roster.players.map((p) => p.name));
  // Five ESPN players on no Fantrax roster here, as Fantrax would list them; plus one of Kyle's own (dropped).
  const free: PoolPlayer[] = src.espnRosters.filter((r) => !mineNames.has(r.name)).slice(0, 5).map((r, i) => ({ scorerId: `fa${i}`, name: r.name, nbaTeam: r.team, position: r.position, positions: [r.position.startsWith("C") ? "C" : r.position.includes("F") ? "F" : "G"], minorsEligible: false }));
  const own = roster.players[0]!;
  const pool = [...free, { scorerId: own.scorerId, name: own.name, position: own.position, positions: own.positions, minorsEligible: false }];
  const base = { now, date: "2026-10-28", values: [mine], myTeamId: roster.teamId, sources: src, ruleset: config.ruleset, fit: config.fit, crosswalk: config.crosswalk, aliases: config.aliases, dynastyFit: config.dynastyFit, competeSeason: 2030, perList: 10, gLeagueClaimsInSeason: true, period: roster.period };
  return { ...h, src, mine, free, pool, base };
}

describe("the free-agent lists", () => {
  it("values Fantrax's pool like the Hawks' own players, leaves a rostered player out, and saves the snapshot", async () => {
    const { db, close, pool, base } = await setup();
    const r = await buildFreeAgents(db, { ...base, pool, failures: 0 });
    expect(r.note).toMatch(/^free agents: 5 valued \(fantrax\)/);
    const s = r.snapshot!;
    expect(s.source).toBe("fantrax");
    expect(s.sourceNote).toBe("Fantrax's free-agent list (6 read; 1 on a roster tonight left out)");
    const listed = [...s.lists.helpNow, ...s.lists.stash].map((p) => p.id);
    expect(listed.every((id) => id.startsWith("fa"))).toBe(true);
    expect(s.lists.considered).toBe(5);
    expect(s.lists.notes.join(" ")).toMatch(/FODS's cap figures are not read yet/);
    const [row] = await db.select().from(snapshots).where(eq(snapshots.kind, "hawks-free-agents"));
    expect((row!.payload as FreeAgentsSnapshot).myName).toBe(s.myName);
    await close();
  });

  it("ESPN's rosters stand in only when every roster was read; ids say so", async () => {
    const { db, close, base, src } = await setup();
    const r = await buildFreeAgents(db, { ...base, poolError: "Unable to find API method", failures: 0 });
    expect(r.snapshot!.source).toBe("espn");
    expect(r.snapshot!.sourceNote).toMatch(/check a player is free on Fantrax/);
    expect([...r.snapshot!.lists.helpNow, ...r.snapshot!.lists.stash].every((p) => p.id.startsWith("espn:"))).toBe(true);
    expect((await buildFreeAgents(db, { ...base, poolError: "x", failures: 1 })).snapshot).toBeUndefined();
    // The stand-in pool never lists a rostered ESPN id.
    expect(espnPool(src, new Set([src.espnRosters[0]!.athleteId])).some((p) => p.scorerId === `espn:${src.espnRosters[0]!.athleteId}`)).toBe(false);
    await close();
  });

  it("a namesake of a rostered player, or a player on no NBA team named like one on a team, is never valued (Oct 29 2026)", async () => {
    const { db, close, base, src, free } = await setup();
    // A player of Kyle's matched by his unique name on ESPN's rosters: whose record a namesake would borrow.
    const ids = resolveNbaIds(roster.players.map((p) => ({ id: p.scorerId, name: p.name })), src.espnRosters, { aliases: base.aliases });
    const star = roster.players.find((p) => p.status !== "minors" && ids.get(p.scorerId)?.via === "unique")!;
    const athlete = ids.get(star.scorerId)!.athleteId!;
    expect(heldAthletes(roster.players.map((p) => ({ id: p.scorerId, name: p.name })), src, { crosswalk: base.crosswalk, aliases: base.aliases }).has(athlete)).toBe(true);
    // The namesake as Fantrax listed "Jalen Johnson" (067x0): his name, "(N/A)" for a team (no nbaTeam), a guard.
    const namesake: PoolPlayer = { scorerId: "067x0", name: star.name, position: "G", positions: ["G"], minorsEligible: true };
    // The bug: valued without the guard he takes the rostered player's ESPN record (his NBA team shows it).
    const espnTeam = src.espnRosters.find((r) => r.athleteId === athlete)!.team;
    const unguarded = hawksTeamValues({ roster: poolRoster([namesake], base.period), sources: src, fit: base.fit, date: base.date, crosswalk: base.crosswalk, aliases: base.aliases });
    expect(unguarded.players[0]!.nbaTeam).toBe(espnTeam);
    // A real free agent (on an NBA team) and a no-team entry carrying his name.
    const twin: PoolPlayer = { scorerId: "na0", name: free[0]!.name, position: free[0]!.position, positions: free[0]!.positions, minorsEligible: true };
    const r = await buildFreeAgents(db, { ...base, pool: [...free, namesake, twin], failures: 0 });
    const s = r.snapshot!;
    expect(s.namesakes).toEqual([
      { id: "067x0", name: star.name, reason: `the ${star.name} with an NBA record is on a roster` },
      { id: "na0", name: free[0]!.name, reason: expect.stringMatching(/^Fantrax shows him on no NBA team; ESPN's .+ plays for [A-Z]+$/) },
    ]);
    const listed = [...s.lists.helpNow, ...s.lists.stash].map((p) => p.id);
    expect(listed).not.toContain("067x0");
    expect(listed).not.toContain("na0");
    expect(listed.every((id) => id.startsWith("fa"))).toBe(true);
    expect(s.lists.notes.join(" ")).toContain(`Not valued, namesakes: ${star.name} (the ${star.name} with an NBA record is on a roster); ${free[0]!.name} (Fantrax shows him on no NBA team;`);
    expect(r.note).toMatch(/; 2 namesakes not valued$/);
    // The plain list carries the guard's mark (an empty list of namesakes), which the push needs.
    expect((await buildFreeAgents(db, { ...base, pool: free, failures: 0 })).snapshot!.namesakes).toEqual([]);
    await close();
  });

  it("counts NBA games from this season's box scores; complete only when ESPN's experience fits the seasons read", async () => {
    const { close, src } = await setup();
    const someone = [...src.history.keys()][0]!;
    const g = nbaGames(someone, src)!;
    expect(g.games).toBeGreaterThanOrEqual(0);
    const exp = src.espnRosters.find((r) => r.athleteId === someone)?.experienceYears;
    expect(g.complete).toBe(exp === 0);
    expect(nbaGames(undefined, src)).toBeUndefined();
    expect(poolRoster([], 2).teamId).toBe("free-agents");
    await close();
  });
});

describe("the Hawks' cap state for the free agents (Kyle's \"Payroll fix\", Dec 3 2026)", () => {
  it("is FODS's own count (its space to the lines), not My Team's unit total; the unit total without the rules", async () => {
    const { close, mine } = await setup();
    const cap = hawksConfig().ruleset.cap!;
    const counted = 201_578_270;
    // Wed Dec 2 2026: the unit total $204,908,100, FODS's own count $201,578,270.
    const page = { seasons: [], space: { luxuryTax: cap.bands.luxuryTax - counted }, payroll: 204_908_100, tradeRestrictions: [], capacity: {}, units: [], picks: [] };
    expect(rosterState(mine, 5, page, cap).cap).toEqual({ payroll: counted });
    expect(rosterState(mine, 5, page).cap).toEqual({ payroll: 204_908_100 });
    expect(rosterState(mine, 5, undefined, cap).cap).toBeUndefined();
    await close();
  });
});

describe("the push: a free agent who would start, once per player", () => {
  it("a 'would start' line drawn from a partial league map says so, on the list and in the push (audit BUG-131, BUG-233)", async () => {
    const { db, close, pool, base, mine } = await setup();
    // The Hawks with dynasty values for the compete season, so a starter line can be drawn.
    const dynasty = { model: "test", currentSeason: 2027, window: { seasons: 5, decay: 0.9 }, values: mine.ros.map((r) => ({ id: r.id, name: r.name, later: [800, 700, 600, 500], basis: "curve", note: "", flags: [] })), picks: [] };
    base.values = [{ ...mine, dynasty } as unknown as typeof mine];
    const whole = await buildFreeAgents(db, { ...base, pool, failures: 0 });
    expect(whole.snapshot!.starterLine).toBeDefined();
    expect(whole.snapshot!.starterLinePartial).toBeUndefined();
    const partial = await buildFreeAgents(db, { ...base, pool, failures: 2 });
    expect(partial.snapshot!.starterLinePartial).toEqual({ read: 1, of: 3 });
    expect(partial.note).toMatch(/would start \(a line from 1 of 3 teams read\)/);
    // The push of a list whose line is partial says it.
    const pick = { id: "Hot Guard", name: "Hot Guard", positions: ["G"], perGame: 20, ros: 1400, nowGain: 2.1, wouldStart: true, windowGain: 1, routes: [], best: "standard" as const, flags: [] };
    const snap: FreeAgentsSnapshot = { date: "2026-10-28", generatedAt: now.toISOString(), source: "fantrax", sourceNote: "Fantrax's free-agent list (2 read)", myName: "Atlanta Hawks", competeSeason: 2030, starterLine: 30, starterLinePartial: { read: 29, of: 30 }, lists: { helpNow: [pick], stash: [], considered: 1, notes: [] }, namesakes: [] };
    await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "hawks-free-agents", periodKey: "2026-10-29", fetchedAt: new Date(now.getTime() + 86_400_000), payload: snap });
    const pushes: FreeAgentPush[] = [];
    await freeAgentPush(db, { now: new Date("2026-10-29T16:00:00Z"), notify: async (p) => void pushes.push(p) });
    expect(pushes[0]!.body).toContain("The starter line is from a partial league map (29 of 30 teams read tonight).");
    await close();
  });

  it("pushes the would-starters of the latest list, then never the same one again", async () => {
    const { db, close } = await setup();
    const pick = (id: string, wouldStart: boolean) => ({ id, name: id, positions: ["G"], perGame: 20, ros: 1400, nowGain: 2.1, wouldStart, windowGain: 1, routes: [], best: "standard" as const, flags: [] });
    const snap = (ids: Array<[string, boolean]>, guarded = true): FreeAgentsSnapshot => ({ date: "2026-10-28", generatedAt: now.toISOString(), source: "fantrax", sourceNote: "Fantrax's free-agent list (2 read)", myName: "Atlanta Hawks", competeSeason: 2030, lists: { helpNow: ids.map(([id, w]) => pick(id, w)), stash: [], considered: 2, notes: [] }, ...(guarded ? { namesakes: [] } : {}) });
    const pushes: FreeAgentPush[] = [];
    const notify = async (p: FreeAgentPush) => void pushes.push(p);
    // A list built before the namesake guard (Oct 28's, with "Jalen Johnson" at +23.1) never pushes.
    await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "hawks-free-agents", periodKey: "2026-10-27", fetchedAt: new Date(now.getTime() - 86_400_000), payload: snap([["Jalen Johnson", true]], false) });
    expect((await freeAgentPush(db, { now: new Date("2026-10-27T16:00:00Z"), notify })).pushed).toEqual([]);
    expect(pushes).toEqual([]);
    await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "hawks-free-agents", periodKey: "2026-10-28", fetchedAt: now, payload: snap([["Hot Guard", true], ["Bench Guy", false]]) });
    expect((await freeAgentPush(db, { now: new Date("2026-10-28T16:00:00Z"), notify })).pushed).toEqual(["Hot Guard"]);
    expect(pushes[0]!.title).toBe("Hawks: a free agent would start for you");
    expect(pushes[0]!.body).toContain("Hot Guard: 20.0 points a game expected, +2.10 lineup points a game for you; route: a standard contract through his agent");
    expect(pushes[0]!.path).toBe("/l/hawks/league#free-agents");
    expect((await freeAgentPush(db, { now: new Date("2026-10-28T22:00:00Z"), notify })).pushed).toEqual([]);
    // The next night's list: the same player again stays quiet; a new one is pushed.
    await saveSnapshot(db, { leagueId: "hawks", source: "fantrax", kind: "hawks-free-agents", periodKey: "2026-10-29", fetchedAt: new Date("2026-10-29T06:30:00Z"), payload: snap([["Hot Guard", true], ["New Wing", true]]) });
    expect((await freeAgentPush(db, { now: new Date("2026-10-29T16:00:00Z"), notify })).pushed).toEqual(["New Wing"]);
    await close();
  });
});

describe("a drafted signing and the contract reminders", () => {
  it("is a contract row the reminders never expire (they expire only their own deadline rows)", async () => {
    const { db, close } = await setup();
    const rec = await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-10-28" }, type: "contract", payload: { freeAgent: "0abcd", route: "g-league" }, actor: "kyle:site" });
    await transition(db, { actionId: rec.action.id, from: "proposed", to: "alerted", actor: "kyle:site" });
    await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: "hawks-contracts", periodKey: "2026-10-28", fetchedAt: now, payload: { currentSeason: 2027, deadlines: [], frontOffice: { competeSeason: 2030, goingRate: "league", expiringDefault: "sell", reminders: { daysBefore: [14, 3], push: true, todo: true } } } });
    const r = await contractReminders(db, { now: new Date("2026-11-20T17:00:00Z"), notify: async () => {} });
    expect(r.expired).toBe(0);
    const [row] = await db.select().from(actions).where(eq(actions.id, rec.action.id));
    expect(row!.status).toBe("alerted");
    await close();
  });
});
