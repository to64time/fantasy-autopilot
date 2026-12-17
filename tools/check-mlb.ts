/**
 * `pnpm check:mlb` (also the last step of `pnpm check`): the Python model's tests (`mlb/tests`, no network), run with
 * the virtualenv in `mlb/.venv` when it is there. Without one it says so and exits 0; `--require` makes that a
 * failure, for a PR that changes `mlb/` (audits H-01, R-30).
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mlbCheckPlan } from "./lib/check-mlb";

const mlbDir = join(fileURLToPath(new URL("..", import.meta.url)), "mlb");
const required = process.argv.includes("--require");
const plan = mlbCheckPlan(mlbDir, existsSync, (python) => spawnSync(python, ["-c", "import pytest, fa_mlb"], { cwd: mlbDir, stdio: "ignore" }).status === 0);
if (!plan.run) {
  console.error(`${required ? "The Python model's tests could not run" : "Skipped the Python model's tests"}: ${plan.reason}. A change under mlb/ needs them run before it merges (pnpm check:mlb --require).`);
  process.exit(required ? 1 : 0);
}
const r = spawnSync(resolve(plan.python), ["-m", "pytest", "-q"], { cwd: mlbDir, stdio: "inherit" });
if (r.error) console.error(`could not start pytest: ${r.error.message}`);
process.exit(r.status ?? 1);
