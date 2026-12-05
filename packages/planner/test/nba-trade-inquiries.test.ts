/**
 * Trade inquiries (Kyle, Dec 1 2026: "Counters for inquiries", "DMs only", "3 versions + theirs", "Notify me, post
 * nothing"): a DM that asks about one of Kyle's players without offering anything gets the Brainstorm's counters with
 * that team and the version built on the players of theirs named after it. The Knicks', Indiana's and the Lakers' DMs of
 * Nov 30 - Dec 1 2026 verbatim. Pure.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type BrainstormAsset, type BrainstormInput, type BrainstormTeam, BEST_FOR_YOU_SLACK, inquiryCounters, parseTradeRules } from "../src";
import type { TalkPost } from "../src/nba/league-talk";
import { type OfferTeam, ownFirstNames, readOffer } from "../src/nba/trade-offers";
import { type TradeInquiry, counterLine, counterPath, detectInquiries, draftInquiryReply, inquiryPush, leadCounter } from "../src/nba/trade-inquiries";

const ATL = "ey8ec4urmo1jpsti";
const NYK = "ntqrpbj7mo1jpstj";
const IND = "81imbx1nmo1jpstj";
const LAL = "moll1pqfmo1jpstj";

const hawks: OfferTeam = {
  teamId: ATL,
  name: "Atlanta Hawks",
  players: [
    { id: "05qtm", name: "Precious Achiuwa" },
    { id: "051p8", name: "Jordan Poole" },
    { id: "04ewr", name: "Kyle Kuzma" },
    { id: "076t9", name: "Darryn Peterson" },
  ],
  picks: [{ year: 2027, round: 1, from: "ATL", fromTeamId: ATL }],
};
const knicks: OfferTeam = { teamId: NYK, name: "New York Knicks", players: [{ id: "049ki", name: "Marvin Bagley" }, { id: "06v8f", name: "Tyrese Proctor" }, { id: "03nwm", name: "Devin Booker" }], picks: [{ year: 2030, round: 1, from: "BKN" }] };
const indiana: OfferTeam = { teamId: IND, name: "Indiana Pacers", players: [{ id: "ayton", name: "Deandre Ayton" }], picks: [] };
const lakers: OfferTeam = { teamId: LAL, name: "Los Angeles Lakers", players: [{ id: "lal1", name: "Somebody Else" }], picks: [] };
const teams = [hawks, knicks, indiana, lakers];

/** A DM post as League talk stores it; `mine` for Kyle's own. */
function dm(team: OfferTeam, at: string, text: string, mine = false, n = 0): TalkPost {
  const channel = { id: `D0${team.teamId.slice(0, 6).toUpperCase()}`, kind: "dm" as const };
  return { id: `${channel.id}:${Date.parse(at) / 1000}.00010${n}`, at, channel, kind: "dm", author: mine ? "Atlanta Hawks" : team.name, ...(mine ? { teamId: ATL, teamName: "Atlanta Hawks" } : { teamId: team.teamId, teamName: team.name }), mine, withTeamId: team.teamId, withTeamName: team.name, text, shopping: [], wants: [], mentions: [], needs: [], offers: [], openToAll: false, unmatched: [] };
}

// The Knicks, Tue Dec 1 2026 (PST): 6:33 AM, Kyle 7:08, 7:11, Kyle 7:15, 7:21.
const knicksDm = [
  dm(knicks, "2026-12-01T21:00:00.000Z", "Sounds like a plan ", false, 5),
  dm(knicks, "2026-12-01T15:15:40.575Z", "Ok I’m gonna see what his interest is and I'll let u know ", true, 4),
  dm(knicks, "2026-12-01T15:11:44.867Z", "Depends what your asking for him. I have bagley on a very similar deal, but expiring. Definitely wouldn't want to throw in any 1sts. Have 2nds. Could add another cheaper player as well", false, 3),
  dm(knicks, "2026-12-01T15:08:05.752Z", "Ok what did you have in mind? ", true, 2),
  dm(knicks, "2026-12-01T14:33:04.078Z", "Interested in precious ", false, 1),
];

