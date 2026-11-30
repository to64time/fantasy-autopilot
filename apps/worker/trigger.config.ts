import { defineConfig } from "@trigger.dev/sdk";
import { repoFiles } from "./src/lib/repo-files";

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
    // The jobs read the repo's leagues/ and fixtures/ files at run time (lib/env.ts → repoFile): copied beside the bundle
    // by our own extension, since Trigger.dev's `additionalFiles` puts them outside it on Windows (lib/repo-files.ts).
    extensions: [repoFiles()],
  },
});
