import { readFileSync } from "node:fs";
import { leagues } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { openMemoryDb } from "@fa/db/testing";
import { parseHawksCalendar } from "@fa/planner";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { dpeDates, dpeFlagPush, flagDpes, fodsSalaryOf, hawksDpeFlags, hawksDpeInForce, outForSeason } from "../src/lib/hawks-dpe";

const root = new URL("../../../", import.meta.url);
const ruleset = requireRuleset(JSON.parse(readFileSync(new URL("leagues/hawks/ruleset.v1.json", root), "utf8")));
const calendar = parseHawksCalendar(JSON.parse(readFileSync(new URL("leagues/hawks/calendar.json", root), "utf8")));
const now = new Date("2026-12-05T17:00:00Z");
const page = {
  units: [
    { unit: "ir", contracts: [{ id: "s", name: "Ben Simmons", tags: [], unit: "ir", salary: 5_390_700, years: [] }] },
    { unit: "active", contracts: [{ id: "p", name: "Jordan Poole", tags: [], unit: "active", salary: 30_235_957, years: [] }] },
  ],
} as never;

describe("the DPE flag (Kyle, Dec 5 2026: \"Flag + use once approved\")", () => {
  it("out for the season: ESPN's status, or a return after the regular season; never a G-League player", () => {
    const { seasonEnds, deadline } = dpeDates(calendar);
    expect(deadline).toBe("2027-01-15");
    expect(seasonEnds).toBe("2027-02-10");
    const out = outForSeason([
      { name: "Ben Simmons", injury: { fantasyStatus: "OUT", returnDate: "2027-10-01" } },
      { name: "Out For Season", injury: { fantasyStatus: "OFS" } },
      { name: "Back In January", injury: { fantasyStatus: "OUT", returnDate: "2027-01-20" } },
      { name: "Two-Way Guy", minors: true, injury: { fantasyStatus: "OFS" } },
      { name: "Healthy" },
    ], seasonEnds!);
    expect(out).toEqual([
      { name: "Ben Simmons", why: "ESPN expects him back Oct 1, 2027, after the regular season (Feb 10, 2027)" },
      { name: "Out For Season", why: "out for the season (ESPN)" },
    ]);
    expect(fodsSalaryOf(page, "Ben Simmons")).toBe(5_390_700);
    expect(fodsSalaryOf(page, "Nobody")).toBeUndefined();
  });

  it("the push says the amount, the one-player rule, the deadline, and that Kyle applies himself", () => {
    const p = dpeFlagPush({ name: "Ben Simmons", why: "out for the season (ESPN)", amount: 2_695_350, salary: 5_390_700, deadline: "2027-01-15" });
    expect(p.title).toBe("Hawks: Ben Simmons could bring a Disabled Player Exception");
    expect(p.body).toContain("he brings a DPE of $2.695M (half his $5.391M salary) (CBA Pg. 10)");
    expect(p.body).toContain("It expires at the trade deadline, Jan 15, 2027.");
    expect(p.body).toContain("Apply to Memphis yourself; nothing is posted or sent.");
    expect(p.path).toBe("/l/hawks/cap#dpe");
  });

  it("flags and pushes each player once a season, before the deadline only; Approved then reaches the checks", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: "fods-my-team", periodKey: "2026-12-05", fetchedAt: now, payload: { page } });
    const sent: string[] = [];
    const notify = async (p: { title: string }) => void sent.push(p.title);
    const players = [{ name: "Ben Simmons", injury: { fantasyStatus: "OUT" as const, returnDate: "2027-10-01" } }];
    expect(await hawksDpeFlags(db, { now, today: "2026-12-05", ruleset, players, notify, calendar })).toEqual({ flagged: ["Ben Simmons"] });
    expect(await hawksDpeFlags(db, { now, today: "2026-12-06", ruleset, players, notify, calendar })).toEqual({ flagged: [] });
    expect(sent).toEqual(["Hawks: Ben Simmons could bring a Disabled Player Exception"]);
    const [row] = await db.select().from(leagues);
    expect(row!.settings.dpes).toEqual([expect.objectContaining({ player: "Ben Simmons", season: "2026-27", status: "flagged", amount: 2_695_350, until: "2027-01-15", by: "system:hawks-daily" })]);
    // Flagged is not approved: the checks do not use it yet.
    expect(await hawksDpeInForce(db, { today: "2026-12-05", season: "2026-27", calendar })).toBeUndefined();
    await db.update(leagues).set({ settings: { dpes: [{ ...row!.settings.dpes![0]!, status: "approved" }] } });
    expect(await hawksDpeInForce(db, { today: "2026-12-05", season: "2026-27", calendar })).toEqual({ player: "Ben Simmons", amount: 2_695_350 });
    expect(await hawksDpeInForce(db, { today: "2027-01-16", season: "2026-27", calendar })).toBeUndefined();
    // After the deadline nothing new is flagged.
    expect(await flagDpes(db, { leagueId: "hawks", now, today: "2027-01-16", season: "2026-27", deadline: "2027-01-15", candidates: [{ name: "Late Injury", why: "out for the season (ESPN)" }], ruleset, notify })).toEqual({ flagged: [] });
    await close();
  });

  it("a push that fails stores no flag, so the next run tells him (audit R-16)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const candidates = [
      { name: "Ben Simmons", why: "out for the season (ESPN)" },
      { name: "Second Player", why: "out for the season (ESPN)" },
    ];
    const sent: string[] = [];
    let fail = true;
    const notify = async (p: { title: string }) => {
      if (fail && p.title.includes("Ben Simmons")) throw new Error("push down");
      sent.push(p.title);
    };
    const run = () => flagDpes(db, { leagueId: "hawks", now, today: "2026-12-05", season: "2026-27", deadline: "2027-01-15", candidates, ruleset, notify });
    await expect(run()).rejects.toThrow("push down");
    // The other player was still told and recorded; the failed one is not on record.
    let [row] = await db.select().from(leagues);
    expect((row!.settings.dpes ?? []).map((d) => d.player)).toEqual(["Second Player"]);
    fail = false;
    expect(await run()).toEqual({ flagged: ["Ben Simmons"] });
    expect(sent).toEqual(["Hawks: Second Player could bring a Disabled Player Exception", "Hawks: Ben Simmons could bring a Disabled Player Exception"]);
    [row] = await db.select().from(leagues);
    expect((row!.settings.dpes ?? []).map((d) => d.player).sort()).toEqual(["Ben Simmons", "Second Player"]);
    await close();
  });
});
