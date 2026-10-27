import { describe, expect, it } from "vitest";
import { type ImportedPlayer, waiverClaimOutcome } from "../src/index";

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
