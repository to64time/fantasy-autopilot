import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fit, regressionNumbers } from "./regression-input";

const golden = JSON.parse(readFileSync(new URL("./fixtures/regression-w06.json", import.meta.url), "utf8"));

describe("regression: the live numbers without a hazard block", () => {
  it("the plan, the rest-of-season values and the trade values are byte-identical to the pre-availability planner (31ff320)", () => {
    expect((fit.persistence as { hazard?: unknown } | undefined)?.hazard).toBeUndefined();
    expect(JSON.stringify(regressionNumbers(), null, 1)).toBe(JSON.stringify(golden, null, 1));
  });
});
