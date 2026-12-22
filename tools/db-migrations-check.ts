/**
 * Fails when the database is behind the repo's migrations: `pnpm db:check` (Deploy jobs runs it before the deploy).
 * Reads only: one SELECT on drizzle's own table. Needs DATABASE_URL.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openPostgres } from "@fa/db";
import { MIGRATIONS_FOLDER, appliedMigrationTimes } from "@fa/db/migrate";
import { type JournalEntry, journalOutOfOrder, pendingMigrations } from "./lib/migrations-check";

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
  // An entry older than an earlier one can never be applied to a database that has the earlier one (audit R-08).
  const disordered = journalOutOfOrder(journal);
  if (disordered.length) {
    console.error(`The migration journal is out of order: ${disordered.map((e) => e.tag).join(", ")} ${disordered.length === 1 ? "has" : "have"} a time not newer than an earlier migration's (two branches generated migrations and merged in the other order). Generate ${disordered.length === 1 ? "it" : "them"} again on main; never edit an applied migration.`);
    process.exitCode = 1;
  }
  if (pending.length) {
    const skipped = pending.filter((e) => e.skippedByDrizzle);
    console.error(`The database is behind by ${pending.length} migration${pending.length === 1 ? "" : "s"}: ${pending.map((e) => e.tag).join(", ")}. Run Actions → Set up database first, then deploy.`);
    if (skipped.length) console.error(`Set up database will not apply ${skipped.map((e) => e.tag).join(", ")}: ${skipped.length === 1 ? "it is" : "they are"} older than a migration the database already has, and drizzle only applies newer ones. Generate ${skipped.length === 1 ? "it" : "them"} again.`);
    process.exitCode = 1;
  } else if (!disordered.length) console.log(`The database has all ${journal.length} migrations.`);
} finally {
  await close();
}
