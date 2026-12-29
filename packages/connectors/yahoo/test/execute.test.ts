import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { AUTO_ACTOR, WAIVER_CLAIM_NOTE, periodKey } from "@fa/core";
import { parseScrape, rosterFromScrape, type ScrapeRow } from "@fa/connector-manual";
import { LeaseLostError, acquireLease, actions, exceptions, executorLeases, history, leagues, manualOverrides, pause, recordIntent, recordNote, renewLease, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { EXECUTABLE_TYPES, HOLD_RETRY_MS, NOT_VERIFIED_REASON, NotPostedError, OutOfTimeError, ROSTER_IMPORT_REFUSED, RecordedBrowser, TRADE_SENDING_NOTE, addPlayerUrl, confirmFromReadback, executeSubmitted, importRosters, latestImportStamp, moveSummaries, outcomePushes, playersUrl, teamPageUrl } from "../src/index";
import { renderConfirmPage, renderPlayersPage, renderTeamPage, renderTradeReviewPage, type SyntheticOffer } from "./synthetic";

const root = new URL("../../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const scrape = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
const team6 = scrape.filter((r) => r.team === 6);
const ref = { leagueId: "751011", team: 6 };
const period = { season: 2026, week: 5 };
const url = teamPageUrl(ref, 6, 5);
const current = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: scrape, ruleset, index });
const brissett = current.players.find((p) => p.name === "Jacoby Brissett")!;
const caleb = current.players.find((p) => p.name === "Caleb Williams")!;
const swapped = current.lineup.map((a) => (a.playerId === brissett.id ? { ...a, slot: "BN" } : a.playerId === caleb.id ? { ...a, slot: "QB" } : a));

function withSlots(rows: ScrapeRow[], changes: Record<string, string>): ScrapeRow[] {
  return rows.map((r) => (changes[r.yahooId] ? { ...r, slot: changes[r.yahooId]! } : r));
}

/** Every page counted as verified: the trade and claim paths' own logic is tested on synthetic pages (tests only). */
const everyPage = { kinds: EXECUTABLE_TYPES, pendingClaims: true };

async function league(level: "observe" | "recommend" | "auto") {
  const { db, close } = await openMemoryDb();
  await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { set_lineup: level } } });
  return { db, close };
}

async function submitted(db: Awaited<ReturnType<typeof league>>["db"], type: "set_lineup" | "add_drop" | "move_to_ir", payload: unknown, expires?: Date, explanation?: unknown) {
  const r = await recordIntent(db, { leagueId: "hypeseason", period, type, payload, actor: "planner", approvalExpiresAt: expires, explanation });
  await transition(db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
  return r.action.id;
}

const browserThatSaves = () =>
  new RecordedBrowser({ [url]: renderTeamPage(team6, index) }, (_u, _b, pages) => {
    pages.set(url, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index));
  });

