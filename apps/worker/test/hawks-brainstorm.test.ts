/**
 * The trade brainstorm in the worker (Kyle, Oct 31 2026; docs/TRADE-BRAINSTORM.md) on Kyle's real FODS pages (My
 * Team, Oct 20; the Southeast Division's League Index cards, Oct 30) with made-up values: who is sold (the contracts
 * ending this season by FODS's years, Cam Thomas by name, never Peterson), my picks from FODS with the dynasty table,
 * the salary check on real payrolls; the Monday digest, once; Kyle's reactions stored and read back.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseMyTeamPage, parseRostersPage } from "@fa/connector-fods";
import { leagues, recordTradeReaction, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { DynastyFit } from "@fa/models";
import { type LeagueTeamView, type SalaryBook, dynastyPickTable } from "@fa/planner";
import { requireRuleset } from "@fa/rules";
import { eq } from "drizzle-orm";
import type { HawksTeamValues } from "../src/lib/hawks";
import { type BrainstormSnapshot, BRAINSTORM_KIND, DIGEST_KIND, brainstormDigest, buildBrainstorm, dealThrough, saveBrainstorm, tradeReactions } from "../src/lib/hawks-brainstorm";
import { frontOfficeConfig } from "../src/lib/hawks-contracts";
import { partnerBook, teamAssets } from "../src/lib/hawks-league";

const root = new URL("../../../", import.meta.url).pathname;
const fx = (p: string) => readFileSync(root + p, "utf8");
const myTeam = parseMyTeamPage(fx("fixtures/hawks/fods/my-team-2026-10-20.html"));
const rostersPage = parseRostersPage(fx("fixtures/hawks/fods/rosters-2026-10-30-southeast.html"), ["Atlanta Hawks", "Charlotte Hornets", "Miami Heat", "Orlando Magic", "Washington Wizards"]);
const ruleset = requireRuleset(JSON.parse(fx("leagues/hawks/ruleset.v1.json")));
const dynastyFit = JSON.parse(fx("fixtures/models/nba-dynasty-v1.json")) as DynastyFit;
const rules = frontOfficeConfig().trades!;
const now = new Date("2026-10-31T06:00:00Z");

/** A team's values as the sweep makes them, for the names given: [this season's rest of season, four later seasons]. */
function team(teamId: string, teamName: string, rows: Array<[string, number[], number?]>, picks: HawksTeamValues["picks"] = []): HawksTeamValues {
  return {
    teamId,
    teamName,
    date: "2026-10-30",
    model: "nba-daily-v1.4",
    ros: rows.map(([name, v], i) => ({ id: `${teamId}${i}`, name, ros: v[0]!, perGame: v[0]! / 70, pPlay: 1, gamesRemaining: 72, horizon: 0, horizonGames: 3, note: "" })),
    players: rows.map(([name], i) => ({ id: `${teamId}${i}`, name, positions: ["F"], status: "active" as const })),
    unmatched: [],
    dynasty: { model: "nba-dynasty-v1.1", currentSeason: 2027, window: { seasons: 5, decay: 0.9 }, values: rows.map(([name, v, age], i) => ({ id: `${teamId}${i}`, name, ...(age ? { age } : {}), later: v.slice(1), basis: "curve", note: "", flags: [] })), picks: dynastyPickTable(dynastyFit, 2027) },
    picks,
  } as unknown as HawksTeamValues;
}

const hawks = team("atl", "Atlanta Hawks", [
  ["Kyle Kuzma", [1250, 970, 770, 620, 470], 31],
  ["Jordan Poole", [700, 650, 600, 550, 500], 28],
  ["Darryn Peterson", [1280, 1520, 1670, 1640, 1520], 20],
  ["Cameron Thomas", [0, 600, 550, 500, 450], 25],
  ["Precious Achiuwa", [1600, 1160, 1050, 920, 790], 27],
  ["Isaiah Jackson", [900, 850, 800, 750, 700], 25],
  ["Grant Williams", [600, 500, 400, 300, 200], 28],
]);
const heat = team(
  "mia",
  "Miami Heat",
  [
    ["LaMelo Ball", [1700, 1650, 1600, 1500, 1400], 26],
    ["Nikola Vucevic", [500, 300, 100, 0, 0], 36],
    ["LeBron James", [1300, 600, 0, 0, 0], 42],
    ["Kristaps Porzingis", [900, 600, 400, 200, 0], 31],
    ["Nikola Jovic", [700, 800, 900, 950, 950], 23],
    ["Julian Champagnie", [600, 600, 600, 550, 500], 25],
  ],
  [{ year: 2027, round: 1, from: "MIA", fromTeamId: "mia" }, { year: 2028, round: 1, from: "MIA", fromTeamId: "mia" }, { year: 2027, round: 2, from: "MIA", fromTeamId: "mia" }] as HawksTeamValues["picks"],
);
const map = [
  { teamId: "atl", timeline: "rebuilder" },
  { teamId: "mia", timeline: "contender" },
] as unknown as LeagueTeamView[];
const myBook: SalaryBook = { team: "Atlanta Hawks", payroll: myTeam.payroll!, contracts: myTeam.units.flatMap((u) => u.contracts.map((c) => ({ name: c.name, salary: c.salary, unit: c.unit }))), mainRoster: 13 };
const bookFor = (teamId: string) => (teamId === "mia" ? partnerBook(heat, rostersPage.teams.find((t) => t.name === "Miami Heat")!) : undefined);

