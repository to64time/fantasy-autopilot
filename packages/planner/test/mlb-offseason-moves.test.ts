/**
 * Gwinnett's offseason autopilot: which moves are due, on the plan of Dec 11 2026 (fixtures/baseball/
 * offseason-moves-2026-12-11.json, the file as PR #251 shipped it) and FODS's numbers of Dec 10-11 2026 (2027 Total
 * Payroll $217,373,067; Woodruff's and Cole's contracts as FODS shows them). The live bid list
 * (leagues/baseball/offseason-moves.json) is rewritten by `fa-mlb bids`; it is checked here only for its shape, and the
 * audit's B-04 cases run on the list of Dec 16 2026 (fixtures/baseball/offseason-moves-2026-12-16.json).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type LedgerBid, type MarketEntry, type OffseasonMovesPlan, type OffseasonState, bidsOut, commitmentText, offseasonMovesPush, payrollWithBid, planOffseasonMoves, tenderDeadlineFrom, tenderNotice, tenderPush, validateOffseasonMovesPlan } from "../src/mlb/offseason-moves";

const raw = JSON.parse(readFileSync(new URL("../../../fixtures/baseball/offseason-moves-2026-12-11.json", import.meta.url), "utf8"));
const live = JSON.parse(readFileSync(new URL("../../../leagues/baseball/offseason-moves.json", import.meta.url), "utf8"));
// The bid list as it stood on Dec 16 2026 (v1 prices, the $264M ceiling): the audit's B-04 case is pinned to it.
const dec16 = JSON.parse(readFileSync(new URL("../../../fixtures/baseball/offseason-moves-2026-12-16.json", import.meta.url), "utf8"));
const plan = validateOffseasonMovesPlan(raw);
const decided = (over: Partial<NonNullable<OffseasonMovesPlan["restructure"]>> = {}): OffseasonMovesPlan => ({ ...plan, restructure: { ...plan.restructure!, decided: true, ...over } });

const NOW = new Date("2027-01-10T17:00:00Z");
const PAYROLL = 217_373_067;
const contracts = {
  brandonwoodruff: { "2026": 20_000_000, "2027": 29_014_448, "2028": 29_014_448, "2029": 29_014_448, "2030": 29_014_448, "2031": 29_014_448 },
  gerritcole: { "2026": 27_000_000, "2027": 36_000_000, "2028": 36_000_000, "2029": -18_000_000 },
  dlhall: { "2026": 760_000, "2027": "TC" },
};
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const found = (player: string, n: number, high?: MarketEntry["high"]): MarketEntry => ({ player, found: true, fodsId: id(n), ...(high ? { high } : {}) });
const allFound = (): MarketEntry[] => plan.bids.map((b, i) => found(b.player, i + 1));
const state = (over: Partial<OffseasonState> = {}): OffseasonState => ({ now: NOW, payroll: PAYROLL, contracts, restructuresLeft: 1, restructureRows: [], market: [], bids: [], ...over });
const row = (player: string, status: string, aav: number, over: Partial<LedgerBid> = {}): LedgerBid => ({ player, status, aav, years: 5, points: 0, updatedAt: new Date(NOW.getTime() - 3_600_000), ...over });

describe("the plan file", () => {
  it("of Dec 11 was the planner's plan in force: five primaries, two backups, Woodruff (Kyle's pick)", () => {
    expect(plan.bids.filter((b) => b.role === "primary").map((b) => b.player)).toEqual(["Randy Arozarena", "Sean Newcomb", "Ian Happ", "David Bednar", "Taylor Ward"]);
    expect(plan.bids.filter((b) => b.role === "backup").map((b) => b.player)).toEqual(["Ramon Laureano", "Jesus Luzardo"]);
    expect(plan.budget.taxLine + plan.budget.overMax).toBe(264_000_000);
    expect(plan.restructure).toMatchObject({ decided: true, player: "Brandon Woodruff", fromYear: 2027, toYear: 2031, amount: 14_500_000 });
    expect(plan.tenders.tender.reduce((t, x) => t + x.expected, 0)).toBe(6_080_000);
  });
  it("refuses a walk-away under the bid, a sixth year and a doubled player", () => {
    const bad = (bids: unknown) => () => validateOffseasonMovesPlan({ ...raw, bids });
    expect(bad([{ ...raw.bids[0], walkAwayAav: 1_000_000 }])).toThrow(/walkAwayAav/);
    expect(bad([{ ...raw.bids[0], years: 6 }])).toThrow(/1-5/);
    expect(bad([raw.bids[0], raw.bids[0]])).toThrow(/twice/);
  });
});

describe("planOffseasonMoves", () => {
  it("before Kyle's pick: nobody is a free agent yet, the restructure waits, the tender window is shut", () => {
    const o = planOffseasonMoves(decided({ decided: false }), state({ teamControlText: "Team Control AAA · 2026 The commissioner hasn't set the 2026 TC salary yet. Non-tenders still work. No TC players on your team." }));
    expect(o.bids).toEqual([]);
    expect(o.restructure).toBeUndefined();
    expect(o.waiting.find((w) => w.player === "Randy Arozarena")).toEqual({ player: "Randy Arozarena", why: "not a free agent in AAA on FODS yet", holds: 18_270_000 });
    expect(o.waiting.find((w) => w.player === "Ramon Laureano")?.why).toMatch(/backup/);
    expect(o.waiting.find((w) => /restructure/.test(w.player))?.why).toMatch(/your pick/);
    // With his pick (the plan file now), Woodruff's restructure is proposed today.
    expect(planOffseasonMoves(plan, state()).restructure).toMatchObject({ player: "Brandon Woodruff", amount: 14_500_000 });
    expect(o.tenders.open).toBe(false);
    expect(o.payroll).toMatchObject({ fods: PAYROLL, tenders: 6_080_000 - 780_000 + 780_000 });
    expect(offseasonMovesPush(o)).toBeUndefined();
  });

  it("free agency opens: bids in order while they fit under $264M; a primary that does not fit holds nothing, backups wait", () => {
    const o = planOffseasonMoves(plan, state({ market: allFound() }));
    // $217.37M + $6.08M tenders = $223.45M: Arozarena 241.72, Newcomb 250.43, Happ 265.05 (no), Bednar 257.13, Ward 267.10 (no).
    expect(o.bids.map((b) => [b.player, b.aav, b.points])).toEqual([
      ["Randy Arozarena", 18_270_000, 109.62],
      ["Sean Newcomb", 8_710_000, 41.81],
      ["David Bednar", 6_700_000, 40.2],
    ]);
    expect(o.bids.every((b) => b.kind === "open" && b.payrollAfter <= 264_000_000)).toBe(true);
    expect(o.waiting.find((w) => w.player === "Ian Happ")?.why).toMatch(/over the \$264\.00M ceiling/);
    expect(o.waiting.find((w) => w.player === "Ramon Laureano")?.why).toMatch(/backup/);
    const push = offseasonMovesPush(o)!;
    expect(push.title).toBe("Gwinnett: 4 offseason moves for your Approve");
    expect(push.body).toMatch(/Restructure: Brandon Woodruff/);
    expect(push.body).toMatch(/Bid: Randy Arozarena 5y \$18\.27M, \$91\.35M in all \(109\.6 pts; walk-away \$18\.86M, \$94\.30M in all\)/);
  });

  it("with the restructure done (FODS's payroll lower), all five primaries fit", () => {
    const o = planOffseasonMoves(plan, state({ payroll: PAYROLL - 14_500_000, market: allFound() }));
    expect(o.bids.map((b) => b.player)).toEqual(["Randy Arozarena", "Sean Newcomb", "Ian Happ", "David Bednar"]);
    // 202.87 + 6.08 + 58.27 = 267.22: Ward still does not fit; the payroll after is 257.25.
    expect(o.payroll.after).toBe(PAYROLL - 14_500_000 + 6_080_000 + 18_270_000 + 8_710_000 + 14_620_000 + 6_700_000);
  });

  it("opens a point over another team's bid, and lets him go past the walk-away", () => {
    const market = [found("Randy Arozarena", 1, { team: "Durham Bulls", points: 110 })];
    expect(planOffseasonMoves(plan, state({ market })).bids[0]).toMatchObject({ player: "Randy Arozarena", aav: 18_500_000, points: 111, kind: "open" });
    const far = planOffseasonMoves(plan, state({ market: [found("Randy Arozarena", 1, { team: "Durham Bulls", points: 113.5 })] }));
    expect(far.bids).toEqual([]);
    expect(far.waiting[0]!.why).toMatch(/over your walk-away \$18\.86M: let go/);
    // Lost: the first backup is asked now, into the room the other primaries leave ($217.37M + $6.08M + their $40.00M
    // leaves no room for $4.37M; after the restructure's $14.5M it fits).
    const lostOne = [found("Randy Arozarena", 1, { team: "Durham Bulls", points: 113.5 }), found("Ramon Laureano", 6)];
    expect(planOffseasonMoves(plan, state({ market: lostOne })).waiting.find((w) => w.player === "Ramon Laureano")?.why).toMatch(/ceiling/);
    expect(planOffseasonMoves(plan, state({ payroll: PAYROLL - 14_500_000, market: lostOne })).bids.map((b) => b.player)).toEqual(["Ramon Laureano"]);
  });

  it("raises after an outbid and never duplicates an open ask", () => {
    const outbid = planOffseasonMoves(plan, state({ market: [found("Randy Arozarena", 1, { team: "Durham Bulls", points: 110.62 })], bids: [row("Randy Arozarena", "confirmed", 18_270_000)] }));
    expect(outbid.bids[0]).toMatchObject({ kind: "raise", aav: 18_610_000, points: 111.66 });
    const open = planOffseasonMoves(plan, state({ market: allFound(), bids: [row("Randy Arozarena", "awaiting_approval", 18_270_000, { points: 109.62 })] }));
    expect(open.bids.map((b) => b.player)).not.toContain("Randy Arozarena");
    expect(open.waiting.find((w) => w.player === "Randy Arozarena")).toMatchObject({ holds: 18_270_000 });
  });

  it("reads Kyle's Reject as \"not at this price\": the same price is not asked again, a new one is (his card of Dec 24 2026, audit U-07)", () => {
    const turnedDown = row("Sean Newcomb", "cancelled", 8_710_000, { byKyle: true, years: 3, points: 41.81 });
    // The same 3y $8.71M: not asked, and he keeps his place (not lost), so Happ still does not fit and no backup opens.
    const same = planOffseasonMoves(plan, state({ market: allFound(), bids: [turnedDown] }));
    expect(same.bids.map((b) => b.player)).toEqual(["Randy Arozarena", "David Bednar"]);
    expect(same.waiting.find((w) => w.player === "Sean Newcomb")).toEqual({ player: "Sean Newcomb", why: "you turned down 3y $8.71M (Sun, Jan 10, 8:00 AM PT): asked again only if the price changes", holds: 8_710_000 });
    expect(same.waiting.find((w) => w.player === "Ramon Laureano")?.why).toMatch(/backup/);
    // Another team bid since: a point over it is a new price (3y $8.96M), so he is asked again.
    const market = allFound().map((m) => (m.player === "Sean Newcomb" ? { ...m, high: { team: "Durham Bulls", points: 42 } } : m));
    const raised = planOffseasonMoves(plan, state({ market, bids: [turnedDown] }));
    expect(raised.bids.find((b) => b.player === "Sean Newcomb")).toMatchObject({ years: 3, aav: 8_960_000, points: 43.01 });
    // Turned down at that price too: not asked again while the high stays; past the walk-away he is let go (lost).
    const twice = [turnedDown, row("Sean Newcomb", "cancelled", 8_960_000, { byKyle: true, years: 3, points: 43.01 })];
    expect(planOffseasonMoves(plan, state({ market, bids: twice })).waiting.find((w) => w.player === "Sean Newcomb")?.why).toMatch(/you turned down 3y \$8\.96M .*only if the price changes/);
    const far = allFound().map((m) => (m.player === "Sean Newcomb" ? { ...m, high: { team: "Durham Bulls", points: 44 } } : m));
    expect(planOffseasonMoves(plan, state({ market: far, bids: twice })).waiting.find((w) => w.player === "Sean Newcomb")?.why).toMatch(/over your walk-away \$9\.01M: let go/);
    // A price of other years is another price: a 5-year ask he turned down does not stop the plan's 3-year one.
    const otherYears = planOffseasonMoves(plan, state({ market: allFound(), bids: [row("Sean Newcomb", "cancelled", 8_710_000, { byKyle: true })] }));
    expect(otherYears.bids.map((b) => b.player)).toContain("Sean Newcomb");
    // Withdrawn by the planner (not Kyle): asked again at the same price.
    const withdrawn = planOffseasonMoves(plan, state({ market: allFound(), bids: [{ ...turnedDown, byKyle: false }] }));
    expect(withdrawn.bids.map((b) => b.player)).toContain("Sean Newcomb");
  });

  it("counts a bid of his that is out though Kyle turned a later raise down", () => {
    const rows = [row("Sean Newcomb", "confirmed", 8_710_000, { years: 3, updatedAt: new Date(NOW.getTime() - 86_400_000) }), row("Sean Newcomb", "cancelled", 8_960_000, { byKyle: true, years: 3 })];
    const mine = [found("Sean Newcomb", 2, { team: "Gwinnett Stripers", points: 41.81 })];
    expect(bidsOut(plan, { now: NOW, bids: rows, market: mine, contracts }).get("seannewcomb")).toBe(8_710_000);
  });

  it("holds the high bid quietly, and never bids twice on a confirmed bid it cannot see", () => {
    const mine = planOffseasonMoves(plan, state({ market: [found("Randy Arozarena", 1, { team: "Gwinnett Stripers", points: 109.62 })], bids: [row("Randy Arozarena", "confirmed", 18_270_000)] }));
    expect(mine.bids).toEqual([]);
    expect(mine.waiting[0]).toMatchObject({ holds: 18_270_000 });
    const blind = planOffseasonMoves(plan, state({ market: [found("Randy Arozarena", 1)], bids: [row("Randy Arozarena", "confirmed", 18_270_000)] }));
    expect(blind.bids).toEqual([]);
    expect(blind.waiting[0]!.why).toMatch(/check his page/);
  });

  it("asks nothing without today's payroll", () => {
    const o = planOffseasonMoves(plan, state({ payroll: undefined, market: allFound() }));
    expect(o.bids).toEqual([]);
    expect(o.waiting[0]!.why).toMatch(/payroll was not read/);
  });

  it("proposes the restructure Kyle picked, and refuses Cole's contract", () => {
    const o = planOffseasonMoves(decided(), state());
    expect(o.restructure).toMatchObject({ player: "Brandon Woodruff", fromYear: 2027, toYear: 2031, amount: 14_500_000, payrollAfter: PAYROLL + 6_080_000 - 14_500_000 });
    expect(offseasonMovesPush(o)!.body).toMatch(/Restructure: Brandon Woodruff \$14\.50M from 2027 to 2031/);
    const cole = planOffseasonMoves(decided({ player: "Gerrit Cole", fodsId: "e5a0aeb7-8bb3-4016-9043-1f2062b514de", toYear: 2028, amount: 18_000_000 }), state());
    expect(cole.restructure).toBeUndefined();
    expect(cole.waiting.find((w) => /restructure/.test(w.player))?.why).toMatch(/one per contract/);
    expect(planOffseasonMoves(decided({ player: "Gerrit Cole", fodsId: "e5a0aeb7-8bb3-4016-9043-1f2062b514de", toYear: 2028, amount: 18_000_000, allowAfterEarlier: true }), state()).restructure).toBeDefined();
    expect(planOffseasonMoves(decided(), state({ restructuresLeft: 0 })).restructure).toBeUndefined();
    expect(planOffseasonMoves(decided(), state({ restructureRows: [{ status: "awaiting_approval", player: "Brandon Woodruff" }] })).restructure).toBeUndefined();
    expect(planOffseasonMoves(decided({ amount: 14_510_000 }), state()).restructure).toBeUndefined();
  });

  it("sees the tender window open only once FODS's team-control page shows the TC salary and lists his players", () => {
    // Dec 12 2026: the rollover listed his TC players while the TC salary was not set. Not open (that morning spent the old once-a-season push).
    const listed = planOffseasonMoves(plan, state({ teamControlText: "Team Control AAA · 2027 The commissioner hasn't set the 2027 TC salary yet. Non-tenders still work. DL Hall TC Accept Non-tender Landen Roupp TC Accept Non-tender" }));
    expect(listed.tenders).toMatchObject({ open: false, listed: true, remind: false, pending: [] });
    const o = planOffseasonMoves(plan, state({ teamControlText: "Team Control AAA · 2027 2027 TC salary: $780,000 DL Hall TC Accept Non-tender Landen Roupp TC Accept Non-tender" }));
    expect(o.tenders).toMatchObject({ open: true, salary: 780_000 });
    expect(o.tenders.lines[0]).toBe("Tender (7): Jackson Holliday, DL Hall, Landen Roupp, Nick Sogard, Nasim Nunez, Nick Loftin, Ronel Blanco");
  });
});

describe("when to bid (the free-agent bid strategy, Dec 16 2026; fa-mlb bids)", () => {
  const timed: OffseasonMovesPlan = { ...plan, lateFrom: "2027-02-01", bids: plan.bids.map((b) => (b.player === "Ian Happ" ? { ...b, open: "answer" as const } : { ...b, open: "now" as const })) };
  const after = PAYROLL - 14_500_000; // FODS's payroll since the Woodruff restructure

  it("the live bid list is valid, every target says when, and an answer list has a late day", () => {
    const p = validateOffseasonMovesPlan(live);
    expect(p.bids.length).toBeGreaterThan(0);
    expect(p.bids.every((b) => b.open === "now" || b.open === "answer")).toBe(true);
    if (p.bids.some((b) => b.open === "answer")) expect(p.lateFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(p.budget.taxLine + p.budget.overMax).toBe(274_000_000);
  });

  it("waits on an answer target nobody has bid on, holding his place in the budget", () => {
    const o = planOffseasonMoves(timed, state({ payroll: after, market: allFound() }));
    expect(o.bids.map((b) => b.player)).toEqual(["Randy Arozarena", "Sean Newcomb", "David Bednar"]);
    const happ = o.waiting.find((w) => w.player === "Ian Happ")!;
    expect(happ.holds).toBe(14_620_000);
    expect(happ.why).toMatch(/waiting for another team to bid first: answered a point over it, up to 5y \$14\.87M; opened from 2027-02-01 if nobody bids/);
    // Ward still does not fit: Happ's hold counts. 202.87 + 6.08 + 18.27 + 8.71 + 14.62 + 6.70 + 9.97 = 267.22.
    expect(o.waiting.find((w) => w.player === "Taylor Ward")?.why).toMatch(/ceiling/);
  });

  it("answers another team's bid: at the plan's price or a point over theirs, up to the walk-away", () => {
    const withBid = (points: number) => allFound().map((m) => (m.player === "Ian Happ" ? { ...m, high: { team: "Columbus Clippers", points } } : m));
    expect(planOffseasonMoves(timed, state({ payroll: after, market: withBid(80) })).bids.find((b) => b.player === "Ian Happ")).toMatchObject({ aav: 14_620_000, kind: "open" });
    expect(planOffseasonMoves(timed, state({ payroll: after, market: withBid(88) })).bids.find((b) => b.player === "Ian Happ")).toMatchObject({ aav: 14_840_000, points: 89.04 });
    const gone = planOffseasonMoves(timed, state({ payroll: after, market: withBid(90) }));
    expect(gone.bids.find((b) => b.player === "Ian Happ")).toBeUndefined();
    expect(gone.waiting.find((w) => w.player === "Ian Happ")?.why).toMatch(/over your walk-away \$14\.87M: let go/);
  });

  it("opens an answer target from the late day if nobody has bid", () => {
    const o = planOffseasonMoves(timed, state({ now: new Date("2027-02-01T17:00:00Z"), payroll: after, market: allFound() }));
    const happ = o.bids.find((b) => b.player === "Ian Happ")!;
    expect(happ).toMatchObject({ aav: 14_620_000, kind: "open" });
    expect(happ.why).toMatch(/2027-02-01 has come: opened at the plan's price/);
    // The day before (Pacific), it still waits.
    expect(planOffseasonMoves(timed, state({ now: new Date("2027-02-01T07:00:00Z"), payroll: after, market: allFound() })).bids.find((b) => b.player === "Ian Happ")).toBeUndefined();
  });

  it("refuses a wrong timing or late day", () => {
    expect(() => validateOffseasonMovesPlan({ ...raw, bids: [{ ...raw.bids[0], open: "later" }] })).toThrow(/open is now or answer/);
    expect(() => validateOffseasonMovesPlan({ ...raw, lateFrom: "Feb 1" })).toThrow(/lateFrom/);
  });
});

describe("the rival bid watch's part (Kyle, Dec 16 2026: \"lets do all of them\"; his card \"Up to 20% past, vs Jacksonville\")", () => {
  const after = PAYROLL - 14_500_000;
  const ask = (over: Partial<LedgerBid> = {}) => row("Randy Arozarena", "awaiting_approval", 18_270_000, { id: "ask-1", points: 109.62, ...over });
  const aro = (high?: MarketEntry["high"], extra: Partial<MarketEntry> = {}): MarketEntry => ({ ...found("Randy Arozarena", 1, high), ...extra });

  it("withdraws an untapped ask another team's bid has passed, and asks a point over the new high in its place", () => {
    const o = planOffseasonMoves(plan, state({ payroll: after, market: [aro({ team: "Durham Bulls", points: 110, years: 5, aav: 18_340_000 })], bids: [ask()] }));
    expect(o.supersede).toEqual([{ id: "ask-1", player: "Randy Arozarena", why: "Durham Bulls bid 110.00 points since: your 5y $18.27M (109.62) can no longer win" }]);
    expect(o.bids[0]).toMatchObject({ player: "Randy Arozarena", aav: 18_500_000, points: 111, vs: { team: "Durham Bulls", points: 110 } });
    expect(o.bids[0]!.why).toMatch(/Durham Bulls holds 110\.00 points \(5y \$18\.34M\); this is a point over/);
    expect(offseasonMovesPush(o)!.body).toMatch(/Bid: Randy Arozarena 5y \$18\.50M, \$92\.50M in all \(111\.0 pts, over Durham Bulls at 110\.0; walk-away \$18\.86M, \$94\.30M in all\)/);
    // Still ahead of the new high: the ask stands and waits.
    const ahead = planOffseasonMoves(plan, state({ payroll: after, market: [aro({ team: "Durham Bulls", points: 100 })], bids: [ask()] }));
    expect(ahead.supersede).toEqual([]);
    expect(ahead.waiting.find((w) => w.player === "Randy Arozarena")?.why).toMatch(/waiting on your Approve/);
    // An approved one is never withdrawn: the send reads FODS first and fails clean if it is short.
    const sent = planOffseasonMoves(plan, state({ payroll: after, market: [aro({ team: "Durham Bulls", points: 110 })], bids: [ask({ status: "submitted" })] }));
    expect(sent.supersede).toEqual([]);
    expect(sent.bids).toEqual([]);
  });

  it("says when his auction ends, and asks again at once when the ask ran out with an auction a bid moved on (audit U-07)", () => {
    const now = new Date("2027-01-04T17:30:00Z");
    const end = "2027-01-06T11:59:00.000Z";
    const o = planOffseasonMoves(plan, state({ now, payroll: after, market: [aro({ team: "Jacksonville Jumbo Shrimp", points: 112.08 }, { endsAt: end })] }));
    expect(o.bids[0]).toMatchObject({ player: "Randy Arozarena", endsAt: end });
    expect(offseasonMovesPush({ ...o, bids: [o.bids[0]!, { ...o.bids[0]!, player: "Somebody Else" }] })!.body).toMatch(/auction ends Wed, Jan 6, 3:59 AM PT[\s\S]*Reject on a bid means not at this price: he stays on the list, and you are asked again only if the price changes/);
    // An end already past is not offered as one.
    expect(planOffseasonMoves(plan, state({ now, payroll: after, market: [aro({ team: "Jacksonville Jumbo Shrimp", points: 112.08 }, { endsAt: "2027-01-04T12:00:00.000Z" })] })).bids[0]!.endsAt).toBeUndefined();
    // Yesterday's ask ran out at its auction's end (4 AM), and a last-minute bid moved the end on: asked again now.
    const withAuction = ask({ status: "expired", endsAt: "2027-01-04T12:00:00.000Z", updatedAt: new Date("2027-01-04T12:00:00.000Z") });
    const again = planOffseasonMoves(plan, state({ now, payroll: after, market: [aro({ team: "Jacksonville Jumbo Shrimp", points: 112.08 }, { endsAt: end })], bids: [withAuction] }));
    expect(again.bids.map((b) => b.player)).toContain("Randy Arozarena");
    // One that ran out on Kyle (its end was later) still waits the two days.
    const onKyle = ask({ status: "expired", endsAt: end, updatedAt: new Date("2027-01-04T12:00:00.000Z") });
    const quiet = planOffseasonMoves(plan, state({ now, payroll: after, market: [aro({ team: "Jacksonville Jumbo Shrimp", points: 112.08 }, { endsAt: end })], bids: [onKyle] }));
    expect(quiet.bids.map((b) => b.player)).not.toContain("Randy Arozarena");
    expect(quiet.waiting.find((w) => w.player === "Randy Arozarena")!.why).toMatch(/lapsed without your tap/);
  });

  it("withdraws the ask when he signs elsewhere, or his auction closes with another team high, and never counts a close as lost", () => {
    const signed = planOffseasonMoves(plan, state({ payroll: after, market: [aro(undefined, { fantasyTeam: "Durham Bulls" })], bids: [ask()] }));
    expect(signed.supersede.map((x) => x.why)).toEqual(["Durham Bulls signed him: the ask is moot"]);
    const closed = planOffseasonMoves(plan, state({ payroll: after, market: [aro({ team: "Durham Bulls", points: 110 }, { ended: true })], bids: [ask()] }));
    expect(closed.supersede.map((x) => x.why)).toEqual(["his auction closed with Durham Bulls high at 110.00 points: the ask is moot"]);
    expect(closed.waiting.find((w) => w.player === "Randy Arozarena")?.why).toMatch(/has closed .*the morning's read of his page confirms who signed him/);
    // Not lost on the close alone: the first backup still waits for a lost primary.
    expect(closed.waiting.find((w) => w.player === "Ramon Laureano")?.why).toMatch(/backup/);
    const mine = planOffseasonMoves(plan, state({ payroll: after, market: [aro({ team: "Gwinnett Stripers", points: 109.62 }, { ended: true })], bids: [row("Randy Arozarena", "confirmed", 18_270_000)] }));
    expect(mine.supersede).toEqual([]);
    expect(mine.waiting.find((w) => w.player === "Randy Arozarena")).toMatchObject({ holds: 18_270_000 });
  });

  it("goes past the walk-away only against the rival Kyle allowed it against, while that rival is high, up to the allowance", () => {
    const stretch = { randyarozarena: { rival: "Jacksonville Jumbo Shrimp", aav: 20_000_000, why: "20% cap, race value $3.10M a year" } };
    // A point over 113.50 at 5 years is $19.09M: past the $18.86M walk-away, inside the $20.00M allowed against Jacksonville.
    const jax = planOffseasonMoves(plan, state({ payroll: after, market: [aro({ team: "Jacksonville Jumbo Shrimp", points: 113.5 })], stretch }));
    expect(jax.bids[0]).toMatchObject({ player: "Randy Arozarena", aav: 19_090_000, points: 114.54, maxAav: 20_000_000, stretch: { rival: "Jacksonville Jumbo Shrimp", walkAwayAav: 18_860_000 } });
    expect(jax.bids[0]!.why).toMatch(/this is \$0\.23M past it, inside the \$20\.00M you allowed against Jacksonville Jumbo Shrimp \(20% cap, race value \$3\.10M a year\)/);
    expect(offseasonMovesPush(jax)!.body).toMatch(/walk-away \$20\.00M, \$100\.00M in all, stretched\)/);
    // The same bid by anyone else: let go at the plan's walk-away.
    const durham = planOffseasonMoves(plan, state({ payroll: after, market: [aro({ team: "Durham Bulls", points: 113.5 })], stretch }));
    expect(durham.bids).toEqual([]);
    expect(durham.waiting[0]!.why).toMatch(/over your walk-away \$18\.86M: let go/);
    // Past the allowance too: let go, saying both.
    const far = planOffseasonMoves(plan, state({ payroll: after, market: [aro({ team: "Jacksonville Jumbo Shrimp", points: 125 })], stretch }));
    expect(far.bids).toEqual([]);
    expect(far.waiting[0]!.why).toMatch(/over your walk-away \$18\.86M and the \$20\.00M you allowed against Jacksonville Jumbo Shrimp: let go/);
    // Inside the walk-away, a stretch changes nothing but the row's top.
    const near = planOffseasonMoves(plan, state({ payroll: after, market: [aro({ team: "Jacksonville Jumbo Shrimp", points: 110 })], stretch }));
    expect(near.bids[0]).toMatchObject({ aav: 18_500_000, maxAav: 20_000_000 });
    expect(near.bids[0]!.stretch).toBeUndefined();
  });

  it("opens an answer target before a fixed close when nobody has bid (FODS's MLB league closed every auction at once)", () => {
    const timed: OffseasonMovesPlan = { ...plan, lateFrom: "2027-02-01", bids: plan.bids.map((b) => (b.player === "Ian Happ" ? { ...b, open: "answer" as const } : { ...b, open: "now" as const })) };
    const closeAt = "2027-01-05T07:59:00Z"; // Jan 4 11:59 PM PST
    const early = planOffseasonMoves(timed, state({ now: new Date("2027-01-03T19:00:00Z"), payroll: after, market: allFound(), closeAt, lastCallHours: 36 }));
    expect(early.bids.find((b) => b.player === "Ian Happ")).toBeUndefined();
    expect(early.waiting.find((w) => w.player === "Ian Happ")?.why).toMatch(/opened from 2027-02-01 or 36 hours before AAA's close if nobody bids/);
    const last = planOffseasonMoves(timed, state({ now: new Date("2027-01-03T20:00:00Z"), payroll: after, market: allFound(), closeAt, lastCallHours: 36 }));
    expect(last.bids.find((b) => b.player === "Ian Happ")!.why).toMatch(/no bid on him yet, and AAA's auctions close within 36 hours: opened at the plan's price/);
    // A close already past opens nothing (audit D-15): the target waits for the plan's date.
    const past = planOffseasonMoves(timed, state({ now: new Date("2027-01-05T09:00:00Z"), payroll: after, market: allFound(), closeAt, lastCallHours: 36 }));
    expect(past.bids.find((b) => b.player === "Ian Happ")).toBeUndefined();
  });
});

describe("after an auction is over (audit D-05)", () => {
  const after = PAYROLL - 14_500_000;
  it("a target won holds nothing more (his contract is on FODS's payroll) and one a rival signed opens the first backup", () => {
    // Arozarena won: off the free-agent list, on Gwinnett's roster page with his 2027 salary, which FODS's payroll now
    // carries. Newcomb lost: his page shows Durham's team.
    const market = allFound().map((m) => (m.player === "Randy Arozarena" ? { player: m.player, found: false } : m.player === "Sean Newcomb" ? { player: m.player, found: false, fantasyTeam: "Durham Bulls" } : m));
    const won = { ...contracts, randyarozarena: { "2027": 18_270_000 } };
    const o = planOffseasonMoves(plan, state({ payroll: after + 18_270_000, contracts: won, market }));
    expect(o.waiting.find((w) => w.player === "Randy Arozarena")).toEqual({ player: "Randy Arozarena", why: "signed with Gwinnett Stripers", holds: 0 });
    expect(o.waiting.find((w) => w.player === "Sean Newcomb")).toEqual({ player: "Sean Newcomb", why: "signed with Durham Bulls: lost", holds: 0 });
    // 202.87 + 18.27 + 6.08 = 227.22; Happ 241.84, Bednar 248.54, Ward 258.51, Laureano (the first backup) 262.88.
    expect(o.bids.map((b) => b.player)).toEqual(["Ian Happ", "David Bednar", "Taylor Ward", "Ramon Laureano"]);
    expect(o.waiting.find((w) => w.player === "Jesus Luzardo")?.why).toMatch(/2 signings above are lost/);
    // Before the fix the same morning held Arozarena's price on top of his contract: "not a free agent in AAA on FODS yet".
    const blind = planOffseasonMoves(plan, state({ payroll: after + 18_270_000, market: market.map((m) => (m.player === "Sean Newcomb" ? { player: m.player, found: false } : m)) }));
    expect(blind.waiting.find((w) => w.player === "Randy Arozarena")).toMatchObject({ why: "not a free agent in AAA on FODS yet", holds: 18_270_000 });
  });

  it("a target his page shows won by Gwinnett, not yet on the desk read's roster, holds his price (audit BUG-001)", () => {
    // Arozarena's auction closed after the desk read: his page shows Gwinnett, the roster (and its Total Payroll) does
    // not carry him yet. His confirmed $18.27M counts until a desk read lists him with a salary.
    const market = allFound().map((m) => (m.player === "Randy Arozarena" ? { player: m.player, found: false, fantasyTeam: "Gwinnett Stripers" } : m));
    const bids = [row("Randy Arozarena", "confirmed", 18_270_000)];
    expect([...bidsOut(plan, { now: NOW, contracts, bids, market })]).toEqual([["randyarozarena", 18_270_000]]);
    const o = planOffseasonMoves(plan, state({ payroll: after, market, bids }));
    expect(o.waiting.find((w) => w.player === "Randy Arozarena")).toEqual({ player: "Randy Arozarena", why: "signed with Gwinnett Stripers; held at $18.27M a year until FODS's roster page carries his salary", holds: 18_270_000 });
    // The same morning with his salary on the roster page (and in the payroll): counted once, by FODS.
    const listed = planOffseasonMoves(plan, state({ payroll: after + 18_270_000, contracts: { ...contracts, randyarozarena: { "2027": 18_270_000 } }, market, bids }));
    expect(listed.bids.map((b) => [b.player, b.aav])).toEqual(o.bids.map((b) => [b.player, b.aav]));
    // A bid made by hand on FODS (no ledger row): the plan's price.
    const byHand = plan.bids.find((b) => b.player === "Randy Arozarena")!.aav;
    expect(bidsOut(plan, { now: NOW, contracts, bids: [], market }).get("randyarozarena")).toBe(byHand);
    // Won by another team: nothing held.
    expect(bidsOut(plan, { now: NOW, contracts, bids, market: [{ player: "Randy Arozarena", found: false, fantasyTeam: "Durham Bulls" }] }).size).toBe(0);
  });

  it("a confirmed bid on a player now on Gwinnett's roster page is not counted again", () => {
    const won = { ...contracts, randyarozarena: { "2027": 18_270_000 } };
    expect(bidsOut(plan, { now: NOW, contracts: won, bids: [row("Randy Arozarena", "confirmed", 18_270_000)], market: [{ player: "Randy Arozarena", found: false }] }).size).toBe(0);
    expect(bidsOut(plan, { now: NOW, contracts: won, bids: [row("Randy Arozarena", "awaiting_approval", 18_270_000)], market: [] }).size).toBe(0);
  });
});

describe("the ceiling counts every bid already out, whatever the order (audit B-04)", () => {
  // The bid list of Dec 16 2026 (fixtures/baseball/offseason-moves-2026-12-16.json, before the $274M ceiling): Sale,
  // Laureano, Happ, Arozarena, Bohm, ... FODS's Dec 10 payroll, $9.2M of tenders.
  const p = validateOffseasonMovesPlan(dec16);
  const GW = p.team.name;
  const ceiling = p.budget.taxLine + p.budget.overMax;
  const tenders = p.tenders.tender.reduce((t, x) => t + x.expected, 0);
  const bid = (name: string) => p.bids.find((b) => b.player === name)!;
  const mkt = (over: Record<string, MarketEntry["high"]>): MarketEntry[] => p.bids.map((b, i) => found(b.player, i + 1, over[b.player]));
  const out3 = ["Ramon Laureano", "Ian Happ", "Randy Arozarena"];
  const confirmedRows = [...out3.map((n) => row(n, "confirmed", bid(n).aav)), row("Chris Sale", "confirmed", bid("Chris Sale").aav, { years: 2 })];
  const highs = { ...Object.fromEntries(out3.map((n) => [n, { team: GW, points: 50 }])), "Chris Sale": { team: "Durham Bulls", points: 83.06 } };

  it("the audit's case: Sale's raise with Laureano, Happ and Arozarena out is over $264M and held, not proposed", () => {
    expect(ceiling).toBe(264_000_000);
    const o = planOffseasonMoves(p, state({ contracts: {}, market: mkt(highs), bids: confirmedRows }));
    expect(o.payroll.tenders).toBe(tenders);
    expect(o.bids.find((b) => b.player === "Chris Sale")).toBeUndefined();
    const sale = o.waiting.find((w) => w.player === "Chris Sale")!;
    expect(sale.why).toMatch(/over the \$264\.00M ceiling/);
    // $217.37M + $9.2M + $1.52M + $6.79M + $9.7M + the raise: the true total, in the reason Kyle reads.
    const raise = 23_350_000;
    expect(sale.why).toMatch(/^\$23\.35M would/);
    const total = PAYROLL + tenders + out3.reduce((t, n) => t + bid(n).aav, 0) + raise;
    expect(total).toBe(267_933_067);
    expect(total).toBeGreaterThan(ceiling);
    expect(sale.why).toContain(`to $${(total / 1e6).toFixed(2)}M`);
    // Nothing proposed anywhere passes the ceiling, and each number handed on is the true total.
    for (const b of o.bids) expect(b.payrollAfter).toBeLessThanOrEqual(ceiling);
    expect(o.payroll.held).toBeGreaterThanOrEqual(out3.reduce((t, n) => t + bid(n).aav, 0));
  });

  it("a raise that fits is proposed with the bids later in the list inside payrollAfter", () => {
    const low = 190_000_000;
    const o = planOffseasonMoves(p, state({ payroll: low, contracts: {}, market: mkt(highs), bids: confirmedRows }));
    const sale = o.bids.find((b) => b.player === "Chris Sale")!;
    expect(sale.kind).toBe("raise");
    expect(sale.payrollAfter).toBe(low + tenders + out3.reduce((t, n) => t + bid(n).aav, 0) + sale.aav);
  });

  it("counts rows waiting on Approve or being sent on later targets, and a pickup's bid outside the list", () => {
    const rows = [row("Randy Arozarena", "awaiting_approval", 9_700_000), row("Ian Happ", "submitted", 6_790_000), row("Some Pickup", "confirmed", 780_000, { source: "pickups" }), row("Old Pickup", "confirmed", 780_000, { source: "pickups", updatedAt: new Date(NOW.getTime() - 30 * 86_400_000) })];
    const o = planOffseasonMoves(p, state({ payroll: 200_000_000, contracts: {}, market: mkt({}), bids: rows }));
    const sale = o.bids.find((b) => b.player === "Chris Sale")!;
    expect(sale.payrollAfter).toBe(200_000_000 + tenders + 9_700_000 + 6_790_000 + 780_000 + sale.aav);
    expect(payrollWithBid(p, { now: NOW, payroll: 200_000_000, contracts: {}, market: mkt({}), bids: rows }, { player: "Chris Sale", aav: sale.aav })).toMatchObject({ after: sale.payrollAfter, over: false, ceiling });
  });

  it("a confirmed bid another team has beaten holds nothing; one FODS could not be read for still does", () => {
    const beaten = bidsOut(p, { now: NOW, contracts: {}, bids: [row("Ian Happ", "confirmed", 6_790_000)], market: [found("Ian Happ", 3, { team: "Durham Bulls", points: 60 })] });
    expect(beaten.size).toBe(0);
    const unread = bidsOut(p, { now: NOW, contracts: {}, bids: [row("Ian Happ", "confirmed", 6_790_000)], market: [{ player: "Ian Happ", found: false, readError: "timeout" }] });
    expect(unread.get("ianhapp")).toBe(6_790_000);
    expect(payrollWithBid(p, { now: NOW, contracts: {}, bids: [], market: [] }, { player: "Chris Sale", aav: 1 })).toBeUndefined();
  });
});

describe("a bid's whole commitment (audit D-28)", () => {
  it("is every year at the AAV, as each ask for Kyle's Approve shows it", () => {
    // Ramon Laureano on the Dec 16 plan: 5 years opened at $2.03M, walk-away $2.40M.
    expect(commitmentText(5, 2_030_000)).toBe("$10.15M in all");
    expect(commitmentText(5, 2_400_000)).toBe("$12.00M in all");
    expect(commitmentText(1, 760_000)).toBe("$0.76M in all");
  });
});

describe("the tenders as FODS holds them (the window of Dec 30 2026, the Jan 12 2027 deadline)", () => {
  // The live plan's calls and FODS's Team Control page as the desk read it Jan 1 2027: 16 TC players, the 2027 TC
  // salary $780,000; Holliday and Blanco are in arbitration years on FODS (ARB1), so they are not on that page.
  const p = validateOffseasonMovesPlan(live);
  const page = ["Hunter Bigge", "Sawyer Gipson-Long", "DL Hall", "Kyle Hurt", "Jahmai Jones", "Alex Lange", "Nick Loftin", "Jake Mangum", "Nasim Nunez", "Eric Orze", "Pedro Pages", "Landen Roupp", "Anthony Seigler", "Nick Sogard", "Eric Wagaman", "Jared Young"];
  const text = "Team Control AAA · 2027 2027 TC salary: $780,000 Gwinnett Stripers · 16";
  const arb = { jacksonholliday: { "2027": "ARB1" }, ronelblanco: { "2027": "ARB1" } };
  const calendars = [{ year: 2027, dates: [{ date: "Tue, Jan 12", event: "Draft Lottery" }, { date: "Tue, Jan 12", event: "Non-Tender Deadline for Team Control" }, { date: "Fri, Jan 15", event: "Rule V Draft" }] }, { year: 2028, dates: [] }];

  it("reads the deadline from FODS's calendar, and the plan carries the same day", () => {
    expect(tenderDeadlineFrom(calendars, 2027)).toBe("2027-01-12");
    expect(tenderDeadlineFrom(calendars, 2028)).toBeUndefined();
    expect(p.tenders.deadline).toBe("2027-01-12");
  });

  it("splits the calls by what FODS holds: 9 tenders and 7 non-tenders on the page, Holliday and Blanco off it", () => {
    const t = tenderNotice(p, text, { day: "2027-01-02", players: page, contracts: arb, deadline: "2027-01-12" });
    expect(t).toMatchObject({ open: true, salary: 780_000, deadline: "2027-01-12", remind: false });
    expect(t.pending).toHaveLength(16);
    expect(t.lines[0]).toBe("Tender (9): DL Hall, Landen Roupp, Nick Sogard, Nasim Nunez, Nick Loftin, Pedro Pages, Alex Lange, Jake Mangum, Jared Young");
    expect(t.lines[1]).toBe("Non-tender (7): Eric Wagaman, Jahmai Jones, Kyle Hurt, Hunter Bigge, Eric Orze, Anthony Seigler, Sawyer Gipson-Long");
    expect(t.lines).toContain("Accept arbitration when the real-life figure comes in, not on the Team Control page (2): Jackson Holliday, Ronel Blanco");
    expect(t.lines.some((l) => /not in the plan/.test(l))).toBe(false);
    const push = tenderPush(t, "open");
    expect(push.title).toBe("Gwinnett: tenders are open on FODS (TC salary $780,000), deadline Tue Jan 12");
    expect(push.body).toMatch(/^Tender \(9\): DL Hall/);
  });

  it("reminds from 3 days before the deadline while FODS still lists calls, never after it", () => {
    const at = (day: string, players = page) => tenderNotice(p, text, { day, players, contracts: arb, deadline: "2027-01-12" });
    expect(at("2027-01-08").remind).toBe(false);
    expect(at("2027-01-09").remind).toBe(true);
    expect(at("2027-01-12").remind).toBe(true);
    expect(at("2027-01-13").remind).toBe(false);
    // Kyle sent all but Pages and Wagaman: only those two are left, and the rest read as done.
    const left = at("2027-01-10", ["Pedro Pages", "Eric Wagaman"]);
    expect(left.pending).toEqual(["Pedro Pages", "Eric Wagaman"]);
    expect(left.lines).toContain("Already off FODS's Team Control page (14): DL Hall, Landen Roupp, Nick Sogard, Nasim Nunez, Nick Loftin, Alex Lange, Jake Mangum, Jared Young, Jahmai Jones, Kyle Hurt, Hunter Bigge, Eric Orze, Anthony Seigler, Sawyer Gipson-Long");
    const push = tenderPush(left, "remind");
    expect(push.title).toBe("Gwinnett: 2 tender calls still open on FODS, deadline Tue Jan 12");
    expect(push.body).toBe("FODS still lists them on the Team Control page:\nTender (1): Pedro Pages\nNon-tender (1): Eric Wagaman\nSend them on FODS's Team Control page yourself: Accept for a tender, Non-tender for the rest. The arbitration calls are not on that page.");
    // All sent: nothing to remind.
    expect(at("2027-01-10", []).remind).toBe(false);
  });

  it("names a TC player FODS lists that the plan has no call on", () => {
    const t = tenderNotice(p, text, { day: "2027-01-10", players: [...page, "New Guy"], contracts: arb, deadline: "2027-01-12" });
    expect(t.lines).toContain("On FODS's Team Control page but not in the plan, your call (1): New Guy");
    expect(t.remind).toBe(true);
  });

  it("refuses a deadline that is not a day", () => {
    expect(() => validateOffseasonMovesPlan({ ...live, tenders: { ...live.tenders, deadline: "Jan 12" } })).toThrow(/tenders.deadline/);
  });
});
