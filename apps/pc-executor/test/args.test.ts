import { describe, expect, it } from "vitest";
import { parseExecutorArgs } from "../src/args";
import { SetupError } from "../src/loop";

const defaults = { season: "2026", teams: "12", "reimport-hours": "6", "wake-seconds": "15" };

describe("the PC executor's command-line values (audit R-25)", () => {
  it("reads the defaults and plain whole numbers", () => {
    expect(parseExecutorArgs("run", defaults)).toEqual({ week: undefined, loop: 0, season: 2026, teams: 12, reimportHours: 6, wakeSeconds: 15 });
    expect(parseExecutorArgs("read", { ...defaults, week: "7", loop: "300", "wake-seconds": "0" })).toEqual({ week: 7, loop: 300, season: 2026, teams: 12, reimportHours: 6, wakeSeconds: 0 });
  });
  it("stops on a week that is not 1-18, and on read without a week", () => {
    for (const week of ["abc", "", "0", "19", "7.5", "-3", "1e1", "0x7", " "]) {
      expect(() => parseExecutorArgs("read", { ...defaults, week }), week).toThrow(SetupError);
    }
    expect(() => parseExecutorArgs("read", defaults)).toThrow(/--week is required for read/);
    expect(parseExecutorArgs("run", defaults).week).toBeUndefined();
  });
  it("stops on a loop, team count, season or second-count that is not a whole number in range, naming the flag", () => {
    expect(() => parseExecutorArgs("run", { ...defaults, loop: "abc" })).toThrow(/--loop must be a whole number from 0 to 86400, got "abc"/);
    expect(() => parseExecutorArgs("run", { ...defaults, teams: "x" })).toThrow(/--teams/);
    expect(() => parseExecutorArgs("run", { ...defaults, teams: "0" })).toThrow(/--teams/);
    expect(() => parseExecutorArgs("run", { ...defaults, season: "26" })).toThrow(/--season/);
    expect(() => parseExecutorArgs("run", { ...defaults, "reimport-hours": "six" })).toThrow(/--reimport-hours/);
    expect(() => parseExecutorArgs("run", { ...defaults, "wake-seconds": "-1" })).toThrow(/--wake-seconds/);
  });
});
