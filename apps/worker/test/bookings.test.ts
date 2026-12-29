import { describe, expect, it } from "vitest";
import type { Game } from "@fa/ingest";
import { cloudReadBookings, dailyBookings, fantasySeasonOver, lastFantasyWeek, latePlanStart, hawksEarlyBooking, hawksMissedPlanTimes, hawksPlanBookings, hawksPreTipBooking, lockCheckBookings, noGameAheadError, notifyReleaseBooking, pausedSeasonReminder, baseballReportBooking, weeklyReportBooking } from "../src/lib/bookings";

const tz = "America/Los_Angeles";
const game = (week: number, away: string, home: string, kickoff: string, gameType = "REG"): Game => ({
  gameId: `2026_${String(week).padStart(2, "0")}_${away}_${home}`, season: 2026, week, gameType, gameday: kickoff.slice(0, 10), gametime: "", kickoff: new Date(kickoff), home: home as never, away: away as never,
});
// Week 6, 2026: TNF Thu Oct 15 17:15 PT, Sunday Oct 18 10:00 / 13:25 / 17:20 PT, MNF Mon Oct 19 17:15 PT; week 7 starts Thu Oct 22.
const games: Game[] = [
  game(5, "KC", "JAX", "2026-10-13T00:15:00Z"),
  game(6, "BUF", "LA", "2026-10-16T00:15:00Z"),
  game(6, "DET", "KC", "2026-10-18T17:00:00Z"), game(6, "NYJ", "MIA", "2026-10-18T17:00:00Z"),
  game(6, "SEA", "ARI", "2026-10-18T20:25:00Z"),
  game(6, "GB", "DAL", "2026-10-19T00:20:00Z"),
  game(6, "HOU", "SF", "2026-10-20T00:15:00Z"),
  game(7, "PIT", "CIN", "2026-10-23T00:15:00Z"),
  game(6, "PHI", "NYG", "2026-10-18T17:00:00Z", "POST"), // not a regular-season game: ignored
];
const league = { id: "hypeseason", waivers: { alert: { day: "Tue" as const, time: "18:00" } } };
const at = (b: { at: Date }) => b.at.toISOString();

describe("latePlanStart (audit R-13)", () => {
  const now = new Date("2026-10-18T11:10:00Z"); // 4:10 AM PDT, a London game at 6:30 AM
  const kickoff = new Date("2026-10-18T13:30:00Z");
  it("gives a late plan run four minutes for the read started with it", () => {
    expect(latePlanStart({ dueAt: new Date("2026-10-18T12:00:00Z"), lockSlot: { kickoff, games: "A@B" } }, now)).toEqual(new Date("2026-10-18T11:14:00Z"));
  });
  it("never pushes it within 20 minutes of the kickoff, and leaves a run that is not late alone", () => {
    const close = new Date("2026-10-18T13:08:00Z");
    expect(latePlanStart({ dueAt: new Date("2026-10-18T12:00:00Z"), lockSlot: { kickoff, games: "A@B" } }, close)).toEqual(new Date("2026-10-18T13:10:00Z"));
    expect(latePlanStart({ dueAt: new Date("2026-10-18T12:00:00Z"), lockSlot: { kickoff, games: "A@B" } }, new Date("2026-10-18T13:09:30Z"))).toBeUndefined();
    expect(latePlanStart({ lockSlot: { kickoff, games: "A@B" } }, now)).toBeUndefined();
  });
});

describe("after the fantasy season (audit R-20)", () => {
  // Week 17 ends Mon Jan 4 2027; week 18 is Sun Jan 10.
  const late = [game(17, "A", "B", "2027-01-03T18:00:00Z"), game(17, "C", "D", "2027-01-05T01:15:00Z"), game(18, "E", "F", "2027-01-10T18:00:00Z")];
  it("books nothing once the NFL week is past the league's last playoff week, and everything until then", () => {
    const lastWeek = lastFantasyWeek({ playoffs: { weeks: [15, 16, 17] } });
    expect(lastWeek).toBe(17);
    const sunday = new Date("2027-01-03T12:00:00Z"); // Sun Jan 3, 4 AM PST: week 17, the title game
    expect(fantasySeasonOver(late, sunday, lastWeek)).toBe(false);
    expect(dailyBookings({ games: late, now: sunday, league, tz, lastWeek }).map((x) => x.reason)).toEqual(["Sunday 8:30 plan"]);
    const tuesday = new Date("2027-01-05T12:00:00Z"); // Tue Jan 5: the NFL's week 18
    expect(fantasySeasonOver(late, tuesday, lastWeek)).toBe(true);
    expect(dailyBookings({ games: late, now: tuesday, league, tz, lastWeek })).toEqual([]);
    // A ruleset with no playoff weeks keeps booking as before.
    expect(lastFantasyWeek({})).toBeUndefined();
    expect(fantasySeasonOver(late, tuesday, undefined)).toBe(false);
    expect(dailyBookings({ games: late, now: tuesday, league, tz }).map((x) => x.reason)).toEqual(["Waiver run"]);
  });
});

