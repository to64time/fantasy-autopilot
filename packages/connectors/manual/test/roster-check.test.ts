import { describe, expect, it } from "vitest";
import { type ImportedPlayer, type Unresolved, knownPlayers, moveShowsOnRoster, waiverClaimOutcome } from "../src/index";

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
  it("an import whose read left rows unresolved neither wins nor loses a claim by the dropped player's absence (audit BUG-051)", () => {
    const unresolved: Unresolved[] = [{ name: "Old Guy", slot: "BN", yahooId: "12345", reason: "no player named \"Old Guy\"" }];
    // "new" is on, "old" is missing, but "old" may be the row that did not resolve: not won, and not lost either.
    const unsure = { ...imp(80, ["new"]), unresolved };
    expect(waiverClaimOutcome(claim, placed, [unsure], 3 * day)).toEqual({ state: "pending" });
    // The next complete read decides.
    const won = imp(90, ["new"]);
    expect(waiverClaimOutcome(claim, placed, [unsure, won], 3 * day)).toEqual({ state: "won", by: won });
    // A read without the added player is a loss, unresolved rows or not.
    const lost = { ...imp(80, ["old"]), unresolved };
    expect(waiverClaimOutcome(claim, placed, [lost], 3 * day)).toEqual({ state: "lost", by: lost });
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

describe("audit Nov 2026: empty rosters and unrelated unresolved rows", () => {
  const named = (id: string, name: string, yahooId: string): ImportedPlayer => ({ ...p(id), name, yahooId });

  it("BUG-113: an empty roster (an import that missed my team) shows no drop and decides no claim", () => {
    expect(moveShowsOnRoster({ type: "drop", payload: { add: null, drop: "old" } }, [])).toBe(false);
    expect(moveShowsOnRoster({ type: "trade_propose", payload: { give: ["old"], get: [] } }, [])).toBe(false);
    expect(waiverClaimOutcome({ type: "drop", payload: { drop: "old" } }, placed, [imp(80, [])], 3 * day)).toEqual({ state: "pending" });
    expect(waiverClaimOutcome(claim, placed, [imp(80, [])], 3 * day)).toEqual({ state: "pending" });
  });

  it("BUG-114: a claim with an unrelated unresolved row resolves won; a row that could be the dropped player keeps it pending", () => {
    const before = { fetchedAt: new Date(placed.getTime() + 3_600_000), roster: [named("old", "Old Guy", "12345"), p("keep")] };
    const unrelated: Unresolved[] = [{ name: "Some Rookie", slot: "BN", yahooId: "99999", reason: "no player named \"Some Rookie\"" }];
    const after = { fetchedAt: new Date(placed.getTime() + 40 * 3_600_000), roster: ["new", "keep"].map(p), unresolved: unrelated };
    expect(waiverClaimOutcome(claim, placed, [before, after], 3 * day)).toEqual({ state: "won", by: after });
    // The same row by Yahoo id, or by name, could be him: still pending.
    for (const row of [{ name: "O. Guy", slot: "BN", yahooId: "12345", reason: "x" }, { name: "Old Guy", slot: "BN", reason: "x" }] as Unresolved[]) {
      expect(waiverClaimOutcome(claim, placed, [before, { ...after, unresolved: [row] }], 3 * day)).toEqual({ state: "pending" });
    }
    // Nothing names the dropped player: any unresolved row may be him, as before.
    expect(waiverClaimOutcome(claim, placed, [after], 3 * day)).toEqual({ state: "pending" });
    const known = knownPlayers([before.roster]);
    expect(moveShowsOnRoster({ type: "trade_propose", payload: { give: ["old"], get: ["new"] } }, after.roster, { unresolved: unrelated, known })).toBe(true);
    expect(moveShowsOnRoster({ type: "trade_propose", payload: { give: ["old"], get: ["new"] } }, after.roster, { unresolved: unrelated })).toBe(false);
  });
});
