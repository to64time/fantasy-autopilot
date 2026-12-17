import { describe, expect, it } from "vitest";
import { isProtectedPlayer, matchesProtected, protectedLastName, protectedNameKey, protectedAmong, protectedNamedIn } from "../src/index";

describe("the protected-player matcher (audit H-17, B-17)", () => {
  const list = ["Darryn Peterson"];

  it.each([
    ["Darryn Peterson", true],
    ["darryn  PETERSON", true],
    ["Darryn Peterson Jr.", true],
    ["D. Peterson", true],
    ["D Peterson", true],
    ["Peterson", true],
    ["Peterson, Darryn", false], // never written this way by a platform; the words are compared in order
    ["Drew Peterson", false],
    ["Darryn Petersen", false],
    ["Jalen Smith", false],
    ["", false],
  ])("%s on [Darryn Peterson]: %s", (name, want) => {
    expect(isProtectedPlayer(name, list)).toBe(want);
  });

  it("reads accents, punctuation and suffixes as the same player", () => {
    expect(matchesProtected("Nikola Jokic", "Nikola Jokić")).toBe(true);
    expect(matchesProtected("Jaren Jackson", "Jaren Jackson Jr.")).toBe(true);
    expect(matchesProtected("Jaren Jackson III", "Jaren Jackson Jr.")).toBe(true);
    expect(matchesProtected("DL Hall", "D.L. Hall")).toBe(true);
    expect(matchesProtected("De'Aaron Fox", "DeAaron Fox")).toBe(true);
    expect(protectedNameKey("Jaren Jackson Jr.")).toBe("jaren jackson");
    expect(protectedLastName("Jimmy Butler III")).toBe("butler");
  });

  it("a listed last name alone covers every player with it; an initial that could be two players protects both", () => {
    expect(isProtectedPlayer("Drew Peterson", ["Peterson"])).toBe(true);
    expect(isProtectedPlayer("Darryn Peterson", ["D. Peterson"])).toBe(true);
    expect(isProtectedPlayer("Drew Peterson", ["D. Peterson"])).toBe(true);
    expect(isProtectedPlayer("Marcus Peterson", ["D. Peterson"])).toBe(false);
  });

  it("finds the protected name among a trade's names, and in a drafted message", () => {
    expect(protectedAmong(["Jalen Smith", "D. Peterson"], list)).toBe("D. Peterson");
    expect(protectedAmong(["Jalen Smith"], list)).toBeUndefined();
    expect(protectedNamedIn("I'd send you Peterson and a first for Banchero", list)).toBe("Darryn Peterson");
    expect(protectedNamedIn("Peterson's deal is long, so no", list)).toBe("Darryn Peterson");
    expect(protectedNamedIn("Not right now, thanks", list)).toBeUndefined();
    expect(protectedNamedIn("anything", [])).toBeUndefined();
  });
});
