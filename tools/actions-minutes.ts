/**
 * This repository's GitHub Actions minutes for a month, per workflow, counted as GitHub bills them (tools/lib/
 * actions-minutes.ts). Reads runs and jobs with the GitHub CLI, which costs no Actions minutes; run it before starting
 * Deploy jobs or Set up database (CLAUDE.md → Commands → Actions minutes).
 *   pnpm actions:minutes [--month 2026-12] [--repo to64time/fantasy-autopilot]
 * The free plan's 2,000 minutes a month are for the whole GitHub account: other repositories count against them too,
 * and only GitHub → Settings → Billing shows the account's total. While this repository is public (since Dec 27 2026),
 * its runs on GitHub's standard runners are free and count against none of them: the count is then for information.
 */
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { type ActionsJob, type ActionsRun, isDependabotRun, monthArg, monthMinutes } from "./lib/actions-minutes";

const { values } = parseArgs({
  options: {
    month: { type: "string" },
    repo: { type: "string", default: process.env.GITHUB_REPOSITORY ?? "to64time/fantasy-autopilot" },
  },
});
const { month, from, to } = monthArg(values.month);
const repo = values.repo!;

function gh<T>(path: string): T {
  return JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })) as T;
}

const runs: ActionsRun[] = [];
for (let page = 1; page <= 10; page++) {
  const res = gh<{ workflow_runs: ActionsRun[] }>(`repos/${repo}/actions/runs?per_page=100&page=${page}&created=${from}..${to}`);
  runs.push(...res.workflow_runs);
  if (res.workflow_runs.length < 100) break;
  // GitHub's list stops at 1,000 runs for one query.
  if (page === 10) console.warn("TRUNCATED: GitHub lists at most 1,000 runs; the total below is partial.");
}

const jobsByRun = new Map<number, ActionsJob[]>();
for (const run of runs) {
  // A skipped run's jobs never started: free, and no need to ask for them.
  if (run.conclusion === "skipped") continue;
  // Dependabot's runs are free (standard GitHub-hosted runners; .github/dependabot.yml).
  if (isDependabotRun(run)) continue;
  // Every attempt, so a re-run's minutes count too.
  jobsByRun.set(run.id, gh<{ jobs: ActionsJob[] }>(`repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`).jobs);
}

const result = monthMinutes(month, runs, jobsByRun);
console.log(`${repo}, ${month}: ${result.total.toLocaleString("en-US")} Actions minutes (each job rounded up to a whole minute)`);
for (const row of result.byWorkflow) {
  const free = row.freeRuns ? `, ${row.freeRuns} free (skipped or Dependabot)` : "";
  console.log(`  ${row.workflow.padEnd(20)} ${String(row.minutes).padStart(5)} min  ${row.runs} runs${free}`);
}
if (result.running) console.log(`  (${result.running} job(s) still running, counted to now)`);
// GitHub's billing docs: standard GitHub-hosted runners are free in public repositories.
const isPublic = gh<{ private: boolean }>(`repos/${repo}`).private === false;
console.log(
  isPublic
    ? "This repo is public: its runs on GitHub's standard runners are free while it stays public and use none of the\n" +
        "account's 2,000 (the total above still lists runs from while it was private). Nothing to stop or ask Kyle about."
    : "The free plan's 2,000 a month are for the whole account; GitHub → Settings → Billing shows its total.",
);
