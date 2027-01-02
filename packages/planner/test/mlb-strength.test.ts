/**
 * Team strength and farms in the AAA league (`mlb/strength.ts`; docs/BASEBALL-REPORT.md): the assignment is exact (a
 * property test against every permutation), the lineup lets a 1B/3B cover third so a better first baseman starts, a
 * player counts for a season only while FODS shows him signed, controlled or in the minors for it, and a player signed
 * after the model's run is found by name, never a rostered one.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { BaseballRosterPlayer } from "../src/mlb/desk";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HIT_SLOTS, type MlbValuesFile, RP_SLOTS, SP_SLOTS, bestLineup, bestPar, hitterPar, hungarian, leagueFarms, leagueStrength, onTeamIn, playerNameKey, teamStrength, valueOf, withPitcherRoles } from "../src/mlb/strength";

const REPL = { C: 1.7, "1B": 1.8, "2B": 1.9, SS: 1.9, "3B": 2.0, OF: 2.0, UT: 2.0, SP: 8.3, RP: 1.9 };

/** The best total by trying every assignment (rows ≤ columns ≤ 6). */
function brute(w: number[][]): number {
  const n = w.length;
  const m = w[0]!.length;
  let best = -Infinity;
  const used = new Array<boolean>(m).fill(false);
  const go = (i: number, sum: number) => {
    if (i === n) {
      best = Math.max(best, sum);
      return;
    }
    for (let j = 0; j < m; j++) {
      if (used[j]) continue;
      used[j] = true;
      go(i + 1, sum + w[i]![j]!);
      used[j] = false;
    }
  };
  go(0, 0);
  return best;
}

describe("hungarian", () => {
  it("finds the best assignment (every permutation tried)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }).chain((n) => fc.integer({ min: n, max: 6 }).chain((m) => fc.array(fc.array(fc.integer({ min: 0, max: 200 }), { minLength: m, maxLength: m }), { minLength: n, maxLength: n }))),
        (w) => {
          const cols = hungarian(w);
          expect(new Set(cols).size).toBe(w.length);
          expect(cols.reduce((s, j, i) => s + w[i]![j]!, 0)).toBe(brute(w));
        },
      ),
      { numRuns: 300 },
    );
  });
});

const hitter = (name: string, elig: string[], pts: number, g: number) => ({ name, elig: [...elig, "UT"], hit: [pts, g] as [number, number] });

describe("the lineup", () => {
  it("prices a hitter by slot: points minus games times the slot's replacement rate", () => {
    const v = hitter("A", ["1B", "3B"], 400, 150);
    expect(hitterPar(v, "1B", REPL)).toBeCloseTo(130);
    expect(hitterPar(v, "3B", REPL)).toBeCloseTo(100);
    expect(hitterPar(v, "SS", REPL)).toBe(0);
    expect(bestPar(v, REPL)).toBeCloseTo(130);
  });

  it("lets a 1B/3B cover third so a better first baseman starts", () => {
    const lu = bestLineup(
      [
        { id: "a", value: hitter("Corner", ["1B", "3B"], 400, 150) },
        { id: "b", value: hitter("First", ["1B"], 460, 150) },
      ],
      REPL,
    );
    const at = Object.fromEntries(lu.starters.map((s) => [s.slot, s.name]));
    expect(at["1B"]).toBe("First");
    expect(at["3B"]).toBe("Corner");
    expect(lu.total).toBeCloseTo(460 - 150 * 1.8 + (400 - 150 * 2.0));
  });

  it("caps starters at six and relievers at four; a pitcher with no SP or RP tag can relieve", () => {
    const sp = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, value: { name: `SP${i}`, elig: ["SP"], pitchPar: 100 - i } }));
    const rp = [{ id: "r1", value: { name: "Generic", elig: [], pitchPar: 30 } }, { id: "r2", value: { name: "Swing", elig: ["SP", "RP"], pitchPar: 20 } }];
    const lu = bestLineup([...sp, ...rp], REPL);
    expect(lu.starters.filter((s) => s.slot === "SP").map((s) => s.name).sort()).toEqual(["SP0", "SP1", "SP2", "SP3", "SP4", "SP5"]);
    // The two starters left over cannot relieve (SP only); a pitcher tagged RP or with no tag can.
    expect(lu.starters.filter((s) => s.slot === "RP").map((s) => s.name).sort()).toEqual(["Generic", "Swing"]);
    expect(lu.pitch).toBeCloseTo(100 + 99 + 98 + 97 + 96 + 95 + 30 + 20);
  });

  it("holds a pitcher the league counts as a starter to the SP slots (Justin's answer 4: an SP or an RP, never both)", () => {
    const file = (players: MlbValuesFile["players"], freeAgents?: MlbValuesFile["freeAgents"]): MlbValuesFile => ({ season: 2027, modelDate: "2026-12-24", model: "test", sources: {}, replacement: REPL, players, ...(freeAgents ? { freeAgents } : {}) });
    // Six starters better than him and one open relief slot: listed RP,SP he relieves; held to SP he sits.
    const sp = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`s${i}`, { name: `SP${i}`, elig: ["SP"], pitchPar: 100 - i }]));
    const values = file({ ...sp, m: { name: "Nick Martinez", elig: ["RP", "SP"], pitchPar: 32.8 } }, { "sean newcomb": { name: "Sean Newcomb", elig: ["RP", "SP"], pitchPar: 52.6 } });
    const lineup = (v: MlbValuesFile) => bestLineup(Object.entries(v.players).map(([id, value]) => ({ id, value })), REPL);
    expect(lineup(values).starters.find((s) => s.name === "Nick Martinez")?.slot).toBe("RP");
    const held = withPitcherRoles(values, [{ player: "Nick Martinez", role: "SP" }]);
    expect(held.players.m!.elig).toEqual(["SP"]);
    expect(held.players.m!.pitchPar).toBe(32.8);
    expect(lineup(held).starters.some((s) => s.name === "Nick Martinez")).toBe(false);
    expect(lineup(held).pitch).toBeCloseTo(lineup(values).pitch - 32.8);
    // Matched by name, free agents too; a pitcher not named keeps FODS's list; the input is untouched.
    expect(withPitcherRoles(values, [{ player: "Seán Newcomb", role: "RP" }]).freeAgents!["sean newcomb"]!.elig).toEqual(["RP"]);
    expect(held.freeAgents!["sean newcomb"]!.elig).toEqual(["RP", "SP"]);
    expect(values.players.m!.elig).toEqual(["RP", "SP"]);
    expect(withPitcherRoles(values, [])).toBe(values);
  });
});

