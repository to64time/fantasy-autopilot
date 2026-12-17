/**
 * What `pnpm check:mlb` does (audits H-01, R-30): run the Python model's pytest suite when this machine can, say why
 * not when it cannot. `pnpm check` runs it after the type check and the TypeScript tests, in the session's own
 * container, so a model change that breaks a Python test no longer passes the pre-merge check unseen. It uses no
 * Actions minutes: CI stays by hand (Kyle, Dec 10-11 2026).
 */
import { join } from "node:path";

/** Where a virtualenv keeps its interpreter: `bin/python` (Linux, macOS), `Scripts/python.exe` (Kyle's PC). */
export function venvPythons(mlbDir: string): string[] {
  return [join(mlbDir, ".venv", "bin", "python"), join(mlbDir, ".venv", "Scripts", "python.exe")];
}

export type MlbCheckPlan =
  | { run: true; python: string }
  | { run: false; reason: string };

/**
 * `exists`: is this file there. `imports`: can that interpreter import pytest and the model's package (the probe the
 * tool runs). No virtualenv, or one without the dev extras, is a skip with the one command that fixes it, never a
 * failure: a session that did not touch `mlb/` must still be able to run `pnpm check`.
 */
export function mlbCheckPlan(mlbDir: string, exists: (path: string) => boolean, imports: (python: string) => boolean): MlbCheckPlan {
  const python = venvPythons(mlbDir).find(exists);
  const setUp = "cd mlb && uv venv .venv && uv pip install --python .venv/bin/python -e '.[dev]'";
  if (!python) return { run: false, reason: `no virtualenv in mlb/.venv (set it up with: ${setUp})` };
  if (!imports(python)) return { run: false, reason: `mlb/.venv cannot import pytest and fa_mlb (install them with: ${setUp})` };
  return { run: true, python };
}