describe("dailyBookings", () => {
  it("on a Thursday 4 AM run books the morning plan and the T-90 for the night's kickoff (audit O-01)", () => {
    const now = new Date("2026-10-15T11:00:00Z"); // Thu Oct 15, 04:00 PDT
    const b = dailyBookings({ games, now, league, tz });
    expect(b.map((x) => [x.reason, at(x), x.week])).toEqual([["Game day 8:30 plan", "2026-10-15T15:30:00.000Z", 6], ["T-90 BUF@LA", "2026-10-15T22:45:00.000Z", 6]]);
    expect(b[0]!.idempotencyKey).toBe("hypeseason|6|Game day plan|2026-10-15T15:30:00.000Z");
    expect(b[0]!.lockSlot).toBeUndefined(); // the T-90 keeps the slot's lock checks
    expect(b[1]!.idempotencyKey).toBe("hypeseason|6|T-90|2026-10-15T22:45:00.000Z");
    expect(b[1]!.focus).toBeUndefined();
    // Not once 8:30 has passed, and not when none of my players is in the day's games (the T-90 still runs: BUG-225).
    expect(dailyBookings({ games, now: new Date("2026-10-15T16:00:00Z"), league, tz }).map((x) => x.reason)).toEqual(["T-90 BUF@LA"]);
    expect(dailyBookings({ games, now, league, tz, myNflTeams: new Set(["KC"]) }).map((x) => x.reason)).toEqual(["T-90 BUF@LA"]);
  });
  it("an early kickoff on a day that is not a Sunday gets its plan the evening before (Christmas Day, audit O-01)", () => {
    // Fri Dec 25 2026, 10:00 AM PST: its T-90 is 8:30 AM, so the morning plan would be the T-90 itself.
    const xmas = [game(16, "A", "B", "2026-12-25T01:15:00Z"), game(16, "C", "D", "2026-12-25T18:00:00Z"), game(16, "E", "F", "2026-12-25T21:30:00Z")];
    const thu = dailyBookings({ games: xmas, now: new Date("2026-12-24T12:00:00Z"), league: { id: "x" }, tz, myNflTeams: new Set(["D"]) }); // Thu Dec 24, 04:00 PST
    expect(thu.map((x) => [x.reason, at(x)])).toEqual([["T-90 A@B", "2026-12-24T23:45:00.000Z"], ["Evening-before plan (early kickoff tomorrow)", "2026-12-25T02:00:00.000Z"]]);
    // Christmas morning itself: the T-90s only (8:30 is the first one).
    const fri = dailyBookings({ games: xmas, now: new Date("2026-12-25T12:00:00Z"), league: { id: "x" }, tz, myNflTeams: new Set(["D"]) });
    expect(fri.map((x) => x.reason)).toEqual(["T-90 C@D"]);
    // A re-run of the planner that evening books the same key; none for a Sunday's early slot (it has the 8:30 plan).
    expect(dailyBookings({ games: xmas, now: new Date("2026-12-24T20:00:00Z"), league: { id: "x" }, tz, myNflTeams: new Set(["D"]) }).find((x) => x.reason.startsWith("Evening"))!.idempotencyKey).toBe(thu[1]!.idempotencyKey);
    expect(dailyBookings({ games, now: new Date("2026-10-17T11:00:00Z"), league, tz }).map((x) => x.reason)).toEqual([]);
  });
  it("on Sunday books the 8:30 plan and one T-90 per later kickoff slot, naming every game in the slot", () => {
    const now = new Date("2026-10-18T11:00:00Z"); // Sun Oct 18, 04:00 PDT
    const b = dailyBookings({ games, now, league, tz });
    // The 10:00 slot's T-90 falls on the 8:30 plan itself: one run, not two at the same instant (audit BUG-057); it
    // carries the slot, so its lock check is still booked.
    expect(b.map((x) => [x.reason, at(x)])).toEqual([
      ["Sunday 8:30 plan", "2026-10-18T15:30:00.000Z"],
      ["T-90 SEA@ARI", "2026-10-18T18:55:00.000Z"],
      ["T-90 GB@DAL", "2026-10-18T22:50:00.000Z"],
    ]);
    expect(b[0]!.lockSlot).toEqual({ kickoff: new Date("2026-10-18T17:00:00Z"), games: "DET@KC NYJ@MIA" });
    expect(b[0]!.idempotencyKey).toBe("hypeseason|6|Sunday 8:30 plan|2026-10-18T15:30:00.000Z");
    expect(new Set(b.map((x) => x.idempotencyKey)).size).toBe(b.length);
    expect(lockCheckBookings(b, now, "hypeseason").map((c) => [c.slot, c.at.toISOString(), c.idempotencyKey])).toEqual([
      ["DET@KC NYJ@MIA", "2026-10-18T16:30:00.000Z", "hypeseason|6|lock-check|2026-10-18T17:00:00.000Z"],
      ["SEA@ARI", "2026-10-18T19:55:00.000Z", "hypeseason|6|lock-check|2026-10-18T20:25:00.000Z"],
      ["GB@DAL", "2026-10-18T23:50:00.000Z", "hypeseason|6|lock-check|2026-10-19T00:20:00.000Z"],
    ]);
  });
  it("a T-90 whose time has passed runs at once while its kickoff is ahead, keyed on when it was due; its lock check too while ahead", () => {
    // A London game at 6:30 AM PT: T-90 at 5:00; the 4 AM planner fired late, at 5:10 (audit BUG-058).
    const london = [game(8, "JAX", "NYJ", "2026-11-01T14:30:00Z"), game(8, "CAR", "GB", "2026-11-01T18:00:00Z")];
    const now = new Date("2026-11-01T13:10:00Z"); // Sun Nov 1, 05:10 PST
    const b = dailyBookings({ games: london, now, league: { id: "hypeseason" }, tz });
    expect(b.map((x) => [x.reason, at(x), x.dueAt?.toISOString()])).toEqual([
      ["T-90 JAX@NYJ", "2026-11-01T13:10:00.000Z", "2026-11-01T13:00:00.000Z"],
      ["Sunday 8:30 plan", "2026-11-01T16:30:00.000Z", undefined],
    ]);
    expect(b[0]!.idempotencyKey).toBe("hypeseason|8|T-90|2026-11-01T13:00:00.000Z");
    // A re-run of the planner minutes later books the same key (Trigger.dev dedupes it), and the cloud read keeps its key.
    const again = dailyBookings({ games: london, now: new Date("2026-11-01T13:20:00Z"), league: { id: "hypeseason" }, tz });
    expect(again[0]!.idempotencyKey).toBe(b[0]!.idempotencyKey);
    expect(cloudReadBookings(again, new Date("2026-11-01T13:20:00Z"), "hypeseason")[0]!.idempotencyKey).toBe(cloudReadBookings(b, now, "hypeseason")[0]!.idempotencyKey);
    // The lock check (6:00 AM) is still ahead: booked; at 6:05 it is past, the T-90 still runs at once.
    expect(lockCheckBookings(b, now, "hypeseason").map((c) => [c.slot, c.at.toISOString()])).toEqual([
      ["JAX@NYJ", "2026-11-01T14:00:00.000Z"],
      ["CAR@GB", "2026-11-01T17:30:00.000Z"],
    ]);
    const late = new Date("2026-11-01T14:05:00Z");
    const b2 = dailyBookings({ games: london, now: late, league: { id: "hypeseason" }, tz });
    expect(b2.map((x) => [x.reason, at(x)])).toEqual([["T-90 JAX@NYJ", "2026-11-01T14:05:00.000Z"], ["Sunday 8:30 plan", "2026-11-01T16:30:00.000Z"]]);
    expect(lockCheckBookings(b2, late, "hypeseason").map((c) => c.slot)).toEqual(["CAR@GB"]);
    // Once the kickoff itself has passed, nothing is booked for it.
    expect(dailyBookings({ games: london, now: new Date("2026-11-01T14:31:00Z"), league: { id: "hypeseason" }, tz }).map((x) => x.reason)).toEqual(["Sunday 8:30 plan"]);
  });
  it("after Sunday's early games have kicked off, the week is still 6 and only the later slots are booked", () => {
    const now = new Date("2026-10-18T17:30:00Z"); // Sun 10:30 PDT, early games under way
    const b = dailyBookings({ games, now, league, tz });
    expect(b.map((x) => x.reason)).toEqual(["T-90 SEA@ARI", "T-90 GB@DAL"]);
    expect(b.every((x) => x.week === 6)).toBe(true);
  });
  it("on Monday books T-90 for the night game; the window stops short of the waiver evening", () => {
    const now = new Date("2026-10-19T11:00:00Z"); // Mon Oct 19, 04:00 PDT
    const b = dailyBookings({ games, now, league, tz });
    expect(b.map((x) => [x.reason, at(x)])).toEqual([["Game day 8:30 plan", "2026-10-19T15:30:00.000Z"], ["T-90 HOU@SF", "2026-10-19T22:45:00.000Z"]]);
  });
  it("on Tuesday the week has rolled to 7, no kickoff is near, and the waiver run is booked for 18:00 local", () => {
    const now = new Date("2026-10-20T11:00:00Z"); // Tue Oct 20, 04:00 PDT
    const b = dailyBookings({ games, now, league, tz });
    expect(b).toEqual([expect.objectContaining({ reason: "Waiver run", focus: "waivers", week: 7, idempotencyKey: "hypeseason|7|Waiver run|2026-10-21T01:00:00.000Z" })]);
    expect(at(b[0]!)).toBe("2026-10-21T01:00:00.000Z");
    expect(dailyBookings({ games, now, league: { id: "hypeseason" }, tz })).toEqual([]);
  });
  it("with my rostered players' teams, books only the kickoff slots that involve one of them and names only those games", () => {
    const now = new Date("2026-10-18T11:00:00Z");
    const mine = new Set(["KC", "DAL"]); // DET@KC shares a slot with NYJ@MIA; GB@DAL is the night game; SEA@ARI has nobody of mine
    const b = dailyBookings({ games, now, league, tz, myNflTeams: mine });
    expect(b.map((x) => x.reason)).toEqual(["Sunday 8:30 plan", "T-90 GB@DAL"]);
    expect(b[0]!.lockSlot?.games).toBe("DET@KC");
    // No slot of mine at 10:00: the Sunday plan is booked on its own, with no lock check.
    const none = dailyBookings({ games, now, league: { id: "x" }, tz, myNflTeams: new Set(["CIN"]) });
    expect(none.map((x) => x.reason)).toEqual(["Sunday 8:30 plan"]);
    expect(none[0]!.lockSlot).toBeUndefined();
  });
  it("a day with a single kickoff slot gets its T-90 even when the 4 AM roster has none of my players (audit BUG-225)", () => {
    // Thursday night: a pickup of a BUF or LA player made that morning still gets its late-scratch check, lock checks
    // and cloud read; the slot names every game in it, and its key is the one a roster with a BUF player books.
    const thuNow = new Date("2026-10-15T11:00:00Z");
    const thu = dailyBookings({ games, now: thuNow, league, tz, myNflTeams: new Set(["KC"]) });
    expect(thu.map((x) => [x.reason, at(x), x.lockSlot?.games])).toEqual([["T-90 BUF@LA", "2026-10-15T22:45:00.000Z", "BUF@LA"]]);
    expect(thu[0]!.idempotencyKey).toBe(dailyBookings({ games, now: thuNow, league, tz, myNflTeams: new Set(["BUF"]) }).find((x) => x.reason.startsWith("T-90"))!.idempotencyKey);
    expect(lockCheckBookings(thu, thuNow, "hypeseason").map((c) => c.slot)).toEqual(["BUF@LA"]);
    expect(cloudReadBookings(thu, thuNow, "hypeseason")).toHaveLength(1);
    // Monday night likewise.
    expect(dailyBookings({ games, now: new Date("2026-10-19T11:00:00Z"), league, tz, myNflTeams: new Set(["KC"]) }).map((x) => x.reason)).toEqual(["T-90 HOU@SF"]);
    // A day with two kickoff slots (a December Saturday, or Sunday above) keeps the roster filter.
    const sat = [game(15, "A", "B", "2026-12-19T18:00:00Z"), game(15, "C", "D", "2026-12-19T21:30:00Z")];
    expect(dailyBookings({ games: sat, now: new Date("2026-12-19T12:00:00Z"), league: { id: "x" }, tz, myNflTeams: new Set(["KC"]) })).toEqual([]);
    expect(dailyBookings({ games: sat, now: new Date("2026-12-19T12:00:00Z"), league: { id: "x" }, tz, myNflTeams: new Set(["D"]) }).map((x) => x.reason)).toEqual(["Game day 8:30 plan", "T-90 C@D"]);
    // Once the day's only game has kicked off, nothing (its slot is still counted as that day's one slot).
    expect(dailyBookings({ games, now: new Date("2026-10-16T00:20:00Z"), league, tz, myNflTeams: new Set(["KC"]) }).map((x) => x.reason)).toEqual([]);
  });
  it("keys each run on its own instant: an evening re-run and the next 4 AM run book the same runs once", () => {
    const evening = dailyBookings({ games, now: new Date("2026-10-18T04:00:00Z"), league, tz }); // Sat Oct 17, 21:00 PDT
    const morning = dailyBookings({ games, now: new Date("2026-10-18T11:00:00Z"), league, tz }); // Sun Oct 18, 04:00 PDT
    const shared = morning.filter((m) => evening.some((e) => e.at.getTime() === m.at.getTime() && e.reason === m.reason));
    // The Saturday-evening run books the early slot as the Sunday plan too (decided from the run's own instant), so the
    // two runs share its key and nothing fires twice at 8:30 (audit BUG-057).
    expect(shared.map((x) => x.reason)).toEqual(["Sunday 8:30 plan", "T-90 SEA@ARI", "T-90 GB@DAL"]);
    for (const m of shared) expect(evening.find((e) => e.at.getTime() === m.at.getTime() && e.reason === m.reason)!.idempotencyKey).toBe(m.idempotencyKey);
    expect(cloudReadBookings(evening, new Date("2026-10-18T04:00:00Z"), "hypeseason").map((r) => r.idempotencyKey)).toEqual(
      cloudReadBookings(shared, new Date("2026-10-18T11:00:00Z"), "hypeseason").map((r) => r.idempotencyKey),
    );
    // A slot's game list changing with my rostered teams does not book that slot twice.
    const narrower = dailyBookings({ games, now: new Date("2026-10-18T11:00:00Z"), league, tz, myNflTeams: new Set(["KC"]) });
    expect(narrower.find((x) => x.reason === "T-90 SEA@ARI")).toBeUndefined();
    expect(narrower.find((x) => x.lockSlot?.games === "DET@KC")!.idempotencyKey).toBe(morning.find((x) => x.lockSlot?.games === "DET@KC NYJ@MIA")!.idempotencyKey);
    const night = dailyBookings({ games, now: new Date("2026-10-18T11:00:00Z"), league, tz, myNflTeams: new Set(["GB"]) });
    expect(night.find((x) => x.reason === "T-90 GB@DAL")!.idempotencyKey).toBe(morning.find((x) => x.reason === "T-90 GB@DAL")!.idempotencyKey);
  });
  it("books nothing once the schedule has no game left", () => {
    expect(dailyBookings({ games, now: new Date("2026-10-24T11:00:00Z"), league, tz })).toEqual([]);
  });
  it("is DST-safe: in December the Sunday plan is 08:30 PST", () => {
    const dec = [game(14, "A", "B", "2026-12-13T18:00:00Z")];
    const b = dailyBookings({ games: dec, now: new Date("2026-12-13T12:00:00Z"), league: { id: "x" }, tz });
    expect(b.map((x) => [x.reason, at(x), x.lockSlot?.games])).toEqual([["Sunday 8:30 plan", "2026-12-13T16:30:00.000Z", "A@B"]]);
  });
});

