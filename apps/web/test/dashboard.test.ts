import { describe, expect, it } from "vitest";
import { describeFreshness, executorChip } from "../lib/freshness";
import { actionLabel, ago, pct, periodLabel, platformRefText, signed, statusLabel, when } from "../lib/format";
import { lineupRowToShow, nextOpponents, opponentOf, ordinal, playoffRace, playoffTable, recordText, sortLineup, swingPlayers } from "../lib/nfl";
import { isEmptyEdit, parseSettingsForm } from "../lib/settings-form";
import { buildTodo, exceptionTitle, headline, moveGain, moveTitle, readableNote, waitingByLeague } from "../lib/todo";

const now = new Date("2026-10-23T03:40:00Z"); // Thu Oct 22, 8:40 PM Pacific
const leagues = [{ id: "hypeseason", name: "HypeSeason", platform: "yahoo" }, { id: "hawks", name: "Atlanta Hawks", platform: "fantrax" }];

describe("format", () => {
  it("reads times in Pacific, short within the week", () => {
    expect(when(new Date("2026-10-23T03:33:00Z"), now)).toBe("Thu 8:33 PM");
    expect(when(new Date("2026-10-10T19:00:00Z"), now)).toBe("Oct 10, 12:00 PM");
    expect(when(null, now)).toBe("never");
    expect(ago(new Date("2026-10-23T03:33:00Z"), now)).toBe("7 min ago");
    expect(ago(new Date("2026-10-23T03:39:40Z"), now)).toBe("just now");
    expect(ago(new Date("2026-10-22T20:40:00Z"), now)).toBe("7 h ago");
    expect(ago(new Date("2026-10-23T03:50:00Z"), now)).toBe("in 10 min");
  });
  it("labels periods, moves and statuses in plain words", () => {
    expect(periodLabel("2026-w07")).toBe("Week 7");
    expect(periodLabel("2027-2026-10-23")).toBe("Oct 23");
    expect(actionLabel("add_drop")).toBe("add/drop");
    expect(statusLabel("submitted")).toBe("approved, waiting to run");
    expect(signed(2.26)).toBe("+2.3");
    expect(signed(-0.04)).toBe("-0.0");
    expect(pct(0.0004)).toBe("<1%");
    expect(pct(0.8354)).toBe("84%");
  });
});

describe("a ledger row's platform reference (audit B-39)", () => {
  it("shows the executor's UTC instant in Pacific time and leaves other text alone", () => {
    expect(platformRefText("https://football.fantasysports.yahoo.com/f1/751011/6?week=15 @ 2026-12-14T17:05:12.345Z")).toBe("https://football.fantasysports.yahoo.com/f1/751011/6?week=15 @ Dec 14, 9:05 AM PST");
    // Summer is PDT.
    expect(platformRefText("x @ 2027-07-04T19:30:00.000Z")).toBe("x @ Jul 4, 12:30 PM PDT");
    expect(platformRefText("re-read")).toBe("re-read");
    expect(platformRefText("FODS My Offers, row 12")).toBe("FODS My Offers, row 12");
  });
});

