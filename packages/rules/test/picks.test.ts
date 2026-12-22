import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type CapTradeSide, type DraftPick, type PickTerm, checkPickTerm, checkTradeSalary, parsePickTermLabel, pickTermLabel, pickTermOutcomes, pickTermPicks, requireRuleset } from "../src/index";

const root = new URL("../../../", import.meta.url);
const raw = JSON.parse(readFileSync(new URL("leagues/hawks/ruleset.v1.json", root), "utf8"));
const rs = requireRuleset(raw);
const cap = rs.cap!;
const M = 1_000_000;
const pk = (year: number, from: string, round: 1 | 2 = 1): DraftPick => ({ year, round, from });
const side = (team: string, extra: Partial<CapTradeSide> = {}): CapTradeSide => ({ team, payroll: 190 * M, gives: [], ...extra });
const check = (a: CapTradeSide, b: CapTradeSide, date = "2026-12-22") => checkTradeSalary(rs, { date, a, b });

// The Hawks' 1sts on FODS's pick ledger, Dec 21 2026.
const hawks: DraftPick[] = [pk(2027, "ATL"), pk(2027, "CLE"), pk(2027, "LAC"), pk(2027, "MIA"), pk(2028, "ATL"), pk(2028, "MIA"), pk(2028, "MIN"), pk(2028, "WSH"), pk(2029, "ATL"), pk(2029, "LAC"), pk(2030, "ATL"), pk(2031, "ATL"), pk(2031, "LAL"), pk(2032, "ATL"), pk(2033, "ATL"), pk(2028, "ATL", 2), pk(2029, "ATL", 2)];
const thin: DraftPick[] = [2027, 2028, 2029, 2030, 2031, 2032, 2033].map((y) => pk(y, "PHI"));

describe("the ruleset's pick rules", () => {
  it("bars top 12 through top 15 (CBA Pg. 10 (C)), wants a backup that ends, and allows swaps", () => {
    expect(cap.picks.protections?.bannedTop).toEqual({ from: 12, to: 15 });
    expect(cap.picks.protections?.backup.required).toBe(true);
    expect(cap.picks.swaps?.allowed).toBe(true);
    const ids = rs.provisions.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(["pick-protections", "pick-swaps", "pick-lottery-limits", "pick-protection-open-points"]));
    expect(rs.provisions.find((p) => p.id === "pick-protection-open-points")?.status).toBe("ask-commissioner");
  });
});