describe("which DMs are inquiries", () => {
  it("the Knicks: \"Interested in precious\" asks about Achiuwa (lower case right after the asking words); Bagley named after it is theirs; Kyle's posts are its replies", () => {
    const qs = detectInquiries(knicksDm, { myTeamId: ATL, teams });
    expect(qs).toHaveLength(1);
    const q = qs[0]!;
    expect(q).toMatchObject({ teamId: NYK, players: [{ id: "05qtm", name: "Precious Achiuwa" }], theirs: [{ id: "049ki", name: "Marvin Bagley", at: "2026-12-01T15:11:44.867Z" }] });
    expect(q.replies?.map((r) => r.text.trim())).toEqual(["Ok what did you have in mind?", "Ok I’m gonna see what his interest is and I'll let u know"]);
  });

  it("Indiana: \"Interested in Poole\", then Ayton's expiring contract offered alone, is an inquiry with Ayton as theirs", () => {
    const posts = [dm(indiana, "2026-12-01T00:43:37.563Z", "offering Ayton’s expiring contract + two 2s", false, 2), dm(indiana, "2026-12-01T00:39:30.909Z", "Hey there. \nInterested in Poole", false, 1)];
    const qs = detectInquiries(posts, { myTeamId: ATL, teams });
    expect(qs.map((q) => [q.players.map((p) => p.name), q.theirs.map((t) => t.name)])).toEqual([[["Jordan Poole"], ["Deandre Ayton"]]]);
  });

  it("the Lakers: \"Maybe Achiuwa or Poole … lemme know\" asks about both (no offer phrase: the interest words count in a DM)", () => {
    const posts = [dm(lakers, "2026-12-01T21:59:14.740Z", "Maybe Achiuwa or Poole currently after bigger fish but maybe lemme know the am on either", false, 2), dm(lakers, "2026-12-01T21:50:48.335Z", "is there anybody on my team your interested in", true, 1)];
    expect(detectInquiries(posts, { myTeamId: ATL, teams }).map((q) => q.players.map((p) => p.name))).toEqual([["Precious Achiuwa", "Jordan Poole"]]);
  });

  it("never a channel post, Kyle's own post, an offer, a post naming none of Kyle's players, or a mention without an asking word", () => {
    const channel = { ...dm(knicks, "2026-12-01T16:00:00.000Z", "Interested in Poole"), channel: { id: "C0TRADEBLOCK", name: "tradeblock", kind: "channel" as const }, kind: "trade-block" as const };
    const offer = dm(knicks, "2026-12-01T17:00:00.000Z", "Bagley for Achiuwa?", false, 7);
    const mine = dm(knicks, "2026-12-01T18:00:00.000Z", "Interested in Bagley", true, 8);
    const none = dm(knicks, "2026-12-01T19:00:00.000Z", "Interested in Booker? he's mine lol", false, 9);
    const chat = dm(knicks, "2026-12-01T20:00:00.000Z", "Poole went off last night", false, 6);
    expect(detectInquiries([channel, offer, mine, none, chat], { myTeamId: ATL, teams, offers: [{ id: offer.id }] })).toEqual([]);
    // The offer reader keeps the offer: both sides.
    expect(readOffer(offer.text, knicks, hawks, { teams }).versions).toHaveLength(1);
  });

  it("small talk that names a player is no inquiry: the asking words must be in the player's own sentence, and a no is a no (audit, Dec 1 2026)", () => {
    const talk = [
      "Did you see Poole last night? I need to watch more of your games lol",
      "Congrats on the win, Kuzma went off. Maybe we play again in the finals",
      "Peterson looks like the real deal, thoughts on the rookie class?",
      "not interested in Poole anymore, thanks",
      "Poole went off last night lol, what a game. Do you think he keeps it up",
      "I'll pass on Kuzma, lmk if anything changes",
    ];
    for (const [k, text] of talk.entries()) expect(detectInquiries([dm(knicks, `2026-12-01T2${k}:00:00.000Z`, text, false, k)], { myTeamId: ATL, teams }), text).toEqual([]);
    // Still asking, in other words.
    const asks: Array<[string, string[]]> = [
      ["Poole looked great. What would it take to get him? jk, what would it take for Poole", ["Jordan Poole"]],
      ["Is Kuzma available?", ["Kyle Kuzma"]],
      ["would you move Achiuwa", ["Precious Achiuwa"]],
      // Dallas, Thu Dec 3 2026 4:06 PM PST: the hourly read missed it ("interest you" was not an asking phrase).
      ["Anyone interest you on my team for Kuzma?", ["Kyle Kuzma"]],
      ["Anybody you like on my roster for Kuzma", ["Kyle Kuzma"]],
    ];
    for (const [text, names] of asks) expect(detectInquiries([dm(knicks, "2026-12-01T20:00:00.000Z", text)], { myTeamId: ATL, teams }).map((q) => q.players.map((p) => p.name)), text).toEqual([names]);
  });

  it("\"Kyle …\" addresses Kyle, never Kyle Kuzma: his own first name comes from his posts' author, with or without brackets", () => {
    const kyle = (text: string, author: string) => [dm(knicks, "2026-12-01T20:00:00.000Z", text, false, 2), { ...dm(knicks, "2026-12-01T19:00:00.000Z", "is there anybody on my team your interested in", true, 1), author }];
    for (const author of ["Kyle C", "Atlanta Hawks (Kyle)"]) {
      expect(detectInquiries(kyle("Kyle what would it take to get Poole", author), { myTeamId: ATL, teams }).map((q) => q.players.map((p) => p.name)), author).toEqual([["Jordan Poole"]]);
      expect(detectInquiries(kyle("kyle you around? want to talk trade", author), { myTeamId: ATL, teams }), author).toEqual([]);
      expect(detectInquiries(kyle("Kyle I need a center, anything available?", author), { myTeamId: ATL, teams }), author).toEqual([]);
    }
    expect(ownFirstNames([{ mine: true, author: "Atlanta Hawks" }, { mine: true, author: "Kyle C" }, { mine: false, author: "LA Lakers(Chris)" }], teams)).toEqual(["Kyle"]);
    // His surname still reads.
    expect(detectInquiries(kyle("Kyle, interested in Kuzma", "Kyle C"), { myTeamId: ATL, teams }).map((q) => q.players.map((p) => p.name))).toEqual([["Kyle Kuzma"]]);
  });

  it("theirs counts for a day, and stops at their next inquiry in the conversation", () => {
    const ask = dm(knicks, "2026-12-01T14:33:04.078Z", "Interested in precious ", false, 1);
    const late = dm(knicks, "2026-12-02T15:00:00.000Z", "I have bagley", false, 2);
    expect(detectInquiries([late, ask], { myTeamId: ATL, teams })[1]?.theirs ?? detectInquiries([late, ask], { myTeamId: ATL, teams })[0]!.theirs).toEqual([]);
    const again = dm(knicks, "2026-12-01T15:00:00.000Z", "What about Poole?", false, 3);
    const after = dm(knicks, "2026-12-01T15:30:00.000Z", "I have bagley", false, 4);
    const qs = detectInquiries([after, again, ask], { myTeamId: ATL, teams });
    expect(qs.find((q) => q.id === ask.id)!.theirs).toEqual([]);
    expect(qs.find((q) => q.id === again.id)!.theirs.map((t) => t.name)).toEqual(["Marvin Bagley"]);
  });
});

