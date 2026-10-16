/**
 * A pickup the Yahoo executor confirmed as a waiver claim placed is not yet a player added: the scorecard reads
 * the claim's result from the roster imports that come after it (won, lost after the waiver period, or pending).
 */
import { describe, expect, it } from "vitest";
import { WAIVER_CLAIM_NOTE } from "@fa/core";
import type { ImportedPlayer } from "@fa/connector-manual";
import { applyDecision, leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { CLAIM_SETTLED_MS, collectRecommendations } from "../src/index";

const L = "hypeseason";
const league = { id: L, myTeam: 6 };
const p = (id: string): ImportedPlayer => ({ id, name: id, positions: ["WR"], position: "WR", slot: "BN", bye: false, matchedVia: "test" });

async function claimed(db: Awaited<ReturnType<typeof openMemoryDb>>["db"], add: string, drop: string) {
  const r = await recordIntent(db, { leagueId: L, period: { season: 2026, week: 7 }, type: "add_drop", payload: { add, drop, position: "WR" }, actor: "planner", explanation: { summary: `add ${add} for ${drop}` } });
  await applyDecision(db, { actionIds: [r.action.id], decision: "approve", actor: "kyle:ntfy" });
  await transition(db, { actionId: r.action.id, from: "submitted", to: "confirmed", actor: "executor:yahoo", note: `${WAIVER_CLAIM_NOTE} for ${add} (dropping ${drop}); pending until Yahoo runs waivers`, platformRef: "page" });
  return r.action.id;
}

describe("waiver claims on the scorecard", () => {
  it("counts a claim as taken once an import shows the player, and as lost when an import after the waiver period does not", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: L, name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    const won = await claimed(db, "wA", "d1");
    const lost = await claimed(db, "wB", "d2");
    const soon = new Date(Date.now() + 3_600_000);
    const settled = new Date(Date.now() + CLAIM_SETTLED_MS + 3_600_000);
    await saveSnapshot(db, { leagueId: L, source: "yahoo-page", kind: "roster-import", periodKey: "2026-w07", fetchedAt: soon, payload: { rosters: { "6": [p("wA"), p("d2")] } } });
    await saveSnapshot(db, { leagueId: L, source: "yahoo-page", kind: "roster-import", periodKey: "2026-w08", fetchedAt: settled, payload: { rosters: { "6": [p("wA"), p("d2")] } } });
    const recs = await collectRecommendations(db, league, 8);
    expect(recs.find((r) => r.actionId === won)).toMatchObject({ outcome: "taken_confirmed", evidence: expect.stringMatching(/^waiver claim won/) });
    expect(recs.find((r) => r.actionId === lost)).toMatchObject({ outcome: "failed", evidence: expect.stringMatching(/^waiver claim lost/) });
    await close();
  });
  it("leaves a claim pending while no import after the waiver period exists", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: L, name: "HypeSeason", sport: "nfl", platform: "yahoo" });
    const id = await claimed(db, "wC", "d3");
    await saveSnapshot(db, { leagueId: L, source: "yahoo-page", kind: "roster-import", periodKey: "2026-w07", fetchedAt: new Date(Date.now() + 3_600_000), payload: { rosters: { "6": [p("d3")] } } });
    const recs = await collectRecommendations(db, league, 8);
    expect(recs.find((r) => r.actionId === id)).toMatchObject({ outcome: "pending", evidence: expect.stringMatching(/has not run waivers/) });
    await close();
  });
});
