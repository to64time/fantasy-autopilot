import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FODS_ORIGIN, type FodsWriteKind, WRITE_FIELDS, WRITE_PATHS, assertAllowedWrite } from "../src/browser";

/**
 * Property tests for the FODS write gate (audit H-13): the examples in the other tests cover the paths someone thought
 * of; these cover the ones nobody did. The lists below are written by hand, apart from the gate's own tables.
 */
const UUID = "1db017ca-548e-4e3c-a419-863e4981d64d";
const ALLOWED: Record<FodsWriteKind, string[]> = {
  lineup: ["/nba/lineup/submit"],
  "gleague-bid": ["/nba/gleague-fa/bid"],
  "two-way": [`/nba/player/${UUID}/two-way`],
  "fa-offer": ["/nba/offers/submit"],
  "gleague-waive": ["/nba/waive"],
  "baseball-lineup": ["/baseball/lineup/submit"],
  "baseball-roster-move": ["option", "26man", "40man", "il", "activate"].map((m) => `/baseball/roster/move/${m}`),
  "baseball-bid": ["/baseball/bid"],
  "baseball-restructure": ["/baseball/restructure"],
};
const KINDS = Object.keys(ALLOWED) as FodsWriteKind[];
const EVERY_ALLOWED = new Set(Object.values(ALLOWED).flat());
/** Commissioner tools and money moves the gate must refuse whatever kinds the caller names. */
const NEVER = [
  "/admin", "/admin/users", `/nba/player/${UUID}/drop`, `/nba/player/${UUID}/g-league`, `/nba/player/${UUID}/active`, `/nba/player/${UUID}/contract`,
  "/nba/gleague-fa/toggle", "/nba/gleague-fa/exclude", "/nba/key-dates", `/nba/offers/${UUID}/withdraw`, `/nba/offers/${UUID}/accept`, `/nba/fa/${UUID}/race/join`,
  "/baseball/roster/move/dfa", "/baseball/roster/move/waive", "/baseball/roster/move/restricted", "/baseball/extension", "/baseball/real-life-extension/offer",
];
const passes = (url: string, kinds: readonly FodsWriteKind[], fields?: readonly string[] | null) => {
  try {
    assertAllowedWrite(url, kinds, fields);
    return true;
  } catch {
    return false;
  }
};
const kindsArb = fc.subarray(KINDS);
const junk = fc.string({ unit: fc.constantFrom(..."abz09/.-_%?#&=:;@ \\AZ".split("")), maxLength: 24 });

describe("the FODS write gate, by property (audit H-13)", () => {
  it("the gate's table and this file's list name the same kinds", () => {
    expect(Object.keys(WRITE_PATHS).sort()).toEqual([...KINDS].sort());
    expect(Object.keys(WRITE_FIELDS).sort()).toEqual([...KINDS].sort());
  });

  it("whatever is asked, a POST that passes goes to FODS, to one of the listed paths of a kind the caller named, with no query", () => {
    const url = fc.oneof(
      junk,
      junk.map((s) => `/${s}`),
      fc.tuple(fc.constantFrom(...EVERY_ALLOWED), junk).map(([p, s]) => p + s),
      fc.tuple(junk, fc.constantFrom(...EVERY_ALLOWED)).map(([s, p]) => s + p),
      fc.tuple(fc.constantFrom(...EVERY_ALLOWED), junk).map(([p, s]) => `${FODS_ORIGIN}${p}${s}`),
      fc.tuple(fc.constantFrom("https://evil.example", "http://frontofficedynastysports.com", "https://frontofficedynastysports.com.evil.example", "//evil.example"), fc.constantFrom(...EVERY_ALLOWED)).map(([o, p]) => o + p),
      fc.constantFrom(...EVERY_ALLOWED).map((p) => p.toUpperCase()),
      fc.webUrl(),
    );
    fc.assert(
      fc.property(url, kindsArb, (u, kinds) => {
        if (!passes(u, kinds)) return;
        const parsed = new URL(u, FODS_ORIGIN);
        expect(parsed.origin).toBe(FODS_ORIGIN);
        expect(parsed.search + parsed.hash).toBe("");
        expect(kinds.flatMap((k) => ALLOWED[k])).toContain(parsed.pathname);
      }),
      { numRuns: 3000 },
    );
  });

  it("every listed path passes for its own kind and for no set of kinds without it", () => {
    fc.assert(
      fc.property(fc.constantFrom(...KINDS), kindsArb, (kind, others) => {
        for (const p of ALLOWED[kind]) {
          expect(passes(p, [kind])).toBe(true);
          expect(passes(`${FODS_ORIGIN}${p}`, [kind])).toBe(true);
          expect(passes(p, others.filter((k) => k !== kind))).toBe(false);
        }
      }),
    );
    // Only the lineup with no kinds named.
    for (const p of EVERY_ALLOWED) expect(passes(p, undefined as unknown as FodsWriteKind[])).toBe(p === "/nba/lineup/submit");
  });

  it("a commissioner tool or a money move never passes, with every kind named, in any letter case", () => {
    fc.assert(
      fc.property(fc.constantFrom(...NEVER), fc.boolean(), junk, (p, upper, tail) => {
        expect(passes(upper ? p.toUpperCase() : p, KINDS)).toBe(false);
        expect(passes(`${p}${tail}`, KINDS)).toBe(false);
      }),
    );
  });

  it("a field the form does not have is refused, and a body that is not a form too", () => {
    const fieldOf = (k: FodsWriteKind) => WRITE_FIELDS[k].filter((f): f is string => typeof f === "string");
    fc.assert(
      fc.property(fc.constantFrom(...KINDS), fc.string({ minLength: 1, maxLength: 20 }), (kind, stray) => {
        const p = ALLOWED[kind][0]!;
        const own = fieldOf(kind);
        expect(passes(p, [kind], own)).toBe(true);
        expect(passes(p, [kind], null)).toBe(false);
        const known = WRITE_FIELDS[kind].some((f) => (typeof f === "string" ? f === stray : f.test(stray)));
        expect(passes(p, [kind], [...own, stray])).toBe(known);
      }),
      { numRuns: 500 },
    );
    // Another form's switch on an allowed path (FODS's MiLB signing is /baseball/bid with `milb`).
    expect(passes("/baseball/bid", ["baseball-bid"], ["player_id", "years", "aav", "milb"])).toBe(false);
  });
});
