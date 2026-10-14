import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fit, regressionInput, regressionNumbers } from "./regression-input";

const golden = JSON.parse(readFileSync(new URL("./fixtures/regression-w06.json", import.meta.url), "utf8"));

describe("regression: the expectation path with the shipped fixture", () => {
  it("the plan, the rest-of-season values and the trade weekly values are byte-identical to the pre-availability planner (31ff320), hazard block or not", () => {
    // v1.4: the fixture carries persistence.hazard; it may only enter the simulation's P(play) (docs/MODEL.md → A → "Depth study").
    expect(JSON.stringify(regressionNumbers(), null, 1)).toBe(JSON.stringify(golden, null, 1));
    const stripped = { ...fit, persistence: { ...fit.persistence!, hazard: undefined } };
    expect(JSON.stringify(regressionNumbers({ ...regressionInput(), fit: stripped }), null, 1)).toBe(JSON.stringify(golden, null, 1));
  });
});