describe("noGameAheadError: a season with no game ahead from August to January is a planner error (audit BUG-226)", () => {
  // The 2026 season: week 1 on Thu Sep 10 2026, week 18 ending Sun Jan 3 2027.
  const season = [game(1, "A", "B", "2026-09-11T00:20:00Z"), game(18, "C", "D", "2027-01-03T21:25:00Z")];
  it("is quiet while a regular-season game is ahead, and in the offseason (February to July)", () => {
    expect(noGameAheadError(season, new Date("2026-11-24T12:00:00Z"), tz, 2026)).toBeUndefined();
    expect(noGameAheadError(season, new Date("2026-08-15T12:00:00Z"), tz, 2026)).toBeUndefined();
    expect(noGameAheadError(season, new Date("2027-02-15T12:00:00Z"), tz, 2026)).toBeUndefined();
    expect(noGameAheadError(season, new Date("2027-07-31T12:00:00Z"), tz, 2026)).toBeUndefined();
    expect(noGameAheadError([], new Date("2027-05-01T12:00:00Z"), tz, 2027)).toBeUndefined();
  });
  it("in January, quiet just after the season's last game; an error when that game is long past (last year's season)", () => {
    expect(noGameAheadError(season, new Date("2027-01-20T12:00:00Z"), tz, 2026)).toBeUndefined();
    const stale = [game(18, "C", "D", "2026-01-04T21:25:00Z")];
    expect(noGameAheadError(stale, new Date("2027-01-02T12:00:00Z"), tz, 2025)).toMatch(/2025 NFL schedule has no regular-season game ahead/);
  });
  it("from August to December: SEASON left at last year's (September 2027) or a schedule without the season", () => {
    const sept = new Date("2027-09-14T11:00:00Z");
    const msg = noGameAheadError(season, sept, tz, 2026)!;
    expect(msg).toMatch(/2026 NFL schedule has no regular-season game ahead.*last one was 2027-01-03/);
    expect(msg).toMatch(/SEASON/);
    expect(dailyBookings({ games: season, now: sept, league, tz })).toEqual([]); // what the planner booked, silently, before
    expect(noGameAheadError([], new Date("2027-08-02T11:00:00Z"), tz, 2027)).toMatch(/2027 NFL schedule has no regular-season game/);
    expect(noGameAheadError([game(1, "A", "B", "2027-09-10T00:20:00Z", "PRE")], new Date("2027-08-02T11:00:00Z"), tz, 2027)).toMatch(/no regular-season game/);
  });
});

