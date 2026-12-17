import { describe, expect, it } from "vitest";
import { clearNoticesBefore, inboxNotices, leagues, noticeSeasonStart, notifications } from "../src/index";
import { openMemoryDb } from "../src/testing";

describe("the notices of no league (audit P-03)", () => {
  it("are cleared before the given season start, and a league's notices are left alone", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    await db.insert(notifications).values([
      { id: "sys-old", leagueId: null, group: "warning", kind: "job-missed", title: "t", body: "b", delivery: "inbox", createdAt: new Date("2026-01-20T12:00:00Z") },
      { id: "sys-new", leagueId: null, group: "warning", kind: "job-missed", title: "t", body: "b", delivery: "inbox", createdAt: new Date("2026-09-20T12:00:00Z") },
      { id: "hawks-old", leagueId: "hawks", group: "report", kind: "r", title: "t", body: "b", delivery: "inbox", createdAt: new Date("2026-01-20T12:00:00Z") },
    ]);
    expect(await clearNoticesBefore(db, null, noticeSeasonStart("nba", 2027))).toBe(1);
    expect((await inboxNotices(db)).map((r) => r.id).sort()).toEqual(["hawks-old", "sys-new"]);
    await close();
  });
});
