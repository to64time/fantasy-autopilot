import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { env, findRepoRoot, repoFile } from "../src/lib/env";

const root = resolve(new URL("../../../", import.meta.url).pathname);

describe("repo root", () => {
  it("is found from the repo root, from apps/worker and from a deeper directory", () => {
    expect(findRepoRoot(root)).toBe(root);
    expect(findRepoRoot(join(root, "apps", "worker"))).toBe(root);
    expect(findRepoRoot(join(root, "apps", "worker", "src", "trigger"))).toBe(root);
  });
  it("is undefined outside the repo, and FA_ROOT wins when set", () => {
    const tmp = mkdtempSync(join(tmpdir(), "fa-env-"));
    try {
      expect(findRepoRoot(tmp)).toBeUndefined();
      const before = process.env.FA_ROOT;
      process.env.FA_ROOT = tmp;
      expect(env.root()).toBe(tmp);
      expect(repoFile("leagues/leagues.json")).toBe(join(tmp, "leagues", "leagues.json"));
      expect(repoFile("/abs/file.json")).toBe("/abs/file.json");
      if (before === undefined) delete process.env.FA_ROOT; else process.env.FA_ROOT = before;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
  it("resolves the files the jobs read from the repo root when run there", () => {
    const before = process.env.FA_ROOT;
    delete process.env.FA_ROOT;
    expect(env.root()).toBe(root);
    expect(env.leaguesFile()).toBe(join(root, "leagues", "leagues.json"));
    if (before !== undefined) process.env.FA_ROOT = before;
  });
  it("needs NTFY_TOPIC only while ntfy is on (audit BUG-103)", () => {
    const saved = { topic: process.env.NTFY_TOPIC, on: process.env.NTFY_ON };
    try {
      delete process.env.NTFY_TOPIC;
      delete process.env.NTFY_ON;
      expect(env.ntfyTopic()).toBe("");
      process.env.NTFY_ON = "1";
      expect(() => env.ntfyTopic()).toThrow(/NTFY_TOPIC/);
    } finally {
      for (const [k, v] of [["NTFY_TOPIC", saved.topic], ["NTFY_ON", saved.on]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
