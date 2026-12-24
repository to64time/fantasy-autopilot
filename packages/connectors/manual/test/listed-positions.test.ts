import { describe, expect, it } from "vitest";
import { listedPositions } from "../src/roster";

describe("the positions a lineup may use (audit D-23)", () => {
  it("is the player file's one position when the source lists none", () => {
    expect(listedPositions(undefined, "WR")).toEqual({ positions: ["WR"] });
    expect(listedPositions("", "RB")).toEqual({ positions: ["RB"] });
    expect(listedPositions("XX", "RB")).toEqual({ positions: ["RB"] });
  });
  it("is Yahoo's whole list for a player listed at two positions", () => {
    expect(listedPositions("WR,TE", "TE")).toEqual({ positions: ["WR", "TE"] });
    expect(listedPositions("WR, RB", "WR")).toEqual({ positions: ["WR", "RB"] });
    expect(listedPositions("D/ST", "DEF")).toEqual({ positions: ["DEF"] });
  });
  it("follows Yahoo and says so when its list lacks the player file's position", () => {
    expect(listedPositions("WR", "RB")).toEqual({ positions: ["WR"], mismatch: "Yahoo lists WR; the player file has RB" });
  });
});