describe("a term on its own", () => {
  const top = (n: number, backup: PickTerm extends never ? never : Extract<PickTerm, { kind: "protected" }>["else"] = { kind: "nothing" }): PickTerm => ({ kind: "protected", pick: pk(2028, "PHI"), top: n, else: backup });
  it("top 1 to 11 is fine, 12 to 15 is barred, 16 and up is not written", () => {
    for (let n = 1; n <= 11; n++) expect(checkPickTerm(cap, top(n))).toEqual([]);
    for (let n = 12; n <= 15; n++) expect(checkPickTerm(cap, top(n))).toEqual([expect.objectContaining({ level: "illegal", text: expect.stringContaining("top-12 through top-15"), cite: "Pg. 10, Draft Lottery and Rookie Draft (C)" })]);
    expect(checkPickTerm(cap, top(20))).toEqual([expect.objectContaining({ level: "unknown", text: expect.stringContaining("pick-protection-open-points") })]);
    expect(checkPickTerm(cap, top(0))[0]?.level).toBe("illegal");
    expect(checkPickTerm(cap, top(30))[0]?.level).toBe("illegal");
  });
  it("a protected 2nd is not written: unknown, never a guess", () => {
    const t: PickTerm = { kind: "protected", pick: pk(2028, "PHI", 2), top: 5, else: { kind: "nothing" } };
    expect(checkPickTerm(cap, t).map((f) => f.level)).toEqual(["unknown"]);
  });
  it("a chain ends: each protected level a later draft with a backup of its own, no pick twice", () => {
    const ok: PickTerm = { kind: "protected", pick: pk(2028, "PHI"), top: 5, else: { kind: "pick", pick: pk(2029, "PHI"), top: 3, else: { kind: "pick", pick: pk(2030, "PHI") } } };
    expect(checkPickTerm(cap, ok)).toEqual([]);
    const sameYear: PickTerm = { kind: "protected", pick: pk(2028, "PHI"), top: 5, else: { kind: "pick", pick: pk(2028, "MIA"), top: 3, else: { kind: "nothing" } } };
    expect(checkPickTerm(cap, sameYear).map((f) => f.text)).toEqual([expect.stringContaining("must be a later draft than 2028")]);
    const noEnd = { kind: "protected", pick: pk(2028, "PHI"), top: 5, else: { kind: "pick", pick: pk(2029, "PHI"), top: 3 } } as PickTerm;
    expect(checkPickTerm(cap, noEnd).map((f) => f.text)).toEqual([expect.stringContaining("protected again with no backup")]);
    const twice: PickTerm = { kind: "protected", pick: pk(2028, "PHI"), top: 5, else: { kind: "picks", picks: [pk(2028, "PHI")] } };
    expect(checkPickTerm(cap, twice).map((f) => f.text)).toEqual([expect.stringContaining("named twice")]);
    const unprotectedBackupNoMore = { kind: "protected", pick: pk(2028, "PHI"), top: 5, else: { kind: "pick", pick: pk(2029, "PHI"), else: { kind: "nothing" } } } as PickTerm;
    expect(checkPickTerm(cap, unprotectedBackupNoMore).map((f) => f.text)).toEqual([expect.stringContaining("has a backup but no protection")]);
  });
  it("a swap pairs two different picks of one draft and round", () => {
    expect(checkPickTerm(cap, { kind: "swap", pick: pk(2028, "PHI"), with: pk(2028, "ATL") })).toEqual([]);
    expect(checkPickTerm(cap, { kind: "swap", pick: pk(2028, "PHI"), with: pk(2029, "ATL") })[0]?.level).toBe("illegal");
    expect(checkPickTerm(cap, { kind: "swap", pick: pk(2028, "PHI"), with: pk(2028, "ATL", 2) })[0]?.level).toBe("illegal");
    expect(checkPickTerm(cap, { kind: "swap", pick: pk(2028, "PHI"), with: pk(2028, "PHI") })[0]?.level).toBe("illegal");
  });
  it("a ruleset with no pick rules says so: unknown", () => {
    const bare = { ...cap, picks: { yearsOut: 7, stepien: true, source: cap.picks.source } };
    expect(checkPickTerm(bare, top(5))[0]?.level).toBe("unknown");
    expect(checkPickTerm(bare, { kind: "swap", pick: pk(2028, "PHI"), with: pk(2028, "ATL") })[0]?.level).toBe("unknown");
  });
});

