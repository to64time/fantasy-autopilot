/**
 * The nightly league map without the network: recorded Fantrax answers (the Hawks' Oct 21 capture, every other team
 * answered with the same roster under its own id, one team whose answer names another team), the fixture sources, an
 * in-memory database. Checks the one Browserless session, the snapshot and what it holds.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FantraxBrowserUnavailableError, FantraxClient, RecordedTransport } from "@fa/connector-fantrax";
import { parseCapTablePage, parseMyTeamPage, parseRostersPage } from "@fa/connector-fods";
import { windowSeasons } from "@fa/planner";
import { leagues, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { latestNbaDepth, latestNbaInjuries, type NbaPlayerGame, parseCsv, parseNbaDepthCharts, parseNbaInjuries, parseNbaPlayerBox, parseNbaRosters, parseNbaSchedule, parseParquet } from "@fa/ingest";
import { eq } from "drizzle-orm";
import type { HawksSources } from "../src/lib/hawks";
import { type HawksLeagueSnapshot, partnerBook, picksCheckOf, resignPlanFor, salaryLookup, sweepHawksLeague, withResign } from "../src/lib/hawks-league";

const root = new URL("../../../", import.meta.url).pathname;
const fx = (p: string) => readFileSync(root + p, "utf8");
const rosterData = JSON.parse(fx("fixtures/hawks/fantrax/team-roster-2026-10-21.json")).responses[0].data;
const standingsData = JSON.parse(fx("fixtures/hawks/fantrax/standings-2026-10-21.json")).responses[0].data;
const MINE = "ey8ec4urmo1jpsti";
const LIAR = "n506h542mo1jpstj"; // Boston: its answer names another team, so it is not trusted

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

/** Every team's roster is the Hawks' capture under that team's id (Boston's names another team). */
function fantrax() {
  let opened = 0;
  let closes = 0;
  const transport = new RecordedTransport({
    getStandings: standingsData,
    getTeamRosterInfo: (data: Record<string, unknown>) => {
      const asked = typeof data.teamId === "string" ? data.teamId : MINE;
      const shown = asked === LIAR ? MINE : asked;
      return { ...rosterData, displayedSelections: { ...rosterData.displayedSelections, displayedFantasyTeamId: shown } };
    },
  });
  return {
    open: () => {
      opened++;
      return { client: new FantraxClient(transport, "42tulb4qmo1jpsta"), close: async () => void closes++, connections: () => 1 };
    },
    calls: () => transport.posts.length,
    opened: () => opened,
    closes: () => closes,
  };
}

