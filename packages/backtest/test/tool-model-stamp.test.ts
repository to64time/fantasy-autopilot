/**
 * The check the two baseball fixture builders run after they write (audit B-15): the values file, the dynasty file and
 * the deadline plan's price must come from one model run, and the tools say so when they do not.
 */
import { describe, expect, it } from "vitest";
import { modelStampProblems, readJsonIfThere } from "../../../tools/lib/model-stamp";

describe("modelStampProblems", () => {
  it("is quiet when the files agree, or are not there to compare", () => {
    expect(modelStampProblems({ values: { modelDate: "2026-12-17" }, dynasty: { modelDate: "2026-12-17", pricePerPar: 158018 }, deadlinePrice: 158018, summaryPrice: 158018.4 })).toEqual([]);
    expect(modelStampProblems({ values: { modelDate: "2026-12-17" } })).toEqual([]);
    expect(modelStampProblems({})).toEqual([]);
  });

  it("names the older file when the two fixtures are from different model days", () => {
    const [p] = modelStampProblems({ values: { modelDate: "2026-12-17" }, dynasty: { modelDate: "2026-12-11" } });
    expect(p).toContain("2026-12-17");
    expect(p).toContain("pnpm mlb:dynasty");
    expect(modelStampProblems({ values: { modelDate: "2026-12-11" }, dynasty: { modelDate: "2026-12-17" } })[0]).toContain("pnpm mlb:values");
  });

  it("says when the deadline plan's typed price is not the model's (the state of Dec 17 2026)", () => {
    const problems = modelStampProblems({ values: { modelDate: "2026-12-17" }, dynasty: { modelDate: "2026-12-11", pricePerPar: 177858 }, deadlinePrice: 177858, summaryPrice: 158018 });
    expect(problems).toHaveLength(3);
    expect(problems.join("\n")).toContain("$158,018");
    expect(problems.join("\n")).toContain("$177,858");
    // After the dynasty rebuild only the typed price is left to change.
    const after = modelStampProblems({ values: { modelDate: "2026-12-17" }, dynasty: { modelDate: "2026-12-17", pricePerPar: 158018 }, deadlinePrice: 177858, summaryPrice: 158018 });
    expect(after).toHaveLength(2);
    expect(after.every((p) => p.includes("$177,858"))).toBe(true);
  });
});

describe("readJsonIfThere", () => {
  it("gives undefined for a missing or broken file instead of stopping the build", () => {
    expect(readJsonIfThere("x", () => '{"a":1}')).toEqual({ a: 1 });
    expect(readJsonIfThere("x", () => "{")).toBeUndefined();
    expect(
      readJsonIfThere("x", () => {
        throw new Error("ENOENT");
      }),
    ).toBeUndefined();
  });
});
