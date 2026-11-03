import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FodsCapPageError, dollars, parseCapTablePage, parseMyTeamPage, parseRostersPage } from "../src/index";

const root = join(import.meta.dirname, "../../../..");
const myTeam = readFileSync(join(root, "fixtures/hawks/fods/my-team-2026-10-20.html"), "utf8");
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

  it("reads My Team itself as a cap table (the same units)", () => {
    expect(parseCapTablePage(myTeam).payroll).toBe(199_446_757);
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
