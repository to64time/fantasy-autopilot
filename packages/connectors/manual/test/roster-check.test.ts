import { describe, expect, it } from "vitest";
import { type ImportedPlayer, type Unresolved, moveShowsOnRoster, waiverClaimOutcome } from "../src/index";

const p = (id: string): ImportedPlayer => ({ id, name: id, slot: "BN", position: "WR", bye: false, matchedVia: "test" }) as ImportedPlayer;
const claim = { type: "add_drop" as const, payload: { add: "new", drop: "old" } };
const placed = new Date("2026-10-27T03:00:00Z");
const day = 86_400_000;
const imp = (hours: number, ids: string[]) => ({ fetchedAt: new Date(placed.getTime() + hours * 3_600_000), roster: ids.map(p) });

describe("waiverClaimOutcome", () => {
  it("is pending until an import shows the move or one from after the waiver period still does not", () => {
    expect(waiverClaimOutcome(claim, placed, [imp(-1, ["new"]), imp(20, ["old"])], 3 * day).state).toBe("pending");
    const won = imp(40, ["new"]);
    expect(waiverClaimOutcome(claim, placed, [imp(20, ["old"]), won, imp(80, ["old"])], 3 * day)).toEqual({ state: "won", by: won });
    const settled = imp(72, ["old"]);
    expect(waiverClaimOutcome(claim, placed, [imp(20, ["old"]), settled], 3 * day)).toEqual({ state: "lost", by: settled });
  });
});

describe("moveShowsOnRoster with unresolved rows (audit BUG-051)", () => {
  // The dropped player's row failed to resolve in this read: he is missing from `players` without having left.
  const unresolved: Unresolved[] = [{ name: "Old Guy", slot: "BN", yahooId: "12345", reason: "no player named \"Old Guy\"" }];
  const roster = ["new", "keep"].map(p);

  it("absence proves nothing while the read has unresolved rows: no drop, no trade away confirmed", () => {
    expect(moveShowsOnRoster({ type: "add_drop", payload: { add: "new", drop: "old" } }, roster, { unresolved })).toBe(false);
    expect(moveShowsOnRoster({ type: "drop", payload: { add: null, drop: "old" } }, roster, { unresolved })).toBe(false);
    expect(moveShowsOnRoster({ type: "trade_propose", payload: { give: ["old"], get: ["new"] } }, roster, { unresolved })).toBe(false);
    expect(moveShowsOnRoster({ type: "trade_respond", payload: { give: ["old"], get: ["new"], decision: "accept" } }, roster, { unresolved })).toBe(false);
  });

  it("presence still shows: an add alone, a lineup, a trade that only receives", () => {
    expect(moveShowsOnRoster({ type: "add", payload: { add: "new", drop: null } }, roster, { unresolved })).toBe(true);
    expect(moveShowsOnRoster({ type: "set_lineup", payload: { lineup: [{ slot: "BN", playerId: "new" }] } }, roster, { unresolved })).toBe(true);
    expect(moveShowsOnRoster({ type: "trade_propose", payload: { give: [], get: ["new"] } }, roster, { unresolved })).toBe(true);
  });

  it("a complete read (no unresolved rows, or none passed) reads absence as gone, as before", () => {
    expect(moveShowsOnRoster({ type: "add_drop", payload: { add: "new", drop: "old" } }, roster, { unresolved: [] })).toBe(true);
    expect(moveShowsOnRoster({ type: "add_drop", payload: { add: "new", drop: "old" } }, roster)).toBe(true);
    expect(moveShowsOnRoster({ type: "trade_propose", payload: { give: ["old"], get: ["new"] } }, roster)).toBe(true);
  });
});