describe("cloudReadBookings", () => {
  it("books one cloud read 15 minutes before each plan run, shared by runs at the same moment", () => {
    const now = new Date("2026-10-18T11:00:00Z"); // Sun Oct 18, 04:00 PDT: 8:30 plan + T-90 at 8:30, 11:55, 15:50
    const reads = cloudReadBookings(dailyBookings({ games, now, league, tz }), now, "hypeseason");
    expect(reads.map((r) => [at(r), r.week])).toEqual([
      ["2026-10-18T15:15:00.000Z", 6],
      ["2026-10-18T18:40:00.000Z", 6],
      ["2026-10-18T22:35:00.000Z", 6],
    ]);
    expect(reads[0]!.reason).toMatch(/^Yahoo read before /);
    expect(reads.map((r) => r.idempotencyKey)).toEqual(["hypeseason|yahoo-read|2026-10-18T15:30:00.000Z", "hypeseason|yahoo-read|2026-10-18T18:55:00.000Z", "hypeseason|yahoo-read|2026-10-18T22:50:00.000Z"]);
  });
  it("reads at once when the plan run is less than 15 minutes away", () => {
    const now = new Date("2026-10-18T15:25:00Z");
    const reads = cloudReadBookings([{ at: new Date("2026-10-18T15:30:00Z"), reason: "Sunday 8:30 plan", week: 6, idempotencyKey: "k" }], now, "hypeseason");
    expect(reads.map(at)).toEqual(["2026-10-18T15:25:00.000Z"]);
  });
});

