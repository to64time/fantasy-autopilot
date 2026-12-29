/**
 * The Hawks' cap sheet and trade grade as the site shapes them from snapshots: the grade equals `pnpm hawks:trade` on
 * the same inputs, the salary check reads FODS's salaries by name (never guessed), and the read button records the
 * request and starts the worker's task with the stored token.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type FantraxRoster, parseRosterInfo } from "@fa/connector-fantrax";
import { type FodsRostersPage, parseMyTeamPage, parseRostersPage } from "@fa/connector-fods";
import { leagues, recentReadRequests, saveTaskToken } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { latestNbaDepth, latestNbaInjuries, type NbaPlayerGame, parseCsv, parseNbaDepthCharts, parseNbaInjuries, parseNbaPlayerBox, parseNbaRosters, parseNbaSchedule, parseParquet } from "@fa/ingest";
import type { NbaFit } from "@fa/models";
import { DEPTH_RANK_MINUTES, type NbaIdCrosswalk, type RosPlayerInput, gradeNbaDynastyTrade, gradeNbaTrade, nbaAppearances, nbaRestOfSeason, resolveNbaIds } from "@fa/planner";
import { requireRuleset } from "@fa/rules";
import { booksBySeason, capFacts, capView, contractFor, dynastyAssets, feeTableRows, franchiseKey, gradeHawksTrade, normName, pickKey, pickOwnerRanks } from "../lib/hawks-trade";
import { askRead } from "../lib/reads";

const root = new URL("../../../", import.meta.url).pathname;
const fx = (p: string) => readFileSync(root + p, "utf8");
const ruleset = requireRuleset(JSON.parse(fx("leagues/hawks/ruleset.v1.json")));
const fit = JSON.parse(fx("fixtures/models/nba-v1.json")) as NbaFit;
const crosswalk = JSON.parse(fx("leagues/hawks/espn-ids.json")) as NbaIdCrosswalk;
const mine = parseRosterInfo(JSON.parse(fx("fixtures/hawks/fantrax/team-roster-2026-10-21.json")).responses[0].data);
const myTeam = parseMyTeamPage(fx("fixtures/hawks/fods/my-team-2026-10-20.html"));
const date = "2026-10-21";

/** The inputs exactly as tools/hawks-trade.ts builds them. */
async function cliRos(r: FantraxRoster) {
  const box = parseNbaPlayerBox(parseCsv(fx("fixtures/ingest/nba/player-box-2027-2026-10-20.csv")));
  const history = new Map<string, NbaPlayerGame[]>();
  for (const g of box) (history.get(g.athleteId) ?? history.set(g.athleteId, []).get(g.athleteId)!).push(g);
  const schedule = parseNbaSchedule(parseCsv(fx("fixtures/ingest/nba/schedule-2027-oct20-nov02.csv")));
  const rosters = parseNbaRosters(parseCsv(fx("fixtures/ingest/nba/rosters-2027-sample.csv")));
  const injuries = latestNbaInjuries(parseNbaInjuries(await parseParquet(new Uint8Array(readFileSync(root + "fixtures/ingest/nba/injuries-2027-2026-10-20.parquet")))));
  const depth = latestNbaDepth(parseNbaDepthCharts(await parseParquet(new Uint8Array(readFileSync(root + "fixtures/ingest/nba/depthcharts-2027-2026-10-20.parquet")))));
  const resolved = resolveNbaIds(r.players.map((p) => ({ id: p.scorerId, name: p.name })), rosters, { crosswalk });
  const inputs: RosPlayerInput[] = r.players
    .filter((p) => p.status !== "minors")
    .map((p) => {
      const m = resolved.get(p.scorerId)!;
      const espn = m.athleteId ? rosters.find((x) => x.athleteId === m.athleteId) : undefined;
      const rank = m.athleteId ? depth.byAthlete.get(m.athleteId)?.rank : undefined;
      return { id: p.scorerId, name: p.name, team: espn?.team, position: p.positions[0] ?? "G", history: m.athleteId ? history.get(m.athleteId) ?? [] : [], injury: m.athleteId ? injuries.byAthlete.get(m.athleteId) : undefined, onIl: p.status === "ir", appearances: m.athleteId ? nbaAppearances(history.get(m.athleteId) ?? [], espn?.team, schedule, date) : undefined, priorMinutes: rank !== undefined ? DEPTH_RANK_MINUTES[rank] ?? 2 : undefined };
    });
  return nbaRestOfSeason({ ruleset, fit, schedule, date, players: inputs });
}

const players = (r: FantraxRoster) => r.players.map((p) => ({ id: p.scorerId, name: p.name, status: p.status }));
const idOf = (name: string) => mine.players.find((p) => p.name === name)!.scorerId;
/** "Their" team for the tests: the same capture under another franchise's name, with FODS's rows as theirs. */
const theirRosters = parseRostersPage(`<h2>Boston Celtics</h2><table class="tc-table"><thead><tr><th>#</th><th>Player</th><th>Pos</th><th>'26-'27</th></tr></thead><tbody>${myTeam.units
  .flatMap((u) => u.contracts)
  .map((c) => `<tr><td>1</td><td><a href="/nba/player/${c.id}">${c.name}</a></td><td><span class="tc-tag">${c.position}</span></td><td>$${c.salary!.toLocaleString("en-US")}</td></tr>`)
  .join("")}</tbody></table>`);

