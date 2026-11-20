/** D4's mover index (tools/lib/movers.ts): who changed team, and his games played for the new one. */
import type { NbaPlayerGame } from "@fa/ingest";
import { describe, expect, it } from "vitest";
import { moverIndex } from "../../../tools/lib/movers";

let n = 0;
const row = (season: number, date: string, team: string, min: number, extra: Partial<NbaPlayerGame> = {}): NbaPlayerGame => ({
  gameId: `g${++n}`,
  season,
  seasonType: 2,
  gameDate: date,
  athleteId: "a",
  name: "a",
  team: team as NbaPlayerGame["team"],
  home: true,
  position: "G",
  starter: true,
  dnp: min === 0,
  stats: { min, pts: 10 },
  ...extra,
});

describe("D4 mover index", () => {
  const games = [
    row(2025, "2025-03-01", "ATL", 30),
    row(2025, "2025-03-03", "ATL", 30),
    // summer move: first row for BOS is a game played
    row(2026, "2025-10-22", "BOS", 25),
    row(2026, "2025-10-24", "BOS", 0),
    row(2026, "2025-10-26", "BOS", 22),
    // in-season trade: first row for NYK is a DNP (not counted as a game played)
    row(2026, "2026-02-06", "NYK", 0),
    row(2026, "2026-02-08", "NYK", 18),
  ];
  const ix = moverIndex(games);
  it("is not a mover before any change, nor with no earlier row", () => {
    expect(ix.at("a", "2025-03-03")).toBeUndefined();
    expect(ix.at("a", "2025-03-01")).toBeUndefined();
    expect(ix.at("nobody", "2025-10-22")).toBeUndefined();
  });
  it("counts games played for the new team, tonight's included, and the kind of move", () => {
    expect(ix.at("a", "2025-10-22")).toEqual({ g: 1, kind: "summer" });
    expect(ix.at("a", "2025-10-24")).toEqual({ g: 2, kind: "summer" }); // a DNP night: his next game played would be the 2nd
    expect(ix.at("a", "2025-10-26")).toEqual({ g: 2, kind: "summer" });
    expect(ix.at("a", "2026-02-06")).toEqual({ g: 1, kind: "in-season" });
    expect(ix.at("a", "2026-02-08")).toEqual({ g: 1, kind: "in-season" }); // the DNP before it did not count
    expect(ix.at("a", "2026-02-10")).toEqual({ g: 2, kind: "in-season" });
  });
  it("a night with no row uses the team given (a trade not yet in the box)", () => {
    expect(ix.at("a", "2026-02-01", "BOS")).toEqual({ g: 3, kind: "summer" });
    expect(ix.at("a", "2026-02-01", "NYK")).toEqual({ g: 1, kind: "in-season" });
  });
  it("ignores rows with no NBA team (All-Star events) and playoff rows", () => {
    const ix2 = moverIndex([...games, row(2026, "2026-02-15", "", 10, { team: undefined }), row(2026, "2026-04-20", "BOS", 30, { seasonType: 3 })]);
    expect(ix2.at("a", "2026-02-10")).toEqual({ g: 2, kind: "in-season" });
  });
});