describe("hawksPlanBookings", () => {
  it("books 9:00 and 15:00 Pacific from the 4 AM run, keyed by the instant", () => {
    const b = hawksPlanBookings(new Date("2026-10-23T11:12:58Z"), tz, "hawks"); // Fri Oct 23, 04:12 PDT
    expect(b.map((x) => [x.reason, at(x)])).toEqual([
      ["09:00 plan", "2026-10-23T16:00:00.000Z"],
      ["15:00 plan", "2026-10-23T22:00:00.000Z"],
    ]);
    expect(b[0]!.idempotencyKey).toBe("hawks|plan|2026-10-23T16:00:00.000Z");
  });
  it("skips the times already past (a planner run late in the day)", () => {
    expect(hawksPlanBookings(new Date("2026-10-23T17:00:00Z"), tz, "hawks").map(at)).toEqual(["2026-10-23T22:00:00.000Z"]);
    expect(hawksPlanBookings(new Date("2026-10-23T22:00:00Z"), tz, "hawks")).toEqual([]);
  });
  it("a planner first run after 9:00 with no Hawks plan run today books the 9:00 run at once, under its key (audit BUG-060)", () => {
    const late = new Date("2026-12-29T17:30:00Z"); // Tue Dec 29, 9:30 AM PST
    expect(hawksPlanBookings(late, tz, "hawks", { late: true }).map((x) => [x.reason, at(x), x.idempotencyKey])).toEqual([
      ["09:00 plan", "2026-12-29T17:30:00.000Z", "hawks|plan|2026-12-29T17:00:00.000Z"],
      ["15:00 plan", "2026-12-29T23:00:00.000Z", "hawks|plan|2026-12-29T23:00:00.000Z"],
    ]);
    expect(hawksMissedPlanTimes(late, tz, { late: true })).toEqual([]);
    // A plan already ran today: nothing extra, and the 9:00 run is not "missed".
    expect(hawksPlanBookings(late, tz, "hawks").map((x) => x.reason)).toEqual(["15:00 plan"]);
    // From 14:45 the 15:00 run covers the day; at 15:30 both are past and named.
    expect(hawksPlanBookings(new Date("2026-12-29T22:50:00Z"), tz, "hawks", { late: true }).map((x) => x.reason)).toEqual(["15:00 plan"]);
    expect(hawksMissedPlanTimes(new Date("2026-12-29T22:50:00Z"), tz, { late: true })).toEqual(["09:00 plan"]);
    expect(hawksMissedPlanTimes(new Date("2026-12-29T23:30:00Z"), tz, { late: true })).toEqual(["09:00 plan", "15:00 plan"]);
  });
  it("keeps Pacific wall-clock times across the switch to standard time", () => {
    // Sun Nov 1 2026: PDT ends at 2 AM; 9:00 PST is 17:00 UTC.
    expect(hawksPlanBookings(new Date("2026-11-01T12:30:00Z"), tz, "hawks").map(at)).toEqual(["2026-11-01T17:00:00.000Z", "2026-11-01T23:00:00.000Z"]);
  });
});

