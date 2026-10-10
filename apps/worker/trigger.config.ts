import { defineConfig } from "@trigger.dev/sdk";

/** Trigger.dev free plan: $5 credit/month, 10 schedules, 20 concurrent runs. Keep runs short and few. */
export default defineConfig({
  project: process.env.TRIGGER_PROJECT_REF ?? "proj_fantasy_autopilot",
  dirs: ["./src/trigger"],
  maxDuration: 300,
  retries: { enabledInDev: false, default: { maxAttempts: 2, minTimeoutInMs: 5_000, maxTimeoutInMs: 30_000, factor: 2 } },
});
