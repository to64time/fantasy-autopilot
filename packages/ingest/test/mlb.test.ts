import { describe, expect, it } from "vitest";
import { withDerivedMlbStats, dataFrameRows, lahmanPeople, lahmanSeasonLines, mlbSeasonAge, plateAppearances, readRData, SOURCES, termsUnchecked } from "../src";

/** A tiny XDR writer: enough of R's serialization to build test files by hand. */
class W {
  bytes: number[] = [];
  int(v: number) {
    const b = new DataView(new ArrayBuffer(4));
    b.setInt32(0, v, false);
    this.bytes.push(...new Uint8Array(b.buffer));
    return this;
  }
  dbl(v: number) {
    const b = new DataView(new ArrayBuffer(8));
    b.setFloat64(0, v, false);
    this.bytes.push(...new Uint8Array(b.buffer));
    return this;
  }
  str(s: string) {
    this.bytes.push(...new TextEncoder().encode(s));
    return this;
  }
  charsxp(s: string | null) {
    if (s === null) return this.int(9).int(-1);
    const enc = new TextEncoder().encode(s);
    return this.int(0x40009).int(enc.length).str(s);
  }
  sym(name: string) {
    return this.int(1).charsxp(name);
  }
  strsxp(values: Array<string | null>, attr = false) {
    this.int(16 | (attr ? 1 << 9 : 0)).int(values.length);
    for (const v of values) this.charsxp(v);
    return this;
  }
  intsxp(values: Array<number | null>, attr = false) {
    this.int(13 | (attr ? 1 << 9 : 0)).int(values.length);
    for (const v of values) this.int(v === null ? -2147483648 : v);
    return this;
  }
}

const header = (w: W) => w.str("RDX3\n").str("X\n").int(3).int(0x40300).int(0x30500).int(5).str("UTF-8");

function sampleFile(): Uint8Array {
  const w = header(new W());
  // save(df): a pairlist with one tagged item, "df".
  w.int(2 | (1 << 10)).sym("df");
  // The data frame: a list of 3 columns with attributes (object bit set).
  w.int(19 | (1 << 9) | (1 << 8)).int(3);
  w.intsxp([2025, null]);
  w.strsxp(["ohtansh01", null]);
  // A factor column: integer codes with levels and class attributes.
  w.intsxp([2, 1], true);
  w.int(2 | (1 << 10)).sym("levels").strsxp(["AL", "NL"]);
  w.int(2 | (1 << 10)).sym("class").strsxp(["factor"]);
  w.int(254);
  // The data frame's attributes: names, class (the "class" symbol again, as a reference), row.names.
  w.int(2 | (1 << 10)).sym("names").strsxp(["yearID", "playerID", "lgID"]);
  w.int(2 | (1 << 10)).int((3 << 8) | 255).strsxp(["data.frame"]);
  w.int(2 | (1 << 10)).sym("row.names").intsxp([null, -2]);
  w.int(254);
  w.int(254);
  return new Uint8Array(w.bytes);
}

describe("readRData", () => {
  it("reads a saved data frame: integers with NA, strings with NA, factors, a referenced symbol", () => {
    const objs = readRData(sampleFile());
    expect(Object.keys(objs)).toEqual(["df"]);
    expect(dataFrameRows(objs.df!)).toEqual([
      { yearID: 2025, playerID: "ohtansh01", lgID: "NL" },
      { yearID: null, playerID: null, lgID: "AL" },
    ]);
  });

  it("reads doubles and ALTREP compact sequences", () => {
    const w = header(new W());
    w.int(2 | (1 << 10)).sym("x");
    w.int(19 | (1 << 9) | (1 << 8)).int(2);
    w.int(14).int(2).dbl(1.5).dbl(Number.NaN);
    // compact_intseq 1..2: info pairlist (class, package, type), state c(n, start, step), attributes NULL.
    w.int(238);
    w.int(2).sym("compact_intseq").int(2).sym("base").int(2).intsxp([13]).int(254);
    w.int(14).int(3).dbl(2).dbl(1).dbl(1);
    w.int(254);
    w.int(2 | (1 << 10)).sym("names").strsxp(["era", "n"]);
    w.int(2 | (1 << 10)).sym("class").strsxp(["data.frame"]);
    w.int(254);
    w.int(254);
    expect(dataFrameRows(readRData(new Uint8Array(w.bytes)).x!)).toEqual([
      { era: 1.5, n: 1 },
      { era: null, n: 2 },
    ]);
  });

  it("refuses a format it does not read", () => {
    expect(() => readRData(new TextEncoder().encode("RDX3\nA\n"))).toThrow(/XDR/);
  });
});

