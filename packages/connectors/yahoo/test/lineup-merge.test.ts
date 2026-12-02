import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScrape, rosterFromScrape, type ScrapeRow } from "@fa/connector-manual";
import { actionEvents, leagues, recordIntent, snapshots, transition } from "@fa/db";
import { eq } from "drizzle-orm";
import { openMemoryDb } from "@fa/db/testing";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset, type SlotAssignment } from "@fa/rules";
import { NOT_IN_READ, RecordedBrowser, describeMergeConflict, executeSubmitted, mergeApprovedLineup, planBase, setLineup, teamPageUrl } from "../src/index";
import { renderTeamPage } from "./synthetic";

const lineup = (rows: Array<[string, string]>): SlotAssignment[] => rows.map(([slot, playerId]) => ({ slot, playerId }));

// Week 8, Sun Nov 1 2026, from the ledger and the roster imports (Supabase): the 8:13 AM PST read the 11:35 AM plan
// was built on, the lineup Kyle approved at 12:55 PM, and Yahoo's lineup after Kyle's own edits before the 10 AM games.
const W8 = {
  murray: "00-0035228", jeanty: "00-0040122", hubbard: "00-0036555", chase: "00-0036900", egbuka: "00-0040129", andrews: "00-0034753",
  worthy: "00-0039894", kyren: "00-0037840", sutton: "00-0034348", caleb: "00-0039918", juwan: "00-0036040", evans: "00-0031408",
  rice: "00-0039067", allgeier: "00-0037263", shrader: "00-0039576", den: "DEF:DEN",
};
const w8Base = lineup([
  ["QB", W8.murray], ["RB", W8.jeanty], ["RB", W8.hubbard], ["WR", W8.chase], ["WR", W8.egbuka], ["TE", W8.andrews], ["W/T", W8.worthy], ["W/R", W8.kyren],
  ["BN", W8.sutton], ["BN", W8.caleb], ["BN", W8.juwan], ["BN", W8.evans], ["BN", W8.rice], ["BN", W8.allgeier], ["K", W8.shrader], ["DEF", W8.den],
]);
const w8Approved = w8Base.map((a) => (a.playerId === W8.worthy ? { ...a, slot: "BN" } : a.playerId === W8.rice ? { ...a, slot: "W/T" } : a));
const w8Yahoo = lineup([
  ["QB", W8.murray], ["RB", W8.jeanty], ["RB", W8.hubbard], ["WR", W8.chase], ["WR", W8.rice], ["TE", W8.andrews], ["W/T", W8.sutton], ["W/R", W8.kyren],
  ["BN", W8.worthy], ["BN", W8.egbuka], ["BN", W8.caleb], ["BN", W8.juwan], ["BN", W8.evans], ["BN", W8.allgeier], ["K", W8.shrader], ["DEF", W8.den],
]);
// Locked at 12:56 PM PST: the 10 AM games and Thursday's.
const w8Locked = new Set([W8.murray, W8.jeanty, W8.hubbard, W8.chase, W8.egbuka, W8.andrews, W8.allgeier, W8.shrader]);
const w8Names: Record<string, string> = { [W8.rice]: "Rashee Rice", [W8.egbuka]: "Emeka Egbuka", [W8.sutton]: "Courtland Sutton", [W8.worthy]: "Xavier Worthy" };

