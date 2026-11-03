import { describe, expect, it } from "vitest";
import { describeCloudCheck, describeLease, latestNotes } from "../lib/executor-state";

describe("executor state for the site", () => {
  it("says what each cloud check means and what to do", () => {
    expect(describeCloudCheck(null)).toMatchObject({ tone: "none", todo: expect.stringMatching(/probe/) });
    expect(describeCloudCheck("signed-in")).toMatchObject({ tone: "ok" });
    expect(describeCloudCheck("login-page")).toMatchObject({ tone: "bad", todo: expect.stringMatching(/export-session/) });
    expect(describeCloudCheck("login-page").todo).toMatch(/PC and the alerts are not affected/);
    expect(describeCloudCheck("bad-key").todo).toMatch(/YAHOO_SESSION_KEY/);
    for (const c of ["page-error", "browser-unavailable"]) expect(describeCloudCheck(c).tone).toBe("warn");
  });

  it("names who holds the executor lease, and a released or expired one as free", () => {
    const now = new Date("2026-10-18T16:00:00Z");
    expect(describeLease(undefined, now)).toMatch(/^free/);
    expect(describeLease({ holder: "pc:KYLE-PC:4242", expiresAt: new Date(0) }, now)).toMatch(/^free/);
    // In Pacific with the zone named, PDT before Nov 1 2026 and PST after (audit BUG-041).
    expect(describeLease({ holder: "pc:KYLE-PC:4242", expiresAt: new Date("2026-10-18T16:12:00Z") }, now)).toBe("your PC (KYLE-PC), until 9:12 AM PDT");
    const nov = new Date("2026-11-03T03:00:00Z");
    expect(describeLease({ holder: "pc:KYLE-PC:4242", expiresAt: new Date("2026-11-03T03:30:00Z") }, nov)).toBe("your PC (KYLE-PC), until 7:30 PM PST");
    expect(describeLease({ holder: "cloud:run_abc", expiresAt: new Date("2026-10-18T16:12:00Z") }, now)).toMatch(/^the cloud browser/);
  });

  it("keeps each move's newest note", () => {
    const t = (m: number) => new Date(Date.UTC(2026, 9, 18, 16, m));
    const notes = latestNotes([
      { actionId: "a", note: null, at: t(0) },
      { actionId: "a", note: "held: Yahoo returned 503", at: t(5) },
      { actionId: "a", note: "held: Yahoo returned 999", at: t(20) },
      { actionId: "b", note: "approval expired", at: t(1) },
    ]);
    expect(notes.get("a")).toEqual({ note: "held: Yahoo returned 999", at: t(20) });
    expect(notes.get("b")!.note).toBe("approval expired");
    expect(notes.has("c")).toBe(false);
  });
});
