import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "packages/connectors/*/test/**/*.test.ts", "apps/worker/test/**/*.test.ts", "apps/web/test/**/*.test.ts", "apps/pc-executor/test/**/*.test.ts"],
    testTimeout: 30_000,
    // The worker context suite builds 12 rosters and a PGlite db in beforeAll: over the 10s default when the suites run in parallel.
    hookTimeout: 30_000,
  },
});
