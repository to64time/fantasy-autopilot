/**
 * `pnpm actions:minutes` (tools/lib/actions-minutes.ts; tools have no test folder of their own): GitHub bills each job
 * rounded up to a whole minute, a skipped job nothing (Dec 11 2026, the Actions minutes plan).
 */
import { describe, expect, it } from "vitest";
import { type ActionsJob, type ActionsRun, isDependabotRun, jobMinutes, monthArg, monthMinutes } from "../../../tools/lib/actions-minutes";

const job = (start: string | null, end: string | null, conclusion: string | null = "success"): ActionsJob => ({
  started_at: start,
  completed_at: end,
  conclusion,
});

describe("Actions minutes", () => {
  it("rounds each job up to a whole minute; skipped or never started is free", () => {
    expect(jobMinutes(job("2026-12-08T03:00:00Z", "2026-12-08T03:01:48Z"))).toBe(2);
    expect(jobMinutes(job("2026-12-08T03:00:00Z", "2026-12-08T03:00:01Z"))).toBe(1);
    expect(jobMinutes(job("2026-12-08T03:00:00Z", "2026-12-08T03:11:00Z"))).toBe(11);
    expect(jobMinutes(job("2026-12-08T03:00:00Z", "2026-12-08T03:00:00Z"))).toBe(0);
    expect(jobMinutes(job("2026-12-08T03:00:00Z", "2026-12-08T03:05:00Z", "skipped"))).toBe(0);
    expect(jobMinutes(job(null, null, null))).toBe(0);
    // A running job counts to the time of the read.
    expect(jobMinutes(job("2026-12-08T03:00:00Z", null, null), new Date("2026-12-08T03:02:30Z"))).toBe(3);
  });

  it("sums a month per workflow, the costliest first, and counts free runs", () => {
    const runs: ActionsRun[] = [
      { id: 1, name: "CI", event: "pull_request", conclusion: "success", created_at: "2026-12-07T02:00:00Z" },
      { id: 2, name: "CI", event: "pull_request", conclusion: "skipped", created_at: "2026-12-07T02:05:00Z" },
      { id: 3, name: "Deploy jobs", event: "workflow_dispatch", conclusion: "success", created_at: "2026-12-07T02:11:00Z" },
      { id: 4, name: "Deploy jobs", event: "workflow_dispatch", conclusion: "success", created_at: "2026-12-07T02:25:00Z" },
    ];
    const jobs = new Map<number, ActionsJob[]>([
      [1, [job("2026-12-07T02:00:10Z", "2026-12-07T02:10:40Z")]],
      [2, [job(null, null, "skipped")]],
      // A re-run: both attempts are billed.
      [3, [job("2026-12-07T02:11:05Z", "2026-12-07T02:12:50Z", "failure"), job("2026-12-07T02:20:00Z", "2026-12-07T02:21:40Z")]],
      [4, [job("2026-12-07T02:26:00Z", "2026-12-07T02:28:10Z")]],
    ]);
    const out = monthMinutes("2026-12", runs, jobs);
    expect(out.total).toBe(11 + 2 + 2 + 3);
    expect(out.byWorkflow).toEqual([
      { workflow: "CI", runs: 2, freeRuns: 1, minutes: 11 },
      { workflow: "Deploy jobs", runs: 2, freeRuns: 0, minutes: 7 },
    ]);
    expect(out.running).toBe(0);
  });

  it("counts Dependabot's runs as free (GitHub-hosted runners are free for Dependabot)", () => {
    const dependabot: ActionsRun = { id: 5, name: "Dependabot Updates", event: "dynamic", path: "dynamic/dependabot/dependabot-updates", conclusion: "success", created_at: "2026-12-01T08:00:00Z" };
    const ci: ActionsRun = { id: 6, name: "CI", event: "workflow_dispatch", path: ".github/workflows/ci.yml", conclusion: "success", created_at: "2026-12-01T09:00:00Z" };
    expect(isDependabotRun(dependabot)).toBe(true);
    expect(isDependabotRun(ci)).toBe(false);
    // Another dynamic run (not Dependabot) is billed as usual.
    expect(isDependabotRun({ ...ci, event: "dynamic", name: "Copilot", path: "dynamic/copilot-swe-agent/copilot" })).toBe(false);
    const jobs = new Map<number, ActionsJob[]>([
      [5, [job("2026-12-01T08:00:10Z", "2026-12-01T08:04:00Z")]],
      [6, [job("2026-12-01T09:00:10Z", "2026-12-01T09:11:00Z")]],
    ]);
    const out = monthMinutes("2026-12", [dependabot, ci], jobs);
    expect(out.total).toBe(11);
    expect(out.byWorkflow).toEqual([
      { workflow: "CI", runs: 1, freeRuns: 0, minutes: 11 },
      { workflow: "Dependabot Updates", runs: 1, freeRuns: 1, minutes: 0 },
    ]);
  });

  it("reads --month as YYYY-MM, this month by default", () => {
    expect(monthArg("2026-12")).toEqual({ month: "2026-12", from: "2026-12-01", to: "2026-12-31" });
    expect(monthArg("2027-02")).toEqual({ month: "2027-02", from: "2027-02-01", to: "2027-02-28" });
    expect(monthArg(undefined, new Date("2027-01-05T12:00:00Z")).month).toBe("2027-01");
    expect(() => monthArg("Dec")).toThrow(/YYYY-MM/);
    expect(() => monthArg("2026-13")).toThrow(/YYYY-MM/);
  });
});