describe("the to-do list", () => {
  const base = { leagueId: "hypeseason", periodKey: "2026-w07", createdAt: new Date("2026-10-22T22:45:00Z"), updatedAt: new Date("2026-10-22T22:45:00Z"), approvalExpiresAt: null };
  const lineup = { ...base, id: "a1", type: "set_lineup", status: "awaiting_approval", explanation: { summary: "Set lineup: Kyren Williams RB→W/R" } };
  const pickup = { ...base, id: "a2", type: "add_drop", status: "alerted", explanation: { summary: "DEF: add Denver Broncos, drop KC D/ST (+2.3)", expected: { gainThisWeek: 2.27 } } };
  const failed = { ...base, id: "a3", type: "set_lineup", status: "failed", updatedAt: new Date("2026-10-23T03:33:17Z"), explanation: null };
  const oldFail = { ...failed, id: "a4", updatedAt: new Date("2026-10-19T03:33:17Z") };
  const waiting = { ...base, id: "a5", type: "set_lineup", status: "submitted", periodKey: "2027-2026-10-23", leagueId: "hawks", explanation: { moves: [{ name: "Trae Young", from: "BN", to: "G" }], expected: 210.4, currentExpected: 198.1 } };
  const expired = { ...base, id: "a6", status: "awaiting_approval", type: "set_lineup", explanation: null, approvalExpiresAt: new Date("2026-10-23T03:00:00Z") };
  const notes = new Map([["a3", { note: 'wanted lineup is not legal for the current roster [{"severity":"error","code":"unknown-player","message":"Player 00-0033110 is not on the roster.","playerId":"00-0033110"},{"severity":"error","code":"unassigned-player","message":"Player DEF:DEN has no slot.","playerId":"DEF:DEN"}]', at: now }]]);

  it("puts exceptions first, then approvals and by-hand moves; waiting and recent failures go below", () => {
    const t = buildTodo({ leagues, actions: [lineup, pickup, failed, oldFail, waiting, expired], notes, exceptions: [{ id: "x1", leagueId: "hawks", kind: "login-required", message: "Fantrax: cookie needed", createdAt: new Date("2026-10-23T16:00:00Z") }], now });
    expect(t.needsYou.map((i) => [i.kind, i.leagueId])).toEqual([["exception", "hawks"], ["approve", "hypeseason"], ["by-hand", "hypeseason"]]);
    expect(t.needsYou[0]).toMatchObject({ title: "Sign in again: the session ran out", detail: "Fantrax: cookie needed", href: "/exceptions", context: "Atlanta Hawks · blocked" });
    expect(t.needsYou[1]).toMatchObject({ context: "HypeSeason · Week 7 · lineup", title: "Set lineup: Kyren Williams RB→W/R", href: "/l/hypeseason/activity/a1", actionId: "a1", status: "awaiting_approval" });
    expect(t.needsYou[2]!.detail).toMatch(/^\+2\.3 pts this week · Make it on the platform yourself, then tap Done here/);
    expect(t.fyi.map((i) => [i.kind, i.key])).toEqual([["failed", "a:a3"], ["waiting", "a:a5"]]);
    expect(t.fyi[0]!.detail).toBe("wanted lineup is not legal for the current roster: Player 00-0033110 is not on the roster. Player DEF:DEN has no slot.");
    expect(t.fyi[1]).toMatchObject({ title: "Lineup: Trae Young BN→G", context: "Atlanta Hawks · Oct 23 · lineup" });
    expect(moveGain(waiting)).toBe("+12.3 pts projected");
  });

  it("puts a Hawks move's tank cost first, and leaves out a cost that is about the same (the tank tracker)", () => {
    expect(moveGain({ explanation: { summary: "Pitch", tank: { hurts: true, line: "Hurts the tank: +1.3 wins, bottom 3 98% → 90%." } } })).toBe("Hurts the tank: +1.3 wins, bottom 3 98% → 90%.");
    expect(moveGain({ explanation: { expected: 30, currentExpected: 28, tank: { hurts: false, line: "Helps the tank: -0.6 wins, bottom 3 95% → 97%." } } })).toBe("Helps the tank: -0.6 wins, bottom 3 95% → 97%. · +2.0 pts projected");
    expect(moveGain({ explanation: { summary: "Offer", tank: { hurts: false, line: "Tank: about the same (+0.1 wins, bottom 3 98%)." } } })).toBeUndefined();
  });

  it("a move waiting for Approve whose type left the ladder is a by-hand item; an approved one waiting to run can be cancelled (audit BUG-012, BUG-014)", () => {
    const reply = { ...base, id: "a7", type: "trade_respond", status: "awaiting_approval", explanation: { summary: "Reject Team 4's offer" } };
    const canRun = (_league: string, type: string) => type === "set_lineup";
    const t = buildTodo({ leagues, actions: [lineup, reply, waiting], notes: new Map(), exceptions: [], canRun, now });
    expect(t.needsYou.map((i) => [i.actionId, i.kind, i.executable])).toEqual([["a1", "approve", true], ["a7", "by-hand", false]]);
    expect(t.needsYou[1]!.detail).toMatch(/off the ladder now: make it on the platform yourself, then tap Done/);
    expect(t.fyi[0]).toMatchObject({ actionId: "a5", kind: "waiting", status: "submitted", detail: expect.stringMatching(/Cancel withdraws it/) });
  });

  it("names a move without an explanation by its type and week, and says how much needs you", () => {
    expect(moveTitle({ type: "waiver_claim", periodKey: "2026-w08", explanation: null })).toBe("Waiver claim for Week 8");
    expect([0, 1, 3].map(headline)).toEqual(["Nothing needs you", "1 thing needs you", "3 things need you"]);
    expect(readableNote("held: page unavailable")).toBe("held: page unavailable");
    expect(readableNote("x".repeat(300), 20)).toHaveLength(20);
    expect(readableNote("bad [{not json")).toBe("bad [{not json");
  });

  it("names the FODS read failing (the worker's non-blocking exception, audit BUG-177)", () => {
    expect(exceptionTitle("fods-read-failed")).toBe("The FODS salary read is failing");
  });

  it("counts an exception with no league on every league's card, as the headline does (audit BUG-231)", () => {
    const items = [{ leagueId: "hawks" }, { leagueId: null }, { leagueId: "hawks" }, { leagueId: "hypeseason" }];
    expect(waitingByLeague(items, ["hypeseason", "hawks"])).toEqual(new Map([["hypeseason", 2], ["hawks", 3]]));
    expect(waitingByLeague([{ leagueId: null }], ["hypeseason", "hawks"])).toEqual(new Map([["hypeseason", 1], ["hawks", 1]]));
    expect(waitingByLeague([], ["hawks"])).toEqual(new Map([["hawks", 0]]));
  });
});

