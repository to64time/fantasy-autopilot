/**
 * Gwinnett's trade agent (Kyle, Dec 11 2026: "all of them if you can", the trade agent "sends fair offers from the trade
 * finder to the right GMs and tracks their replies"; his card "Slack DM as you"; docs/BASEBALL-TRADE-AGENT.md): the
 * sheet and owners files, the DM's words, the daily picks and every reason an offer waits, the reading of an answer,
 * the talks and their pushes.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type PickInput,
  type PitchRow,
  type RosterView,
  type SentPitch,
  type TalkMessage,
  type TradeAgentConfig,
  type TradeSheet,
  type TradeSheetOffer,
  nameKey,
  parseTradeAgentConfig,
  parseTradeSheet,
  pickPitches,
  parseTradeProtections,
  pitchText,
  pitchWhy,
  readReply,
  talkPostIds,
  talkPushes,
  teamStates,
  trackTalks,
} from "../src/mlb/trade-agent";

const NOW = new Date("2026-12-11T18:00:00Z"); // 10 AM PST
const TODAY = "2026-12-11";

function offer(o: Partial<TradeSheetOffer> & Pick<TradeSheetOffer, "key" | "team">): TradeSheetOffer {
  return {
    source: "idea",
    kind: "get",
    teamId: `id-${o.team}`,
    give: [{ name: "Jake Cronenworth", fodsId: "p-cron", cover: 0.5 }],
    get: [{ name: "Drew Rasmussen", fodsId: "p-ras" }],
    gwinnettGainM: 5,
    partnerGainM: 4,
    neutralBalanceM: 1,
    mayLookLopsided: false,
    salary2027M: null,
    givesCore: [],
    priority: 1,
    ...o,
  } as TradeSheetOffer;
}

const sheet = (offers: TradeSheetOffer[], asOf = "2026-12-11"): TradeSheet => ({ version: 1, asOf, maxAgeDays: 21, offers });

const config: TradeAgentConfig = {
  pitchesPerDay: 2,
  minGainM: 1,
  lopsidedM: 10,
  quietAfterDays: 5,
  afterPassDays: 3,
  passesToStop: 2,
  repitchExpiredDays: 7,
  rejectedDays: 30,
  rosterMaxAgeDays: 9,
  owners: [
    { team: "Durham", teamId: "id-Durham", slackUser: "U0AH3F44V44", slackName: "Durham Bulls (Mike)" },
    { team: "Memphis", teamId: "id-Memphis", slackUser: "U04MYB8NMLM", slackName: "Justin" },
    { team: "Nashville", teamId: "id-Nashville", slackUser: "U08EQDNUCQH" },
  ],
};

/** Kyle named these two for a salary move (trade-agent.json `moveNames`). */
const movers: TradeAgentConfig = { ...config, moveNames: ["Jesse Winker", "David Peterson"] };

const roster = (team: string, players: Array<[string, string]>, readAt = "2026-12-11T16:30:00Z", teamId?: string): RosterView => ({
  team,
  ...(teamId ? { teamId } : {}),
  readAt,
  ids: new Set(players.map(([id]) => id)),
  names: new Set(players.map(([, n]) => nameKey(n))),
});

const gwinnett = roster("Gwinnett Stripers", [["p-cron", "Jake Cronenworth"], ["p-mus", "Joe Musgrove"], ["p-win", "Jesse Winker"], ["p-pet", "David Peterson"]]);
const durham = roster("Durham", [["p-ras", "Drew Rasmussen"]], "2026-12-10T03:42:00Z", "id-Durham");

const base: PickInput = { sheet: sheet([offer({ key: "a", team: "Durham" })]), config, now: NOW, today: TODAY, rows: [], talks: [], gwinnett, rosters: [durham] };

