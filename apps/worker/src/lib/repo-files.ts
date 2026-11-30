/**
 * The repo files the jobs read at run time (`lib/env.ts` → `repoFile`), copied into the deploy bundle beside the code as
 * `leagues/…` and `fixtures/…`, where the container's working directory resolves them.
 *
 * Trigger.dev's own `additionalFiles` (4.7.3, and still 4.8.10) strips the leading `../..` of a pattern by splitting the
 * relative path on "/", which on Windows is "..\..\leagues\…": nothing is stripped and every file lands two directories
 * above the bundle. Deploy `20261130.1` from Kyle's PC (Nov 30 2026) went live without them and failed with
 * `ENOENT /app/leagues/hawks/ruleset.v1.json` until it was rolled back. This copy splits on either separator, and fails
 * the build when a group copies nothing, where `additionalFiles` only logged a warning.
 */
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import nodePath from "node:path";

/** What gets copied, relative to the repo root (the same files as the old `additionalFiles` globs). */
export const REPO_FILE_GROUPS: ReadonlyArray<{ dir: string; recursive?: boolean; name: RegExp }> = [
  { dir: "leagues", recursive: true, name: /\.json$/ },
  { dir: "fixtures/models", name: /\.json$/ },
  { dir: "fixtures/players", name: /^crosswalk-.*\.csv$/ },
  { dir: "fixtures/ingest", name: /^fp-ecr-weekly-.*-seed\.csv$/ },
  { dir: "fixtures/ingest/nba", name: /^drafts-wikipedia\.csv$/ },
];

type PathApi = Pick<typeof nodePath, "relative" | "join">;

/**
 * Where a repo file goes in the bundle: its path under the repo root, split on "/" and "\" alike, under `outDir`. A file
 * outside the root (a `..` left over) is refused rather than written outside the bundle.
 */
export function bundleDestination(root: string, file: string, outDir: string, p: PathApi = nodePath): string {
  const parts = p.relative(root, file).split(/[\\/]+/).filter(Boolean);
  if (!parts.length || parts.includes("..")) throw new Error(`${file} is not under the repo root ${root}`);
  return p.join(outDir, ...parts);
}

function listFiles(dir: string, recursive: boolean, name: RegExp): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = nodePath.join(dir, e.name);
    if (e.isDirectory() && recursive) out.push(...listFiles(full, true, name));
    else if (e.isFile() && name.test(e.name)) out.push(full);
  }
  return out;
}

/** Every file to copy, as source and destination; throws when a group finds nothing (a build without it would fail at run time). */
export function repoFileCopies(root: string, outDir: string): Array<{ source: string; destination: string }> {
  return REPO_FILE_GROUPS.flatMap((g) => {
    const files = listFiles(nodePath.join(root, ...g.dir.split("/")), g.recursive ?? false, g.name);
    if (!files.length) throw new Error(`repo files: nothing in ${g.dir} matches ${g.name}; the deploy would run without it`);
    return files.map((source) => ({ source, destination: bundleDestination(root, source, outDir) }));
  });
}

/** The build extension (`trigger.config.ts`): after the bundle is built, the repo files beside it. */
export function repoFiles(): { name: string; onBuildComplete: (context: { workingDir: string; logger: { log: (...args: unknown[]) => void } }, manifest: { outputPath: string }) => Promise<void> } {
  return {
    name: "repo-files",
    async onBuildComplete(context, manifest) {
      const root = nodePath.resolve(context.workingDir, "..", "..");
      const copies = repoFileCopies(root, manifest.outputPath);
      for (const c of copies) {
        mkdirSync(nodePath.dirname(c.destination), { recursive: true });
        copyFileSync(c.source, c.destination);
      }
      context.logger.log(`[repo-files] copied ${copies.length} files into the bundle`);
    },
  };
}
