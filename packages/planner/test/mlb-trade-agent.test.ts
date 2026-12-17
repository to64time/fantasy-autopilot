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
  pitchText,
  pitchWhy,
  readReply,
  talkPostIds,
  talkPushes,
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
    // Without the setting both kinds go.
    expect(pickPitches({ ...base, sheet: sheet(offers) }).picks.map((p) => p.offer.key)).toEqual(["m", "a"]);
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
    expect(why(offer({ key: "a", team: "Durham", kind: "move", get: [] }), { rosters: [] })).toBeUndefined();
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
    expect(why(offer({ key: "a", team: "Memphis", give: [{ name: "Joe Musgrove" }], get: [] }), { talks: [talk({})] })).toMatch(/Musgrove is in another open offer/);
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
    const r = pickPitches({ ...base, sheet: sheet(offers) });
    expect(r.picks.map((p) => p.offer.key)).toEqual(["a", "c"]);
    expect(Object.fromEntries(r.skipped.map((s) => [s.key, s.why]))).toEqual({ b: "a talk with Durham is open", d: "today's pitches are picked" });
    // One made earlier today leaves room for one.
    const later = pickPitches({ ...base, sheet: sheet(offers.slice(2)), rows: [row({ key: "a", status: "awaiting_approval", createdAt: "2026-12-11T17:00:00Z", day: TODAY })] });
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
});

describe("the talks", () => {
  const pitch: SentPitch = { actionId: "act1", key: "a", team: "Durham", teamId: "id-Durham", to: "U0AH3F44V44", channel: "D0AAA111", ts: "1765476000.000100", sentAt: "2026-12-11T18:00:00.000Z", give: ["Jake Cronenworth", "Joe Musgrove"], get: ["Drew Rasmussen"], text: "Would you do…?" };
  const msg = (id: string, user: string, ts: string, text: string): TalkMessage => ({ id: `D0AAA111:${ts}`, channelId: "D0AAA111", userId: user, ts, at: new Date(Number(ts) * 1000).toISOString(), text });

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