describe("names, picks and outcomes", () => {
  const cases: PickTerm[] = [
    { kind: "protected", pick: pk(2028, "PHI"), top: 5, else: { kind: "pick", pick: pk(2029, "PHI") } },
    { kind: "protected", pick: pk(2028, "PHI"), top: 10, else: { kind: "nothing" } },
    { kind: "protected", pick: pk(2028, "PHI"), top: 5, else: { kind: "picks", picks: [pk(2028, "PHI", 2), pk(2029, "PHI", 2)] } },
    { kind: "protected", pick: pk(2029, "POR"), top: 3, else: { kind: "pick", pick: pk(2030, "POR"), top: 1, else: { kind: "nothing" } } },
    { kind: "swap", pick: pk(2028, "PHI"), with: pk(2028, "ATL") },
    { kind: "swap", pick: pk(2027, "MEM", 2), with: pk(2027, "SAC", 2) },
  ];
  it("each name reads back to its term", () => {
    expect(pickTermLabel(cases[0]!)).toBe("2028 1st (PHI) top-5 protected, else 2029 1st (PHI)");
    expect(pickTermLabel(cases[1]!)).toBe("2028 1st (PHI) top-10 protected, else nothing");
    expect(pickTermLabel(cases[2]!)).toBe("2028 1st (PHI) top-5 protected, else 2028 2nd (PHI) + 2029 2nd (PHI)");
    expect(pickTermLabel(cases[3]!)).toBe("2029 1st (POR) top-3 protected, else 2030 1st (POR) top-1 protected, else nothing");
    expect(pickTermLabel(cases[4]!)).toBe("2028 1st swap (better of PHI and ATL)");
    for (const t of cases) expect(parsePickTermLabel(pickTermLabel(t))).toEqual(t);
    expect(parsePickTermLabel("2028 1st (PHI)")).toBeUndefined();
    expect(parsePickTermLabel("2028 1st (PHI) top-5 protected")).toBeUndefined();
  });
  it("names read back for any chain the generator can make", () => {
    const year = fc.integer({ min: 2027, max: 2033 });
    const team = fc.constantFrom("ATL", "PHI", "MIA", "BRK", "GS");
    const term = fc.record({ y: year, t: team, top: fc.integer({ min: 1, max: 11 }), back: fc.constantFrom("nothing", "pick", "seconds") }).map(({ y, t, top, back }): PickTerm => ({
      kind: "protected",
      pick: pk(y, t),
      top,
      else: back === "nothing" ? { kind: "nothing" } : back === "pick" ? { kind: "pick", pick: pk(y + 1, t) } : { kind: "picks", picks: [pk(y, t, 2)] },
    }));
    fc.assert(fc.property(term, (t) => {
      expect(parsePickTermLabel(pickTermLabel(t))).toEqual(t);
    }));
  });
  it("lists every pick the sender might part with, and every way a protection resolves", () => {
    expect(pickTermPicks(cases[0]!)).toEqual([pk(2028, "PHI"), pk(2029, "PHI")]);
    expect(pickTermOutcomes(cases[0]!)).toEqual([[pk(2028, "PHI")], [pk(2029, "PHI")]]);
    expect(pickTermOutcomes(cases[1]!)).toEqual([[pk(2028, "PHI")], []]);
    expect(pickTermOutcomes(cases[3]!)).toEqual([[pk(2029, "POR")], [pk(2030, "POR")], []]);
    expect(pickTermOutcomes(cases[4]!)).toEqual([[]]);
  });
});

