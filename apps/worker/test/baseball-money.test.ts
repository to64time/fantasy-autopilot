/**
 * Gwinnett's money plan in the worker (lib/baseball-money.ts) on an in-memory database: the model's plan read from the
 * repo, Kyle's 2027 ceiling taken from the file every job reads it from (audit H-14) rather than the model's copy, and
 * the plan saved once a day with at most one push.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openMemoryDb } from "@fa/db/testing";
import { GWINNETT_MONEY_SOURCE } from "@fa/rules";
import { MLB_MONEY_FILE } from "@fa/planner/mlb-money";
import { gatherMoney, runBaseballMoney } from "../src/lib/baseball-money";
import { repoFile } from "../src/lib/env";

const NOW = new Date("2026-12-17T17:00:00Z"); // Thu Dec 17, 9 AM PST
const file = (p: string) => readFileSync(repoFile(p), "utf8");
const modelCeiling = (JSON.parse(file(MLB_MONEY_FILE(2027))) as { ceiling: Record<string, number> }).ceiling["2027"];

/** The repo's files, with Kyle's allowance over the line set to `overMax` in the source file. */
const withOverMax = (overMax: number) => (p: string) => {
  if (p !== GWINNETT_MONEY_SOURCE) return file(p);
  const plan = JSON.parse(file(p)) as { budget: { overMax: number } };
  plan.budget.overMax = overMax;
  return JSON.stringify(plan);
};

describe("the money plan's inputs", () => {
  it("takes Kyle's 2027 ceiling from the source file, not the model's copy", async () => {
    const h = await openMemoryDb();
    try {
      const warned: string[] = [];
      const input = await gatherMoney(h.db, NOW, withOverMax(30_000_000), (m) => void warned.push(m));
      expect(input.file.ceiling["2027"]).toBe(274_000_000);
      if (modelCeiling !== 274_000_000) expect(warned.join(" ")).toMatch(/differs from the one in force/);
      // When the source agrees with the model's copy nothing is said about it. (As the files stand they differ until
      // `fa-mlb money --write-fixture` is rerun on the $274M ceiling of Dec 16, so the agreeing source is made here.)
      const quiet: string[] = [];
      const same = await gatherMoney(h.db, NOW, withOverMax(modelCeiling! - 244_000_000), (m) => void quiet.push(m));
      expect(same.file.ceiling["2027"]).toBe(modelCeiling);
      expect(quiet.join(" ")).not.toMatch(/differs/);
    } finally {
      await h.close();
    }
  });

  it("keeps the model's copy, with a warning, when the source file can't be read", async () => {
    const h = await openMemoryDb();
    try {
      const warned: string[] = [];
      const missing = (p: string) => {
        if (p === GWINNETT_MONEY_SOURCE) throw new Error("no such file");
        return file(p);
      };
      const input = await gatherMoney(h.db, NOW, missing, (m) => void warned.push(m));
      expect(input.file.ceiling["2027"]).toBe(modelCeiling);
      expect(warned.join(" ")).toMatch(/own copy/);
    } finally {
      await h.close();
    }
  });
});

describe("the morning run", () => {
  it("builds once a day against the ceiling in force and pushes at most once", async () => {
    const h = await openMemoryDb();
    try {
      const pushes: string[] = [];
      const notify = async (p: { title: string; noticeId: string }) => void pushes.push(`${p.noticeId} ${p.title}`);
      const first = await runBaseballMoney(h.db, { now: NOW, notify, read: withOverMax(30_000_000) });
      expect(first.plan?.seasons[0]?.ceiling).toBe(274_000_000);
      expect(first.pushed).toBe(true);
      expect(pushes).toEqual(["baseball-money-2026-12-17 Gwinnett money plan is on"]);
      const again = await runBaseballMoney(h.db, { now: new Date(NOW.getTime() + 3_600_000), notify, read: withOverMax(30_000_000) });
      expect(again.note).toMatch(/already built today/);
      expect(pushes).toHaveLength(1);
    } finally {
      await h.close();
    }
  });
});
