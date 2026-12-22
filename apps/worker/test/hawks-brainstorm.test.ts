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
import { type BrainstormSnapshot, BRAINSTORM_KIND, DIGEST_KIND, brainstormDigest, buildBrainstorm, dealThrough, franchiseKey, myPicksOf, saveBrainstorm, tradeReactions } from "../src/lib/hawks-brainstorm";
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
    dynasty: { model: "nba-dynasty-v1.4", currentSeason: 2027, window: { seasons: 5, decay: 0.9 }, values: rows.map(([name, v, age], i) => ({ id: `${teamId}${i}`, name, ...(age ? { age } : {}), later: v.slice(1), basis: "curve", note: "", flags: [] })), picks: dynastyPickTable(dynastyFit, 2027) },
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
  // Depth from the My Team page (Nov 5 2026): on a seven-man roster Kuzma started for us every season, so no capped
  // return (one first) was ever worth him.
  ["Gary Trent", [900, 900, 850, 800, 750], 28],
  ["Matisse Thybulle", [700, 750, 800, 850, 850], 29],
  ["Nikola Topic", [500, 800, 1000, 1100, 1200], 21],
  ["Zuby Ejiofor", [400, 600, 800, 900, 1000], 22],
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
    // A real rotation's depth (Nov 5 2026: a contender's picks are priced at the league's window, so on a six-man roster
    // a drafted rookie would start and no first would ever be worth a vet to them).
    ["Kevin Porter", [1100, 1000, 900, 800, 700], 26],
    ["Max Strus", [800, 750, 700, 650, 600], 30],
    ["Jaxson Hayes", [700, 650, 600, 550, 500], 26],
    ["Simone Fontecchio", [650, 600, 550, 500, 450], 30],
  ],
  // Later picks too, as a real team owns seven drafts out (Nov 5 2026: with nba-dynasty-v1.2's pick values a near first
  // costs a rebuilder more than an old vet is worth, so the deals move to 2029-30 firsts and seconds, as on the real map).
  [2027, 2028, 2029, 2030].flatMap((year) => [1, 2].map((round) => ({ year, round, from: "MIA", fromTeamId: "mia" }))) as HawksTeamValues["picks"],
);
const map = [
  { teamId: "atl", timeline: "rebuilder" },
  { teamId: "mia", timeline: "rebuilder" },
] as unknown as LeagueTeamView[];
const myBook: SalaryBook = { team: "Atlanta Hawks", payroll: myTeam.payroll!, contracts: myTeam.units.flatMap((u) => u.contracts.map((c) => ({ name: c.name, salary: c.salary, unit: c.unit }))), mainRoster: 13 };
const bookFor = (teamId: string) => (teamId === "mia" ? partnerBook(heat, rostersPage.teams.find((t) => t.name === "Miami Heat")!) : undefined);

