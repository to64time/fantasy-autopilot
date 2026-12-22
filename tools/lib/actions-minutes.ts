/**
 * GitHub Actions minutes, counted the way GitHub bills them (Dec 11 2026, after the account passed 90% of December's
 * 2,000 free minutes; Kyle: "we need to come up with a plan that makes this stop"). Each job is billed on its own,
 * rounded up to a whole minute; a skipped job, or one that never started, costs nothing. Counted from this repository's
 * runs and jobs, read with `gh api` (reading costs no Actions minutes). On Dec 11 this gave 1,496 for December against GitHub's
 * own 1,495 for the repository (a re-run's first attempt is counted here).
 */

export interface ActionsJob {
  started_at: string | null;
  completed_at: string | null;
  conclusion: string | null;
  status?: string | null;
}

export interface ActionsRun {
  id: number;
  name: string;
  event: string;
  conclusion: string | null;
  created_at: string;
  /** The workflow file, or `dynamic/dependabot/...` for a Dependabot run. */
  path?: string;
}

/**
 * A Dependabot run (`.github/dependabot.yml`, audit H-24): GitHub lists it among the repository's runs, but its use of
 * standard GitHub-hosted runners is free (GitHub's billing docs, "Included compute usage": "For Dependabot").
 */
export function isDependabotRun(run: ActionsRun): boolean {
  return run.event === "dynamic" && /dependabot/i.test(`${run.path ?? ""} ${run.name}`);
}

/** One job's billed minutes: whole minutes rounded up; skipped or never started is 0. A running job counts to `now`. */
export function jobMinutes(job: ActionsJob, now: Date = new Date()): number {
  if (job.conclusion === "skipped" || !job.started_at) return 0;
  const end = job.completed_at ? Date.parse(job.completed_at) : now.getTime();
  const ms = end - Date.parse(job.started_at);
  return ms > 0 ? Math.ceil(ms / 60_000) : 0;
}

export interface WorkflowMinutes {
  workflow: string;
  runs: number;
  /** Runs whose every job was skipped (or that never started), and Dependabot's runs: free. */
  freeRuns: number;
  minutes: number;
}

export interface MonthMinutes {
  month: string;
  total: number;
  byWorkflow: WorkflowMinutes[];
  /** A run's jobs still running: their minutes are counted to the time of the read. */
  running: number;
}

/** The month's minutes per workflow, the costliest first. `jobsByRun` holds every attempt's jobs of each run. */
export function monthMinutes(month: string, runs: ActionsRun[], jobsByRun: Map<number, ActionsJob[]>, now: Date = new Date()): MonthMinutes {
  const by = new Map<string, WorkflowMinutes>();
  let running = 0;
  for (const run of runs) {
    const row = by.get(run.name) ?? { workflow: run.name, runs: 0, freeRuns: 0, minutes: 0 };
    const jobs = isDependabotRun(run) ? [] : (jobsByRun.get(run.id) ?? []);
    const minutes = jobs.reduce((sum, job) => sum + jobMinutes(job, now), 0);
    running += jobs.filter((job) => job.started_at && !job.completed_at && job.conclusion !== "skipped").length;
    row.runs += 1;
    if (minutes === 0) row.freeRuns += 1;
    row.minutes += minutes;
    by.set(run.name, row);
  }
  const byWorkflow = [...by.values()].sort((a, b) => b.minutes - a.minutes || a.workflow.localeCompare(b.workflow));
  return { month, total: byWorkflow.reduce((sum, row) => sum + row.minutes, 0), byWorkflow, running };
}

/** `--month`: YYYY-MM, default this month in UTC (GitHub's cycle runs from the 1st). Returns the month and its date range. */
export function monthArg(raw: string | undefined, now: Date = new Date()): { month: string; from: string; to: string } {
  const month = raw ?? now.toISOString().slice(0, 7);
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) throw new Error(`--month ${JSON.stringify(raw)}: expected YYYY-MM`);
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return { month, from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}
