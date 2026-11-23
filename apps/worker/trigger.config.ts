import { defineConfig } from "@trigger.dev/sdk";
import { additionalFiles } from "@trigger.dev/build/extensions/core";

/** Trigger.dev free plan: $5 credit/month, 10 schedules, 20 concurrent runs. Keep runs short and few. */
export default defineConfig({
  project: process.env.TRIGGER_PROJECT_REF ?? "proj_fantasy_autopilot",
  dirs: ["./src/trigger"],
  maxDuration: 300,
  // small-2x (1 GB). grade-week was OOM-killed on the default small-1x (0.5 GB) on Oct 20, 2026; the planner does the
  // same rest-of-season simulations. About $0.02 for a 5-minute run, inside the free plan's $5 monthly credit.
  machine: "small-2x",
  retries: { enabledInDev: false, default: { maxAttempts: 2, minTimeoutInMs: 5_000, maxTimeoutInMs: 30_000, factor: 2 } },
  build: {
    // The cloud browser's client (the browser itself runs at Browserless): installed in the image, not bundled.
    external: ["playwright-core"],
    // The jobs read these at run time (lib/env.ts → repoFile). The leading "../.." is dropped on copy, so they land
    // beside the bundle as leagues/… and fixtures/…, which is where the container's working directory resolves them.
    extensions: [additionalFiles({ files: ["../../leagues/**/*.json", "../../fixtures/models/*.json", "../../fixtures/players/crosswalk-*.csv", "../../fixtures/ingest/fp-ecr-weekly-*-seed.csv", "../../fixtures/ingest/nba/drafts-wikipedia.csv"] })],
  },
});