describe("the files", () => {
  it("reads the committed sheet and owners", () => {
    const s = parseTradeSheet(JSON.parse(readFileSync(new URL("../../../leagues/baseball/trade-offers.json", import.meta.url), "utf8")));
    expect(s.offers.length).toBeGreaterThan(0);
    const c = parseTradeAgentConfig(JSON.parse(readFileSync(new URL("../../../leagues/baseball/trade-agent.json", import.meta.url), "utf8")));
    expect(c.owners.length).toBeGreaterThan(20);
    // Every owner on record names a team on the sheet's league (no owner listed twice).
    expect(new Set(c.owners.map((o) => o.slackUser)).size).toBe(c.owners.length);
    // Every other AAA team has its owner on record, under FODS's own team id (the desk's list of the 30): Sacramento
    // is Joe Henderson since Kyle's "just do joe" (Dec 21 2026), so no team is left without one.
    const desk = JSON.parse(readFileSync(new URL("../../../leagues/baseball/desk.json", import.meta.url), "utf8")) as {
      myTeam: { id: string };
      teams: { id: string; name: string }[];
    };
    const others = desk.teams.filter((t) => t.id !== desk.myTeam.id);
    expect(others).toHaveLength(29);
    expect(c.owners.map((o) => [o.teamId, o.team]).sort()).toEqual(others.map((t) => [t.id, t.name]).sort());
    expect(c.noOwner ?? []).toEqual([]);
    // Round 2 (Dec 16 2026): gets only, each one raising Gwinnett's 2027 lineup and filling a slot, from today's roster.
    // On the playing-time model v1 (PR #261) the finder found no fair get without a core player, so the sheet may
    // hold none: then the agent pitches nothing, which is the honest answer.
    expect(c.kinds).toEqual(["get"]);
    expect(s.base).toMatch(/as it stands/);
    const gets = s.offers.filter((o) => o.kind === "get");
    for (const o of gets) {
      expect(o.lineupPar2027 ?? 0).toBeGreaterThanOrEqual(10);
      expect(o.fills2027).toBeTruthy();
      expect(o.partnerTalentRatio ?? 0).toBeGreaterThanOrEqual(0.8);
    }
  });

  it("refuses a sheet with a key twice and an owner on two teams", () => {
    expect(() => parseTradeSheet(sheet([offer({ key: "a", team: "Durham" }), offer({ key: "a", team: "Memphis" })]))).toThrow(/a/);
    expect(() => parseTradeAgentConfig({ ...config, owners: [config.owners[0], { ...config.owners[1], slackUser: config.owners[0]!.slackUser }] })).toThrow(/listed for/);
  });

  it("refuses a cover above half the salary", () => {
    expect(() => parseTradeSheet(sheet([offer({ key: "a", team: "Durham", give: [{ name: "X", cover: 0.75 }] })]))).toThrow();
  });
});

describe("the DM", () => {
  it("asks one question with the cover", () => {
    expect(pitchText(offer({ key: "a", team: "Durham", give: [{ name: "Jake Cronenworth", cover: 0.5 }, { name: "Joe Musgrove" }] }))).toBe(
      "Would you do Jake Cronenworth + Joe Musgrove for Drew Rasmussen, with me covering 50% of Jake Cronenworth's salary?",
    );
  });
  it("says nothing back for a salary move", () => {
    expect(pitchText(offer({ key: "b", team: "Memphis", kind: "move", give: [{ name: "Jesse Winker" }], get: [] }))).toBe("Would you take Jesse Winker for nothing back?");
  });
});

describe("why, for Kyle's push", () => {
  it("says what a get does for Gwinnett in 2027 and why the other GM should say yes", () => {
    expect(
      pitchWhy(offer({ key: "a", team: "Syracuse Mets", get: [{ name: "Bryan Reynolds" }], lineupPar2027: 51, fills2027: "OF", salary2027M: -0.44, partnerGainM: 7.98, partnerTalentRatio: 1.08, onTradeBlock: true })),
    ).toBe(
      "Gwinnett: Bryan Reynolds starts at OF in 2027, +51 lineup points in 2027, 2027 salary -$0.4M. Syracuse Mets: +$8.0M of value by their own reading, 1.08x the talent they send, salary aside, he is on their trade block.",
    );
  });
  it("says what a salary move costs the lineup", () => {
    expect(pitchWhy(offer({ key: "b", team: "Memphis", kind: "move", get: [], lineupPar2027: -19.9, salary2027M: -9.78, partnerGainM: 8.62 }))).toBe(
      "Gwinnett: -20 lineup points in 2027, 2027 salary -$9.8M. Memphis: +$8.6M of value by their own reading.",
    );
  });
  it("says a salary change that rounds to nothing without a sign", () => {
    expect(pitchWhy(offer({ key: "c", team: "Columbus Clippers", get: [{ name: "Andres Munoz" }], lineupPar2027: 10, fills2027: "RP", salary2027M: -0.03, partnerGainM: 2.0 }))).toBe(
      "Gwinnett: Andres Munoz starts at RP in 2027, +10 lineup points in 2027, 2027 salary $0.0M. Columbus Clippers: +$2.0M of value by their own reading.",
    );
  });
});

