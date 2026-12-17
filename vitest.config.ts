import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The site's own "@/..." imports, so a test can load a route as Next does (apps/web/tsconfig.json → paths).
  resolve: { alias: [{ find: /^@\//, replacement: fileURLToPath(new URL("./apps/web/", import.meta.url)) }] },
  test: {
    include: ["packages/*/test/**/*.test.ts", "packages/connectors/*/test/**/*.test.ts", "apps/worker/test/**/*.test.ts", "apps/web/test/**/*.test.ts", "apps/pc-executor/test/**/*.test.ts"],
    // The migrated PGlite copy every database test loads, built once per run (packages/db/src/testing.ts, audit O-09).
    globalSetup: ["./vitest.global-setup.ts"],
    testTimeout: 30_000,
    // The worker context suite builds 12 rosters and a PGlite db in beforeAll: over the 10s default when the suites run in parallel.
    hookTimeout: 30_000,
    // Gwinnett's offseason autopilot tests run on the plan of Dec 11 2026, not the live bid list `fa-mlb bids` rewrites
    // (apps/worker/src/lib/baseball-moves.ts offseasonMovesConfig).
    env: { FA_OFFSEASON_MOVES: "fixtures/baseball/offseason-moves-2026-12-11.json" },
  },
});
