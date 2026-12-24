import { describe, expect, it } from "vitest";
import { executorSweep, outsideExecutorHours } from "../src/lib/executor-sweep";

const TZ = "America/Los_Angeles";
const pt = (hhmm: string) => new Date(`2026-12-25T${hhmm}:00-08:00`);
const row = (id: string, type: string, minutesAgo: number, now: Date) => ({ id, type, updatedAt: new Date(now.getTime() - minutesAgo * 60_000) });

describe("approved Hawks and Gwinnett moves outside the executor's hours (audit R-11)", () => {
  it("knows the schedule's hours: 9:00 AM to 7:59 PM Pacific", () => {
    expect(["08:59", "20:00", "23:30", "03:00"].map((t) => outsideExecutorHours(pt(t), TZ))).toEqual([true, true, true, true]);
    expect(["09:00", "12:00", "19:59"].map((t) => outsideExecutorHours(pt(t), TZ))).toEqual([false, false, false]);
  });

  it("Christmas morning: the 8:30 lineup whose start failed is run at 8:45, not after the 9:00 tip", () => {
    const now = pt("08:45");
    expect(executorSweep([row("lineup-1", "set_lineup", 15, now)], now, TZ)).toEqual({ actionIds: ["lineup-1"], idempotencyKey: "hawks-execute-sweep|2026-12-25T16:45:00.000Z" });
  });

  it("gives the move's own start five minutes first, and leaves the scheduled hours to the schedule", () => {
    expect(executorSweep([row("a", "set_lineup", 4, pt("08:45"))], pt("08:45"), TZ)).toBeUndefined();
    expect(executorSweep([row("a", "set_lineup", 30, pt("10:00"))], pt("10:00"), TZ)).toBeUndefined();
  });

  it("an evening Approve whose wake-up failed runs that evening", () => {
    const now = pt("21:10");
    expect(executorSweep([row("bid", "gleague_bid", 12, now), row("b2", "fa_bid", 6, now)], now, TZ)!.actionIds).toEqual(["b2", "bid"]);
  });

  it("Slack sends wait for their own quiet hours, and a move a scheduled pass already saw is not a missed start", () => {
    const now = pt("22:00");
    expect(executorSweep([row("pitch", "trade_propose", 20, now), row("ask", "league_message", 20, now)], now, TZ)).toBeUndefined();
    expect(executorSweep([row("old", "set_lineup", 15 * 60, now)], now, TZ)).toBeUndefined();
    expect(executorSweep([], now, TZ)).toBeUndefined();
  });

  it("two dispatcher passes in one quarter hour share the key; the next quarter hour gets its own", () => {
    const rows = (now: Date) => [row("a", "set_lineup", 10, now)];
    expect(executorSweep(rows(pt("08:31")), pt("08:31"), TZ)!.idempotencyKey).toBe(executorSweep(rows(pt("08:44")), pt("08:44"), TZ)!.idempotencyKey);
    expect(executorSweep(rows(pt("08:46")), pt("08:46"), TZ)!.idempotencyKey).not.toBe(executorSweep(rows(pt("08:44")), pt("08:44"), TZ)!.idempotencyKey);
  });
});
