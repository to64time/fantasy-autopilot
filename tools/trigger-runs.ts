/**
 * What Trigger.dev did, without its dashboard: the production schedules (with the time each next run is really
 * assigned), the runs of the last hours with every failure's error, and the names of the environment variables (never
 * their values). Uses the personal access token that Deploy jobs uses, and from it the production key, as the CLI does.
 *   TRIGGER_ACCESS_TOKEN=... TRIGGER_PROJECT_REF=proj_... pnpm trigger:runs [--hours 24] [--task hawks-daily]
 * From the cloud: GitHub → Actions → Trigger.dev runs (.github/workflows/trigger-runs.yml), then read the job log.
 */
import { parseArgs } from "node:util";
import { hoursArg } from "./lib/cli-args";
import { readPages, truncatedLine } from "./lib/paged";

const { values } = parseArgs({
  options: {
    hours: { type: "string", default: "24" },
    task: { type: "string" },
    env: { type: "string", default: "prod" },
  },
});
// A whole number of hours, checked before any request (audit BUG-230: `--hours abc` asked for the period "NaNh").
const hours = hoursArg(values.hours);
const api = process.env.TRIGGER_API_URL ?? "https://api.trigger.dev";
const pat = process.env.TRIGGER_ACCESS_TOKEN;
const project = process.env.TRIGGER_PROJECT_REF;
if (!pat || !project) {
  console.error("Set TRIGGER_ACCESS_TOKEN (Trigger.dev → Personal Access Tokens) and TRIGGER_PROJECT_REF (proj_...).");
  process.exit(1);
}

async function get<T>(path: string, token: string): Promise<T> {
  const res = await fetch(`${api}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

const pacific = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }) + " PT" : "-";

const projectEnv = await get<{ apiKey: string }>(`/api/v1/projects/${project}/${values.env}`, pat);
const key = projectEnv.apiKey;
// The key never reaches a log: GitHub masks it from here on.
if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${key}`);

interface Schedule {
  task: string;
  active: boolean;
  type: string;
  generator: { expression: string };
  timezone: string;
  window?: unknown;
  nextRun?: string | null;
  nextRunEffectiveAt?: string | null;
  appliedSchedulePolicy?: { minimumWindowSeconds: number; reason: string };
}
const schedules = await get<{ data: Schedule[] }>("/api/v1/schedules?perPage=100", key);
console.log(`\n## Schedules (${values.env})`);
for (const s of schedules.data) {
  const policy = s.appliedSchedulePolicy ? `, plan window ≥ ${s.appliedSchedulePolicy.minimumWindowSeconds / 60} min (${s.appliedSchedulePolicy.reason})` : "";
  console.log(
    `${s.task.padEnd(22)} ${s.active ? "active  " : "INACTIVE"} ${s.generator.expression} ${s.timezone}${s.window ? ` window ${JSON.stringify(s.window)}` : ""}${policy}; next ${pacific(s.nextRun)} → runs ${pacific(s.nextRunEffectiveAt)}`,
  );
}

interface Run {
  id: string;
  status: string;
  taskIdentifier: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  delayedUntil?: string;
  durationMs: number;
  costInCents: number;
  baseCostInCents: number;
  isFailed: boolean;
}
const firstPath = `/api/v1/runs?page[size]=100&filter[createdAt][period]=${hours}h${values.task ? `&filter[taskIdentifier]=${encodeURIComponent(values.task)}` : ""}`;
const paged = await readPages<Run>(firstPath, (path) => get<{ data: Run[]; pagination: { next?: string } }>(path, key));
const runs = paged.items;
const counts = new Map<string, number>();
for (const r of runs) counts.set(`${r.taskIdentifier} ${r.status}`, (counts.get(`${r.taskIdentifier} ${r.status}`) ?? 0) + 1);
console.log(`\n## Runs, last ${hours} h${values.task ? ` (${values.task})` : ""}: ${runs.length}${paged.truncated ? "+ (truncated)" : ""}`);
// Ten pages of 100 is the limit: past it the list is the newest part only, and says so (audit BUG-142).
const cut = truncatedLine(paged, "runs", "Narrow it with --hours or --task.");
if (cut) console.log(cut);
for (const [k, n] of [...counts].sort()) console.log(`${String(n).padStart(4)}  ${k}`);
const cost = runs.reduce((s, r) => s + r.costInCents + r.baseCostInCents, 0);
console.log(`compute cost of these runs: $${(cost / 100).toFixed(4)}`);

console.log("\n## Every run except the routine successes of hawks-execute and yahoo-cloud-dispatch (newest first)");
const OK = new Set(["COMPLETED"]);
for (const r of runs) {
  if (OK.has(r.status) && (r.taskIdentifier === "hawks-execute" || r.taskIdentifier === "yahoo-cloud-dispatch")) continue;
  const when = r.delayedUntil ? `delayed until ${pacific(r.delayedUntil)}` : `created ${pacific(r.createdAt)}`;
  console.log(`${r.status.padEnd(14)} ${r.taskIdentifier.padEnd(22)} ${when}, started ${pacific(r.startedAt)}, ${(r.durationMs / 1000).toFixed(1)} s  ${r.id}`);
  if (r.isFailed || !["COMPLETED", "QUEUED", "EXECUTING", "DELAYED", "WAITING", "DEQUEUED", "PENDING_VERSION", "CANCELED"].includes(r.status)) {
    const detail = await get<{ error?: { name?: string; message: string; stackTrace?: string }; attemptCount?: number }>(`/api/v3/runs/${r.id}`, key);
    if (detail.error) {
      console.log(`    ${detail.error.name ?? "Error"}: ${detail.error.message}`);
      for (const line of (detail.error.stackTrace ?? "").split("\n").slice(0, 12)) if (line.trim()) console.log(`      ${line.trim()}`);
    }
    if (detail.attemptCount) console.log(`    attempts: ${detail.attemptCount}`);
  }
}

// Names only: the values are secrets and never printed.
const vars = await get<Array<{ name: string }>>(`/api/v1/projects/${project}/envvars/${values.env}`, pat);
console.log(`\n## Environment variables set (${values.env}, names only): ${vars.map((v) => v.name).sort().join(", ")}`);