describe("mergeApprovedLineup", () => {
  it("replays Week 8: the plan's change overlaps Kyle's own edits, so nothing moves and Egbuka (locked) is never touched", () => {
    const m = mergeApprovedLineup({ base: w8Base, wanted: w8Approved, live: w8Yahoo, locked: w8Locked });
    expect(m.ok).toBe(false);
    if (m.ok) return;
    // Worthy to the bench is already done; Rice is where Kyle put him (WR), not where the plan wanted (W/T).
    expect(m.conflicts).toEqual([{ playerId: W8.rice, why: "moved-on-yahoo", base: "BN", wanted: "W/T", live: "WR" }]);
    expect(m.conflicts.map((c) => c.playerId)).not.toContain(W8.egbuka);
    expect(m.ownEdits).toEqual(expect.arrayContaining([
      { playerId: W8.egbuka, from: "WR", to: "BN" }, { playerId: W8.rice, from: "BN", to: "WR" },
      { playerId: W8.sutton, from: "BN", to: "W/T" }, { playerId: W8.worthy, from: "W/T", to: "BN" },
    ]));
    expect(m.ownEdits).toHaveLength(4);
    const note = describeMergeConflict(m, (id) => w8Names[id] ?? id);
    expect(note).toMatch(/^not saved: /);
    expect(note).toContain("Rashee Rice: you moved him BN→WR on Yahoo; the plan wanted W/T");
    expect(note).toContain("Emeka Egbuka WR→BN");
  });
  it("makes the plan's changes on top of Kyle's own edits when they do not overlap, and leaves a locked row alone", () => {
    // Kyle benched Egbuka (locked now) and started Sutton; the plan, built before that, swaps Worthy and Rice.
    const live = w8Base.map((a) => (a.playerId === W8.egbuka ? { ...a, slot: "BN" } : a.playerId === W8.sutton ? { ...a, slot: "WR" } : a));
    const m = mergeApprovedLineup({ base: w8Base, wanted: w8Approved, live, locked: w8Locked });
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    expect(m.apply).toEqual([{ playerId: W8.worthy, from: "W/T", to: "BN" }, { playerId: W8.rice, from: "BN", to: "W/T" }]);
    const slot = new Map(m.lineup.map((a) => [a.playerId, a.slot]));
    expect([slot.get(W8.egbuka), slot.get(W8.sutton), slot.get(W8.rice), slot.get(W8.worthy)]).toEqual(["BN", "WR", "W/T", "BN"]);
    expect(m.lineup).toHaveLength(live.length);
    expect(m.ownEdits).toEqual([{ playerId: W8.egbuka, from: "WR", to: "BN" }, { playerId: W8.sutton, from: "BN", to: "WR" }]);
  });
  it("counts a change Kyle already made himself as done, and with no edits at all is the approved lineup", () => {
    const same = mergeApprovedLineup({ base: w8Base, wanted: w8Approved, live: w8Base, locked: new Set() });
    expect(same).toMatchObject({ ok: true, ownEdits: [], alreadySet: [] });
    if (same.ok) expect(new Map(same.lineup.map((a) => [a.playerId, a.slot]))).toEqual(new Map(w8Approved.map((a) => [a.playerId, a.slot])));
    const done = mergeApprovedLineup({ base: w8Base, wanted: w8Approved, live: w8Approved, locked: w8Locked });
    expect(done).toMatchObject({ ok: true, apply: [], alreadySet: [W8.worthy, W8.rice] });
  });
  it("saves nothing when a change would move a locked player or one no longer on the roster", () => {
    const benchEgbuka = w8Base.map((a) => (a.playerId === W8.egbuka ? { ...a, slot: "BN" } : a.playerId === W8.rice ? { ...a, slot: "WR" } : a));
    const locked = mergeApprovedLineup({ base: w8Base, wanted: benchEgbuka, live: w8Base, locked: w8Locked });
    expect(locked).toMatchObject({ ok: false, conflicts: [{ playerId: W8.egbuka, why: "locked", base: "WR", wanted: "BN", live: "WR" }] });
    const dropped = w8Base.filter((a) => a.playerId !== W8.rice).concat([{ slot: "BN", playerId: "00-0099999" }]);
    const gone = mergeApprovedLineup({ base: w8Base, wanted: w8Approved, live: dropped, locked: new Set() });
    expect(gone).toMatchObject({ ok: false, conflicts: [{ playerId: W8.rice, why: "gone", base: "BN", wanted: "W/T" }] });
    if (!gone.ok) expect(gone.ownEdits).toEqual([{ playerId: "00-0099999", from: NOT_IN_READ, to: "BN" }]);
  });
});

