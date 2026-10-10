import { defineConfig } from "drizzle-kit";

/** Migrations are generated from src/schema.ts into ./drizzle and applied by src/migrate.ts. */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://unused" },
});
