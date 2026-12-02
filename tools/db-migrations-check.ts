/**
 * Fails when the database is behind the repo's migrations: `pnpm db:check` (Deploy jobs runs it before the deploy).
 * Reads only: one SELECT on drizzle's own table. Needs DATABASE_URL.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openPostgres } from "@fa/db";
import { MIGRATIONS_FOLDER, appliedMigrationTimes } from "@fa/db/migrate";
import { type JournalEntry, pendingMigrations } from "./lib/migrations-check";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const journal = (JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8")) as { entries: JournalEntry[] }).entries;
const { db, close } = openPostgres(url);
try {
  const applied = await appliedMigrationTimes(db);
  const pending = pendingMigrations(journal, applied);
  if (pending.length) {
    console.error(`The database is behind by ${pending.length} migration${pending.length === 1 ? "" : "s"}: ${pending.map((e) => e.tag).join(", ")}. Run Actions → Set up database first, then deploy.`);
    process.exitCode = 1;
  } else console.log(`The database has all ${journal.length} migrations.`);
} finally {
  await close();
}
