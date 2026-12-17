/** The executor pass's time budget (audit R-15): what cannot finish is not started, and one more pass takes it. */
import { describe, expect, it } from "vitest";
import { FODS_ROW_ROOM_MS, PASS_LIMIT_MS, SLACK_SEND_ROOM_MS, passBudget } from "../src/lib/pass-budget";
import { EXECUTE_NOW_PRIORITY } from "../src/trigger/hawks-daily";
import { MAX_CONTINUED, continuation } from "../src/trigger/hawks-execute";

describe("the pass budget", () => {
  it("starts a section while its room is left, and names what it did not start, once", () => {
    let t = 0;
    const b = passBudget(PASS_LIMIT_MS, () => t);
    expect(b.left()).toBe(300_000);
    expect(b.start("the G-League moves", FODS_ROW_ROOM_MS)).toBe(true);
    t = 230_000; // 70 s left: no FODS row starts, a Slack send still does
    expect(b.start("Gwinnett's bids", FODS_ROW_ROOM_MS)).toBe(false);
    expect(b.start("Gwinnett's bids", FODS_ROW_ROOM_MS)).toBe(false);
    expect(b.start("the Hawks' approved messages", SLACK_SEND_ROOM_MS)).toBe(true);
    t = 290_000;
    expect(b.start("Gwinnett's approved pitches", SLACK_SEND_ROOM_MS)).toBe(false);
    expect(b.leftOver).toEqual(["Gwinnett's bids", "Gwinnett's approved pitches"]);
    expect(b.canStart(5_000)).toBe(true);
  });

  it("one more pass is started for what was left, twice in a row at most, one a minute", () => {
    expect(continuation([], 0)).toBeUndefined();
    const next = continuation(["Gwinnett's bids"], 0)!;
    expect(next.payload).toEqual({ actionIds: [], continued: 1 });
    expect(next.key(new Date("2026-12-17T17:03:20Z"))).toBe("hawks-execute-continue-2026-12-17T17:03");
    expect(next.key(new Date("2026-12-17T17:03:59Z"))).toBe(next.key(new Date("2026-12-17T17:03:01Z")));
    expect(continuation(["Gwinnett's bids"], MAX_CONTINUED - 1)?.payload.continued).toBe(MAX_CONTINUED);
    expect(continuation(["Gwinnett's bids"], MAX_CONTINUED)).toBeUndefined();
  });

  it("a save's head start in the queue covers the longest read ahead of it (audit R-14)", () => {
    // hawks-read may run 720 s and the sweep 600 s: an hour's head start puts a save ahead of every read queued behind the one running.
    expect(EXECUTE_NOW_PRIORITY).toBeGreaterThanOrEqual(720 + 600);
  });
});
