import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bundleDestination, repoFileCopies, repoFiles } from "../src/lib/repo-files";

const root = new URL("../../../", import.meta.url).pathname;

describe("the repo files in the deploy bundle (Nov 30 2026: a Windows deploy left them out)", () => {
  it("puts a file at its repo path under the bundle, on Windows paths too", () => {
    expect(bundleDestination("/repo", "/repo/leagues/hawks/ruleset.v1.json", "/repo/apps/worker/.trigger/out", path.posix)).toBe("/repo/apps/worker/.trigger/out/leagues/hawks/ruleset.v1.json");
    // Trigger.dev's additionalFiles split this on "/" only and kept the "..\.." (its destination left the bundle).
    expect(bundleDestination("C:\\Users\\kyle\\fantasy-autopilot", "C:\\Users\\kyle\\fantasy-autopilot\\leagues\\hawks\\ruleset.v1.json", "C:\\Users\\kyle\\fantasy-autopilot\\apps\\worker\\.trigger\\out", path.win32)).toBe("C:\\Users\\kyle\\fantasy-autopilot\\apps\\worker\\.trigger\\out\\leagues\\hawks\\ruleset.v1.json");
    expect(() => bundleDestination("C:\\repo", "C:\\other\\x.json", "C:\\out", path.win32)).toThrow(/not under the repo root/);
  });

  it("copies what the jobs read: the leagues' files, the fits, the crosswalk, the seeds, the drafts", () => {
    const copies = repoFileCopies(root, "/out").map((c) => path.relative("/out", c.destination).split(path.sep).join("/"));
    for (const f of ["leagues/leagues.json", "leagues/hawks/ruleset.v1.json", "leagues/hypeseason/ruleset.v1.json", "fixtures/models/nba-v1.json", "fixtures/models/nfl-v1.json", "fixtures/players/crosswalk-2026.csv", "fixtures/ingest/nba/drafts-wikipedia.csv"]) expect(copies).toContain(f);
    expect(copies.some((f) => /^fixtures\/ingest\/fp-ecr-weekly-.*-seed\.csv$/.test(f))).toBe(true);
    expect(copies.every((f) => !f.startsWith(".."))).toBe(true);
  });

  it("the extension copies them beside the bundle, and fails the build when a group finds nothing", async () => {
    const out = mkdtempSync(path.join(tmpdir(), "bundle-"));
    try {
      const logs: unknown[] = [];
      await repoFiles().onBuildComplete({ workingDir: path.join(root, "apps", "worker"), logger: { log: (...a) => logs.push(a.join(" ")) } }, { outputPath: out });
      expect(JSON.parse(readFileSync(path.join(out, "leagues", "hawks", "ruleset.v1.json"), "utf8"))).toHaveProperty("cap");
      expect(String(logs[0])).toMatch(/copied \d+ files/);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
    await expect(repoFiles().onBuildComplete({ workingDir: path.join(tmpdir(), "nowhere", "apps", "worker"), logger: { log: () => undefined } }, { outputPath: "/tmp/x" })).rejects.toThrow();
  });
});