describe("the Hawks' trade grade on the site", () => {
  it("equals pnpm hawks:trade on the same inputs, after the values went through a snapshot", async () => {
    const ros = await cliRos(mine);
    const give = [idOf("Jordan Poole")];
    const get = [idOf("Kyle Kuzma")];
    const cli = gradeNbaTrade({ roster: ros, gives: give }, { roster: ros, gives: get });
    const stored = JSON.parse(JSON.stringify(ros));
    const site = gradeHawksTrade({ date: "2026-10-27", me: { name: "Atlanta Hawks", players: players(mine), ros: stored }, them: { name: "Boston Celtics", players: players(mine), ros: stored }, give, get, givePicks: [] });
    expect(site.grade).toEqual(cli);
    expect(site.check).toBeUndefined();
    expect(site.salaryNotes[0]).toMatch(/not checked yet/);
  });

  it("checks the salaries from FODS by name: Poole ($30.2M) for Kuzma ($35M) fits 125% + $100k for me", async () => {
    const ros = await cliRos(mine);
    const r = gradeHawksTrade({
      date: "2026-10-27",
      me: { name: "Atlanta Hawks", players: players(mine), ros, cap: myTeam },
      them: { name: "Boston Celtics", players: players(mine), ros, rosters: theirRosters },
      give: [idOf("Jordan Poole")],
      get: [idOf("Kyle Kuzma")],
      givePicks: [pickKey({ year: 2030, round: 1, from: "ATL" })],
      ruleset,
    });
    const [me, them] = r.check!.sides;
    expect(me).toMatchObject({ team: "Atlanta Hawks", verdict: "legal", matchOut: 30_235_957, matchIn: 35_000_000, payrollBefore: 199_446_757, band: "tax" });
    expect(me.payrollAfter).toBe(199_446_757 - 30_235_957 + 35_000_000);
    expect(them).toMatchObject({ team: "Boston Celtics", verdict: "legal" });
    expect(r.salaryNotes.some((n) => n.includes("sum of this season's salaries"))).toBe(true);
    // the 2030 1st can go (2029 and 2031 still hold 1sts); before Dec 1 (the commissioner's 12/1) the offseason-signing reminder shows
    expect(r.check!.verdict).toBe("legal");
    expect(r.check!.findings.some((f) => f.text.includes("2026-12-01"))).toBe(true);
  });

  it("salary kept on either side (build A, Dec 3 2026): the check, this season's fee row and the books count it", async () => {
    const ros = await cliRos(mine);
    const poole = idOf("Jordan Poole");
    const kuzma = idOf("Kyle Kuzma");
    const grade = (extra: Partial<Parameters<typeof gradeHawksTrade>[0]>) =>
      gradeHawksTrade({ date: "2026-12-03", me: { name: "Atlanta Hawks", players: players(mine), ros, cap: myTeam }, them: { name: "Boston Celtics", players: players(mine), ros, rosters: theirRosters }, give: [poole], get: [kuzma], givePicks: [], ruleset, ...extra });
    const before = 199_446_757;
    // I keep $5M of Poole: it stays on my payroll this season, so $25.236M leaves my books.
    const r = grade({ keep: { id: poole, amount: 5_000_000 } });
    const after = before - 30_235_957 + 5_000_000 + 35_000_000;
    expect(r.check!.sides[0]).toMatchObject({ keeps: 5_000_000, payrollAfter: after });
    expect(r.check!.sides[1]).toMatchObject({ keptByOther: 5_000_000 });
    // One reading only: the commissioner's (Dec 7 2026: "only part that moves").
    expect(r.check!.sides[0].readings).toBeUndefined();
    expect(r.check!.sides[0].matchOut).toBe(30_235_957 - 5_000_000);
    expect(r.fees[0]).toMatchObject({ season: "2026-27", payrollAfter: after });
    expect(r.contracts.find((c) => c.id === poole)!.kept).toEqual({ season: "2026-27", amount: 5_000_000 });
    expect(booksBySeason(r.contracts).find((b) => b.season === "2026-27")).toMatchObject({ out: 30_235_957 - 5_000_000, in: 35_000_000 });
    // They keep $2M of Kuzma: $33M reaches my books this season.
    const t = grade({ theyKeep: { id: kuzma, amount: 2_000_000 } });
    expect(t.check!.sides[0]).toMatchObject({ keptByOther: 2_000_000, payrollAfter: before - 30_235_957 + 33_000_000 });
    expect(t.fees[0]!.payrollAfter).toBe(before - 30_235_957 + 33_000_000);
    expect(booksBySeason(t.contracts).find((b) => b.season === "2026-27")!.in).toBe(33_000_000);
    // A player not in the trade: said, and left out.
    const off = grade({ keep: { id: kuzma, amount: 5_000_000 } });
    expect(off.check!.sides[0].keeps).toBeUndefined();
    expect(off.salaryNotes.some((n) => n.includes("not in the trade"))).toBe(true);
    // More than half: illegal, and the books and the fee do not count it.
    const over = grade({ keep: { id: poole, amount: 16_000_000 } });
    expect(over.check!.verdict).toBe("illegal");
    expect(over.fees[0]!.payrollAfter).toBe(before - 30_235_957 + 35_000_000);
  });

  it("the missing trade rules on the site (Kyle, Dec 5 2026): G-League cash, a sign-and-trade's new salary, the DPE, their mid-level", async () => {
    const ros = await cliRos(mine);
    const poole = idOf("Jordan Poole");
    const kuzma = idOf("Kyle Kuzma");
    const grade = (extra: Partial<Parameters<typeof gradeHawksTrade>[0]>) =>
      gradeHawksTrade({ date: "2026-12-03", me: { name: "Atlanta Hawks", players: players(mine), ros, cap: myTeam }, them: { name: "Boston Celtics", players: players(mine), ros, rosters: theirRosters }, give: [poole], get: [kuzma], givePicks: [], ruleset, ...extra });
    // G-League cash is no trade asset in this league (Kyle, Dec 6 2026): any amount is illegal; the payrolls do not move.
    expect(grade({ cash: 500 }).check!.findings.some((f) => f.level === "illegal" && f.text.includes("$500 of G-League cash"))).toBe(true);
    const cash = grade({ theirCash: 1000 });
    expect(cash.check!.findings.some((f) => f.level === "illegal" && f.text === "Boston Celtics sends $1,000 of G-League cash: G-League cash is no trade asset in this league")).toBe(true);
    expect(cash.check!.sides[0].payrollAfter).toBe(grade({}).check!.sides[0].payrollAfter);
    // A sign-and-trade: matched on the new salary, said beside the books.
    const st = grade({ signAndTrade: { id: poole, amount: 20_000_000 } });
    expect(st.check!.sides[0].matchOut).toBe(20_000_000);
    expect(st.salaryNotes).toContain("A sign-and-trade is checked on the new contract's first year; the contracts, books and fee below still show the current contract.");
    // The approved DPE reaches the check: one incoming player below it, alone (his deal's end is not on the Rosters page: unclear).
    const dpe = grade({ give: [], get: [kuzma], givePicks: [], dpe: { player: "Ben Simmons", amount: 40_000_000 } });
    expect(dpe.check!.sides[0].exception).toMatchObject({ kind: "dpe", players: ["Kyle Kuzma"] });
    expect(dpe.check!.sides[0].verdict).toBe("unclear");
    // Every check carries the 48-hour note, and the site lists it.
    expect(grade({}).check!.findings.some((f) => f.about === "reversal")).toBe(true);
  });

  it("the verdict is the five-season grade when both sides carry dynasty values; contracts and the fee are facts beside it", async () => {
    const ros = await cliRos(mine);
    const later = (name: string) => (name === "Jordan Poole" ? [800, 700, 600, 500] : name === "Kyle Kuzma" ? [300, 200, 100, 0] : [400, 300, 200, 100]);
    const dynasty = { model: "nba-dynasty-v1", currentSeason: 2027, window: { seasons: 5, decay: 0.9 }, values: mine.players.map((p) => ({ id: p.scorerId, name: p.name, later: later(p.name), basis: "curve", note: "", flags: p.name === "Kyle Kuzma" ? ["missed all of 2025-26 and plays now"] : [] })), picks: [{ year: 2030, round: 1 as const, values: [0, 0, 0, 0, 600] }] };
    const stored = JSON.parse(JSON.stringify(dynasty));
    const give = [idOf("Jordan Poole")];
    const get = [idOf("Kyle Kuzma")];
    const pick = pickKey({ year: 2030, round: 1, from: "ATL" });
    const me = { name: "Atlanta Hawks", players: players(mine), ros, cap: myTeam, dynasty: stored };
    const them = { name: "Boston Celtics", players: players(mine), ros, rosters: theirRosters, dynasty: stored };
    const r = gradeHawksTrade({ date: "2026-10-27", me, them, give, get, givePicks: [pick], ruleset });
    const pickAsset = { id: `pick:${pick}`, name: "2030 1st (ATL)", kind: "pick" as const, values: [0, 0, 0, 0, 600] };
    const direct = gradeNbaDynastyTrade(
      { roster: [...dynastyAssets(me, dynasty), pickAsset], gives: [...give, pickAsset.id] },
      { roster: dynastyAssets(them, dynasty), gives: get },
      { seasons: [2027, 2028, 2029, 2030, 2031], weights: [1, 0.9, 0.81, 0.9 ** 3, 0.9 ** 4], gamesLeft: Math.max(...ros.map((x) => x.gamesRemaining)) },
    );
    expect(r.dynasty).toEqual(direct);
    expect(r.dynastyToday).toBeUndefined();
    // Kyle's trade weights on the plan (Oct 31 2026): the verdict by them, today's ×0.9 grade beside, both direct grades.
    const weighted = JSON.parse(JSON.stringify({ ...dynasty, window: { seasons: 5, decay: 0.9, weights: [0.5, 0.7, 0.9, 1, 1] } }));
    const w = gradeHawksTrade({ date: "2026-10-27", me: { ...me, dynasty: weighted }, them: { ...them, dynasty: weighted }, give, get, givePicks: [pick], ruleset });
    const directW = gradeNbaDynastyTrade(
      { roster: [...dynastyAssets(me, dynasty), pickAsset], gives: [...give, pickAsset.id] },
      { roster: dynastyAssets(them, dynasty), gives: get },
      { seasons: [2027, 2028, 2029, 2030, 2031], weights: [0.5, 0.7, 0.9, 1, 1], gamesLeft: Math.max(...ros.map((x) => x.gamesRemaining)) },
    );
    expect(w.dynasty).toEqual(directW);
    expect(w.dynastyToday).toEqual(direct);
    expect(w.dynasty!.reasons[0]).toMatch(/seasons weighted 0\.50 \/ 0\.70 \/ 0\.90 \/ 1\.00 \/ 1\.00/);
    expect(r.dynasty!.give.map((a) => a.name)).toEqual(["Jordan Poole", "2030 1st (ATL)"]);
    expect(r.dynasty!.reasons.join(" ")).toMatch(/Kyle Kuzma: missed all of 2025-26/);
    expect(r.grade).toEqual(gradeNbaTrade({ roster: ros, gives: give }, { roster: ros, gives: get }));
    // FODS's contracts by name; my fee this season at today's tiers
    const poole = r.contracts.find((c) => c.name === "Jordan Poole")!;
    expect(poole).toMatchObject({ side: "give", found: true, salary: 30_235_957 });
    expect(r.contracts.find((c) => c.name === "Kyle Kuzma")).toMatchObject({ side: "get", found: true, salary: 35_000_000 });
    expect(r.fees[0]).toMatchObject({ season: "2026-27", payrollBefore: 199_446_757, payrollAfter: 199_446_757 - 30_235_957 + 35_000_000, feeBefore: 41.76 });
    expect(r.fees[0]!.feeAfter).toBeGreaterThan(41.76);
    // Their picks (reads since Oct 28 2026): a pick I get is their asset in the grade, and the Stepien rule is checked on their side.
    const theirPicks = mine.picks.map((p) => ({ year: p.year, round: p.round, from: p.from }));
    const withPick = gradeHawksTrade({ date: "2026-10-27", me, them: { ...them, picks: theirPicks }, give, get, givePicks: [], getPicks: [pickKey({ year: 2030, round: 1, from: "ATL" })], ruleset });
    expect(withPick.dynasty!.get.map((a) => a.name)).toEqual(["Kyle Kuzma", "2030 1st (ATL)"]);
    expect(withPick.dynasty!.get[1]).toMatchObject({ kind: "pick", values: [0, 0, 0, 0, 600] });
    expect(withPick.dynasty!.my.bySeason[4]!.delta).toBeGreaterThan(r.dynasty!.my.bySeason[4]!.delta);
    expect(withPick.check!.findings.some((f) => f.text.includes("Stepien rule is not checked"))).toBe(false);
    expect(withPick.check!.verdict).toBe("legal");
    // Their timeline on tonight's map (Kyle, Nov 5 2026, "Trades page matches brainstorm"): their side counts by their
    // window, their picks at the league's ×0.9, the planner's grade with `theirs`; my side is unchanged.
    const contender = gradeHawksTrade({ date: "2026-10-27", me, them: { ...them, picks: theirPicks, timeline: "contender" }, give, get, givePicks: [], getPicks: [pickKey({ year: 2030, round: 1, from: "ATL" })], ruleset });
    const theirPick = withPick.dynasty!.get[1]!;
    const games = Math.max(...ros.map((x) => x.gamesRemaining));
    const ruled = gradeNbaDynastyTrade(
      { roster: dynastyAssets(me, dynasty), gives: give },
      { roster: [...dynastyAssets(them, dynasty), theirPick], gives: [...get, theirPick.id] },
      { seasons: [2027, 2028, 2029, 2030, 2031], weights: [1, 0.9, 0.81, 0.9 ** 3, 0.9 ** 4], gamesLeft: games, theirs: { weights: [1, 0.5, 0.25, 0.125, 0.0625], timeline: "contender", currency: { isCurrency: (a) => a.kind === "pick", weights: [1, 0.9, 0.81, 0.9 ** 3, 0.9 ** 4] } } },
    );
    expect(contender.dynasty!.my.perGame).toBeCloseTo(withPick.dynasty!.my.perGame, 9);
    expect(contender.dynasty!.their.perGame).toBeCloseTo(ruled.their.perGame, 9);
    expect(contender.dynasty!.their.perGame).not.toBeCloseTo(withPick.dynasty!.their.perGame, 3);
    expect(contender.dynasty!.theirWindow).toEqual({ weights: [1, 0.5, 0.25, 0.125, 0.0625], timeline: "contender", currencyWeights: [1, 0.9, 0.81, 0.9 ** 3, 0.9 ** 4] });
    expect(contender.dynasty!.reasons.join(" ")).toMatch(/their side by their own window \(contender\)/);
    // Without a timeline (no map yet), as before.
    expect(withPick.dynasty!.theirWindow).toBeUndefined();
    // Without their picks read, the 1st they send is noted as unchecked for Stepien.
    const unread = gradeHawksTrade({ date: "2026-10-27", me, them, give, get, givePicks: [], getPicks: [pickKey({ year: 2030, round: 1, from: "ATL" })], ruleset });
    expect(unread.dynasty!.get.map((a) => a.name)).toEqual(["Kyle Kuzma"]); // not in their list: not graded
    // A partner read before dynasty values existed: this season's grade, and why.
    const old = gradeHawksTrade({ date: "2026-10-27", me, them: { ...them, dynasty: undefined }, give, get, givePicks: [], ruleset });
    expect(old.dynasty).toBeUndefined();
    expect(old.dynastyNote).toMatch(/read them again/);
  });

  it("re-sign or walk (build C, Dec 3 2026): my side counts a player past his deal only if he re-signs, both numbers shown", async () => {
    const ros = await cliRos(mine);
    const later = (name: string) => (name === "Jordan Poole" ? [800, 700, 600, 500] : name === "Kyle Kuzma" ? [300, 200, 100, 0] : [400, 300, 200, 100]);
    const dynasty = JSON.parse(JSON.stringify({ model: "nba-dynasty-v1", currentSeason: 2027, window: { seasons: 5, decay: 0.9 }, values: mine.players.map((p) => ({ id: p.scorerId, name: p.name, later: later(p.name), basis: "curve", note: "", flags: [] })), picks: [] }));
    const poole = idOf("Jordan Poole");
    const kuzma = idOf("Kyle Kuzma");
    const me = { name: "Atlanta Hawks", players: players(mine), ros, cap: myTeam, dynasty };
    const them = { name: "Boston Celtics", players: players(mine), ros, rosters: theirRosters, dynasty };
    const rate = { season: "2026-27", n: 120, intercept: 1_000_000, perPoint: 10_000, r2: 0.6, min: 1_200_000, max: 60_000_000 };
    // Poole's card says sell by the deadline (he walks); Kuzma's deal ends this season on tonight's sweep (he walks: incoming).
    const resign = { cards: [{ fantraxId: poole, kind: "standard", through: "2026-27", call: "sell-by-deadline" as const }], rate, through: { [kuzma]: "2026-27" } };
    const trade = { date: "2026-10-27", me, them, give: [poole], get: [kuzma], givePicks: [], ruleset };
    const r = gradeHawksTrade({ ...trade, resign });
    const plain = gradeHawksTrade(trade);
    expect(plain.resign).toBeUndefined();
    // The planner's grade with `mine` set by hand: Poole and Kuzma count this season only on my side; theirs as before.
    const walked = (a: ReturnType<typeof dynastyAssets>[number]) => ({ ...a, mine: [a.values[0]!, 0, 0, 0, 0] });
    const opts = { seasons: [2027, 2028, 2029, 2030, 2031], weights: [1, 0.9, 0.81, 0.9 ** 3, 0.9 ** 4], gamesLeft: Math.max(...ros.map((x) => x.gamesRemaining)) };
    const direct = gradeNbaDynastyTrade(
      { roster: dynastyAssets(me, dynasty).map((a) => (a.id === poole ? walked(a) : a)), gives: [poole] },
      { roster: dynastyAssets(them, dynasty).map((a) => (a.id === kuzma ? walked(a) : a)), gives: [kuzma] },
      opts,
    );
    expect(r.dynasty!.my).toEqual(direct.my);
    expect(r.dynasty!.their).toEqual(plain.dynasty!.their);
    expect(r.dynasty!.my.perGame).not.toBeCloseTo(plain.dynasty!.my.perGame, 3);
    // One line per traded player: how he counts, why, and the grade had he gone the other way.
    expect(r.resign!.map((x) => [x.side, x.name, x.through, x.choice, x.source])).toEqual([["give", "Jordan Poole", "2026-27", "walk", "board"], ["get", "Kyle Kuzma", "2026-27", "walk", "incoming"]]);
    expect(r.resign!.every((x) => x.perGame === r.dynasty!.my.perGame)).toBe(true);
    expect(r.resign![0]!.seasons).toEqual(["2026-27", "2027-28", "2028-29", "2029-30", "2030-31"]);
    // A re-sign at the league rate on his value each later season (Kuzma's last season at 0 points: the fit's lowest).
    expect(r.resign![1]!.resignSalary).toEqual([0, 4_000_000, 3_000_000, 2_000_000, 1_200_000]);
    expect(r.resign![1]!.resignPriced).toEqual({ quote: 0, rate: 4, none: 0 });
    // Kuzma switched to re-sign: his line says so, and the grade is the number his line showed as the other.
    const switched = gradeHawksTrade({ ...trade, resign: { ...resign, switches: { [kuzma]: "re-sign" as const } } });
    expect(switched.resign!.map((x) => [x.name, x.choice, x.source])).toEqual([["Jordan Poole", "walk", "board"], ["Kyle Kuzma", "re-sign", "switch"]]);
    expect(switched.dynasty!.my.perGame).toBeCloseTo(r.resign![1]!.otherPerGame!, 9);
    expect(switched.resign![1]!.otherPerGame).toBeCloseTo(r.dynasty!.my.perGame, 9);
    // My FODS contract stands in for a card: Poole re-signs with no call, so my side counts him as before.
    const noCard = gradeHawksTrade({ ...trade, get: [], resign: { rate } });
    expect(noCard.resign!.map((x) => [x.name, x.through, x.choice, x.source])).toEqual([["Jordan Poole", "2026-27", "re-sign", "no-call"]]);
    expect(noCard.dynasty!.my).toEqual(gradeHawksTrade({ ...trade, get: [] }).dynasty!.my);
  });

  it("prices a first this season or next by its original team's rank on the map (B2, nba-dynasty-v1.3)", async () => {
    const ros = await cliRos(mine);
    const p0 = mine.picks.find((p) => p.round === 1 && p.year === 2027)!;
    const pickRanks = { rule: "own-first-by-rank" as const, bucket: 5, horizons: [{ k: 0, ratios: [0.6, 0.8, 1, 1.05, 1.2, 1.3] }] };
    const dynasty = JSON.parse(JSON.stringify({ model: "nba-dynasty-v1.3", currentSeason: 2027, window: { seasons: 5, decay: 0.9 }, values: mine.players.map((p) => ({ id: p.scorerId, name: p.name, later: [400, 300, 200, 100], basis: "curve", note: "", flags: [] })), picks: [{ year: 2027, round: 1, values: [0, 1000, 1000, 1000, 1000] }], pickRanks }));
    const theirPicks = mine.picks.map((p) => ({ year: p.year, round: p.round, from: p.from, fromTeamId: "own" }));
    const me = { name: "Atlanta Hawks", players: players(mine), ros, cap: myTeam, dynasty };
    const them = { name: "Boston Celtics", players: players(mine), ros, rosters: theirRosters, dynasty, picks: theirPicks };
    const base = { date: "2026-10-27", me, them, give: [], get: [], givePicks: [], getPicks: [pickKey(p0)], ruleset };
    const plain = gradeHawksTrade(base);
    const ranks = pickOwnerRanks([{ teamId: "own", nowRank: 2 }], [theirPicks]);
    const ranked = gradeHawksTrade({ ...base, pickOwnerRank: ranks });
    expect(plain.dynasty!.get[0]!.values).toEqual([0, 1000, 1000, 1000, 1000]);
    expect(ranked.dynasty!.get[0]!.values).toEqual([0, 600, 600, 600, 600]);
    // A code with no team id is found through any pick that names it; an unknown team keeps the round's value.
    expect(pickOwnerRanks([{ teamId: "own", nowRank: 30 }], [[{ from: "XYZ", fromTeamId: "own" }]])({ from: "XYZ" })).toBe(30);
    expect(pickOwnerRanks([], [])({ from: "XYZ" })).toBeUndefined();
  });

  it("an unmatched name leaves that salary unknown, and a G-League player is graded at 0 and flagged", async () => {
    const ros = await cliRos(mine);
    const minor = mine.players.find((p) => p.status === "minors")!;
    const r = gradeHawksTrade({
      date: "2026-10-27",
      me: { name: "Atlanta Hawks", players: players(mine), ros, cap: myTeam },
      them: { name: "Boston Celtics", players: [...players(mine), { id: "zz", name: "Nobody On Fods", status: "active" }], ros, rosters: theirRosters },
      give: [minor.scorerId],
      get: ["zz"],
      givePicks: [],
      ruleset,
    });
    expect(r.check!.verdict).toBe("unknown");
    expect(r.check!.findings.find((f) => f.level === "unknown")?.text).toContain("Nobody On Fods");
    expect(r.check!.findings.some((f) => f.text.includes("G-League unit"))).toBe(true);
    expect(r.grade.giveRos).toBe(0);
  });

  it("follows FODS's unit, not Fantrax's minors tag, for a player FODS has on the active unit (audit BUG-051)", async () => {
    const ros = await cliRos(mine);
    const poole = myTeam.units.flatMap((u) => u.contracts).find((c) => c.name === "Jordan Poole")!;
    expect(poole.unit).toBe("active");
    // Fantrax lags a commissioner's move: Poole is shown in the minors there, FODS still counts him.
    const lagging = players(mine).map((p) => (p.name === "Jordan Poole" ? { ...p, status: "minors" as const } : p));
    const input = { date: "2026-10-27", them: { name: "Boston Celtics", players: players(mine), ros, rosters: theirRosters }, give: [idOf("Jordan Poole")], get: [idOf("Kyle Kuzma")], givePicks: [], ruleset };
    const r = gradeHawksTrade({ ...input, me: { name: "Atlanta Hawks", players: lagging, ros, cap: myTeam } });
    const same = gradeHawksTrade({ ...input, me: { name: "Atlanta Hawks", players: players(mine), ros, cap: myTeam } });
    expect(r.check!.sides[0]!.payrollAfter).toBe(same.check!.sides[0]!.payrollAfter);
    expect(r.check!.findings.some((f) => f.text.includes("G-League unit"))).toBe(false);
    expect(r.salaryNotes.some((n) => n.startsWith("Jordan Poole: Fantrax shows him in the minors but FODS has him on the active unit"))).toBe(true);
    expect(same.salaryNotes.some((n) => n.startsWith("Jordan Poole:"))).toBe(false);
  });

  /** Their side as FODS's League Index cards show it (Oct 30 2026 layout): this season's salary only, one "year". */
  const cardsOf = (rows: Array<{ name: string; salary: number | null }>, payroll?: number): FodsRostersPage => ({
    teams: [{ name: "Boston Celtics", contracts: rows.map((r, i) => ({ id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`, name: r.name, tags: [], unit: "active" as const, salary: r.salary, years: [{ season: "2026-27", salary: r.salary }] })), ...(payroll !== undefined ? { payroll } : {}) }],
    unassigned: 0,
    verified: true,
    layout: "cards",
    season: "2026-27",
  });
  const allOthers = (salary: number) => myTeam.units.flatMap((u) => u.contracts).filter((c) => c.name !== "Kyle Kuzma").map((c) => ({ name: c.name, salary: c.salary ?? salary }));

  it("leaves a later season out of the fee table when their incoming salary is unknown, never at $0 (audit BUG-007)", async () => {
    const ros = await cliRos(mine);
    const poole = myTeam.units.flatMap((u) => u.contracts).find((c) => c.name === "Jordan Poole")!;
    const r = gradeHawksTrade({
      date: "2026-10-27",
      me: { name: "Atlanta Hawks", players: players(mine), ros, cap: myTeam },
      them: { name: "Boston Celtics", players: players(mine), ros, rosters: cardsOf([{ name: "Kyle Kuzma", salary: 35_000_000 }, ...allOthers(1_000_000)], 180_000_000) },
      give: [idOf("Jordan Poole")],
      get: [idOf("Kyle Kuzma")],
      givePicks: [],
      ruleset,
    });
    // This season both salaries are known: the row stands, as before.
    expect(r.fees.map((f) => f.season)).toEqual(["2026-27"]);
    expect(r.fees[0]).toMatchObject({ payrollAfter: 199_446_757 - 30_235_957 + 35_000_000 });
    // Every later season FODS's My Team shows: left out, with what is known before the trade, and why.
    const later = myTeam.seasons.slice(1);
    expect(r.feesUnknown!.map((u) => u.season)).toEqual(later);
    for (const u of r.feesUnknown!) expect(u.unknown).toEqual([{ side: "get", name: "Kyle Kuzma", why: "FODS shows this season's salary only" }]);
    // The old reading showed next season's payroll after as before − Poole's salary (Kuzma at $0): no such row now.
    expect(poole.years[1]!.salary).toBeGreaterThan(0);
    expect(r.feesUnknown![0]).toMatchObject({ season: later[0], payrollBefore: expect.any(Number), feeBefore: expect.any(Number) });
    // The page's table keeps every season FODS lists, in order: the known one whole, the rest with "after" unknown.
    const table = feeTableRows(r);
    expect(table.map((t) => [t.season, t.known])).toEqual([["2026-27", true], ...later.map((s) => [s, false])]);
    expect(table[1]).toEqual({ known: false, season: later[0], payrollBefore: r.feesUnknown![0]!.payrollBefore, feeBefore: r.feesUnknown![0]!.feeBefore });
    const note = r.feeNotes.find((n) => n.includes("their salary unknown"))!;
    expect(note).toBe(`${later.join(", ")}: their salary unknown for Kyle Kuzma (FODS shows this season's salary only), so payroll and fee after the trade are left out for those seasons rather than counted at $0.`);
    // A card says nothing about when the deal ends: no "through 2026-27".
    const kuzma = r.contracts.find((c) => c.name === "Kyle Kuzma")!;
    expect(kuzma).toMatchObject({ found: true, salary: 35_000_000 });
    expect(kuzma.through).toBeUndefined();
    expect(r.contracts.find((c) => c.name === "Jordan Poole")!.through).toBeDefined();
  });

  it("reads a salary FODS showed without an amount as unknown in matching and in their payroll, never $0 (audit BUG-018)", async () => {
    const ros = await cliRos(mine);
    const base = {
      date: "2026-10-27",
      me: { name: "Atlanta Hawks", players: players(mine), ros, cap: myTeam },
      give: [idOf("Jordan Poole")],
      get: [idOf("Kyle Kuzma")],
      givePicks: [],
      ruleset,
    };
    // Kuzma's row unread: the match is unknown, not "Poole for $0".
    const r = gradeHawksTrade({ ...base, them: { name: "Boston Celtics", players: players(mine), ros, rosters: cardsOf([{ name: "Kyle Kuzma", salary: null }, ...allOthers(1_000_000)], 180_000_000) } });
    expect(r.check!.verdict).toBe("unknown");
    expect(r.check!.findings.find((f) => f.level === "unknown")?.text).toContain("Kyle Kuzma");
    expect(r.fees).toEqual([]);
    expect(r.feesUnknown![0]).toMatchObject({ season: "2026-27", unknown: [{ side: "get", name: "Kyle Kuzma", why: "FODS shows no salary" }] });
    // No footer total and another of their rows unread: their payroll is unknown, not the sum with that row at $0.
    const rows: Array<{ name: string; salary: number | null }> = [{ name: "Kyle Kuzma", salary: 35_000_000 }, ...allOthers(1_000_000)];
    rows[3] = { ...rows[3]!, salary: null };
    const p = gradeHawksTrade({ ...base, them: { name: "Boston Celtics", players: players(mine), ros, rosters: cardsOf(rows) } });
    expect(p.salaryNotes).toContain(`Boston Celtics's payroll is not known: FODS's Rosters page shows no total, and no salary for ${rows[3]!.name}.`);
    expect(p.check!.sides[1]).toMatchObject({ team: "Boston Celtics", verdict: "unknown" });
    // Every row read: the sum stands in for the total, as before.
    const full = gradeHawksTrade({ ...base, them: { name: "Boston Celtics", players: players(mine), ros, rosters: cardsOf([{ name: "Kyle Kuzma", salary: 35_000_000 }, ...allOthers(1_000_000)]) } });
    expect(full.salaryNotes.some((n) => n.includes("sum of this season's salaries"))).toBe(true);
    expect(full.check!.sides[1]!.payrollBefore).toBe(35_000_000 + allOthers(1_000_000).reduce((s, c) => s + c.salary, 0));
  });
});

describe("matching names and the cap view", () => {
  it("compares names without accents, punctuation or suffixes, and never picks between two", () => {
    expect(normName("Nikola Jokić")).toBe("nikola jokic");
    expect(normName("Gary Trent Jr.")).toBe("gary trent");
    expect(normName("D'Angelo Russell")).toBe("dangelo russell");
    const c = myTeam.units.flatMap((u) => u.contracts);
    expect(contractFor(c, "gary trent jr")?.salary).toBe(14_104_200);
    expect(contractFor([...c, { ...c[0]!, id: "x" }], c[0]!.name)).toBeUndefined();
    expect(franchiseKey("Los Angeles Clippers")).toBe(franchiseKey("LA Clippers"));
  });

  it("the real My Team page: FODS's room agrees with the CBA's lines, Stepien met, 17 contracts", () => {
    const v = capView(myTeam, ruleset.cap!)!;
    expect(v.disagreements).toEqual([]);
    expect(v.stepienGaps).toEqual([]);
    expect(v.contracts).toHaveLength(17);
    expect(v.sheet.fee).toBe(41.76);
    // The Cap tab's horizon: through 2033 on the 2026-27 cap season, through 2034 once the 2027 draft may be held (BUG-058).
    expect(capFacts(myTeam, ruleset.cap!, "2027-05-31").stepien?.through).toBe(2033);
    expect(capFacts(myTeam, ruleset.cap!, "2027-06-01").stepien?.through).toBe(2034);
  });

  it("draws the sheet on FODS's own count, its space to the lines, not My Team's unit total (Kyle's \"Payroll fix\", Dec 3 2026)", () => {
    // Wed Dec 2 2026: My Team's 15-man total $204,908,100; FODS's space (and the League Index card) count $201,578,270.
    const b = ruleset.cap!.bands;
    const counted = 201_578_270;
    const dec2 = { ...myTeam, payroll: 204_908_100, space: { softCap: b.softCap - counted, luxuryTax: -1_150_270, apron1: b.apron1 - counted, apron2: b.apron2 - counted } };
    expect(b.luxuryTax - dec2.space.luxuryTax).toBe(counted);
    const v = capView(dec2, ruleset.cap!)!;
    expect(v.sheet.payroll).toBe(counted);
    expect(v.unitTotal).toBe(204_908_100);
    expect(v.disagreements).toEqual([]);
    expect(v.sheet.lines.find((l) => l.id === "apron1")!.room).toBe(7_436_730);
    // The unit total alone (no space read) still draws the sheet; the same total on both gives no second figure.
    const unitOnly = capView({ ...dec2, space: {} }, ruleset.cap!)!;
    expect(unitOnly.sheet.payroll).toBe(204_908_100);
    expect(unitOnly.unitTotal).toBeUndefined();
    // The trade checker and its fee table start from FODS's count too.
    const r = gradeHawksTrade({ date: "2026-12-03", me: { name: "Atlanta Hawks", players: [], ros: [], cap: dec2 }, them: { name: "Boston Celtics", players: [], ros: [], rosters: theirRosters }, give: [], get: [], givePicks: [], ruleset });
    expect(r.check!.sides[0]!.payrollBefore).toBe(counted);
    expect(r.fees[0]).toMatchObject({ season: "2026-27", payrollBefore: counted, payrollAfter: counted });
  });

  it("checks Stepien and lists the contracts without FODS's payroll total, and says 'not checked' without a cap (audit BUG-179)", () => {
    const noTotal = { ...myTeam, payroll: undefined, space: {} };
    expect(capView(noTotal, ruleset.cap!)).toBeUndefined();
    // FODS's space alone draws the sheet (its own count).
    expect(capView({ ...myTeam, payroll: undefined }, ruleset.cap!)!.sheet.payroll).toBe(199_446_757);
    const facts = capFacts(noTotal, ruleset.cap);
    expect(facts.contracts).toHaveLength(17);
    expect(facts.stepien).toEqual({ gaps: [], through: Number(ruleset.cap!.season.slice(0, 4)) + ruleset.cap!.picks.yearsOut });
    // No 1st-round picks at all: every pair of drafts is a gap, never "met".
    const noFirsts = capFacts({ ...noTotal, picks: noTotal.picks.filter((p) => p.round !== 1) }, ruleset.cap);
    expect(noFirsts.stepien!.gaps.length).toBeGreaterThan(0);
    // A ruleset without a cap block (or one that does not apply Stepien): not checked, the contracts still listed.
    expect(capFacts(noTotal, undefined)).toEqual({ contracts: facts.contracts });
    expect(capFacts(noTotal, { ...ruleset.cap!, picks: { ...ruleset.cap!.picks, stepien: false } }).stepien).toBeUndefined();
  });
});

describe("the read button", () => {
  it("records the request, starts hawks-read with the stored token once, and says when it must wait", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    const calls: Array<{ url: string; auth: string | null; body: { payload: string; options: { idempotencyKey: string } } }> = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    // no token yet: the request waits for the quarter-hour pass
    expect((await askRead(db, { leagueId: "hawks", kind: "fods-cap", label: "the salaries from FODS" }, { fetch: fakeFetch })).text).toMatch(/quarter-hour pass/);
    expect(calls).toHaveLength(0);
    await saveTaskToken(db, { taskId: "hawks-read", token: "tok", expiresAt: new Date(Date.now() + 3_600_000) });
    const r = await askRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "n506h542mo1jpstj", label: "Boston Celtics" }, { fetch: fakeFetch, apiUrl: "https://api.example" });
    expect(r.text).toMatch(/Reading Boston Celtics now/);
    const [req] = await recentReadRequests(db, "hawks", { kind: "fantrax-team" });
    expect(calls).toEqual([{ url: "https://api.example/api/v1/tasks/hawks-read/trigger", auth: "Bearer tok", body: { payload: JSON.stringify({ requestId: req!.id }), options: { payloadType: "application/json", idempotencyKey: `read-${req!.id}` } } }]);
    // a second tap while it is open starts nothing
    expect((await askRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "n506h542mo1jpstj", label: "Boston Celtics" }, { fetch: fakeFetch })).text).toMatch(/Already reading/);
    expect(calls).toHaveLength(1);
    await close();
  });
});