describe("executeSubmitted", () => {
  it("runs an approved lineup, confirms it from the re-read, and is a no-op the second time", async () => {
    const { db, close } = await league("recommend");
    const id = await submitted(db, "set_lineup", { lineup: swapped });
    const browser = browserThatSaves();
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results).toEqual([{ actionId: id, type: "set_lineup", outcome: "confirmed", note: expect.stringMatching(/saved and re-read/) }]);
    const [row] = await db.select().from(actions);
    expect(row).toMatchObject({ status: "confirmed", platformRef: expect.stringContaining(url) });
    expect((await history(db, id)).map((e) => e.toStatus)).toEqual(["proposed", "submitted", "confirmed"]);
    expect(browser.posts).toHaveLength(1);
    const again = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(again.considered).toBe(0);
    expect(browser.posts).toHaveLength(1);
    await close();
  });
  it("marks the move failed when Yahoo does not show it, and raises an unverified-write exception", async () => {
    const { db, close } = await league("recommend");
    const id = await submitted(db, "set_lineup", { lineup: swapped });
    const browser = new RecordedBrowser({ [url]: renderTeamPage(team6, index) }, () => "<html>ok</html>");
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results[0]).toMatchObject({ actionId: id, outcome: "failed" });
    expect((await db.select().from(actions))[0]!.status).toBe("failed");
    expect((await db.select().from(exceptions)).map((e) => e.kind)).toEqual(["unverified-write"]);
    await close();
  });
  it("never touches Yahoo while the league's automation level is observe: the move ends failed with the reason, and the exception only informs (audit BUG-014)", async () => {
    const { db, close } = await league("observe");
    const id = await submitted(db, "set_lineup", { lineup: swapped });
    const browser = browserThatSaves();
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results[0]).toMatchObject({ outcome: "failed", note: expect.stringMatching(/ladder/) });
    expect(browser.posts).toEqual([]);
    expect((await db.select().from(actions))[0]!.status).toBe("failed");
    expect((await history(db, id)).at(-1)).toMatchObject({ toStatus: "failed", note: expect.stringMatching(/^not run: ladder.*nothing was posted$/) });
    expect((await db.select().from(exceptions)).map((e) => [e.kind, e.blocks])).toEqual([["ladder", false]]);
    // Kyle hears it: "an approved move was not made", never "could not be confirmed".
    expect(outcomePushes(report.results, new Map(), "Your PC").map((p) => p.title)).toEqual(["Your PC: an approved move was not made"]);
    // The next pass has nothing left to stop on, and nothing holds the league's other moves.
    const again = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(again.considered).toBe(0);
    await close();
  });
  it("reads the ladder in force: the after-first-save levels apply from the pass after a lineup save is confirmed", async () => {
    const { db, close } = await league("recommend");
    await db.update(leagues).set({ settings: { automation: { set_lineup: "recommend", move_to_ir: "observe" }, automationAfterFirstSave: { set_lineup: "auto", move_to_ir: "recommend" } } });
    const ir = await submitted(db, "move_to_ir", { playerId: "x" });
    const before = await executeSubmitted(db, browserThatSaves(), { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(before.results).toEqual([expect.objectContaining({ actionId: ir, outcome: "failed", note: expect.stringMatching(/ladder/) })]);
    // The first lineup save, run at the stored level (recommend) and confirmed from the re-read: the ladder stop above
    // holds nothing (audit BUG-014).
    const lineup = await submitted(db, "set_lineup", { lineup: swapped });
    const save = await executeSubmitted(db, browserThatSaves(), { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(save.results.find((r) => r.actionId === lineup)).toMatchObject({ outcome: "confirmed" });
    // Now move_to_ir is at recommend: past the ladder, it stops only because Yahoo's IR move is not built.
    const ir2 = await submitted(db, "move_to_ir", { playerId: "x", again: true });
    const after = await executeSubmitted(db, browserThatSaves(), { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(after.results).toEqual([expect.objectContaining({ actionId: ir2, outcome: "failed", note: expect.stringMatching(/not executable/) })]);
    await close();
  });
  it("a newer lineup the planner submitted itself closes the week's older approved lineup unsent", async () => {
    const { db, close } = await league("auto");
    const older = await submitted(db, "set_lineup", { lineup: swapped, reason: "Sunday 8:30 plan" });
    const r = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { lineup: swapped, reason: "T-90" }, actor: "planner" });
    await transition(db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: AUTO_ACTOR });
    const newer = r.action.id;
    const browser = browserThatSaves();
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results).toEqual([
      { actionId: older, type: "set_lineup", outcome: "skipped", note: `superseded by ${newer}` },
      { actionId: newer, type: "set_lineup", outcome: "confirmed", note: expect.stringMatching(/saved and re-read/) },
    ]);
    expect(browser.posts).toHaveLength(1);
    expect((await history(db, older)).at(-1)).toMatchObject({ fromStatus: "submitted", toStatus: "expired", note: expect.stringMatching(/superseded by a newer approved lineup/) });
    await close();
  });
  it("the newest approval wins among lineups Kyle approved himself, whatever order they were planned in (audit BUG-001)", async () => {
    const { db, close } = await league("recommend");
    const planned = async (reason: string) => (await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { lineup: swapped, reason }, actor: "planner" })).action.id;
    const early = await planned("Sunday 8:30 plan");
    const late = await planned("T-90");
    // Kyle approves the later plan first, then the earlier one: the earlier plan is the newest approval.
    await transition(db, { actionId: late, from: "proposed", to: "submitted", actor: "kyle:slack" });
    await new Promise((r) => setTimeout(r, 5));
    await transition(db, { actionId: early, from: "proposed", to: "submitted", actor: "kyle:link" });
    const browser = browserThatSaves();
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results).toEqual([
      { actionId: late, type: "set_lineup", outcome: "skipped", note: `superseded by ${early}` },
      { actionId: early, type: "set_lineup", outcome: "confirmed", note: expect.stringMatching(/saved and re-read/) },
    ]);
    expect(browser.posts).toHaveLength(1);
    await close();
  });
  it("a hold note is not an approval: a held lineup never replaces the newer one approved after it (audit BUG-160)", async () => {
    const { db, close } = await league("recommend");
    const older = await submitted(db, "set_lineup", { lineup: swapped, reason: "Sunday 8:30 plan" });
    // Held once (Yahoo would not show the team page)...
    await recordNote(db, { actionId: older, status: "submitted", actor: "executor:yahoo", note: "held: Yahoo returned 503", data: { held: true } });
    await new Promise((r) => setTimeout(r, 5));
    const newer = await submitted(db, "set_lineup", { lineup: swapped, reason: "T-90" });
    await new Promise((r) => setTimeout(r, 5));
    // ...and held again by a pass that read its queue before Kyle's newer Approve: that note is later than the approval.
    await recordNote(db, { actionId: older, status: "submitted", actor: "executor:yahoo", note: "held: Yahoo returned 503", data: { held: true } });
    const browser = browserThatSaves();
    // Past the older row's retry wait, so it would be tried if it were still the lineup wanted.
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, now: new Date(Date.now() + HOLD_RETRY_MS + 1_000) });
    expect(report.results).toEqual([
      { actionId: newer, type: "set_lineup", outcome: "confirmed", note: expect.stringMatching(/saved and re-read/) },
      { actionId: older, type: "set_lineup", outcome: "skipped", note: `superseded by ${newer}` },
    ]);
    expect(browser.posts).toHaveLength(1);
    expect(new Map((await db.select().from(actions)).map((a) => [a.id, a.status]))).toEqual(new Map([[older, "expired"], [newer, "confirmed"]]));
    // Kyle hears about both: the lineup saved, and the older one closed unsent (audit BUG-191).
    expect(outcomePushes(report.results, new Map([[older, "Sunday plan"]]), "PC").map((p) => [p.title, p.body])).toEqual([
      ["Saved on Yahoo: lineup", expect.any(String)],
      ["PC: an older approved lineup was not saved", expect.stringMatching(/^Sunday plan\. A newer lineup you approved for the same week replaces it; nothing was posted for the older one\.$/)],
    ]);
    await close();
  });
  it("an older approved lineup is superseded only by a newer one this pass would run: not one it closes unsent (audit BUG-191)", async () => {
    const cases = {
      // The newer approval ran out before it ran.
      "approval expired": async (db: Awaited<ReturnType<typeof league>>["db"]) => (await submitted(db, "set_lineup", { lineup: swapped, reason: "T-90" }, new Date(Date.now() - 60_000))),
      // Submitted by the planner while the level was auto; the level is recommend now, so it needs Kyle's own Approve.
      "level needs approval": async (db: Awaited<ReturnType<typeof league>>["db"]) => {
        const r = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { lineup: swapped, reason: "T-90" }, actor: "planner" });
        await transition(db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: AUTO_ACTOR });
        return r.action.id;
      },
      // Held three times over the hour (the pass below runs 61 minutes from now).
      "hold over the limit": async (db: Awaited<ReturnType<typeof league>>["db"]) => {
        const id = await submitted(db, "set_lineup", { lineup: swapped, reason: "T-90" });
        for (let i = 0; i < 3; i++) await recordNote(db, { actionId: id, status: "submitted", actor: "executor:yahoo", note: "held: Yahoo returned 503", data: { held: true } });
        return id;
      },
    };
    for (const [why, approveNewer] of Object.entries(cases)) {
      const { db, close } = await league("recommend");
      const older = await submitted(db, "set_lineup", { lineup: swapped, reason: "Sunday 8:30 plan" });
      await new Promise((r) => setTimeout(r, 5));
      const newer = await approveNewer(db);
      const browser = browserThatSaves();
      const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, now: new Date(Date.now() + 61 * 60_000) });
      const by = new Map(report.results.map((r) => [r.actionId, r]));
      expect(by.get(older), why).toMatchObject({ outcome: "confirmed", note: expect.stringMatching(/saved and re-read/) });
      expect(by.get(newer), why).toMatchObject({ outcome: "failed" });
      expect(browser.posts, why).toHaveLength(1);
      await close();
    }
  });
  it("fails an unsupported type with an informational exception, and fails an expired approval without posting", async () => {
    const { db, close } = await league("auto");
    await db.update(leagues).set({ settings: { automation: { set_lineup: "auto", move_to_ir: "auto" } } });
    const addDrop = await submitted(db, "move_to_ir", { playerId: "x" });
    const expired = await submitted(db, "set_lineup", { lineup: swapped }, new Date("2026-10-01T00:00:00Z"));
    const browser = browserThatSaves();
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, now: new Date("2026-10-18T17:00:00Z") });
    const by = Object.fromEntries(report.results.map((r) => [r.actionId, r]));
    expect(by[addDrop]).toMatchObject({ outcome: "failed", note: expect.stringMatching(/not executable/) });
    expect(by[expired]).toMatchObject({ outcome: "failed", note: expect.stringMatching(/expired/) });
    expect(browser.posts).toEqual([]);
    expect((await db.select().from(exceptions)).map((e) => [e.kind, e.blocks])).toEqual([["unsupported-action", false]]);
    await close();
  });
  it("runs a move the planner submitted at `auto` only on Kyle's own Approve once the level is lowered (audit BUG-044)", async () => {
    const { db, close } = await league("recommend");
    const r = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { lineup: swapped }, actor: "planner" });
    await transition(db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: AUTO_ACTOR, note: "Sunday 8:30 plan" });
    // The level was auto when the planner submitted it; it is recommend now.
    const browser = browserThatSaves();
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results).toEqual([{ actionId: r.action.id, type: "set_lineup", outcome: "failed", note: expect.stringMatching(/needs Kyle's own approval/) }]);
    expect(browser.posts).toEqual([]);
    expect((await db.select().from(exceptions)).map((e) => [e.kind, e.blocks])).toEqual([["approval-required", false]]);
    // Kyle's own Approve runs the same lineup.
    const mine = await submitted(db, "set_lineup", { lineup: swapped, again: true });
    const ok = await executeSubmitted(db, browserThatSaves(), { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(ok.results).toEqual([expect.objectContaining({ actionId: mine, outcome: "confirmed" })]);
    await close();
  });
  it("expires a submitted row from an earlier week instead of posting it against this week's page", async () => {
    const { db, close } = await league("recommend");
    const stale = await submitted(db, "set_lineup", { lineup: swapped }); // approved for week 5
    const browser = browserThatSaves();
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, currentWeek: 6 });
    expect(report.results[0]).toMatchObject({ actionId: stale, outcome: "skipped", note: expect.stringMatching(/expired: week 5 is over/) });
    expect(browser.posts).toEqual([]);
    expect((await db.select({ s: actions.status }).from(actions))[0]!.s).toBe("expired");
    // The same week (a distinct move: the payload is the idempotency key): it runs.
    const live = await submitted(db, "set_lineup", { lineup: swapped, reason: "again" });
    const r2 = await executeSubmitted(db, browserThatSaves(), { leagueId: "hypeseason", ref, season: 2026, ruleset, index, currentWeek: 5 });
    expect(r2.results.find((r) => r.actionId === live)).toMatchObject({ outcome: "confirmed" });
    await close();
  });
  it("expires a submitted row from an earlier season whatever its week, with or without the executor's week (audit BUG-056)", async () => {
    const { db, close } = await league("recommend");
    const old = await submitted(db, "set_lineup", { lineup: swapped }); // 2026 week 5
    const browser = browserThatSaves();
    // 2027 week 3: 5 < 3 is false, so the week alone kept the row and ran it as week 5 of the new season.
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2027, ruleset, index, currentWeek: 3 });
    expect(report.results).toEqual([{ actionId: old, type: "set_lineup", outcome: "skipped", note: "expired: the 2026 season is over" }]);
    expect(browser.posts).toEqual([]);
    const [row] = await db.select({ s: actions.status }).from(actions);
    expect(row!.s).toBe("expired");
    // No week known to the executor (no plan of the new season yet): still expired.
    const again = await submitted(db, "set_lineup", { lineup: swapped, reason: "again" });
    const r2 = await executeSubmitted(db, browserThatSaves(), { leagueId: "hypeseason", ref, season: 2027, ruleset, index });
    expect(r2.results.find((r) => r.actionId === again)).toMatchObject({ outcome: "skipped", note: "expired: the 2026 season is over" });
    await close();
  });
  it("runs an approved add/drop through the players and confirmation pages and confirms it from the re-read", async () => {
    const { db, close } = await league("recommend");
    await db.update(leagues).set({ settings: { automation: { add_drop: "recommend" } } });
    const rostered = new Set(scrape.map((r) => r.yahooId));
    const fa = index.all().filter((p) => p.yahooId && p.team && p.position === "WR" && !rostered.has(p.yahooId)).sort((a, b) => a.yahooId!.localeCompare(b.yahooId!))[0]!;
    const bench = current.players.find((p) => p.slot === "BN" && p.position === "WR")!;
    const id = await submitted(db, "add_drop", { add: fa.id, drop: bench.id, position: "WR" });
    const browser = new RecordedBrowser(
      {
        [url]: renderTeamPage(team6, index),
        [playersUrl(ref, { status: "A", pos: "WR", week: 5 })]: renderPlayersPage([{ yahooId: fa.yahooId!, name: fa.name, team: fa.team!, position: "WR", availability: "FA" }]),
        [addPlayerUrl(ref, fa.yahooId!, bench.yahooId)]: renderConfirmPage({ apid: fa.yahooId, dropChoices: team6.map((r) => ({ yahooId: r.yahooId, name: r.name })) }),
      },
      (_u, _b, pages) => {
        pages.set(url, renderTeamPage([...team6.filter((r) => r.yahooId !== bench.yahooId), { team: 6, week: 5, slot: "BN", yahooId: fa.yahooId!, status: "", name: fa.name, bye: false, projected: 5 }], index));
      },
    );
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results).toEqual([{ actionId: id, type: "add_drop", outcome: "confirmed", note: `added ${fa.id}, dropped ${bench.id}; re-read shows it` }]);
    expect((await db.select().from(actions))[0]).toMatchObject({ status: "confirmed", platformRef: expect.stringContaining(url) });
    expect(browser.posts).toHaveLength(1);
    await close();
  });
  it("a stream starts the added player in the slot it was for, then confirms (audit BUG-030)", async () => {
    const { db, close } = await league("recommend");
    await db.update(leagues).set({ settings: { automation: { add_drop: "recommend", set_lineup: "recommend" } } });
    const rostered = new Set(scrape.map((r) => r.yahooId));
    const k = index.all().filter((p) => p.yahooId && p.team && p.position === "K" && !rostered.has(p.yahooId)).sort((a, b) => a.yahooId!.localeCompare(b.yahooId!))[0]!;
    const shrader = current.players.find((p) => p.position === "K")!;
    const id = await submitted(db, "add_drop", { add: k.id, drop: shrader.id, position: "K", slot: "K" }, undefined, { expected: { gainThisWeek: 3 } });
    const withK = (slot: string) => renderTeamPage([...team6.filter((r) => r.yahooId !== shrader.yahooId), { team: 6, week: 5, slot, yahooId: k.yahooId!, status: "", name: k.name, bye: false, projected: 8 }], index);
    let posts = 0;
    const browser = new RecordedBrowser(
      {
        [url]: renderTeamPage(team6, index),
        [playersUrl(ref, { status: "A", pos: "K", week: 5 })]: renderPlayersPage([{ yahooId: k.yahooId!, name: k.name, team: k.team!, position: "K", availability: "FA" }]),
        [addPlayerUrl(ref, k.yahooId!, shrader.yahooId)]: renderConfirmPage({ apid: k.yahooId, dropChoices: team6.map((r) => ({ yahooId: r.yahooId, name: r.name })) }),
      },
      (_u, body, pages) => {
        posts++;
        // The add lands him on the bench (Yahoo's way); the lineup save that follows moves him to K.
        if (posts === 1) pages.set(url, withK("BN"));
        else {
          expect(body.get(`pos[${k.yahooId}]`)).toBe("K");
          pages.set(url, withK("K"));
        }
      },
    );
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results).toEqual([{ actionId: id, type: "add_drop", outcome: "confirmed", note: `added ${k.id}, dropped ${shrader.id}; re-read shows it; started at K (saved and re-read)` }]);
    expect(browser.posts).toHaveLength(2);
    await close();
  });
  it("a stream's start is a lineup save: a pause on lineups or a lineup level that forbids saving leaves him on the bench, with the add confirmed (audit B-35)", async () => {
    const rostered = new Set(scrape.map((r) => r.yahooId));
    const k = index.all().filter((p) => p.yahooId && p.team && p.position === "K" && !rostered.has(p.yahooId)).sort((a, b) => a.yahooId!.localeCompare(b.yahooId!))[0]!;
    const shrader = current.players.find((p) => p.position === "K")!;
    const withK = renderTeamPage([...team6.filter((r) => r.yahooId !== shrader.yahooId), { team: 6, week: 5, slot: "BN", yahooId: k.yahooId!, status: "", name: k.name, bye: false, projected: 8 }], index);
    const cases: Array<{ lineupLevel: "recommend" | "observe"; paused: boolean; why: RegExp }> = [
      { lineupLevel: "recommend", paused: true, why: /not started at K: lineups are paused; nothing was saved/ },
      { lineupLevel: "observe", paused: false, why: /not started at K: the automation level for lineups is observe; nothing was saved/ },
    ];
    for (const c of cases) {
      const { db, close } = await league("recommend");
      await db.update(leagues).set({ settings: { automation: { add_drop: "recommend", set_lineup: c.lineupLevel } } });
      if (c.paused) await pause(db, { leagueId: "hypeseason", actionType: "set_lineup", reason: "test", createdBy: "kyle" });
      const id = await submitted(db, "add_drop", { add: k.id, drop: shrader.id, position: "K", slot: "K" }, undefined, { expected: { gainThisWeek: 3 } });
      const browser = new RecordedBrowser(
        {
          [url]: renderTeamPage(team6, index),
          [playersUrl(ref, { status: "A", pos: "K", week: 5 })]: renderPlayersPage([{ yahooId: k.yahooId!, name: k.name, team: k.team!, position: "K", availability: "FA" }]),
          [addPlayerUrl(ref, k.yahooId!, shrader.yahooId)]: renderConfirmPage({ apid: k.yahooId, dropChoices: team6.map((r) => ({ yahooId: r.yahooId, name: r.name })) }),
        },
        (_u, _b, pages) => {
          pages.set(url, withK);
        },
      );
      const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
      expect(report.results).toEqual([{ actionId: id, type: "add_drop", outcome: "confirmed", note: expect.stringMatching(c.why) }]);
      // One post only: the add. The lineup save was never sent.
      expect(browser.posts).toHaveLength(1);
      expect(browser.posts[0]!.url).toMatch(/addplayer/);
      expect(await db.select().from(exceptions)).toEqual([]);
      await close();
    }
  });
  it("a waiver claim is posted on Approve but never read confirmed from the unverified pending-claims block: failed, posted, with the blocking unverified-write (audit R-07)", async () => {
    const { db, close } = await league("recommend");
    await db.update(leagues).set({ settings: { automation: { add_drop: "recommend" } } });
    const rostered = new Set(scrape.map((r) => r.yahooId));
    const fa = index.all().filter((p) => p.yahooId && p.team && p.position === "WR" && !rostered.has(p.yahooId)).sort((a, b) => a.yahooId!.localeCompare(b.yahooId!))[0]!;
    const bench = current.players.find((p) => p.slot === "BN" && p.position === "WR")!;
    const id = await submitted(db, "add_drop", { add: fa.id, drop: bench.id, position: "WR" }, undefined, { expected: { gainRos: 20, perWeek: 2 } });
    const browser = new RecordedBrowser(
      {
        [url]: renderTeamPage(team6, index),
        [playersUrl(ref, { status: "A", pos: "WR", week: 5 })]: renderPlayersPage([{ yahooId: fa.yahooId!, name: fa.name, team: fa.team!, position: "WR", availability: "W (Wed)" }]),
        [addPlayerUrl(ref, fa.yahooId!, bench.yahooId)]: renderConfirmPage({ apid: fa.yahooId, dropChoices: team6.map((r) => ({ yahooId: r.yahooId, name: r.name })) }),
      },
      (_u, _b, pages) => {
        pages.set(url, renderTeamPage(team6, index, { pendingClaims: [fa.yahooId!] }));
      },
    );
    // The executor's own table decides (no `realPageVerified` passed).
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results).toEqual([{ actionId: id, type: "add_drop", outcome: "failed", note: expect.stringMatching(/^posted, unverified: the waiver claim .* was sent, .*not verified on a real page \(it seems to name him\)\. Check Yahoo's pending claims/) }]);
    expect(browser.posts).toHaveLength(1);
    // Blocking (no `blocks: false`): nothing else runs until Kyle has looked at Yahoo.
    expect((await db.select().from(exceptions)).map((e) => ({ kind: e.kind, blocks: e.blocks }))).toEqual([{ kind: "unverified-write", blocks: null }]);
    await close();
  });
  it("an add confirmed by its re-read stays confirmed when the start step stops on the deadline; the push says he was not started (audit BUG-091, BUG-092)", async () => {
    const { db, close } = await league("recommend");
    await db.update(leagues).set({ settings: { automation: { add_drop: "recommend", set_lineup: "recommend" } } });
    const rostered = new Set(scrape.map((r) => r.yahooId));
    const k = index.all().filter((p) => p.yahooId && p.team && p.position === "K" && !rostered.has(p.yahooId)).sort((a, b) => a.yahooId!.localeCompare(b.yahooId!))[0]!;
    const shrader = current.players.find((p) => p.position === "K")!;
    const id = await submitted(db, "add_drop", { add: k.id, drop: shrader.id, position: "K", slot: "K" }, undefined, { expected: { gainThisWeek: 3 } });
    const withK = renderTeamPage([...team6.filter((r) => r.yahooId !== shrader.yahooId), { team: 6, week: 5, slot: "BN", yahooId: k.yahooId!, status: "", name: k.name, bye: false, projected: 8 }], index);
    const browser = new RecordedBrowser(
      {
        [url]: renderTeamPage(team6, index),
        [playersUrl(ref, { status: "A", pos: "K", week: 5 })]: renderPlayersPage([{ yahooId: k.yahooId!, name: k.name, team: k.team!, position: "K", availability: "FA" }]),
        [addPlayerUrl(ref, k.yahooId!, shrader.yahooId)]: renderConfirmPage({ apid: k.yahooId, dropChoices: team6.map((r) => ({ yahooId: r.yahooId, name: r.name })) }),
      },
      (_u, _b, pages) => {
        pages.set(url, withK);
      },
    );
    // The cloud's deadline passes between the add and the start: the second save's check throws.
    let checks = 0;
    const beforePost = async () => {
      checks++;
      if (checks > 1) throw new OutOfTimeError();
    };
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, beforePost });
    expect(report.results).toEqual([{ actionId: id, type: "add_drop", outcome: "confirmed", note: expect.stringMatching(/re-read shows it; not started at K: the pass ran out of time/) }]);
    expect(browser.posts).toHaveLength(1);
    expect((await db.select().from(actions).where(eq(actions.id, id)))[0]!.status).toBe("confirmed");
    expect(await db.select().from(exceptions)).toEqual([]);
    const pushes = outcomePushes(report.results, new Map([[id, "K: add X, drop Y, start him at K (+3.0)"]]), "Cloud");
    expect(pushes.map((p) => p.title)).toEqual(["Saved on Yahoo: add/drop", "Cloud: added, but not started"]);
    expect(pushes[1]!.body).toMatch(/NOT started at K \(the pass ran out of time/);
    await close();
  });
  it("files an approved rest-of-season add_drop of a player on waivers as a claim, and refuses a this-week stream", async () => {
    const { db, close } = await league("recommend");
    await db.update(leagues).set({ settings: { automation: { add_drop: "recommend" } } });
    const rostered = new Set(scrape.map((r) => r.yahooId));
    const fa = index.all().filter((p) => p.yahooId && p.team && p.position === "WR" && !rostered.has(p.yahooId)).sort((a, b) => a.yahooId!.localeCompare(b.yahooId!))[0]!;
    const bench = current.players.find((p) => p.slot === "BN" && p.position === "WR")!;
    // A stream (this week's points only) of a player on waivers: refused before anything is posted.
    const stream = await submitted(db, "add_drop", { add: fa.id, drop: bench.id, position: "WR", reason: "stream" }, undefined, { expected: { gainThisWeek: 3 } });
    const id = await submitted(db, "add_drop", { add: fa.id, drop: bench.id, position: "WR" }, undefined, { expected: { gainRos: 20, perWeek: 2 } });
    const browser = new RecordedBrowser(
      {
        [url]: renderTeamPage(team6, index),
        [playersUrl(ref, { status: "A", pos: "WR", week: 5 })]: renderPlayersPage([{ yahooId: fa.yahooId!, name: fa.name, team: fa.team!, position: "WR", availability: "W (Wed)" }]),
        [addPlayerUrl(ref, fa.yahooId!, bench.yahooId)]: renderConfirmPage({ apid: fa.yahooId, dropChoices: team6.map((r) => ({ yahooId: r.yahooId, name: r.name })) }),
      },
      (_u, _b, pages) => {
        pages.set(url, renderTeamPage(team6, index, { pendingClaims: [fa.yahooId!] }));
      },
    );
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(report.results.find((r) => r.actionId === stream)).toMatchObject({ outcome: "failed", note: expect.stringMatching(/not filed as a claim: a move for this week only/) });
    expect(report.results.find((r) => r.actionId === id)).toEqual({ actionId: id, type: "add_drop", outcome: "confirmed", note: `waiver claim placed for ${fa.id} (dropping ${bench.id}); pending until Yahoo runs waivers` });
    expect((await db.select().from(exceptions)).map((e) => e.kind)).toEqual([]);
    expect(browser.posts).toHaveLength(1);
    await close();
  });
  it("will not drop the player a claim it placed is still waiting to drop", async () => {
    const { db, close } = await league("recommend");
    await db.update(leagues).set({ settings: { automation: { add_drop: "recommend" } } });
    const rostered = new Set(scrape.map((r) => r.yahooId));
    const [claimed, other] = index.all().filter((p) => p.yahooId && p.team && p.position === "WR" && !rostered.has(p.yahooId)).sort((a, b) => a.yahooId!.localeCompare(b.yahooId!));
    const bench = current.players.find((p) => p.slot === "BN" && p.position === "WR")!;
    const earlier = await submitted(db, "add_drop", { add: claimed!.id, drop: bench.id, position: "WR" }, undefined, { expected: { gainRos: 20 } });
    await transition(db, { actionId: earlier, from: "submitted", to: "confirmed", actor: "executor:yahoo", note: `${WAIVER_CLAIM_NOTE} for ${claimed!.id} (dropping ${bench.id}); pending until Yahoo runs waivers`, platformRef: "re-read" });
    const id = await submitted(db, "add_drop", { add: other!.id, drop: bench.id, position: "WR" }, undefined, { expected: { gainRos: 12 } });
    const browser = new RecordedBrowser({ [url]: renderTeamPage(team6, index, { pendingClaims: [claimed!.yahooId!] }) });
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(report.results).toEqual([{ actionId: id, type: "add_drop", outcome: "failed", note: expect.stringMatching(/drop in a waiver claim still pending/) }]);
    expect(browser.posts).toEqual([]);
    await close();
  });
  it("confirms from Yahoo's read a pickup whose save was cut off before its ledger write, posting nothing, and tells it (audit BUG-043)", async () => {
    const { db, close } = await league("recommend");
    await db.update(leagues).set({ settings: { automation: { add_drop: "recommend" } } });
    const rostered = new Set(scrape.map((r) => r.yahooId));
    const [fa, fa2] = index.all().filter((p) => p.yahooId && p.team && p.position === "WR" && !rostered.has(p.yahooId)).sort((a, b) => a.yahooId!.localeCompare(b.yahooId!));
    const bench = current.players.find((p) => p.slot === "BN" && p.position === "WR")!;
    const id = await submitted(db, "add_drop", { add: fa!.id, drop: bench.id, position: "WR" }, undefined, { summary: `Add ${fa!.name}, drop ${bench.name}` });
    const after = [...team6.filter((r) => r.yahooId !== bench.yahooId), { team: 6, week: 5, slot: "BN", yahooId: fa!.yahooId!, status: "", name: fa!.name, bye: false, projected: 5 }];
    const browser = new RecordedBrowser({ [url]: renderTeamPage(after, index) });
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(report.results).toEqual([{ actionId: id, type: "add_drop", outcome: "confirmed", note: expect.stringMatching(new RegExp(`^added ${fa!.id}, dropped ${bench.id}; already on Yahoo before any save .*nothing posted$`)) }]);
    expect((await db.select().from(actions))[0]).toMatchObject({ status: "confirmed", platformRef: expect.stringContaining(url) });
    expect(browser.posts).toEqual([]);
    expect(await db.select().from(exceptions)).toEqual([]);
    // Kyle hears it is on Yahoo, not that it was not made.
    const pushes = outcomePushes(report.results, await moveSummaries(db, [id]), "PC");
    expect(pushes).toEqual([{ title: "Already on Yahoo: add/drop", body: `✓ Add ${fa!.name}, drop ${bench.name} (already on Yahoo, nothing sent)\nPC found it on Yahoo's page before saving anything.`, priority: 3 }]);

    // A claim cut off the same way: the pending claim names the player and no other move of ours placed one for him.
    const claim = await submitted(db, "add_drop", { add: fa2!.id, drop: bench.id, position: "WR" }, undefined, { expected: { gainRos: 20 } });
    const claimPage = new RecordedBrowser({ [url]: renderTeamPage(team6, index, { pendingClaims: [fa2!.yahooId!] }) });
    const r2 = await executeSubmitted(db, claimPage, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    // Which player that pending claim drops is not on the page: the note says so, and never names this row's drop as its
    // own (audit BUG-190: a claim Kyle filed by hand for the same player may drop someone else).
    const claimNote = r2.results.find((r) => r.actionId === claim)!;
    expect(claimNote).toMatchObject({ outcome: "confirmed", note: expect.stringMatching(new RegExp(`^${WAIVER_CLAIM_NOTE} for ${fa2!.id}: a claim for him is already pending on Yahoo \\(an earlier save of this move, or made by hand\\); its drop was not checked \\(this move would drop ${bench.id}\\); pending until Yahoo runs waivers; nothing posted$`)) });
    expect(claimNote.note).not.toMatch(/\(dropping /);
    expect(claimPage.posts).toEqual([]);
    // Another row asking for the same claim: that pending claim is the first row's, so this one is not taken as placed.
    const again = await submitted(db, "add_drop", { add: fa2!.id, drop: caleb.id, position: "WR" }, undefined, { expected: { gainRos: 18 } });
    const r3 = await executeSubmitted(db, claimPage, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(r3.results.find((r) => r.actionId === again)).toMatchObject({ outcome: "failed", note: expect.stringMatching(/already pending on Yahoo \(an earlier move\); nothing posted/) });
    expect(claimPage.posts).toEqual([]);
    await close();
  });
  it("does not drop a player the latest plan marked valuable unless Kyle himself approved the row", async () => {
    const { db, close } = await league("auto");
    await db.update(leagues).set({ settings: { automation: { add_drop: "auto" } } });
    const bench = current.players.find((p) => p.slot === "BN" && p.position === "WR")!;
    await db.insert(snapshots).values({ id: "plan-1", leagueId: "hypeseason", source: "planner", kind: "plan", periodKey: "2026-w05", fetchedAt: new Date(), sha256: "x", payload: { valuable: [{ id: bench.id, name: bench.name, reason: "40 pts over the best free agent at WR" }] } });
    const planned = await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "x", drop: bench.id, position: "WR" }, actor: "planner" });
    await transition(db, { actionId: planned.action.id, from: "proposed", to: "submitted", actor: "planner:auto" });
    const browser = new RecordedBrowser({});
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results[0]).toMatchObject({ outcome: "failed", note: expect.stringMatching(/valuable/) });
    expect((await db.select().from(exceptions)).map((e) => [e.kind, e.blocks])).toEqual([["approval-required", false]]);
    expect(browser.posts).toEqual([]);
    // Kyle's own approval of the same move (a new revision, audit BUG-004) clears the guard: the executor goes on to read
    // Yahoo (and fails here, since no page is recorded).
    const mine = await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "x", drop: bench.id, position: "WR" }, actor: "planner", reopenTerminal: () => true });
    expect(mine).toMatchObject({ created: true, revision: 2 });
    await transition(db, { actionId: mine.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    const again = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(again.results.map((r) => r.actionId)).toEqual([mine.action.id]);
    expect(again.results.some((r) => /valuable/.test(r.note))).toBe(false);
    await close();
  });
  it("never drops a protected player: the row ends failed with an informational protected-player exception and nothing is read or posted", async () => {
    const { db, close } = await league("recommend");
    await db.update(leagues).set({ settings: { automation: { add_drop: "auto" }, protectedPlayerIds: [caleb.id] } });
    await submitted(db, "add_drop", { add: "x", drop: caleb.id, position: "QB" });
    const browser = new RecordedBrowser({});
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results[0]).toMatchObject({ outcome: "failed", note: expect.stringMatching(/protected/) });
    expect((await db.select().from(actions))[0]!.status).toBe("failed");
    expect((await db.select().from(exceptions)).map((e) => [e.kind, e.blocks])).toEqual([["protected-player", false]]);
    expect(browser.posts).toEqual([]);
    await close();
  });
  it("skips everything while an exception is open", async () => {
    const { db, close } = await league("recommend");
    await submitted(db, "set_lineup", { lineup: swapped });
    await db.insert(exceptions).values({ id: "e1", leagueId: "hypeseason", kind: "stale-data", message: "old", status: "open" });
    const browser = browserThatSaves();
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results[0]).toMatchObject({ outcome: "skipped", note: expect.stringMatching(/exception/) });
    expect(browser.posts).toEqual([]);
    await close();
  });
});

