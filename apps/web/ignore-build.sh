#!/bin/bash
# The site's "Ignored Build Step" (apps/web/vercel.json ignoreCommand; Kyle, Nov 30 2026, after November's Vercel
# usage): exit 0 skips the build, exit 1 builds. Vercel runs it in apps/web (the project's Root Directory).
#
# The site is built only when something it is built from may have changed since the last deploy: a merge that changes
# only markdown, docs/, .claude/, .github/, the worker (apps/worker, deployed to Trigger.dev by Deploy jobs), the PC
# executor, the Python MLB model (mlb/), or tests is skipped. Anything else builds (packages/, leagues/, fixtures/, the lockfile and apps/web are
# read by the site). When in doubt it builds.
#
# A skipped build still counts as one of the Hobby plan's 100 deployments a day; it saves the build itself. Claude's
# branches (claude/**) create no deployment at all (vercel.json git.deploymentEnabled).
set -u

SKIP='(\.md$)|(^docs/)|(^\.claude/)|(^\.github/)|(^apps/worker/)|(^apps/pc-executor/)|(^mlb/)|(/test/)|(^\.gitignore$)|(^\.env\.example$)|(^vitest\.config\.ts$)'

prev="${VERCEL_GIT_PREVIOUS_SHA:-}"
if [ -z "$prev" ]; then
  echo "[web] no earlier deploy on this branch: build"
  exit 1
fi
if [ "$prev" = "${VERCEL_GIT_COMMIT_SHA:-}" ]; then
  echo "[web] the same commit as the last deploy (a Redeploy, e.g. after an env var change): build"
  exit 1
fi
# Vercel's clone is shallow: if the last deployed commit is not in it, git diff fails and the site is built.
if ! changed=$(git diff --name-only "$prev" HEAD 2>/dev/null); then
  echo "[web] cannot compare with ${prev:0:7}: build"
  exit 1
fi
site=$(printf '%s\n' "$changed" | grep -v -E "$SKIP" | grep -v '^$' || true)
if [ -z "$site" ]; then
  echo "[web] only docs, the worker, the PC executor, tests or CI changed since ${prev:0:7}: no build"
  exit 0
fi
echo "[web] files the site is built from changed since ${prev:0:7}: build"
printf '%s\n' "$site" | head -5 | sed 's/^/  /'
exit 1