describe("the freshness strip", () => {
  it("says whether the PC loop is running from its last pass", () => {
    const lease = (lastPassAt: Date | null, expiresAt = new Date(0)) => ({ leagueId: "hypeseason", holder: "pc:DESKTOP-L652VNE:37156", expiresAt, lastPassAt });
    expect(executorChip("hypeseason", lease(new Date("2026-10-23T03:37:00Z")), now)).toMatchObject({ tone: "ok", text: "Your PC online · pass 3 min ago" });
    expect(executorChip("hypeseason", lease(new Date("2026-10-23T02:40:00Z")), now)).toMatchObject({ tone: "warn", text: "Your PC last seen 1 h ago" });
    expect(executorChip("hypeseason", lease(new Date("2026-10-22T03:40:00Z")), now)).toMatchObject({ tone: "bad", text: "Your PC last seen 24 h ago" });
    expect(executorChip("hypeseason", lease(null), now)).toMatchObject({ tone: "none", text: "Last executor: your PC" });
    expect(executorChip("hypeseason", lease(null, new Date("2026-10-23T03:50:00Z")), now)).toMatchObject({ tone: "ok", text: "Your PC is working now" });
    expect(executorChip("hypeseason", undefined, now).tone).toBe("warn");
  });
  it("shows each league's data age and the cloud browser only when it exists", () => {
    const chips = describeFreshness({ leagues, rosterReads: new Map([["hypeseason", new Date("2026-10-23T03:33:00Z")]]), plans: new Map([["hypeseason", new Date("2026-10-22T22:45:00Z")]]), leases: [], now });
    expect(chips.map((c) => [c.key, c.tone, c.text])).toEqual([
      ["exec:hypeseason", "warn", "No executor has run yet"],
      ["read:hypeseason", "ok", "HypeSeason rosters Thu 8:33 PM"],
      ["plan:hypeseason", "ok", "HypeSeason plan Thu 3:45 PM"],
      ["plan:hawks", "warn", "Atlanta Hawks: no plan yet"],
    ]);
    // An 8-day-old read is red with its age in the text; so is a plan 9 days old (audit BUG-083).
    const stale = describeFreshness({ leagues, rosterReads: new Map([["hypeseason", new Date(now.getTime() - 8 * 86_400_000)]]), plans: new Map([["hypeseason", new Date(now.getTime() - 9 * 86_400_000)]]), leases: [], now });
    expect(stale.find((c) => c.key === "read:hypeseason")).toMatchObject({ tone: "bad", text: expect.stringMatching(/\(8 days ago\)$/), title: expect.stringMatching(/plans hold until Yahoo is read again/) });
    expect(stale.find((c) => c.key === "plan:hypeseason")).toMatchObject({ tone: "bad", text: expect.stringMatching(/\(9 days ago\)$/) });
    const day2 = describeFreshness({ leagues, rosterReads: new Map([["hypeseason", new Date(now.getTime() - 30 * 3_600_000)]]), plans: new Map(), leases: [], now });
    expect(day2.find((c) => c.key === "read:hypeseason")!.tone).toBe("warn");
    const withCloud = describeFreshness({ leagues: [], rosterReads: new Map(), plans: new Map(), leases: [], cloud: { lastCheck: "login-page", lastCheckedAt: now }, now });
    expect(withCloud).toEqual([expect.objectContaining({ key: "cloud", tone: "bad", text: "Cloud browser: Yahoo asked the cloud to sign in; cloud passes have stopped" })]);
  });
  it("a league paused as a whole shows one grey chip in place of its red ones all offseason (audit BUG-033)", () => {
    const feb = new Date("2027-02-10T18:00:00Z");
    const old = new Date("2026-12-27T18:00:00Z");
    const lease = { leagueId: "hypeseason", holder: "pc:desk", expiresAt: old, lastPassAt: old };
    const chips = describeFreshness({ leagues, rosterReads: new Map([["hypeseason", old]]), plans: new Map([["hypeseason", old], ["hawks", feb]]), leases: [lease], paused: new Map([["hypeseason", new Date("2026-12-27T18:51:00Z")]]), now: feb });
    expect(chips.map((c) => [c.key, c.tone, c.text])).toEqual([
      ["paused:hypeseason", "none", "HypeSeason paused since Dec 27"],
      ["plan:hawks", "ok", expect.stringMatching(/^Atlanta Hawks plan /)],
    ]);
    // Unpaused, the same rows are red again.
    const red = describeFreshness({ leagues, rosterReads: new Map([["hypeseason", old]]), plans: new Map([["hypeseason", old]]), leases: [lease], now: feb });
    expect(red.filter((c) => c.leagueId === "hypeseason").map((c) => c.tone)).toEqual(["bad", "bad", "bad"]);
  });
});