function build(reactions: Parameters<typeof buildBrainstorm>[0]["reactions"] = []): BrainstormSnapshot {
  return buildBrainstorm({ now, date: "2026-10-30", ruleset, rules, values: [hawks, heat], myTeamId: "atl", map, assets: (v) => teamAssets(v, 5), capRead: { payload: { page: myTeam } }, rostersPage, myBook, bookFor, decay: 0.9, gamesLeft: 72, reactions })!;
}

describe("the brainstorm in the worker", () => {
  it("reads each deal's end from FODS's years: options in, cap holds and qualifying-offer years out", () => {
    const through = (name: string) => dealThrough(myTeam.units.flatMap((u) => u.contracts).find((c) => c.name === name)!);
    expect(through("Kyle Kuzma")).toBe("2026-27");
    expect(through("Jordan Poole")).toBe("2026-27");
    expect(through("Cameron Thomas")).toBe("2028-29");
    expect(through("Darryn Peterson")).toBe("2029-30");
    expect(through("Matisse Thybulle")).toBe("2029-30");
  });

  it("sells the expiring vets and Cam Thomas, never Peterson; my picks from FODS with the dynasty table; real payrolls in the check", () => {
    const snap = build();
    expect(snap.notes[0]).toMatch(/to sell \(Kyle Kuzma, Jordan Poole, Cameron Thomas, Grant Williams\)/);
    expect(snap.ideas.flatMap((i) => i.versions.flatMap((v) => v.giveNames))).not.toContain("Darryn Peterson");
    expect(snap.ideas.length).toBeGreaterThan(0);
    for (const i of snap.ideas) {
      expect(i.teamName).toBe("Miami Heat");
      for (const v of i.versions) expect(v.salary.verdict).not.toBe("unchecked");
    }
    expect(snap.rules).toMatchObject({ weights: [0.5, 0.7, 0.9, 1, 1], untouchable: ["Darryn Peterson"], perGroup: 3 });
    expect(snap.salaries).toMatch(/My Team and the League Index \(5 teams\)/);
    // A contender over the tax: the sell ideas carry the tag
    expect(snap.ideas.filter((i) => i.kind === "sell").every((i) => i.tags.includes("contender"))).toBe(true);
  });

  it("stores Kyle's reactions on the league and the next build follows them", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const first = build();
    const idea = first.ideas[0]!;
    const r = { key: idea.key, kind: idea.kind, teamId: idea.teamId, teamName: idea.teamName, focus: idea.focus.name, reason: "not-now" as const, date: "2026-10-30" };
    expect(await recordTradeReaction(db, "hawks", r, "kyle:site", now)).toEqual({ created: true });
    expect(await recordTradeReaction(db, "hawks", r, "kyle:site", now)).toEqual({ created: false });
    await expect(recordTradeReaction(db, "hawks", { ...r, reason: "wrong-player" }, "kyle:site", now)).rejects.toThrow(/names the player/);
    const stored = await tradeReactions(db);
    expect(stored).toMatchObject([{ key: idea.key, reason: "not-now", by: "kyle:site" }]);
    const after = build(stored);
    expect(after.ideas.some((i) => i.key === idea.key)).toBe(false);
    expect(after.snoozed).toEqual([{ key: idea.key, until: "2026-11-13" }]);
    await close();
  });

  it("sends the Monday digest once, from 9 AM PT, from a fresh brainstorm, the top ideas per tag", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const pushes: Array<{ title: string; body: string; path: string }> = [];
    const notify = async (p: { title: string; body: string; path: string }) => void pushes.push(p);
    const monday9 = new Date("2026-11-02T17:05:00Z"); // 9:05 AM PST
    expect(await brainstormDigest(db, { now: monday9, rules, notify })).toEqual({ sent: false, reason: "no brainstorm in the last two days" });
    await saveBrainstorm(db, { ...build(), date: "2026-11-01" }, new Date("2026-11-02T07:40:00Z"));
    expect((await brainstormDigest(db, { now: new Date("2026-11-02T16:30:00Z"), rules, notify })).reason).toBe("not the digest's day and hour");
    expect((await brainstormDigest(db, { now: new Date("2026-11-01T17:05:00Z"), rules, notify })).reason).toBe("not the digest's day and hour");
    expect(await brainstormDigest(db, { now: monday9, rules, notify })).toEqual({ sent: true });
    expect(await brainstormDigest(db, { now: new Date("2026-11-02T23:00:00Z"), rules, notify })).toEqual({ sent: false, reason: "already sent today" });
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.title).toBe("Hawks: this week's trade ideas");
    expect(pushes[0]!.body).toMatch(/Contenders for our vets:\n· Miami Heat: /);
    expect(pushes[0]!.path).toBe("/l/hawks/brainstorm");
    const kinds = (await db.select().from(snapshots).where(eq(snapshots.leagueId, "hawks"))).map((s) => s.kind).sort();
    expect(kinds).toEqual([BRAINSTORM_KIND, DIGEST_KIND]);
    await close();
  });
});
