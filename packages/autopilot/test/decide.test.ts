import { describe, expect, it } from "vitest";
import policyFile from "../../../leagues/autopilot.json" with { type: "json" };
import frontOffice from "../../../leagues/hawks/front-office.json" with { type: "json" };
import leaguesFile from "../../../leagues/leagues.json" with { type: "json" };
import { DAILY_CAP_EXEMPT, type Move, NOT_ENFORCED, type Policy, TIER_SET_ELSEWHERE, decide, gleagueBidLimits, gwinnettLineupHolds, heldLineupTier, inQuietHours, isUntouchable, loadPolicy, tierOf, tierSetElsewhere } from "../src/index";

const NOON_PT = new Date("2026-12-07T20:00:00Z"); // 12:00 PM PST
const MIDNIGHT_PT = new Date("2026-12-08T08:30:00Z"); // 12:30 AM PST

const policy: Policy = loadPolicy({
  version: 1,
  leagues: {
    hawks: {
      tiers: { set_lineup: "auto", gleague_bid: "veto", trade_pitch: "approve", fee_payment: "kyle", call_up: "never" },
      limits: { gleagueBidMax: 2000, gleagueMonthMax: 15000, gleagueBudget: 100000, untouchable: ["Peterson"], tradeValueFloor: 0, pitchesPerOwnerPerDay: 1, followUpQuietHours: 48, quietHoursPT: [23, 8], autoMovesPerDay: 3, payrollCeiling: "apron1" },
    },
  },
});
// The state every caller is expected to read: a count or a spend left out is not zero (audit H-03).
const base = { now: NOON_PT, paused: false, autoMovesToday: 0, gleagueMonthSpent: 0, gleagueBudgetUsed: 0 };
const unread = { now: NOON_PT, paused: false };
const bid = (amount: number): Move => ({ leagueId: "hawks", kind: "gleague_bid", subject: `Bid $${amount}`, amount });
const pitch = (extra: Partial<Move> = {}): Move => ({ leagueId: "hawks", kind: "trade_pitch", subject: "Pitch", counterparty: "Sam", outgoing: ["Precious Achiuwa"], valueDelta: 3, legal: "legal", ...extra });

describe("the policy file", () => {
  it("loads: the kinds Kyle lifted on Approve, every other new Hawks kind in shadow", () => {
    const p = loadPolicy(policyFile);
    expect(tierOf(p, "hawks", "set_lineup")).toBe("auto");
    for (const k of ["gleague_bid", "trade_pitch", "two_way_convert", "trade_counter", "trade_accept", "offer_decline", "fa_offer"] as const) expect(tierOf(p, "hawks", k)).toBe("approve");
    for (const k of ["extension", "renounce"] as const) expect(tierOf(p, "hawks", k)).toBe("shadow");
    expect(tierOf(p, "hypeseason", "set_lineup")).toBe("approve");
    expect(tierOf(p, "hawks", "late_swap")).toBe("shadow");
  });
  it("keeps the Hawks' untouchable list the same as front-office.json's (audit H-05)", () => {
    const p = loadPolicy(policyFile);
    const sorted = (xs: readonly string[]) => [...xs].sort();
    expect(sorted(p.leagues.hawks!.limits.untouchable ?? [])).toEqual(sorted(frontOffice.trades.untouchable));
    expect(p.leagues.hawks!.limits.untouchable).toContain("Zuby Ejiofor");
  });
  it("refuses a file that lifts a hard never", () => {
    expect(() => loadPolicy({ version: 1, leagues: { hawks: { tiers: { call_up: "auto" }, limits: {} } } })).toThrow(/must stay never/);
  });
  it("refuses unknown kinds and tiers", () => {
    expect(() => loadPolicy({ version: 1, leagues: { hawks: { tiers: { teleport: "auto" }, limits: {} } } })).toThrow();
    expect(() => loadPolicy({ version: 1, leagues: { hawks: { tiers: { set_lineup: "yolo" }, limits: {} } } })).toThrow();
  });
});

