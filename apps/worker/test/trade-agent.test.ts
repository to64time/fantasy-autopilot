import { describe, expect, it } from "vitest";
import type { BrainstormIdea } from "@fa/planner";
import { deadlinePitch, pickPitches, pitchMessage, pitchVersion } from "../src/lib/trade-agent";
import { pitchFocus } from "../src/lib/trade-market";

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
  it("pitches an idea that hurts the tank last, with its cost on the pitch (the tank tracker)", () => {
    const view = (wins: [number, number], b3: [number, number]) => ({ sims: 2000, teams: [{ teamId: "atl", name: "Atlanta Hawks", me: true, wins, playoffs: [0, 0] as [number, number], playIn: [0, 0] as [number, number], threeBalls: [0, 0] as [number, number], bottomThree: b3, firstPick: [0.05, 0.05] as [number, number] }], picks: [] });
    const buys = { ...idea("a", "den", "kuz", 5), lottery: view([15.6, 17.2], [0.975, 0.86]) } as BrainstormIdea;
    const sells = { ...idea("b", "min", "ach", 2), lottery: view([15.6, 15.1], [0.975, 0.98]) } as BrainstormIdea;
    const p = pickPitches([buys, sells, idea("c", "phx", "x", 1)], new Set(), 2);
    expect(p.map((x) => x.ideaKey)).toEqual(["b", "c"]);
    expect(p[0]!.tank?.hurts).toBe(false);
    const all = pickPitches([buys, sells], new Set(), 3);
    expect(all.map((x) => x.ideaKey)).toEqual(["b", "a"]); // still pitched when the night has room, on Kyle's Approve
    expect(all[1]!.tank?.line).toBe("Hurts the tank: +1.6 wins, bottom 3 98% → 86%.");
  });
  it("writes the DM short and to the point", () => {
    expect(pitchMessage({ giveNames: ["Kyle Kuzma"], getNames: ["Zach Collins", "2030 2nd"], withheld: { name: "Kyle Kuzma", amount: 2_500_000 } })).toBe("Would you do Kyle Kuzma for Zach Collins + 2030 2nd, with me keeping $2.5M of Kyle Kuzma's salary?");
  });
});

describe("what a pitch sends (Kyle, Dec 8 2026: \"the trades you keep asking for are way to much\")", () => {
  it("the walk-away version when there is one, else the expected", () => {
    const i = idea("w", "den", "kuz", 5);
    expect(pitchVersion(i)!.label).toBe("expected");
    const walk = { ...i.versions[1]!, label: "walk-away" as const, get: ["p3"], getNames: ["2029 2nd"], mePerGame: 0.4, themPerGame: 1.5 };
    const withWalk = { ...i, versions: [...i.versions, walk] };
    expect(pitchVersion(withWalk)!.label).toBe("walk-away");
    expect(pickPitches([withWalk], new Set())[0]!.message).toBe("Would you do Player kuz for 2029 2nd?");
  });
  it("a Reject counts against the player pitched: ours for a sell or a deadline target, theirs for a buy", () => {
    expect(pitchFocus({ ideaKey: "sell:kylekuzma:den", give: ["Kyle Kuzma"], get: ["2029 2nd"] })).toBe("Kyle Kuzma");
    expect(pitchFocus({ ideaKey: "deadline|deandre ayton|min|ask", give: ["Deandre Ayton"], get: ["Jerami Grant"] })).toBe("Deandre Ayton");
    expect(pitchFocus({ ideaKey: "buy:jakelaravia:lal", give: ["Grant Williams"], get: ["Jake LaRavia"] })).toBe("Jake LaRavia");
  });
});

describe("the deadline plan in the trade agent", () => {
  it("leaves the plan's teams and players to it and fills the night's other slots", () => {
    const ideas = [idea("a", "den", "kuz", 5), idea("b", "min", "ach", 4), idea("c", "phx", "x", 3), idea("d", "tor", "y", 2)];
    // The plan pitched Denver tonight and is selling "Player ach".
    const p = pickPitches(ideas, new Set(), 2, { teams: new Set(["den"]), players: new Set(["player ach"]) });
    expect(p.map((x) => x.ideaKey)).toEqual(["c", "d"]);
  });
  it("turns a due target into a one-line pitch", () => {
    const p = deadlinePitch({ teamId: "min", team: "Minnesota Timberwolves", price: "ask", give: ["Deandre Ayton"], get: ["Jerami Grant", "2030 1st (MEM)"], key: "deadline|deandre ayton|min|ask", state: "due", why: "", from: "2026-12-07" }, "Deandre Ayton");
    expect(p.message).toBe("Would you do Deandre Ayton for Jerami Grant + 2030 1st (MEM)?");
    expect(p.kind).toBe("deadline");
    expect(p.ideaKey).toBe("deadline|deandre ayton|min|ask");
  });
});