describe("a baseball league's chips (audit B-33)", () => {
  const now = new Date("2026-12-17T18:00:00Z");
  const gwinnett = [{ id: "gwinnett", name: "Gwinnett Stripers", platform: "fods", sport: "mlb" }];
  const run = (desk?: Date, lineup?: Date) => describeFreshness({ leagues: gwinnett, rosterReads: new Map(), plans: new Map(), deskReads: new Map(desk ? [["gwinnett", desk]] : []), lineupRuns: new Map(lineup ? [["gwinnett", lineup]] : []), leases: [], now });
  it("never says \"no plan yet\": no chip with nothing on record, the desk read when there is one", () => {
    expect(run()).toEqual([]);
    const fresh = run(new Date("2026-12-17T16:20:00Z"));
    expect(fresh.map((c) => [c.key, c.tone, c.text])).toEqual([["desk:gwinnett", "ok", "Gwinnett Stripers desk read Thu 8:20 AM"]]);
    expect(fresh[0]!.title).toBeUndefined();
    const stale = run(new Date(now.getTime() - 3 * 86_400_000));
    expect(stale[0]).toMatchObject({ tone: "warn", text: expect.stringMatching(/\(3 days ago\)$/), title: expect.stringMatching(/has not for over a day/) });
  });
  it("adds the lineup run in season only: one from months ago shows no chip", () => {
    const desk = new Date("2026-12-17T16:20:00Z");
    expect(run(desk, new Date(now.getTime() - 80 * 86_400_000)).map((c) => c.key)).toEqual(["desk:gwinnett"]);
    expect(run(desk, new Date(now.getTime() - 2 * 3_600_000)).map((c) => [c.key, c.tone])).toEqual([["desk:gwinnett", "ok"], ["lineup:gwinnett", "ok"]]);
    expect(run(desk, new Date(now.getTime() - 3 * 86_400_000)).find((c) => c.key === "lineup:gwinnett")!.tone).toBe("warn");
  });
});