describe("decide", () => {
  it("acts on an auto move and logs everything once Stop is on", () => {
    const lineup: Move = { leagueId: "hawks", kind: "set_lineup", subject: "Lineup" };
    expect(decide(policy, lineup, base).outcome).toBe("act");
    const stopped = decide(policy, lineup, { ...base, paused: true });
    expect(stopped.outcome).toBe("log");
    expect(stopped.reasons.at(-1)).toMatch(/Stop/);
  });
  it("never acts on a hard never, even paused or with a file that forgets it", () => {
    expect(decide(policy, { leagueId: "hawks", kind: "call_up", subject: "Call up Essengue" }, base).outcome).toBe("refuse");
    expect(decide(policy, { leagueId: "hawks", kind: "commissioner_control", subject: "x" }, base).outcome).toBe("refuse");
  });
  it("shadows a league with no policy and a kind the file does not list", () => {
    expect(decide(policy, { leagueId: "shivnen", kind: "set_lineup", subject: "x" }, base).outcome).toBe("log");
    expect(decide(policy, { leagueId: "hawks", kind: "extension", subject: "x" }, base).outcome).toBe("log");
  });
  it("drafts a kyle-only move for him", () => {
    expect(decide(policy, { leagueId: "hawks", kind: "fee_payment", subject: "Pay $8.99" }, base).outcome).toBe("kyle");
  });
  it("lets a small bid run on veto and lifts a big one to Approve", () => {
    expect(decide(policy, bid(2000), base).outcome).toBe("veto");
    const big = decide(policy, bid(2500), base);
    expect(big.outcome).toBe("ask");
    expect(big.reasons.join(" ")).toMatch(/over \$2,000/);
  });
  it("lifts a bid past the month's cap and refuses one past the budget", () => {
    expect(decide(policy, bid(1000), { ...base, gleagueMonthSpent: 14500 }).outcome).toBe("ask");
    expect(decide(policy, bid(1000), { ...base, gleagueBudgetUsed: 99500 }).outcome).toBe("refuse");
  });
  it("lifts to Approve when blind or past the day's automatic moves", () => {
    expect(decide(policy, bid(1000), { ...base, blind: "FODS read 30 hours old" }).outcome).toBe("ask");
    expect(decide(policy, bid(1000), { ...base, autoMovesToday: 3 }).outcome).toBe("ask");
  });
  it("lifts a move that passes the payroll ceiling, or whose ceiling is unknown", () => {
    expect(decide(policy, { ...bid(1000), payrollAfter: 210e6, ceiling: 209e6 }, base).outcome).toBe("ask");
    expect(decide(policy, { ...bid(1000), payrollAfter: 200e6 }, base).outcome).toBe("ask");
    expect(decide(policy, { ...bid(1000), payrollAfter: 200e6, ceiling: 209e6 }, base).outcome).toBe("veto");
  });
  it("refuses a trade that sends an untouchable, loses value, or rests on an unclear rule", () => {
    expect(decide(policy, pitch({ outgoing: ["Achiuwa", "Peterson"] }), base).outcome).toBe("refuse");
    expect(decide(policy, pitch({ valueDelta: -0.5 }), base).outcome).toBe("refuse");
    expect(decide(policy, pitch({ legal: "unclear" }), base).outcome).toBe("refuse");
    expect(decide(policy, pitch({ legal: "illegal" }), base).outcome).toBe("refuse");
    expect(decide(policy, pitch(), base).outcome).toBe("ask");
  });
  it("holds a message in quiet hours until 8 AM PT", () => {
    const v = decide(policy, pitch(), { ...base, now: MIDNIGHT_PT });
    expect(v.outcome).toBe("wait");
    expect(v.until?.toISOString()).toBe("2026-12-08T16:00:00.000Z");
  });
  it("holds a second pitch to the same owner and a follow-up inside 48 hours", () => {
    expect(decide(policy, pitch(), { ...base, messagesToCounterpartyToday: 1 }).outcome).toBe("wait");
    const v = decide(policy, pitch(), { ...base, lastMessageToCounterparty: new Date(NOON_PT.getTime() - 24 * 3_600_000) });
    expect(v.outcome).toBe("wait");
    expect(v.until?.toISOString()).toBe(new Date(NOON_PT.getTime() + 24 * 3_600_000).toISOString());
  });
  it("still refuses an untouchable while paused (a refusal is never just logged)", () => {
    expect(decide(policy, pitch({ outgoing: ["Peterson"] }), { ...base, paused: true }).outcome).toBe("refuse");
  });
});

