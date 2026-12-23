import { describe, expect, it } from "vitest";
import { describeFreshness, jobsChip } from "../lib/freshness";
import { cronAllowed, jobsAlert } from "../lib/jobs-alive";

const NOW = new Date("2026-12-24T17:00:00Z"); // Thu 9:00 AM PT
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);

describe("the site's check that the jobs are alive (audit R-03)", () => {
  it("answers only Vercel's own cron, and nobody while CRON_SECRET is not set", () => {
    expect(cronAllowed("Bearer s3cret", "s3cret")).toBe(true);
    expect(cronAllowed("Bearer wrong!", "s3cret")).toBe(false);
    expect(cronAllowed("Bearer s3cre", "s3cret")).toBe(false);
    expect(cronAllowed("s3cret", "s3cret")).toBe(false);
    expect(cronAllowed(null, "s3cret")).toBe(false);
    expect(cronAllowed("Bearer ", undefined)).toBe(false);
    expect(cronAllowed("Bearer undefined", undefined)).toBe(false);
  });

  it("says nothing while the dispatcher is on time, late, or has never left a heartbeat", () => {
    expect(jobsAlert(null, NOW)).toEqual({ alive: { state: "unknown" } });
    expect(jobsAlert(ago(14), NOW).alert).toBeUndefined();
    expect(jobsAlert(ago(50), NOW).alive.state).toBe("late");
    expect(jobsAlert(ago(50), NOW).alert).toBeUndefined();
    expect(jobsAlert(ago(60), NOW).alert).toBeUndefined();
  });

  it("tells Kyle once a Pacific day when no job has run for over an hour, in Pacific time", () => {
    const { alive, alert } = jobsAlert(ago(7 * 60), NOW);
    expect(alive.state).toBe("stopped");
    expect(alert!.title).toBe("The jobs have stopped");
    expect(alert!.body).toContain("since Thu 2:00 AM PT (about 7 hours)");
    expect(alert!.body).toContain("Check your lineups yourself");
    expect(alert!.message).toBe("The scheduled jobs stopped: none has run since Thu 2:00 AM PT (checked 2026-12-24).");
    // The same outage checked later the same day names the same notice; the next day, a new one.
    expect(jobsAlert(new Date(NOW.getTime() - 7 * 3_600_000), new Date(NOW.getTime() + 3 * 3_600_000)).alert!.message).toBe(alert!.message);
    expect(jobsAlert(new Date(NOW.getTime() - 7 * 3_600_000), new Date(NOW.getTime() + 24 * 3_600_000)).alert!.message).not.toBe(alert!.message);
  });
});

describe("the jobs chip on the strip (audit R-03)", () => {
  it("shows nothing while the jobs run or before any heartbeat exists", () => {
    expect(jobsChip(undefined, NOW)).toBeUndefined();
    expect(jobsChip(null, NOW)).toBeUndefined();
    expect(jobsChip(ago(20), NOW)).toBeUndefined();
  });

  it("turns amber after 45 minutes and red after an hour, first in the strip", () => {
    expect(jobsChip(ago(50), NOW)).toMatchObject({ key: "jobs", tone: "warn" });
    const red = jobsChip(ago(180), NOW)!;
    expect(red.tone).toBe("bad");
    expect(red.text).toMatch(/^The jobs have not run since /);
    expect(red.title).toContain("silence does not mean nothing is due");
    const chips = describeFreshness({ leagues: [{ id: "hawks", name: "Hawks", platform: "fantrax" }], rosterReads: new Map(), plans: new Map([["hawks", ago(60)]]), leases: [], jobsBeat: ago(180), now: NOW });
    expect(chips[0]!.key).toBe("jobs");
    expect(describeFreshness({ leagues: [], rosterReads: new Map(), plans: new Map(), leases: [], now: NOW })).toEqual([]);
  });
});