describe("NFL plan helpers", () => {
  const registry = { myTeam: 6, schedule: { 7: [[6, 2], [1, 3]] as Array<[number, number]>, 8: [[4, 6]] as Array<[number, number]>, 9: [[1, 2]] as Array<[number, number]>, 10: [[6, 9]] as Array<[number, number]> } };
  it("finds my opponents from the registry schedule", () => {
    expect(opponentOf(registry, 7)).toBe(2);
    expect(opponentOf(registry, 8)).toBe(4);
    expect(opponentOf(registry, 9)).toBeUndefined();
    expect(opponentOf(undefined, 7)).toBeUndefined();
    expect(nextOpponents(registry, 7)).toEqual([{ week: 8, team: 4 }, { week: 10, team: 9 }]);
  });
  it("orders the lineup by slot and finds the swing players", () => {
    const f = (name: string, expected: number, sd: number, pPlay = 1) => ({ name, position: "X", expected, rank: 1, status: "", onBye: false, locked: false, meanIfPlays: expected, sdIfPlays: sd, pPlay });
    const plan = { lineup: [{ slot: "BN", playerId: "b" }, { slot: "K", playerId: "k" }, { slot: "QB", playerId: "q" }, { slot: "BN", playerId: "b2" }, { slot: "RB", playerId: "r" }], forecasts: { b: f("Bench", 3, 9), b2: f("Bench2", 5, 1), k: f("Kicker", 8, 4), q: f("QB", 18, 9.4), r: f("RB", 11, 6.5, 0.5) } };
    expect(sortLineup(plan).map((x) => x.playerId)).toEqual(["q", "r", "k", "b2", "b"]);
    expect(swingPlayers(plan, 2).map((s) => s.name)).toEqual(["QB", "Kicker"]);
  });
  it("ranks the playoff table and words records and places", () => {
    const team = (t: number, playoff: number) => ({ team: t, playoff, expectedWins: 5, weeklyMean: 90, record: { wins: 0, losses: 0, ties: 0 } });
    expect(playoffTable({ weeks: [], spots: 6, mine: { playoff: 0.8, expectedWins: 5 }, teams: [team(1, 0.4), team(6, 0.8), team(3, 0.9)], notes: [] }, 6)).toMatchObject({ myRank: 2 });
    expect(recordText({ wins: 0, losses: 0, ties: 0 })).toBeUndefined();
    expect(recordText({ wins: 4, losses: 1, ties: 1 })).toBe("4-1-1");
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd"]);
  });
  it("the race's top eight always carries my row (audit BUG-231)", () => {
    const team = (t: number, playoff: number) => ({ team: t, playoff, expectedWins: 5, weeklyMean: 90, record: { wins: 0, losses: 0, ties: 0 } });
    const odds = { weeks: [], spots: 6, mine: { playoff: 0.05, expectedWins: 3 }, teams: Array.from({ length: 12 }, (_, k) => team(k + 1, 1 - k / 12)), notes: [] };
    // Team 11 is 11th by odds: the top eight, then my row after a gap.
    const race = playoffRace(odds, 11);
    expect(race.map((r) => [r.team, r.gapBefore])).toEqual([[1, false], [2, false], [3, false], [4, false], [5, false], [6, false], [7, false], [8, false], [11, true]]);
    expect(playoffRace(odds, 3).map((r) => r.team)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(playoffRace(odds, null)).toHaveLength(8);
  });
  it("the lineup line shows an open lineup first, then the newest saved one, then the newest ended one (audit BUG-231)", () => {
    const row = (status: string, at: string) => ({ status, updatedAt: new Date(at) });
    const saved = row("confirmed", "2026-11-22T17:00:00Z");
    const skipped = row("cancelled", "2026-11-22T19:00:00Z");
    const expired = row("expired", "2026-11-22T20:00:00Z");
    // A later proposal skipped or expired no longer reads "Lineup cancelled" over the save.
    expect(lineupRowToShow([expired, skipped, saved])).toBe(saved);
    const waitingNow = row("awaiting_approval", "2026-11-22T16:00:00Z");
    expect(lineupRowToShow([expired, saved, waitingNow])).toBe(waitingNow);
    const byHand = row("reported_done", "2026-11-22T18:00:00Z");
    expect(lineupRowToShow([saved, byHand, expired])).toBe(byHand);
    expect(lineupRowToShow([skipped, expired])).toBe(expired);
    expect(lineupRowToShow([])).toBeUndefined();
  });
});

describe("the Settings form", () => {
  const form = (fields: Record<string, string>) => ({ get: (k: string) => fields[k] ?? null });
  const current = { name: "HypeSeason", teamNames: { 1: "Pocket Rockets", 6: "HypeSeason" }, waiverAlert: { day: "Tue", time: "18:00" } };
  it("sends only what changed", () => {
    expect(isEmptyEdit(parseSettingsForm(form({ name: "HypeSeason", "team-1": "Pocket Rockets", "team-6": "HypeSeason", "waiver-day": "Tue", "waiver-time": "18:00" }), current, { waivers: true }))).toBe(true);
    expect(parseSettingsForm(form({ name: " Hype ", "team-1": "Rockets", "team-6": "HypeSeason", "waiver-day": "Wed", "waiver-time": "19:30" }), current, { waivers: true })).toEqual({ name: "Hype", teamNames: { 1: "Rockets" }, waiverAlert: { day: "Wed", time: "19:30" } });
  });
  it("removes the waiver alert only when one is set, and ignores it for a league without one", () => {
    expect(parseSettingsForm(form({ "waiver-off": "on", "waiver-day": "Tue", "waiver-time": "18:00" }), current, { waivers: true })).toEqual({ waiverAlert: null });
    expect(parseSettingsForm(form({ "waiver-off": "on" }), { ...current, waiverAlert: undefined }, { waivers: true })).toEqual({});
    expect(parseSettingsForm(form({ "waiver-day": "Wed", "waiver-time": "19:30" }), current, { waivers: false })).toEqual({});
  });
});
