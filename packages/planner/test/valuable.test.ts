import { describe, expect, it } from "vitest";
import { playoffStashes, valuablePlayers, type ValuedRosterPlayer } from "../src/valuable";

const p = (id: string, position: ValuedRosterPlayer["position"], value: number, playoffValue: number, o: Partial<ValuedRosterPlayer> = {}): ValuedRosterPlayer =>
  ({ id, name: id.toUpperCase(), position, value, playoffValue, starter: false, protected: false, ...o });

describe("valuable players", () => {
  const mine = [
    p("qb1", "QB", 200, 40, { starter: true }),
    p("qb2", "QB", 90, 20, { protected: true }),
    p("rb1", "RB", 150, 30, { starter: true }),
    p("rb2", "RB", 80, 15),
    p("rb3", "RB", 55, 10),
    p("wr1", "WR", 60, 12),
    p("k1", "K", 100, 20, { starter: true }),
    p("def1", "DEF", 90, 18, { starter: true }),
  ];
  const replacement = new Map([["QB", { name: "FA QB", value: 70 }], ["RB", { name: "FA RB", value: 50 }], ["WR", { name: "FA WR", value: 58 }]] as const);
  it("names starters, protected players and those clearly above the best free agent, never K or DEF", () => {
    const v = valuablePlayers(mine, replacement);
    expect(v.map((x) => x.id)).toEqual(["qb1", "qb2", "rb1", "rb2"]);
    expect(v.find((x) => x.id === "qb2")!.reason).toMatch(/protected/);
    expect(v.find((x) => x.id === "rb1")!.reason).toMatch(/starts/);
    expect(v.find((x) => x.id === "rb2")!.reason).toBe("30 pts over the best free agent at RB (FA RB) for the rest of the season");
    expect(valuablePlayers(mine, replacement, { margin: 3 }).map((x) => x.id)).toEqual(["qb1", "qb2", "rb1", "rb2", "rb3"]);
    expect(valuablePlayers(mine, new Map()).map((x) => x.id)).toEqual(["qb1", "qb2", "rb1", "rb2", "rb3", "wr1"]);
  });
  it("a bench player ranked startable on a weekly page within the last month is valuable whatever his value now", () => {
    const bye = p("wr9", "WR", 20, 4, { recentRank: { ecr: 3, scrapeDate: "2026-10-02" } }); // on bye this week: tiny rest-of-season value
    const deep = p("wr8", "WR", 20, 4, { recentRank: { ecr: 70, scrapeDate: "2026-10-02" } });
    const v = valuablePlayers([...mine, bye, deep], replacement);
    expect(v.find((x) => x.id === "wr9")!.reason).toBe("ranked WR3 on the 2026-10-02 weekly page: startable within the last month");
    expect(v.some((x) => x.id === "wr8")).toBe(false);
    expect(valuablePlayers([p("k9", "K", 0, 0, { recentRank: { ecr: 1, scrapeDate: "2026-10-02" } })], replacement)).toEqual([]);
  });
  it("suggests stashes best first with distinct drops, skipping valuable, hidden and K/DEF players", () => {
    const valuable = new Set(["qb1", "qb2", "rb1", "rb2"]);
    const fas = [p("fa1", "WR", 75, 30), p("fa2", "RB", 70, 5), p("fa3", "TE", 58, 20), p("fak", "K", 150, 40), p("faq", "QB", 300, 60)];
    const ideas = playoffStashes(mine, fas, valuable, { hiddenPositions: ["QB"] });
    expect(ideas.map((i) => [i.add.id, i.drop.id, i.gain])).toEqual([["fa1", "rb3", 20], ["fa2", "wr1", 10]]);
    expect(ideas[0]!.playoffGain).toBe(20);
    expect(ideas[0]!.summary).toBe("Pick up FA1 (WR) for RB3: +20 rest of season (+20 in the playoff weeks)");
    expect(playoffStashes(mine, fas, valuable, { hiddenPositions: ["QB"], margin: 15 })).toHaveLength(1);
    expect(playoffStashes(mine, fas, valuable, { hiddenPositions: ["QB"], limit: 1 })).toHaveLength(1);
    expect(playoffStashes(mine, fas, new Set(mine.map((x) => x.id)), {})).toEqual([]);
  });
  it("never drops or adds a player whose game has started (audit BUG-068)", () => {
    const valuable = new Set(["qb1", "qb2", "rb1", "rb2"]);
    const fas = [p("fa1", "WR", 75, 30), p("fa2", "RB", 70, 5), p("fa3", "TE", 58, 20)];
    // rb3 (the weakest droppable) and fa1 (the best free agent) are locked: fa2 for wr1 is the one idea left.
    const ideas = playoffStashes(mine, fas, valuable, { locked: new Set(["rb3", "fa1"]) });
    expect(ideas.map((i) => [i.add.id, i.drop.id, i.gain])).toEqual([["fa2", "wr1", 10]]);
  });
});