describe("Lahman season lines", () => {
  const batting = [
    { playerID: "smithjo01", yearID: 2024, stint: 1, teamID: "NYA", G: 50, AB: 180, R: 20, H: 50, X2B: 10, X3B: 1, HR: 8, RBI: 30, SB: 2, CS: 1, BB: 15, SO: 40, IBB: 1, HBP: 2, SH: 0, SF: 3, GIDP: 4 },
    { playerID: "smithjo01", yearID: 2024, stint: 2, teamID: "BOS", G: 60, AB: 220, R: 30, H: 60, X2B: 12, X3B: 0, HR: 12, RBI: 40, SB: 0, CS: 0, BB: 20, SO: 50, IBB: 0, HBP: 1, SH: 1, SF: 2, GIDP: 5 },
    { playerID: "oldguy01", yearID: 1990, stint: 1, teamID: "NYA", G: 10, AB: 30, R: 1, H: 5, X2B: 0, X3B: 0, HR: 0, RBI: 1, SB: 0, CS: 0, BB: 1, SO: 5, IBB: 0, HBP: 0, SH: 0, SF: 0, GIDP: 0 },
  ];
  const pitching = [{ playerID: "acepi01", yearID: 2024, stint: 1, teamID: "NYA", W: 10, L: 5, G: 30, GS: 30, CG: 1, SHO: 0, SV: 0, IPouts: 540, H: 150, ER: 60, HR: 18, BB: 45, SO: 200, IBB: 2, WP: 3, HBP: 6, BK: 0, BFP: 750, GF: 0, R: 65 }];
  const appearances: Array<Record<string, string | number>> = [
    { yearID: 2024, playerID: "smithjo01", teamID: "NYA", G_all: 50, G_p: 0, G_c: 0, G_1b: 45, G_dh: 5 },
    { yearID: 2024, playerID: "smithjo01", teamID: "BOS", G_all: 60, G_p: 0, G_1b: 60 },
    { yearID: 2024, playerID: "acepi01", teamID: "NYA", G_all: 30, G_p: 30 },
  ];

  it("sums stints in order, derives singles and PA, keeps positions, drops earlier seasons", () => {
    const lines = lahmanSeasonLines({ Batting: batting, Pitching: pitching, Appearances: appearances }, 2000);
    expect(lines.map((l) => l.playerId)).toEqual(["acepi01", "smithjo01"]);
    const smith = lines.find((l) => l.playerId === "smithjo01")!;
    expect(smith.teams).toEqual(["NYA", "BOS"]);
    expect(smith.team).toBe("BOS");
    expect(smith.games).toBe(110);
    expect(smith.positions).toEqual({ "1b": 105, dh: 5 });
    expect(smith.bat).toMatchObject({ b_h: 110, b_2b: 22, b_3b: 1, b_hr: 20, b_1b: 67, b_bb: 35, b_ibb: 1, b_pa: 400 + 35 + 3 + 1 + 5 });
    expect(smith.bat!.b_pa).toBe(plateAppearances(smith.bat!));
    expect(smith.pit).toBeNull();
    const ace = lines.find((l) => l.playerId === "acepi01")!;
    expect(ace.bat).toBeNull();
    expect(ace.pit).toMatchObject({ p_outs: 540, p_bf: 750, p_so: 200, p_gs: 30, p_w: 10 });
  });

  it("people and baseball age (June 30)", () => {
    const people = lahmanPeople([
      { playerID: "a", nameFirst: "Shohei", nameLast: "Ohtani", birthYear: 1994, birthMonth: 7, birthDay: 5, bats: "L", throws: "R", debut: "2018-03-29" },
      { playerID: "b", nameFirst: "X", nameLast: "Y", birthYear: null, birthMonth: null },
    ]);
    expect(people.get("a")!.name).toBe("Shohei Ohtani");
    expect(mlbSeasonAge(people.get("a")!, 2025)).toBe(30);
    expect(mlbSeasonAge({ birthYear: 1994, birthMonth: 6 }, 2025)).toBe(31);
    expect(mlbSeasonAge(people.get("b")!, 2025)).toBeNull();
  });

  it("derived stats: total bases, extra-base hits, net steals, innings", () => {
    expect(withDerivedMlbStats({ b_h: 6, b_1b: 3, b_2b: 1, b_3b: 0, b_hr: 2, b_sb: 2, b_cs: 1 })).toMatchObject({ b_tb: 13, b_xbh: 3, b_nsb: 1 });
    expect(withDerivedMlbStats({ p_outs: 20 }).p_ip).toBeCloseTo(6.667, 3);
    expect(withDerivedMlbStats({ p_outs: 3 })).not.toHaveProperty("b_tb");
  });

  it("the MLB sources carry checked terms", () => {
    for (const k of ["lahmanRData", "chadwickRegister", "mlbStatsApi"] as const) expect(termsUnchecked(SOURCES[k])).toBe(false);
  });
});
