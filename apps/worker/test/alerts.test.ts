import { describe, expect, it } from "vitest";
import { splitByPolicy } from "../src/lib/alerts";

describe("splitByPolicy", () => {
  const moves = [{ id: "l", type: "set_lineup" }, { id: "w", type: "waiver_claim" }, { id: "t", type: "trade_propose" }];
  it("Approve/Reject for the types the ladder lets the executor run, Done/Skip for the rest, in that order", () => {
    const g = splitByPolicy(moves, { automation: { set_lineup: "recommend", waiver_claim: "approve" } });
    expect(g.map((x) => [x.mode, x.actions.map((a) => a.id)])).toEqual([["approve", ["l", "w"]], ["manual", ["t"]]]);
  });
  it("observe or unset = everything by hand; auto counts as executable", () => {
    expect(splitByPolicy(moves, { automation: { set_lineup: "observe" } })).toEqual([{ mode: "manual", actions: moves }]);
    expect(splitByPolicy(moves, {})).toEqual([{ mode: "manual", actions: moves }]);
    expect(splitByPolicy([moves[0]!], { automation: { set_lineup: "auto" } })).toEqual([{ mode: "approve", actions: [moves[0]] }]);
    expect(splitByPolicy([], { automation: { set_lineup: "recommend" } })).toEqual([]);
  });
});
