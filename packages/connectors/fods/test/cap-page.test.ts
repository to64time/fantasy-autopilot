import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FodsCapPageError, dollars, parseCapTablePage, parseMyTeamPage, parseRostersPage } from "../src/index";

const root = join(import.meta.dirname, "../../../..");
const myTeam = readFileSync(join(root, "fixtures/hawks/fods/my-team-2026-10-20.html"), "utf8");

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

  it("refuses a page with no active unit", () => {
    expect(() => parseMyTeamPage("<html><body><h1>Sign in</h1></body></html>")).toThrow(FodsCapPageError);
  });

  it("reads My Team itself as a cap table (the same units)", () => {
    expect(parseCapTablePage(myTeam).payroll).toBe(199_446_757);
  });
});

describe("parseRostersPage (unverified: a synthetic page shaped like My Team's units)", () => {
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