// ---- The counters: the Brainstorm's sell to that team, the best for Kyle when none is even, theirs as named ----

const root = new URL("../../../", import.meta.url).pathname;
const rules = parseTradeRules(JSON.parse(readFileSync(root + "leagues/hawks/front-office.json", "utf8")).trades, 5)!;
const player = (id: string, values: number[], extra: Partial<BrainstormAsset> = {}): BrainstormAsset => ({ id, name: extra.name ?? id, kind: "player", values, ...extra });
const pick = (year: number, round: 1 | 2, from: string, values: number[]): BrainstormAsset => ({ id: `pick:${year}|${round}|${from}`, name: `${year} ${round === 1 ? "1st" : "2nd"} (${from})`, kind: "pick", values, pick: { year, round, from } });
const depth = (prefix: string, n: number, v: number, salary: number) => Array.from({ length: n }, (_, i) => player(`${prefix}${i}`, [v, v, v, v, v], { salary, through: "2028-29", age: 27 }));

const me = (): BrainstormInput["me"] => ({
  name: "Atlanta Hawks",
  players: [
    player("05qtm", [770, 1034, 940, 813, 699], { name: "Precious Achiuwa", salary: 15_044_000, through: "2029-30", age: 27 }),
    player("076t9", [1258, 1378, 1496, 1572, 1433], { name: "Darryn Peterson", salary: 13_195_320, through: "2030-31", age: 20 }),
    ...depth("a", 6, 500, 5_000_000),
  ],
  picks: [],
});
const knicksTeam = (): BrainstormTeam => ({
  teamId: NYK,
  name: "New York Knicks",
  timeline: "contender",
  payroll: 216_071_500,
  players: [
    ...depth("k", 7, 1100, 9_000_000),
    player("049ki", [597, 714, 617, 459, 383], { name: "Marvin Bagley", salary: 14_250_000, age: 28 }),
    player("06v8f", [782, 788, 774, 727, 685], { name: "Tyrese Proctor", salary: 1_980_000, age: 23 }),
  ],
  picks: [pick(2030, 1, "BKN", [0, 0, 0, 0, 996]), pick(2027, 1, "NY", [0, 866, 908, 937, 916]), pick(2030, 2, "NY", [0, 0, 0, 0, 277])],
  shopping: [],
});
/** Their 2027 1st breaks the Stepien rule (no 1st in 2027 or 2028); everything else is legal. */
const stepien: BrainstormInput["salary"] = (_t, _give, get) => (get.some((a) => a.id === "pick:2027|1|NY") ? { verdict: "illegal", note: "New York Knicks would own no 1st-round pick in 2027 or 2028 (Stepien rule)" } : { verdict: "legal" });
const input = (over: Partial<BrainstormInput> = {}): BrainstormInput => ({ me: me(), teams: [knicksTeam()], rules, decay: 0.9, gamesLeft: 62, currentSeason: "2026-27", date: "2026-12-01", salary: stepien, ...over });

