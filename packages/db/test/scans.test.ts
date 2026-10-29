import { describe, expect, it } from "vitest";
import { ScanError, checkScanParams, checkScanSchedule, clearScanHit, createScan, deleteScan, enabledScans, leagues, listScans, markHitsPushed, markScanRun, openScanHits, recordFindings, scanHits, updateScan } from "../src/index";
import { openMemoryDb } from "../src/testing";

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([
    { id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" },
    { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" },
  ]);
  return h;
}

const t0 = new Date("2026-10-29T19:00:00Z");
const at = (min: number) => new Date(t0.getTime() + min * 60_000);

describe("scan schedules and thresholds", () => {
  it("keeps a schedule tidy (days in week order, times sorted and unique) and refuses a broken one", () => {
    expect(checkScanSchedule({ days: ["Sun", "Thu", "Sun"], times: ["13:00", "09:30", "13:00"] })).toEqual({ days: ["Sun", "Thu"], times: ["09:30", "13:00"] });
    expect(checkScanSchedule({ days: ["Mon"], everyHours: 3, from: "08:00", to: "22:00" })).toEqual({ days: ["Mon"], everyHours: 3, from: "08:00", to: "22:00" });
    expect(() => checkScanSchedule({ days: [], times: ["09:00"] })).toThrow(ScanError);
    expect(() => checkScanSchedule({ days: ["Sun"], times: ["9:00"] })).toThrow(/HH:MM/);
    expect(() => checkScanSchedule({ days: ["Sun"], times: ["01:00", "02:00", "03:00", "04:00", "05:00", "06:00", "07:00"] })).toThrow(/At most 6/);
    expect(() => checkScanSchedule({ days: ["Sun"], everyHours: 0, from: "08:00", to: "22:00" })).toThrow(/1 to 24/);
    expect(() => checkScanSchedule({ days: ["Sun"], everyHours: 2, from: "22:00", to: "08:00" })).toThrow(/before its end/);
  });

  it("keeps only the threshold a kind reads, in range", () => {
    expect(checkScanParams("starter-trouble", { margin: 3 })).toEqual({});
    expect(checkScanParams("waiver-gem", { margin: 2, minGain: 9 })).toEqual({ margin: 2 });
    expect(checkScanParams("trade-watch", { minGain: 1.5 })).toEqual({ minGain: 1.5 });
    expect(checkScanParams("matchup-check", { below: 0.4, preview: true })).toEqual({ below: 0.4, preview: true });
    expect(checkScanParams("matchup-check", { preview: true })).toEqual({ preview: true });
    expect(() => checkScanParams("matchup-check", {})).toThrow(/win-chance level, a preview, or both/);
    expect(() => checkScanParams("waiver-gem", {})).toThrow(/margin/);
    expect(() => checkScanParams("matchup-check", { below: 1.2 })).toThrow(/between 0.01 and 0.99/);
  });
});

describe("scans and their findings", () => {
  it("creates, lists, turns off, edits and deletes a scan", async () => {
    const { db, close } = await setup();
    const a = await createScan(db, { leagueId: "hypeseason", kind: "starter-trouble", schedule: { days: ["Sun"], times: ["09:00"] }, by: "kyle:site", now: t0 });
    const b = await createScan(db, { leagueId: "hypeseason", kind: "waiver-gem", schedule: { days: ["Tue"], times: ["20:00"] }, params: { margin: 2 }, by: "kyle:site", now: at(1) });
    expect((await listScans(db, "hypeseason")).map((s) => s.id)).toEqual([a.id, b.id]);
    expect(await listScans(db, "hawks")).toEqual([]);
    expect(await updateScan(db, a.id, { enabled: false }, at(2))).toMatchObject({ enabled: false });
    expect((await enabledScans(db)).map((s) => s.id)).toEqual([b.id]);
    expect(await updateScan(db, b.id, { params: { margin: 4 }, schedule: { days: ["Wed", "Tue"], times: ["20:00"] } }, at(3))).toMatchObject({ params: { margin: 4 }, schedule: { days: ["Tue", "Wed"] } });
    await expect(updateScan(db, b.id, { params: {} })).rejects.toThrow(ScanError);
    expect(await updateScan(db, "nope", { enabled: true })).toBeUndefined();
    await markScanRun(db, b.id, at(4), "nothing found");
    expect((await listScans(db, "hypeseason"))[1]).toMatchObject({ lastRunAt: at(4), lastNote: "nothing found" });
    expect(await deleteScan(db, a.id)).toBe(true);
    expect(await deleteScan(db, a.id)).toBe(false);
    await expect(createScan(db, { leagueId: "hypeseason", kind: "nope" as never, schedule: { days: ["Sun"], times: ["09:00"] }, by: "x" })).rejects.toThrow(/Unknown scan/);
    await close();
  });

  it("stores a finding once per key, keeps it on the to-do until cleared, and deletes it with its scan", async () => {
    const { db, close } = await setup();
    const s = await createScan(db, { leagueId: "hypeseason", kind: "starter-trouble", schedule: { days: ["Sun"], times: ["09:00"] }, by: "kyle:site", now: t0 });
    const f = (key: string) => ({ key, title: `T ${key}`, body: `B ${key}`, path: "/l/hypeseason/lineup", details: { key } });
    const first = await recordFindings(db, s, [f("w08|p1|out"), f("w08|p2|bye"), f("w08|p1|out")], at(1));
    expect(first.map((h) => h.key).sort()).toEqual(["w08|p1|out", "w08|p2|bye"]);
    // The same findings again: nothing new; a new key is.
    const again = await recordFindings(db, s, [f("w08|p1|out"), f("w08|p3|doubtful")], at(16));
    expect(again.map((h) => h.key)).toEqual(["w08|p3|doubtful"]);
    await markHitsPushed(db, again.map((h) => h.id), at(16));
    expect((await openScanHits(db, "hypeseason")).map((h) => h.key)).toEqual(["w08|p3|doubtful", ...first.map((h) => h.key)]);
    expect(await openScanHits(db, "hawks")).toEqual([]);
    expect(await clearScanHit(db, first[0]!.id, "kyle:site", at(20))).toBe(true);
    expect(await clearScanHit(db, first[0]!.id, "kyle:site", at(21))).toBe(false);
    expect((await openScanHits(db)).length).toBe(2);
    // A cleared finding is not found again as new.
    expect(await recordFindings(db, s, [f(first[0]!.key)], at(30))).toEqual([]);
    await deleteScan(db, s.id);
    expect(await db.select().from(scanHits)).toEqual([]);
    await close();
  });
});