describe("hawksPreTipBooking", () => {
  const nine = new Date("2026-10-24T16:00:00Z"); // Sat Oct 24, 09:00 PDT
  it("books 30 minutes before my first tip-off of the day, keyed like the other plan runs", () => {
    const b = hawksPreTipBooking([undefined, new Date("2026-10-25T02:30:00Z"), new Date("2026-10-24T23:00:00Z")], nine, tz, "hawks");
    expect(b).toEqual({ at: new Date("2026-10-24T22:30:00Z"), reason: "15:30 pre-tip plan", idempotencyKey: "hawks|plan|2026-10-24T22:30:00.000Z" });
    // The 15:00 run sees the same first tip-off: the same key, so one run.
    expect(hawksPreTipBooking([new Date("2026-10-24T23:00:00Z"), new Date("2026-10-25T02:30:00Z")], new Date("2026-10-24T22:00:00Z"), tz, "hawks")!.idempotencyKey).toBe(b!.idempotencyKey);
  });
  it("one pre-tip run a day: the 15:00 run on a matinee day books none for a later tip-off (Kyle, Nov 24 2026; audit BUG-224)", () => {
    // Tip-offs at 12:00, 16:00 and 19:00 PT: the 9:00 run books 11:30; the 15:00 run, past the first tip-off, books nothing.
    const tips = [new Date("2026-10-24T19:00:00Z"), new Date("2026-10-24T23:00:00Z"), new Date("2026-10-25T02:00:00Z")];
    expect(hawksPreTipBooking(tips, nine, tz, "hawks")).toEqual({ at: new Date("2026-10-24T18:30:00Z"), reason: "11:30 pre-tip plan", idempotencyKey: "hawks|plan|2026-10-24T18:30:00.000Z" });
    expect(hawksPreTipBooking(tips, new Date("2026-10-24T22:00:00Z"), tz, "hawks")).toBeUndefined();
    // Nor does the 11:30 run itself, nor a 9:00 run whose first tip-off came before it (the 4 AM planner's early run covered it).
    expect(hawksPreTipBooking(tips, new Date("2026-10-24T18:30:00Z"), tz, "hawks")).toBeUndefined();
    expect(hawksPreTipBooking([new Date("2026-10-24T15:00:00Z"), ...tips], nine, tz, "hawks")).toBeUndefined();
  });
  it("an earlier run's booking stands: booked again, never another, so a status change cannot make a second run (audit R-14)", () => {
    // The 9:00 run booked 15:30; at 15:00 the 16:00 starter is ruled out and the first startable tips at 19:00.
    const booked = new Date("2026-10-24T22:30:00Z");
    expect(hawksPreTipBooking([new Date("2026-10-25T02:00:00Z")], new Date("2026-10-24T22:00:00Z"), tz, "hawks", { booked })).toEqual({ at: booked, reason: "15:30 pre-tip plan", idempotencyKey: "hawks|plan|2026-10-24T22:30:00.000Z" });
    // Past (the pre-tip run itself, or later): none.
    expect(hawksPreTipBooking([new Date("2026-10-25T02:00:00Z")], booked, tz, "hawks", { booked })).toBeUndefined();
  });
  it("none without a game ahead, when the instant is past, or within 15 minutes of the 9:00 / 15:00 runs", () => {
    expect(hawksPreTipBooking([], nine, tz, "hawks")).toBeUndefined();
    expect(hawksPreTipBooking([new Date("2026-10-24T16:20:00Z")], nine, tz, "hawks")).toBeUndefined(); // 09:20 tip: 08:50 is past
    expect(hawksPreTipBooking([new Date("2026-10-24T22:30:00Z")], nine, tz, "hawks")).toBeUndefined(); // 15:30 tip: 15:00 runs anyway
    expect(hawksPreTipBooking([new Date("2026-10-24T22:40:00Z")], nine, tz, "hawks")).toBeUndefined(); // 15:10: within 15 min of 15:00
    expect(hawksPreTipBooking([new Date("2026-10-24T20:00:00Z")], nine, tz, "hawks")!.reason).toBe("12:30 pre-tip plan"); // a weekend 13:00 tip
  });
});

