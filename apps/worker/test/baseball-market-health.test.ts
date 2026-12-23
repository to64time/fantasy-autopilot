import { describe, expect, it } from "vitest";
import { emptyMorningsBefore, marketHealth } from "../src/lib/baseball-market-health";

const DAY = "2026-12-22";
const found = (player: string) => ({ player, found: true, fodsId: `id-${player}` });
const missing = (player: string) => ({ player, found: false });
const unread = (player: string) => ({ player, found: false, readError: "page.goto: Timeout 15000ms exceeded" });
const quiet = { day: DAY, pendingMissed: false, liveAuctions: 0, emptyBefore: 0 };

describe("did the morning's read of FODS's market work (audit R-10)", () => {
  it("a read that worked, or a morning with no target, is no problem", () => {
    expect(marketHealth([found("Sale"), missing("Cortes")], quiet)).toEqual({ targets: 2, failed: 0, incomplete: false });
    expect(marketHealth([], quiet)).toEqual({ targets: 0, failed: 0, incomplete: false });
  });

  it("every target unread: told, and the plan is left incomplete so the retries run", () => {
    const h = marketHealth([unread("Sale"), unread("Cortes"), unread("Winker")], quiet);
    expect(h).toMatchObject({ targets: 3, failed: 3, incomplete: true });
    expect(h.problem!.message).toBe("Gwinnett's read of FODS's free-agent market did not work on 2026-12-22: none of the 3 bid targets could be read (page.goto: Timeout 15000ms exceeded).");
    expect(h.problem!.title).toBe("Gwinnett: FODS's free-agent market was not read");
    expect(h.problem!.body).toContain("a quiet morning may not mean nothing is due");
    expect(h.problem!.body).toContain("tried again today (twice at most)");
  });

  it("more than half unread is incomplete and told; one of three is neither", () => {
    expect(marketHealth([unread("a"), unread("b"), found("c")], quiet)).toMatchObject({ incomplete: true, problem: { message: expect.stringContaining("2 of the 3 bid targets could not be read") } });
    expect(marketHealth([unread("a"), found("b"), found("c")], quiet)).toEqual({ targets: 3, failed: 1, incomplete: false });
    expect(marketHealth([unread("a"), found("b")], quiet).incomplete).toBe(false);
  });

  it("the pending-bids page missed is told even when the targets were read; the plan stays complete", () => {
    const h = marketHealth([found("Sale")], { ...quiet, pendingMissed: true });
    expect(h.incomplete).toBe(false);
    expect(h.problem!.message).toContain("the pending-bids page could not be read");
    expect(h.problem!.body).not.toContain("tried again today");
  });

  it("no target found for three mornings while AAA has live auctions is a broken search; before that, or with no auction, a quiet market", () => {
    const none = [missing("Sale"), missing("Cortes")];
    expect(marketHealth(none, { ...quiet, liveAuctions: 4, emptyBefore: 1 }).problem).toBeUndefined();
    expect(marketHealth(none, { ...quiet, liveAuctions: 0, emptyBefore: 6 }).problem).toBeUndefined();
    const h = marketHealth(none, { ...quiet, liveAuctions: 4, emptyBefore: 2 });
    expect(h.incomplete).toBe(false);
    expect(h.problem!.message).toContain("no bid target has been found in FODS's free-agent search for 3 mornings in a row while AAA has 4 live auctions");
  });

  it("counts the empty mornings before today from the saved plans, newest pass of each day", () => {
    const none = [missing("Sale")];
    const plans = [
      { day: "2026-12-22", market: none }, // today: not counted
      { day: "2026-12-21", market: none },
      { day: "2026-12-21", market: [found("Sale")] }, // an earlier pass that day: the newest wins
      { day: "2026-12-20", market: none },
      { day: "2026-12-19", market: [found("Sale")] },
      { day: "2026-12-18", market: none },
    ];
    expect(emptyMorningsBefore(plans, DAY)).toBe(2);
    expect(emptyMorningsBefore([], DAY)).toBe(0);
    // A day with no target at all is not an empty morning.
    expect(emptyMorningsBefore([{ day: "2026-12-21", market: [] }], DAY)).toBe(0);
  });
});
