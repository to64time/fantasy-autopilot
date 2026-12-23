import { leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { describe, expect, it } from "vitest";
import { SKIP_OUTCOME, browserSkip, browserSkipsToday } from "../src/lib/hawks-skip";
import { hawksSkipBeat } from "../src/trigger/hawks-daily";
import { recordHeartbeat } from "../src/lib/watchdog";

const TZ = "America/Los_Angeles";
const NOW = new Date("2026-12-24T17:00:00Z"); // 9:00 AM PT
const base = { leagueId: "hawks", date: "2026-12-24", now: NOW };

describe("a Hawks plan run skipped for Browserless (audit R-01)", () => {
  it("the first skip of an outage pushes and books one retry five minutes later", () => {
    const s = browserSkip({ ...base, reason: "9:00 plan", created: true, skipsToday: 0 });
    expect(s.push!.title).toBe("Hawks: Browserless unavailable");
    expect(s.push!.body).toContain('"9:00 plan" was skipped');
    expect(s.push!.body).toContain("tried once more in 5 minutes");
    expect(s.retry).toEqual({ at: new Date("2026-12-24T17:05:00Z"), reason: "9:00 plan (retry)", idempotencyKey: "hawks|plan-retry|2026-12-24|9:00 plan" });
  });

  it("a retry that is skipped too books nothing more and, the same day, says nothing more", () => {
    expect(browserSkip({ ...base, reason: "9:00 plan (retry)", created: false, skipsToday: 1 })).toEqual({});
    expect(browserSkip({ ...base, reason: "3:00 plan", created: false, skipsToday: 2 })).toEqual({ retry: expect.objectContaining({ reason: "3:00 plan (retry)" }) });
  });

  it("while the notice stays open, the first skip of each later day pushes again", () => {
    const s = browserSkip({ ...base, reason: "9:00 plan", created: false, skipsToday: 0 });
    expect(s.push!.title).toBe("Hawks: Browserless is still unavailable");
    expect(s.push!.body).toContain("The notice from an earlier day is still open");
    expect(s.push!.body).toContain("lineups are yours to set until the 1st");
    expect(s.retry).toBeDefined();
  });

  it("a pre-tip run whose retry is skipped always rings: it was the last run before the lock", () => {
    expect(browserSkip({ ...base, reason: "3:30 pre-tip plan", created: false, skipsToday: 2 }).push).toBeUndefined();
    const last = browserSkip({ ...base, reason: "3:30 pre-tip plan (retry)", created: false, skipsToday: 3 });
    expect(last.retry).toBeUndefined();
    expect(last.push!.body).toContain("3 earlier run(s) were skipped today");
    expect(last.push!.body).toContain("check the lineup on Fantrax yourself");
  });

  it("the skipped run's heartbeat is not a healthy one, and other outcomes are untouched", () => {
    expect(hawksSkipBeat({ skipped: "browser-unavailable" })).toEqual({ ok: false, error: "Browserless unavailable: the run was skipped", told: true });
    expect(hawksSkipBeat({ skipped: "no-cookie" })).toEqual({});
    expect(hawksSkipBeat({ date: "2026-12-24" })).toEqual({});
    expect(hawksSkipBeat(undefined)).toEqual({});
  });

  it("counts today's skipped runs from their heartbeats, this league's and this Pacific day's only", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }, { id: "other", name: "O", sport: "nba", platform: "fantrax" }]);
    expect(await browserSkipsToday(db, "hawks", "hawks-daily", NOW, TZ)).toBe(0);
    await recordHeartbeat(db, { task: "hawks-daily", leagueId: "hawks", outcome: SKIP_OUTCOME, now: new Date(NOW.getTime() - 86_400_000), tz: TZ });
    await recordHeartbeat(db, { task: "hawks-daily", leagueId: "hawks", outcome: SKIP_OUTCOME, now: new Date(NOW.getTime() - 60_000), tz: TZ });
    await recordHeartbeat(db, { task: "hawks-daily", leagueId: "hawks", outcome: "done", now: new Date(NOW.getTime() - 30_000), tz: TZ });
    await recordHeartbeat(db, { task: "hawks-daily", leagueId: "other", outcome: SKIP_OUTCOME, now: NOW, tz: TZ });
    expect(await browserSkipsToday(db, "hawks", "hawks-daily", NOW, TZ)).toBe(1);
    await close();
  });
});

describe("the Fantrax browser's user agent (audit X-14)", () => {
  it("says so when none is set, and nothing when one is", async () => {
    const { fantraxAgentNotice, FANTRAX_AGENT_NOTICE } = await import("../src/lib/hawks-skip");
    expect(fantraxAgentNotice(undefined)).toMatch(new RegExp(`^${FANTRAX_AGENT_NOTICE}`));
    expect(fantraxAgentNotice("  ")).toBeDefined();
    expect(fantraxAgentNotice("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBeUndefined();
  });
});
