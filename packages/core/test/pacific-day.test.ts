import { describe, expect, it } from "vitest";
import { pacificDay } from "../src/index";

describe("pacificDay (audit H-15)", () => {
  it("is the Pacific calendar day, in winter and in summer, either side of midnight", () => {
    expect(pacificDay(new Date("2026-12-23T07:59:59Z"))).toBe("2026-12-22");
    expect(pacificDay(new Date("2026-12-23T08:00:00Z"))).toBe("2026-12-23");
    expect(pacificDay(new Date("2027-07-04T06:59:59Z"))).toBe("2027-07-03");
    expect(pacificDay(new Date("2027-07-04T07:00:00Z"))).toBe("2027-07-04");
  });
  it("matches the form the local copies used", () => {
    for (const iso of ["2026-01-01T03:00:00Z", "2026-03-08T10:30:00Z", "2026-11-01T09:30:00Z", "2027-03-24T23:15:00Z"]) {
      const d = new Date(iso);
      expect(pacificDay(d)).toBe(d.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }));
    }
  });
});