describe("the nightly league map", () => {
  it("stops when Fantrax stops answering, and never saves a map missing more than two teams (audit, Dec 1 2026)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const now = new Date("2026-10-28T06:00:00Z");
    const session = (onTeam: (n: number, asked: string) => string) => {
      let n = 0;
      const transport = new RecordedTransport({
        getStandings: standingsData,
        getTeamRosterInfo: (data: Record<string, unknown>) => {
          const asked = typeof data.teamId === "string" ? data.teamId : MINE;
          const shown = asked === MINE ? MINE : onTeam(++n, asked);
          return { ...rosterData, displayedSelections: { ...rosterData.displayedSelections, displayedFantasyTeamId: shown } };
        },
      });
      return { transport, open: () => ({ client: new FantraxClient(transport, "42tulb4qmo1jpsta"), close: async () => undefined, connections: () => 1 }) };
    };
    // The browser drops on the fifth other team: the sweep stops there instead of trying the 24 after it.
    const down = session((n, asked) => {
      if (n >= 5) throw new FantraxBrowserUnavailableError("ECONNREFUSED");
      return asked;
    });
    await expect(sweepHawksLeague(db, { now, season: 2027, openFantrax: down.open, sources })).rejects.toBeInstanceOf(FantraxBrowserUnavailableError);
    expect(down.transport.posts.length).toBe(7); // my roster, the standings, five other teams
    // Three teams answering with another team's roster: more than two failures, so nothing is saved as the newest map.
    const three = session((n, asked) => (n <= 3 ? MINE : asked));
    await expect(sweepHawksLeague(db, { now, season: 2027, openFantrax: three.open, sources })).rejects.toThrow(/league sweep stopped: 3 of 30 rosters could not be read/);
    expect(await db.select({ id: snapshots.id }).from(snapshots).where(eq(snapshots.kind, "hawks-league"))).toEqual([]);
    await close();
  }, 60_000);

  it("reads every team in one session, maps the league, keeps the untrusted read out, and saves one snapshot", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const f = fantrax();
    const now = new Date("2026-10-28T06:00:00Z");
    const r = await sweepHawksLeague(db, { now, season: 2027, openFantrax: f.open, sources });
    expect(f.opened()).toBe(1);
    expect(f.closes()).toBe(1);
    expect(f.calls()).toBe(32); // my roster, the standings, 29 other teams, the free-agent pool
    const s = r.snapshot;
    expect(s.myTeamId).toBe(MINE);
    expect(s.failures).toEqual([expect.objectContaining({ teamId: LIAR, name: "Boston Celtics" })]);
    expect(s.map).toHaveLength(29);
    expect(Object.keys(s.values)).toHaveLength(29);
    expect(s.standings).toHaveLength(30);
    expect(s.map.find((t) => t.teamId === MINE)!.standing).toMatchObject({ wins: 0, losses: 0 });
    // Identical rosters: ten contenders, ten rebuilders (by rank order), nobody gains from a swap with a copy of himself.
    expect(s.map.filter((t) => t.timeline === "contender")).toHaveLength(10);
    expect(s.ideas).toEqual([]);
    expect(s.salaries).toEqual({});
    // No FODS read, no contracts board: no going rate, so salary is not weighed, and no ranking is saved beside.
    expect(s.salaryNote).toBe("salary not weighed: no going rate on the contracts board tonight");
    expect(s.salaryIdeas).toBeUndefined();
    // Every team's picks ride on its values (the capture's 33, under each team's id); no FODS read, so no cross-check.
    expect(s.values[MINE]!.picks).toHaveLength(33);
    expect(s.values[MINE]!.picks[0]).toMatchObject({ year: 2027, round: 1, from: "ATL" });
    expect(s.map.find((t) => t.teamId === MINE)!.picks).toMatchObject({ firsts: 15, seconds: 18, stepienGaps: [] });
    expect(s.map.find((t) => t.teamId === MINE)!.picks!.value).toBeGreaterThan(0);
    expect(s.picksCheck).toBeUndefined();
    expect(r.text).toContain("957 picks");
    // No recorded free-agent pool and one roster not read: no list, and the reason (ESPN cannot stand in).
    expect(s.freeAgentsNote).toMatch(/^no free-agent list: Fantrax's was not read .* and 1 rosters were not read/);
    expect(s.calendar.dates.map((d) => d.id)).toContain("trade-deadline");
    // One roster failed: the map says it is partial, every view and the job's text (audit BUG-131).
    expect(s.map.every((t) => t.partial?.read === 29 && t.partial.of === 30)).toBe(true);
    expect(r.text).toMatch(/a partial map \(29 of 30 teams\)/);
    expect(r.text).toMatch(/29 rosters read \(1 failed: Boston Celtics\); 957 picks; 0 trade ideas; salaries unchecked/);
    // No FODS read and no contracts board: no deal known, so nobody is re-signed or walked (build C).
    expect(s.resign).toMatchObject({ mine: {}, salary: {}, entries: [], through: {} });
    expect(r.text).toContain("re-sign or walk: 0 of mine end inside the window (0 re-sign, 0 walk; no going rate tonight: re-signs at no salary); 0 of other teams' players walk past their deals on my side");
    const [row] = await db.select().from(snapshots).where(eq(snapshots.kind, "hawks-league"));
    expect(row).toMatchObject({ leagueId: "hawks", periodKey: "2026-10-28" });
    expect((row!.payload as HawksLeagueSnapshot).map).toHaveLength(29);
    await close();
  });
});

