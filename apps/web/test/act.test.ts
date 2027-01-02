import { describe, expect, it } from "vitest";
import { WAIVER_CLAIM_NOTE } from "@fa/core";
import { type TradeNote, history, leagues, recordIntent, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { claimStates, claimStatesFrom } from "../lib/claims";
import { DONE_UNDO_HINT, decideFromSite, ladderCheck, refusedText, screenDecision, undoDoneFromSite } from "../lib/decide";
import { readFlash, safeBack, withFlash } from "../lib/flash";
import { actorLabel } from "../lib/format";
import { ladderTypes, levelOptions, parseLadderForm, pauseTypes } from "../lib/ladder-form";
import { isEmptyPreferencesEdit, parsePreferencesForm, tradeNoteKey } from "../lib/preferences-form";

/** A FormData-like source with repeated keys. */
function form(entries: Array<[string, string]>) {
  return { get: (n: string) => entries.find(([k]) => k === n)?.[1] ?? null, getAll: (n: string) => entries.filter(([k]) => k === n).map(([, v]) => v) };
}

describe("Approve / Reject / Done from the site", () => {
  async function setup() {
    const h = await openMemoryDb();
    // Lineups on the ladder (recommend), trade replies off it (unset): Approve is honoured only for the first.
    await h.db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo", settings: { automation: { set_lineup: "recommend" } } });
    const move = async (n: number, to: "awaiting_approval" | "alerted" | "proposed", type: "set_lineup" | "trade_respond" = "set_lineup") => {
      const r = await recordIntent(h.db, { leagueId: "hypeseason", period: { season: 2026, week: 8 }, type, payload: { n }, actor: "planner" });
      if (to !== "proposed") await transition(h.db, { actionId: r.action.id, from: "proposed", to, actor: "notifier" });
      return r.action.id;
    };
    return { ...h, move };
  }

  it("refuses an Approve once the approval has expired, and leaves the row as it is (audit BUG-148)", async () => {
    const { db, close } = await setup();
    let woken = 0;
    const wake = async (_db: unknown, ids: readonly string[]) => ((woken += ids.length), { woken: [...ids], failed: [] });
    const now = new Date("2026-11-20T03:00:00Z");
    const rec = async (n: number, approvalExpiresAt: Date) => {
      const r = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 8 }, type: "set_lineup", payload: { n }, actor: "planner", approvalExpiresAt });
      await transition(db, { actionId: r.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
      return r.action.id;
    };
    const late = await rec(1, new Date("2026-11-20T02:30:00Z"));
    const r = await decideFromSite(db, { actionId: late, decision: "approve", now }, { wake });
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/^Not approved: the time to approve this move ran out/);
    expect((await history(db, late)).at(-1)!.toStatus).toBe("awaiting_approval");
    expect(woken).toBe(0);
    // Skip still works on it, and an approval still in time is approved.
    expect((await decideFromSite(db, { actionId: late, decision: "reject", now }, { wake })).ok).toBe(true);
    const inTime = await rec(2, new Date("2026-11-20T04:00:00Z"));
    expect((await decideFromSite(db, { actionId: inTime, decision: "approve", now }, { wake })).text).toMatch(/^Approved/);
    await close();
  });

  it("refuses an Approve of an NFL move from a season that is over (audit BUG-056)", async () => {
    const { db, close, move } = await setup();
    const waiting = await move(1, "awaiting_approval"); // 2026 week 8
    // January belongs to the 2026 season: still approvable then. From March it is the 2027 season's.
    expect((await screenDecision(db, [waiting], "approve", new Date("2027-01-05T18:00:00Z"))).refused).toEqual([]);
    const later = await screenDecision(db, [waiting], "approve", new Date("2027-08-20T18:00:00Z"));
    expect(later.refused).toEqual([{ actionId: waiting, text: "Not approved: this move is for the 2026 season, which is over, so no executor would make it. Skip it." }]);
    expect((await decideFromSite(db, { actionId: waiting, decision: "approve", now: new Date("2027-08-20T18:00:00Z") })).text).toMatch(/2026 season, which is over/);
    await close();
  });

  it("offers Approve only where the ladder in force lets an executor run the type; otherwise Done / Skip (audit BUG-012)", async () => {
    const { db, close, move } = await setup();
    const wake = async (_db: unknown, ids: readonly string[]) => ({ woken: [...ids], failed: [] });
    const can = await ladderCheck(db, ["hypeseason"]);
    expect([can("hypeseason", "set_lineup"), can("hypeseason", "trade_respond"), can("elsewhere", "set_lineup")]).toEqual([true, false, false]);
    // A plan reply the waiver run left `proposed`, while trade replies are off the ladder: Approve is refused, nothing moves.
    const reply = await move(10, "proposed", "trade_respond");
    const refused = await decideFromSite(db, { actionId: reply, decision: "approve" }, { wake });
    expect(refused.ok).toBe(false);
    expect(refused.text).toMatch(/^Not approved: this kind of move is not on the ladder \(level unset\)/);
    expect((await history(db, reply)).map((e) => e.toStatus)).toEqual(["proposed"]);
    // Done: made by hand, through `alerted` (the only status Done takes).
    expect(await decideFromSite(db, { actionId: reply, decision: "done" }, { wake })).toEqual({ ok: true, text: `Marked done: you made it yourself.${DONE_UNDO_HINT}` });
    expect((await history(db, reply)).map((e) => [e.toStatus, e.actor])).toEqual([["proposed", "planner"], ["alerted", "kyle:site"], ["reported_done", "kyle:site"]]);
    // A reply alerted for Approve before its type left the ladder: Done works from there too.
    const late = await move(11, "awaiting_approval", "trade_respond");
    expect((await decideFromSite(db, { actionId: late, decision: "done" }, { wake })).ok).toBe(true);
    expect((await history(db, late)).at(-1)).toMatchObject({ fromStatus: "alerted", toStatus: "reported_done" });
    // Skip still works on a row off the ladder.
    const skip = await move(12, "proposed", "trade_respond");
    expect(await decideFromSite(db, { actionId: skip, decision: "reject" }, { wake })).toEqual({ ok: true, text: "Rejected: it will not be made." });
    await close();
  });

  it("Undo takes back a Done tapped in the last 24 hours and the card is back; anything else says why (audit U-08)", async () => {
    const { db, close, move } = await setup();
    const wake = async (_db: unknown, ids: readonly string[]) => ({ woken: [...ids], failed: [] });
    expect(DONE_UNDO_HINT).toBe(" Tapped it by mistake? You can undo it within 24 hours on the move's page on the site.");
    const a = await move(30, "alerted");
    expect((await decideFromSite(db, { actionId: a, decision: "done" }, { wake })).ok).toBe(true);
    expect(await undoDoneFromSite(db, { actionId: a })).toEqual({ ok: true, text: "Undone: it is back on your to-do, not made yet." });
    expect((await history(db, a)).at(-1)).toMatchObject({ fromStatus: "reported_done", toStatus: "alerted", actor: "kyle:site", note: "Done undone on the site: not made after all, back on the to-do" });
    // A second Undo: nothing to take back; the card waits for Done or Skip again.
    expect(await undoDoneFromSite(db, { actionId: a })).toEqual({ ok: false, text: "Nothing to undo: it is already on your to-do, not made yet." });
    const late = await move(31, "alerted");
    await decideFromSite(db, { actionId: late, decision: "done" }, { wake });
    expect((await undoDoneFromSite(db, { actionId: late, now: new Date(Date.now() + 25 * 3_600_000) })).text).toMatch(/^Not undone: Undo is open for 24 hours after your Done, and you tapped it /);
    const notHis = await move(32, "alerted");
    await transition(db, { actionId: notHis, from: "alerted", to: "reported_done", actor: "claude:chat" });
    expect(await undoDoneFromSite(db, { actionId: notHis })).toEqual({ ok: false, text: "Not undone: only a Done you tapped yourself can be undone." });
    expect(await undoDoneFromSite(db, { actionId: "00000000-0000-4000-8000-000000000000" })).toEqual({ ok: false, text: "That move no longer exists." });
    await close();
  });

  it("Cancel withdraws an approved move no executor has run yet (audit BUG-014)", async () => {
    const { db, close, move } = await setup();
    const a = await move(20, "awaiting_approval");
    await decideFromSite(db, { actionId: a, decision: "approve" }, { wake: async () => ({ woken: [], failed: [] }) });
    const r = await decideFromSite(db, { actionId: a, decision: "reject" });
    expect(r).toMatchObject({ ok: true, text: expect.stringMatching(/^Cancelled: the approved move will not be made/) });
    expect((await history(db, a)).at(-1)).toMatchObject({ fromStatus: "submitted", toStatus: "cancelled", actor: "kyle:site" });
    // Once settled, a second Cancel says so.
    expect((await decideFromSite(db, { actionId: a, decision: "reject" })).text).toBe("That move was already handled: it is cancelled.");
    await close();
  });

  it("takes the same ledger step as the alert's buttons, as Kyle on the site, and starts the executor on an Approve", async () => {
    const { db, close, move } = await setup();
    const a = await move(1, "awaiting_approval");
    const woken: string[][] = [];
    const wake = async (_db: unknown, ids: readonly string[]) => (woken.push([...ids]), { woken: [...ids], failed: [] });
    expect(await decideFromSite(db, { actionId: a, decision: "approve" }, { wake })).toEqual({ ok: true, text: "Approved. Saving it now; a push follows when the platform confirms it." });
    expect(woken).toEqual([[a]]);
    expect((await history(db, a)).at(-1)).toMatchObject({ fromStatus: "awaiting_approval", toStatus: "submitted", actor: "kyle:site" });
    // A second Approve (or the alert's after the site's) changes nothing and says why.
    expect(await decideFromSite(db, { actionId: a, decision: "approve" }, { wake })).toEqual({ ok: false, text: "That move was already handled: it is approved, waiting to run." });
    const noToken = await move(2, "awaiting_approval");
    // Nothing woke it and no executor has ever run (no lease): the answer says so (Nov 22 2026, "Warn me right away").
    expect((await decideFromSite(db, { actionId: noToken, decision: "approve" }, { wake: async () => ({ woken: [], failed: [] }) })).text).toBe("Approved. It runs at the executor's next pass. No executor pass is on record: nothing saves it until the PC loop runs. Start it, or make the move yourself.");
    const byHand = await move(3, "alerted");
    expect(await decideFromSite(db, { actionId: byHand, decision: "done" }, { wake })).toEqual({ ok: true, text: `Marked done: you made it yourself.${DONE_UNDO_HINT}` });
    const skipped = await move(4, "alerted");
    expect(await decideFromSite(db, { actionId: skipped, decision: "reject" }, { wake })).toEqual({ ok: true, text: "Rejected: it will not be made." });
    expect((await history(db, skipped)).at(-1)).toMatchObject({ toStatus: "cancelled", actor: "kyle:site" });
    expect(await decideFromSite(db, { actionId: "missing", decision: "approve" }, { wake })).toEqual({ ok: false, text: "That move no longer exists." });
    expect(woken).toEqual([[a]]);
    await close();
  });

  it("screens a token's moves with the one pre-check the link and Slack share (audit BUG-198)", async () => {
    const { db, close, move } = await setup();
    const lineup = await move(30, "awaiting_approval");
    const reply = await move(31, "awaiting_approval", "trade_respond");
    const now = new Date();
    const s = await screenDecision(db, [lineup, reply, "missing", lineup], "approve", now);
    expect(s.allowed).toEqual([lineup, "missing"]);
    expect(s.refused).toEqual([{ actionId: reply, text: expect.stringMatching(/^Not approved: this kind of move is not on the ladder \(level unset\)/) }]);
    // Reject and Done are never screened.
    expect(await screenDecision(db, [lineup, reply], "reject", now)).toEqual({ allowed: [lineup, reply], refused: [] });
    expect(refusedText([])).toBe("");
    expect(refusedText(s.refused)).toBe(s.refused[0]!.text);
    expect(refusedText([...s.refused, { text: s.refused[0]!.text }])).toMatch(/^2 moves not approved\. Not approved: this kind/);
    await close();
  });
});

