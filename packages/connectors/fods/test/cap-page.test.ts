import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FodsCapPageError, capTableDollars, dollars, myTeamProblem, parseCapTablePage, parseMyTeamPage, parseRostersPage } from "../src/index";

const root = join(import.meta.dirname, "../../../..");
const myTeam = readFileSync(join(root, "fixtures/hawks/fods/my-team-2026-10-20.html"), "utf8");
/** The real page cut off after the active unit's first player row, as Chromium hands it back (closed): the Nov 22 2026 read. */
const cutShort = readFileSync(join(root, "fixtures/hawks/fods/my-team-2026-10-20-cut-short.html"), "utf8");
const southeast = readFileSync(join(root, "fixtures/hawks/fods/rosters-2026-10-30-southeast.html"), "utf8");
const SOUTHEAST = ["Atlanta Hawks", "Charlotte Hornets", "Miami Heat", "Orlando Magic", "Washington Wizards"];

describe("dollars", () => {
  it("reads FODS's money in every form it prints", () => {
    expect(dollars("$-34,485,757")).toBe(-34_485_757);
    expect(dollars("-$1,000")).toBe(-1000);
    expect(dollars("$100,000")).toBe(100_000);
    expect(dollars("—")).toBeNull();
    expect(dollars("")).toBeNull();
  });
});

describe("myTeamProblem", () => {
  it("passes the real page: each roster meter matches its unit's player rows", () => {
    expect(myTeamProblem(parseMyTeamPage(myTeam))).toBeUndefined();
  });

  it("fails a page that ended after its first row, though its meters and Total row read (Nov 22 2026)", () => {
    const short = parseMyTeamPage(cutShort);
    expect(short.payroll).toBe(199_446_757);
    expect(short.units.map((u) => [u.unit, u.contracts.length])).toEqual([["active", 1]]);
    expect(short.picks).toEqual([]);
    const problem = myTeamProblem(short);
    expect(problem).toContain("15-MAN ROSTER: 1 player rows read, the meter says 13");
    expect(problem).toContain("G-LEAGUE: 0 player rows read, the meter says 4");
    expect(problem).not.toContain("TWO-WAY");
  });

  it("passes IR / two-way players FODS lists in the active table, and nothing else that runs over (audit #3)", () => {
    const page = parseMyTeamPage(myTeam);
    const active = page.units.find((u) => u.unit === "active")!;
    const used = (label: string) => page.capacity[label]!.used;
    // A two-way player shown among the active rows: the two-way meter says 1, its section has none.
    const extra = { ...active, contracts: [...active.contracts, { ...active.contracts[0]!, id: "tw", name: "Two Way" }] };
    const twoWayLabel = Object.keys(page.capacity).find((l) => /TWO/i.test(l))!;
    const withTwoWay = { ...page, units: page.units.map((u) => (u === active ? extra : u)), capacity: { ...page.capacity, [twoWayLabel]: { ...page.capacity[twoWayLabel]!, used: used(twoWayLabel) + 1 } } };
    expect(myTeamProblem(withTwoWay)).toBeUndefined();
    // The active table over by more than the two-way count, or over with nothing missing elsewhere: still a problem.
    const extra2 = { ...extra, contracts: [...extra.contracts, { ...active.contracts[0]!, id: "x", name: "Extra" }] };
    expect(myTeamProblem({ ...withTwoWay, units: page.units.map((u) => (u === active ? extra2 : u)) })).toMatch(/does not check out/);
    expect(myTeamProblem({ ...page, units: page.units.map((u) => (u === active ? extra : u)) })).toMatch(/does not check out/);
  });

  it("fails a page with no 15-man meter rather than trusting its rows", () => {
    const page = parseMyTeamPage(myTeam);
    expect(myTeamProblem({ ...page, capacity: {} })).toMatch(/no 15-man roster meter/);
  });
});

