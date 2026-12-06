import { readFileSync } from "node:fs";
import { parseRosterInfo } from "@fa/connector-fantrax";
import { leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { describe, expect, it } from "vitest";
import { archiveFantraxRoster } from "../src/lib/hawks";
import { FALLBACK_MAX_AGE_MS, archivedOpponentIds, checkedOpponentIds, fallbackNote, fallbackOpponentRoster, rosterFromLeagueMap } from "../src/lib/hawks-opponent";

const root = new URL("../../../", import.meta.url).pathname;
const rosterData = JSON.parse(readFileSync(root + "fixtures/hawks/fantrax/team-roster-2026-10-21.json", "utf8")).responses[0].data;
const MINE = "ey8ec4urmo1jpsti";
const OPP = "z76sg6tsmo1jpsti"; // the fixture's periodOppnentTeamIds
const BOSTON = "n506h542mo1jpstj";
const now = new Date("2026-12-06T17:00:00Z");
const HOUR = 3_600_000;

/** The fixture's answer as if it were another team's (its own displayed team id). */
function answerFor(teamId: string, opponents?: string[]): Record<string, unknown> {
  const d = JSON.parse(JSON.stringify(rosterData));
  d.displayedSelections.displayedFantasyTeamId = teamId;
  if (opponents) d.periodOppnentTeamIds = opponents;
  return d;
}

async function db() {
  const m = await openMemoryDb();
  await m.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", platformTeamId: MINE });
  return m;
}

describe("the Hawks' opponent, checked, with a fallback when Fantrax ignores the teamId", () => {
  it("keeps the opponents only when the read is Kyle's team and each id is another team of the league", () => {
    const mine = parseRosterInfo(rosterData);
    expect(checkedOpponentIds(mine, MINE)).toEqual({ ids: [OPP], dropped: [] });
    // His own team, an id the league does not have, and a repeat are dropped.
    expect(checkedOpponentIds({ ...mine, opponentTeamIds: [MINE, "not-a-team", OPP, OPP] }, MINE)).toEqual({ ids: [OPP], dropped: [MINE, "not-a-team", OPP] });
    // A read that answered another team names that team's opponents: none are kept.
    const other = parseRosterInfo(answerFor(BOSTON));
    expect(checkedOpponentIds(other, MINE)).toEqual({ ids: [], dropped: [OPP], wrongTeam: BOSTON });
    // Without a registered team id the read's own team is trusted (as before).
    expect(checkedOpponentIds(other).ids).toEqual([OPP]);
  });

  it("falls back to the newest verified read of that team on record, never one that named another team", async () => {
    const { db: d, close } = await db();
    try {
      expect(await fallbackOpponentRoster(d, { teamId: OPP, now })).toBeUndefined();
      // An archived read of another team (Boston) is never taken for the opponent.
      await archiveFantraxRoster(d, { data: answerFor(BOSTON), date: "2026-12-05", now: new Date(now.getTime() - 2 * HOUR), teamId: BOSTON, read: "trade" });
      expect(await fallbackOpponentRoster(d, { teamId: OPP, now })).toBeUndefined();
      // A row filed under the opponent whose answer names someone else is refused too.
      await archiveFantraxRoster(d, { data: answerFor(BOSTON), date: "2026-12-05", now: new Date(now.getTime() - HOUR), teamId: OPP, read: "opponent" });
      expect(await fallbackOpponentRoster(d, { teamId: OPP, now })).toBeUndefined();
      // Yesterday's opponent read that named him: used, with when it was read.
      const at = new Date(now.getTime() - 20 * HOUR);
      await archiveFantraxRoster(d, { data: answerFor(OPP), date: "2026-12-05", now: at, teamId: OPP, read: "opponent" });
      const f = (await fallbackOpponentRoster(d, { teamId: OPP, now }))!;
      expect(f).toMatchObject({ source: "archive", readAt: at });
      expect(f.roster.teamId).toBe(OPP);
      expect(f.roster.players.length).toBeGreaterThan(10);
      // Too old: not used.
      expect(await fallbackOpponentRoster(d, { teamId: OPP, now: new Date(at.getTime() + FALLBACK_MAX_AGE_MS + HOUR) })).toBeUndefined();
    } finally {
      await close();
    }
  });

  it("uses the nightly league map when it is newer than any read on record", async () => {
    const { db: d, close } = await db();
    try {
      await archiveFantraxRoster(d, { data: answerFor(OPP), date: "2026-12-04", now: new Date(now.getTime() - 40 * HOUR), teamId: OPP, read: "opponent" });
      const sweptAt = new Date(now.getTime() - 10 * HOUR);
      const players = [
        { id: "a1", name: "Starter One", positions: ["G"], status: "active", nbaTeam: "BOS" },
        { id: "a2", name: "Two Way", positions: ["F"], status: "minors" },
      ];
      await saveSnapshot(d, { leagueId: "hawks", source: "fantrax", kind: "hawks-league", periodKey: "2026-12-05", fetchedAt: sweptAt, payload: { values: { [OPP]: { teamId: OPP, teamName: "The Opponent", players } } } });
      const f = (await fallbackOpponentRoster(d, { teamId: OPP, now }))!;
      expect(f).toMatchObject({ source: "league-map", readAt: sweptAt });
      expect(f.roster.teams[0]).toMatchObject({ id: OPP, name: "The Opponent" });
      expect(f.roster.players.map((p) => [p.scorerId, p.status, p.positions])).toEqual([["a1", "active", ["G"]], ["a2", "minors", ["F"]]]);
      expect(fallbackNote(f, "Fantrax's live read answered team x instead")).toBe("their roster from the nightly league map of Sat, Dec 5, 11:00 PM PST (Fantrax's live read answered team x instead)");
      expect(rosterFromLeagueMap(OPP, "x", []).players).toEqual([]);
    } finally {
      await close();
    }
  });

  it("names the opponents from Kyle's own read earlier in the matchup period when this run's answered another team", async () => {
    const { db: d, close } = await db();
    try {
      const dates = ["2026-12-05", "2026-12-06"];
      // A read outside the period, and one of another team, are not used.
      await archiveFantraxRoster(d, { data: answerFor(MINE, ["old-opp"]), date: "2026-12-04", now: new Date(now.getTime() - 30 * HOUR), teamId: MINE, read: "plan" });
      await archiveFantraxRoster(d, { data: answerFor(BOSTON), date: "2026-12-06", now: new Date(now.getTime() - HOUR), teamId: BOSTON, read: "plan" });
      expect(await archivedOpponentIds(d, { myTeamId: MINE, now, dates })).toBeUndefined();
      const at = new Date(now.getTime() - 6 * HOUR);
      await archiveFantraxRoster(d, { data: rosterData, date: "2026-12-05", now: at, teamId: MINE, read: "plan" });
      const found = (await archivedOpponentIds(d, { myTeamId: MINE, now, dates }))!;
      expect(found.ids).toEqual([OPP]);
      expect(found.readAt).toEqual(at);
      expect(found.roster.teamId).toBe(MINE);
    } finally {
      await close();
    }
  });
});