describe("my picks on Fantrax against FODS", () => {
  const fantrax = [{ year: 2027, round: 1 as const, from: "ATL" }, { year: 2027, round: 2 as const, from: "ATL" }];
  const read = (picks: typeof fantrax, picksFrom?: string) => ({ payload: { page: { picks }, ...(picksFrom ? { picksFrom } : {}) }, fetchedAt: new Date("2026-11-24T06:40:00Z") });

  it("compares the two lists as read, dated by the read", () => {
    expect(picksCheckOf(fantrax, read([fantrax[0]!]))).toEqual({ fodsReadAt: "2026-11-24T06:40:00.000Z", agree: false, onlyFantrax: ["2027|2|ATL"], onlyFods: [] });
    expect(picksCheckOf(fantrax, read(fantrax))).toMatchObject({ agree: true });
    expect(picksCheckOf(fantrax, undefined)).toBeUndefined();
  });

  it("FODS listing no picks is said, never every Fantrax pick 'only on Fantrax' (audit BUG-174)", () => {
    expect(picksCheckOf(fantrax, read([]))).toEqual({ fodsReadAt: "2026-11-24T06:40:00.000Z", agree: false, onlyFantrax: [], onlyFods: [], fodsListedNone: true, note: "FODS listed no picks on its latest My Team read: nothing to check Fantrax's against" });
  });

  it("carried picks are flagged and dated when FODS really listed them (audit BUG-175)", () => {
    expect(picksCheckOf(fantrax, read(fantrax, "2026-11-21T06:40:00.000Z"))).toEqual({ fodsReadAt: "2026-11-21T06:40:00.000Z", agree: true, onlyFantrax: [], onlyFods: [], carried: true, note: "FODS's latest My Team read listed no picks: checked against the picks of its last read that listed them" });
  });
});

describe("a trade partner's salary book", () => {
  it("salary weighed: each player's committed salary from My Team (exact) and the cap tables, by unique name (Nov 22 2026)", () => {
    const mine = parseMyTeamPage(fx("fixtures/hawks/fods/my-team-2026-10-20.html"));
    // The Hawks' real cap table of Nov 21, read here as the one table naming Cameron Thomas, now on Boston (as if traded).
    const table = parseCapTablePage(fx("fixtures/hawks/fods/cap-table-hawks-2026-11-21.html"));
    const values = [
      { teamId: MINE, teamName: "Atlanta Hawks", players: [{ id: "pet", name: "Darryn Peterson" }, { id: "kuz", name: "Kyle Kuzma" }, { id: "ghost", name: "Nobody Here" }] },
      { teamId: LIAR, teamName: "Boston Celtics", players: [{ id: "cam", name: "Cameron Thomas" }, { id: "nope", name: "Not Signed" }] },
    ] as unknown as Parameters<typeof salaryLookup>[0]["values"];
    const look = salaryLookup({ values, myTeamId: MINE, mine, tables: [{ name: "Atlanta Hawks", page: table }], seasons: windowSeasons(2027, 5) });
    // Peterson's rookie scale from My Team, to the dollar: team options count, the qualifying offer does not.
    expect(look.salary("pet")).toEqual([13_195_320, 13_855_320, 14_515_320, 18_318_335, 0]);
    // Kuzma's deal ends this season: next season's cap hold is no salary owed.
    expect(look.salary("kuz")).toEqual([35_000_000, 0, 0, 0, 0]);
    // Thomas from the one cap table naming him (cells cut down to the $0.1M), his 2029-30 cap hold left out.
    expect(look.salary("cam")).toEqual([24_100_000, 25_300_000, 26_400_000, 0, 0]);
    expect(look.salary("ghost")).toBeUndefined();
    expect(look.salary("nope")).toBeUndefined();
    expect([look.known, look.of]).toEqual([3, 5]);
    // Each deal's last salaried season (build C, Dec 3 2026): Peterson's options count, Kuzma's cap hold does not.
    expect(["pet", "kuz", "cam", "ghost"].map((id) => look.through(id))).toEqual(["2029-30", "2026-27", "2028-29", undefined]);
  });

  it("takes the real card's total as payroll and Fantrax's minors as the G-League unit FODS's cards leave out", () => {
    const page = parseRostersPage(readFileSync(root + "fixtures/hawks/fods/rosters-2026-10-30-southeast.html", "utf8"), ["Atlanta Hawks", "Charlotte Hornets", "Miami Heat", "Orlando Magic", "Washington Wizards"]);
    const atl = page.teams.find((t) => t.name === "Atlanta Hawks")!;
    const gl = ["Narcisse Ngoy", "Noa Essengue", "Malique Lewis", "Vsevolod Ishchenko"];
    const players = atl.contracts.map((c, i) => ({ id: `fx${i}`, name: c.name, positions: [], status: gl.includes(c.name) ? ("minors" as const) : ("active" as const) }));
    const book = partnerBook({ teamName: "Atlanta Hawks", players }, atl);
    expect(book.payroll).toBe(199_446_757);
    expect(book.mainRoster).toBe(13);
    expect(book.contracts.filter((c) => c.unit === "g-league").map((c) => c.name).sort()).toEqual([...gl].sort());
    // What FODS leaves out of its total is exactly the G-League unit's salaries.
    expect(book.contracts.filter((c) => c.unit === "active").reduce((s, c) => s + (c.salary ?? 0), 0)).toBe(book.payroll);
  });
});

