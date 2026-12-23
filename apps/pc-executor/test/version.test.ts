import { describe, expect, it } from "vitest";
import { latestExecutorVersion, leagues, recordExecutorVersion } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { VERSION_EVERY_MS, describeCheckout, readCheckout, recordVersionIfDue } from "../src/version";

const SHA = "16d0e2da00000000000000000000000000000000";

function fakeGit(answers: Record<string, string | Error>) {
  const calls: string[] = [];
  const run = (args: readonly string[]) => {
    const key = args.slice(0, 2).join(" ");
    calls.push(key);
    const a = answers[key];
    if (a === undefined || a instanceof Error) throw a ?? new Error(`unexpected git ${key}`);
    return a;
  };
  return { run, calls };
}

describe("readCheckout (audit X-01)", () => {
  it("reads the commit, its date, the branch and how far behind main the executor's code is", () => {
    const g = fakeGit({ "rev-parse HEAD": SHA, "show -s": "2026-12-22T17:07:00-08:00", "rev-parse --abbrev-ref": "main", "fetch --quiet": "", "rev-list --count": "3" });
    expect(readCheckout("DESKTOP", g.run)).toEqual({ host: "DESKTOP", commit: SHA, committedAt: "2026-12-22T17:07:00-08:00", branch: "main", behindExecutor: 3 });
  });

  it("leaves the count out when the fetch failed: a stale origin/main must not read as up to date", () => {
    const g = fakeGit({ "rev-parse HEAD": SHA, "show -s": "2026-12-06T23:34:00-08:00", "rev-parse --abbrev-ref": "claude/side", "fetch --quiet": new Error("offline"), "rev-list --count": "0" });
    const v = readCheckout("DESKTOP", g.run)!;
    expect(v.behindExecutor).toBeUndefined();
    expect(g.calls).not.toContain("rev-list --count");
    expect(describeCheckout(v)).toContain("could not ask GitHub");
  });

  it("is undefined outside a git checkout", () => {
    expect(readCheckout("DESKTOP", fakeGit({}).run)).toBeUndefined();
    expect(describeCheckout(undefined)).toContain("not a git checkout");
  });

  it("says what to do when behind", () => {
    expect(describeCheckout({ host: "h", commit: SHA, branch: "main", behindExecutor: 2 })).toBe("code: 16d0e2d on main; 2 change(s) to the executor's code on main are missing: run restart-loop.cmd to update");
    expect(describeCheckout({ host: "h", commit: SHA, behindExecutor: 0 })).toContain("up to date with main");
  });
});

describe("recordVersionIfDue", () => {
  it("records at the first pass and again after six hours, and a failure never throws", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    const state: { lastAt?: number } = {};
    const t0 = new Date("2026-12-23T03:18:00Z");
    const deps = (now: Date, behindExecutor: number) => ({ now, host: "DESKTOP", leagueId: "hypeseason", record: (v: Parameters<typeof recordExecutorVersion>[1]) => recordExecutorVersion(db, v), read: (host: string) => ({ host, commit: SHA, branch: "main", behindExecutor }) });
    expect(await recordVersionIfDue(state, deps(t0, 0))).toContain("16d0e2d");
    expect(await recordVersionIfDue(state, deps(new Date(t0.getTime() + 300_000), 4))).toBeUndefined();
    expect((await latestExecutorVersion(db, "hypeseason"))?.behindExecutor).toBe(0);
    const later = new Date(t0.getTime() + VERSION_EVERY_MS);
    await recordVersionIfDue(state, deps(later, 4));
    expect(await latestExecutorVersion(db, "hypeseason")).toEqual({ host: "DESKTOP", commit: SHA, branch: "main", behindExecutor: 4, at: later });
    const failing = await recordVersionIfDue({}, { ...deps(later, 0), record: async () => { throw new Error("db down"); } });
    expect(failing).toContain("not recorded (db down)");
    await close();
  });
});