describe("the picks", () => {
  it("picks a fair offer for its owner", () => {
    const r = pickPitches(base);
    expect(r.stop).toBeUndefined();
    expect(r.picks.map((p) => [p.offer.key, p.owner.slackUser])).toEqual([["a", "U0AH3F44V44"]]);
    expect(r.picks[0]!.why).toMatch(/^Durham: \+\$4\.0M of value/);
  });

  it("pitches only the kinds the settings name", () => {
    const offers = [
      offer({ key: "m", team: "Memphis", priority: 1, kind: "move", give: [{ name: "Jesse Winker", fodsId: "p-win" }], get: [] }),
      offer({ key: "a", team: "Durham", priority: 2 }),
    ];
    const r = pickPitches({ ...base, sheet: sheet(offers), config: { ...config, kinds: ["get"] } });
    expect(r.picks.map((p) => p.offer.key)).toEqual(["a"]);
    expect(r.skipped).toEqual([expect.objectContaining({ key: "m", why: "salary moves are not pitched (trade-agent.json kinds)" })]);
    // Without the setting both kinds go, a move only for a player Kyle named.
    expect(pickPitches({ ...base, sheet: sheet(offers), config: movers }).picks.map((p) => p.offer.key)).toEqual(["m", "a"]);
  });

  it("never pitches a salary move for a player Kyle did not name, whatever `kinds` says (audit B-63)", () => {
    const dump = offer({ key: "m", team: "Memphis", kind: "move", give: [{ name: "Logan Webb", fodsId: "p-webb" }, { name: "Jesse Winker", fodsId: "p-win" }], get: [] });
    const g = { ...gwinnett, ids: new Set([...gwinnett.ids, "p-webb"]) };
    for (const kinds of [undefined, ["get", "move"] as const, ["move"] as const]) {
      const r = pickPitches({ ...base, gwinnett: g, sheet: sheet([dump]), config: { ...config, ...(kinds ? { kinds: [...kinds] } : {}) } });
      expect(r.picks).toEqual([]);
      expect(r.skipped[0]!.why).toMatch(/salary move \(nothing back\) is pitched only for a player Kyle named, and Logan Webb is not one/);
    }
    // One of two named is not enough; a row marked "get" with nothing back is a move all the same.
    expect(pickPitches({ ...base, gwinnett: g, sheet: sheet([dump]), config: movers }).picks).toEqual([]);
    expect(pickPitches({ ...base, gwinnett: g, sheet: sheet([{ ...dump, kind: "get" }]) }).picks).toEqual([]);
    expect(pickPitches({ ...base, gwinnett: g, sheet: sheet([dump]), config: { ...movers, moveNames: ["Jesse Winker", "Logan Webb"] } }).picks).toHaveLength(1);
  });

  it("never offers a player Kyle keeps or named core, whatever the sheet says (audit B-14, B-62)", () => {
    const hall = offer({ key: "h", team: "Durham", give: [{ name: "DL Hall", fodsId: "p-hall" }, { name: "Joe Musgrove", fodsId: "p-mus" }] });
    const g = { ...gwinnett, ids: new Set([...gwinnett.ids, "p-hall"]) };
    // An old sheet with no core flag and no keep list: without the list he would be pitched.
    expect(pickPitches({ ...base, gwinnett: g, sheet: sheet([hall]) }).picks).toHaveLength(1);
    const kept = pickPitches({ ...base, gwinnett: g, sheet: sheet([hall]), protect: { keep: ["DL Hall"], core: [] } });
    expect(kept.picks).toEqual([]);
    expect(kept.skipped[0]!.why).toMatch(/DL Hall is kept: never offered until Kyle says/);
    // Another spelling of him, the sheet's own keep list, a named core player, and `allowCore` changes nothing.
    expect(pickPitches({ ...base, gwinnett: g, sheet: sheet([{ ...hall, give: [{ name: "D.L. Hall", fodsId: "p-hall" }] }]), protect: { keep: ["DL Hall"], core: [] } }).picks).toEqual([]);
    expect(pickPitches({ ...base, gwinnett: g, sheet: { ...sheet([hall]), keep: ["DL Hall"] } }).picks).toEqual([]);
    expect(pickPitches({ ...base, gwinnett: g, sheet: sheet([{ ...hall, allowCore: true }]), protect: { keep: ["DL Hall"], core: [] } }).picks).toEqual([]);
    const core = pickPitches({ ...base, sheet: sheet([offer({ key: "a", team: "Durham", allowCore: true })]), protect: { keep: [], core: ["Jake Cronenworth"] } });
    expect(core.skipped[0]!.why).toMatch(/Jake Cronenworth is core by Kyle's word/);
    // The deadline plan's offers go through the same check (a `deadline` row that would send him).
    expect(pickPitches({ ...base, gwinnett: g, sheet: sheet([{ ...hall, source: "deadline" }]), protect: { keep: ["DL Hall"], core: [] } }).picks).toEqual([]);
  });

  it("holds a pitch to the 2027 budget and the ceiling (audit B-64)", () => {
    const protect = { keep: [], core: [], ceiling: 264_000_000 };
    const adds = offer({ key: "a", team: "Durham", salary2027M: 5 });
    expect(why({ ...adds, fits2027Budget: false })).toMatch(/more 2027 salary than the plan leaves/);
    expect(why({ ...adds, fits2027Budget: true })).toBeUndefined();
    expect(why(adds, { protect, money: { payroll2027: 250_000_000, heldBids: 8_000_000 } })).toBeUndefined();
    expect(why(adds, { protect, money: { payroll2027: 250_000_000, heldBids: 10_000_000 } })).toMatch(/would take 2027 payroll to \$265\.0M with the open bids, over the \$264\.0M ceiling/);
    expect(why(adds, { protect, money: {} })).toMatch(/2027 payroll is not known/);
    expect(why(adds, { protect })).toMatch(/2027 payroll is not known/);
    // The tenders FODS does not carry yet count as the bids count them (audit BUG-071); a stale read is said.
    expect(why(adds, { protect, money: { payroll2027: 250_000_000, heldBids: 8_000_000, tenders: 2_000_000 } })).toMatch(/would take 2027 payroll to \$265\.0M with the open bids and \$2\.0M of tenders not on FODS's payroll yet, over the \$264\.0M ceiling/);
    expect(why(adds, { protect, money: { payroll2027: 250_000_000, heldBids: 8_000_000, tenders: 1_000_000 } })).toBeUndefined();
    expect(why(adds, { protect, money: { heldBids: 0, payrollNote: "the desk's last read of it is 2 days old" } })).toBe("adds 2027 salary, and Gwinnett's 2027 payroll is not known (the desk's last read of it is 2 days old): not pitched until it is");
    // A deal that sheds or keeps salary is not held by the ceiling.
    expect(why(offer({ key: "a", team: "Durham", salary2027M: -7.4 }), { protect, money: { payroll2027: 270_000_000 } })).toBeUndefined();
    expect(why(offer({ key: "a", team: "Durham", salary2027M: null }), { protect })).toBeUndefined();
  });

  it("reads the kept names, the named core and the ceiling from the files the finder and the deadline plan read", () => {
    const offseason = { season: 2027, money: { taxLine: { "2026": 241_000_000, "2027": 244_000_000, later: 244_000_000 } }, budget: { overMax: 20_000_000 }, trades: { realism: { keep: ["DL Hall"] } } };
    expect(parseTradeProtections(offseason, { core: { named: ["Spencer Strider"] } })).toEqual({ keep: ["DL Hall"], core: ["Spencer Strider"], ceiling: 264_000_000, season: 2027 });
    expect(parseTradeProtections({ ...offseason, trades: { realism: {} } }, { core: { named: [] } }).keep).toEqual([]);
    expect(() => parseTradeProtections({ ...offseason, trades: { realism: { keep: "DL Hall" } } }, { core: { named: [] } })).toThrow(/offseason plan: trades\.realism\.keep/);
    expect(() => parseTradeProtections(offseason, { core: {} })).toThrow(/deadline plan: core\.named/);
    // The files as committed: Hall is kept, the ceiling is $274M (Kyle's card of Dec 16 2026).
    const real = parseTradeProtections(JSON.parse(readFileSync(new URL("../../../leagues/baseball/offseason-2027.json", import.meta.url), "utf8")), JSON.parse(readFileSync(new URL("../../../leagues/baseball/deadline-2027.json", import.meta.url), "utf8")));
    expect(real.keep).toContain("DL Hall");
    expect(real.ceiling).toBe(274_000_000);
  });

  it("stops on an old sheet or no Gwinnett read", () => {
    expect(pickPitches({ ...base, sheet: sheet(base.sheet.offers, "2026-11-01") }).stop).toMatch(/days old/);
    const { gwinnett: _g, ...noRead } = base;
    expect(pickPitches(noRead as PickInput).stop).toMatch(/Gwinnett roster/);
    expect(pickPitches({ ...base, gwinnett: { ...gwinnett, readAt: "2026-11-20T00:00:00Z" } }).stop).toMatch(/Gwinnett roster/);
  });

  const why = (o: TradeSheetOffer, extra: Partial<PickInput> = {}) => pickPitches({ ...base, sheet: sheet([o]), ...extra }).skipped[0]?.why;

  it("skips what is not fair or not Kyle's to send", () => {
    expect(why(offer({ key: "a", team: "Durham", gwinnettGainM: 0.5 }))).toMatch(/Gwinnett gains under/);
    expect(why(offer({ key: "a", team: "Durham", partnerGainM: 0.2 }))).toMatch(/Durham gains under/);
    expect(why(offer({ key: "a", team: "Durham", neutralBalanceM: 14 }))).toMatch(/one-sided/);
    expect(why(offer({ key: "a", team: "Durham", givesCore: ["DL Hall"] }))).toMatch(/core player/);
    expect(why(offer({ key: "a", team: "Durham", givesCore: ["DL Hall"], allowCore: true }))).toBeUndefined();
    expect(why(offer({ key: "a", team: "Sacramento", teamId: "id-Sac" }))).toMatch(/no Slack owner/);
    expect(why(offer({ key: "a", team: "Durham" }), { goneUsers: new Set(["U0AH3F44V44"]) })).toMatch(/left the AAA Slack/);
  });

  it("checks FODS: players still there, a fresh read of theirs", () => {
    expect(why(offer({ key: "a", team: "Durham", give: [{ name: "Gone Guy", fodsId: "p-x" }] }))).toMatch(/no longer on Gwinnett/);
    expect(why(offer({ key: "a", team: "Durham", get: [{ name: "Someone Else", fodsId: "p-y" }] }))).toMatch(/no longer on Durham/);
    expect(why(offer({ key: "a", team: "Durham" }), { rosters: [{ ...durham, readAt: "2026-11-25T00:00:00Z" }] })).toMatch(/no recent read/);
    // A move asks nothing back: no partner roster needed.
    expect(why(offer({ key: "a", team: "Durham", kind: "move", get: [] }), { rosters: [], config: { ...config, moveNames: ["Jake Cronenworth"] } })).toBeUndefined();
    // Without a FODS id the name is matched.
    expect(why(offer({ key: "a", team: "Durham", give: [{ name: "Joe Musgrove" }] }))).toBeUndefined();
  });

  const row = (r: Partial<PitchRow>): PitchRow => ({ actionId: "x", key: "a", team: "Durham", give: ["Jake Cronenworth"], status: "confirmed", createdAt: "2026-12-05T18:00:00Z", day: "2026-12-05", ...r });

  it("never pitches the same offer twice, and waits after a no", () => {
    expect(why(offer({ key: "a", team: "Durham" }), { rows: [row({ status: "awaiting_approval", createdAt: "2026-12-11T17:00:00Z", day: TODAY })] })).toMatch(/already waiting/);
    expect(why(offer({ key: "a", team: "Durham" }), { rows: [row({})] })).toMatch(/already sent/);
    expect(why(offer({ key: "a", team: "Durham" }), { rows: [row({ status: "failed" })] })).toMatch(/send failed/);
    expect(why(offer({ key: "a", team: "Durham" }), { rows: [row({ status: "cancelled" })] })).toMatch(/you rejected/);
    expect(why(offer({ key: "a", team: "Durham" }), { rows: [row({ status: "cancelled", createdAt: "2026-10-01T00:00:00Z" })] })).toBeUndefined();
    expect(why(offer({ key: "a", team: "Durham" }), { rows: [row({ status: "expired" })] })).toMatch(/not approved last time/);
    expect(why(offer({ key: "a", team: "Durham" }), { rows: [row({ status: "expired", createdAt: "2026-12-01T00:00:00Z" })] })).toBeUndefined();
  });

  const talk = (t: Partial<SentPitch & { status: string; open: boolean; lastAt: string }>) =>
    ({ actionId: "t", key: "z", team: "Durham", channel: "D1", ts: "1", sentAt: "2026-12-06T18:00:00Z", give: ["Joe Musgrove"], get: [], text: "", status: "waiting", open: true, lastAt: "2026-12-06T18:00:00Z", replies: [], read: "", ...t }) as never;

  it("keeps one talk a team, a player in one offer, and stops after two passes", () => {
    expect(why(offer({ key: "a", team: "Durham" }), { talks: [talk({})] })).toMatch(/talk with Durham is open/);
    expect(why(offer({ key: "a", team: "Memphis", give: [{ name: "Joe Musgrove" }], get: [] }), { talks: [talk({})], config: { ...config, moveNames: ["Joe Musgrove"] } })).toMatch(/Musgrove is in another open offer/);
    expect(why(offer({ key: "a", team: "Durham" }), { talks: [talk({ status: "pass", open: false, lastAt: "2026-12-10T18:00:00Z" })] })).toMatch(/passed less than 3 days/);
    expect(why(offer({ key: "a", team: "Durham" }), { talks: [talk({ status: "pass", open: false }), talk({ actionId: "u", status: "pass", open: false })] })).toMatch(/passed 2 times/);
    expect(why(offer({ key: "a", team: "Durham" }), { talks: [talk({ status: "pass", open: false })] })).toBeUndefined();
  });

  it("makes two a day at most, one per team, in the sheet's order", () => {
    const offers = [
      offer({ key: "a", team: "Durham", priority: 1 }),
      offer({ key: "b", team: "Durham", priority: 2, give: [{ name: "Joe Musgrove", fodsId: "p-mus" }] }),
      offer({ key: "c", team: "Memphis", priority: 3, kind: "move", give: [{ name: "Jesse Winker", fodsId: "p-win" }], get: [] }),
      offer({ key: "d", team: "Nashville", priority: 4, kind: "move", give: [{ name: "David Peterson", fodsId: "p-pet" }], get: [] }),
    ];
    const r = pickPitches({ ...base, sheet: sheet(offers), config: movers });
    expect(r.picks.map((p) => p.offer.key)).toEqual(["a", "c"]);
    expect(Object.fromEntries(r.skipped.map((s) => [s.key, s.why]))).toEqual({ b: "a talk with Durham is open", d: "today's pitches are picked" });
    // One made earlier today leaves room for one.
    const later = pickPitches({ ...base, config: movers, sheet: sheet(offers.slice(2)), rows: [row({ key: "a", status: "awaiting_approval", createdAt: "2026-12-11T17:00:00Z", day: TODAY })] });
    expect(later.picks.map((p) => p.offer.key)).toEqual(["c"]);
  });
});

describe("an answer", () => {
  it.each([
    ["Deal", "yes"],
    ["yeah I'd do that", "yes"],
    ["Sounds good, let's do it", "yes"],
    ["I'll pass", "pass"],
    ["No thanks", "pass"],
    ["Not interested right now", "pass"],
    ["Would you do it for Musgrove + a 2nd instead?", "counter"],
    ["How about Rasmussen for Cronenworth straight up", "counter"],
    ["What's his salary next year?", "question"],
    ["lol", "other"],
  ])("reads %j as %s", (text, kind) => {
    expect(readReply(text)).toBe(kind);
  });

  // Audit B-13: each of these was read as "yes" on a bare "sure", "deal", "done", "accept" or "works for me".
  it.each([
    ["Not sure about that one", "other"],
    ["Not a great deal for me", "pass"],
    ["I don't think that works for me", "pass"],
    ["I can't accept that", "pass"],
    ["I'm done trading for the winter", "pass"],
    ["That's a big deal, let me look", "other"],
    ["I already made a deal with Durham", "other"],
    ["Sure, let me think about it", "other"],
    ["Not sure yet, who else is available?", "question"],
  ])("never reads %j as a yes: %s", (text, kind) => {
    expect(readReply(text)).toBe(kind);
    expect(readReply(text)).not.toBe("yes");
  });

  // Audit B-13: each of these was read as "pass" on a leading "no" or the bare word "pass".
  it.each([
    ["No brainer, done", "yes"],
    ["No way I'd turn that down, send it", "yes"],
    ["He's my best pass rusher lol", "other"],
  ])("never reads %j as a pass: %s", (text, kind) => {
    expect(readReply(text)).toBe(kind);
  });

  it.each([
    // Refusals, negations first.
    ["yeah no thanks", "pass"],
    ["Nah", "pass"],
    ["No.", "pass"],
    ["I'm gonna pass on that", "pass"],
    ["Hard pass", "pass"],
    ["That doesn't work for me", "pass"],
    ["I won't do that", "pass"],
    ["I wouldn't do that one", "pass"],
    ["Don't think so", "pass"],
    ["I'll keep him", "pass"],
    ["That's too much for me", "pass"],
    ["Not enough coming back", "pass"],
    ["I'm good, thanks", "pass"],
    // Hedges and anything unclear: Kyle's to read, never a yes and never a pass.
    ["Let me think about it", "other"],
    ["Maybe, give me a day", "other"],
    ["I'll get back to you", "other"],
    ["Yes, why not", "other"],
    ["yeah no", "other"],
    ["I'm not done looking at it", "other"],
    ["No problem", "other"],
    ["Interesting", "other"],
    ["Might do it, is he healthy?", "question"],
    ["Is it a done deal?", "question"],
    // Clear acceptances.
    ["Done.", "yes"],
    ["Deal!", "yes"],
    ["Sure", "yes"],
    ["Sure, no problem", "yes"],
    ["Yep, send it", "yes"],
    ["I accept", "yes"],
    ["Works for me", "yes"],
    ["It's a deal", "yes"],
    ["You've got a deal", "yes"],
    ["I'm in", "yes"],
    ["Absolutely, propose it", "yes"],
    ["", "other"],
  ])("reads %j as %s", (text, kind) => {
    expect(readReply(text)).toBe(kind);
  });
});

describe("the talks", () => {
  const pitch: SentPitch = { actionId: "act1", key: "a", team: "Durham", teamId: "id-Durham", to: "U0AH3F44V44", channel: "D0AAA111", ts: "1765476000.000100", sentAt: "2026-12-11T18:00:00.000Z", give: ["Jake Cronenworth", "Joe Musgrove"], get: ["Drew Rasmussen"], text: "Would you do…?" };
  const msg = (id: string, user: string, ts: string, text: string): TalkMessage => ({ id: `D0AAA111:${ts}`, channelId: "D0AAA111", userId: user, ts, at: new Date(Number(ts) * 1000).toISOString(), text });

  it("gives a reply to the newest pitch before it only (audit B-12)", () => {
    // A first pitch that went quiet, then a second to the same owner in the same DM; he answers the second.
    const first: SentPitch = { ...pitch, actionId: "act1", key: "a", ts: "1764900000.000100", sentAt: "2026-12-05T02:00:00.000Z" };
    const second: SentPitch = { ...pitch, actionId: "act2", key: "b", give: ["Jesse Winker"], get: ["Someone Else"], text: "Would you do Winker for Someone Else?" };
    const msgs = [
      msg("0", "U0CQTKWR9R7", second.ts, second.text), // the second pitch itself, as the Slack read stores it
      msg("1", "U0AH3F44V44", "1765479600.000100", "no thanks"),
    ];
    const talks = trackTalks([first, second], msgs, { now: NOW, quietAfterDays: 5 });
    expect(talks.map((t) => [t.actionId, t.status, t.open, t.replies.filter((r) => !r.mine).length])).toEqual([
      ["act1", "quiet", false, 0],
      ["act2", "pass", false, 1],
    ]);
    // One refusal is one pass, and one push, quoting the pitch it answered.
    expect(teamStates([], talks).passes.get("Durham")).toBe(1);
    const pushes = talkPushes(talks, new Set());
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ actionId: "act2" });
    expect(pushes[0]!.body).toMatch(/Your pitch: Would you do Winker for Someone Else\?/);
    // An answer between the two pitches still belongs to the first.
    const early = trackTalks([first, second], [msg("2", "U0AH3F44V44", "1764903600.000100", "I'll pass"), ...msgs], { now: NOW, quietAfterDays: 5 });
    expect(early.map((t) => t.status)).toEqual(["pass", "pass"]);
    expect(early[0]!.replies.map((r) => r.text)).toEqual(["I'll pass"]);
    // Another DM's pitch bounds nothing here.
    const other: SentPitch = { ...second, actionId: "act3", channel: "D0BBB222", team: "Memphis" };
    expect(trackTalks([first, other], msgs, { now: NOW, quietAfterDays: 5 })[0]!.status).toBe("pass");
  });

  it("waits, then reads their answer, never Kyle's own words", () => {
    expect(trackTalks([pitch], [], { now: NOW, quietAfterDays: 5 })[0]!.status).toBe("waiting");
    const msgs = [msg("1", "U0CQTKWR9R7", "1765476100.000100", "no rush"), msg("2", "U0AH3F44V44", "1765479600.000100", "I'll pass on that one")];
    const [t] = trackTalks([pitch], msgs, { now: NOW, quietAfterDays: 5 });
    expect(t!.status).toBe("pass");
    expect(t!.open).toBe(false);
    expect(t!.replies.map((r) => [r.mine, r.kind])).toEqual([[true, "other"], [false, "pass"]]);
    // A message before the pitch or in another DM is not part of it.
    expect(trackTalks([pitch], [msg("0", "U0AH3F44V44", "1765470000.000100", "deal")], { now: NOW, quietAfterDays: 5 })[0]!.status).toBe("waiting");
  });

  it("closes as traded when FODS shows the trade, and as quiet after the days", () => {
    const traded = trackTalks([pitch], [], { now: NOW, quietAfterDays: 5, activity: [{ at: "2026-12-12T03:00:00Z", type: "Trade", team: "Durham Bulls", details: "Gwinnett Stripers trade Jake Cronenworth, Joe Musgrove to Durham Bulls for Drew Rasmussen" }] });
    expect(traded[0]!.status).toBe("traded");
    expect(traded[0]!.open).toBe(false);
    const quiet = trackTalks([pitch], [], { now: new Date("2026-12-17T19:00:00Z"), quietAfterDays: 5 });
    expect([quiet[0]!.status, quiet[0]!.open]).toEqual(["quiet", false]);
  });

  it("pushes each answer once, with the next step", () => {
    const msgs = [msg("2", "U0AH3F44V44", "1765479600.000100", "Deal, send it on FODS")];
    const talks = trackTalks([pitch], msgs, { now: NOW, quietAfterDays: 5 });
    const pushes = talkPushes(talks, new Set());
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.title).toBe("Durham says yes on your trade pitch");
    expect(pushes[0]!.body).toMatch(/make it on FODS yourself/);
    expect(talkPushes(talks, new Set(pushes[0]!.postIds))).toEqual([]);
    expect([...talkPostIds(talks)]).toEqual(["D0AAA111:1765479600.000100"]);
  });
});