const root = new URL("../../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const scrape = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
const team6 = scrape.filter((r) => r.team === 6);
const ref = { leagueId: "751011", team: 6 };
const period = { season: 2026, week: 5 };
const url = teamPageUrl(ref, 6, 5);
const read = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: scrape, ruleset, index });
const byName = (n: string) => read.players.find((p) => p.name === n)!;
const egbuka = byName("Emeka Egbuka");
const rice = byName("Rashee Rice");
const juwan = byName("Juwan Johnson");
const worthy = byName("Xavier Worthy");
const withSlots = (rows: ScrapeRow[], changes: Record<string, string>): ScrapeRow[] => rows.map((r) => (changes[r.yahooId] ? { ...r, slot: changes[r.yahooId]! } : r));
const moved = (base: SlotAssignment[], changes: Record<string, string>) => base.map((a) => (changes[a.playerId] ? { ...a, slot: changes[a.playerId]! } : a));

// The plan, built on the read: Worthy into W/T for Juwan Johnson; Egbuka stays at WR as the read showed him.
const planned = moved(read.lineup, { [juwan.id]: "BN", [worthy.id]: "W/T" });
// Kyle's own edit on Yahoo after the read, before Egbuka's game: Egbuka (out) benched, Rice to WR. Egbuka is locked now.
const kyleRows = withSlots(team6, { [egbuka.yahooId!]: "BN", [rice.yahooId!]: "WR" });
const lockedNow = { locked: new Set([egbuka.yahooId!]) };

describe("setLineup with the plan's base", () => {
  it("saves only the plan's changes and keeps Kyle's own edits, where the whole lineup would have touched a locked row", async () => {
    // Without the base, today's whole-lineup save fails on Egbuka's locked row, as on Sun Nov 1.
    const old = new RecordedBrowser({ [url]: renderTeamPage(kyleRows, index, lockedNow) });
    expect(await setLineup(old, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: planned })).toMatchObject({ outcome: "failed", posted: false, reason: "a wanted move touches a locked row" });

    const after = renderTeamPage(withSlots(kyleRows, { [juwan.yahooId!]: "BN", [worthy.yahooId!]: "W/T" }), index, lockedNow);
    const browser = new RecordedBrowser({ [url]: renderTeamPage(kyleRows, index, lockedNow) }, (_u, body, pages) => {
      expect(body.get(`pos[${juwan.yahooId}]`)).toBe("BN");
      expect(body.get(`pos[${worthy.yahooId}]`)).toBe("W/T");
      expect(body.get(`pos[${rice.yahooId}]`)).toBe("WR"); // posted back as Yahoo shows it
      expect(body.get(`pos[${egbuka.yahooId}]`) ?? "BN").toBe("BN"); // locked: left where Kyle put him
      pages.set(url, after);
    });
    const r = await setLineup(browser, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: planned, base: read.lineup });
    expect(r.outcome).toBe("confirmed");
    if (r.outcome !== "confirmed") return;
    expect(r.posted).toBe(true);
    expect(r.moves.map((m) => m.key).sort()).toEqual([juwan.yahooId, worthy.yahooId].sort());
    expect(r.kept).toEqual(expect.arrayContaining([{ playerId: egbuka.id, from: "WR", to: "BN" }, { playerId: rice.id, from: "BN", to: "WR" }]));
    expect(r.names?.[egbuka.id]).toBe("Emeka Egbuka");
    expect(browser.posts).toHaveLength(1);
  });
  it("posts nothing when the plan's change overlaps Kyle's own edit, and says whose", async () => {
    // Sunday's shape: the plan wanted Rice into W/T; Kyle had already put him at WR himself.
    const wantsRice = moved(read.lineup, { [juwan.id]: "BN", [rice.id]: "W/T" });
    const browser = new RecordedBrowser({ [url]: renderTeamPage(kyleRows, index, lockedNow) });
    const r = await setLineup(browser, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: wantsRice, base: read.lineup });
    expect(r).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/^not saved: .*Rashee Rice: you moved him BN→WR on Yahoo; the plan wanted W\/T.*Emeka Egbuka WR→BN/) });
    expect(browser.posts).toEqual([]);
  });
  it("posts nothing when the merged lineup would overfill a slot", async () => {
    // The read had W/T empty (Juwan on the bench); Kyle filled it himself; the plan, unaware, fills it with Worthy.
    const base = moved(read.lineup, { [juwan.id]: "BN" });
    const browser = new RecordedBrowser({ [url]: renderTeamPage(team6, index) });
    const r = await setLineup(browser, { ref, leagueId: "hypeseason", period, ruleset, index, lineup: moved(base, { [worthy.id]: "W/T" }), base });
    expect(r).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not legal/) });
    expect(browser.posts).toEqual([]);
  });
});

