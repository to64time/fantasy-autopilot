import type { NbaRosterPlayer } from "@fa/ingest";
import { describe, expect, it } from "vitest";
import { resolveNbaIds } from "../src/nba";

const rosters: NbaRosterPlayer[] = [
  { athleteId: "1", name: "Gary Trent Jr.", team: "MIL", position: "SG" },
  { athleteId: "2", name: "Jordan Poole", team: "NOP", position: "SG" },
  { athleteId: "3", name: "Jalen Williams", team: "OKC", position: "SF" },
  { athleteId: "4", name: "Jalen Williams", team: "SAC", position: "PF" },
] as NbaRosterPlayer[];

describe("resolveNbaIds", () => {
  it("takes the crosswalk first, then a unique name match; ambiguous and unknown names resolve to nothing", () => {
    const players = [{ id: "04qse", name: "Gary Trent" }, { id: "051p8", name: "Jordan Poole" }, { id: "x1", name: "Jalen Williams" }, { id: "x2", name: "Cole Anthony" }];
    const r = resolveNbaIds(players, rosters, { crosswalk: { ids: { "04qse": { name: "Gary Trent", espnId: "1" } } } });
    expect(r.get("04qse")).toMatchObject({ athleteId: "1", via: "crosswalk" });
    expect(r.get("051p8")).toMatchObject({ athleteId: "2", via: "unique" });
    expect(r.get("x1")).toMatchObject({ athleteId: undefined, via: "ambiguous" });
    expect(r.get("x2")).toMatchObject({ athleteId: undefined, via: "none" });
    // Without the crosswalk the name matcher does the work (suffixes are normalized away).
    expect(resolveNbaIds(players, rosters).get("04qse")).toMatchObject({ athleteId: "1", via: "unique" });
  });
});