describe("re-sign or walk in the nightly ideas (Kyle's build C, Dec 3 2026)", () => {
  const rate = { season: "2026-27", n: 120, intercept: 1_000_000, perPoint: 10_000, r2: 0.6, min: 1_200_000, max: 60_000_000 };
  const team = (teamId: string, ids: string[]) => ({
    teamId,
    players: ids.map((id) => ({ id, name: id, positions: [], status: "active" as const })),
    ros: ids.map((id) => ({ id, ros: 900 })),
    dynasty: { values: ids.map((id) => ({ id, later: [800, 700, 600, 500], note: "", flags: [] })) },
  });
  const values = [team(MINE, ["kuz", "pet", "two", "poole"]), team(LIAR, ["ayton", "young"])] as unknown as Parameters<typeof resignPlanFor>[0]["values"];
  const cards = [
    { fantraxId: "kuz", kind: "standard" as const, through: "2026-27", call: "sell-by-deadline" as const },
    { fantraxId: "pet", kind: "rookie-scale" as const, through: "2029-30", call: "keeper" as const },
    { fantraxId: "two", kind: "two-way" as const, through: "2026-27", call: "two-way" as const },
    { fantraxId: "poole", kind: "standard" as const, through: "2026-27", call: "extend" as const, quote: { name: "poole", kind: "extension" as const, years: [{ season: "2027-28", salary: 20_000_000 }], date: "2026-12-04", from: "Agent" } },
  ];
  const ends: Record<string, string> = { ayton: "2026-27", young: "2030-31", kuz: "2099-00" };
  const plan = resignPlanFor({ values, myTeamId: MINE, seasons: 5, currentSeason: 2027, cards: cards as never, rate, through: (id) => ends[id] });

  it("mine by the board's card (a two-way left out), theirs walk; the cards' deals win over the lookup's", () => {
    expect(plan.entries.map((e) => [e.id, e.choice, e.source])).toEqual([["kuz", "walk", "board"], ["pet", "re-sign", "board"], ["poole", "re-sign", "board"]]);
    expect(plan.mine).toEqual({ kuz: [900, 0, 0, 0, 0], pet: [900, 800, 700, 600, 500], poole: [900, 800, 700, 600, 500], ayton: [900, 0, 0, 0, 0] });
    expect(plan.through).toEqual({ kuz: "2026-27", pet: "2029-30", poole: "2026-27", ayton: "2026-27", young: "2030-31" });
  });
  it("a re-sign's salary: the agent's quote for its season, the league rate after it", () => {
    expect(plan.salary).toEqual({ pet: [0, 0, 0, 0, 6_000_000], poole: [0, 20_000_000, 8_000_000, 7_000_000, 6_000_000] });
    expect(plan.note).toBe("re-sign or walk: 3 of mine end inside the window (2 re-sign, 1 walk, 1 on an agent's quote); 1 of other teams' players walk past their deals on my side");
  });
  it("the assets carry my side's values; without a plan they are as they were", () => {
    const assets: Parameters<typeof withResign>[0] = [{ id: "kuz", name: "kuz", kind: "player" as const, values: [900, 800, 700, 600, 500] }, { id: "young", name: "young", kind: "player" as const, values: [1, 1, 1, 1, 1] }];
    expect(withResign(assets, plan).map((a) => a.mine)).toEqual([[900, 0, 0, 0, 0], undefined]);
    expect(withResign(assets, undefined)).toEqual(assets);
  });
});
