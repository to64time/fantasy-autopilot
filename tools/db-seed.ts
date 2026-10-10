/**
 * Create the league rows and apply migrations on a real Postgres (Supabase).
 *   DATABASE_URL=postgres://... pnpm db:seed
 */
import { readFileSync } from "node:fs";
import { leagues, openPostgres } from "@fa/db";
import { migratePostgresDb } from "@fa/db/migrate";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const cfg = JSON.parse(readFileSync("leagues/leagues.json", "utf8")) as { leagues: Array<{ id: string; myTeam: number }> };
const { db, close } = openPostgres(url);
try {
  await migratePostgresDb(db);
  for (const l of cfg.leagues) {
    await db
      .insert(leagues)
      .values({ id: l.id, name: l.id === "hypeseason" ? "HypeSeason" : l.id, sport: "nfl", platform: l.id === "hypeseason" ? "yahoo" : "manual", platformLeagueId: l.id === "hypeseason" ? "751011" : null, platformTeamId: String(l.myTeam), settings: { strategy: "compete", automation: { set_lineup: "observe" } } })
      .onConflictDoNothing();
    console.log(`league ${l.id} ready`);
  }
} finally {
  await close();
}
