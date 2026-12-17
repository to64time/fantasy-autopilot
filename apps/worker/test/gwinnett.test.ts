/**
 * Gwinnett's in-season autopilot in the worker (Kyle, Dec 11 2026, his card "Lineups auto, pickups on Approve"): the
 * lineup is saved by itself and confirmed from FODS's re-read, with one push; MLB's IL move for a Gwinnett player and a
 * free agent FODS confirms become rows for his Approve; an approved roster move runs its steps in order and stops at the
 * first FODS refuses. On PGlite, with FODS's real Lineup and roster pages (Dec 10-11 2026) and MLB's real day of Jul 18
 * 2026 moved to the page's date (`RecordedBrowser`: nothing reaches FODS or MLB).
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BASEBALL_LINEUP_SUBMIT_URL, RecordedBrowser, baseballLineupUrl, baseballUrls, playerDatabaseUrl } from "@fa/connector-fods";
import { actions, autopilotDecisions, exceptions, leagues, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { BAT_COUNT_KEYS, mlbPeopleUrl, mlbScheduleUrl, mlbTeamSplitsUrl, mlbTransactionsUrl, teamDays, parseMlbSchedule, playableGames } from "@fa/ingest";
import { and, eq } from "drizzle-orm";
import { GWINNETT_PITCHING_KIND, type PitchingPlanSnapshot } from "../src/lib/gwinnett-pitching";
import {
  GWINNETT, GWINNETT_LINEUP_KIND, GWINNETT_ROSTER_CHECK_KIND, GWINNETT_TEAM_ID, type GwinnettLineupConfig, type GwinnettRosterCheck, type GwinnettRunDeps,
  executeGwinnettSubmitted, gwinnettFollowUps, gwinnettMorningBooking, inSpringWindow, runGwinnettLineup,
} from "../src/lib/gwinnett";

const root = join(import.meta.dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const lineupHtml = read("fixtures/baseball/fods/lineup-2026-12-11.html");
const rosterHtml = read("fixtures/baseball/fods/roster-gwinnett-2026-12-10.html");
const DATE = "2026-12-11";
// MLB's Jul 18 2026, as if it were the page's day.
const schedule = JSON.parse(read("fixtures/baseball/mlb/schedule-2026-07-18.json").replaceAll('"2026-07-18"', `"${DATE}"`).replaceAll("2026-07-18T", `${DATE}T`).replaceAll("2026-07-19T", "2026-12-12T"));
// Jul 18's moves, with Aaron Judge's 60-day IL move made Nathan Lukes's (MLBAM 664770).
const tx = JSON.parse(read("fixtures/baseball/mlb/transactions-2026-07-18.json").replaceAll("Aaron Judge", "Nathan Lukes").replaceAll("592450", "664770"));
const LUKES = "ac122ab0-e31f-478d-8acf-4809850dd65a";
const NOW = new Date("2026-12-11T16:30:00Z"); // Fri 8:30 AM PST

const cfg: GwinnettLineupConfig = {
  season: 2027,
  regularSeason: { start: "2026-12-01", end: "2027-09-26" },
  morningPT: "08:30",
  leadMinutes: 40,
  followUps: 2,
  ratesPath: "leagues/baseball/day-rates-2027.json",
  rulesetPath: "leagues/baseball/ruleset.v1.json",
  pickups: { weekday: 5, maxIdeas: 2, minGain: 15, minAav: 780_000, taxLineM: 244, overAllowedM: 20, approvalHours: 48 },
  ilMoves: { approvalHours: 24 },
  spring: { windowDays: 7 },
  callUps: { minGain: 15, maxIdeas: 3, spMax: 6, approvalHours: 24 },
};

/** Apply a posted lineup form to the page (each `slot[<id>]` selected), as FODS's save would. */
function applyForm(html: string, fields: Record<string, string>): string {
  let out = html;
  for (const [k, slot] of Object.entries(fields)) {
    const id = k.match(/^slot\[(.+)\]$/)?.[1];
    if (!id) continue;
    out = out.replace(new RegExp(`(<select name="slot\\[${id}\\]">)([\\s\\S]*?)(</select>)`), (_m, open: string, body: string, close: string) => open + body.replace(/ selected=""/g, "").replace(`<option value="${slot}">`, `<option value="${slot}" selected="">`) + close);
  }
  return out;
}

