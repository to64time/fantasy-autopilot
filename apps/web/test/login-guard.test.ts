/**
 * The sign-in page's guard (audit S-10): a wrong password waits, leaves a tap-trail row, and the fifth within an hour
 * puts one held warning in the inbox for the worker's sweep to ring. The rows written per hour are capped.
 */
import { describe, expect, it } from "vitest";
import { dueHeldNotices, notifications, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { LOGIN_FAIL_ALERT_AT, LOGIN_FAIL_DELAY_MS, LOGIN_FAIL_NOTICE, LOGIN_FAIL_ROW_CAP, noteFailedSignIn } from "../lib/login-guard";

const NOW = new Date("2026-12-17T20:00:00Z");

describe("noteFailedSignIn", () => {
  it("waits the fixed delay and writes one trail row per wrong password", async () => {
    const h = await openMemoryDb();
    const slept: number[] = [];
    const r = await noteFailedSignIn(() => h.db, { now: NOW, sleep: async (ms) => void slept.push(ms) });
    expect(slept).toEqual([LOGIN_FAIL_DELAY_MS]);
    expect(r).toEqual({ failures: 1, alerted: false });
    const rows = await h.db.select().from(snapshots);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "site-tap", leagueId: null, payload: { name: "signIn", outcome: "refused" } });
    expect(await h.db.select().from(notifications)).toHaveLength(0);
    await h.close();
  });

  it("warns once at the fifth within an hour, as a held push due at once, and caps the rows", async () => {
    const h = await openMemoryDb();
    const sleep = async () => undefined;
    const alerts: boolean[] = [];
    for (let i = 0; i < LOGIN_FAIL_ROW_CAP + 5; i++) alerts.push((await noteFailedSignIn(() => h.db, { now: new Date(NOW.getTime() + i * 1000), sleep })).alerted);
    expect(alerts.indexOf(true)).toBe(LOGIN_FAIL_ALERT_AT - 1);
    expect(alerts.filter(Boolean)).toHaveLength(1);
    expect(await h.db.select().from(snapshots)).toHaveLength(LOGIN_FAIL_ROW_CAP);
    const due = await dueHeldNotices(h.db, new Date(NOW.getTime() + 60_000));
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ kind: LOGIN_FAIL_NOTICE, group: "warning", delivery: "held", leagueId: null });
    expect(due[0]!.body).toContain("5 wrong passwords");
    await h.close();
  });

  it("counts only the last hour, and never throws when the database fails", async () => {
    const h = await openMemoryDb();
    const sleep = async () => undefined;
    for (let i = 0; i < 4; i++) await noteFailedSignIn(() => h.db, { now: NOW, sleep });
    const later = await noteFailedSignIn(() => h.db, { now: new Date(NOW.getTime() + 2 * 3_600_000), sleep });
    expect(later).toEqual({ failures: 1, alerted: false });
    await h.close();
    const broken = await noteFailedSignIn(() => { throw new Error("DATABASE_URL is not set"); }, { now: NOW, sleep });
    expect(broken).toEqual({ alerted: false });
  });
});