const player = (id: string, name: string, status: string, contract: BaseballRosterPlayer["contract"]): BaseballRosterPlayer => ({ id, name, milb: false, positions: [], status, statusText: status, section: "", contract });

describe("who counts in a season", () => {
  it("salary, TC, ARB and an unsigned minor leaguer count; UFA, a blank year and a minor leaguer with a contract that ended do not", () => {
    expect(onTeamIn(player("a", "A", "active", { "2026": 5e6, "2027": 6e6 }), 2027)).toBe(true);
    expect(onTeamIn(player("b", "B", "active", { "2026": 7.6e5, "2027": "TC" }), 2027)).toBe(true);
    expect(onTeamIn(player("c", "C", "forty-minors", { "2027": "ARB2" }), 2027)).toBe(true);
    expect(onTeamIn(player("d", "D", "minors", {}), 2027)).toBe(true);
    expect(onTeamIn(player("e", "E", "active", { "2026": 6e6, "2027": "UFA" }), 2027)).toBe(false);
    expect(onTeamIn(player("f", "F", "active", { "2026": 6e6 }), 2027)).toBe(false);
    expect(onTeamIn(player("g", "G", "minors", { "2026": 7.6e5 }), 2027)).toBe(false);
  });
});

const values: MlbValuesFile = {
  season: 2027,
  modelDate: "2026-12-11",
  model: "test",
  sources: {},
  replacement: REPL,
  players: {
    "aaaaaaaa-1": hitter("Star First", ["1B"], 500, 150),
    "bbbbbbbb-1": { name: "Ace", elig: ["SP"], pitchPar: 150 },
    "cccccccc-1": { name: "Kid", elig: [], prospect: { valueM: 20, level: "AA", org: "ATL", age: 20 } },
    "dddddddd-1": hitter("Max Muncy", ["2B"], 300, 150),
  },
  freeAgents: { [playerNameKey("José Ramírez Jr.")]: hitter("José Ramírez Jr.", ["3B"], 450, 150), "max muncy": hitter("Max Muncy", ["3B"], 380, 150) },
  known: ["aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd", "eeeeeeee"],
};