const faPage = (name: string, id: string) =>
  `<main><table><tbody><tr><td><a href="/baseball/player/${id}">${name}</a></td><td>RP</td><td>NYM</td><td><span class="pdb-fa">Free Agent</span><span class="pdb-status">Available</span></td><td>—</td><td>—</td><td>—</td><td>—</td></tr></tbody></table><div class="pagination-bar"><span class="pagination-info">Showing 1–1 of 1 players</span></div></main>`;
const PERALTA = "0f0f0f0f-1111-2222-3333-444444444444";

async function setup(automation: Record<string, string> = { set_lineup: "auto", roster_move: "recommend", fa_bid: "recommend", waiver_claim: "recommend" }) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: GWINNETT, name: "Gwinnett Stripers", sport: "mlb", platform: "fods", settings: { automation } as never });
  const lineupUrl = baseballLineupUrl({ teamId: GWINNETT_TEAM_ID, date: DATE });
  const browser = new RecordedBrowser(
    {
      [lineupUrl]: lineupHtml,
      [baseballUrls.roster(GWINNETT_TEAM_ID)]: rosterHtml,
      [playerDatabaseUrl({ q: "Wandy Peralta" })]: faPage("Wandy Peralta", PERALTA),
    },
    (u, body, pages) => {
      if (u === BASEBALL_LINEUP_SUBMIT_URL) pages.set(lineupUrl, applyForm(pages.get(lineupUrl)!, body as Record<string, string>));
      return '<main><div class="flash flash-ok">Lineup saved.</div></main>';
    },
  );
  const pushes: Array<{ title: string; body: string; mode: string; actionId?: string; kind: string }> = [];
  const booked: string[] = [];
  const armed: string[] = [];
  const deps: GwinnettRunDeps = {
    now: NOW,
    kind: "morning",
    config: cfg,
    fetchJsons: async (urls) => urls.map((url) => ({ url, json: url.includes("/schedule") ? schedule : tx })),
    openFods: () => browser,
    notify: async (p) => void pushes.push(p),
    book: async (b) => void booked.push(b.at.toISOString()),
    arm: async (id) => void armed.push(id),
  };
  return { ...h, browser, pushes, booked, armed, deps };
}

describe("bookings", () => {
  it("books the morning run at 8:30 PT on a regular-season day only", () => {
    const real = { ...cfg, regularSeason: { start: "2027-03-24", end: "2027-09-26" } };
    expect(gwinnettMorningBooking(new Date("2027-04-02T11:00:00Z"), real)).toEqual({ at: new Date("2027-04-02T15:30:00Z"), reason: "08:30 lineup", idempotencyKey: "gwinnett|lineup|2027-04-02T15:30:00.000Z" });
    expect(gwinnettMorningBooking(new Date("2027-01-15T12:00:00Z"), real)).toBeUndefined();
    expect(gwinnettMorningBooking(new Date("2027-04-02T16:00:00Z"), real)).toBeUndefined();
  });

  it("books a spring roster check each morning of the week before Opening Day", () => {
    const real = { ...cfg, regularSeason: { start: "2027-03-24", end: "2027-09-26" } };
    expect(inSpringWindow(real, "2027-03-16")).toBe(false);
    expect(inSpringWindow(real, "2027-03-17")).toBe(true);
    expect(inSpringWindow(real, "2027-03-23")).toBe(true);
    expect(inSpringWindow(real, "2027-03-24")).toBe(false);
    expect(gwinnettMorningBooking(new Date("2027-03-20T12:00:00Z"), real)).toMatchObject({ at: new Date("2027-03-20T15:30:00Z"), reason: "08:30 spring roster check" });
    expect(gwinnettMorningBooking(new Date("2027-03-20T12:00:00Z"), { ...real, spring: undefined })).toBeUndefined();
  });

  it("books a run 40 minutes before each later slate of Gwinnett's clubs, two at most", () => {
    const clubs = teamDays(playableGames(parseMlbSchedule(JSON.parse(read("fixtures/baseball/mlb/schedule-2026-07-18.json")), "2026-07-18")));
    // 8:30 AM PDT on Jul 18: Pittsburgh's 10:10 AM game (its doubleheader's first), then San Francisco's 5:08 PM;
    // Detroit's 7:07 PM falls in that slate. The Yankees were rained out.
    const runs = gwinnettFollowUps(clubs, new Set([134, 116, 137, 147]), new Date("2026-07-18T15:30:00Z"), { leadMinutes: 40, followUps: 2 });
    expect(runs.map((r) => r.at.toISOString())).toEqual(["2026-07-18T16:30:00.000Z", "2026-07-18T23:28:00.000Z"]);
    expect(runs[0]!.reason).toBe("before the 10:10 AM PT slate");
    expect(gwinnettFollowUps(clubs, new Set([134, 116, 137, 147]), new Date("2026-07-18T15:30:00Z"), { leadMinutes: 40, followUps: 1 })).toHaveLength(1);
    expect(gwinnettFollowUps(clubs, new Set([147]), new Date("2026-07-18T15:30:00Z"), { leadMinutes: 40, followUps: 2 })).toEqual([]);
  });
});

