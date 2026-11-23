/**
 * The study tools' pure pieces after the Nov 2026 audit (tools/lib; tools have no test folder of their own): what a
 * tool writes over a fit or a report already on disk (BUG-138 to BUG-144).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildOnLive, byRankSource, nflFitWriteRefusal, round2Params } from "../../../tools/lib/fit-guard";
import { readPages, truncatedLine } from "../../../tools/lib/paged";
import { layersStudyA, mergedGateOptions, repeatedBlocks } from "../../../tools/lib/study-merge";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../fixtures/models/${name}`, import.meta.url), "utf8"));

describe("pnpm model:fit over the live fit (audit BUG-033, BUG-138)", () => {
  const live = { out: "fixtures/models/nfl-v1.json", exists: true, liveVersion: "nfl-forecast-v1.2" };
  it("--hazard-only --force without --version is refused: the hazard would change under the live label", () => {
    expect(nflFitWriteRefusal({ ...live, force: true, hazardOnly: true, version: undefined })).toMatch(/--hazard-only .* needs --version .*above nfl-forecast-v1\.2/);
    expect(nflFitWriteRefusal({ ...live, force: true, hazardOnly: true, version: "nfl-forecast-v1.2" })).toMatch(/higher version/);
    expect(nflFitWriteRefusal({ ...live, force: true, hazardOnly: true, version: "nfl-forecast-v1.3" })).toBeUndefined();
  });
  it("keeps the other refusals: no --force, a full refit without a version, hazard-only with no fit to add to", () => {
    expect(nflFitWriteRefusal({ ...live, force: false, hazardOnly: true, version: "nfl-forecast-v1.3" })).toMatch(/without --force/);
    expect(nflFitWriteRefusal({ ...live, force: true, hazardOnly: false, version: undefined })).toMatch(/full refit .* needs --version/);
    expect(nflFitWriteRefusal({ ...live, force: true, hazardOnly: false, version: "nfl-forecast-v1.3" })).toBeUndefined();
    expect(nflFitWriteRefusal({ out: "x.json", exists: false, force: false, hazardOnly: true, version: undefined, liveVersion: undefined })).toMatch(/does not exist/);
    expect(nflFitWriteRefusal({ out: "x.json", exists: false, force: false, hazardOnly: false, version: undefined, liveVersion: undefined })).toBeUndefined();
  });
});

describe("backtest:nba:round2 --write-fit (audit BUG-139)", () => {
  const live = fixture("nba-v1.json").params as { minutesModel?: Record<string, unknown>; returnRamp?: { absence: number; factors: number[] }; rosRotation?: unknown };
  it("only R1 passing keeps the shipped return ramp and every other live block", () => {
    expect(live.returnRamp).toBeDefined();
    const out = round2Params(live, { r1: true });
    expect(out.returnRamp).toEqual(live.returnRamp);
    expect(out.rosRotation).toEqual(live.rosRotation);
    expect(out.minutesModel).toEqual({ ...live.minutesModel, byStart: true });
  });
  it("R2 and R3 set their own blocks; nothing passing changes nothing", () => {
    const out = round2Params(live, { r1: false, r2: { blowoutMargin: 20, blowoutWeight: 0.5 }, r3: { absence: 5, factors: [0.8, 0.9] } });
    expect(out.minutesModel).toMatchObject({ blowoutMargin: 20, blowoutWeight: 0.5 });
    expect(out.returnRamp).toEqual({ absence: 5, factors: [0.8, 0.9] });
    expect(round2Params(live, { r1: false })).toEqual(live);
  });
});

describe("backtest:nba:dynasty --write-fit (audit BUG-140)", () => {
  it("buildOnLive keeps the live notes and adds the refit's after them", () => {
    const live = fixture("nba-dynasty-v1.json") as { version: string; notes: string[]; aging: object };
    expect(live.notes.length).toBeGreaterThan(0);
    const out = buildOnLive(live, { ...live, version: "nba-dynasty-v9", notes: ["aging A2: refit", live.notes[0]!] }, ["aging"], ["notes"]);
    expect(out.notes).toEqual([...live.notes, "aging A2: refit"]); // a note already there is not repeated
    expect(out.version).toBe("nba-dynasty-v9");
    // Without the option the refit's key still wins, as before.
    expect(buildOnLive(live, { ...live, notes: ["only"] }, ["aging"]).notes).toEqual(["only"]);
  });
});

describe("backtest:nba:slots --write-fit, the byRank source (audit BUG-141)", () => {
  // v1.5's source as it was (v1.3's unprefixed round-1 text beside round 2's line); v1.6's writes left it clean.
  const live = "B2 (docs/BRAINSTORM-STUDY.md): NBA box scores 2005-2026, early 10-game rank, the NBA's 3-2-1 draw, every season's pairs; ratio = bucket mean of V / the round mean 2753.5 | round 2: B2-2nd (docs/BRAINSTORM-STUDY.md): NBA box scores 2005-2026, early 10-game rank, the NBA's 3-2-1 draw, every season's pairs; ratio = bucket mean of V / the round mean 712.3";
  it("a round-1 write leaves one round-1 line: the unprefixed v1.3 text goes, round 2's stays", () => {
    expect(live.split(" | ").some((x) => !/^round \d+:/.test(x))).toBe(true); // the stale text v1.5 carried
    // The live fit (v1.6) has one prefixed line per round.
    expect((fixture("nba-dynasty-v1.json").draft.byRank.source as string).split(" | ").map((x) => x.slice(0, 8))).toEqual(["round 1:", "round 2:"]);
    const parts = byRankSource(live, 1, "B2 (new)").split(" | ");
    expect(parts.filter((x) => !x.startsWith("round 2:"))).toEqual(["round 1: B2 (new)"]);
    expect(parts.filter((x) => x.startsWith("round 2:"))).toHaveLength(1);
  });
  it("a round-2 write replaces only round 2's line", () => {
    const parts = byRankSource(live, 2, "B2-2nd (new)").split(" | ");
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe(live.split(" | ")[0]);
    expect(parts[1]).toBe("round 2: B2-2nd (new)");
    expect(byRankSource(undefined, 1, "x")).toBe("round 1: x");
  });
});

describe("pnpm trigger:runs paging (audit BUG-142)", () => {
  const stub = (pages: number) => {
    const seen: string[] = [];
    const get = async (path: string) => {
      seen.push(path);
      const n = seen.length;
      return { data: [{ id: `run_${n}` }], pagination: n < pages ? { next: `c${n}` } : {} };
    };
    return { seen, get };
  };
  it("a list that still has a next page at the limit is marked truncated, and the line says so", async () => {
    const { seen, get } = stub(1000);
    const paged = await readPages("/api/v1/runs?page[size]=100", get, 10);
    expect(paged.items).toHaveLength(10);
    expect(paged.truncated).toBe(true);
    expect(seen[9]).toBe("/api/v1/runs?page[size]=100&page[after]=c9"); // one cursor at a time
    expect(truncatedLine(paged, "runs", "Narrow it with --hours or --task.")).toMatch(/^TRUNCATED: only the newest 10 runs/);
  });
  it("a list that ends inside the limit is complete", async () => {
    const paged = await readPages("/api/v1/runs?page[size]=100", stub(3).get, 10);
    expect(paged).toMatchObject({ truncated: false });
    expect(paged.items).toHaveLength(3);
    expect(truncatedLine(paged, "runs", "")).toBeUndefined();
    expect((await readPages("/x?a=1", stub(10).get, 10)).truncated).toBe(false); // exactly the limit, no next
  });
});

describe("backtest:roster:merge (audit BUG-143)", () => {
  it("inherits the runs' gate: a non-default bias rule, --against and the candidates", () => {
    const run = { biasRule: "none" as const, against: "V2h", candidates: ["V2hMED", "V2hR1"] };
    expect(mergedGateOptions([run, { ...run }])).toEqual({ biasRule: "none", against: "V2h", candidates: ["V2hMED", "V2hR1"] });
    expect(mergedGateOptions([{ biasRule: "per-season" }, { biasRule: "per-season" }])).toEqual({ biasRule: "per-season" });
    expect(mergedGateOptions([{}, {}])).toEqual({ biasRule: "pooled" }); // runs that recorded none: the default, as before
  });
  it("a flag on the merge wins; runs that disagree stop it unless a flag settles it", () => {
    expect(mergedGateOptions([{ biasRule: "none" }, { biasRule: "none" }], { biasRule: "pooled" }).biasRule).toBe("pooled");
    expect(() => mergedGateOptions([{ biasRule: "none" }, { biasRule: "per-season" }])).toThrow(/disagree on --bias-rule/);
    expect(() => mergedGateOptions([{ against: "V2" }, {}])).toThrow(/disagree on --against/);
    expect(mergedGateOptions([{ biasRule: "none" }, {}], { biasRule: "none" }).biasRule).toBe("none");
  });
  it("names the blocks two inputs both carry", () => {
    expect(repeatedBlocks([{ season: 2023, W0: 4 }, { season: 2024, W0: 4 }, { season: 2023, W0: 8 }])).toEqual([]);
    expect(repeatedBlocks([{ season: 2023, W0: 4 }, { season: 2023, W0: 4 }, { season: 2024, W0: 4 }])).toEqual(["2023 W4 (2×)"]);
  });
});

describe("backtest:nba:layers --skip-matchups (audit BUG-144)", () => {
  const now = { ranAt: "2026-11-20", fit: "nba-daily-v1.4" };
  it("the copied study A keeps the date and fit it ran under", () => {
    const old = { ranAt: "2026-10-22", fit: "nba-daily-v1.2", studyA: { draws: 1000, chosen: "S1" } };
    expect(layersStudyA(old, undefined, now)).toEqual({ draws: 1000, chosen: "S1", ranAt: "2026-10-22", fit: "nba-daily-v1.2" });
    // Copied a second time, from a report whose top-level date has moved on: still its own.
    const second = { ranAt: "2026-11-20", fit: "nba-daily-v1.4", studyA: layersStudyA(old, undefined, now)! };
    expect(layersStudyA(second, undefined, { ranAt: "2026-12-01", fit: "nba-daily-v1.5" })).toMatchObject({ ranAt: "2026-10-22", fit: "nba-daily-v1.2" });
  });
  it("a fresh study A is stamped with this run; no previous block stays absent", () => {
    expect(layersStudyA({ ranAt: "2026-10-22", fit: "nba-daily-v1.2", studyA: { draws: 1 } }, { draws: 2 }, now)).toEqual({ draws: 2, ...now });
    expect(layersStudyA({}, undefined, now)).toBeUndefined();
  });
});
