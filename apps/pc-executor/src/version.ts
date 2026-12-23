/**
 * The checkout this executor runs from, recorded for the watchdog and the site's System page (audit X-01, Dec 22 2026:
 * the PC ran Dec 6 code for sixteen days and nothing said so). Read with git when the loop starts and every few hours:
 * the commit, its date, the branch, and how many commits on origin/main it lacks that change the code the executor
 * runs. Never throws and never stops a pass: with no git or no network the record simply says less, or is not made.
 */
import { execFileSync } from "node:child_process";
import { type ExecutorVersion, recordExecutorVersion } from "@fa/db";

/** The paths whose changes change what the executor does on Yahoo. */
export const EXECUTOR_PATHS = ["apps/pc-executor", "packages/connectors/yahoo", "packages/connectors/manual", "packages/core", "packages/db", "packages/notify", "packages/players", "packages/rules", "leagues/leagues.json", "package.json", "pnpm-lock.yaml"] as const;

/** How often the loop looks again (a merge on GitHub while the loop keeps running). */
export const VERSION_EVERY_MS = 6 * 3_600_000;

export type Git = (args: readonly string[]) => string;

const git: Git = (args) => execFileSync("git", [...args], { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();

/** The checkout as git tells it; undefined when this is not a git checkout (or git is missing). */
export function readCheckout(host: string, run: Git = git, opts: { fetch?: boolean } = {}): ExecutorVersion | undefined {
  let commit: string;
  try {
    commit = run(["rev-parse", "HEAD"]);
  } catch {
    return undefined;
  }
  if (!/^[0-9a-f]{40}$/.test(commit)) return undefined;
  const optional = (args: readonly string[]): string | undefined => {
    try {
      return run(args) || undefined;
    } catch {
      return undefined;
    }
  };
  const committedAt = optional(["show", "-s", "--format=%cI", "HEAD"]);
  const branch = optional(["rev-parse", "--abbrev-ref", "HEAD"]);
  let behindExecutor: number | undefined;
  // Only a fetch that worked makes the count mean anything: a stale origin/main would say "0 behind".
  let fetched = opts.fetch === false;
  if (!fetched) {
    try {
      run(["fetch", "--quiet", "origin", "main"]);
      fetched = true;
    } catch {
      fetched = false;
    }
  }
  if (fetched) {
    const n = optional(["rev-list", "--count", "HEAD..origin/main", "--", ...EXECUTOR_PATHS]);
    if (n !== undefined && /^\d+$/.test(n)) behindExecutor = Number(n);
  }
  return { host, commit, ...(committedAt ? { committedAt } : {}), ...(branch ? { branch } : {}), ...(behindExecutor !== undefined ? { behindExecutor } : {}) };
}

/** One line for the loop's console. */
export function describeCheckout(v: ExecutorVersion | undefined): string {
  if (!v) return "code: not a git checkout (the version is not recorded)";
  const behind = v.behindExecutor === undefined ? "could not ask GitHub how far behind main it is" : v.behindExecutor === 0 ? "up to date with main for the executor's code" : `${v.behindExecutor} change(s) to the executor's code on main are missing: run restart-loop.cmd to update`;
  return `code: ${v.commit.slice(0, 7)}${v.branch ? ` on ${v.branch}` : ""}${v.committedAt ? ` (committed ${v.committedAt})` : ""}; ${behind}`;
}

/**
 * Record the checkout when it is due (the first call, then every VERSION_EVERY_MS). Returns the line it logged, or
 * undefined when nothing was due. `state` is the caller's: one object for the process.
 */
export async function recordVersionIfDue(
  state: { lastAt?: number },
  deps: { now: Date; host: string; leagueId: string; record: (v: ExecutorVersion & { leagueId: string; now: Date }) => Promise<void>; read?: (host: string) => ExecutorVersion | undefined; log?: (line: string) => void },
): Promise<string | undefined> {
  if (state.lastAt !== undefined && deps.now.getTime() - state.lastAt < VERSION_EVERY_MS) return undefined;
  state.lastAt = deps.now.getTime();
  try {
    const v = (deps.read ?? readCheckout)(deps.host);
    const line = describeCheckout(v);
    deps.log?.(line);
    if (v) await deps.record({ ...v, leagueId: deps.leagueId, now: deps.now });
    return line;
  } catch (e) {
    const line = `code: the version was not recorded (${(e as Error).message})`;
    deps.log?.(line);
    return line;
  }
}

export { recordExecutorVersion };
