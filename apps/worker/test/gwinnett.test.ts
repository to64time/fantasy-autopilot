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
import { BASEBALL_LINEUP_SUBMIT_URL, LoginRequiredError, RecordedBrowser, baseballLineupUrl, baseballUrls, parseBaseballLineupPage, parseBaseballRoster, playerDatabaseUrl } from "@fa/connector-fods";
import { actionEvents, actions, applyDecision, autopilotDecisions, exceptions, leagues, raiseException, resolveException, snapshots, transition } from "@fa/db";
import { insertActions, openMemoryDb } from "@fa/db/testing";
import { BAT_COUNT_KEYS, mlbPeopleUrl, mlbTeamSplitsUrl, teamDays, parseMlbSchedule, playableGames, type TeamDay } from "@fa/ingest";
import { and, eq } from "drizzle-orm";
import { GWINNETT_PITCHING_KIND, type PitchingPlanSnapshot } from "../src/lib/gwinnett-pitching";
import {
  GWINNETT, GWINNETT_LINEUP_KIND, GWINNETT_ROSTER_CHECK_KIND, GWINNETT_TEAM_ID, type GwinnettLineupConfig, type GwinnettRosterCheck, type GwinnettRunDeps,
  GwinnettRunError, DRAFT_RULESET_ASK, GAME_DAY_PAGE_ASK, approvedLineupInstead, executeGwinnettSubmitted, gwinnettEarlyBooking, gwinnettMlbIds, gwinnettPlayers, gwinnettRates, lineupSaveAsks, gwinnettRuleset, gwinnettFailureMessage, gwinnettFollowUps, gwinnettLineupReopen, gwinnettMorningBooking, gwinnettRanToday, inSpringWindow, runGwinnettLineup,
  gwinnettSeasonDatesCheck, parseMlbSeasonDates, seasonDatesToRead, gwinnettRatesCheck, gwinnettValuesDate,
} from "../src/lib/gwinnett";
import { recordHeartbeat } from "../src/lib/watchdog";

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
  // The save's own tests run as if a game-day page had been captured (audit X-04); the real config's gate has its test.
  gameDayCapture: "test: a game-day page",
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
    // The real ruleset is a draft, which waits for Approve (audit B-10): the save's own tests run on an accepted copy.
    ruleset: { ...gwinnettRuleset(cfg), status: "accepted" },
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

  it("books a run the day before for a game that starts before the 8:30 run plus the lead (audit D-21)", () => {
    const at = (iso: string): TeamDay => ({ games: 1, firstPitch: iso, probables: [], lineup: new Set(), lineupsPosted: false, postedGames: 0, opponents: [1], home: [true] });
    const real = { ...cfg, regularSeason: { start: "2027-03-24", end: "2027-09-26" } };
    const now = new Date("2027-07-03T15:30:00Z"); // Sat Jul 3, 8:30 AM PDT
    // Jul 4: Boston's 11:05 AM Eastern game (8:05 AM PDT), the rest in the afternoon.
    const july4 = new Map<number, TeamDay>([[111, at("2027-07-04T15:05:00Z")], [147, at("2027-07-04T17:05:00Z")]]);
    expect(gwinnettEarlyBooking(july4, new Map([[111, 1], [147, 3]]), "2027-07-04", now, real)).toEqual({
      at: new Date("2027-07-04T14:25:00Z"),
      reason: "before the 8:05 AM PT slate (ahead of the 08:30 run)",
      idempotencyKey: "gwinnett|lineup|2027-07-04T14:25:00.000Z",
    });
    // Not when Gwinnett has nobody in the early game, a 10:05 AM PT start, or off the season.
    expect(gwinnettEarlyBooking(july4, new Set([147]), "2027-07-04", now, real)).toBeUndefined();
    expect(gwinnettEarlyBooking(new Map([[111, at("2027-07-04T17:05:00Z")]]), new Set([111]), "2027-07-04", now, real)).toBeUndefined();
    expect(gwinnettEarlyBooking(july4, new Set([111]), "2027-10-04", now, real)).toBeUndefined();
  });

  it("the morning run reads tomorrow's schedule in its MLB connection and books the early run (audit D-21)", async () => {
    const { db, close, booked, deps } = await setup();
    try {
      const tomorrow = JSON.parse(read("fixtures/baseball/mlb/schedule-2026-07-18.json").replaceAll('"2026-07-18"', '"2026-12-12"').replaceAll("2026-07-18T17:10:00Z", "2026-12-12T15:05:00Z").replaceAll("2026-07-18T", "2026-12-12T").replaceAll("2026-07-19T", "2026-12-13T"));
      const asked: string[][] = [];
      await runGwinnettLineup(db, { ...deps, fetchJsons: async (urls) => (asked.push(urls), urls.map((url) => ({ url, json: url.includes("date=2026-12-12") ? tomorrow : url.includes("/schedule") ? schedule : tx }))) });
      expect(asked[0]!.filter((u) => u.includes("/schedule"))).toHaveLength(2);
      expect(booked).toContain("2026-12-12T14:25:00.000Z"); // 6:25 AM PST, 40 minutes before a 7:05 AM first pitch
    } finally {
      await close();
    }
  });

  it("with more slates than runs, the runs go to the slates with the most of Gwinnett's players (audit D-19)", () => {
    // The audit's Saturday: starts at 10:05 AM, 1:05 PM, 4:15 PM and 6:40 PM PDT; Gwinnett has 2, 3, 2 and 6 players in them.
    const at = (iso: string): TeamDay => ({ games: 1, firstPitch: iso, probables: [], lineup: new Set(), lineupsPosted: false, postedGames: 0, opponents: [1], home: [true] });
    const clubs = new Map<number, TeamDay>([
      [1, at("2027-05-15T17:05:00Z")],
      [2, at("2027-05-15T20:05:00Z")],
      [3, at("2027-05-15T23:15:00Z")],
      [4, at("2027-05-16T01:40:00Z")],
    ]);
    const mine = new Map([[1, 2], [2, 3], [3, 2], [4, 6]]);
    const now = new Date("2027-05-15T15:30:00Z"); // 8:30 AM PDT
    const runs = gwinnettFollowUps(clubs, mine, now, { leadMinutes: 40, followUps: 2 });
    expect(runs.map((r) => r.reason)).toEqual(["before the 1:05 PM PT slate", "before the 6:40 PM PT slate"]);
    expect(runs.map((r) => r.at.toISOString())).toEqual(["2027-05-15T19:25:00.000Z", "2027-05-16T01:00:00.000Z"]);
    // One run: the evening slate. A tie goes to the later slate.
    expect(gwinnettFollowUps(clubs, mine, now, { leadMinutes: 40, followUps: 1 }).map((r) => r.reason)).toEqual(["before the 6:40 PM PT slate"]);
    expect(gwinnettFollowUps(clubs, new Map([[1, 1], [3, 1]]), now, { leadMinutes: 40, followUps: 1 }).map((r) => r.reason)).toEqual(["before the 4:15 PM PT slate"]);
    // As many runs as slates: every slate, in order.
    expect(gwinnettFollowUps(clubs, mine, now, { leadMinutes: 40, followUps: 4 })).toHaveLength(4);
  });
});