function build(reactions: Parameters<typeof buildBrainstorm>[0]["reactions"] = [], talk?: Parameters<typeof buildBrainstorm>[0]["talk"]): BrainstormSnapshot {
  return buildBrainstorm({ now, date: "2026-10-30", ruleset, rules, values: [hawks, heat], myTeamId: "atl", map, assets: (v) => teamAssets(v, 5), capRead: { payload: { page: myTeam } }, rostersPage, myBook, bookFor, decay: 0.9, gamesLeft: 72, reactions, ...(talk ? { talk } : {}) })!;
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
    // The contracts ending this season, Cam Thomas, and the four Kyle put on the trade block on Nov 30 2026 (front-office.json).
    expect(snap.notes[0]).toMatch(/^8 to sell \(/);
    for (const name of ["Kyle Kuzma", "Jordan Poole", "Cameron Thomas", "Grant Williams", "Matisse Thybulle", "Isaiah Jackson", "Gary Trent", "Precious Achiuwa"]) expect(snap.notes[0]).toContain(name);
    expect(snap.notes[0]).not.toMatch(/to sell \([^)]*Darryn Peterson/);
    expect(snap.ideas.flatMap((i) => i.versions.flatMap((v) => v.giveNames))).not.toContain("Darryn Peterson");
    expect(snap.ideas.length).toBeGreaterThan(0);
    for (const i of snap.ideas) {
      expect(i.teamName).toBe("Miami Heat");
      for (const v of i.versions) expect(v.salary.verdict).not.toBe("unchecked");
    }
    expect(snap.rules).toMatchObject({ weights: [0.5, 0.7, 0.9, 1, 1], untouchable: ["Darryn Peterson", "Zuby Ejiofor"], perGroup: 3 });
    expect(snap.salaries).toMatch(/My Team and the League Index \(5 teams\)/);
    // Miami as a rebuilder (Nov 5 2026): with a contender's picks at the league's window and one first at most, the
    // vets' buyers are rebuilders, as on the real data; their sells carry no "contender" tag, and ask one first at most.
    const sells = snap.ideas.filter((i) => i.kind === "sell");
    expect(sells.length).toBeGreaterThan(0);
    expect(sells.every((i) => !i.tags.includes("contender"))).toBe(true);
    for (const i of sells) expect(i.versions.find((v) => v.label === "expected")!.getNames.filter((n) => / 1st /.test(n)).length).toBeLessThanOrEqual(1);
  });

  it("the buyer screen (build D): every sell with Miami's row, its needs from the map, positions from Fantrax, deal ends from the cap tables", () => {
    const needy = [{ teamId: "atl", timeline: "rebuilder", needs: [] }, { teamId: "mia", timeline: "rebuilder", needs: ["F", "C"] }] as unknown as LeagueTeamView[];
    // Vucevic's deal ends this season by the cap tables (`salaryLookup`'s `through`); the Rosters page has no years.
    const snap = buildBrainstorm({ now, date: "2026-10-30", ruleset, rules, values: [hawks, heat], myTeamId: "atl", map: needy, assets: (v) => teamAssets(v, 5), capRead: { payload: { page: myTeam } }, rostersPage, myBook, bookFor, decay: 0.9, gamesLeft: 72, reactions: [], through: (id) => (id === "mia1" ? "2026-27" : id === "mia3" ? "2027-28" : undefined) })!;
    const b = snap.buyers!;
    expect(b.screens.map((x) => x.focus.name).sort()).toEqual(["Cameron Thomas", "Gary Trent", "Grant Williams", "Isaiah Jackson", "Jordan Poole", "Kyle Kuzma", "Matisse Thybulle", "Precious Achiuwa"]);
    expect(b.teams).toHaveLength(1);
    expect(b.teams[0]).toMatchObject({ teamId: "mia", name: "Miami Heat", timeline: "rebuilder", needs: ["F", "C"] });
    expect(b.teams[0]!.picks.map((p) => p.name)).toContain("2027 1st (MIA)");
    const kuz = b.screens.find((x) => x.focus.name === "Kyle Kuzma")!;
    expect(kuz.focus).toMatchObject({ through: "2026-27", positions: ["F"] });
    expect(kuz.rows).toHaveLength(1);
    const r = kuz.rows[0]!;
    expect(r.fits).toEqual(["F"]);
    // The real CBA check on the real payrolls: a take-back passes alone, expiring first.
    for (const t of r.takeBack) expect(["legal", "unclear"]).toContain(t.verdict);
    expect(r.takeBack[0]).toEqual({ id: "mia1", name: "Nikola Vucevic", salary: 34_500_000, through: "2026-27", expiring: true, verdict: "legal" });
    expect(r.takeBack.slice(1).every((t) => !t.expiring)).toBe(true);
    expect(r.deal).toBe("expected");
    expect(r.version!.salary.verdict).not.toBe("unchecked");
    expect(r.firsts).toBe(r.version!.getNames.filter((n) => / 1st /.test(n)).length);
  });

  it("an empty FODS pick list falls back to Fantrax's picks: never 'the Hawks own no picks' (audit BUG-174)", () => {
    const fantrax = [{ year: 2027, round: 1 as const, from: "ATL" }];
    // FODS lists them: FODS's (the Stepien lock is FODS's).
    expect(myPicksOf(myTeam.picks, fantrax)).toBe(myTeam.picks);
    // FODS listed none (its My Team of Nov 22 2026): Fantrax's, never an empty list.
    expect(myPicksOf([], fantrax)).toBe(fantrax);
    expect(myPicksOf(undefined, fantrax)).toBe(fantrax);
    expect(myPicksOf([], undefined)).toEqual([]);
    // The build takes the same path: an empty FODS list still builds, with Fantrax's picks.
    const values = [{ ...hawks, picks: myTeam.picks.map((p) => ({ year: p.year, round: p.round, from: p.from })) as HawksTeamValues["picks"] }, heat];
    const run = (picks: typeof myTeam.picks) => buildBrainstorm({ now, date: "2026-10-30", ruleset, rules, values, myTeamId: "atl", map, assets: (v) => teamAssets(v, 5), capRead: { payload: { page: { ...myTeam, picks } } }, rostersPage, myBook, bookFor, decay: 0.9, gamesLeft: 72, reactions: [] })!;
    expect(run([]).ideas).toEqual(run(myTeam.picks).ideas);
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

  it("'not now' hides an idea for 14 nightly runs: the run's Pacific day counts, not the snapshot's Eastern one (audit BUG-125)", () => {
    const idea = build().ideas[0]!;
    // Kyle reacts on Oct 31 to the page of that day (the snapshot dated 2026-10-31).
    const reaction = { key: idea.key, kind: idea.kind, teamId: idea.teamId, teamName: idea.teamName, focus: idea.focus.name, reason: "not-now" as const, date: "2026-10-31" };
    const run = (at: string, easternDate: string) =>
      buildBrainstorm({ now: new Date(at), date: easternDate, ruleset, rules, values: [hawks, heat], myTeamId: "atl", map, assets: (v) => teamAssets(v, 5), capRead: { payload: { page: myTeam } }, rostersPage, myBook, bookFor, decay: 0.9, gamesLeft: 72, reactions: [reaction] })!;
    // The nightly run of Nov 13, 10:40 PM PT: already Nov 14 in the East, which used to bring the idea back a day early.
    const night13 = run("2026-11-14T06:40:00Z", "2026-11-14");
    expect(night13.ideas.some((i) => i.key === idea.key)).toBe(false);
    expect(night13.snoozed).toEqual([{ key: idea.key, until: "2026-11-14" }]);
    // The run of Nov 14, 10:40 PM PT: 14 days are over, the idea is back.
    expect(run("2026-11-15T06:40:00Z", "2026-11-15").ideas.some((i) => i.key === idea.key)).toBe(true);
  });

  it("finds a team's FODS payroll by franchise: 'LA Clippers' on one site is 'Los Angeles Clippers' on the other (audit BUG-130)", () => {
    expect(franchiseKey("LA Clippers")).toBe(franchiseKey("Los Angeles Clippers"));
    // Miami under the Clippers' two spellings: Fantrax's team name one way, FODS's block the other.
    const clippers = { ...heat, teamName: "LA Clippers" } as HawksTeamValues;
    const block = rostersPage.teams.find((t) => t.name === "Miami Heat")!;
    const page = { ...rostersPage, teams: rostersPage.teams.map((t) => (t === block ? { ...t, name: "Los Angeles Clippers", payroll: 231_000_000 } : t)) };
    const snap = buildBrainstorm({ now, date: "2026-10-30", ruleset, rules, values: [hawks, clippers], myTeamId: "atl", map, assets: (v) => teamAssets(v, 5), capRead: { payload: { page: myTeam } }, rostersPage: page, myBook, bookFor: () => partnerBook(clippers, block), decay: 0.9, gamesLeft: 72, reactions: [] })!;
    // Over apron 2 by that payroll: the tag only a found payroll can give.
    expect(snap.ideas.length).toBeGreaterThan(0);
    expect(snap.ideas.every((i) => i.tags.includes("apron-2"))).toBe(true);
    // The same build with the two names spelled alike gives the same tags (the control).
    const same = buildBrainstorm({ now, date: "2026-10-30", ruleset, rules, values: [hawks, clippers], myTeamId: "atl", map, assets: (v) => teamAssets(v, 5), capRead: { payload: { page: myTeam } }, rostersPage: { ...page, teams: page.teams.map((t) => (t.name === "Los Angeles Clippers" ? { ...t, name: "LA Clippers" } : t)) }, myBook, bookFor: () => partnerBook(clippers, block), decay: 0.9, gamesLeft: 72, reactions: [] })!;
    expect(same.ideas.map((i) => i.tags)).toEqual(snap.ideas.map((i) => i.tags));
  });

  it("sends the Monday digest once, from 9 AM PT, from a fresh brainstorm, the top ideas per tag", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const pushes: Array<{ title: string; body: string; path: string }> = [];
    const notify = async (p: { title: string; body: string; path: string }) => void pushes.push(p);
    const monday9 = new Date("2026-11-02T17:05:00Z"); // 9:05 AM PST
    expect(await brainstormDigest(db, { now: monday9, rules, notify })).toEqual({ sent: false, reason: "no brainstorm in the last two days" });
    // Miami open to every offer on Slack: its ideas carry the trade-block tag the digest groups by (a rebuilder's sells
    // carry no other tag since Nov 5 2026).
    const talk = { teams: [{ teamId: "mia", shopping: [], openToAll: true }] } as unknown as Parameters<typeof buildBrainstorm>[0]["talk"];
    await saveBrainstorm(db, { ...build([], talk), date: "2026-11-01" }, new Date("2026-11-02T07:40:00Z"));
    expect((await brainstormDigest(db, { now: new Date("2026-11-02T16:30:00Z"), rules, notify })).reason).toBe("not the digest's day and hour");
    expect((await brainstormDigest(db, { now: new Date("2026-11-01T17:05:00Z"), rules, notify })).reason).toBe("not the digest's day and hour");
    expect(await brainstormDigest(db, { now: monday9, rules, notify })).toEqual({ sent: true });
    expect(await brainstormDigest(db, { now: new Date("2026-11-02T23:00:00Z"), rules, notify })).toEqual({ sent: false, reason: "already sent today" });
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.title).toBe("Hawks: this week's trade ideas");
    expect(pushes[0]!.body).toMatch(/On the trade block:\n· Miami Heat: /);
    expect(pushes[0]!.body).toMatch(/Our vets for picks:\n· Miami Heat: /);
    expect(pushes[0]!.path).toBe("/l/hawks/brainstorm");
    const kinds = (await db.select().from(snapshots).where(eq(snapshots.leagueId, "hawks"))).map((s) => s.kind).sort();
    expect(kinds).toEqual([BRAINSTORM_KIND, DIGEST_KIND]);
    await close();
  });
});