describe("the counters for an inquiry", () => {
  it("are the Brainstorm's sell to that team, never with a pick the Stepien rule keeps them from sending", () => {
    const c = inquiryCounters(input(), { teamId: NYK, focusId: "05qtm" })!;
    expect(c.focus.name).toBe("Precious Achiuwa");
    const all = [...c.versions, ...(c.bestForYou ? [c.bestForYou] : [])];
    expect(all.length).toBeGreaterThan(0);
    expect(all.flatMap((v) => v.get)).not.toContain("pick:2027|1|NY");
    for (const v of all) expect(v.salary.verdict).not.toBe("illegal");
    if (!c.versions.length) {
      expect(c.bestForYou!.label).toBe("best-for-you");
      expect(c.bestForYou!.mePerGame).toBeGreaterThan(0);
      expect(c.notes.join(" ")).toMatch(/no version leaves New York Knicks even/);
    } else {
      expect(c.versions.find((v) => v.label === "expected")!.themPerGame).toBeGreaterThanOrEqual(0);
    }
  });

  it("when no version leaves them even, the best one for Kyle costs them at most the slack, and says what they lose", () => {
    // A deep contender (seven 1,100-point players): every return costs it more than Achiuwa adds.
    const c = inquiryCounters(input(), { teamId: NYK, focusId: "05qtm" })!;
    expect(c.versions).toEqual([]);
    const b = c.bestForYou!;
    expect(b.mePerGame).toBeGreaterThan(0);
    // Within the slack when one is; else the one that costs them least, said so.
    if (b.themPerGame >= -BEST_FOR_YOU_SLACK) expect(c.notes.join(" ")).toContain(`costs them at most ${BEST_FOR_YOU_SLACK} a game`);
    else expect(c.notes.join(" ")).toContain("costs them the least of those that gain you anything");
    expect(c.notes.join(" ")).toContain(`(${b.themPerGame} a game for them)`);
    expect(leadCounter(c)).toBe(b);
    // A team with nothing that gains Kyle anything: no counter, said so.
    const thin = { ...knicksTeam(), players: [player("z", [10, 10, 10, 10, 10], { salary: 1_000_000, age: 30 })], picks: [] };
    const none = inquiryCounters(input({ teams: [thin] }), { teamId: NYK, focusId: "05qtm" })!;
    expect(none).toMatchObject({ versions: [], notes: [expect.stringContaining("no counter with New York Knicks gains you anything")] });
    expect(none.bestForYou).toBeUndefined();
  });

  it("builds theirs on what they named, as named, and keeps it when its salaries do not match", () => {
    const c = inquiryCounters(input(), { teamId: NYK, focusId: "05qtm", theirIds: ["049ki"] })!;
    expect(c.theirs).toMatchObject({ label: "theirs", give: ["05qtm"], get: ["049ki"], getNames: ["Marvin Bagley"] });
    // Bagley's later seasons are below Achiuwa's: theirs costs Kyle.
    expect(c.theirs!.mePerGame).toBeLessThan(0);
    const illegal = inquiryCounters(input({ salary: () => ({ verdict: "illegal", note: "takes back too much salary" }) }), { teamId: NYK, focusId: "05qtm", theirIds: ["049ki"] })!;
    expect(illegal.theirs?.salary).toMatchObject({ verdict: "illegal", note: "takes back too much salary" });
  });

  it("gives an untouchable player no counter, and nothing for a team or player not in the input", () => {
    expect(inquiryCounters(input(), { teamId: NYK, focusId: "076t9" })).toMatchObject({ untouchable: true, versions: [], notes: [expect.stringContaining("untouchable")] });
    expect(inquiryCounters(input(), { teamId: "nobody", focusId: "05qtm" })).toBeUndefined();
    expect(inquiryCounters(input(), { teamId: NYK, focusId: "nobody" })).toBeUndefined();
  });
});