describe("the forms' answers", () => {
  it("sends Kyle back to a path on this site only, with a one-line answer", () => {
    expect(safeBack("/l/hypeseason?flash=old")).toBe("/l/hypeseason");
    expect(safeBack("https://evil.example/")).toBe("/");
    expect(safeBack("//evil.example/")).toBe("/");
    expect(safeBack(null, "/l/hawks")).toBe("/l/hawks");
    const url = withFlash("/l/hypeseason", "good", "Approved. It runs at the executor's next pass.");
    const q = Object.fromEntries(new URLSearchParams(url.split("?")[1]));
    expect(readFlash(q)).toEqual({ text: "Approved. It runs at the executor's next pass.", tone: "good" });
    expect(readFlash({ flash: "x", tone: "weird" })?.tone).toBe("good");
    expect(readFlash({})).toBeUndefined();
  });
  it("says who took each ledger step in plain words", () => {
    expect(actorLabel("kyle:site")).toBe("you, on the site");
    expect(actorLabel("kyle:link")).toBe("you, from the alert");
    expect(actorLabel("policy:auto")).toBe("automatic (level auto)");
    expect(actorLabel("executor:yahoo-cloud")).toBe("the cloud browser on Yahoo");
    expect(actorLabel("planner:hawks")).toBe("the planner");
  });
});