describe("the morning run", () => {
  it("saves the best lineup by itself, confirms it from the re-read and pushes what changed", async () => {
    const { db, close, browser, pushes, booked, deps } = await setup();
    try {
      const r = await runGwinnettLineup(db, deps);
      expect(r).toMatchObject({ date: DATE, outcome: "saved", changes: 14 });
      const posts = browser.posts.filter((p) => p.url === BASEBALL_LINEUP_SUBMIT_URL);
      expect(posts).toHaveLength(1);
      const [row] = await db.select().from(actions).where(and(eq(actions.leagueId, GWINNETT), eq(actions.type, "set_lineup")));
      expect(row!.status).toBe("confirmed");
      const lineupPush = pushes.find((p) => p.kind === "gwinnett-lineup")!;
      expect(lineupPush.title).toBe("Gwinnett lineup saved: 14 changes");
      expect(lineupPush.body).toContain("In SP: Logan Webb (probable starter)");
      const [snap] = await db.select().from(snapshots).where(eq(snapshots.kind, GWINNETT_LINEUP_KIND));
      expect((snap!.payload as { outcome: string }).outcome).toBe("saved");
      const [decision] = await db.select().from(autopilotDecisions).where(eq(autopilotDecisions.kind, "set_lineup"));
      expect(decision).toMatchObject({ tier: "auto", outcome: "act" });
      // Minnesota's 10:20 AM PT slate (the noon-to-1 PM games in it), then San Francisco's 5:08 PM (Detroit's 7:07 in it).
      expect(booked).toEqual(["2026-12-11T17:40:00.000Z", "2026-12-11T23:28:00.000Z"]);
    } finally {
      await close();
    }
  });

  it("turns MLB's IL move into FODS's IL and a call-up, for Kyle's Approve", async () => {
    const { db, close, pushes, armed, deps } = await setup();
    try {
      const r = await runGwinnettLineup(db, deps);
      expect(r.ilMoves).toHaveLength(1);
      const [row] = await db.select().from(actions).where(eq(actions.id, r.ilMoves![0]!));
      expect(row!.status).toBe("awaiting_approval");
      const steps = (row!.payload as { steps: Array<{ move: string; playerId: string; duration?: number }> }).steps;
      expect(steps[0]).toMatchObject({ move: "il", playerId: LUKES, duration: 60 });
      expect(steps).toHaveLength(2);
      expect(armed).toContain(row!.id);
      expect(pushes.find((p) => p.kind === "gwinnett-il")).toMatchObject({ mode: "approve", actionId: row!.id });
    } finally {
      await close();
    }
  });

  it("bids only on a free agent FODS confirms, and asks first", async () => {
    const { db, close, pushes, deps } = await setup();
    try {
      const r = await runGwinnettLineup(db, deps);
      expect(r.pickups).toHaveLength(1);
      const [row] = await db.select().from(actions).where(eq(actions.id, r.pickups![0]!));
      expect(row!.type).toBe("fa_bid");
      expect(row!.status).toBe("awaiting_approval");
      expect(row!.payload).toMatchObject({ player: "Wandy Peralta", fodsId: PERALTA, years: 1, aav: 780_000, points: 1.56, source: "pickups" });
      expect(pushes.find((p) => p.kind === "gwinnett-pickup")!.body).toMatch(/Needs: A 40-man spot \(40\/40\)/);
    } finally {
      await close();
    }
  });

  it("asks no pickup when the bids already out have used the room under the ceiling (audits B-56, S-04)", async () => {
    const { db, close, deps } = await setup();
    try {
      // A bid Kyle approved earlier, not yet on FODS's payroll: it holds its money against the same ceiling.
      await db.insert(actions).values({ id: "out-1", leagueId: GWINNETT, type: "fa_bid", status: "awaiting_approval", idempotencyKey: "out-1", periodKey: DATE, payload: { player: "Somebody Else", years: 1, aav: 200_000_000, source: "offseason" } } as never);
      const r = await runGwinnettLineup(db, deps);
      expect(r.pickups ?? []).toEqual([]);
      expect((await db.select().from(actions).where(and(eq(actions.leagueId, GWINNETT), eq(actions.type, "fa_bid")))).map((a) => a.id)).toEqual(["out-1"]);
    } finally {
      await close();
    }
  });

  it("an off day opens no FODS browser; a run off the season reads nothing", async () => {
    const { db, close, browser, deps } = await setup();
    try {
      const empty = await runGwinnettLineup(db, { ...deps, fetchJsons: async (urls) => urls.map((url) => ({ url, json: { dates: [] } })) });
      expect(empty.note).toMatch(/no MLB games/);
      const off = await runGwinnettLineup(db, { ...deps, config: { ...cfg, regularSeason: { start: "2027-03-24", end: "2027-09-26" } } });
      expect(off.note).toMatch(/not a regular-season day/);
      expect(browser.posts).toEqual([]);
    } finally {
      await close();
    }
  });

  it("a later run whose best lineup is the one saved opens no FODS browser", async () => {
    const { db, close, deps } = await setup();
    try {
      await runGwinnettLineup(db, deps);
      let opened = 0;
      const later = await runGwinnettLineup(db, { ...deps, kind: "follow-up", openFods: () => (opened++, deps.openFods()) });
      expect(later.outcome).toBe("unchanged");
      expect(opened).toBe(0);
    } finally {
      await close();
    }
  });
});

