import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LoginRequiredError, PICK_LEDGER_URL, RecordedBrowser, parseLedgerTerms, parsePickLedgerPage, pickLedgerProblem, readPickLedger } from "../src/index";

const html = readFileSync(new URL("../../../../fixtures/hawks/fods/pick-ledger-2026-12-21-rebuilt.html", import.meta.url), "utf8");

describe("FODS's pick ledger page", () => {
  const page = parsePickLedgerPage(html);
  const find = (year: number, round: 1 | 2, from: string) => page.picks.find((p) => p.year === year && p.round === round && p.from === from);

  it("reads every row, the owner, the ACQUIRED tag and the status tags", () => {
    expect(page.picks).toHaveLength(83);
    expect(page.encumbrances).toBe(8);
    expect(pickLedgerProblem(page)).toBeUndefined();
    expect(find(2027, 1, "ATL")).toEqual({ year: 2027, round: 1, from: "ATL", owner: "Atlanta Hawks", acquired: false, tradeable: true, stepien: false, swap: false, protected: false, frozen: false, tags: ["✓ TRADEABLE"], terms: "Unencumbered", parsed: [{ kind: "none" }] });
    expect(find(2027, 1, "CLE")).toMatchObject({ owner: "Atlanta Hawks", acquired: true, tradeable: true });
    expect(find(2027, 1, "BRK")).toMatchObject({ stepien: true, tradeable: false });
    expect(find(2027, 2, "ATL")).toMatchObject({ tradeable: false, tags: [], parsed: [{ kind: "none" }] });
    expect(page.picks.filter((p) => p.owner === "Atlanta Hawks" && p.round === 1).map((p) => `${p.year} ${p.from}`)).toEqual(["2027 ATL", "2027 CLE", "2027 LAC", "2027 MIA", "2028 ATL", "2028 MIA", "2028 MIN", "2028 WSH", "2029 ATL", "2029 LAC", "2030 ATL", "2031 ATL", "2031 LAL", "2032 ATL", "2033 ATL"]);
  });

  it("reads swaps, protections, frozen backups and the lottery's limits", () => {
    expect(find(2027, 1, "MEM")).toMatchObject({ owner: "Los Angeles Lakers", swap: true, parsed: [{ kind: "swap", receiver: "LAL", gets: "worse", picks: ["MEM", "NYK"] }] });
    // The terms write New Orleans as NOP; the pick column as NO.
    expect(find(2029, 1, "NO")?.parsed).toEqual([{ kind: "swap", receiver: "NO", gets: "worse", picks: ["MEM", "NO"], text: "Swap: NOP receives least favorable of MEM/NOP." }]);
    expect(find(2029, 1, "POR")).toMatchObject({
      owner: "New Orleans Pelicans",
      protected: true,
      tradeable: true,
      parsed: [{ kind: "protected", top: 3, from: "POR", to: "NO", else: { year: 2030, round: 1, from: "POR", unprotected: true } }],
    });
    expect(find(2030, 1, "POR")).toMatchObject({ frozen: true, tradeable: false, parsed: [{ kind: "conditional", to: "NO" }] });
    expect(find(2027, 1, "BOS")?.parsed).toEqual([{ kind: "lottery-limit", noFirst: true, noTop: 5, text: "Cannot be #1 or top 5 (consecutive-draft lottery rule)" }]);
    expect(find(2027, 1, "HOU")?.parsed).toEqual([{ kind: "lottery-limit", noFirst: false, noTop: 5, text: "Cannot be top 5 (consecutive-draft lottery rule)" }]);
    expect(find(2027, 2, "MEM")).toMatchObject({ owner: "Milwaukee Bucks", parsed: [{ kind: "swap", gets: "worse", picks: ["MEM", "SAC"] }] });
  });

  it("reads the audit log", () => {
    expect(page.events).toEqual([{ at: "Dec 17, 2026", pick: "2030 R1 (DEN)", event: "Traded", teams: "DAL → LAC", details: "Trade approved by the commissioner." }]);
  });

  it("keeps a sentence it does not know as text, never a guess", () => {
    expect(parseLedgerTerms("Swap on swap: LAL's rights conveyed to DAL.")).toEqual([{ kind: "other", text: "Swap on swap: LAL's rights conveyed to DAL." }]);
    expect(parseLedgerTerms("Top-10 protected (from ATL to DAL); if protected, carries over unprotected to 2029 1st (ATL). Swap: DAL receives most favorable of ATL/DAL.")).toEqual([
      { kind: "swap", receiver: "DAL", gets: "better", picks: ["ATL", "DAL"], text: "Swap: DAL receives most favorable of ATL/DAL." },
      { kind: "protected", top: 10, from: "ATL", to: "DAL", else: { year: 2029, round: 1, from: "ATL", unprotected: true }, text: "Top-10 protected (from ATL to DAL); if protected, carries over unprotected to 2029 1st (ATL)." },
    ]);
    expect(parseLedgerTerms("")).toEqual([]);
  });

  it("says when a page does not add up: no rows, a pick twice, or a count that disagrees", () => {
    expect(pickLedgerProblem({ picks: [], events: [] })).toMatch(/no picks/);
    const twice = { ...page, picks: [...page.picks, page.picks[0]!] };
    expect(pickLedgerProblem(twice)).toMatch(/twice/);
    expect(pickLedgerProblem({ ...page, encumbrances: 9 })).toBe("the Pick Ledger counts 9 encumbrances, the rows read 1 protection and 7 swaps");
  });

  it("reads the page through the browser, and stops on a sign-in page", async () => {
    const ok = await readPickLedger(new RecordedBrowser({ [PICK_LEDGER_URL]: html }));
    expect(ok.error).toBeUndefined();
    expect(ok.page?.picks).toHaveLength(83);
    const login = '<html><body><form action="/login" method="post"><input type="password" name="password"></form></body></html>';
    await expect(readPickLedger(new RecordedBrowser({ [PICK_LEDGER_URL]: login }))).rejects.toBeInstanceOf(LoginRequiredError);
    const empty = await readPickLedger(new RecordedBrowser({ [PICK_LEDGER_URL]: "<html><body><a href='/logout'>out</a></body></html>" }));
    expect(empty.error).toMatch(/no picks/);
    expect(empty.page).toBeUndefined();
  });
});