describe("the ladder and pause forms", () => {
  it("offers the site's levels, keeps an automatic one selectable only while it is in force, and sends only changes", () => {
    expect(levelOptions("recommend")).toEqual(["off", "observe", "recommend"]);
    expect(levelOptions("auto")).toEqual(["off", "observe", "recommend", "auto"]);
    expect(ladderTypes("nba")).toEqual(["set_lineup"]);
    expect(ladderTypes("nfl")).not.toContain("trade_propose");
    // The baseball team (Dec 11 2026): the offseason autopilot's moves on its ladder, and the trade pitches to pause.
    expect(ladderTypes("mlb")).toEqual(["fa_bid", "tender", "restructure"]);
    expect(pauseTypes("mlb")).toEqual(["fa_bid", "tender", "restructure", "trade_propose"]);
    expect(pauseTypes("nfl")).toContain("trade_propose");
    const inForce = { set_lineup: "auto", add: "observe" };
    expect(parseLadderForm(form([["level-set_lineup", "auto"], ["level-add", "observe"], ["level-drop", "off"]]), inForce, ladderTypes("nfl"))).toEqual({});
    expect(parseLadderForm(form([["level-set_lineup", "recommend"], ["level-add", "observe"], ["level-waiver_claim", "recommend"]]), inForce, ladderTypes("nfl"))).toEqual({ set_lineup: "recommend", waiver_claim: "recommend" });
  });
});

