/**
 * Gwinnett's Rule V plan in the worker (lib/baseball-rule5.ts) on an in-memory database: FODS's real eligible list
 * (recorded Jan 2 2027, trimmed to four rows) read through the desk's page reader, the plan saved once a Pacific day,
 * one push, and a push that failed told again the next morning.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { baseballPageState } from "@fa/connector-fods";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { BASEBALL_DESK_READ_KIND, type BaseballDeskRead } from "@fa/planner/mlb-desk";
import { RULE5_ELIGIBLE_WINDOW, RULE5_ROOM_WINDOW, type Rule5Plan } from "@fa/planner/mlb-rule5";
import { BASEBALL_RULE5_KIND, runBaseballRule5 } from "../src/lib/baseball-rule5";

const NOW = new Date("2027-01-02T17:00:00Z"); // Sat Jan 2, 9 AM PST
const page = (name: string) => readFileSync(new URL(`../../../fixtures/baseball/fods/${name}.html`, import.meta.url), "utf8");

function deskRead(): BaseballDeskRead {
  const minors = (id: string, name: string) => ({ id, name, milb: true, positions: ["SP"], status: "minors", statusText: "Minors", section: "Minors", contract: {} });
  return {
    readAt: "2027-01-02T16:42:00Z",
    missed: [],
    myTeam: {
      team: "Gwinnett Stripers",
      counts: { "40-Man": { n: 35, max: 40 } },
      financials: {},
      years: ["2027"],
      deadCap: [],
      sections: [],
      players: [minors("cfe5d704-e2e9-4e9a-907f-ec7b6cf162ed", "Yunior Tur"), { ...minors("c8535af1-319d-4ee8-814e-5e8895a658e7", "Chris Veach"), contract: { "2027": "R5" } }],
    },
    calendars: [{ year: 2027, dates: [{ date: "Fri, Jan 15", event: "40 Man Roster Locks (Rule V)", when: "in 13 days" }, { date: "Fri, Jan 15", event: "Rule V Draft", when: "in 13 days" }] }],
    windows: {
      [RULE5_ROOM_WINDOW]: baseballPageState(page("rule5-draft-2026-12-10")),
      [RULE5_ELIGIBLE_WINDOW]: baseballPageState(page("rule5-eligible-2027-01-02")),
    },
  } as BaseballDeskRead;
}

describe("the Rule V plan's morning run", () => {
  it("reads FODS's real list, saves the plan once a day and pushes once", async () => {
    const h = await openMemoryDb();
    try {
      await saveSnapshot(h.db, { source: "fods", kind: BASEBALL_DESK_READ_KIND, fetchedAt: new Date("2027-01-02T16:42:00Z"), payload: deskRead() });
      const pushes: Array<{ title: string; body: string; noticeId: string }> = [];
      const r = await runBaseballRule5(h.db, { now: NOW, notify: async (p) => void pushes.push(p) });
      expect(r.plan?.eligibleFrom).toBe("list");
      expect(r.plan?.eligibleCount).toBe(4);
      // The badge is off every name; Tur is Gwinnett's, with FODS's Rule V year; Veach's 2027 mark is not in this draft.
      const tur = r.plan!.exposed.find((e) => e.name === "Yunior Tur");
      expect(tur).toMatchObject({ team: "Gwinnett Stripers", since: 2025, eligibility: { status: "eligible", basis: "list" } });
      expect(r.plan!.exposed.map((e) => e.name)).not.toContain("Chris Veach");
      expect(JSON.stringify(r.plan)).not.toMatch(/ R5"/);
      expect(r.plan?.room.status).toBe("closed");
      expect(pushes).toHaveLength(1);
      expect(pushes[0]).toMatchObject({ title: "Gwinnett: Rule V plan", noticeId: "baseball-rule5-2027-01-02" });
      const again = await runBaseballRule5(h.db, { now: new Date(NOW.getTime() + 3_600_000), notify: async (p) => void pushes.push(p) });
      expect(again.note).toMatch(/already built today/);
      expect(pushes).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  it("stores a failed push's news as untold, and the next morning tells it", async () => {
    const h = await openMemoryDb();
    try {
      await saveSnapshot(h.db, { source: "fods", kind: BASEBALL_DESK_READ_KIND, fetchedAt: new Date("2027-01-02T16:42:00Z"), payload: deskRead() });
      const failed = await runBaseballRule5(h.db, { now: NOW, notify: async () => Promise.reject(new Error("ntfy down")) });
      expect(failed.pushed).toBe(false);
      expect(failed.note).toMatch(/the push failed \(ntfy down\), told again tomorrow/);
      expect((failed.plan as Rule5Plan).untold).toEqual(failed.plan!.matters);
      const pushes: Array<{ body: string }> = [];
      const next = await runBaseballRule5(h.db, { now: new Date("2027-01-03T17:00:00Z"), notify: async (p) => void pushes.push(p) });
      expect(next.pushed).toBe(true);
      expect(pushes[0]!.body).toContain(failed.plan!.matters[0]!);
      expect(BASEBALL_RULE5_KIND).toBe("baseball-rule5");
    } finally {
      await h.close();
    }
  });
});