describe("parseMyTeamPage on Kyle's real page (Oct 20 2026)", () => {
  const page = parseMyTeamPage(myTeam);

  it("reads the summary: space to each line, billing, the exceptions", () => {
    expect(page.team).toBe("Atlanta Hawks");
    expect(page.season).toBe("2026-27");
    expect(page.payroll).toBe(199_446_757);
    expect(page.space).toEqual({ softCap: -34_485_757, luxuryTax: 981_243, apron1: 9_568_243, apron2: 22_239_243 });
    expect(page.gLeagueBudget).toBe(100_000);
    expect(page.capLevel).toBe("Above Soft Cap");
    expect(page.paidUpTo).toBe(164_961_000);
    expect(page.needBilling).toBe(true);
    expect(page.freeCapSpace).toBe(false);
    expect(page.mle).toEqual({ used: 15_044_000, remaining: 0, status: "MLE" });
    expect(page.bae).toEqual({ used: 0, remaining: 5_477_000, status: "ELIGIBLE · 2026-27" });
    expect(page.tradeRestrictions).toEqual(["Can take back up to 125% + $100k of outgoing salary"]);
    expect(page.capacity["15-MAN ROSTER"]).toEqual({ used: 13, max: 15 });
    expect(page.capacity["G-LEAGUE"]).toEqual({ used: 4, max: 10 });
  });

  it("reads both units with five seasons of salary and the contract colours", () => {
    expect(page.seasons).toEqual(["2026-27", "2027-28", "2028-29", "2029-30", "2030-31"]);
    const active = page.units.find((u) => u.unit === "active")!;
    const gl = page.units.find((u) => u.unit === "g-league")!;
    expect(active.contracts).toHaveLength(13);
    expect(gl.contracts).toHaveLength(4);
    expect(active.totals).toEqual([199_446_757, 206_235_374, 112_494_027, 93_186_435, 70_655_361]);
    // the unit's own total is the sum of its rows, season by season
    for (let k = 0; k < 5; k++) expect(active.contracts.reduce((s, c) => s + (c.years[k]!.salary ?? 0), 0)).toBe(active.totals![k]);
    const jackson = active.contracts.find((c) => c.name === "Isaiah Jackson")!;
    expect(jackson).toMatchObject({ id: "78357d86-e8f5-4cce-86f1-bf99f9d76b2f", nbaTeam: "IND", position: "C", salary: 15_250_000, unit: "active" });
    expect(jackson.years[4]).toEqual({ season: "2030-31", salary: 17_537_500, kind: "cap-hold" });
    const poole = active.contracts.find((c) => c.name === "Jordan Poole")!;
    expect(poole.years.map((y) => y.salary)).toEqual([30_235_957, 30_235_957, null, null, null]);
    const ngoy = gl.contracts.find((c) => c.name === "Narcisse Ngoy")!;
    expect(ngoy).toMatchObject({ unit: "g-league", tags: ["UP/DOWN ELIG"], nbaTeam: "LAC", salary: 2_000_000 });
    expect(ngoy.years.map((y) => y.kind)).toEqual([undefined, undefined, "team-option", "qualifying-offer", undefined]);
  });

  it("never reads a tag as the NBA team: a player on the trade block keeps his team, the TB tag stays a tag (Dec 22 2026)", () => {
    const link = '>Isaiah Jackson</a>';
    expect(myTeam.split(link)).toHaveLength(2);
    // FODS puts the trade block's tag between the name and the team, as on Kyle's page of Dec 22 2026.
    const tagged = parseMyTeamPage(myTeam.replace(link, `${link}<span class="tc-tag" title="On the trade block" style="font-size: 0.55rem;">TB</span>`));
    const jackson = tagged.units.find((u) => u.unit === "active")!.contracts.find((c) => c.name === "Isaiah Jackson")!;
    expect(jackson).toMatchObject({ nbaTeam: "IND", tags: ["TB"] });
    // With no team span at all, no team: never the tag.
    const noTeam = parseMyTeamPage(myTeam.replace(link, `${link}<span class="tc-tag">TB</span>`).replace(/(<span style="color: var\(--tc-text-faint\)[^>]*>)IND(<\/span>)/, "$1$2"));
    const bare = noTeam.units.find((u) => u.unit === "active")!.contracts.find((c) => c.name === "Isaiah Jackson")!;
    expect(bare.nbaTeam).toBeUndefined();
    expect(bare.tags).toEqual(["TB"]);
  });

  it("a season cell with other text reads as no amount in its own season, never shifting the later seasons left", () => {
    // Isaiah Jackson's '27-'28 cell as text FODS might print there ("UFA", an amount with a mark).
    for (const text of ["UFA", "$16,012,500*"]) {
      const odd = parseMyTeamPage(myTeam.replace(">$16,012,500</td>", `>${text}</td>`));
      const jackson = odd.units.find((u) => u.unit === "active")!.contracts.find((c) => c.name === "Isaiah Jackson")!;
      expect(jackson.years.map((y) => y.salary)).toEqual([15_250_000, null, 16_775_000, 17_537_500, 17_537_500]);
      expect(jackson.years[4]).toEqual({ season: "2030-31", salary: 17_537_500, kind: "cap-hold" });
    }
  });

  it("the first season's own cell with a mark on it still leaves the later seasons in their columns (audit, Dec 1 2026)", () => {
    // Isaiah Jackson's '26-'27 cell with a mark: no amount in its own season, the other four where they were.
    const odd = parseMyTeamPage(myTeam.replace(">$15,250,000</td>", ">$15,250,000*</td>"));
    const jackson = odd.units.find((u) => u.unit === "active")!.contracts.find((c) => c.name === "Isaiah Jackson")!;
    expect(jackson.years.map((y) => y.salary)).toEqual([null, 16_012_500, 16_775_000, 17_537_500, 17_537_500]);
  });

  it("reads the 33 picks with their Stepien status", () => {
    expect(page.picks).toHaveLength(33);
    expect(page.picks[0]).toEqual({ year: 2027, round: 1, from: "ATL", stepien: "✓ TRADEABLE", tradeable: true });
    expect(page.picks.filter((p) => p.round === 1)).toHaveLength(15);
    expect(page.picks.find((p) => p.round === 2)?.stepien).toBeUndefined();
  });

  it("reads only FODS's exact tradeable token as tradeable (audit BUG-046)", () => {
    let n = 0;
    const words = ["UNTRADEABLE", "NON-TRADEABLE", "TRADEABLE IN 2028", "✓ TRADEABLE"];
    const relabeled = myTeam.replace(/>✓ TRADEABLE/g, (m) => (n < words.length ? `>${words[n++]}` : m));
    const picks = parseMyTeamPage(relabeled).picks.filter((p) => p.stepien);
    expect(picks.slice(0, 4).map((p) => [p.stepien, p.tradeable])).toEqual([
      ["UNTRADEABLE", false],
      ["NON-TRADEABLE", false],
      ["TRADEABLE IN 2028", false],
      ["✓ TRADEABLE", true],
    ]);
  });

  it("refuses a page with no active unit", () => {
    expect(() => parseMyTeamPage("<html><body><h1>Sign in</h1></body></html>")).toThrow(FodsCapPageError);
  });

});

describe("parseCapTablePage on the real cap tables (Nov 21 2026)", () => {
  const hawks = readFileSync(join(root, "fixtures/hawks/fods/cap-table-hawks-2026-11-21.html"), "utf8");
  const page = parseCapTablePage(hawks);
  const c = (name: string) => page.units.flatMap((u) => u.contracts).find((x) => x.name === name)!;
  const M = 1_000_000;

  it("reads the Hawks' page: ten seasons, the units, the Year Total, and checks itself", () => {
    expect(page.team).toBe("Atlanta Hawks");
    expect(page.seasons).toEqual(["2026-27", "2027-28", "2028-29", "2029-30", "2030-31", "2031-32", "2032-33", "2033-34", "2034-35", "2035-36"]);
    expect(page.units.map((u) => [u.code, u.unit, u.contracts.length])).toEqual([["MAIN", "active", 13], ["GL", "g-league", 4]]);
    expect(page.payroll).toBe(199_446_757);
    expect(page.yearTotals).toEqual([199_446_757, 206_235_374, 112_494_027, 93_186_435, 70_655_361, null, null, null, null, null]);
    expect(page.check).toEqual({ shownContracts: 17, contracts: 17, season: "2026-27", yearTotal: 199_446_757, listed: 199_100_000, ok: true, problems: [] });
  });

  it("reads each year's amount and kind by its colour: a cap hold, team options, the qualifying offer", () => {
    expect(c("Cameron Thomas")).toMatchObject({ id: "b47ebfac-2e2c-4721-a25e-965202486248", position: "G,F", acquired: "Trade", unit: "active", salary: 24.1 * M });
    expect(c("Cameron Thomas").years.slice(0, 5)).toEqual([
      { season: "2026-27", salary: 24.1 * M },
      { season: "2027-28", salary: 25.3 * M },
      { season: "2028-29", salary: 26.4 * M },
      { season: "2029-30", salary: 26.4 * M, kind: "cap-hold" },
      { season: "2030-31", salary: null },
    ]);
    expect(c("Darryn Peterson").years.slice(0, 5).map((y) => [y.salary, y.kind])).toEqual([[13.1 * M, undefined], [13.8 * M, undefined], [14.5 * M, "team-option"], [18.3 * M, "team-option"], [25.7 * M, "qualifying-offer"]]);
    expect(c("Kyle Kuzma").acquired).toBeUndefined(); // "—"
    expect(c("Noa Essengue")).toMatchObject({ unit: "g-league", tags: ["GL"], salary: 6 * M });
  });

  it("agrees with the verified My Team page on every contract and year: the same kinds, amounts cut to the $0.1M", () => {
    // FODS cuts each cell down to the $0.1M (Peterson's $13,195,320 shows "$13.1M", $2,250,000 "$2.2M"): a cell is at
    // most $99,999 under the contract. The My Team page is Oct 20's; every one of its 17 contracts is on Nov 21's table.
    const mine = parseMyTeamPage(myTeam).units.flatMap((u) => u.contracts);
    expect(mine).toHaveLength(17);
    for (const m of mine) {
      const t = c(m.name);
      expect(t.id).toBe(m.id);
      expect(t.unit).toBe(m.unit);
      m.years.forEach((y, k) => {
        const x = t.years[k]!;
        expect([x.season, x.kind]).toEqual([y.season, y.kind]);
        if (y.salary === null) expect(x.salary).toBeNull();
        else expect(y.salary - x.salary!).toSatisfy((d: number) => d >= 0 && d < 100_000);
      });
    }
  });

  it("reads a player option, a UFA year, two-way and G-League units and dead money (Oklahoma City's rows, Nov 21)", () => {
    const head = "<h1 class=\"tc-page-header__title\">Oklahoma City Thunder <em>Cap Table</em></h1><table class=\"tc-table\"><thead><tr><th>Player</th><th>Pos</th><th>Acquired</th><th>2026-27</th><th>2027-28</th><th>2028-29</th><th>2029-30</th><th>2030-31</th><th>2031-32</th><th>2032-33</th><th>2033-34</th><th>2034-35</th><th>2035-36</th><th>Total</th></tr></thead><tbody>";
    const faint = '<td style="color: var(--tc-text-faint)"> — </td>';
    const deadFaint = '<td style="color: #FF6E40"><span style="color: var(--tc-text-faint)">—</span></td>';
    const total = (v: string) => `<td style="color: var(--tc-amber)"> ${v} <div style="color: var(--tc-text-mid)">1p</div> </td>`;
    const okc = parseCapTablePage(`${head}<tr><td colspan="14" style="color: var(--tc-cyan)">Main Roster</td></tr>
      <tr> <td> <a href="/nba/player/d3067d2d-fefe-4b24-a6a1-db425c111134">DeAnthony Melton</a> </td> <td>G</td> <td style="color: var(--tc-text-mid)">—</td> <td style="color: var(--tc-cyan-soft)"> $14.2M </td> <td style="color: #F2851F"> $14.9M </td> <td style="color: #3FA34D"> UFA </td> ${faint.repeat(7)} <td> $29,160,000 </td> </tr>
      <tr> <td colspan="14" style="color: #FF6E40">Dead Money</td> </tr>
      <tr> <td>Jaden Ivey <span class="tc-tag" style="color: #FF6E40">DEAD</span></td> <td></td> <td style="color: var(--tc-text-mid)">Dead Cap</td> <td style="color: #FF6E40">$22,000,000</td> <td style="color: #FF6E40">$23,100,000</td> <td style="color: #FF6E40">$24,200,000</td> <td style="color: #FF6E40">$25,300,000</td> ${deadFaint.repeat(6)} <td style="color: #FF6E40">$94,600,000</td> </tr>
      <tr> <td style="color: var(--tc-amber)">Year Total</td> <td></td> <td style="color: var(--tc-text-dim)">PLAYERS&nbsp;↓</td> ${total("$187,305,370")}${total("$213,947,993")}${total("—").repeat(8)} <td></td> </tr>
      <tr><td colspan="14" style="color: var(--tc-cyan)">Two-Way <span style="color: var(--tc-text-dim)">— off-cap, except the cap-hold year (the final, green year), which counts toward the cap and is included in the Year Total</span></td></tr>
      <tr> <td> <a href="/nba/player/b9f6eca5-7c6b-4ae3-8447-13e3e23af79c">Brandon Williams</a> <span class="tc-tag tc-tag--cyan">2W</span> </td> <td>G</td> <td style="color: var(--tc-text-mid)">—</td> <td style="color: var(--tc-cyan-soft)"> $1.9M </td> <td style="color: #3FA34D"> $1.9M </td> ${faint.repeat(8)} <td> $3,960,000 </td> </tr>
      </tbody></table>`);
    expect(okc.team).toBe("Oklahoma City Thunder");
    expect(okc.units.map((u) => [u.unit, u.title, u.contracts.map((x) => x.name)])).toEqual([["active", "Main Roster", ["DeAnthony Melton"]], ["two-way", "Two-Way", ["Brandon Williams"]]]);
    const melton = okc.units[0]!.contracts[0]!;
    expect(melton.years.slice(0, 3)).toEqual([{ season: "2026-27", salary: 14.2 * M }, { season: "2027-28", salary: 14.9 * M, kind: "player-option" }, { season: "2028-29", salary: null, kind: "ufa-year" }]);
    const owed: Array<{ season: string; salary: number | null }> = [22, 23.1, 24.2, 25.3].map((v, k) => ({ season: `20${26 + k}-${27 + k}`, salary: Math.round(v * M) }));
    for (const season of ["2030-31", "2031-32", "2032-33", "2033-34", "2034-35", "2035-36"]) owed.push({ season, salary: null });
    expect(okc.deadMoney).toEqual([{ name: "Jaden Ivey", years: owed }]);
    expect(okc.units[1]!.contracts[0]!.years[1]).toEqual({ season: "2027-28", salary: 1.9 * M, kind: "cap-hold" });
    expect(okc.payroll).toBe(187_305_370);
    // An excerpt: its rows cannot add up to the page's Year Total, and the check says so.
    expect(okc.check).toMatchObject({ ok: false, contracts: 2, listed: 36_200_000, yearTotal: 187_305_370 });
    expect(okc.check!.problems).toEqual(["the rows add up to $36,200,000, the Year Total says $187,305,370"]);
  });

  it("counts a two-way in his cap-hold year in the season's Year Total, as the legend says (Brooklyn's table, Nov 21)", () => {
    const head = "<h1 class=\"tc-page-header__title\">Brooklyn Nets <em>Cap Table</em></h1><table class=\"tc-table\"><thead><tr><th>Player</th><th>Pos</th><th>Acquired</th><th>2026-27</th><th>2027-28</th><th>2028-29</th><th>2029-30</th><th>2030-31</th><th>2031-32</th><th>2032-33</th><th>2033-34</th><th>2034-35</th><th>2035-36</th><th>Total</th></tr></thead><tbody>";
    const faint = '<td style="color: var(--tc-text-faint)"> — </td>';
    const total = (v: string) => `<td style="color: var(--tc-amber)"> ${v} <div style="color: var(--tc-text-mid)">1p</div> </td>`;
    const page = (yearTotal: string) =>
      parseCapTablePage(`${head}<tr><td colspan="14" style="color: var(--tc-cyan)">Main Roster</td></tr>
      <tr> <td> <a href="/nba/player/aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa">Main Man</a> </td> <td>G</td> <td style="color: var(--tc-text-mid)">—</td> <td style="color: var(--tc-cyan-soft)"> $10.0M </td> ${faint.repeat(9)} <td> $10,000,000 </td> </tr>
      <tr> <td style="color: var(--tc-amber)">Year Total</td> <td></td> <td style="color: var(--tc-text-dim)">PLAYERS&nbsp;↓</td> ${total(yearTotal)}${total("—").repeat(9)} <td></td> </tr>
      <tr><td colspan="14" style="color: var(--tc-cyan)">Two-Way <span style="color: var(--tc-text-dim)">— off-cap, except the cap-hold year (the final, green year), which counts toward the cap and is included in the Year Total</span></td></tr>
      <tr> <td> <a href="/nba/player/bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb">Justin Minaya</a> <span class="tc-tag tc-tag--cyan">2W</span> </td> <td>F</td> <td style="color: var(--tc-text-mid)">—</td> <td style="color: #3FA34D"> $1.8M </td> ${faint.repeat(9)} <td> $1,850,000 </td> </tr>
      <tr> <td> <a href="/nba/player/cccccccc-1111-4111-8111-cccccccccccc">Isaac Jones</a> <span class="tc-tag tc-tag--cyan">2W</span> </td> <td>F</td> <td style="color: var(--tc-text-mid)">—</td> <td style="color: var(--tc-cyan-soft)"> $1.9M </td> <td style="color: #3FA34D"> $1.9M </td> ${faint.repeat(8)} <td> $3,800,000 </td> </tr>
      </tbody></table>`);
    // $10.0M on the main roster and Minaya's $1.85M hold this season; Isaac Jones's two-way salary is off the cap.
    const ok = page("$11,850,000");
    expect(ok.units.find((u) => u.unit === "two-way")!.contracts[0]!.years[0]).toEqual({ season: "2026-27", salary: 1.8 * M, kind: "cap-hold" });
    expect(ok.check).toMatchObject({ ok: true, listed: 11_800_000, yearTotal: 11_850_000 });
    // Jones's salary counted too would be too much.
    expect(page("$13,750,000").check!.ok).toBe(false);
  });

  it("reads money as the cap table prints it", () => {
    expect(capTableDollars(" $24.1M ")).toBe(24_100_000);
    expect(capTableDollars("$950K")).toBe(950_000);
    expect(capTableDollars("$22,000,000")).toBe(22_000_000);
    expect(capTableDollars(" UFA ")).toBeNull();
    expect(capTableDollars("—")).toBeNull();
  });

  it("finds nothing on a page that is not a cap table, and says so", () => {
    const none = parseCapTablePage(myTeam);
    expect(none.units).toEqual([]);
    expect(none.check).toBeUndefined();
  });
});

describe("parseRostersPage on the real League Index cards (Oct 30 2026, the Southeast Division)", () => {
  const page = parseRostersPage(southeast, SOUTHEAST);

  it("reads every card: name, code, roster uuid, the shown count and total, this season's salaries", () => {
    expect(page).toMatchObject({ layout: "cards", season: "2026-27", unassigned: 0, verified: true });
    expect(page.teams.map((t) => [t.name, t.abbrev, t.contracts.length, t.shownPlayers, t.payroll, t.listed])).toEqual([
      ["Atlanta Hawks", "ATL", 17, 17, 199_446_757, 211_447_837],
      ["Charlotte Hornets", "CHA", 18, 18, 148_857_702, 157_625_142],
      ["Miami Heat", "MIA", 18, 18, 200_954_621, 204_954_621],
      ["Orlando Magic", "ORL", 16, 16, 240_433_888, 244_413_888],
      ["Washington Wizards", "WAS", 21, 21, 202_857_478, 215_709_758],
    ]);
    const atl = page.teams[0]!;
    expect(atl.teamId).toBe("11111111-1111-1111-1111-aaaaaaaa0011");
    expect(atl.contracts[0]).toEqual({ id: "78357d86-e8f5-4cce-86f1-bf99f9d76b2f", name: "Isaiah Jackson", position: "C", tags: [], unit: "active", salary: 15_250_000, years: [{ season: "2026-27", salary: 15_250_000 }] });
    expect(atl.contracts.find((c) => c.name === "Precious Achiuwa")?.position).toBe("F,C");
  });

  it("reads a G-League Contract row as the G-League unit with no salary", () => {
    const was = page.teams.find((t) => t.name === "Washington Wizards")!;
    expect(was.contracts.filter((c) => c.unit === "g-league").map((c) => [c.name, c.salary, c.tags])).toEqual([
      ["Blake Hinson", null, ["G-League Contract"]],
      ["Jalen Slawson", null, ["G-League Contract"]],
    ]);
    expect(page.teams.find((t) => t.name === "Miami Heat")!.contracts.find((c) => c.name === "Tre Donaldson")).toMatchObject({ unit: "g-league", salary: null });
  });

  it("the Hawks' card total is My Team's payroll; the gap is the G-League unit's salaries, listed but left out", () => {
    const mine = parseMyTeamPage(myTeam);
    const atl = page.teams[0]!;
    expect(atl.payroll).toBe(mine.payroll);
    const gl = mine.units.filter((u) => u.unit === "g-league").flatMap((u) => u.contracts);
    expect(atl.listed! - atl.payroll!).toBe(gl.reduce((s, c) => s + (c.salary ?? 0), 0));
    // Every card salary equals My Team's this-season salary for the same player.
    const mineByName = new Map(mine.units.flatMap((u) => u.contracts).map((c) => [c.name, c.salary]));
    expect(atl.contracts.every((c) => mineByName.get(c.name) === c.salary)).toBe(true);
  });

  it("is not verified when a franchise is missing or a card's rows do not match its count", () => {
    expect(parseRostersPage(southeast).verified).toBe(false);
    const short = southeast.replace(/<div> <a href="\/nba\/player\/78357d86[^]*?<\/div> /, "");
    const p = parseRostersPage(short, SOUTHEAST);
    expect(p.teams[0]!.contracts).toHaveLength(16);
    expect(p.verified).toBe(false);
    const renamed = parseRostersPage(southeast.replace(">Miami Heat<", ">Miami Vice<"), SOUTHEAST);
    expect(renamed.unassigned).toBe(18);
    expect(renamed.verified).toBe(false);
  });

  it("is not verified when a salary or a card's total does not read, or a franchise has two cards; unknown stays null (audit BUG-018)", () => {
    expect(page.problems).toBeUndefined();
    // A salary in another form, and a contract label other than "G-League Contract": null (never $0), and not verified.
    for (const pay of ["$15.25M", "Two-Way Contract"]) {
      const p = parseRostersPage(southeast.replace("<span>$15,250,000</span>", `<span>${pay}</span>`), SOUTHEAST);
      const atl = p.teams.find((t) => t.name === "Atlanta Hawks")!;
      const jackson = atl.contracts.find((c) => c.name === "Isaiah Jackson")!;
      expect(jackson).toMatchObject({ salary: null, unit: "active" });
      expect(atl.contracts).toHaveLength(17); // the count check alone still passes
      expect(atl.listed).toBeUndefined(); // no sum with a hole in it
      expect(p.verified).toBe(false);
      expect(p.problems).toEqual(["Atlanta Hawks: no salary read for Isaiah Jackson"]);
    }
    // A card without its season total.
    const noTotal = parseRostersPage(southeast.replace("<span>2026 total: $199,446,757</span>", ""), SOUTHEAST);
    expect(noTotal.teams.find((t) => t.name === "Atlanta Hawks")!.payroll).toBeUndefined();
    expect(noTotal.verified).toBe(false);
    expect(noTotal.problems).toEqual(["Atlanta Hawks: no season total read on the card"]);
    // A second Atlanta card: the first is kept, not overwritten, and the read does not check out.
    const first = southeast.match(/<article class="tc-franchise[^]*?<\/article>/)![0];
    const second = first.replace("<span>$15,250,000</span>", "<span>$1</span>");
    const dup = parseRostersPage(southeast.replace("</article>", `</article> ${second}`), SOUTHEAST);
    expect(dup.teams).toHaveLength(5);
    expect(dup.teams.find((t) => t.name === "Atlanta Hawks")!.contracts[0]!.salary).toBe(15_250_000);
    expect(dup.verified).toBe(false);
    expect(dup.problems).toEqual(["Atlanta Hawks: a second card (the first is kept)"]);
  });
});

describe("parseRostersPage without cards (the earlier guess: a synthetic page shaped like My Team's units)", () => {
  const row = (id: string, name: string, team: string, pos: string, ...amounts: string[]) =>
    `<tr><td>01</td><td><a href="/nba/player/${id}">${name}</a><span>${team}</span></td><td><span class="tc-tag">${pos}</span></td>${amounts.map((a) => `<td>${a}</td>`).join("")}</tr>`;
  const head = `<thead><tr><th>#</th><th>Player</th><th>Pos</th><th>'26-'27</th><th>'27-'28</th></tr></thead>`;
  const html = `<html><body><main>
    <section><h2><a href="/nba/team/11111111-1111-1111-1111-aaaaaaaa0002/cap-table">Boston Celtics</a></h2>
      <table class="tc-table">${head}<tbody>${row("00000000-0000-0000-0000-000000000001", "Jayson Tatum", "BOS", "F", "$54,126,450", "$58,456,566")}${row("00000000-0000-0000-0000-000000000002", "Derrick White", "BOS", "G", "$28,100,000", "$30,000,000")}</tbody></table>
      <section class="tc-unit"><div class="tc-unit__head"><span class="tc-unit__id">GL</span><span class="tc-unit__title">G-League Unit</span></div>
      <table class="tc-table">${head}<tbody>${row("00000000-0000-0000-0000-000000000003", "Some Rookie", "BOS", "G", "$1,500,000", "—")}</tbody></table></section>
    </section>
    <section><h2>LA Clippers</h2><table class="tc-table">${head}<tbody>${row("00000000-0000-0000-0000-000000000004", "Kawhi Leonard", "LAC", "F", "$50,000,000", "—")}</tbody></table></section>
  </main></body></html>`;

  it("puts each player under the franchise heading above him, with the unit and this season's salary", () => {
    const page = parseRostersPage(html);
    expect(page.verified).toBe(false);
    expect(page.unassigned).toBe(0);
    expect(page.teams.map((t) => t.name)).toEqual(["Boston Celtics", "LA Clippers"]);
    const bos = page.teams[0]!;
    expect(bos.teamId).toBe("11111111-1111-1111-1111-aaaaaaaa0002");
    expect(bos.contracts.map((c) => [c.name, c.unit, c.salary])).toEqual([
      ["Jayson Tatum", "active", 54_126_450],
      ["Derrick White", "active", 28_100_000],
      ["Some Rookie", "g-league", 1_500_000],
    ]);
    expect(page.teams[1]!.contracts[0]).toMatchObject({ name: "Kawhi Leonard", salary: 50_000_000, nbaTeam: "LAC" });
  });

  it("reads Kyle's My Team page as one franchise block without inventing others", () => {
    const page = parseRostersPage(myTeam);
    expect(page.teams.map((t) => t.name)).toEqual(["Atlanta Hawks"]);
    expect(page.teams[0]!.contracts).toHaveLength(17);
  });
});