describe("notifyReleaseBooking: the quiet hours' end (docs/NOTIFICATIONS-APP.md)", () => {
  it("books 7:00 AM Pacific from the 4 AM planner, keyed by the day; none once 7 AM has passed", () => {
    const fourAm = new Date("2026-11-06T12:00:00Z"); // Fri 4 AM PST
    expect(notifyReleaseBooking(fourAm, "America/Los_Angeles")).toEqual({ at: new Date("2026-11-06T15:00:00Z"), idempotencyKey: "notify-release|2026-11-06" });
    expect(notifyReleaseBooking(new Date("2026-11-06T15:30:00Z"), "America/Los_Angeles")).toBeUndefined();
    // Summer time: 7 AM PDT is 14:00 UTC.
    expect(notifyReleaseBooking(new Date("2026-07-01T11:00:00Z"), "America/Los_Angeles")?.at.toISOString()).toBe("2026-07-01T14:00:00.000Z");
  });
});

describe("hawksEarlyBooking (audit BUG-106)", () => {
  const four = new Date("2027-01-18T12:05:00Z"); // MLK Day, 04:05 PST
  const noonEt = new Date("2027-01-18T17:00:00Z"); // 09:00 PST tip-off
  it("a noon-Eastern tip-off gets a run 30 minutes before it, booked by the 4 AM planner", () => {
    const b = hawksEarlyBooking([new Date("2027-01-19T03:00:00Z"), noonEt, undefined], four, tz, "hawks");
    expect(b).toEqual({ at: new Date("2027-01-18T16:30:00Z"), dueAt: new Date("2027-01-18T16:30:00Z"), reason: "08:30 pre-tip plan (early tip-off)", idempotencyKey: "hawks|plan|2027-01-18T16:30:00.000Z" });
    // The same key the pre-tip run would have: never two runs for one tip-off.
    expect(hawksPreTipBooking([noonEt], four, tz, "hawks")!.idempotencyKey).toBe(b!.idempotencyKey);
  });
  it("none on a day the 9:00 run covers (first tip-off at 9:15 Pacific or later), so no extra Browserless unit", () => {
    expect(hawksEarlyBooking([new Date("2027-01-18T17:15:00Z"), new Date("2027-01-19T00:00:00Z")], four, tz, "hawks")).toBeUndefined();
    expect(hawksEarlyBooking([new Date("2027-01-19T00:00:00Z")], four, tz, "hawks")).toBeUndefined(); // an ordinary 4 PM tip
    expect(hawksEarlyBooking([], four, tz, "hawks")).toBeUndefined();
    expect(hawksEarlyBooking([new Date("2027-01-19T17:00:00Z")], four, tz, "hawks")).toBeUndefined(); // tomorrow's matinee: tomorrow's planner
    expect(hawksEarlyBooking([new Date("2027-01-18T17:10:00Z")], four, tz, "hawks")!.at).toEqual(new Date("2027-01-18T16:40:00Z")); // 9:10: the 9:00 run is too close
  });
  it("a planner that runs late books it at once, under the same key; none once the tip-off is past", () => {
    const late = hawksEarlyBooking([noonEt], new Date("2027-01-18T16:45:00Z"), tz, "hawks")!;
    expect(late.at).toEqual(new Date("2027-01-18T16:45:00Z"));
    expect(late.idempotencyKey).toBe("hawks|plan|2027-01-18T16:30:00.000Z");
    expect(hawksEarlyBooking([noonEt], new Date("2027-01-18T17:01:00Z"), tz, "hawks")).toBeUndefined();
  });
});

