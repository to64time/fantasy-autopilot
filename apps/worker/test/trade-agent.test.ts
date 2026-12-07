import { describe, expect, it } from "vitest";
import type { BrainstormIdea } from "@fa/planner";
import { pickPitches, pitchMessage } from "../src/lib/trade-agent";

const idea = (key: string, teamId: string, focusId: string, score: number, v: { me?: number; them?: number; verdict?: "legal" | "illegal" | "unclear" | "unchecked" } = {}): BrainstormIdea =>
  ({
    key,
    kind: "sell",
    teamId,
    teamName: teamId.toUpperCase(),
    timeline: "rebuilder",
    tags: ["sells-for-picks"],
    focus: { id: focusId, name: `Player ${focusId}` },
    versions: [
      { label: "ask", give: [focusId], get: ["p1", "p2"], giveNames: [`Player ${focusId}`], getNames: ["2028 1st", "2029 2nd"], mePerGame: 9, mePerGameToday: 0, themPerGame: -1, salary: { verdict: "legal" } },
      { label: "expected", give: [focusId], get: ["p1"], giveNames: [`Player ${focusId}`], getNames: ["2028 1st"], mePerGame: v.me ?? 1.2, mePerGameToday: 0, themPerGame: v.them ?? 0.8, salary: { verdict: v.verdict ?? "legal" } },
    ],
    redTeam: [],
    rebuttal: "",
    notes: [],
    score,
  }) as BrainstormIdea;

describe("the trade agent's pitches", () => {
  it("takes the best ideas, one per team and one per player, expected version, a gain both ways and legal", () => {
    const ideas = [
      idea("a", "den", "kuz", 5),
      idea("b", "den", "ach", 4), // same team as a
      idea("c", "min", "kuz", 3.5), // same player as a
      idea("d", "phx", "ach", 3, { them: -0.2 }), // a loss for them
      idea("e", "tor", "ach", 2, { verdict: "unclear" }), // salary not judged legal
      idea("f", "nyk", "ach", 1),
      idea("g", "lal", "hard", 0.5),
    ];
    const p = pickPitches(ideas, new Set());
    expect(p.map((x) => x.ideaKey)).toEqual(["a", "f", "g"]);
    expect(p[0]!.get).toEqual(["2028 1st"]);
    expect(p[0]!.message).toBe("Would you do Player kuz for 2028 1st?");
  });
  it("skips an idea pitched in the last week and a loss for the Hawks", () => {
    const p = pickPitches([idea("a", "den", "kuz", 5), idea("b", "min", "ach", 4, { me: -0.1 }), idea("c", "phx", "ach", 3)], new Set(["a"]));
    expect(p.map((x) => x.ideaKey)).toEqual(["c"]);
  });
  it("writes the DM short and to the point", () => {
    expect(pitchMessage({ giveNames: ["Kyle Kuzma"], getNames: ["Zach Collins", "2030 2nd"], withheld: { name: "Kyle Kuzma", amount: 2_500_000 } })).toBe("Would you do Kyle Kuzma for Zach Collins + 2030 2nd, with me keeping $2.5M of Kyle Kuzma's salary?");
  });
});