describe("the morning run", () => {
  it("a draft ruleset never saves by itself: the lineup waits for Kyle's Approve with the reason (audit B-10)", async () => {
    const { db, close, browser, pushes, armed, deps } = await setup();
    try {
      const draft = gwinnettRuleset(cfg);
      expect(draft.status).not.toBe("accepted"); // when Kyle accepts the ruleset, this test's premise goes: pass a draft copy then
      const r = await runGwinnettLineup(db, { ...deps, ruleset: undefined });
      expect(r).toMatchObject({ date: DATE, outcome: "waiting" });
      expect(browser.posts.filter((p) => p.url === BASEBALL_LINEUP_SUBMIT_URL)).toHaveLength(0);
      const [row] = await db.select().from(actions).where(and(eq(actions.leagueId, GWINNETT), eq(actions.type, "set_lineup")));
      expect(row!.status).toBe("awaiting_approval");
      expect(armed).toContain(row!.id);
      const push = pushes.find((p) => p.kind === "gwinnett-lineup")!;
      expect(push.mode).toBe("approve");
      expect(push.body).toContain(DRAFT_RULESET_ASK);
    } finally {
      await close();
    }
  });

  it("with no game-day page captured, an accepted ruleset still waits for Kyle's Approve (audit X-04)", async () => {
    const { db, close, browser, pushes, deps } = await setup();
    try {
      const r = await runGwinnettLineup(db, { ...deps, config: { ...cfg, gameDayCapture: null } });
      expect(r).toMatchObject({ date: DATE, outcome: "waiting" });
      expect(browser.posts.filter((p) => p.url === BASEBALL_LINEUP_SUBMIT_URL)).toHaveLength(0);
      const push = pushes.find((p) => p.kind === "gwinnett-lineup")!;
      expect(push.mode).toBe("approve");
      expect(push.body).toContain(GAME_DAY_PAGE_ASK);
      expect(push.body).not.toContain(DRAFT_RULESET_ASK);
      expect(lineupSaveAsks({ status: "accepted" }, { gameDayCapture: "fixtures/x.html" })).toEqual([]);
    } finally {
      await close();
    }
  });

  it("a newer lineup waiting on Kyle closes the day's older one, and so does one saved by itself (audit BUG-017)", async () => {
    const { db, close, deps } = await setup();
    try {
      const older = (id: string) => ({ id, leagueId: GWINNETT, type: "set_lineup", status: "awaiting_approval", idempotencyKey: id, periodKey: `2026-${DATE}`, payload: { date: DATE, teamId: GWINNETT_TEAM_ID, lineup: [], changes: [] } });
      await insertActions(db, [older("old-ask"), { ...older("other-day"), periodKey: "2026-2026-12-12" }] as never);
      const r = await runGwinnettLineup(db, { ...deps, config: { ...cfg, gameDayCapture: null } });
      expect(r.outcome).toBe("waiting");
      const status = async (id: string) => (await db.select().from(actions).where(eq(actions.id, id)))[0]!.status;
      expect(await status("old-ask")).toBe("cancelled");
      expect(await status("other-day")).toBe("awaiting_approval");
      const [ev] = await db.select().from(actionEvents).where(and(eq(actionEvents.actionId, "old-ask"), eq(actionEvents.toStatus, "cancelled")));
      expect(ev!.note).toMatch(/^superseded by .+, a newer lineup for 2026-12-11 waiting on your Approve$/);
      const [waiting] = await db.select().from(actions).where(and(eq(actions.type, "set_lineup"), eq(actions.status, "awaiting_approval"), eq(actions.periodKey, `2026-${DATE}`)));
      expect(waiting).toBeDefined();
    } finally {
      await close();
    }
    // A save by itself closes the one still waiting too: approving it later would save a stale lineup over this one.
    const auto = await setup();
    try {
      const older = { id: "old-ask", leagueId: GWINNETT, type: "set_lineup", status: "awaiting_approval", idempotencyKey: "old-ask", periodKey: `2026-${DATE}`, payload: { date: DATE, teamId: GWINNETT_TEAM_ID, lineup: [], changes: [] } };
      await insertActions(auto.db, [older] as never);
      const saved = await runGwinnettLineup(auto.db, auto.deps);
      expect(saved.outcome).toBe("saved");
      expect((await auto.db.select().from(actions).where(eq(actions.id, "old-ask")))[0]!.status).toBe("cancelled");
    } finally {
      await auto.close();
    }
  });

  it("the real config holds saves until a game-day page with a locked and an injured row is captured (audit X-04)", () => {
    const real = JSON.parse(read("leagues/baseball/lineups.json")) as GwinnettLineupConfig;
    if (!real.gameDayCapture) {
      expect(lineupSaveAsks({ status: "accepted" }, real)).toEqual([GAME_DAY_PAGE_ASK]);
      return;
    }
    // Once a session sets it: the capture is a real page the reader parses, with a locked row and an injured row.
    const page = parseBaseballLineupPage(read(real.gameDayCapture));
    expect(page.rows.some((r) => r.locked)).toBe(true);
    expect(page.rows.some((r) => r.il)).toBe(true);
  });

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

  it("a player MLB has on its IL with no move in the two-day window still gets FODS's IL (audit R-12)", async () => {
    const { db, close, deps } = await setup();
    try {
      await runGwinnettLineup(db, { ...deps, fetchJsons: async (urls) => urls.map((url) => ({ url, json: url.includes("/schedule") ? schedule : url.includes("/people") ? { people: [] } : { transactions: [] } })) });
      // Run again (as the next morning would): no transactions at all, but MLB's roster has Nathan Lukes on its 60-day
      // IL (placed in spring, before any window of moves).
      const people = { people: [{ id: 664770, fullName: "Nathan Lukes", active: true, rosterEntries: [{ isActive: true, isActiveFortyMan: true, team: { id: 141 }, status: { code: "D60" } }] }] };
      const r = await runGwinnettLineup(db, {
        ...deps,
        now: new Date(NOW.getTime() + 60_000),
        fetchJsons: async (urls) => urls.map((url) => ({ url, json: url.includes("/schedule") ? schedule : url.includes("/people") ? people : { transactions: [] } })),
      });
      expect(r.ilMoves).toHaveLength(1);
      const [row] = await db.select().from(actions).where(eq(actions.id, r.ilMoves![0]!));
      expect((row!.payload as { steps: Array<{ move: string; playerId: string; duration?: number }> }).steps[0]).toMatchObject({ move: "il", playerId: LUKES, duration: 60 });
      expect((row!.explanation as { text: string }).text).toMatch(/Nathan Lukes is on MLB's 60-day IL/);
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
      await insertActions(db, [{ id: "out-1", leagueId: GWINNETT, type: "fa_bid", status: "awaiting_approval", idempotencyKey: "out-1", periodKey: DATE, payload: { player: "Somebody Else", years: 1, aav: 200_000_000, source: "offseason" } }] as never);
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

  it("a later run reads where MLB has each player and benches a reliever MLB put on its IL since the save (audit D-18)", async () => {
    const { db, close, browser, deps } = await setup();
    try {
      await runGwinnettLineup(db, deps);
      const [snap] = await db.select().from(snapshots).where(eq(snapshots.kind, GWINNETT_LINEUP_KIND));
      const stewart = (snap!.payload as { page: { rows: Array<{ id: string; name: string }> }; saved: Record<string, string> }).page.rows.find((r) => r.name === "Brock Stewart")!;
      expect((snap!.payload as { saved: Record<string, string> }).saved[stewart.id]).toBe("RP");
      const asked: string[][] = [];
      const hurt = { people: [{ id: 592779, fullName: "Brock Stewart", active: true, rosterEntries: [{ isActive: true, isActiveFortyMan: true, team: { id: 142 }, status: { code: "D15" } }] }] };
      const later = await runGwinnettLineup(db, {
        ...deps,
        kind: "follow-up",
        now: new Date(NOW.getTime() + 3 * 3_600_000),
        fetchJsons: async (urls) => (asked.push(urls), urls.map((url) => ({ url, json: url.includes("/people") ? hurt : schedule }))),
      });
      expect(asked[0]!.some((u) => u.includes("/people"))).toBe(true);
      expect(later.outcome).toBe("saved");
      const [, second] = browser.posts.filter((p) => p.url === BASEBALL_LINEUP_SUBMIT_URL);
      expect((second!.body as Record<string, string>)[`slot[${stewart.id}]`]).toBe("BENCH");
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

  it("a spring morning: no lineup, who would come up said once and never proposed, and MLB's Opening Day checked (audit BUG-042)", async () => {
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
      // In spring MLB's "A" is the 40-man, not the 26-man: nothing is proposed before Opening Day.
      expect(r.callUps).toEqual([]);
      expect(await db.select().from(actions).where(eq(actions.type, "roster_move"))).toEqual([]);
      expect(armed).toEqual([]);
      const told = pushes.filter((p) => p.kind === "gwinnett-call-up");
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({ mode: "info", title: "Gwinnett: 1 would come up on Opening Day" });
      expect(told[0]!.actionId).toBeUndefined();
      expect(told[0]!.body).toMatch(/^• Brandon Woodruff is on his club's 40-man and not optioned \(spring: the 26-man is not set yet\)/);
      expect(told[0]!.body).toMatch(/Nothing is moved before Opening Day \(2026-12-14\)/);
      expect(pushes.find((p) => p.kind === "gwinnett-season-dates")!.body).toMatch(/Opening Day is now 2026-12-21 \(the config says 2026-12-14\)/);
      const [snap] = await db.select().from(snapshots).where(eq(snapshots.kind, GWINNETT_ROSTER_CHECK_KIND));
      const check = snap!.payload as GwinnettRosterCheck;
      expect(check.callUps).toEqual([]);
      expect(check.wouldCallUp!.map((i) => i.steps.map((s) => [s.move, s.player]))).toEqual([[["option", "Luis Gil"], ["26man", "Brandon Woodruff"]]]);
      expect(check.note).toMatch(/^1 would come up on Opening Day \(none proposed before it\); on the 26-man but not on an MLB 40-man in spring: Luis Gil \(optioned or a non-roster invitee\)/);
      // The next morning: the same list, so no second push; the date's exception is told once.
      const again = await runGwinnettLineup(db, { ...deps, config: spring, now: new Date(NOW.getTime() + 86_400_000), fetchJsons: async (urls) => urls.map((url) => ({ url, json: url.includes("/people") ? people : { seasons: [{ regularSeasonStartDate: "2026-12-21" }] } })) });
      expect(again.callUps).toEqual([]);
      expect(pushes.filter((p) => p.kind === "gwinnett-call-up")).toHaveLength(1);
      expect(pushes.filter((p) => p.kind === "gwinnett-season-dates" && p.title === "Gwinnett: MLB's Opening Day moved")).toHaveLength(1);
      // The committed day rates against the committed values (audit H-17): told at most once, whatever their dates.
      expect(pushes.filter((p) => p.kind === "gwinnett-season-dates" && p.title === "Gwinnett: the day rates are older than the values").length).toBeLessThanOrEqual(1);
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
      expect(asked[0]).toHaveLength(4); // the schedule, the moves, the people, and tomorrow's schedule (audit D-21)
      expect(asked[0]![2]).toBe(mlbPeopleUrl(asked[0]![2]!.match(/personIds=([\d,]+)/)![1]!.split(",").map(Number)));
      expect(r.callUps).toHaveLength(1);
    } finally {
      await close();
    }
  });
});

describe("one rate lookup for the lineup, the IL moves and the call-ups (audit H-16)", () => {
  it("a roster player whose FODS id the rates file lacks is found by his name, with his MLBAM id", async () => {
    const rates = gwinnettRates(cfg);
    const roster = parseBaseballRoster(rosterHtml);
    const lukes = roster.players.find((p) => p.id === LUKES)!;
    const unknown = "99999999-9999-4999-8999-999999999999";
    const moved = { ...roster, players: roster.players.map((p) => (p.id === LUKES ? { ...p, id: unknown } : p)) };
    expect(rates.byFods.has(unknown)).toBe(false);
    const found = gwinnettPlayers(moved, rates).find((p) => p.fodsId === unknown)!;
    expect(found.name).toBe(lukes.name);
    expect(found.rate?.name).toBe("Nathan Lukes");
    expect(found.mlbam).toBe(664770);
    // The call-ups' and IL moves' MLBAM ids follow the same lookup from the last lineup read.
    const { db, close, deps } = await setup();
    try {
      await runGwinnettLineup(db, deps);
      const [snap] = await db.select().from(snapshots).where(eq(snapshots.kind, GWINNETT_LINEUP_KIND));
      const payload = snap!.payload as { page: { rows: Array<{ id: string; name: string }> } };
      payload.page.rows = payload.page.rows.map((r) => (r.id === LUKES ? { ...r, id: unknown } : r));
      await db.update(snapshots).set({ payload: payload as never }).where(eq(snapshots.id, snap!.id));
      expect(await gwinnettMlbIds(db, rates)).toContain(664770);
    } finally {
      await close();
    }
  });
});

describe("an approved lineup with a player locked since it was planned (audit D-20)", () => {
  it("saves the rest, re-planned on the page as read by the approved values, and says what was left out", async () => {
    const { db, close, browser, deps } = await setup();
    try {
      // The draft ruleset: the morning's lineup waits for Kyle's Approve.
      const asked = await runGwinnettLineup(db, { ...deps, ruleset: undefined });
      expect(asked.outcome).toBe("waiting");
      const [row] = await db.select().from(actions).where(and(eq(actions.leagueId, GWINNETT), eq(actions.type, "set_lineup")));
      const changes = (row!.payload as { changes: Array<{ id: string; name: string; from: string; to: string }> }).changes;
      const marte = changes.find((c) => c.name === "Ketel Marte")!;
      expect(marte).toMatchObject({ from: "BENCH", to: "2B" });
      expect((row!.explanation as { values: Record<string, number> }).values[marte.id]).toBeGreaterThan(0);
      // He taps at 11 AM; Ketel Marte's game has started by then.
      await applyDecision(db, { actionIds: [row!.id], decision: "approve", actor: "kyle" });
      expect(browser.posts).toEqual([]);
      const lineupUrl = baseballLineupUrl({ teamId: GWINNETT_TEAM_ID, date: DATE });
      const lockedHtml = lineupHtml.replace(new RegExp(`<tr>(<td class="player-name">[^<]*</td>(?:(?!</tr>).)*slot\\[${marte.id}\\])`), '<tr class="locked">$1');
      expect(lockedHtml).not.toBe(lineupHtml);
      const later = new RecordedBrowser({ [lineupUrl]: lockedHtml }, (u, body, pages) => {
        if (u === BASEBALL_LINEUP_SUBMIT_URL) pages.set(lineupUrl, applyForm(pages.get(lineupUrl)!, body as Record<string, string>));
        return '<main><div class="flash flash-ok">Lineup saved.</div></main>';
      });
      const out = await executeGwinnettSubmitted(db, { browser: () => later, now: new Date(NOW.getTime() + 2.5 * 3_600_000), config: cfg });
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ type: "set_lineup", outcome: "confirmed" });
      expect(out[0]!.note).toMatch(/; not as approved \(Ketel Marte is locked \(his game has started\)\), so re-planned on the page as it is now by the approved values \(35 pts projected\): /);
      expect(out[0]!.note).toContain("Ketel Marte BENCH→2B not made");
      expect(out[0]!.note).toContain("Nasim Nunez to 2B (approved SS)");
      const posts = later.posts.filter((p) => p.url === BASEBALL_LINEUP_SUBMIT_URL);
      expect(posts).toHaveLength(1);
      const body = posts[0]!.body as Record<string, string>;
      expect(body[`slot[${marte.id}]`]).toBe("BENCH");
      // The lineup is still full: 2B is filled by someone else, and every slot the approved lineup filled is filled.
      const starting = (b: Record<string, string>) => Object.entries(b).filter(([k, v]) => k.startsWith("slot[") && !["BENCH", "MINORS", "IL", "IR"].includes(v)).length;
      expect(starting(body)).toBe(changes.filter((c) => c.to !== "BENCH").length);
      expect(Object.values(body).filter((v) => v === "2B")).toHaveLength(1);
      expect(body[`slot[${changes.find((c) => c.name === "Logan Webb")!.id}]`]).toBe("SP");
      const [done] = await db.select().from(actions).where(eq(actions.id, row!.id));
      expect(done!.status).toBe("confirmed");
    } finally {
      await close();
    }
  });

  it("a row without the plan's values (made before them) is still refused whole", () => {
    expect(approvedLineupInstead({ changes: [] }, null, gwinnettRuleset(cfg))).toBeUndefined();
    expect(approvedLineupInstead({ changes: [] }, { whys: {} }, gwinnettRuleset(cfg))).toBeUndefined();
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

  it("a FODS sign-in before the first step leaves the row approved for the next pass; one after a step fails it (audit BUG-012)", async () => {
    const { db, close, browser, deps } = await setup();
    try {
      const r = await runGwinnettLineup(db, deps);
      const id = r.ilMoves![0]!;
      await transition(db, { actionId: id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
      // FODS's sign-in hold is one exception for both sides of the site, raised on the Hawks' league.
      await db.insert(leagues).values({ id: "hawks", name: "Atlanta Hawks", sport: "nba", platform: "fantrax", settings: {} as never });
      const first = await executeGwinnettSubmitted(db, { browser: () => browser, now: NOW, config: cfg, move: async () => { throw new LoginRequiredError("https://frontofficedynastysports.com/login"); } });
      expect(first[0]).toMatchObject({ actionId: id, outcome: "skipped" });
      expect(first[0]!.fodsSignIn).toMatchObject({ created: true });
      const [row] = await db.select().from(actions).where(eq(actions.id, id));
      expect(row!.status).toBe("submitted");
      expect((await db.select().from(exceptions)).map((e) => e.kind)).toContain("fods-login-required");
      // After one step was made, the row never runs its first steps again: it fails, held behind an exception.
      let n = 0;
      const second = await executeGwinnettSubmitted(db, {
        browser: () => browser,
        now: NOW,
        config: cfg,
        move: async () => {
          if (++n === 1) return { outcome: "confirmed", url: "x", player: "Nathan Lukes", from: "Active", to: "IL", verifiedAt: NOW };
          throw new Error("Browserless closed the session");
        },
      });
      expect(second[0]).toMatchObject({ outcome: "failed" });
      expect(second[0]!.note).toMatch(/stopped before FODS answered: Browserless closed the session/);
      expect(second[0]!.note).toMatch(/done before it: Nathan Lukes Active → IL/);
      const open = await db.select().from(exceptions).where(eq(exceptions.leagueId, GWINNETT));
      expect(open.map((e) => e.kind)).toContain("unverified-write");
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

describe("a lineup whose row ended is made again (audit B-05)", () => {
  it("saves at the next run after a save FODS did not keep, as the row's next revision", async () => {
    const h = await setup();
    const { db, close, deps, browser } = h;
    try {
      // The first save is answered "saved" but FODS's page does not change: the re-read fails the row.
      const lineupUrl = baseballLineupUrl({ teamId: GWINNETT_TEAM_ID, date: DATE });
      let keep = false;
      const flaky = {
        get: (u: string) => browser.get(u),
        postJson: (u: string, b: unknown) => browser.postJson(u, b),
        postForm: async (u: string, f: Record<string, string>, enc: "multipart" | "urlencoded") => {
          const before = (await browser.get(lineupUrl)).html;
          const res = await browser.postForm!(u, f, enc);
          if (!keep) browser.set(lineupUrl, before);
          return res;
        },
      };
      const first = await runGwinnettLineup(db, { ...deps, openFods: () => flaky });
      expect(first.outcome).toBe("failed");
      keep = true;
      const later = await runGwinnettLineup(db, { ...deps, now: new Date(NOW.getTime() + 70 * 60_000), kind: "follow-up", openFods: () => flaky });
      expect(later.outcome).toBe("saved");
      const rows = await db.select().from(actions).where(and(eq(actions.leagueId, GWINNETT), eq(actions.type, "set_lineup")));
      expect(rows.map((r) => r.status).sort()).toEqual(["confirmed", "failed"]);
      expect(rows.find((r) => r.status === "confirmed")!.idempotencyKey).toMatch(/:r\d+$/);
    } finally {
      await close();
    }
  });

  it("never after Kyle's own reject, never on a read older than the row's end, nor while the policy would cancel it again", () => {
    const read = new Date("2027-04-02T17:00:00Z");
    const before = { at: new Date("2027-04-02T16:00:00Z"), note: "posted; the re-read did not show it" } as never;
    const after = { at: new Date("2027-04-02T17:30:00Z") } as never;
    const reopen = gwinnettLineupReopen({ pageReadAt: read, wouldSave: true });
    expect(reopen({ status: "failed" }, before)).toBe(true);
    expect(reopen({ status: "expired" }, before)).toBe(true);
    expect(reopen({ status: "confirmed" }, before)).toBe(true);
    expect(reopen({ status: "failed" }, after)).toBe(false);
    expect(reopen({ status: "cancelled" }, { at: new Date("2027-04-02T16:00:00Z"), actor: "kyle:site" } as never)).toBe(false);
    const stopped = gwinnettLineupReopen({ pageReadAt: read, wouldSave: false });
    expect(stopped({ status: "cancelled" }, { at: new Date("2027-04-02T16:00:00Z"), actor: "planner:gwinnett-lineup" } as never)).toBe(false);
    expect(reopen({ status: "cancelled" }, { at: new Date("2027-04-02T16:00:00Z"), actor: "planner:gwinnett-lineup" } as never)).toBe(true);
  });
});

describe("the automatic save is held (audit R-03)", () => {
  it("posts nothing while a blocking exception is open, tells Kyle once, and saves once it is cleared", async () => {
    const { db, close, deps, browser, pushes } = await setup();
    try {
      const ex = await raiseException(db, { leagueId: GWINNETT, kind: "unverified-write", message: "A Gwinnett roster move stopped part way: check the roster page.", blocks: true });
      const held = await runGwinnettLineup(db, deps);
      expect(held.outcome).toBe("not-run");
      expect(held.note).toMatch(/held: an open exception holds automation \(unverified-write\)/);
      expect(browser.posts.filter((p) => p.url === BASEBALL_LINEUP_SUBMIT_URL)).toEqual([]);
      expect(await db.select().from(actions).where(and(eq(actions.leagueId, GWINNETT), eq(actions.type, "set_lineup")))).toEqual([]);
      await runGwinnettLineup(db, { ...deps, kind: "follow-up", now: new Date(NOW.getTime() + 70 * 60_000) });
      expect(pushes.filter((p) => p.title === "Gwinnett lineup held")).toHaveLength(1);
      expect(pushes.find((p) => p.title === "Gwinnett lineup held")!.body).toMatch(/was not saved: an open exception holds automation/);
      await resolveException(db, ex.id, "looked");
      const saved = await runGwinnettLineup(db, { ...deps, kind: "follow-up", now: new Date(NOW.getTime() + 140 * 60_000) });
      expect(saved.outcome).toBe("saved");
      expect((await db.select().from(exceptions).where(eq(exceptions.kind, "gwinnett-lineup-held"))).map((e) => e.status)).toEqual(["resolved"]);
    } finally {
      await close();
    }
  });
});

describe("a run that stops still books the day (audit R-02)", () => {
  it("books the later slates and a retry, and the push says when the next try is", async () => {
    const { db, close, deps } = await setup();
    try {
      const made: Array<{ at: string; reason: string; kind?: string; attempt?: number }> = [];
      const run = runGwinnettLineup(db, {
        ...deps,
        openFods: () => {
          throw new Error("Browserless is down");
        },
        book: async (b) => void made.push({ at: b.at.toISOString(), reason: b.reason, ...(b.kind ? { kind: b.kind } : {}), ...(b.attempt ? { attempt: b.attempt } : {}) }),
      });
      const e = await run.then(
        () => undefined,
        (x: unknown) => x,
      );
      expect(e).toBeInstanceOf(GwinnettRunError);
      // The day's two later slates (no page stored yet: every club's), and the morning again 30 minutes on.
      expect(made.filter((m) => !m.kind)).toHaveLength(2);
      expect(made.find((m) => m.kind === "morning")).toEqual({ at: "2026-12-11T17:00:00.000Z", reason: "retry 1 of the 08:30 run", kind: "morning", attempt: 2 });
      const message = gwinnettFailureMessage(e);
      expect(message).toBe("Gwinnett's lineup run stopped: Browserless is down. Gwinnett's lineup was not set by this run. The next try is at 9:00 AM PT (retry 1 of the 08:30 run).");
      // The last retry books no other: the next try named is the first later slate.
      const last = await runGwinnettLineup(db, { ...deps, attempt: 3, openFods: () => { throw new Error("Browserless is down"); } }).then(() => undefined, (x: unknown) => x);
      expect((last as GwinnettRunError).info.booked.some((b) => b.kind === "morning")).toBe(false);
      expect(gwinnettFailureMessage(last)).toMatch(/The next try is at \d+:\d\d [AP]M PT \(before the /);
      // A follow-up with nothing booked after it says so.
      expect(gwinnettFailureMessage(new GwinnettRunError(new Error("x"), { date: DATE, kind: "follow-up", booked: [] }))).toMatch(/No other run is booked today: the next is tomorrow morning's\.$/);
      expect(gwinnettFailureMessage(new GwinnettRunError(new Error("x"), { date: DATE, kind: "morning", booked: [], lineup: { outcome: "saved", note: "confirmed from the re-read" } }))).toMatch(/The lineup was saved and confirmed before that/);
    } finally {
      await close();
    }
  });

  it("a planner started after 8:30 books the morning run for now, unless a lineup run of today left a heartbeat", async () => {
    const { db, close } = await setup();
    try {
      const real = { ...cfg, regularSeason: { start: "2027-03-24", end: "2027-09-26" } };
      const ten = new Date("2027-04-02T17:00:00Z"); // 10:00 AM PDT
      expect(gwinnettMorningBooking(ten, real)).toBeUndefined();
      expect(gwinnettMorningBooking(ten, real, { late: true })).toEqual({ at: ten, reason: "08:30 lineup", idempotencyKey: "gwinnett|lineup|2027-04-02T15:30:00.000Z" });
      // Past 8 PM PT the day's slates are under way: tomorrow's planner books the next.
      expect(gwinnettMorningBooking(new Date("2027-04-03T03:30:00Z"), real, { late: true })).toBeUndefined();
      expect(await gwinnettRanToday(db, ten)).toBe(false);
      // The early run before an 11 AM Eastern game is a later slate's: its heartbeat books no morning away (audit BUG-069).
      await recordHeartbeat(db, { task: "gwinnett-lineup", leagueId: GWINNETT, kind: "follow-up", reason: "before the 7:35 AM PT slate", now: new Date("2027-04-02T14:00:00Z"), tz: "America/Los_Angeles" });
      await recordHeartbeat(db, { task: "gwinnett-lineup", leagueId: GWINNETT, reason: "before the 10:05 AM PT slate", now: new Date("2027-04-02T16:20:00Z"), tz: "America/Los_Angeles" });
      expect(await gwinnettRanToday(db, ten)).toBe(false);
      await recordHeartbeat(db, { task: "gwinnett-lineup", leagueId: GWINNETT, kind: "morning", reason: "08:30 lineup", now: new Date("2027-04-02T15:31:00Z"), tz: "America/Los_Angeles" });
      expect(await gwinnettRanToday(db, ten)).toBe(true);
    } finally {
      await close();
    }
  });
});

describe("what the pushes say is true (audits B-20, B-21, B-06)", () => {
  it("a lineup saved before the roster page failed is told as saved, with the moves not read (B-20)", async () => {
    const { db, close, deps, browser, pushes } = await setup();
    try {
      const noRoster = {
        get: async (u: string) => {
          if (u === baseballUrls.roster(GWINNETT_TEAM_ID)) throw new Error("the roster page timed out");
          return browser.get(u);
        },
        postJson: (u: string, b: unknown) => browser.postJson(u, b),
        postForm: (u: string, f: Record<string, string>, enc: "multipart" | "urlencoded") => browser.postForm!(u, f, enc),
      };
      const r = await runGwinnettLineup(db, { ...deps, openFods: () => noRoster });
      expect(r.outcome).toBe("saved");
      expect(r.movesNote).toMatch(/the roster page timed out/);
      expect(pushes.find((p) => p.kind === "gwinnett-lineup")!.title).toBe("Gwinnett lineup saved: 14 changes");
      expect(pushes.filter((p) => p.kind === "gwinnett-moves-not-read").map((p) => p.title)).toEqual(["Gwinnett: IL moves and pickups not looked at"]);
      expect((await db.select().from(exceptions).where(eq(exceptions.kind, "gwinnett-moves-not-read")))).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("a pickup's push promises one bid at the price shown, not an escalator (B-21)", async () => {
    const { db, close, pushes, deps } = await setup();
    try {
      await runGwinnettLineup(db, deps);
      const body = pushes.find((p) => p.kind === "gwinnett-pickup")!.body;
      expect(body).toMatch(/Approve and the cloud bids on FODS once, at \$[\d.,]+[kM]?/);
      expect(body).toMatch(/nothing raises it by itself/);
      expect(body).not.toMatch(/raises? .* up to/i);
    } finally {
      await close();
    }
  });

  it("a lineup FODS took although its row ended under the save keeps the row's status and is told (B-06)", async () => {
    const { db, close, deps, browser, pushes } = await setup();
    try {
      // Kyle's Reject lands inside the save: the form goes through, the confirm is refused.
      const racing = {
        get: (u: string) => browser.get(u),
        postJson: (u: string, b: unknown) => browser.postJson(u, b),
        postForm: async (u: string, f: Record<string, string>, enc: "multipart" | "urlencoded") => {
          const [row] = await db.select().from(actions).where(and(eq(actions.leagueId, GWINNETT), eq(actions.type, "set_lineup")));
          await applyDecision(db, { actionIds: [row!.id], decision: "reject", actor: "kyle:site" });
          return browser.postForm!(u, f, enc);
        },
      };
      await runGwinnettLineup(db, { ...deps, openFods: () => racing });
      const [row] = await db.select().from(actions).where(and(eq(actions.leagueId, GWINNETT), eq(actions.type, "set_lineup")));
      expect(row!.status).toBe("cancelled");
      const ex = await db.select().from(exceptions).where(eq(exceptions.kind, "wrote-after-end"));
      expect(ex).toHaveLength(1);
      expect(ex[0]!.blocks).toBe(false);
      expect(ex[0]!.message).toMatch(/was saved on FODS although its row was cancelled/);
      expect((await db.select().from(actionEvents).where(eq(actionEvents.actionId, row!.id))).some((e) => /saved on FODS although/.test(e.note ?? ""))).toBe(true);
      expect(pushes.find((p) => /a lineup was saved although it was cancelled/.test(p.title))).toBeDefined();
      expect(pushes.find((p) => /^Gwinnett lineup saved/.test(p.title))).toBeUndefined();
    } finally {
      await close();
    }
  });
});

describe("the season dates (audit R-23)", () => {
  const dates = { season: 2027, regularSeason: { start: "2027-03-24", end: "2027-09-26" } };

  it("are read from Feb 1 to Opening Day's eve, and from Feb 1 of any year after the config's season", () => {
    const at = (day: string) => seasonDatesToRead(dates, day);
    expect(["2026-12-23", "2027-01-31"].map(at)).toEqual([undefined, undefined]);
    expect(["2027-02-01", "2027-03-23"].map(at)).toEqual([2027, 2027]);
    expect(["2027-03-24", "2027-07-04", "2027-09-26", "2027-10-01", "2027-12-31", "2028-01-31"].map(at)).toEqual(Array(6).fill(undefined));
    expect(["2028-02-01", "2028-06-15", "2029-02-01"].map(at)).toEqual([2028, 2028, 2029]);
  });

  it("say when the config has run out, with MLB's new dates when they were read", () => {
    const out = gwinnettSeasonDatesCheck(dates, "2028-02-01");
    expect(out!.title).toBe("Gwinnett: the 2028 season is not set up");
    expect(out!.message).toMatch(/^Gwinnett's season dates \(2028\): leagues\/baseball\/lineups.json is still on 2027 \(2027-03-24 to 2027-09-26\), so no lineup run, spring roster check or call-up will happen in 2028\. A chat/);
    expect(out!.message.startsWith(out!.key)).toBe(true);
    const told = gwinnettSeasonDatesCheck(dates, "2028-02-01", { season: 2028, start: "2028-03-23", end: "2028-09-24" });
    expect(told!.message).toMatch(/MLB's 2028 regular season is 2028-03-23 to 2028-09-24\./);
    expect(told!.key).toBe(out!.key);
  });

  it("say when MLB moved the config's season, and nothing when the dates agree or the answer is another season's", () => {
    expect(gwinnettSeasonDatesCheck(dates, "2027-02-10", { season: 2027, start: "2027-03-24", end: "2027-09-26" })).toBeUndefined();
    expect(gwinnettSeasonDatesCheck(dates, "2027-02-10")).toBeUndefined();
    const moved = gwinnettSeasonDatesCheck(dates, "2027-02-10", { season: 2027, start: "2027-03-25", end: "2027-09-26" });
    expect(moved!.title).toBe("Gwinnett: MLB's Opening Day moved");
    expect(moved!.message).toMatch(/Opening Day is now 2027-03-25 \(the config says 2027-03-24\)\. The lineup runs/);
    const end = gwinnettSeasonDatesCheck(dates, "2027-02-10", { season: 2027, end: "2027-09-27" });
    expect(end!.title).toBe("Gwinnett: MLB's season dates moved");
    expect(parseMlbSeasonDates({ seasons: [{ seasonId: "2026", regularSeasonStartDate: "2026-03-26" }] }, 2027)).toBeUndefined();
    expect(parseMlbSeasonDates({ seasons: [{ seasonId: "2027", regularSeasonStartDate: "2027-03-25", regularSeasonEndDate: "2027-09-26" }] }, 2027)).toEqual({ season: 2027, start: "2027-03-25", end: "2027-09-26" });
    expect(parseMlbSeasonDates({ seasons: [] }, 2027)).toBeUndefined();
  });
});

describe("the day rates against the player values (audit H-17)", () => {
  it("are told when made before the values, and nothing when as new or when either date is missing", () => {
    const at = { ratesPath: "leagues/baseball/day-rates-2027.json" };
    const stale = gwinnettRatesCheck(at, "2026-12-11", "2026-12-17");
    expect(stale!.title).toBe("Gwinnett: the day rates are older than the values");
    expect(stale!.message).toMatch(/^Gwinnett's day rates \(leagues\/baseball\/day-rates-2027.json, made 2026-12-11\) are older than the player values \(2026-12-17\): .* reruns pnpm baseball:rates/);
    expect([gwinnettRatesCheck(at, "2026-12-17", "2026-12-17"), gwinnettRatesCheck(at, undefined, "2026-12-17"), gwinnettRatesCheck(at, "2026-12-11", undefined)]).toEqual([undefined, undefined, undefined]);
  });

  it("read the values' date by the file's shape, and nothing when there is no file", () => {
    const values = { season: 2027, modelDate: "2026-12-17", model: "test", sources: {}, replacement: {}, players: {} };
    expect(gwinnettValuesDate(2027, () => JSON.stringify(values))).toBe("2026-12-17");
    expect(gwinnettValuesDate(2027, () => { throw new Error("ENOENT"); })).toBeUndefined();
    expect(() => gwinnettValuesDate(2027, () => JSON.stringify({ ...values, modelDate: "Dec 17" }))).toThrow(/mlb-values-2027.json is not of its shape: modelDate/);
    // The committed rates name their date, the check's other half.
    expect(gwinnettRates(cfg).madeAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("the in-season blend (studies/PREREG-model-v5.md stage 5)", () => {
  const hittingYtd = JSON.parse(read("fixtures/baseball/mlb/season-stats-2026-hitting.json"));
  const pitchingYtd = JSON.parse(read("fixtures/baseball/mlb/season-stats-2026-pitching.json"));
  const on = { ...cfg, inSeason: { on: true, model: "ros-v1", k: { H: 850, SP: 290, RP: 110 } } };

  it("reads MLB's season stats in the run's MLB connection when on, and nothing more when off", async () => {
    const { db, close, deps } = await setup();
    try {
      const asked: string[][] = [];
      const fetchJsons: GwinnettRunDeps["fetchJsons"] = async (urls) => (asked.push(urls), urls.map((url) => ({ url, json: url.includes("group=hitting") ? hittingYtd : url.includes("group=pitching") ? pitchingYtd : url.includes("/schedule") ? schedule : tx })));
      const r = await runGwinnettLineup(db, { ...deps, config: on, fetchJsons });
      expect(r).toMatchObject({ outcome: "saved" });
      expect(asked[0]!.filter((u) => u.includes("stats=season"))).toEqual([
        "https://statsapi.mlb.com/api/v1/stats?stats=season&group=hitting&sportId=1&season=2027&gameType=R&playerPool=ALL&limit=10000",
        "https://statsapi.mlb.com/api/v1/stats?stats=season&group=pitching&sportId=1&season=2027&gameType=R&playerPool=ALL&limit=10000",
      ]);
    } finally {
      await close();
    }
    const off = await setup();
    try {
      const asked: string[][] = [];
      await runGwinnettLineup(off.db, { ...off.deps, fetchJsons: async (urls) => (asked.push(urls), urls.map((url) => ({ url, json: url.includes("/schedule") ? schedule : tx }))) });
      expect(asked.flat().some((u) => u.includes("stats=season"))).toBe(false);
    } finally {
      await off.close();
    }
  });

  it("a season-stats read that fails keeps the preseason rates, says so, and the lineup still saves", async () => {
    const { db, close, deps } = await setup();
    try {
      const warned: string[] = [];
      const r = await runGwinnettLineup(db, {
        ...deps,
        config: on,
        warn: (m) => void warned.push(m),
        fetchJsons: async (urls) => urls.map((url) => (url.includes("stats=season") ? { url, error: "HTTP 503" } : { url, json: url.includes("/schedule") ? schedule : tx })),
      });
      expect(r).toMatchObject({ outcome: "saved" });
      expect(warned.some((w) => w.startsWith("gwinnett in season: MLB's season stats were not read"))).toBe(true);
    } finally {
      await close();
    }
  });
});