describe("the executor reads the plan's base", () => {
  async function setup() {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { set_lineup: "recommend" } } });
    const planId = "plan-snapshot-1";
    await db.insert(snapshots).values({ id: planId, leagueId: "hypeseason", source: "planner", kind: "plan", periodKey: "2026-w05", fetchedAt: new Date(), sha256: "x", payload: { previousLineup: read.lineup, lineup: planned } });
    return { db, close, planId };
  }
  it("finds previousLineup through the row's provenance, and nothing for a row without a plan", async () => {
    const { db, close, planId } = await setup();
    expect(await planBase(db, { provenance: { snapshotIds: [planId] } })).toEqual(read.lineup);
    expect(await planBase(db, { provenance: null })).toBeUndefined();
    expect(await planBase(db, { provenance: { snapshotIds: ["missing"] } })).toBeUndefined();
    await close();
  });
  it("uses the lineup an executor saved for the week since the plan's read, so the newest approval wins across passes (audit BUG-090)", async () => {
    const { db, close } = await setup();
    const readAt = new Date("2026-10-11T15:00:00Z");
    const mk = async (id: string, lineup: Array<{ slot: string; playerId: string }>) => {
      await db.insert(snapshots).values({ id: `snap-${id}`, leagueId: "hypeseason", source: "planner", kind: "plan", periodKey: "2026-w05", fetchedAt: new Date("2026-10-11T15:30:00Z"), sha256: "x", payload: { previousLineup: read.lineup, rosterReadAt: readAt.toISOString() } });
      const r = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 5 }, type: "set_lineup", payload: { lineup }, actor: "planner", provenance: { snapshotIds: [`snap-${id}`] } });
      return r.action;
    };
    const savedFirst = [...planned].reverse();
    const a = await mk("a", savedFirst);
    const b = await mk("b", planned);
    // B alone (nothing saved since the read): its own plan's base.
    expect(await planBase(db, b)).toEqual(read.lineup);
    // A saved after the read: B is merged against the lineup Yahoo showed after A's save (stored on A's confirming
    // event, audit BUG-181), not the read.
    await transition(db, { actionId: a.id, from: "proposed", to: "submitted", actor: "kyle:site" });
    await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: "executor:yahoo", note: "saved", data: { after: savedFirst }, platformRef: "re-read" });
    expect(await planBase(db, b)).toEqual(savedFirst);
    // A later confirm with no re-read stored (Kyle's own move, confirmed by a roster import) is no base: A's re-read stands.
    const c = await mk("c", moved(planned, { [juwan.id]: "W/T", [worthy.id]: "BN" }));
    await transition(db, { actionId: c.id, from: "proposed", to: "alerted", actor: "planner" });
    await transition(db, { actionId: c.id, from: "alerted", to: "confirmed", actor: "verifier:yahoo-page", note: "the team page re-read shows the move", platformRef: "re-read" });
    expect(await planBase(db, b)).toEqual(savedFirst);
    // A save from before the read is already in it: the read stands.
    expect(await planBase(db, { ...b, provenance: { snapshotIds: [] } })).toBeUndefined();
    await close();
  });
  it("takes only the earlier save's own changes from its re-read, so Kyle's edits before it stay his (audit, Dec 1 2026)", async () => {
    const { db, close } = await setup();
    const readAt = new Date("2026-10-11T15:00:00Z");
    const mk = async (id: string, lineup: Array<{ slot: string; playerId: string }>) => {
      await db.insert(snapshots).values({ id: `snap-${id}`, leagueId: "hypeseason", source: "planner", kind: "plan", periodKey: "2026-w05", fetchedAt: new Date("2026-10-11T15:30:00Z"), sha256: "x", payload: { previousLineup: read.lineup, rosterReadAt: readAt.toISOString() } });
      return (await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 5 }, type: "set_lineup", payload: { lineup }, actor: "planner", provenance: { snapshotIds: [`snap-${id}`] } })).action;
    };
    // Two of Kyle's own swaps on Yahoo after the read: a flex starter and a bench player trade places.
    const slotOf = (id: string) => read.lineup.find((x) => x.playerId === id)!.slot;
    const starter = read.lineup.find((x) => x.slot !== "BN" && x.slot !== "IR" && ![juwan.id, worthy.id].includes(x.playerId) && read.lineup.some((b) => b.slot === "BN" && b.playerId !== juwan.id && b.playerId !== worthy.id))!;
    const bench = read.lineup.find((x) => x.slot === "BN" && x.playerId !== juwan.id && x.playerId !== worthy.id)!;
    const kyles = { [starter.playerId]: "BN", [bench.playerId]: starter.slot };
    // Plan A swaps Juwan and Worthy; it is saved on top of Kyle's edits, and Yahoo then shows both.
    const aChange = { [juwan.id]: slotOf(worthy.id), [worthy.id]: slotOf(juwan.id) };
    const a = await mk("a2", moved(read.lineup, aChange));
    const afterA = moved(read.lineup, { ...kyles, ...aChange });
    await transition(db, { actionId: a.id, from: "proposed", to: "submitted", actor: "kyle:site" });
    await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: "executor:yahoo", note: "saved", data: { after: afterA, changed: [juwan.id, worthy.id] }, platformRef: "re-read" });
    // Plan B, built on the same read, leaves Kyle's two players where the read had them.
    const b = await mk("b2", read.lineup.map((x) => ({ slot: x.slot, playerId: x.playerId })));
    const base = (await planBase(db, b))!;
    expect(base).toEqual(moved(read.lineup, aChange));
    const m = mergeApprovedLineup({ base, wanted: (b.payload as { lineup: typeof read.lineup }).lineup, live: afterA, locked: new Set() });
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    // B's own change (undoing A, the newest approval) is applied; Kyle's two players are not touched and are named as kept.
    expect(m.apply.map((c) => c.playerId).sort()).toEqual([juwan.id, worthy.id].sort());
    expect(m.ownEdits.map((c) => c.playerId).sort()).toEqual([starter.playerId, bench.playerId].sort());
    expect(m.lineup.find((x) => x.playerId === bench.playerId)!.slot).toBe(starter.slot);
    await close();
  });

  it("merges the next lineup against Yahoo's re-read after the earlier save, not that save's payload (audit BUG-181)", async () => {
    const { db, close } = await setup();
    // A receiver picked up for a bench player after the first plan's read: on Yahoo's bench, absent from that plan's lineup.
    const rostered = new Set(scrape.map((r) => r.yahooId));
    const pickup = index.all().find((p) => p.position === "WR" && p.yahooId && p.team && !rostered.has(p.yahooId))!;
    const pickupRow: ScrapeRow = { team: 6, week: 5, slot: "BN", yahooId: pickup.yahooId!, status: "", name: pickup.name, bye: false, projected: 7.5 };
    const dropped = read.players.find((p) => p.slot === "BN" && ![juwan.id, worthy.id, rice.id, egbuka.id].includes(p.id))!;
    const rowsNow = [...team6.filter((r) => r.yahooId !== dropped.yahooId), pickupRow];
    const plan = async (id: string, previousLineup: SlotAssignment[], readAt: Date, lineup: SlotAssignment[]) => {
      await db.insert(snapshots).values({ id, leagueId: "hypeseason", source: "planner", kind: "plan", periodKey: "2026-w05", fetchedAt: readAt, sha256: "x", payload: { previousLineup, rosterReadAt: readAt.toISOString() } });
      const r = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { lineup }, actor: "planner", provenance: { snapshotIds: [id] } });
      await transition(db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
      return r.action.id;
    };
    // X: built on the read before the pickup (Worthy into W/T for Juwan Johnson); saved first, on top of the pickup.
    const x = await plan("plan-x", read.lineup, new Date(Date.now() - 2 * 3_600_000), planned);
    const afterX = withSlots(rowsNow, { [juwan.yahooId!]: "BN", [worthy.yahooId!]: "W/T" });
    const first = new RecordedBrowser({ [url]: renderTeamPage(rowsNow, index) }, (_u, _b, pages) => void pages.set(url, renderTeamPage(afterX, index)));
    expect((await executeSubmitted(db, first, { leagueId: "hypeseason", ref, season: 2026, ruleset, index })).results).toEqual([expect.objectContaining({ actionId: x, outcome: "confirmed" })]);
    // X's confirming event carries the lineup Yahoo showed after the save, the pickup included.
    const stored = (await db.select().from(actionEvents).where(eq(actionEvents.actionId, x))).find((e) => e.toStatus === "confirmed")!.data as { after: SlotAssignment[] };
    expect(stored.after).toContainEqual({ slot: "BN", playerId: pickup.id });
    // Y: built on a read an hour later that saw the pickup; approved after X's save. It starts him at W/T instead.
    const readPlus = [...read.lineup.filter((a) => a.playerId !== dropped.id), { slot: "BN", playerId: pickup.id }];
    const y = await plan("plan-y", readPlus, new Date(Date.now() - 3_600_000), moved(readPlus, { [juwan.id]: "BN", [pickup.id]: "W/T" }));
    const second = new RecordedBrowser({ [url]: renderTeamPage(afterX, index) }, (_u, body, pages) => {
      expect(body.get(`pos[${pickup.yahooId}]`)).toBe("W/T");
      expect(body.get(`pos[${worthy.yahooId}]`)).toBe("BN");
      pages.set(url, renderTeamPage(withSlots(afterX, { [pickup.yahooId!]: "W/T", [worthy.yahooId!]: "BN" }), index));
    });
    // Merged against X's payload (no pickup in it), he read as moved on Yahoo and the whole save was refused.
    expect((await executeSubmitted(db, second, { leagueId: "hypeseason", ref, season: 2026, ruleset, index })).results).toEqual([expect.objectContaining({ actionId: y, outcome: "confirmed", note: expect.stringMatching(/^saved and re-read/) })]);
    expect(second.posts).toHaveLength(1);
    await close();
  });
  it("carries out an approved planner lineup on top of Kyle's own edits and says what it kept", async () => {
    const { db, close, planId } = await setup();
    const r = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { lineup: planned }, actor: "planner", provenance: { snapshotIds: [planId] } });
    await transition(db, { actionId: r.action.id, from: "proposed", to: "submitted", actor: "kyle:slack" });
    const browser = new RecordedBrowser({ [url]: renderTeamPage(kyleRows, index, lockedNow) }, (_u, _b, pages) => {
      pages.set(url, renderTeamPage(withSlots(kyleRows, { [juwan.yahooId!]: "BN", [worthy.yahooId!]: "W/T" }), index, lockedNow));
    });
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results).toEqual([{ actionId: r.action.id, type: "set_lineup", outcome: "confirmed", note: expect.stringMatching(/^saved and re-read: .* Kept your own changes since the plan's roster read: .*Emeka Egbuka WR→BN/) }]);
    expect(browser.posts).toHaveLength(1);
    await close();
  });
});
