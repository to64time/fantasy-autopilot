/**
 * Kyle's real FODS pages of Tue Oct 20 2026 (sanitized: styles stripped, the user id blanked, non-lineup
 * scripts emptied). These pin what the parsers rely on; if FODS changes its page, these fail first.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import {
  buildLineupBody,
  eligibleForSlot,
  HAWKS_TEAM_ID,
  lineupFromPage,
  parseLineupPage,
  parseTonightGames,
  snapshotFromPage,
  teamsPlaying,
} from "../src";

const root = join(import.meta.dirname, "..", "..", "..", "..");
const html = readFileSync(join(root, "fixtures/hawks/fods/lineup-2026-10-20.html"), "utf8");
const tonight = readFileSync(join(root, "fixtures/hawks/fods/tonight-games-2026-10-20.json"), "utf8");
const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));

describe("the real Lineup page of Oct 20 2026", () => {
  const page = parseLineupPage(html);

  it("names the team, the day and the caps", () => {
    expect(page.teamId).toBe(HAWKS_TEAM_ID);
    expect(page.date).toBe("2026-10-20");
    expect(page.teamName).toBe("Atlanta Hawks");
    expect(page.slotCaps).toEqual({ G: 2, F: 2, C: 1, FLX: 1, BENCH: 9, IR: -1, MINORS: 10 });
  });

  it("reads all 17 rostered players with their slots, positions and flags", () => {
    expect(page.roster).toHaveLength(17);
    const by = new Map(page.roster.map((p) => [p.name, p]));
    expect(by.get("Jordan Poole")).toMatchObject({ id: "3f2422fb-deb2-4cd9-aebf-a37d5740c385", position: "G", slot: "FLX", locked: false, onIl: false });
    expect(by.get("Bogdan Bogdanovic")).toMatchObject({ position: "G,F", slot: "F" });
    expect(by.get("Precious Achiuwa")).toMatchObject({ position: "F,C", slot: "BENCH" });
    expect(by.get("Narcisse Ngoy")).toMatchObject({ position: "C", slot: "MINORS" });
    const slots = page.roster.reduce<Record<string, number>>((m, p) => ({ ...m, [p.slot]: (m[p.slot] ?? 0) + 1 }), {});
    expect(slots).toEqual({ G: 2, F: 2, C: 1, FLX: 1, BENCH: 7, MINORS: 4 });
    expect(page.roster.every((p) => /^[0-9a-f-]{36}$/.test(p.id))).toBe(true);
  });

  it("carries no session material", () => {
    expect(html).not.toMatch(/9e32dfd4/);
    expect(html).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  });

  it("is a legal lineup under the Hawks ruleset, with the G-League unit set aside", () => {
    const snap = snapshotFromPage({ leagueId: "hawks", season: 2027, page, ruleset });
    expect(snap.ok).toBe(true);
    expect(snap.violations).toEqual([]);
    expect(snap.players).toHaveLength(13);
    expect(snap.minors.map((p) => p.name).sort()).toEqual(["Malique Lewis", "Narcisse Ngoy", "Noa Essengue", "Vsevolod Ishchenko"]);
    expect(snap.period).toEqual({ season: 2027, date: "2026-10-20" });
    expect(snap.lineup.filter((a) => a.slot === "BN")).toHaveLength(7);
  });

  it("builds the save body the page's own script would send", () => {
    const poole = "3f2422fb-deb2-4cd9-aebf-a37d5740c385";
    const thomas = "b47ebfac-2e2c-4721-a25e-965202486248";
    const body = buildLineupBody(page, [
      { slot: "BN", playerId: poole },
      { slot: "FLX", playerId: thomas },
    ]);
    expect(body.team_id).toBe(HAWKS_TEAM_ID);
    expect(body.date).toBe("2026-10-20");
    expect(Object.keys(body.slots)).toHaveLength(17);
    expect(body.slots[poole]).toBe("BENCH");
    expect(body.slots[thomas]).toBe("FLX");
    expect(body.slots["586f57e9-96f6-4e47-8bd1-810e05981887"]).toBe("MINORS");
    expect(() => buildLineupBody(page, [{ slot: "BN", playerId: "nobody" }])).toThrow(/not on the page/);
  });

  it("eligibility follows the page's position tokens", () => {
    expect(eligibleForSlot("G,F", "G")).toBe(true);
    expect(eligibleForSlot("G,F", "F")).toBe(true);
    expect(eligibleForSlot("G,F", "C")).toBe(false);
    expect(eligibleForSlot("F,C", "C")).toBe(true);
    expect(eligibleForSlot("PG/SG", "G")).toBe(true);
    expect(eligibleForSlot("C", "FLX")).toBe(true);
    expect(lineupFromPage(page).some((a) => a.playerId === "586f57e9-96f6-4e47-8bd1-810e05981887")).toBe(false);
  });
});

describe("the tonight-games feed of Oct 20 2026", () => {
  it("lists the games and my players in them", () => {
    const t = parseTonightGames(tonight);
    expect(t.games).toHaveLength(3);
    expect(t.games[2]).toMatchObject({ matchup: "OKC @ SAS", status: "scheduled", tipoff: "2026-10-21T01:30:00Z", yourPlayers: ["Nikola Topic"] });
    expect(t.games[0]!.yourPlayers).toEqual([]);
    const playing = teamsPlaying(t);
    expect([...playing.keys()].sort()).toEqual(["BOS", "DET", "NYK", "OKC", "PHI", "SAS"]);
    expect(playing.get("SAS")!.toISOString()).toBe("2026-10-21T01:30:00.000Z");
  });
});