describe("the pitching plan", () => {
  // A matchup file as `fa-mlb matchups file` writes it, with an adopted arm (the numbers are the test's).
  const dir = mkdtempSync(join(tmpdir(), "matchups-"));
  const matchupsPath = join(dir, "mlb-matchups-2027.json");
  writeFileSync(
    matchupsPath,
    JSON.stringify({
      version: "matchups-v1", season: 2027, madeAt: "2026-12-17", source: "test", priorSeason: 2026, counts: BAT_COUNT_KEYS,
      model: { arm: "M2", coefficients: { park_woba: -20, park_k: 10, home_c: 0.6, opp_woba: -25, opp_k: 12 }, constants: { wobaWeights: { ubb: 0.69, hbp: 0.72, b1: 0.88, b2: 1.25, b3: 1.58, hr: 2.03 }, priorSeasonWeight: 0.3, kTeam: { woba: 1500, k: 800 }, kHand: 600, kPark: 12000, parkSeasons: 3, homeCenter: 0.5 } },
      teams: {}, league: {}, parks: {}, hands: { L: [], R: [657277] },
      rotation: { probableHit: 0.96, daysAhead: { "1": 0.9, "2": 0.85, "3": 0.8, "4": 0.75, "5": 0.7, "6": 0.65, "7": 0.6, "8": 0.55 } },
    }),
  );
  const splits = JSON.parse(read("fixtures/baseball/mlb/team-splits-2026.json"));
  const pitching = { matchupsPath, lookbackDays: 21, horizonDays: 8, firstDayOffset: 3, streamers: 5 };

  it("plans the week from the reads in the lineup run's MLB connection, values starts with the matchup term and pushes on the pickups day", async () => {
    const { db, close, pushes, deps } = await setup();
    try {
      const asked: string[][] = [];
      const r = await runGwinnettLineup(db, {
        ...deps,
        config: { ...cfg, pitching },
        fetchJsons: async (urls) => (asked.push(urls), urls.map((url) => ({ url, json: url.includes("/teams/stats") ? splits : url.includes("/schedule") ? schedule : tx }))),
      });
      // One connection: today's schedule, the roster moves, the clubs' batting by hand and the schedule around today.
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain(mlbTeamSplitsUrl(2027));
      expect(asked[0]!.some((u) => u.includes("startDate=2026-11-20&endDate=2026-12-19"))).toBe(true);
      expect(r.pitching).toMatch(/^[\d.]+ starts in 8 days \(M2\)$/);
      const [snap] = await db.select().from(snapshots).where(eq(snapshots.kind, GWINNETT_PITCHING_KIND));
      const plan = snap!.payload as PitchingPlanSnapshot;
      expect(plan.week.arm).toBe("M2");
      const webb = plan.week.days[0]!.starts.find((s) => s.name === "Logan Webb")!;
      expect(webb).toMatchObject({ announced: true, slot: "SP" });
      expect(webb.value).toBeCloseTo(Math.max(0, webb.base + webb.adj), 1);
      expect(webb.note).toMatch(/^(vs|at) [A-Z]{2,3}, (neutral matchup|matchup [+-]\d\.\d)$/);
      // The lineup's own start value carries the same term.
      expect(pushes.find((p) => p.kind === "gwinnett-lineup")!.body).toMatch(/In SP: Logan Webb \(probable starter (vs|at) [A-Z]{2,3}/);
      const push = pushes.find((p) => p.kind === "gwinnett-pitching")!;
      expect(push).toMatchObject({ mode: "info" });
      expect(push.title).toMatch(/^Gwinnett pitching week: about \d+ starts? for \d+ SP slots$/);
      expect(push.body).toContain("Webb");
    } finally {
      await close();
    }
  });

  it("keeps the lineup going when the matchup file or the schedule around today is missing", async () => {
    const { db, close, deps } = await setup();
    try {
      const warns: string[] = [];
      const r = await runGwinnettLineup(db, { ...deps, warn: (m) => void warns.push(m), config: { ...cfg, pitching: { ...pitching, matchupsPath: join(dir, "nope.json") } } });
      expect(r.outcome).toBe("saved");
      expect(r.pitching).toBeUndefined();
      expect(warns.some((w) => /matchup file does not load/.test(w))).toBe(true);
    } finally {
      await close();
    }
  });
});

describe("call-ups", () => {
  // Where MLB has two of Gwinnett's players: Brandon Woodruff (40-man minors on FODS) on Milwaukee's active roster, Luis
  // Gil (on FODS's 26-man) optioned to Detroit's farm.
  const people = {
    people: [
      { id: 605540, fullName: "Brandon Woodruff", active: true, rosterEntries: [{ isActive: true, isActiveFortyMan: true, team: { id: 158 }, status: { code: "A" } }] },
      { id: 661563, fullName: "Luis Gil", active: true, rosterEntries: [{ isActive: true, isActiveFortyMan: true, team: { id: 116 }, status: { code: "MIN" } }] },
    ],
  };
  const spring: GwinnettLineupConfig = { ...cfg, regularSeason: { start: "2026-12-14", end: "2027-09-26" } };

  it("a spring morning: no lineup, the call-up for Kyle's Approve, and MLB's Opening Day checked", async () => {
    const { db, close, browser, pushes, armed, deps } = await setup();
    try {
      const asked: string[][] = [];
      const r = await runGwinnettLineup(db, {
        ...deps,
        config: spring,
        fetchJsons: async (urls) => (asked.push(urls), urls.map((url) => ({ url, json: url.includes("/people") ? people : { seasons: [{ regularSeasonStartDate: "2026-12-21" }] } }))),
      });
      expect(asked[0]![0]).toMatch(/^https:\/\/statsapi\.mlb\.com\/api\/v1\/people\?personIds=/);
      expect(browser.posts).toEqual([]);
      expect(r.callUps).toHaveLength(1);
      const [row] = await db.select().from(actions).where(eq(actions.id, r.callUps![0]!));
      expect(row!.type).toBe("roster_move");
      expect(row!.status).toBe("awaiting_approval");
      expect((row!.payload as { steps: Array<{ move: string; player: string }> }).steps.map((s) => [s.move, s.player])).toEqual([["option", "Luis Gil"], ["26man", "Brandon Woodruff"]]);
      expect(armed).toContain(row!.id);
      expect(pushes.find((p) => p.kind === "gwinnett-call-up")).toMatchObject({ mode: "approve", actionId: row!.id });
      expect(pushes.find((p) => p.kind === "gwinnett-season-dates")!.body).toMatch(/now 2026-12-21; leagues\/baseball\/lineups.json still says 2026-12-14/);
      const [snap] = await db.select().from(snapshots).where(eq(snapshots.kind, GWINNETT_ROSTER_CHECK_KIND));
      const check = snap!.payload as GwinnettRosterCheck;
      expect(check.note).toMatch(/^1 call-up proposed; on the 26-man but not on an MLB roster: Luis Gil \(minors\)/);
      // The next morning: the same move is open, so nothing new; the date's exception is told once.
      const again = await runGwinnettLineup(db, { ...deps, config: spring, fetchJsons: async (urls) => urls.map((url) => ({ url, json: url.includes("/people") ? people : { seasons: [{ regularSeasonStartDate: "2026-12-21" }] } })) });
      expect(again.callUps).toEqual([]);
      expect(pushes.filter((p) => p.kind === "gwinnett-season-dates")).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("a season morning reads where MLB has the players of the last read in the schedule's connection", async () => {
    const { db, close, deps } = await setup();
    try {
      await runGwinnettLineup(db, deps); // the first morning stores the page's rows
      const asked: string[][] = [];
      const r = await runGwinnettLineup(db, {
        ...deps,
        now: new Date(NOW.getTime() + 60_000),
        fetchJsons: async (urls) => (asked.push(urls), urls.map((url) => ({ url, json: url.includes("/people") ? people : url.includes("/schedule") ? schedule : tx }))),
      });
      expect(asked[0]).toHaveLength(3);
      expect(asked[0]![2]).toBe(mlbPeopleUrl(asked[0]![2]!.match(/personIds=([\d,]+)/)![1]!.split(",").map(Number)));
      expect(r.callUps).toHaveLength(1);
    } finally {
      await close();
    }
  });
});

describe("the executor", () => {
  it("runs an approved roster move's steps in order and confirms it", async () => {
    const { db, close, browser, deps } = await setup();
    try {
      const r = await runGwinnettLineup(db, deps);
      const id = r.ilMoves![0]!;
      await transition(db, { actionId: id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
      const calls: string[] = [];
      const results = await executeGwinnettSubmitted(db, {
        browser: () => browser,
        now: NOW,
        config: cfg,
        move: async (_b, input) => (calls.push(`${input.move}:${input.playerId}`), { outcome: "confirmed", url: "x", player: input.playerId, from: "a", to: "b", verifiedAt: NOW }),
      });
      expect(calls[0]).toBe(`il:${LUKES}`);
      expect(calls).toHaveLength(2);
      expect(results).toMatchObject([{ actionId: id, type: "roster_move", outcome: "confirmed" }]);
    } finally {
      await close();
    }
  });

  it("stops at the first step FODS refuses and holds the rest behind an exception", async () => {
    const { db, close, browser, deps } = await setup();
    try {
      const r = await runGwinnettLineup(db, deps);
      const id = r.ilMoves![0]!;
      await transition(db, { actionId: id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
      let n = 0;
      const results = await executeGwinnettSubmitted(db, {
        browser: () => browser,
        now: NOW,
        config: cfg,
        move: async (_b, input) => (++n === 1 ? { outcome: "confirmed", url: "x", player: "Nathan Lukes", from: "Active", to: "IL", verifiedAt: NOW } : { outcome: "failed", posted: false, url: "x", reason: `26-man full for ${input.playerId}` }),
      });
      expect(results[0]).toMatchObject({ outcome: "failed" });
      expect(results[0]!.note).toMatch(/done before it: Nathan Lukes Active → IL/);
      const open = await db.select().from(exceptions).where(eq(exceptions.leagueId, GWINNETT));
      expect(open.map((e) => e.kind)).toEqual(["unverified-write"]);
    } finally {
      await close();
    }
  });

  it("never runs a roster move the autopilot submitted, nor one past its approval", async () => {
    const { db, close, browser, deps } = await setup();
    try {
      const r = await runGwinnettLineup(db, deps);
      const id = r.ilMoves![0]!;
      await transition(db, { actionId: id, from: "awaiting_approval", to: "submitted", actor: "policy:auto" });
      const results = await executeGwinnettSubmitted(db, { browser: () => browser, now: NOW, config: cfg, move: async () => { throw new Error("must not run"); } });
      expect(results[0]).toMatchObject({ outcome: "failed" });
      expect(results[0]!.note).toMatch(/needs Kyle's own Approve/);
    } finally {
      await close();
    }
  });
});