describe("the tank guard (the tank tracker, Dec 10 2026)", () => {
  const guarded: Policy = loadPolicy({
    version: 1,
    leagues: { hawks: { tiers: { set_lineup: "auto", gleague_bid: "veto", trade_pitch: "approve" }, limits: { tankGuard: { bottomThreeDrop: 0.02, winsAdded: 1 } } } },
  });
  const hurts = { winsAdded: 1.3, bottomThreeDrop: 0.075, line: "Hurts the tank: +1.3 wins, bottom 3 98% → 90%." };
  it("is in the policy file: 2 points of bottom-3 chance or one win", () => {
    expect(loadPolicy(policyFile).leagues.hawks?.limits.tankGuard).toEqual({ bottomThreeDrop: 0.02, winsAdded: 1 });
  });
  it("lifts a move that hurts the tank to Approve, with the cost as the reason", () => {
    const v = decide(guarded, { ...bid(1000), tank: hurts }, base);
    expect(v.outcome).toBe("ask");
    expect(v.tier).toBe("approve");
    expect(v.reasons).toContain(`hurts the tank: ${hurts.line}`);
    expect(decide(guarded, { ...bid(1000), tank: { winsAdded: 0.2, bottomThreeDrop: 0.005 } }, base).outcome).toBe("veto");
    expect(decide(guarded, { ...bid(1000), tank: { winsAdded: 0, bottomThreeDrop: 0.02 } }, base).outcome).toBe("ask");
  });
  it("still says it on a move already at Approve, and never touches the lineup", () => {
    const v = decide(guarded, pitch({ tank: hurts }), base);
    expect(v.tier).toBe("approve");
    expect(v.reasons).toContain(`hurts the tank: ${hurts.line}`);
    expect(decide(guarded, { leagueId: "hawks", kind: "set_lineup", subject: "Lineup", tank: hurts }, base).outcome).toBe("act");
  });
  it("does nothing in a league without a guard", () => {
    expect(decide(policy, { ...bid(1000), tank: hurts }, base).outcome).toBe("veto");
  });
});

describe("helpers", () => {
  it("matches untouchables by full name or last name, ignoring accents and case", () => {
    expect(isUntouchable("Darryn Peterson", ["Peterson"])).toBe(true);
    expect(isUntouchable("Nikola Jokić", ["nikola jokic"])).toBe(true);
    expect(isUntouchable("Peterson Smith", ["Peterson"])).toBe(false);
  });
  it("refuses another spelling of an untouchable's name (audit B-17)", () => {
    const real = { ...policy, leagues: { hawks: { ...policy.leagues.hawks!, limits: { ...policy.leagues.hawks!.limits, untouchable: ["Darryn Peterson"] } } } };
    for (const name of ["Darryn Peterson", "D. Peterson", "Darryn Peterson Jr.", "darryn peterson", "Peterson"]) {
      const v = decide(real, pitch({ outgoing: ["Achiuwa", name] }), base);
      expect(v.outcome, name).toBe("refuse");
      expect(v.reasons.at(-1)).toBe(`${name} is untouchable`);
    }
    // Another Peterson, and anyone else, still goes to his Approve as before.
    expect(decide(real, pitch({ outgoing: ["Marcus Peterson"] }), base).outcome).toBe("ask");
    expect(decide(real, pitch({ outgoing: ["Achiuwa"] }), base).outcome).toBe("ask");
    expect(isUntouchable("Jaren Jackson", ["Jaren Jackson Jr."])).toBe(true);
    expect(isUntouchable("Nikola Jokic Jr.", ["Nikola Jokić"])).toBe(true);
  });
  it("wraps quiet hours past midnight", () => {
    expect(inQuietHours(23, [23, 8])).toBe(true);
    expect(inQuietHours(7, [23, 8])).toBe(true);
    expect(inQuietHours(8, [23, 8])).toBe(false);
    expect(inQuietHours(13, [12, 14])).toBe(true);
  });
});

