/** The dynasty values' drafts: the committed real picks (Wikipedia), never ESPN's pre-draft order (Nov 22 2026). */
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { realDrafts } from "../src/lib/hawks";

const file = fileURLToPath(new URL("../../../fixtures/ingest/nba/drafts-wikipedia.csv", import.meta.url));

describe("realDrafts", () => {
  it("2026-27: the 2026 and 2025 drafts, at the real slots", () => {
    const picks = realDrafts(2027, file);
    expect(new Set(picks.map((p) => p.draft))).toEqual(new Set([2025, 2026]));
    expect(picks).toHaveLength(119);
    const at = (name: string) => picks.find((p) => p.name === name);
    expect(at("Darryn Peterson")).toMatchObject({ draft: 2026, overall: 2, round: 1 });
    expect(at("Noa Essengue")).toMatchObject({ draft: 2025, overall: 12, round: 1 });
    expect(at("Zuby Ejiofor")).toMatchObject({ draft: 2026, overall: 23, round: 1 });
  });

  it("a draft missing from the file stops the values with a note, never values its rookies as undrafted", () => {
    expect(() => realDrafts(2028, file)).toThrow(/no 2027 draft: run pnpm nba:drafts/);
  });
});
