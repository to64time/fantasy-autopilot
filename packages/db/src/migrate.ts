import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import type * as schema from "./schema";

export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url));

export async function migratePostgresDb(db: PostgresJsDatabase<typeof schema>): Promise<void> {
  await migratePostgres(db, { migrationsFolder: MIGRATIONS_FOLDER });
}

/**
 * The journal `when` of every migration the database has applied (drizzle records it as `created_at`); empty when its
 * table is not there yet. Read-only: Deploy jobs' check (`pnpm db:check`).
 */
export async function appliedMigrationTimes(db: PostgresJsDatabase<typeof schema>): Promise<number[]> {
  try {
    const rows = (await db.execute(sql`select created_at from drizzle.__drizzle_migrations`)) as unknown as Array<{ created_at: string | number }>;
    return rows.map((r) => Number(r.created_at));
  } catch (e) {
    if (/__drizzle_migrations|schema "drizzle"/.test((e as Error).message)) return [];
    throw e;
  }
}
