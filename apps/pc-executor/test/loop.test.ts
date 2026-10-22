import { describe, expect, it } from "vitest";
import { SetupError, loopEvery } from "../src/loop";

describe("run --loop", () => {
  it("a pass that throws, the first one included, is logged and the loop goes on at its interval", async () => {
    const outcomes = [new Error("connect ECONNREFUSED (database)"), undefined, new Error("getaddrinfo ENOTFOUND")];
    let passes = 0;
    const sleeps: number[] = [];
    const lines: string[] = [];
    const stop = new Error("test over");
    const loop = loopEvery(
      300,
      async () => {
        const e = outcomes[passes++];
        if (e) throw e;
      },
      {
        sleep: async (ms) => {
          sleeps.push(ms);
          if (sleeps.length === 3) throw stop;
        },
        log: (l) => lines.push(l),
      },
    );
    await expect(loop).rejects.toBe(stop);
    expect(passes).toBe(3);
    expect(sleeps).toEqual([300_000, 300_000, 300_000]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/the pass failed, trying again in 300 s: connect ECONNREFUSED/);
    expect(lines[1]).toMatch(/ENOTFOUND/);
  });

  it("stops on a setup problem only Kyle can fix (a migration not run), at once and loudly", async () => {
    const missing = new SetupError("the database is missing the executor tables: run GitHub → Actions → Set up database");
    let sleeps = 0;
    await expect(loopEvery(300, async () => { throw missing; }, { sleep: async () => void sleeps++, log: () => undefined })).rejects.toBe(missing);
    expect(sleeps).toBe(0);
  });
});