describe("the preferences form", () => {
  const now = {
    protectedPlayers: [{ id: "00-caleb", name: "Caleb Williams", note: "untouchable" }],
    hiddenPickupPositions: ["QB"],
    declinedTrades: [{ give: ["Justin Herbert"], get: ["Trey McBride"], date: "2026-09-24" }, { team: 3, note: "no" }],
    pendingTrades: [],
    valuableMargin: undefined,
    stashMargin: 8,
  };
  const candidates = new Map([["00-caleb", "Caleb Williams"], ["00-jeanty", "Ashton Jeanty"]]);
  const untouched: Array<[string, string]> = [["protect", "00-caleb"], ["hide", "QB"], ["valuable-margin", ""], ["stash-margin", "8"]];

  it("saving the form untouched changes nothing", () => {
    expect(isEmptyPreferencesEdit(parsePreferencesForm(form(untouched), now, candidates, "2026-10-27"))).toBe(true);
  });
  it("sends only what changed: ticks from the roster (keeping a note), positions, margins, removed and added trade notes", () => {
    const edit = parsePreferencesForm(
      form([["protect", "00-caleb"], ["protect", "00-jeanty"], ["protect", "00-stranger"], ["hide", "QB"], ["hide", "K"], ["valuable-margin", "12"], ["stash-margin", ""], ["remove-declined", tradeNoteKey(now.declinedTrades[1]!)], ["new-list", "pending"], ["new-team", "7"], ["new-give", "Kyren Williams, "], ["new-get", "James Cook"], ["new-note", "sent Oct 27"]]),
      now,
      candidates,
      "2026-10-27",
    );
    expect(edit).toEqual({
      protectedPlayers: [{ id: "00-caleb", name: "Caleb Williams", note: "untouchable" }, { id: "00-jeanty", name: "Ashton Jeanty" }],
      hiddenPickupPositions: ["QB", "K"],
      valuableMargin: 12,
      stashMargin: null,
      declinedTrades: [{ give: ["Justin Herbert"], get: ["Trey McBride"], date: "2026-09-24" }],
      pendingTrades: [{ team: 7, give: ["Kyren Williams"], get: ["James Cook"], date: "2026-10-27", note: "sent Oct 27" }],
    });
  });
  it("removes a trade note by what it says, so a double-submit never removes the next one (audit BUG-197)", () => {
    const [a, b] = now.declinedTrades as [TradeNote, TradeNote];
    const tick: Array<[string, string]> = [...untouched, ["remove-declined", tradeNoteKey(a)]];
    // The first submit removes A; the second, read against the list as stored then ([B]), removes nothing.
    const first = parsePreferencesForm(form(tick), now, candidates, "2026-10-27");
    expect(first).toEqual({ declinedTrades: [b] });
    expect(parsePreferencesForm(form(tick), { ...now, declinedTrades: first.declinedTrades! }, candidates, "2026-10-27")).toEqual({});
    // A page drawn before this fix posts an index: it matches no note and removes nothing.
    expect(parsePreferencesForm(form([...untouched, ["remove-declined", "0"]]), now, candidates, "2026-10-27")).toEqual({});
    // Only an exact match: the same give and get with another date is another note.
    expect(tradeNoteKey({ ...a, date: "2026-09-25" })).not.toBe(tradeNoteKey(a));
    expect(tradeNoteKey({ get: a.get, give: a.give, date: a.date })).toBe(tradeNoteKey(a));
  });
  it("unticking everyone clears the protection; it never protects a player it cannot name", () => {
    expect(parsePreferencesForm(form([["hide", "QB"], ["stash-margin", "8"]]), now, candidates, "2026-10-27")).toEqual({ protectedPlayers: [] });
    expect(parsePreferencesForm(form([...untouched, ["protect", "00-nobody"]]), now, candidates, "2026-10-27")).toEqual({});
  });
});