describe("values by id, then by name for a signing since the model's run", () => {
  it("normalizes names", () => {
    expect(playerNameKey("José Ramírez Jr.")).toBe("jose ramirez");
    expect(playerNameKey("Ke'Bryan Hayes")).toBe("ke bryan hayes");
  });

  it("matches a new FODS id by name, never a player rostered at the run", () => {
    expect(valueOf(values, { id: "aaaaaaaa-1", name: "Anyone" })?.name).toBe("Star First");
    expect(valueOf(values, { id: "ffffffff-1", name: "Jose Ramirez" })?.name).toBe("José Ramírez Jr.");
    // Rostered at the run with no PAR: a free agent who shares his name is someone else.
    expect(valueOf(values, { id: "eeeeeeee-1", name: "Max Muncy" })).toBeUndefined();
    expect(valueOf(values, { id: "ffffffff-2", name: "Nobody Known" })).toBeUndefined();
  });

  it("ranks teams and farms from the rosters", () => {
    const teams = [
      { team: "Gwinnett Stripers", teamId: "gw", players: [player("aaaaaaaa-1", "Star First", "active", { "2027": 2e7 }), player("cccccccc-1", "Kid", "minors", {}), player("ffffffff-1", "Jose Ramirez", "active", { "2027": 3e7 })] },
      { team: "Jacksonville Jumbo Shrimp", teamId: "jax", players: [player("bbbbbbbb-1", "Ace", "active", { "2027": "ARB1" }), player("dddddddd-1", "Max Muncy", "active", { "2026": 1e6, "2027": "UFA" })] },
    ];
    const s = leagueStrength(teams, values);
    expect(s.map((t) => [t.team, t.rank, Math.round(t.total)])).toEqual([
      ["Gwinnett Stripers", 1, Math.round(500 - 150 * 1.8 + (450 - 150 * 2.0))],
      ["Jacksonville Jumbo Shrimp", 2, 150],
    ]);
    expect(teamStrength(teams[1]!, values).starters.map((x) => x.name)).toEqual(["Ace"]);
    const f = leagueFarms(teams, values);
    expect(f[0]).toMatchObject({ team: "Gwinnett Stripers", totalM: 20, rank: 1, prospects: [{ name: "Kid", valueM: 20, level: "AA", org: "ATL", age: 20 }] });
    expect(f[1]).toMatchObject({ team: "Jacksonville Jumbo Shrimp", totalM: 0, rank: 2 });
  });
});

describe("the lineup shape against the ruleset (audit H-10)", () => {
  const ROOT = resolve(import.meta.dirname, "../../..");
  const text = (path: string) => readFileSync(resolve(ROOT, path), "utf8");
  const ruleset = JSON.parse(text("leagues/baseball/ruleset.v1.json")) as { roster: { starters: Array<{ slot: string; count: number }> } };
  const starters = ruleset.roster.starters;
  const count = (slot: string) => starters.find((s) => s.slot === slot)?.count ?? 0;
  const hitters = starters.filter((s) => s.slot !== "SP" && s.slot !== "RP").flatMap((s) => Array<string>(s.count).fill(s.slot));

  it("the values' hitters and relievers are the ruleset's daily starters", () => {
    expect([...HIT_SLOTS].sort()).toEqual([...hitters].sort());
    expect(RP_SLOTS).toBe(count("RP"));
  });

  it("the values' six starters are the season's count (the CBA's six on the 26-man), not the day's SP slots", () => {
    // The day has the ruleset's SP slots (2; FODS's page footnote says 1, a question for Justin); over a season a
    // team's starts come from the six starters the CBA allows on the 26-man, so the values count six.
    const lineups = JSON.parse(text("leagues/baseball/lineups.json")) as { callUps: { spMax: number } };
    expect(SP_SLOTS).toBe(lineups.callUps.spMax);
    expect(count("SP")).toBeGreaterThanOrEqual(1);
    expect(count("SP")).toBeLessThanOrEqual(SP_SLOTS);
  });

  it("the Python model's copy (mlb/src/fa_mlb/league.py) and the site's slot order say the same", () => {
    const py = text("mlb/src/fa_mlb/league.py");
    const hit = /^HIT_SLOTS = \[([^\]]*)\]$/m.exec(py);
    const pitch = /^SP_SLOTS, RP_SLOTS = (\d+), (\d+)$/m.exec(py);
    expect(hit, "league.py's HIT_SLOTS line").not.toBeNull();
    expect(pitch, "league.py's SP_SLOTS, RP_SLOTS line").not.toBeNull();
    expect(hit![1]!.split(",").map((x) => x.trim().replace(/^"|"$/g, ""))).toEqual([...HIT_SLOTS]);
    expect([Number(pitch![1]), Number(pitch![2])]).toEqual([SP_SLOTS, RP_SLOTS]);
    const order = /const ORDER = \[([^\]]*)\]/.exec(text("apps/web/components/GwinnettLineup.tsx"));
    expect(order, "GwinnettLineup.tsx's ORDER").not.toBeNull();
    const slots = order![1]!.split(",").map((x) => x.trim().replace(/^"|"$/g, ""));
    for (const s of starters) expect(slots, `the site orders ${s.slot}`).toContain(s.slot);
  });
});
