import { describe, expect, it } from "vitest";
import { mergeCrosswalk } from "../../../tools/hawks-crosswalk";

describe("mergeCrosswalk", () => {
  it("adds unique matches, keeps existing ids, reports conflicts and unmatched, never guesses", () => {
    const existing = { ids: { a: { name: "A", espnId: "1" }, b: { name: "B", espnId: "2" } } };
    const players = [{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }, { id: "d", name: "D" }, { id: "e", name: "E" }];
    const matches = [
      { name: "A", athleteId: "1", via: "unique" },
      { name: "B", athleteId: "9", via: "unique" },
      { name: "C", athleteId: "3", via: "unique" },
      { name: "D", via: "ambiguous" },
      { name: "E", via: "none" },
    ];
    const r = mergeCrosswalk(existing, players, matches);
    expect(r.ids).toEqual({ a: { name: "A", espnId: "1" }, b: { name: "B", espnId: "2" }, c: { name: "C", espnId: "3" } });
    expect(r.added).toEqual(["C (c) -> 3"]);
    expect(r.kept).toEqual(["A"]);
    expect(r.conflicts[0]).toMatch(/B \(b\): file says 2, ESPN's name match says 9/);
    expect(r.unmatched).toEqual(["D (d): ambiguous", "E (e): none"]);
  });
});
