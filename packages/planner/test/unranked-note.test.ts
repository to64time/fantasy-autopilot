import { describe, expect, it } from "vitest";
import { unrankedThisWeek } from "../src/index";

const f = (name: string, position: "RB" | "WR" | "QB", over: Partial<{ status: "" | "Q" | "D" | "O"; onBye: boolean; pPlay: number; override: { outThrough: number; pReturn: number } }> = {}) => ({ name, position, status: "" as const, onBye: false, pPlay: 0.64, ...over });

describe("unrankedThisWeek (audit D-06)", () => {
  const ranked = new Set(["wr1", "qb1"]);
  const prior = new Map([["rb1", { ecr: 5, scrapeDate: "2026-12-15" }], ["rb3", { ecr: 40, scrapeDate: "2026-12-01" }]]);

  it("names a starter and an earlier-ranked bench player with no row this week, with the last rank", () => {
    const note = unrankedThisWeek(
      [
        { id: "rb1", slot: "RB", f: f("Star Back", "RB") },
        { id: "rb3", slot: "BN", f: f("Old Back", "RB") },
        { id: "wr1", slot: "WR", f: f("Ranked WR", "WR") },
        { id: "wr9", slot: "BN", f: f("Never Ranked", "WR") },
      ],
      ranked,
      prior,
    );
    expect(note).toBe("No row on this week's rank page for Star Back (RB, in RB now; last ranked #5 on 2026-12-15); Old Back (RB; last ranked #40 on 2026-12-01): valued as unranked, below everyone on the page, which can bench a starter. Check them before you approve.");
  });

  it("leaves out a bye, an Out tag, an owner override, IR and a player who cannot play", () => {
    const quiet = unrankedThisWeek(
      [
        { id: "a", slot: "RB", f: f("Bye", "RB", { onBye: true, pPlay: 0 }) },
        { id: "b", slot: "RB", f: f("Out", "RB", { status: "O", pPlay: 0.02 }) },
        { id: "c", slot: "WR", f: f("Override", "WR", { override: { outThrough: 17, pReturn: 0.5 } }) },
        { id: "rb1", slot: "IR", f: f("On IR", "RB") },
      ],
      ranked,
      prior,
    );
    expect(quiet).toBeUndefined();
  });

  it("says nothing when the page is empty (the stale-data gate's business) or everyone is ranked", () => {
    expect(unrankedThisWeek([{ id: "rb1", slot: "RB", f: f("Star Back", "RB") }], new Set(), prior)).toBeUndefined();
    expect(unrankedThisWeek([{ id: "wr1", slot: "WR", f: f("Ranked WR", "WR") }], ranked, prior)).toBeUndefined();
  });

  it("uses the singular for one player", () => {
    expect(unrankedThisWeek([{ id: "x", slot: "QB", f: f("New QB", "QB") }], ranked, prior)).toBe("No row on this week's rank page for New QB (QB, in QB now): valued as unranked, below everyone on the page, which can bench a starter. Check him before you approve.");
  });
});
