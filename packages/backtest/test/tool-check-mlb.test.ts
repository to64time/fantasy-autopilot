import { describe, expect, it } from "vitest";
import { mlbCheckPlan, venvPythons } from "../../../tools/lib/check-mlb";

describe("pnpm check:mlb (audits H-01, R-30)", () => {
  const [posix, windows] = venvPythons("/repo/mlb");
  it("runs pytest with the virtualenv's interpreter when it can import pytest and the model", () => {
    expect(mlbCheckPlan("/repo/mlb", (p) => p === posix, () => true)).toEqual({ run: true, python: posix });
    // Kyle's PC keeps the interpreter under Scripts.
    expect(mlbCheckPlan("/repo/mlb", (p) => p === windows, () => true)).toEqual({ run: true, python: windows });
  });
  it("skips, with the command that sets it up, when there is no virtualenv or it lacks pytest or the package", () => {
    expect(mlbCheckPlan("/repo/mlb", () => false, () => true)).toEqual({ run: false, reason: expect.stringMatching(/no virtualenv in mlb\/\.venv .*uv pip install/) });
    expect(mlbCheckPlan("/repo/mlb", () => true, () => false)).toEqual({ run: false, reason: expect.stringMatching(/cannot import pytest and fa_mlb/) });
  });
});