describe("terms in a trade", () => {
  it("a protected Hawks 1st with a backup they own is legal", () => {
    const t: PickTerm = { kind: "protected", pick: pk(2030, "ATL"), top: 5, else: { kind: "picks", picks: [pk(2029, "ATL", 2)] } };
    const r = check(side("Me", { ownedPicks: hawks, givesTerms: [t] }), side("Them", { ownedPicks: thin }));
    expect(r.findings.filter((f) => f.level !== "note")).toEqual([]);
    expect(r.verdict).toBe("legal");
  });
  it("every pick of the chain must be the sender's", () => {
    const t: PickTerm = { kind: "protected", pick: pk(2030, "ATL"), top: 5, else: { kind: "pick", pick: pk(2031, "PHI") } };
    const r = check(side("Me", { ownedPicks: hawks, givesTerms: [t] }), side("Them", { ownedPicks: thin }));
    expect(r.verdict).toBe("illegal");
    expect(r.findings.find((f) => f.level === "illegal")?.text).toContain("does not own 2031 1st (PHI)");
  });
  it("a barred protection is illegal in a trade too", () => {
    const t: PickTerm = { kind: "protected", pick: pk(2030, "ATL"), top: 14, else: { kind: "nothing" } };
    expect(check(side("Me", { ownedPicks: hawks, givesTerms: [t] }), side("Them", { ownedPicks: thin })).verdict).toBe("illegal");
  });
  it("Stepien: a gap on every way the protection resolves is illegal, on some ways only unknown", () => {
    // PHI owns one 1st a draft. Its 2028 1st protected with its 2029 1st as the backup: either way one of the two goes,
    // leaving a 1st in the other, so no gap... unless it also sends its 2029 1st plain.
    const backup: PickTerm = { kind: "protected", pick: pk(2028, "PHI"), top: 5, else: { kind: "pick", pick: pk(2030, "PHI") } };
    const someWays = check(side("Them", { ownedPicks: thin, givesPicks: [pk(2029, "PHI")], givesTerms: [backup] }), side("Me", { ownedPicks: hawks }));
    // Conveys: 2028 and 2029 gone (gap 2028-29). Protected: 2029 and 2030 gone (gap 2029-30). A gap either way, but not
    // the same one: each is only some ways.
    const stepien = someWays.findings.filter((f) => f.text.includes("Stepien"));
    expect(stepien.map((f) => f.level)).toEqual(["unknown", "unknown"]);
    expect(stepien[0]?.text).toContain("provision pick-protection-open-points");
    const nothing: PickTerm = { kind: "protected", pick: pk(2028, "PHI"), top: 5, else: { kind: "nothing" } };
    const every = check(side("Them", { ownedPicks: thin, givesPicks: [pk(2029, "PHI")], givesTerms: [nothing] }), side("Me", { ownedPicks: hawks }));
    // Conveys: gap 2028-29; kept: 2028 stays, 2029 gone, 2030 stays: no gap. Only some ways: unknown.
    expect(every.findings.filter((f) => f.text.includes("Stepien")).map((f) => f.level)).toEqual(["unknown"]);
    const plainToo = check(side("Them", { ownedPicks: thin, givesPicks: [pk(2029, "PHI"), pk(2030, "PHI")], givesTerms: [nothing] }), side("Me", { ownedPicks: hawks }));
    // 2029 and 2030 go plain whatever happens: that gap is there every way.
    expect(plainToo.findings.filter((f) => f.level === "illegal" && f.text.includes("2029 or 2030"))).toHaveLength(1);
  });
  it("a swap needs each team to own its pick, and moves nothing for the Stepien rule", () => {
    const sw: PickTerm = { kind: "swap", pick: pk(2028, "ATL"), with: pk(2028, "PHI") };
    const ok = check(side("Me", { ownedPicks: hawks, givesTerms: [sw] }), side("Them", { ownedPicks: thin }));
    expect(ok.verdict).toBe("legal");
    const theirsNotOwned = check(side("Me", { ownedPicks: hawks, givesTerms: [sw] }), side("Them", { ownedPicks: thin.filter((p) => p.year !== 2028) }));
    expect(theirsNotOwned.findings.find((f) => f.level === "illegal")?.text).toBe("Them does not own 2028 1st (PHI) by its pick list: traded away already, or the list is out of date");
    // A team with one 1st a draft can still give a swap: the Stepien rule holds back its 1st, not a swap (CBA Pg. 5).
    const fromThin: PickTerm = { kind: "swap", pick: pk(2029, "PHI"), with: pk(2029, "ATL") };
    expect(check(side("Them", { ownedPicks: thin, givesPicks: [pk(2028, "PHI")], givesTerms: [fromThin] }), side("Me", { ownedPicks: hawks })).verdict).toBe("legal");
  });
  it("a pick sent plain and in a term is sent twice", () => {
    const t: PickTerm = { kind: "protected", pick: pk(2030, "ATL"), top: 5, else: { kind: "nothing" } };
    const r = check(side("Me", { ownedPicks: hawks, givesPicks: [pk(2030, "ATL")], givesTerms: [t] }), side("Them", { ownedPicks: thin }));
    expect(r.findings.some((f) => f.level === "illegal" && f.text.includes("twice"))).toBe(true);
  });
  it("the chain's picks keep the horizon and the apron #2 freeze", () => {
    const far: PickTerm = { kind: "protected", pick: pk(2033, "ATL"), top: 5, else: { kind: "pick", pick: pk(2034, "ATL") } };
    expect(check(side("Me", { ownedPicks: hawks, givesTerms: [far] }), side("Them", { ownedPicks: thin })).findings.some((f) => f.level === "illegal" && f.text.includes("2034 1st (ATL) is more than 7 drafts out"))).toBe(true);
    const frozen: PickTerm = { kind: "protected", pick: pk(2032, "ATL"), top: 5, else: { kind: "pick", pick: pk(2033, "ATL") } };
    const r = check(side("Me", { payroll: 230 * M, ownedPicks: hawks, givesTerms: [frozen] }), side("Them", { ownedPicks: thin }));
    expect(r.findings.some((f) => f.level === "illegal" && f.text.includes("2033 1st (ATL) cannot go"))).toBe(true);
  });
});
