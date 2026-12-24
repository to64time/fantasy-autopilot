/**
 * The jobs' door to the autopilot (audit Dec 22 2026, H-04): the database's pause and the run's own clock are applied
 * after whatever state a caller passes, so no caller can lift Stop or judge quiet hours on another clock. On PGlite.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { State } from "@fa/autopilot";
import { autopilotDecisions, leagues, pause } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { decideAndRecord } from "../src/lib/autopilot";

type H = Awaited<ReturnType<typeof openMemoryDb>>;
let h: H;
beforeEach(async () => {
  h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} as never });
});
afterEach(() => h.close());

/** A Hawks lineup save, `auto` in leagues/autopilot.json: acts unless something holds it. */
const lineup = { leagueId: "hawks", kind: "set_lineup" as const, subject: "Save today's lineup" };
/** Wed Dec 23 2026, 10:00 AM PST: outside the Hawks' quiet hours (11 PM-8 AM PT). */
const DAY = new Date("2026-12-23T18:00:00Z");
/** The same day, 2:00 AM PST: inside them. */
const NIGHT = new Date("2026-12-23T10:00:00Z");

describe("decideAndRecord (H-04)", () => {
  it("acts on an auto move when nothing holds it", async () => {
    const v = await decideAndRecord(h.db, lineup, { source: "test", now: DAY, actionType: "set_lineup" });
    expect(v.outcome).toBe("act");
  });

  it("keeps the Stop button in force whatever state the caller passes", async () => {
    await pause(h.db, { reason: "Kyle tapped Stop", createdBy: "kyle:site" });
    // A caller's state that says "not paused" (or leaves it undefined) used to be spread over the database's pause.
    for (const state of [{ paused: false }, { paused: undefined }] as unknown as Partial<State>[]) {
      const v = await decideAndRecord(h.db, lineup, { source: "test", now: DAY, actionType: "set_lineup", state: state as never });
      expect(v.outcome).not.toBe("act");
      expect(v.reasons.join(" ")).toMatch(/paus|stop/i);
    }
    const journal = await h.db.select().from(autopilotDecisions);
    expect(journal.every((j) => j.outcome !== "act")).toBe(true);
  });

  it("judges quiet hours on the run's clock, never a clock in the caller's state", async () => {
    const pitch = { leagueId: "hawks", kind: "trade_pitch" as const, subject: "Pitch to Sam", counterparty: "sam", valueDelta: 1, legal: "legal" as const };
    const state = { now: DAY, messagesToCounterpartyToday: 0 } as unknown as Partial<State>;
    const night = await decideAndRecord(h.db, pitch, { source: "test", now: NIGHT, state: state as never });
    expect(night.outcome).toBe("wait");
    const day = await decideAndRecord(h.db, pitch, { source: "test", now: DAY, state: { messagesToCounterpartyToday: 0 } });
    expect(day.outcome).not.toBe("wait");
  });
});
