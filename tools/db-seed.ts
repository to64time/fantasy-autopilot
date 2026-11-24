/**
 * Create the league rows, apply migrations and write the owner preferences (leagues/leagues.json →
 * preferences: protected players, hidden pickup positions, trade notes) on a real Postgres (Supabase).
 * Re-running it refreshes the preferences; the automation ladder is written only from the file's `automation` block
 * (action type → off | observe | recommend | approve | auto), and only for the action types the block names; with it,
 * the `automationAfterFirstSave` block (levels in force once a lineup save is confirmed) is written whole, or removed.
 * The league registry (`leagues.registry`: mode, my team, ruleset and fit, team names, schedule, waiver alert) follows
 * the file for every key the site cannot edit; team names and the waiver alert are written only while the database has
 * none, so edits made on the site survive; so do the automation levels and preferences changed on the site's Settings
 * page (`settings.siteEdits`). `--registry-from-file` puts the file's values back over all of them.
 *   DATABASE_URL=postgres://... pnpm db:seed [--registry-from-file]
 */
import { readFileSync } from "node:fs";
import { type LeaguePreferences, type LeagueSettings, type RegistryFileEntry, applyAutomation, applyPreferences, leagues, openPostgres, resolvePreferences, seedRegistry } from "@fa/db";
import { migratePostgresDb } from "@fa/db/migrate";
import { fixtureCrosswalkPath, indexFromCrosswalkFile, normalizePosition, normalizeTeam } from "@fa/players";
import { seedSeason } from "./lib/seed-check";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const cfg = JSON.parse(readFileSync("leagues/leagues.json", "utf8")) as {
  leagues: Array<RegistryFileEntry & { id: string; myTeam: number; sport?: "nfl" | "nba"; platform?: "yahoo" | "fods" | "fantrax" | "manual"; platformLeagueId?: string; platformTeamId?: string; preferences?: LeaguePreferences; automation?: LeagueSettings["automation"]; automationAfterFirstSave?: LeagueSettings["automationAfterFirstSave"] }>;
};
const registryFromFile = process.argv.includes("--registry-from-file") || process.env.REGISTRY_FROM_FILE === "true";
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(seedSeason(process.env.SEASON)));
const { db, close } = openPostgres(url);
try {
  await migratePostgresDb(db);
  for (const l of cfg.leagues) {
    await db
      .insert(leagues)
      .values({
        id: l.id,
        name: l.id === "hypeseason" ? "HypeSeason" : l.id === "hawks" ? "Atlanta Hawks (The Dynasty Association)" : l.id,
        sport: l.sport ?? "nfl",
        platform: l.platform ?? (l.id === "hypeseason" ? "yahoo" : "manual"),
        platformLeagueId: l.platformLeagueId ?? (l.id === "hypeseason" ? "751011" : null),
        platformTeamId: l.platformTeamId ?? String(l.myTeam),
        settings: { strategy: "compete", automation: { set_lineup: "observe" } },
      })
      .onConflictDoNothing();
    console.log(`league ${l.id} ready`);
    const reg = await seedRegistry(db, l, { overwrite: registryFromFile });
    console.log(`  registry: ${reg.changed.length ? `wrote ${reg.changed.join(", ")}` : "unchanged"}${reg.kept.length ? `; kept the site's ${reg.kept.join(", ")} (--registry-from-file puts the file's back)` : ""}`);
    if (l.automation) {
      const settings = await applyAutomation(db, l.id, l.automation, { afterFirstSave: l.automationAfterFirstSave ?? null, overwrite: registryFromFile });
      console.log(`  automation ladder: ${Object.entries(settings.automation ?? {}).map(([t, lv]) => `${t}=${lv}`).join(", ")}`);
      if (settings.siteEdits?.automation?.length) console.log(`  kept the site's levels for ${settings.siteEdits.automation.join(", ")} (--registry-from-file puts the file's back)`);
      if (settings.automationAfterFirstSave) console.log(`  after the first confirmed lineup save: ${Object.entries(settings.automationAfterFirstSave).map(([t, lv]) => `${t}=${lv}`).join(", ")}`);
    }
    if (!l.preferences || (l.sport ?? "nfl") !== "nfl") continue; // NBA preferences resolve against an NBA crosswalk later
    const resolved = resolvePreferences(l.preferences, (p) => {
      const pos = normalizePosition(p.position);
      return pos ? index.byExactName(p.name, pos, normalizeTeam(p.team)) : undefined;
    }, (id) => index.get(id));
    if (resolved.unresolved.length) throw new Error(`protected players not found in the crosswalk (nothing written): ${JSON.stringify(resolved.unresolved)}`);
    if (resolved.unresolvedOverrides.length) throw new Error(`injury-override players not found in the crosswalk (nothing written): ${JSON.stringify(resolved.unresolvedOverrides)}`);
    const settings = await applyPreferences(db, l.id, resolved, { overwrite: registryFromFile });
    if (settings.siteEdits?.preferences?.length) console.log(`  kept the site's ${settings.siteEdits.preferences.join(", ")} (--registry-from-file puts the file's back)`);
    console.log(`  preferences: protected ${settings.protectedPlayers?.map((p) => p.name).join(", ") || "none"}; hidden pickups ${settings.hiddenPickupPositions?.join(", ") || "none"}; ${settings.declinedTrades?.length ?? 0} declined / ${settings.pendingTrades?.length ?? 0} pending trades; injury overrides ${settings.injuryOverrides?.map((o) => `${o.name} out through wk${o.outThrough} (P(return) ${o.pReturn})`).join(", ") || "none"}`);
  }
} finally {
  await close();
}