describe("the notification (nothing is posted anywhere)", () => {
  const q = (): TradeInquiry => {
    const d = detectInquiries(knicksDm, { myTeamId: ATL, teams })[0]!;
    return { ...d, counters: [inquiryCounters(input(), { teamId: NYK, focusId: "05qtm", theirIds: d.theirs.map((t) => t.id) })!] };
  };

  it("names the post, every counter with both sides' change and the salary check, a draft reply marked not sent, and the Trades page", () => {
    const p = inquiryPush(q(), { lottery: ["Lottery effect of the lead counter: you 25.1 → 24.9 wins."] });
    expect(p.title).toBe("New York asks about Achiuwa: your counters");
    expect(p.body).toContain('New York Knicks in a DM to you, Tue, Dec 1, 6:33 AM PST: "Interested in precious"');
    expect(p.body).toContain("They named: Marvin Bagley.");
    expect(p.body).toMatch(/· Theirs, as named: Marvin Bagley · you -\d+\.\d\/g, them [+-]\d+\.\d\/g · salaries match/);
    expect(p.body).toContain("Lottery effect of the lead counter");
    expect(p.body).toMatch(/Draft reply, not sent \(tell a chat to send it\): "Thanks for asking about Precious\. Would you do .+ for him\? Open to tweaks\."/);
    expect(p.path).toMatch(/^\/l\/hawks\/trades\?team=ntqrpbj7mo1jpstj&give=05qtm/);
  });

  it("a later post naming their players gets its own push with the version built on it", () => {
    const x = q();
    const p = inquiryPush(x, { followUp: { postId: x.theirs[0]!.postId, at: x.theirs[0]!.at, text: knicksDm[2]!.text } });
    expect(p.postId).toBe(x.theirs[0]!.postId);
    expect(p.title).toBe("New York named Bagley for Achiuwa");
    expect(p.body.split("\n").filter((l) => l.startsWith("· "))).toEqual([expect.stringMatching(/^· Theirs, as named: Marvin Bagley/)]);
    expect(p.path).toBe("/l/hawks/trades?team=ntqrpbj7mo1jpstj&give=05qtm&get=049ki");
  });

  it("an untouchable player's counters are a note; picks go to the Trades page as pick keys", () => {
    const x = { ...q(), counters: [inquiryCounters(input(), { teamId: NYK, focusId: "076t9" })!] };
    expect(inquiryPush(x).body).toContain("Darryn Peterson is untouchable");
    expect(counterPath(NYK, { give: ["05qtm"], get: ["049ki", "pick:2030|1|BKN"] })).toBe("/l/hawks/trades?team=ntqrpbj7mo1jpstj&give=05qtm&get=049ki&tpicks=2030%7C1%7CBKN");
    // A version that keeps part of his salary opens the grade with it kept (Dec 5 2026: Chicago's buyer row).
    expect(counterPath(NYK, { give: ["05qtm"], get: ["05uis"], withheld: { id: "05qtm", name: "Precious Achiuwa", amount: 1_819_000 } })).toBe("/l/hawks/trades?team=ntqrpbj7mo1jpstj&give=05qtm&get=05uis&keep=05qtm&keepm=1.819");
    const v = { label: "expected" as const, give: ["05qtm"], get: ["pick:2030|1|BKN"], giveNames: ["Precious Achiuwa"], getNames: ["2030 1st (BKN)"], mePerGame: 1.234, mePerGameToday: 1, themPerGame: -0.04, salary: { verdict: "unchecked" as const } };
    expect(counterLine(v)).toBe("Expected: 2030 1st (BKN) · you +1.2/g, them -0.0/g · salaries not checked");
    expect(draftInquiryReply({ teamName: "New York Knicks" }, { focus: { id: "05qtm", name: "Precious Achiuwa" } } as never, v)).toBe("Thanks for asking about Precious. Would you do 2030 1st (BKN) for him? Open to tweaks.");
    // A counter that keeps part of his salary says so (the commissioner's question stays on the Trades page).
    const kept = { ...v, withheld: { id: "05qtm", name: "Precious Achiuwa", amount: 6_000_000 } };
    expect(draftInquiryReply({ teamName: "New York Knicks" }, { focus: { id: "05qtm", name: "Precious Achiuwa" } } as never, kept)).toBe("Thanks for asking about Precious. Would you do 2030 1st (BKN) for him, with me keeping $6.0M of his salary this season? Open to tweaks.");
  });
});