describe("importRosters", () => {
  const teams = [...new Set(scrape.map((r) => r.team))].sort((a, b) => a - b);
  const pages = (rows: ScrapeRow[]) => Object.fromEntries(teams.map((t) => [teamPageUrl(ref, t, 5), renderTeamPage(rows.filter((r) => r.team === t), index)]));

  it("refuses to save an import with no team read, or without my own team (audit, Dec 1 2026)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    await expect(importRosters(db, new RecordedBrowser({}), { ref, teams: [], leagueId: "hypeseason", period, ruleset, index })).rejects.toThrow(/no team was read/);
    expect(await db.select({ id: snapshots.id }).from(snapshots)).toEqual([]);
    await close();
  });
  it("refuses to save an import whose my-team rows mostly did not resolve, and says so on the Exceptions page; one unresolved rookie still saves (audit R-23)", async () => {
    const { db, close } = await league("observe");
    const input = { ref, teams, leagueId: "hypeseason", period, ruleset, index };
    const good = await importRosters(db, new RecordedBrowser(pages(scrape)), input);
    // Every row of my team under a Yahoo id the crosswalk does not know (the wrong season's crosswalk): none resolves.
    const unknown = scrape.map((r, i) => (r.team === 6 && !r.yahooId.startsWith("DEF:") ? { ...r, yahooId: String(99_000_000 + i), name: `Nobody ${i}` } : r));
    await expect(importRosters(db, new RecordedBrowser(pages(unknown)), input)).rejects.toThrow(/only \d+ of my team's \d+ rows resolved to a player.*nothing saved/);
    // The earlier import is still the newest one, and the refusal shows without blocking anything.
    expect((await db.select({ id: snapshots.id }).from(snapshots).where(eq(snapshots.kind, "roster-import"))).map((x) => x.id)).toEqual([good.snapshotId]);
    expect((await db.select().from(exceptions)).map((e) => ({ kind: e.kind, status: e.status, blocks: e.blocks }))).toEqual([{ kind: ROSTER_IMPORT_REFUSED, status: "open", blocks: false }]);
    // One row the crosswalk does not know (a rookie, BUG-051) is within the bound: saved, with the row kept as unresolved.
    const firstMine = scrape.findIndex((r) => r.team === 6 && r.slot === "BN" && !r.yahooId.startsWith("DEF:"));
    const oneRookie = scrape.map((r, i) => (i === firstMine ? { ...r, yahooId: "99000001", name: "Some Rookie" } : r));
    const saved = await importRosters(db, new RecordedBrowser(pages(oneRookie)), input);
    expect(saved.problems.map((p) => p.team)).toEqual([6]);
    expect(await db.select({ id: snapshots.id }).from(snapshots).where(eq(snapshots.kind, "roster-import"))).toHaveLength(2);
    // ...and an import that saves closes the refusal.
    expect((await db.select().from(exceptions)).map((e) => e.status)).toEqual(["resolved"]);
    await close();
  });
  it("after a lineup save, reads my team's page only and carries the other teams over with their own read times (audit O-07)", async () => {
    const { db, close } = await league("observe");
    const input = { ref, teams, leagueId: "hypeseason", period, ruleset, index };
    const watched = (b: RecordedBrowser, loads: string[]) => {
      const get = b.get.bind(b);
      b.get = async (u) => (loads.push(u), get(u));
      return b;
    };
    // With no import of the week to carry from, every team is read.
    const first: string[] = [];
    const full = await importRosters(db, watched(new RecordedBrowser(pages(scrape)), first), { ...input, onlyMyTeam: true });
    expect(first).toHaveLength(12);
    expect(full.carried).toEqual([]);
    const [fullSnap] = await db.select().from(snapshots).where(eq(snapshots.id, full.snapshotId));
    expect(fullSnap!.payload).not.toHaveProperty("oldestReadAt");
    // Then only my page: one load, 12 teams in the snapshot, the other eleven as the first import read them.
    const changed = withSlots(scrape, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" });
    const second: string[] = [];
    const mine = await importRosters(db, watched(new RecordedBrowser(pages(changed)), second), { ...input, onlyMyTeam: true });
    expect(second).toEqual([url]);
    expect(mine.teams).toBe(12);
    expect(mine.carried).toEqual(teams.filter((t) => t !== 6));
    const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, mine.snapshotId));
    const payload = snap!.payload as { rosters: Record<string, Array<{ id: string; slot: string }>>; standings: Record<string, unknown>; readAt: Record<string, string>; oldestReadAt: string; carriedTeams: number[] };
    const before = fullSnap!.payload as typeof payload;
    expect(Object.keys(payload.rosters).sort()).toEqual(teams.map(String).sort());
    for (const t of teams.filter((x) => x !== 6)) expect(payload.rosters[String(t)]).toEqual(before.rosters[String(t)]);
    expect(Object.keys(payload.standings).sort()).toEqual(teams.map(String).sort());
    expect(payload.rosters["6"]!.find((x) => x.id === caleb.id)!.slot).toBe("QB");
    // My page's time is the new read's; every carried team keeps the first import's time, which is the oldest.
    expect(payload.readAt["6"]).toBe(new Date(snap!.fetchedAt).toISOString());
    expect(payload.readAt["3"]).toBe(new Date(fullSnap!.fetchedAt).toISOString());
    expect(payload.oldestReadAt).toBe(new Date(fullSnap!.fetchedAt).toISOString());
    // The stale check judges the import by its oldest page, so the carried rosters still get read again in time.
    expect((await latestImportStamp(db, "hypeseason"))!.fetchedAt.toISOString()).toBe(payload.oldestReadAt);
    // Another week's import is never carried over.
    const third: string[] = [];
    const week6 = scrape.map((r) => ({ ...r, week: 6 }));
    const next = await importRosters(db, watched(new RecordedBrowser(Object.fromEntries(teams.map((t) => [teamPageUrl(ref, t, 6), renderTeamPage(week6.filter((r) => r.team === t), index)]))), third), { ...input, period: { season: 2026, week: 6 }, onlyMyTeam: true });
    expect(third).toHaveLength(12);
    expect(next.carried).toEqual([]);
    await close();
  });
  it("refuses a page that shows another week than the one asked for (audit R-25)", async () => {
    const { db, close } = await league("observe");
    // Asked for week 9; Yahoo answers every address with the week it is on (5).
    const week9 = Object.fromEntries(teams.map((t) => [teamPageUrl(ref, t, 9), renderTeamPage(scrape.filter((r) => r.team === t), index)]));
    await expect(importRosters(db, new RecordedBrowser(week9), { ref, teams, leagueId: "hypeseason", period: { season: 2026, week: 9 }, ruleset, index })).rejects.toThrow(/Yahoo shows week 5 .* not week 9; nothing read/);
    expect(await db.select({ id: snapshots.id }).from(snapshots)).toEqual([]);
    await close();
  });
  it("saves every team as a roster-import snapshot the planner can read", async () => {
    const { db, close } = await league("observe");
    const r = await importRosters(db, new RecordedBrowser(pages(scrape)), { ref, teams, leagueId: "hypeseason", period, ruleset, index });
    expect(r.teams).toBe(12);
    expect(r.problems).toEqual([]);
    expect(r.detectedOverrides).toEqual([]);
    const [snap] = await db.select().from(snapshots);
    expect(snap).toMatchObject({ source: "yahoo-page", kind: "roster-import", periodKey: "2026-w05" });
    const rosters = (snap!.payload as { rosters: Record<string, unknown[]> }).rosters;
    expect(Object.keys(rosters)).toHaveLength(12);
    expect(rosters["6"]).toHaveLength(16);
    expect((snap!.payload as { tradeOffers: unknown[] }).tradeOffers).toEqual([]);
    expect(r.tradeOffers).toEqual([]);
    // Every row resolved: no unresolved block.
    expect(snap!.payload).not.toHaveProperty("unresolved");
    await close();
  });
  it("keeps each team's unresolved rows beside its roster, so a later grader never reads the missing player as dropped (audit BUG-051)", async () => {
    const { db, close } = await league("observe");
    // One of my rows names a player the crosswalk does not know.
    const stranger: ScrapeRow = { ...team6.find((r) => r.slot === "BN" && !r.yahooId.startsWith("DEF:"))!, yahooId: "99999991", name: "Nobody Known" };
    const r = await importRosters(db, new RecordedBrowser(pages([...scrape, stranger])), { ref, teams, leagueId: "hypeseason", period, ruleset, index });
    expect(r.problems.map((x) => x.team)).toEqual([6]);
    const [snap] = await db.select().from(snapshots);
    const unresolved = (snap!.payload as { unresolved?: Record<string, Array<{ name: string }>> }).unresolved;
    expect(Object.keys(unresolved ?? {})).toEqual(["6"]);
    expect(unresolved!["6"]!.map((u) => u.name)).toEqual(["Nobody Known"]);
    await close();
  });
  it("stores the trade offers pending on our own team page beside the rosters", async () => {
    const { db, close } = await league("observe");
    const other = scrape.find((r) => r.team === 3 && !r.yahooId.startsWith("DEF:"))!;
    const offer: SyntheticOffer = { key: "k1", otherTeam: 3, otherName: "Three", players: [{ key: other.yahooId, name: other.name }, { key: brissett.yahooId!, name: brissett.name }] };
    const p = { ...pages(scrape), [teamPageUrl(ref, 6, 5)]: renderTeamPage(team6, index, { tradeOffers: [offer] }), [teamPageUrl(ref, 3, 5)]: renderTeamPage(scrape.filter((r) => r.team === 3), index, { tradeOffers: [offer] }) };
    const r = await importRosters(db, new RecordedBrowser(p), { ref, teams, leagueId: "hypeseason", period, ruleset, index });
    expect(r.tradeOffers).toHaveLength(1);
    expect(r.tradeOffers[0]).toMatchObject({ id: "k1", otherTeam: 3, give: [brissett.id], unresolved: [] });
    expect(r.tradeOffers[0]!.get).toHaveLength(1);
    const [snap] = await db.select().from(snapshots);
    expect((snap!.payload as { tradeOffers: unknown[] }).tradeOffers).toHaveLength(1);
    await close();
  });
  it("reports a slot change the ledger did not make as a detected manual override, once, and writes none to manual_overrides: nothing reads that table (audit H-09)", async () => {
    const { db, close } = await league("observe");
    const input = { ref, teams, leagueId: "hypeseason", period, ruleset, index };
    await importRosters(db, new RecordedBrowser(pages(scrape)), input);
    const changed = withSlots(scrape, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" });
    const second = await importRosters(db, new RecordedBrowser(pages(changed)), input);
    expect(second.detectedOverrides.map((o) => o.playerId).sort()).toEqual([brissett.id, caleb.id].sort());
    expect(await db.select().from(manualOverrides)).toEqual([]);
    // The same change seen again is not a new override.
    const third = await importRosters(db, new RecordedBrowser(pages(changed)), input);
    expect(third.detectedOverrides).toEqual([]);
    expect(await db.select().from(manualOverrides)).toEqual([]);
    await close();
  });
  it("does not count a change the ledger itself just confirmed", async () => {
    const { db, close } = await league("observe");
    const input = { ref, teams, leagueId: "hypeseason", period, ruleset, index };
    await importRosters(db, new RecordedBrowser(pages(scrape)), input);
    const changed = withSlots(scrape, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" });
    const r = await importRosters(db, new RecordedBrowser(pages(changed)), { ...input, ledgerMoved: new Set([brissett.id, caleb.id]) });
    expect(r.detectedOverrides).toEqual([]);
    expect(await db.select().from(manualOverrides)).toHaveLength(0);
    await close();
  });
  it("a move the executor itself confirmed is not a manual override on the next import", async () => {
    const { db, close } = await league("recommend");
    const input = { ref, teams, leagueId: "hypeseason", period, ruleset, index };
    await importRosters(db, new RecordedBrowser(pages(scrape)), input);
    await submitted(db, "set_lineup", { lineup: swapped });
    const browser = browserThatSaves();
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results[0]!.outcome).toBe("confirmed");
    // The loop's re-import, with no ledgerMoved hint: Yahoo shows the swap the executor made.
    const r = await importRosters(db, new RecordedBrowser(pages(withSlots(scrape, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }))), input);
    expect(r.detectedOverrides).toEqual([]);
    expect(await db.select().from(manualOverrides)).toHaveLength(0);
    await close();
  });
  it("confirms from the page the moves the ledger was waiting on, and does not count them as overrides", async () => {
    const { db, close } = await league("recommend");
    const input = { ref, teams, leagueId: "hypeseason", period, ruleset, index };
    await importRosters(db, new RecordedBrowser(pages(scrape)), input);
    const alerted = async (type: "set_lineup" | "add_drop", payload: unknown, then?: "reported_done") => {
      const r = await recordIntent(db, { leagueId: "hypeseason", period, type, payload, actor: "planner" });
      await transition(db, { actionId: r.action.id, from: "proposed", to: "alerted", actor: "notifier" });
      if (then) await transition(db, { actionId: r.action.id, from: "alerted", to: then, actor: "kyle:link" });
      return r.action.id;
    };
    const lineupDone = await alerted("set_lineup", { lineup: swapped }, "reported_done"); // Kyle tapped Done
    const other = current.players.find((p) => p.position === "WR" && p.slot === "BN")!;
    const lineupNotMade = await alerted("set_lineup", { lineup: swapped.map((a) => (a.playerId === other.id ? { ...a, slot: "WR" } : a)) }); // the swap plus one more move
    const pickupNotMade = await alerted("add_drop", { add: "00-0000001", drop: brissett.id, position: "QB" });
    // Yahoo now shows the swap Kyle made (and nothing else).
    const r = await importRosters(db, new RecordedBrowser(pages(withSlots(scrape, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }))), input);
    expect(r.confirmed).toEqual([{ actionId: lineupDone, type: "set_lineup" }]);
    expect(r.detectedOverrides).toEqual([]);
    expect(await db.select().from(manualOverrides)).toHaveLength(0);
    const status = Object.fromEntries((await db.select({ id: actions.id, status: actions.status, platformRef: actions.platformRef }).from(actions)).map((a) => [a.id, a]));
    expect(status[lineupDone]).toMatchObject({ status: "confirmed", platformRef: expect.stringContaining(url) });
    expect(status[lineupNotMade]!.status).toBe("alerted");
    expect(status[pickupNotMade]!.status).toBe("alerted");
    expect((await history(db, lineupDone)).map((e) => `${e.toStatus}:${e.actor}`)).toEqual(["proposed:planner", "alerted:notifier", "reported_done:kyle:link", "confirmed:verifier:yahoo-page"]);
    // A move still only alerted is confirmed too once the page shows it; a second read changes nothing.
    const again = await importRosters(db, new RecordedBrowser(pages(withSlots(scrape, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB", [scrape.find((x) => x.team === 6 && x.name === other.name)!.yahooId]: "WR" }))), input);
    expect(again.confirmed).toEqual([{ actionId: lineupNotMade, type: "set_lineup" }]);
    expect(again.detectedOverrides).toEqual([]);
    expect((await importRosters(db, new RecordedBrowser(pages(scrape)), input)).confirmed).toEqual([]);
    await close();
  });
  it("a read with unresolved rows confirms no drop: the dropped player may be one of them (audit BUG-051)", async () => {
    const { db, close } = await league("recommend");
    const r = await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "00-0000001", drop: brissett.id, position: "QB" }, actor: "planner" });
    await transition(db, { actionId: r.action.id, from: "proposed", to: "alerted", actor: "notifier" });
    await transition(db, { actionId: r.action.id, from: "alerted", to: "reported_done", actor: "kyle:link" });
    // The page shows the added player, and Brissett's row did not resolve: he is missing from the players, not gone.
    const roster = [...current.players.filter((p) => p.id !== brissett.id), { ...brissett, id: "00-0000001", name: "Added Guy" }];
    const unresolved = [{ name: "Jacoby Brissett", slot: "QB", yahooId: brissett.yahooId, reason: "test: did not resolve" }];
    const base = { leagueId: "hypeseason", periodKey: periodKey(period), roster, url, fetchedAt: new Date() };
    expect(await confirmFromReadback(db, { ...base, unresolved })).toEqual([]);
    expect((await db.select().from(actions))[0]!.status).toBe("reported_done");
    // A complete read of the same roster confirms it.
    expect(await confirmFromReadback(db, { ...base, unresolved: [] })).toEqual([{ actionId: r.action.id, type: "add_drop" }]);
    await close();
  });
  it("stops at a login page instead of saving a half import", async () => {
    const { db, close } = await league("observe");
    const p = pages(scrape);
    p[teamPageUrl(ref, 3, 5)] = renderTeamPage([], index, { login: true });
    await expect(importRosters(db, new RecordedBrowser(p), { ref, teams, leagueId: "hypeseason", period, ruleset, index })).rejects.toThrow(/login/);
    expect(await db.select().from(snapshots)).toHaveLength(0);
    await close();
  });
});

