/**
 * Create the league rows, apply migrations and write the owner preferences (leagues/leagues.json →
 * preferences: protected players, hidden pickup positions, trade notes) on a real Postgres (Supabase).
 * Re-running it refreshes the preferences; the automation ladder is written only from the file's `automation` block
 * (action type → off | observe | recommend | approve | auto), and only for the action types the block names; with it,
 * the `automationAfterFirstSave` block (levels in force once a lineup save is confirmed) is written whole, or removed.
 * The league registry (`leagues.registry`: mode, my team, ruleset and fit, team names, schedule, waiver alert) follows
 * the file for every key the site cannot edit; team names and the waiver alert are written only while the database has
 * none, so edits made on the site survive; so do the automation levels and preferences changed on the site's Settings
 * page (`settings.siteEdits`). `--registry-from-file` puts the file's values back over all of them. Every league is
 * checked first (registry, ladder, preferences; tools/lib/seed-check.ts): a problem in any one stops the tool before it
 * writes anything, migrations included (audit BUG-228).
 *   DATABASE_URL=postgres://... pnpm db:seed [--registry-from-file]
 *   DATABASE_URL=postgres://... pnpm db:seed --check   (compares the move levels only; writes nothing, exit 1 on a difference)
 */
import { readFileSync } from "node:fs";
import { type FileLadder, applyAutomation, applyPreferences, checkLadderDrift, leagues, openPostgres, seedRegistry } from "@fa/db";
import { migratePostgresDb } from "@fa/db/migrate";
import { fixtureCrosswalkPath, indexFromCrosswalkFile, normalizePosition, normalizeTeam } from "@fa/players";
import { type SeedLeague, checkSeedLeagues, seedSeason } from "./lib/seed-check";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const cfg = JSON.parse(readFileSync("leagues/leagues.json", "utf8")) as {
  leagues: Array<SeedLeague & { myTeam: number; platform?: "yahoo" | "fods" | "fantrax" | "manual"; platformLeagueId?: string; platformTeamId?: string }>;
};
const registryFromFile = process.argv.includes("--registry-from-file") || process.env.REGISTRY_FROM_FILE === "true";
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(seedSeason(process.env.SEASON)));
// Every league checked before the database is opened (audit BUG-228): its registry, ladder and preferences. A problem in
// any league stops the tool before the migrations and the first league's rows, so "nothing written" is true.
const { preferences: preferencesByLeague, problems } = checkSeedLeagues(
  cfg.leagues,
  (p) => {
    const pos = normalizePosition(p.position);
    return pos ? index.byExactName(p.name, pos, normalizeTeam(p.team)) : undefined;
  },
  (id) => index.get(id),
);
if (problems.length) throw new Error(`leagues.json does not check out (nothing written: no migration, league row, registry, ladder or preference): ${problems.join("; ")}`);
// `--check`: compare the file's move levels with the stored ones and write nothing, migrations included (audit R-17).
if (process.argv.includes("--check")) {
  const check = openPostgres(url);
  let drift: string[];
  try {
    drift = await checkLadderDrift(check.db, cfg.leagues as Array<{ id: string } & FileLadder>, { raise: false });
  } finally {
    await check.close();
  }
  console.log(drift.length ? `The move levels differ (nothing written):\n  ${drift.join("\n  ")}` : "The move levels in leagues.json and the database are in step (nothing written).");
  process.exit(drift.length ? 1 : 0);
}
const { db, close } = openPostgres(url);
try {
  await migratePostgresDb(db);
  for (const l of cfg.leagues) {
    await db
      .insert(leagues)
      .values({
        id: l.id,
        name: l.id === "hypeseason" ? "HypeSeason" : l.id === "hawks" ? "Atlanta Hawks (The Dynasty Association)" : l.id === "gwinnett" ? "Gwinnett Stripers (Moneyball Dynasty AAA)" : l.id,
        sport: l.sport ?? "nfl",
        platform: l.platform ?? (l.id === "hypeseason" ? "yahoo" : "manual"),
        platformLeagueId: l.platformLeagueId ?? (l.id === "hypeseason" ? "751011" : null),
        platformTeamId: l.platformTeamId ?? String(l.myTeam),
        settings: { strategy: "compete", automation: { set_lineup: "observe" } },
      })
      // An existing row keeps its name and settings (edited on the site) and takes the file's platform fields: the
      // jobs read them (the team a lineup is saved for), and a changed id in the file used to be dropped while this
      // printed "ready" (audit, Dec 1 2026).
      .onConflictDoUpdate({
        target: leagues.id,
        set: { sport: l.sport ?? "nfl", platform: l.platform ?? (l.id === "hypeseason" ? "yahoo" : "manual"), platformLeagueId: l.platformLeagueId ?? (l.id === "hypeseason" ? "751011" : null), platformTeamId: l.platformTeamId ?? String(l.myTeam) },
      });
    console.log(`league ${l.id} ready`);
    const reg = await seedRegistry(db, l, { overwrite: registryFromFile });
    if (reg.replacedUnreadable) console.log(`  registry: the stored one no longer parsed (${reg.replacedUnreadable}); replaced with the file's values. Names edited on the site in it are gone.`);
    console.log(`  registry: ${reg.changed.length ? `wrote ${reg.changed.join(", ")}` : "unchanged"}${reg.kept.length ? `; kept the site's ${reg.kept.join(", ")} (--registry-from-file puts the file's back)` : ""}`);
    if (l.automation) {
      const settings = await applyAutomation(db, l.id, l.automation, { afterFirstSave: l.automationAfterFirstSave ?? null, overwrite: registryFromFile });
      console.log(`  automation ladder: ${Object.entries(settings.automation ?? {}).map(([t, lv]) => `${t}=${lv}`).join(", ")}`);
      if (settings.siteEdits?.automation?.length) console.log(`  kept the site's levels for ${settings.siteEdits.automation.join(", ")} (--registry-from-file puts the file's back)`);
      if (settings.automationAfterFirstSave) console.log(`  after the first confirmed lineup save: ${Object.entries(settings.automationAfterFirstSave).map(([t, lv]) => `${t}=${lv}`).join(", ")}`);
    }
    // NBA preferences resolve against an NBA crosswalk later; an NFL league's were resolved above.
    const resolved = preferencesByLeague.get(l.id);
    if (!resolved) continue;
    const settings = await applyPreferences(db, l.id, resolved, { overwrite: registryFromFile });
    if (settings.siteEdits?.preferences?.length) console.log(`  kept the site's ${settings.siteEdits.preferences.join(", ")} (--registry-from-file puts the file's back)`);
    console.log(`  preferences: protected ${settings.protectedPlayers?.map((p) => p.name).join(", ") || "none"}; hidden pickups ${settings.hiddenPickupPositions?.join(", ") || "none"}; ${settings.declinedTrades?.length ?? 0} declined / ${settings.pendingTrades?.length ?? 0} pending trades; injury overrides ${settings.injuryOverrides?.map((o) => `${o.name} out through wk${o.outThrough} (P(return) ${o.pReturn})`).join(", ") || "none"}`);
  }
} finally {
  await close();
}
