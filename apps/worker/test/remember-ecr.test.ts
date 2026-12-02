/**
 * The earlier weeks' consensus ranks (audit, Dec 1 2026): the newest file of each of the six earlier weeks, not the six
 * newest files. Production stores 4 to 8 files a week, so six files reached back about one week and a player off the
 * weekly page for two had no earlier rank, against the planner's 31 days.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { type EcrRow, saveSnapshot } from "@fa/ingest";
import { PRIOR_ECR_WEEKS, rememberEcr } from "../src/lib/context";

let handle: Awaited<ReturnType<typeof openMemoryDb>>;
beforeAll(async () => {
  handle = await openMemoryDb();
  await handle.db.insert(leagues).values({ id: "ecr-test", name: "ECR test", sport: "nfl", platform: "yahoo" });
});
afterAll(async () => {
  await handle.close();
});

const row = (scrapeDate: string, id: string, ecr: number): EcrRow => ({ scrapeDate, fantasyprosId: id, name: `Player ${id}`, position: "RB", team: "ATL", ecr });
const day = (d: string, k: number) => new Date(Date.parse(`${d}T12:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);

describe("rememberEcr", () => {
  it("returns one file per earlier week for six weeks, the week's newest, and never another season's", async () => {
    const { db } = handle;
    const league = "ecr-test";
    // 2027 has no committed seed file, so only the stored snapshots come back.
    const season = 2027;
    // Week 10: the injured player's last page. Weeks 11 and 12: seven daily pages each without him.
    await rememberEcr(db, league, season, "2027-w10", [row("2027-11-10", "hurt", 8), row("2027-11-10", "other", 20)]);
    for (const [week, start] of [["2027-w11", "2027-11-16"], ["2027-w12", "2027-11-23"]] as const) {
      for (let k = 0; k < 7; k++) {
        await rememberEcr(db, league, season, week, [row(day(start, k), "other", 20 + k)]);
        await new Promise((r) => setTimeout(r, 2)); // distinct fetchedAt
      }
    }
    // Last season's page under an older key is never an "earlier week" of this one.
    await saveSnapshot(db, { leagueId: league, source: "fantasypros", kind: "ecr-weekly", periodKey: "2026-w17", fetchedAt: new Date("2026-12-28T12:00:00Z"), sha256: "x".repeat(64), payload: { scrapeDate: "2026-12-28", rows: [row("2026-12-28", "old", 1)] } });
    const prior = await rememberEcr(db, league, season, "2027-w13", [row("2027-12-01", "other", 30)]);
    expect([...new Set(prior.map((r) => r.scrapeDate))].sort()).toEqual(["2027-11-10", day("2027-11-16", 6), day("2027-11-23", 6)]);
    expect(prior.find((r) => r.fantasyprosId === "hurt")).toMatchObject({ ecr: 8, scrapeDate: "2027-11-10" });
    expect(prior.some((r) => r.fantasyprosId === "old")).toBe(false);
    expect(PRIOR_ECR_WEEKS).toBe(6);
  });
});
