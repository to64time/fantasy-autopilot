/**
 * Create the league rows, apply migrations and write the owner preferences (leagues/leagues.json →
 * preferences: protected players, hidden pickup positions, trade notes) on a real Postgres (Supabase).
 * Re-running it refreshes the preferences and leaves the automation ladder alone.
 *   DATABASE_URL=postgres://... pnpm db:seed
 */
import { readFileSync } from "node:fs";
import { type LeaguePreferences, applyPreferences, leagues, openPostgres, resolvePreferences } from "@fa/db";
import { migratePostgresDb } from "@fa/db/migrate";
import { fixtureCrosswalkPath, indexFromCrosswalkFile, normalizePosition, normalizeTeam } from "@fa/players";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const cfg = JSON.parse(readFileSync("leagues/leagues.json", "utf8")) as { leagues: Array<{ id: string; myTeam: number; preferences?: LeaguePreferences }> };
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(Number(process.env.SEASON ?? "2026")));
const { db, close } = openPostgres(url);
try {
  await migratePostgresDb(db);
  for (const l of cfg.leagues) {
    await db
      .insert(leagues)
      .values({ id: l.id, name: l.id === "hypeseason" ? "HypeSeason" : l.id, sport: "nfl", platform: l.id === "hypeseason" ? "yahoo" : "manual", platformLeagueId: l.id === "hypeseason" ? "751011" : null, platformTeamId: String(l.myTeam), settings: { strategy: "compete", automation: { set_lineup: "observe" } } })
      .onConflictDoNothing();
    console.log(`league ${l.id} ready`);
    if (!l.preferences) continue;
    const resolved = resolvePreferences(l.preferences, (p) => {
      const pos = normalizePosition(p.position);
      return pos ? index.byExactName(p.name, pos, normalizeTeam(p.team)) : undefined;
    }, (id) => index.get(id));
    if (resolved.unresolved.length) throw new Error(`protected players not found in the crosswalk (nothing written): ${JSON.stringify(resolved.unresolved)}`);
    if (resolved.unresolvedOverrides.length) throw new Error(`injury-override players not found in the crosswalk (nothing written): ${JSON.stringify(resolved.unresolvedOverrides)}`);
    const settings = await applyPreferences(db, l.id, resolved);
    console.log(`  preferences: protected ${settings.protectedPlayers?.map((p) => p.name).join(", ") || "none"}; hidden pickups ${settings.hiddenPickupPositions?.join(", ") || "none"}; ${settings.declinedTrades?.length ?? 0} declined / ${settings.pendingTrades?.length ?? 0} pending trades; injury overrides ${settings.injuryOverrides?.map((o) => `${o.name} out through wk${o.outThrough} (P(return) ${o.pReturn})`).join(", ") || "none"}`);
  }
} finally {
  await close();
}
