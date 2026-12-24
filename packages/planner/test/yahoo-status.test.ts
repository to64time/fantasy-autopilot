import { describe, expect, it } from "vitest";
import { knownStatusWord, yahooStatus } from "../src/index";

describe("Yahoo's status word (audit D-22)", () => {
  it("keeps every word the planner knows", () => {
    expect(yahooStatus("")).toBe("");
    expect(yahooStatus("P")).toBe("");
    expect(yahooStatus("Q")).toBe("Q");
    expect(yahooStatus("d")).toBe("D");
    for (const w of ["O", "IR", "IR-R", "PUP-P", "NFI-R", "SUSP", "NA"]) expect(yahooStatus(w)).toBe("O");
  });
  it("reads a word outside the list as Questionable, never as healthy", () => {
    for (const w of ["DTD", "GTD", "INA", "IR-NR", "COVID-19"]) {
      expect(knownStatusWord(w)).toBe(false);
      expect(yahooStatus(w)).toBe("Q");
    }
  });
});