describe("limits whose state nobody read (audit H-03)", () => {
  const real = loadPolicy(policyFile);
  it("holds a move for Approve when the day's count or the G-League spend is missing, and says so", () => {
    const v = decide(policy, bid(1000), unread);
    expect(v.outcome).toBe("ask");
    expect(v.reasons.join(" ")).toMatch(/count of automatic moves is not known/);
    const counted = decide(policy, bid(1000), { ...unread, autoMovesToday: 0 });
    expect(counted.outcome).toBe("ask");
    expect(counted.reasons.join(" ")).toMatch(/budget's spend is not known/);
    expect(decide(policy, bid(1000), { ...unread, autoMovesToday: 0, gleagueBudgetUsed: 0 }).reasons.join(" ")).toMatch(/month's G-League bids are not known/);
  });
  it("never counts or holds a lineup or a read: Kyle's lineups save themselves at every run", () => {
    const lineup: Move = { leagueId: "hawks", kind: "set_lineup", subject: "Lineup" };
    expect(decide(real, lineup, unread).outcome).toBe("act");
    expect(decide(real, lineup, { ...unread, autoMovesToday: 9 }).outcome).toBe("act");
    expect([...DAILY_CAP_EXEMPT].sort()).toEqual(["late_swap", "read_refresh", "set_lineup"]);
  });
  it("holds the fourth automatic move of a day that is not a lineup", () => {
    const auto = loadPolicy({ version: 1, leagues: { hawks: { tiers: { fa_offer: "auto" }, limits: { autoMovesPerDay: 3 } } } });
    const offer: Move = { leagueId: "hawks", kind: "fa_offer", subject: "Offer" };
    expect(decide(auto, offer, { ...unread, autoMovesToday: 2 }).outcome).toBe("act");
    expect(decide(auto, offer, { ...unread, autoMovesToday: 3 }).outcome).toBe("ask");
    expect(decide(auto, offer, unread).outcome).toBe("ask");
  });
  it("gives the G-League plan the same money limits on Kyle's real file", () => {
    const limits = real.leagues.hawks!.limits;
    expect(gleagueBidLimits(limits, 15_000, { gleagueBudgetUsed: 80_000, gleagueMonthSpent: 80_000 })).toEqual({ lifts: [] });
    expect(gleagueBidLimits(limits, 16_000, { gleagueBudgetUsed: 0, gleagueMonthSpent: 0 }).lifts.join(" ")).toMatch(/bid over \$15,000/);
    expect(gleagueBidLimits(limits, 15_000, { gleagueBudgetUsed: 90_000, gleagueMonthSpent: 0 }).refuse).toMatch(/over the G-League budget of \$100,000/);
    expect(gleagueBidLimits(limits, 15_000, { gleagueBudgetUsed: 0, gleagueMonthSpent: 90_000 }).lifts.join(" ")).toMatch(/this month/);
    expect(gleagueBidLimits(limits, 2_000, {}).lifts).toHaveLength(2);
  });
  it("names the limits no code checks, each one still in the schema", () => {
    expect(Object.keys(NOT_ENFORCED)).toEqual(["addDropsPerWeek"]);
    expect(real.leagues.hypeseason!.limits.addDropsPerWeek).toBe(2);
  });
});

describe("tiers the ladder decides (audit Dec 22 2026, H-04)", () => {
  const real = loadPolicy(policyFile);
  const ladder = new Map((leaguesFile as unknown as { leagues: { id: string; automation?: Record<string, string> }[] }).leagues.map((l) => [l.id, l.automation ?? {}]));
  it("names only leagues the policy file has, and the moves they list", () => {
    for (const [id, e] of Object.entries(TIER_SET_ELSEWHERE)) {
      expect(real.leagues[id], id).toBeDefined();
      if (e.kinds !== "all") for (const k of e.kinds) expect(real.leagues[id]!.tiers[k], `${id} ${k}`).toBeDefined();
    }
  });
  it("marks the Hawks' lineup tier and every HypeSeason tier, never another Hawks or Gwinnett tier", () => {
    expect(tierSetElsewhere("hawks", "set_lineup")).toMatch(/ladder/);
    expect(tierSetElsewhere("hawks", "gleague_bid")).toBeUndefined();
    expect(tierSetElsewhere("gwinnett", "set_lineup")).toBeUndefined();
    for (const k of Object.keys(real.leagues.hypeseason!.tiers)) expect(tierSetElsewhere("hypeseason", k as never), k).toMatch(/ladder/);
  });
  it("says what the ladder says today", () => {
    // The page's line quotes the ladder's lineup setting; a ladder change that leaves the line behind fails here.
    expect(ladder.get("hawks")!.set_lineup).toBe("auto");
    expect(TIER_SET_ELSEWHERE.hawks!.why).toContain("set_lineup auto");
    expect(ladder.get("hypeseason")!.set_lineup).toBe("recommend");
    expect(TIER_SET_ELSEWHERE.hypeseason!.why).toContain("every lineup waits for your Approve");
  });
});

describe("Gwinnett's lineup holds (audits B-10, X-04, BUG-032)", () => {
  it("hold every save for Approve until the ruleset is accepted and a game-day page is captured, and say so", () => {
    expect(gwinnettLineupHolds({ rulesetStatus: "draft", gameDayCapture: null })).toEqual(["draft-ruleset", "no-game-day-page"]);
    expect(heldLineupTier(gwinnettLineupHolds({ rulesetStatus: "draft", gameDayCapture: null }))).toBe("Approve (until the ruleset is accepted and a game-day page is captured)");
    expect(heldLineupTier(gwinnettLineupHolds({ rulesetStatus: "accepted", gameDayCapture: null }))).toBe("Approve (until a game-day page is captured)");
    expect(heldLineupTier(gwinnettLineupHolds({ rulesetStatus: "draft", gameDayCapture: "fixtures/baseball/fods/lineup-game-day.html" }))).toBe("Approve (until the ruleset is accepted)");
    expect(gwinnettLineupHolds({ rulesetStatus: "accepted", gameDayCapture: "fixtures/baseball/fods/lineup-game-day.html" })).toEqual([]);
    expect(heldLineupTier([])).toBeUndefined();
  });
});