describe("weeklyReportBooking: the Sunday GM report (Kyle, Dec 6 2026)", () => {
  it("books 6 PM Pacific on Sundays only, keyed by the day; none once 6 PM has passed", () => {
    const sunday = new Date("2026-12-13T12:00:00Z"); // Sun Dec 13, 4 AM PST
    expect(weeklyReportBooking(sunday, tz)).toEqual({ at: new Date("2026-12-14T02:00:00Z"), reason: "Sunday GM report", idempotencyKey: "weekly-report|2026-12-13" });
    expect(weeklyReportBooking(new Date("2026-12-14T12:00:00Z"), tz)).toBeUndefined(); // Monday
    expect(weeklyReportBooking(new Date("2026-12-14T02:30:00Z"), tz)).toBeUndefined(); // Sunday 6:30 PM
  });
});

describe("baseballReportBooking: the Sunday Gwinnett report (Kyle, Dec 11 2026)", () => {
  it("books the same 6 PM Pacific on Sundays only, with its own key", () => {
    expect(baseballReportBooking(new Date("2026-12-13T12:00:00Z"), tz)).toEqual({ at: new Date("2026-12-14T02:00:00Z"), reason: "Sunday Gwinnett report", idempotencyKey: "baseball-report|2026-12-13" });
    expect(baseballReportBooking(new Date("2026-12-14T12:00:00Z"), tz)).toBeUndefined(); // Monday
    expect(baseballReportBooking(new Date("2026-12-14T02:30:00Z"), tz)).toBeUndefined(); // Sunday 6:30 PM
  });
});

describe("a delayed run's expiry (audit R-21) and a lock check's name (audit R-19)", () => {
  const at = new Date("2026-12-27T17:30:00Z");
  const kickoff = new Date("2026-12-27T18:00:00Z");
  it("runs until its event: a lock check 30 minutes before kickoff may start for 30 minutes", async () => {
    const { ttlUntil } = await import("../src/lib/bookings");
    expect(ttlUntil(at, kickoff, new Date("2026-12-27T12:00:00Z"))).toBe(1800);
    // A run fired late (its time already past) has only what is left until the event.
    expect(ttlUntil(at, kickoff, new Date("2026-12-27T17:45:00Z"))).toBe(900);
  });
  it("no expiry without an event, or with the event under a minute away or past", async () => {
    const { ttlUntil } = await import("../src/lib/bookings");
    expect(ttlUntil(at, undefined, at)).toBeUndefined();
    expect(ttlUntil(at, kickoff, new Date("2026-12-27T17:59:30Z"))).toBeUndefined();
    expect(ttlUntil(at, kickoff, new Date("2026-12-27T18:10:00Z"))).toBeUndefined();
  });
  it("names the two checks as their bookings do", async () => {
    const { lockCheckReason } = await import("../src/lib/bookings");
    expect(lockCheckReason("CAR@GB", false)).toBe("Lock check CAR@GB");
    expect(lockCheckReason("CAR@GB", true)).toBe("Final lock check CAR@GB");
  });
});

describe("pausedSeasonReminder (the offseason switch, Dec 27 2026)", () => {
  const off = { reason: "Offseason: the season is over", createdAt: new Date("2026-12-27T18:51:07Z") };
  it("says nothing before August, then once a season for a pause made before it, keyed on the year", () => {
    expect(pausedSeasonReminder("hypeseason", off, new Date("2027-01-15T12:00:00Z"), tz)).toBeUndefined();
    expect(pausedSeasonReminder("hypeseason", off, new Date("2027-08-01T06:59:00Z"), tz)).toBeUndefined(); // Jul 31, 11:59 PM PDT
    const r = pausedSeasonReminder("hypeseason", off, new Date("2027-08-01T07:00:00Z"), tz)!;
    expect(r.key).toBe("season-paused|2027");
    expect(r.message.title).toBe("hypeseason is still paused");
    expect(r.message.body).toContain("paused since Dec 27, 2026 (Offseason: the season is over)");
    expect(r.message.body).toContain("Unpause it on its settings page");
    expect(pausedSeasonReminder("hypeseason", off, new Date("2027-10-04T19:00:00Z"), tz)!.key).toBe("season-paused|2027");
    // A pause made this season (since Aug 1) is not told: Kyle just made it.
    expect(pausedSeasonReminder("hypeseason", off, new Date("2026-12-28T12:00:00Z"), tz)).toBeUndefined();
    expect(pausedSeasonReminder("hypeseason", { ...off, createdAt: new Date("2027-09-20T12:00:00Z") }, new Date("2027-10-04T19:00:00Z"), tz)).toBeUndefined();
  });
});