describe("executeSubmitted: trades", () => {
  const other = scrape.find((r) => r.team === 3 && !r.yahooId.startsWith("DEF:") && index.byId("yahoo", r.yahooId))!;
  const otherId = index.byId("yahoo", other.yahooId)!.id;
  const offer: SyntheticOffer = { key: "k1", otherTeam: 3, otherName: "Three", players: [{ key: other.yahooId, name: other.name }, { key: brissett.yahooId!, name: brissett.name }] };
  const reviewUrl = "https://football.fantasysports.yahoo.com/f1/751011/6/tradereview?transaction_key=k1";
  const sides = { team: 3, give: [brissett.id], get: [otherId] };
  async function tradeLeague(protectedPlayerIds: string[] = []) {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { trade_respond: "approve", trade_propose: "approve" }, protectedPlayerIds } });
    return { db, close };
  }
  async function queued(db: Awaited<ReturnType<typeof tradeLeague>>["db"], type: "trade_respond" | "trade_propose", payload: unknown, approver = "kyle:link") {
    const r = await recordIntent(db, { leagueId: "hypeseason", period, type, payload, actor: "planner" });
    await transition(db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: approver });
    return r.action.id;
  }
  const pages = () => ({ [url]: renderTeamPage(team6, index, { tradeOffers: [offer] }), [reviewUrl]: renderTradeReviewPage({ key: "k1", otherTeam: 3, otherName: "Three", theirs: [{ key: other.yahooId, name: other.name }], mine: [{ key: brissett.yahooId!, name: brissett.name }] }) });

  it("refuses every trade kind before anything is read or posted while its pages are not verified on a real page, whatever the ladder says (audit H-10, H-20)", async () => {
    const { db, close } = await tradeLeague();
    const reject = await queued(db, "trade_respond", { ...sides, decision: "reject" });
    const accept = await queued(db, "trade_respond", { ...sides, get: [otherId, caleb.id], decision: "accept" });
    const propose = await queued(db, "trade_propose", sides);
    const browser = new RecordedBrowser(pages());
    const loads: string[] = [];
    const get = browser.get.bind(browser);
    browser.get = async (u) => (loads.push(u), get(u));
    // No `realPageVerified`: the table in verified.ts decides, as in both executors.
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results.map((r) => ({ id: r.actionId, outcome: r.outcome, note: r.note }))).toEqual([reject, accept, propose].map((id) => ({ id, outcome: "failed", note: expect.stringContaining(NOT_VERIFIED_REASON) })));
    expect(loads).toEqual([]);
    expect(browser.posts).toEqual([]);
    expect((await db.select().from(actions)).map((a) => a.status)).toEqual(["failed", "failed", "failed"]);
    // The exceptions only inform: the lineups behind them still run.
    // The exceptions only inform (one per kind; the same text is not raised twice): the lineups behind them still run.
    expect((await db.select().from(exceptions)).map((e) => ({ kind: e.kind, blocks: e.blocks }))).toEqual([1, 2].map(() => ({ kind: "not-verified", blocks: false })));
    await close();
  });
  it("rejects an offer Kyle approved rejecting, confirmed from the re-read", async () => {
    const { db, close } = await tradeLeague();
    const id = await queued(db, "trade_respond", { ...sides, decision: "reject" });
    const browser = new RecordedBrowser(pages(), (_u, body, p) => {
      expect(body.get("reject")).toBe("Reject Trade");
      p.set(url, renderTeamPage(team6, index));
    });
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(report.results).toEqual([{ actionId: id, type: "trade_respond", outcome: "confirmed", note: expect.stringMatching(/offer from team 3 rejected/) }]);
    expect((await db.select().from(actions))[0]!.status).toBe("confirmed");
    expect(browser.posts).toHaveLength(1);
    await close();
  });
  it("never sends a trade the planner queued by itself: an accept or a proposal without Kyle's approval ends failed with approval-required and touches nothing", async () => {
    const { db, close } = await tradeLeague();
    await queued(db, "trade_respond", { ...sides, decision: "accept" }, "planner");
    await queued(db, "trade_propose", { ...sides, note: "hi" }, "planner");
    const rejectId = await queued(db, "trade_respond", { team: 3, give: [brissett.id], get: [], decision: "reject" }, "planner");
    const browser = new RecordedBrowser(pages());
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(report.results.filter((r) => r.actionId !== rejectId).map((r) => [r.outcome, r.note])).toEqual([["failed", "a trade is only sent after Kyle's own approval"], ["failed", "a trade is only sent after Kyle's own approval"]]);
    // A rejection is not a send, but trade replies are on Approve here: one Kyle did not approve himself does not run
    // either (audit BUG-044).
    expect(report.results.find((r) => r.actionId === rejectId)).toMatchObject({ outcome: "failed", note: expect.stringMatching(/needs Kyle's own approval/) });
    expect((await db.select().from(exceptions)).map((e) => [e.kind, e.blocks])).toEqual([["approval-required", false], ["approval-required", false], ["approval-required", false]]);
    expect(browser.posts).toEqual([]);
    await close();
  });
  it("runs a rejection Kyle approved: it is not a send (fails here only because no such offer is pending)", async () => {
    const { db, close } = await tradeLeague();
    const rejectId = await queued(db, "trade_respond", { team: 3, give: [brissett.id], get: [], decision: "reject" });
    const report = await executeSubmitted(db, new RecordedBrowser(pages()), { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(report.results.find((r) => r.actionId === rejectId)).toMatchObject({ outcome: "failed", note: expect.stringMatching(/no pending offer matches/) });
    await close();
  });
  it("never trades away a protected player, even with Kyle's approval, and fails a malformed payload", async () => {
    const { db, close } = await tradeLeague([brissett.id]);
    await queued(db, "trade_propose", sides);
    const badId = await queued(db, "trade_respond", { team: 3, give: [brissett.id], get: [otherId] });
    const browser = new RecordedBrowser(pages());
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(report.results[0]).toMatchObject({ type: "trade_propose", outcome: "failed", note: "would trade away a protected player" });
    expect(report.results[1]).toMatchObject({ actionId: badId, outcome: "failed", note: "payload needs a decision of accept or reject" });
    expect((await db.select().from(exceptions)).map((e) => [e.kind, e.blocks])).toEqual([["protected-player", false]]);
    expect(browser.posts).toEqual([]);
    await close();
  });
  it("accepts an offer Kyle approved, and marks an accept that the re-read still lists as failed with an unverified-write exception", async () => {
    const { db, close } = await tradeLeague();
    const okId = await queued(db, "trade_respond", { ...sides, decision: "accept" });
    const browser = new RecordedBrowser(pages(), (_u, body, p) => {
      expect(body.get("accept")).toBe("Accept Trade");
      p.set(url, renderTeamPage(team6, index));
    });
    const first = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(first.results).toEqual([{ actionId: okId, type: "trade_respond", outcome: "confirmed", note: expect.stringMatching(/accepted; the re-read no longer lists it/) }]);
    const stuckId = await queued(db, "trade_respond", { team: 3, give: [brissett.id], get: [otherId], decision: "accept", note: "again" });
    const stuck = new RecordedBrowser(pages(), () => "<html>ok</html>");
    const second = await executeSubmitted(db, stuck, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(second.results).toEqual([{ actionId: stuckId, type: "trade_respond", outcome: "failed", note: expect.stringMatching(/posted, the offer is still pending/) }]);
    expect((await db.select().from(exceptions)).map((e) => e.kind)).toEqual(["unverified-write"]);
    await close();
  });
  it("a holder whose lease another executor took while the trade's pages loaded sends nothing and marks nothing; the next holder sends it once", async () => {
    // The audit's lease-fencing question (Nov 24 2026): the lease is renewed right before every send, and a renewal never
    // takes a lease back, so a stalled holder stops there with nothing sent.
    const { db, close } = await tradeLeague();
    const id = await queued(db, "trade_respond", { ...sides, decision: "accept" });
    await acquireLease(db, "hypeseason", "pc:host:1");
    const stalled = new RecordedBrowser(pages());
    const get = stalled.get.bind(stalled);
    stalled.get = async (u) => {
      // The PC slept on the review page past the lease's 15 minutes; the cloud took the lease meanwhile.
      if (u === reviewUrl) await db.update(executorLeases).set({ holder: "cloud:run_9", expiresAt: new Date(Date.now() + 600_000) });
      return get(u);
    };
    const renew = (holder: string) => () => renewLease(db, "hypeseason", holder);
    await expect(executeSubmitted(db, stalled, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage, beforeMove: renew("pc:host:1"), beforePost: renew("pc:host:1") })).rejects.toBeInstanceOf(LeaseLostError);
    expect(stalled.posts).toEqual([]);
    expect((await history(db, id)).some((e) => (e.data as { sending?: unknown } | null)?.sending !== undefined)).toBe(false);
    expect((await db.select().from(actions))[0]!.status).toBe("submitted");
    // The holder now: one send, confirmed from its re-read. The stalled holder, back, finds nothing left to run.
    const cloud = new RecordedBrowser(pages(), (_u, _b, p) => void p.set(url, renderTeamPage(team6, index)));
    expect((await executeSubmitted(db, cloud, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage, beforeMove: renew("cloud:run_9"), beforePost: renew("cloud:run_9") })).results).toMatchObject([{ actionId: id, outcome: "confirmed" }]);
    expect(cloud.posts).toHaveLength(1);
    expect((await executeSubmitted(db, stalled, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage, beforeMove: renew("pc:host:1"), beforePost: renew("pc:host:1") })).considered).toBe(0);
    expect(stalled.posts).toEqual([]);
    await close();
  });
  it("marks a trade right before its send, and confirms one whose run ended after the post from the next pass's read (audit BUG-043)", async () => {
    const { db, close } = await tradeLeague();
    const id = await queued(db, "trade_respond", { ...sides, decision: "reject" });
    // The send: the mark is in the ledger before Yahoo gets the post.
    let markedFirst = false;
    const recorded = new RecordedBrowser(pages(), (_u, _b, p) => {
      p.set(url, renderTeamPage(team6, index));
    });
    const browser = {
      get: (u: string) => recorded.get(u),
      post: async (u: string, b: URLSearchParams) => {
        markedFirst = (await history(db, id)).some((e) => (e.data as { sending?: unknown } | null)?.sending === true && e.note === TRADE_SENDING_NOTE);
        return recorded.post(u, b);
      },
    };
    const sent = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(sent.results).toMatchObject([{ actionId: id, outcome: "confirmed", note: expect.stringMatching(/rejected; the re-read no longer lists it/) }]);
    expect(markedFirst).toBe(true);
    // A run killed between the post and its ledger write: the row is still submitted with the mark, Yahoo no longer
    // lists the offer. The next pass confirms it from its first read and sends nothing; the push says "nothing sent".
    const cutId = await queued(db, "trade_respond", { ...sides, decision: "reject", note: "cut off" });
    await recordNote(db, { actionId: cutId, status: "submitted", actor: "executor:pc", note: TRADE_SENDING_NOTE, data: { sending: true } });
    const next = new RecordedBrowser({ [url]: renderTeamPage(team6, index) });
    const report = await executeSubmitted(db, next, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(report.results).toEqual([{ actionId: cutId, type: "trade_respond", outcome: "confirmed", note: expect.stringMatching(/offer from team 3 rejected: no longer pending on Yahoo before any send.*nothing posted/) }]);
    expect(next.posts).toEqual([]);
    expect((await db.select().from(actions).where(eq(actions.id, cutId)))[0]!.status).toBe("confirmed");
    expect(await db.select().from(exceptions)).toEqual([]);
    // Without the mark, the same read is no answer of ours: failed as before, nothing sent.
    const plainId = await queued(db, "trade_respond", { ...sides, decision: "reject", note: "plain" });
    const plain = await executeSubmitted(db, new RecordedBrowser({ [url]: renderTeamPage(team6, index) }), { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(plain.results).toEqual([{ actionId: plainId, type: "trade_respond", outcome: "failed", note: expect.stringMatching(/no pending trade offer/) }]);
    await close();
  });
  it("a send that never left clears its mark, so an offer gone at the next pass is not confirmed as accepted (audit BUG-088)", async () => {
    const { db, close } = await tradeLeague();
    const id = await queued(db, "trade_respond", { ...sides, decision: "accept" });
    // The PC slept between the review page and the save: the post is refused before it leaves.
    const recorded = new RecordedBrowser(pages());
    const stale = {
      get: (u: string) => recorded.get(u),
      post: async () => {
        throw new NotPostedError("the form page was loaded 300 s ago; reload it before saving");
      },
    };
    await expect(executeSubmitted(db, stale, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage })).rejects.toBeInstanceOf(NotPostedError);
    const marks = (await history(db, id)).map((e) => (e.data as { sending?: unknown } | null)?.sending).filter((x) => typeof x === "boolean");
    expect(marks).toEqual([true, false]);
    // Next pass, 11 minutes later: the offer was withdrawn meanwhile. Not "accepted": the row fails as an ordinary miss.
    const gone = new RecordedBrowser({ [url]: renderTeamPage(team6, index) });
    const next = await executeSubmitted(db, gone, { leagueId: "hypeseason", ref, season: 2026, ruleset, index, realPageVerified: everyPage });
    expect(next.results).toEqual([{ actionId: id, type: "trade_respond", outcome: "failed", note: expect.stringMatching(/no pending trade offer/) }]);
    expect(gone.posts).toEqual([]);
    await close();
  });
});

describe("outcomePushes: what Kyle hears after the moves", () => {
  it("saved moves by their summaries; a save the re-read does not show; a move refused before anything was sent; held says nothing", () => {
    const summaries = new Map([["a1", "Set lineup: Caleb Williams BN→QB"]]);
    const pushes = outcomePushes(
      [
        { actionId: "a1", type: "set_lineup", outcome: "confirmed", note: "saved and re-read" },
        { actionId: "a2", type: "add_drop", outcome: "confirmed", note: "saved and re-read" },
        { actionId: "a3", type: "set_lineup", outcome: "failed", note: "posted, but the re-read failed" },
        { actionId: "a4", type: "waiver_claim", outcome: "failed", note: "player not on the list" },
        { actionId: "a5", type: "set_lineup", outcome: "held", note: "Yahoo would not show the page" },
      ],
      summaries,
      "PC",
    );
    expect(pushes.map((p) => p.title)).toEqual(["Saved on Yahoo: 2 moves", "PC: a save could not be confirmed", "PC: an approved move was not made"]);
    expect(pushes[0]!.body).toBe("✓ Set lineup: Caleb Williams BN→QB\n✓ add/drop\nPC, checked on Yahoo's page after the save.");
    expect(pushes[2]!.body).toMatch(/^waiver_claim: player not on the list\. Nothing was posted/);
    expect(outcomePushes([{ actionId: "a5", type: "set_lineup", outcome: "held", note: "…" }], summaries, "PC")).toEqual([]);
  });
  it("a move already on Yahoo is marked so, and a move on Yahoo whose ledger row had moved on is told too (audit BUG-043)", () => {
    const summaries = new Map([["a1", "Set lineup: Caleb Williams BN→QB"]]);
    const mixed = outcomePushes(
      [
        { actionId: "a1", type: "set_lineup", outcome: "confirmed", note: "saved and re-read: 40900 BN->QB" },
        { actionId: "a2", type: "add_drop", outcome: "confirmed", note: "added x, dropped y; already on Yahoo before any save (an earlier save of this move, or made by hand), nothing posted" },
      ],
      summaries,
      "PC",
    );
    expect(mixed).toEqual([{ title: "Saved on Yahoo: 2 moves", body: "✓ Set lineup: Caleb Williams BN→QB\n✓ add/drop (already on Yahoo, nothing sent)\nPC, checked on Yahoo's page after the save.", priority: 3 }]);
    const lineupSet = outcomePushes([{ actionId: "a1", type: "set_lineup", outcome: "confirmed", note: "already set on Yahoo (re-read matched, nothing posted)" }], summaries, "Cloud browser");
    expect(lineupSet.map((p) => p.title)).toEqual(["Already on Yahoo: lineup"]);
    const movedOn = outcomePushes([{ actionId: "a3", type: "add_drop", outcome: "skipped", note: "Yahoo shows the transaction, but the ledger row was no longer submitted (status is cancelled)" }], summaries, "PC");
    expect(movedOn).toEqual([{ title: "PC: on Yahoo, but the ledger row had changed", body: expect.stringMatching(/^add\/drop: Yahoo shows the transaction, but the ledger row was no longer submitted \(status is cancelled\)\. Yahoo's page shows the move/), priority: 4 }]);
    // Other skips (paused, blocked, finished elsewhere) say nothing, as before.
    expect(outcomePushes([{ actionId: "a4", type: "add_drop", outcome: "skipped", note: "paused" }], summaries, "PC")).toEqual([]);
    // A lineup replaced by a newer approved one is told (audit BUG-191); one whose row had already moved on is not.
    expect(outcomePushes([{ actionId: "a1", type: "set_lineup", outcome: "skipped", note: "superseded by b2" }], summaries, "PC").map((p) => p.title)).toEqual(["PC: an older approved lineup was not saved"]);
    expect(outcomePushes([{ actionId: "a1", type: "set_lineup", outcome: "skipped", note: "superseded by b2, could not expire (status-mismatch)" }], summaries, "PC")).toEqual([]);
    // An approved move that expired at the week rollover is told too (audit BUG-109).
    const ended = outcomePushes([{ actionId: "a4", type: "add_drop", outcome: "skipped", note: "expired: week 8 is over" }], summaries, "PC");
    expect(ended).toHaveLength(1);
    expect(ended[0]!.title).toBe("PC: an approved move was not made: the week ended");
    expect(ended[0]!.body).toMatch(/week 8 is over/);
  });
  it("moveSummaries reads each row's explanation summary", async () => {
    const { db, close } = await league("recommend");
    const id = await submitted(db, "set_lineup", { lineup: swapped }, undefined, { summary: "Set lineup: Caleb Williams BN→QB" });
    const plain = await submitted(db, "move_to_ir", { playerId: brissett.id });
    expect(await moveSummaries(db, [id, plain])).toEqual(new Map([[id, "Set lineup: Caleb Williams BN→QB"]]));
    await close();
  });
});
