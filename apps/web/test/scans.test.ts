import { describe, expect, it, vi } from "vitest";
import { ScanError, leagues, listScans } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { parseScanForm, parseTimes, sameScan } from "../lib/scan-form";
import { buildTodo } from "../lib/todo";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({ db: () => holder.db }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
const { addScan } = await import("../app/l/[league]/settings/actions");

function form(entries: Array<[string, string]>): FormData {
  const f = new FormData();
  for (const [k, v] of entries) f.append(k, v);
  return f;
}

describe("the Add a scan form", () => {
  it("reads clock times on the chosen days, with only the kind's threshold", () => {
    const r = parseScanForm(form([["scan-kind", "waiver-gem"], ["scan-times", "9:00, 15:30 09:00"], ["scan-day", "Tue"], ["scan-day", "Sun"], ["scan-margin", "2.5"], ["scan-mingain", "4"], ["scan-below", "40"]]));
    expect(r).toEqual({ kind: "waiver-gem", schedule: { days: ["Sun", "Tue"], times: ["09:00", "15:30"] }, params: { margin: 2.5 } });
    expect(parseTimes("7:05,19:45")).toEqual(["07:05", "19:45"]);
  });

  it("reads every N hours in a window, and the matchup's percent line and preview", () => {
    const r = parseScanForm(form([["scan-kind", "matchup-check"], ["scan-when", "every"], ["scan-every", "4"], ["scan-from", "08:00"], ["scan-to", "20:00"], ["scan-day", "Sun"], ["scan-below", "35"], ["scan-preview", "on"]]));
    expect(r).toEqual({ kind: "matchup-check", schedule: { days: ["Sun"], everyHours: 4, from: "08:00", to: "20:00" }, params: { below: 0.35, preview: true } });
  });

  it("knows the same scan again, whatever order its stored fields come back in (a double tap adds one; audit section 5, item 14)", () => {
    const r = parseScanForm(form([["scan-kind", "waiver-gem"], ["scan-times", "9:00, 15:30"], ["scan-day", "Tue"], ["scan-margin", "2.5"]]));
    // As Postgres's jsonb hands it back: keys in its own order.
    const stored = { kind: "waiver-gem", schedule: { times: ["09:00", "15:30"], days: ["Tue"] }, params: { margin: 2.5 } };
    expect(sameScan(stored, r)).toBe(true);
    expect(sameScan({ ...stored, params: { margin: 3 } }, r)).toBe(false);
    expect(sameScan({ ...stored, kind: "starter-trouble" }, r)).toBe(false);
    expect(sameScan({ ...stored, schedule: { days: ["Tue"], times: ["09:00"] } }, r)).toBe(false);
  });

  it("Add a scan tapped twice sets one scan", async () => {
    const h = await openMemoryDb();
    holder.db = h.db;
    try {
      await h.db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" });
      const tap = async () => {
        try {
          await addScan(form([["league", "hypeseason"], ["scan-kind", "waiver-gem"], ["scan-times", "9:00"], ["scan-day", "Tue"], ["scan-margin", "2.5"]]));
        } catch (e) {
          if (!String((e as { digest?: string }).digest).startsWith("NEXT_REDIRECT")) throw e;
        }
      };
      await tap();
      await tap();
      expect(await listScans(h.db, "hypeseason")).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  it("says what is missing", () => {
    expect(() => parseScanForm(form([["scan-kind", "nope"]]))).toThrow(ScanError);
    expect(() => parseScanForm(form([["scan-kind", "starter-trouble"], ["scan-times", "09:00"]]))).toThrow(/at least one day/);
    expect(() => parseScanForm(form([["scan-kind", "starter-trouble"], ["scan-times", ""], ["scan-day", "Sun"]]))).toThrow(/at least one time/);
    expect(() => parseScanForm(form([["scan-kind", "waiver-gem"], ["scan-times", "09:00"], ["scan-day", "Sun"], ["scan-margin", ""]]))).toThrow(/margin/);
  });
});

describe("scan findings on the to-do", () => {
  it("are lines that need Kyle, newest first, after the moves, linked to their page with a Clear button", () => {
    const now = new Date("2026-10-29T20:00:00Z");
    const t = buildTodo({
      leagues: [{ id: "hypeseason", name: "HypeSeason" }],
      actions: [{ id: "a1", leagueId: "hypeseason", type: "set_lineup", status: "awaiting_approval", periodKey: "2026-w08", explanation: { summary: "Set lineup" }, createdAt: now, updatedAt: now, approvalExpiresAt: null }],
      notes: new Map(),
      exceptions: [],
      scanHits: [
        { id: "h1", leagueId: "hypeseason", title: "Out Guy is Out", body: "Out Guy (WR, BUF) is Out.", path: "/l/hypeseason/lineup", foundAt: new Date("2026-10-29T16:00:00Z") },
        { id: "h2", leagueId: "hypeseason", title: "Matchup check: 37% to win", body: "Week 8: 37% to win.", path: "/l/hypeseason/matchup", foundAt: new Date("2026-10-29T17:00:00Z") },
      ],
      now,
    });
    expect(t.needsYou.map((i) => i.key)).toEqual(["a:a1", "s:h2", "s:h1"]);
    expect(t.needsYou[1]).toMatchObject({ kind: "scan", context: "HypeSeason · scan", title: "Matchup check: 37% to win", detail: "Week 8: 37% to win.", href: "/l/hypeseason/matchup", scanHitId: "h2" });
  });
});
