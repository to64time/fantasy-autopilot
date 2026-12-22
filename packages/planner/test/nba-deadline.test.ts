/**
 * The deadline plan (Kyle, Dec 6 2026; docs/DEADLINE-PLAN.md): the plan file parses, and the board picks tonight's
 * pitches in order, one per player and per team, waiting on answers, open conversations, dead ones, stale pieces and
 * the CBA check.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type DeadlineBoardInput, type DeadlinePlan, deadlineBoard, deadlineKey, parseDeadlinePlan, parsePickName, passKey, phaseOn } from "../src";

const root = new URL("../../../", import.meta.url).pathname;
const real = parseDeadlinePlan(JSON.parse(readFileSync(root + "leagues/hawks/deadline-plan.json", "utf8")));

const plan: DeadlinePlan = {
  deadline: "2027-01-15",
  goal: "",
  phases: [
    { from: "2026-12-07", price: "ask", label: "Ask", text: "" },
    { from: "2026-12-21", price: "floor", label: "Floor", text: "" },
  ],
  weeks: [{ from: "2026-12-07", to: "2026-12-13", label: "Week 1", focus: [] }],
  sell: [
    {
      name: "Achiuwa",
      goal: "",
      targets: [
        { teamId: "den", team: "Denver", from: "2026-12-06", ask: ["Poeltl", "2032 2nd (DEN)"], sent: "2026-12-06", why: "" },
        { teamId: "nyk", team: "New York", from: "2026-12-09", ask: ["Bagley", "2030 2nd (NY)"], floor: ["Bagley"], why: "" },
      ],
    },
    { name: "Ayton", goal: "", targets: [{ teamId: "min", team: "Minnesota", from: "2026-12-07", ask: ["Grant", "2030 1st (MEM)"], floor: ["Grant"], why: "" }, { teamId: "phx", team: "Phoenix", from: "2026-12-10", ask: ["C. Johnson"], why: "" }] },
    { name: "Kuzma", goal: "", start: "2026-12-14", targets: [{ teamId: "min", team: "Minnesota", from: "2026-12-14", ask: ["Grant", "Hendricks"], why: "" }, { teamId: "tor", team: "Toronto", from: "2026-12-14", ask: ["K. Johnson"], why: "" }] },
  ],
  hold: [{ name: "Peterson", why: "untouchable" }],
};

const legal = () => ({ verdict: "legal" as const });
const base = (today: string, extra: Partial<DeadlineBoardInput> = {}): DeadlineBoardInput => ({ plan, today, roster: ["Achiuwa", "Ayton", "Kuzma", "Peterson"], pitched: new Map(), busyTeams: new Set(), inTalks: new Set(), check: legal, ...extra });

describe("the deadline plan file", () => {
  it("parses, with every pick name readable and the deadline Jan 15", () => {
    expect(real.deadline).toBe("2027-01-15");
    expect(real.sell.length).toBeGreaterThan(5);
    for (const s of real.sell) for (const t of s.targets) for (const x of [...t.ask, ...(t.floor ?? [])]) if (/\d{4} (1st|2nd)/.test(x)) expect(parsePickName(x), x).toBeDefined();
    expect(real.hold.map((h) => h.name)).toContain("Darryn Peterson");
    expect(real.sell.map((s) => s.name)).not.toContain("Darryn Peterson");
  });
  it("refuses a bad file", () => {
    expect(() => parseDeadlinePlan({ ...plan, deadline: "Jan 15" })).toThrow(/deadline/);
    expect(() => parseDeadlinePlan({ ...plan, sell: [{ name: "X", goal: "", targets: [{ teamId: "a", team: "A", from: "2026-12-07", ask: [], why: "" }] }] })).toThrow(/no ask/);
    expect(() => parseDeadlinePlan({ ...plan, hold: [{ name: "Kuzma", why: "" }] })).toThrow(/both/);
  });
  it("keeps salary only within Kyle's keepUpTo (Kuzma: up to half, Dec 21 2026)", () => {
    const kuz = real.sell.find((x) => x.name === "Kyle Kuzma")!;
    expect(kuz.keepUpTo).toBe(17_500_000);
    expect(kuz.deal).toBe("$35M expiring");
    expect(kuz.targets.filter((t) => t.keep).length).toBeGreaterThan(0);
    for (const s of real.sell) for (const t of s.targets) if (t.keep) expect(t.keep).toBeLessThanOrEqual(s.keepUpTo!);
    expect(real.hold.map((h) => h.name)).toEqual(["Darryn Peterson", "Zuby Ejiofor"]);
    const one = (keepUpTo?: number) => ({ ...plan, sell: [{ name: "X", goal: "", ...(keepUpTo ? { keepUpTo } : {}), targets: [{ teamId: "a", team: "A", from: "2026-12-07", ask: ["Y"], keep: 10_000_000, why: "" }] }] });
    expect(() => parseDeadlinePlan(one())).toThrow(/keepUpTo/);
    expect(() => parseDeadlinePlan(one(5_000_000))).toThrow(/keepUpTo/);
    expect(parseDeadlinePlan(one(10_000_000)).sell[0]!.targets[0]!.keep).toBe(10_000_000);
  });
  it("reads a pick name", () => {
    expect(parsePickName("2031 1st (MIN)")).toEqual({ year: 2031, round: 1, from: "MIN" });
    expect(parsePickName("Jerami Grant")).toBeUndefined();
  });
});

describe("tonight's deadline board", () => {
  it("checks a kept-salary target with the kept amount and names it in the key, the line and the deal", () => {
    const seen: Array<{ amount?: number }> = [];
    const kept: DeadlinePlan = { ...plan, sell: [{ name: "Kuzma", goal: "", deal: "$35M expiring", keepUpTo: 17_500_000, targets: [{ teamId: "sas", team: "San Antonio", from: "2026-12-07", keep: 17_500_000, ask: ["Wiggins"], why: "" }] }] };
    const b = deadlineBoard(base("2026-12-09", { plan: kept, check: (t) => (seen.push({ ...(t.keep ? { amount: t.keep.amount } : {}) }), { verdict: "legal" }) }));
    expect(seen).toEqual([{ amount: 17_500_000 }]);
    const t = b.due[0]!;
    expect(t.keep).toEqual({ name: "Kuzma", amount: 17_500_000 });
    expect(t.deal).toBe("$35M expiring");
    expect(t.key).toBe(deadlineKey("Kuzma", "sas", "ask", ["Wiggins"], 17_500_000));
    expect(t.key).not.toBe(deadlineKey("Kuzma", "sas", "ask", ["Wiggins"]));
    expect(b.players[0]!.line).toContain("keeping $17.5M of his salary");
  });
  it("week 1: Ayton's first target is due; Achiuwa waits for Denver's answer; Kuzma not yet", () => {
    const b = deadlineBoard(base("2026-12-07"));
    expect(b.due.map((t) => `${t.give[0]}>${t.teamId}`)).toEqual(["Ayton>min"]);
    expect(b.players.find((p) => p.name === "Achiuwa")!.line).toMatch(/New York.*opens 2026-12-09/);
    expect(b.players.find((p) => p.name === "Kuzma")!.status).toBe("not-yet");
    expect(b.daysLeft).toBe(39);
    expect(b.week?.label).toBe("Week 1");
  });
  it("after three days with no answer, Achiuwa's next target opens", () => {
    const b = deadlineBoard(base("2026-12-09", { pitched: new Map([[deadlineKey("Ayton", "min", "ask", ["Grant", "2030 1st (MEM)"]), "2026-12-07"]]) }));
    expect(b.due.map((t) => t.teamId)).toEqual(["nyk"]);
  });
  it("a player in an open conversation waits; a busy team is skipped for the next", () => {
    const b = deadlineBoard(base("2026-12-10", { inTalks: new Set(["achiuwa"]), busyTeams: new Set(["min"]) }));
    expect(b.players.find((p) => p.name === "Achiuwa")!.status).toBe("in-talks");
    expect(b.due.map((t) => t.teamId)).toEqual(["phx"]);
    expect(b.players.find((p) => p.name === "Ayton")!.targets[0]!.state).toBe("busy");
  });
  it("one pitch per team a night, and the night's limit", () => {
    const b = deadlineBoard(base("2026-12-14", { pitched: new Map([[deadlineKey("Achiuwa", "nyk", "ask", ["Bagley", "2030 2nd (NY)"]), "2026-12-09"]]) }));
    // Ayton → Minnesota and Kuzma → Minnesota open the same night: Kuzma is queued, not moved to Toronto.
    expect(b.due.map((t) => `${t.give[0]}>${t.teamId}`)).toEqual(["Ayton>min"]);
    expect(b.players.find((p) => p.name === "Kuzma")!.targets[0]!.state).toBe("queued");
    expect(deadlineBoard(base("2026-12-14", { max: 0 })).due).toEqual([]);
  });
  it("a sold player, a stale piece, a blocked check and a dead conversation are never pitched", () => {
    const sold = deadlineBoard(base("2026-12-10", { roster: ["Achiuwa", "Kuzma"] }));
    expect(sold.players.find((p) => p.name === "Ayton")!.status).toBe("sold");
    const stale = deadlineBoard(base("2026-12-10", { theirs: (team, p) => !(team === "min" && p === "Grant") }));
    expect(stale.players.find((p) => p.name === "Ayton")!.targets[0]!.state).toBe("stale");
    expect(stale.due.map((t) => t.teamId)).toContain("phx");
    const blocked = deadlineBoard(base("2026-12-07", { check: (t) => (t.teamId === "min" ? { verdict: "illegal" } : { verdict: "legal" }) }));
    expect(blocked.players.find((p) => p.name === "Ayton")!.targets[0]!.state).toBe("blocked");
    const dead = deadlineBoard(base("2026-12-07", { dead: new Set(["min|ayton"]) }));
    expect(dead.players.find((p) => p.name === "Ayton")!.targets[0]!.state).toBe("dead");
    const unchecked = deadlineBoard(base("2026-12-07", { check: () => undefined }));
    expect(unchecked.due).toEqual([]);
  });
  it("the floor: a team that heard the ask hears the floor once, a week later", () => {
    expect(phaseOn(plan, "2026-12-21").price).toBe("floor");
    const asked = new Map([[deadlineKey("Ayton", "min", "ask", ["Grant", "2030 1st (MEM)"]), "2026-12-17"], [deadlineKey("Achiuwa", "nyk", "ask", ["Bagley", "2030 2nd (NY)"]), "2026-12-09"]]);
    const b = deadlineBoard(base("2026-12-21", { pitched: asked }));
    const min = b.players.find((p) => p.name === "Ayton")!.targets[0]!;
    expect(min.state).toBe("later");
    expect(min.get).toEqual(["Grant"]);
    expect(b.due.find((t) => t.teamId === "nyk")?.get).toEqual(["Bagley"]);
    const later = deadlineBoard(base("2026-12-24", { pitched: asked }));
    expect(later.players.find((p) => p.name === "Ayton")!.targets[0]!.state).toBe("due");
  });
  it("a pass sends that target to its floor at once; with no floor, or a second pass, it is dead (Dec 8 2026, fix 4)", () => {
    const once = deadlineBoard(base("2026-12-09", { pitched: new Map([[deadlineKey("Ayton", "min", "ask", ["Grant", "2030 1st (MEM)"]), "2026-12-07"]]), passes: { [passKey("min", "Ayton")]: 1 } }));
    const min = once.players.find((p) => p.name === "Ayton")!.targets[0]!;
    expect(min.price).toBe("floor");
    expect(min.get).toEqual(["Grant"]);
    expect(min.state).toBe("due");
    // No floor: dead once this very ask was heard; an ask the plan has changed since is still pitched.
    const heard = new Map([[deadlineKey("Ayton", "phx", "ask", ["C. Johnson"]), "2026-12-10"]]);
    expect(deadlineBoard(base("2026-12-14", { pitched: heard, passes: { [passKey("phx", "Ayton")]: 1 } })).players.find((p) => p.name === "Ayton")!.targets[1]!.state).toBe("dead");
    expect(deadlineBoard(base("2026-12-10", { passes: { [passKey("phx", "Ayton")]: 1 } })).players.find((p) => p.name === "Ayton")!.targets[1]!.state).not.toBe("dead");
    const twice = deadlineBoard(base("2026-12-09", { passes: { [passKey("min", "Ayton")]: 2 } }));
    expect(twice.players.find((p) => p.name === "Ayton")!.targets[0]!).toMatchObject({ state: "dead", reason: "Minnesota passed 2 times" });
  });
  it("a changed ask is a new pitch: the key names the version", () => {
    const old = new Map([[deadlineKey("Ayton", "min", "ask", ["Grant", "2030 1st (MEM)", "a 2nd"]), "2026-12-07"]]);
    const b = deadlineBoard(base("2026-12-11", { pitched: old }));
    expect(b.players.find((p) => p.name === "Ayton")!.targets[0]!.state).toBe("due");
  });
  it("nothing new on the last day or after the deadline", () => {
    expect(deadlineBoard(base("2027-01-15")).due).toEqual([]);
    expect(deadlineBoard(base("2027-01-16")).players.every((p) => p.status === "closed")).toBe(true);
  });
});
