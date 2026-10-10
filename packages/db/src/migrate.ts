import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import type * as schema from "./schema";

export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url));

export async function migratePostgresDb(db: PostgresJsDatabase<typeof schema>): Promise<void> {
  await migratePostgres(db, { migrationsFolder: MIGRATIONS_FOLDER });
}
