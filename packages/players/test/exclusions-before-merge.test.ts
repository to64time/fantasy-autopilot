/**
 * Audit BUG-118: the crosswalk build left the excluded source rows out after the merge. The merge joins on the gsis id,
 * so an excluded row carrying a rostered player's gsis id was merged into him first (its ids filling his blanks) and
 * then matched nothing, and the build said "fixed at the source: delete the row".
 */
import { describe, expect, it } from "vitest";
import { type PlayerRecord, applyExclusions, applyExclusionsToSources, describeExclusions, mergeRecords, parseExclusions, unmatchedExclusions } from "../src/index";

const exclusions = parseExclusions('gsis_id,name,source\n00-0031320,Fred Williams,"DynastyProcess row with Kevin Smith\'s ids"\n');
// nflverse has the real player, with two ids blank; DynastyProcess has the wrong row under his gsis id, and his own row.
const rosters = (): PlayerRecord[] => [{ id: "00-0031320", name: "Kevin Smith", position: "WR", team: "SEA", gsisId: "00-0031320", sleeperId: "2295" }];
const dp = (): PlayerRecord[] => [
  { id: "00-0031320", name: "Fred Williams", position: "WR", team: "KC", gsisId: "00-0031320", sleeperId: "2295", yahooId: "99999", fantasyprosId: "fp-fred" },
  { id: "00-0040000", name: "Someone Else", position: "RB", gsisId: "00-0040000", fantasyprosId: "fp-else" },
];

describe("crosswalk exclusions run before the merge (audit BUG-118)", () => {
  it("the old order merges the excluded row into the rostered player, then finds nothing to leave out", () => {
    const merged = mergeRecords(rosters(), dp());
    const after = applyExclusions(merged, exclusions);
    expect(after.kept.find((r) => r.gsisId === "00-0031320")).toMatchObject({ name: "Kevin Smith", yahooId: "99999", fantasyprosId: "fp-fred" });
    expect(unmatchedExclusions(after)).toHaveLength(1);
  });
  it("each source loses the row first: the real player keeps his own ids and the exclusion is counted", () => {
    const bySource = applyExclusionsToSources([rosters(), dp()], exclusions);
    expect(bySource.kept.map((s) => s.length)).toEqual([1, 1]);
    const merged = mergeRecords(bySource.kept[0]!, bySource.kept[1]!);
    expect(merged.map((r) => r.name)).toEqual(["Kevin Smith", "Someone Else"]);
    const kevin = merged[0]!;
    expect(kevin).toMatchObject({ team: "SEA", sleeperId: "2295" });
    expect(kevin.yahooId).toBeUndefined();
    expect(kevin.fantasyprosId).toBeUndefined();
    expect(unmatchedExclusions(bySource)).toEqual([]);
    expect(describeExclusions(bySource)).toEqual(["exclusions: 1 source row(s) left out", "  left out: Fred Williams carrying gsis 00-0031320 (1 row)"]);
  });
  it("counts across the sources, and still says when a row matched nothing in any of them", () => {
    const both = applyExclusionsToSources([[...rosters(), dp()[0]!], dp()], exclusions);
    expect(both.removed[0]!.count).toBe(2);
    const none = applyExclusionsToSources([rosters(), [dp()[1]!]], exclusions);
    expect(none.kept.map((s) => s.length)).toEqual([1, 1]);
    expect(unmatchedExclusions(none).map((e) => e.name)).toEqual(["Fred Williams"]);
  });
});
