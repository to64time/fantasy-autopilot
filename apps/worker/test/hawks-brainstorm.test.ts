/**
 * The trade brainstorm in the worker (Kyle, Oct 31 2026; docs/TRADE-BRAINSTORM.md) on Kyle's real FODS pages (My
 * Team, Oct 20; the Southeast Division's League Index cards, Oct 30) with made-up values: who is sold (the contracts
 * ending this season by FODS's years, Cam Thomas by name, never Peterson), my picks from FODS with the dynasty table,
 * the salary check on real payrolls; the Monday digest, once; Kyle's reactions stored and read back.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type PickLedgerPage, parseMyTeamPage, parsePickLedgerPage, parseRostersPage } from "@fa/connector-fods";
import { leagues, recordTradeReaction, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { DynastyFit } from "@fa/models";
import { type LeagueTeamView, type SalaryBook, dynastyPickTable } from "@fa/planner";
import { saveSnapshot } from "@fa/ingest";
import { requireRuleset } from "@fa/rules";
import { eq } from "drizzle-orm";
import type { HawksTeamValues } from "../src/lib/hawks";
import { type BrainstormSnapshot, type BuildContext, BRAINSTORM_KIND, DIGEST_KIND, PICK_LEDGER_KIND, brainstormDigest, brainstormInput, buildBrainstorm, dealThrough, franchiseKey, freshSalaryRead, latestPickLedger, ledgerFlags, myPicksOf, saveBrainstorm, staleSalaryNote, tradeReactions } from "../src/lib/hawks-brainstorm";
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
  it("says why the salaries went unchecked when a FODS read is too old (audit D-17)", () => {
    const at = new Date("2026-12-04T08:00:00Z");
    const myTeamRead = { fetchedAt: new Date("2026-12-01T07:39:00Z") };
    expect(freshSalaryRead(myTeamRead, new Date("2026-12-04T07:39:00Z"))).toBe(myTeamRead);
    expect(freshSalaryRead(myTeamRead, at)).toBeUndefined();
    expect(freshSalaryRead(undefined, at)).toBeUndefined();
    const note = staleSalaryNote({ "My Team": myTeamRead, "Rosters page": { fetchedAt: new Date("2026-12-03T07:40:00Z") } }, at);
    expect(note).toBe("salaries unchecked: FODS's My Team read 2026-12-01 is over 72 hours old, so no idea is pitched on it");
    expect(staleSalaryNote({ "My Team": { fetchedAt: new Date("2026-12-03T07:40:00Z") }, "Rosters page": undefined }, at)).toBeUndefined();
    const snap = buildBrainstorm({ now, date: "2026-10-30", ruleset, rules, values: [hawks, heat], myTeamId: "atl", map, assets: (v) => teamAssets(v, 5), bookFor: () => undefined, salariesStale: note!, decay: 0.9, gamesLeft: 72, reactions: [] })!;
    expect(snap.salaries).toBe(note);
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

describe("protected picks and swaps in the ideas (Kyle, Dec 21 2026)", () => {
  /** A first round peaked at `peak`. */
  const dist = (peak: number) => {
    const d = Array.from({ length: 30 }, (_, k) => Math.exp(-((k + 1 - peak) ** 2) / 18));
    const t = d.reduce((a, b) => a + b, 0);
    return d.map((x) => x / t);
  };
  // Tonight's odds: the Hawks likely 2nd, Miami likely 18th.
  const finish = { odds: [{ teamId: "atl", firstDist: dist(2), secondDist: dist(2) }, { teamId: "mia", firstDist: dist(18), secondDist: dist(18) }] } as unknown as NonNullable<BuildContext["pickTerms"]>["finish"];
  const row = (year: number, round: 1 | 2, from: string, extra: Partial<PickLedgerPage["picks"][number]> = {}): PickLedgerPage["picks"][number] => ({ year, round, from, owner: "Miami Heat", acquired: false, tradeable: true, stepien: false, swap: false, protected: false, frozen: false, tags: ["✓ TRADEABLE"], terms: "Unencumbered", parsed: [{ kind: "none" }], ...extra });
  // Miami's 2028 1st is in a swap stream on FODS (as real ones are, Dec 21 2026).
  const ledger: PickLedgerPage = { picks: [row(2028, 1, "MIA", { swap: true, tags: ["⇄ SWAP STREAM"], terms: "Swap: LAL receives most favorable of MIA/LAL.", parsed: [{ kind: "swap", receiver: "LAL", gets: "better", picks: ["MIA", "LAL"], text: "" }] }), row(2027, 1, "MIA")], events: [] };
  const ctx = (pickTerms?: BuildContext["pickTerms"]): BuildContext => ({ now, date: "2026-10-30", ruleset, rules, values: [hawks, heat], myTeamId: "atl", map, assets: (v) => teamAssets(v, 5), capRead: { payload: { page: myTeam } }, rostersPage, myBook, bookFor, decay: 0.9, gamesLeft: 72, reactions: [], ...(pickTerms ? { pickTerms } : {}) });
  const termsOf = (c: BuildContext) => brainstormInput(c)!.teams[0]!.pickTerms?.map((a) => a.name) ?? [];
  const allNames = (b: BrainstormSnapshot) => b.ideas.flatMap((i) => i.versions.flatMap((v) => [...v.giveNames, ...v.getNames]));

  it("no ledger read, no terms: tonight's ideas exactly as before", () => {
    expect(buildBrainstorm(ctx({ fit: dynastyFit, finish }))!.ideas).toEqual(build().ideas);
  });

  it("Miami's terms on the fit and the odds: its protected 2029 1st backed by 2nds (the 2030 1st would break the Stepien rule), swaps against our weakest 1st, nothing on its swapped 2028 1st", () => {
    const names = termsOf(ctx({ fit: dynastyFit, finish, ledger }));
    expect(names).toContain("2029 1st (MIA) top-5 protected, else 2029 2nd (MIA) + 2030 2nd (MIA)");
    expect(names.some((n) => /^20\d\d 1st swap \(better of MIA and [A-Z]+\)$/.test(n))).toBe(true);
    expect(names.some((n) => n.includes("2028"))).toBe(false);
    // Likely 18th: a protection on its 2027 1st would change nothing.
    expect(names.some((n) => n.startsWith("2027 1st (MIA) top-5"))).toBe(false);
    // Without tonight's odds, nothing on this draft or the next (they would be valued as even picks).
    expect(termsOf(ctx({ fit: dynastyFit, ledger })).every((n) => !/^(2027|2028) /.test(n))).toBe(true);
  });

  it("a pick FODS shows in a swap is never offered plain; expiring vets bring back no protected 1st; a far 1st counted plain beats its protected form; salaries checked", () => {
    const b = buildBrainstorm(ctx({ fit: dynastyFit, finish, ledger }))!;
    expect(allNames(b)).not.toContain("2028 1st (MIA)");
    for (const i of b.ideas.filter((x) => ["Kyle Kuzma", "Jordan Poole", "Grant Williams"].includes(x.focus.name))) for (const v of i.versions) expect(v.getNames.some((n) => n.includes("protected"))).toBe(false);
    // Since far-off picks count (Kyle's card, Dec 22 2026: no longer cut off at the window), Miami's plain 2029 1st is
    // worth more to us than its protected forms and Miami can still afford it: Achiuwa's idea takes it plain (on Dec 21
    // it took the top-5 protected one). Wherever a protected 1st does show, its salaries are checked.
    const achiuwa = b.ideas.find((i) => i.focus.name === "Precious Achiuwa")!;
    expect(achiuwa.versions.find((v) => v.label === "expected")!.getNames).toContain("2029 1st (MIA)");
    const prot = b.ideas.flatMap((i) => i.versions).filter((v) => v.getNames.some((n) => n.includes("protected")));
    for (const v of prot) expect(v.salary.verdict).not.toBe("unchecked");
  });

  it("reads FODS's ledger by pick: encumbered, Stepien-locked, the lottery's limits", () => {
    const page = parsePickLedgerPage(readFileSync(root + "fixtures/hawks/fods/pick-ledger-2026-12-21-rebuilt.html", "utf8"));
    const f = ledgerFlags(page);
    expect(f.get("2029|1|POR")).toMatchObject({ encumbered: true });
    expect(f.get("2030|1|POR")).toMatchObject({ encumbered: true });
    expect(f.get("2027|1|NYK")).toMatchObject({ encumbered: true });
    // Boston's 2027 1st (Utah's now) can never be #1 or top 5; Houston's (Golden State's) never top 5.
    expect(f.get("2027|1|BOS")).toMatchObject({ encumbered: false, limit: { noFirst: true, noTop: 5 } });
    expect(f.get("2027|1|HOU")).toMatchObject({ encumbered: false, limit: { noFirst: false, noTop: 5 } });
    expect(f.get("2027|1|ATL")).toMatchObject({ encumbered: false });
    expect([...f.values()].some((x) => x.stepienLocked)).toBe(true);
  });

  it("keeps a protected pick and its frozen backup encumbered in FODS's words since Dec 22 2026, and in words not known yet", () => {
    const html = readFileSync(root + "fixtures/hawks/fods/pick-ledger-2026-12-24.html", "utf8");
    for (const h of [html, html.replace("Protected (from POR to NOP): 2029 top-3 protected, then 2030 unprotected.", "Shielded for picks 1 to 3.")]) {
      const f = ledgerFlags(parsePickLedgerPage(h));
      expect(f.get("2029|1|POR")).toMatchObject({ encumbered: true });
      expect(f.get("2030|1|POR")).toMatchObject({ encumbered: true });
      expect(f.get("2028|1|ATL")).toMatchObject({ encumbered: false });
    }
  });

  it("uses the newest ledger with a page, only while it is fresh (72 hours)", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    const at = new Date("2026-12-22T06:45:00Z");
    await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: PICK_LEDGER_KIND, periodKey: "2026-12-22", fetchedAt: at, payload: { page: ledger } });
    // A newer read that did not check out never hides the last good one.
    await saveSnapshot(db, { leagueId: "hawks", source: "fods", kind: PICK_LEDGER_KIND, periodKey: "2026-12-23", fetchedAt: new Date("2026-12-23T06:45:00Z"), payload: { error: "no picks", html: "" } });
    expect((await latestPickLedger(db, new Date("2026-12-23T07:00:00Z")))?.picks).toHaveLength(2);
    expect(await latestPickLedger(db, new Date("2026-12-25T07:00:00Z"))).toBeUndefined();
    await close();
  });
});