describe("waiver claims on the Activity pages", () => {
  it("loads my roster from each import after the claim, on a real database", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
    const at = new Date("2026-10-27T03:00:00Z");
    const roster = (ids: string[]) => ({ rosters: { "6": ids.map((id) => ({ id, name: id, slot: "BN" })), "3": [{ id: "new", name: "new", slot: "BN" }] } });
    await db.insert(snapshots).values([
      { id: "s0", leagueId: "hypeseason", source: "yahoo", kind: "roster-import", periodKey: "2026-w08", fetchedAt: new Date("2026-10-26T12:00:00Z"), sha256: "a", payload: roster(["new"]) },
      { id: "s1", leagueId: "hypeseason", source: "yahoo", kind: "roster-import", periodKey: "2026-w08", fetchedAt: new Date("2026-10-28T12:00:00Z"), sha256: "b", payload: roster(["new"]) },
    ]);
    const row = { id: "c1", leagueId: "hypeseason", type: "add_drop", payload: { add: "new", drop: "old" }, status: "confirmed" };
    const events = [{ actionId: "c1", toStatus: "confirmed", note: WAIVER_CLAIM_NOTE, at }];
    const reg = [{ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo", platformLeagueId: null, platformTeamId: null, timezone: "America/Los_Angeles", registry: { mode: "recommend", myTeam: 6, rulesetPath: "x", fitPath: null, teamNames: {}, schedule: {} } }] as const;
    expect(await claimStates(db, [row], events, reg as never)).toEqual(new Map([["c1", "won"]]));
    // Only team 6's roster counts: another team holding the player is not my claim won.
    await db.delete(snapshots);
    await db.insert(snapshots).values({ id: "s2", leagueId: "hypeseason", source: "yahoo", kind: "roster-import", periodKey: "2026-w08", fetchedAt: new Date("2026-10-31T12:00:00Z"), sha256: "c", payload: roster(["old"]) });
    expect(await claimStates(db, [row], events, reg as never)).toEqual(new Map([["c1", "lost"]]));
    await close();
  });

  it("reads a confirmed claim as pending, won or lost from the imports, and leaves other moves alone", () => {
    const at = new Date("2026-10-27T03:00:00Z");
    const rows = [
      { id: "c1", leagueId: "hypeseason", type: "add_drop", payload: { add: "new", drop: "old" }, status: "confirmed" },
      { id: "c2", leagueId: "hypeseason", type: "waiver_claim", payload: { add: "other" }, status: "confirmed" },
      { id: "l1", leagueId: "hypeseason", type: "set_lineup", payload: {}, status: "confirmed" },
      { id: "p1", leagueId: "hypeseason", type: "add_drop", payload: { add: "x" }, status: "confirmed" },
    ];
    const events = [
      { actionId: "c1", toStatus: "confirmed", note: `${WAIVER_CLAIM_NOTE}: Yahoo lists it`, at },
      { actionId: "c2", toStatus: "confirmed", note: WAIVER_CLAIM_NOTE, at },
      { actionId: "l1", toStatus: "confirmed", note: "saved and re-read", at },
      { actionId: "p1", toStatus: "confirmed", note: "added x; re-read shows it", at },
    ];
    const imports = new Map([["hypeseason", [{ fetchedAt: new Date("2026-10-28T12:00:00Z"), roster: [{ id: "new", slot: "BN" }] }]]]);
    expect(claimStatesFrom(rows, events, imports)).toEqual(new Map([["c1", "won"], ["c2", "pending"]]));
    const later = new Map([["hypeseason", [{ fetchedAt: new Date("2026-10-31T12:00:00Z"), roster: [{ id: "old", slot: "BN" }] }]]]);
    expect(claimStatesFrom(rows, events, later)).toEqual(new Map([["c1", "lost"], ["c2", "lost"]]));
  });
});
