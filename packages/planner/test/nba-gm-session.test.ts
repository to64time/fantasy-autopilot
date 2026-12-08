/**
 * The daily GM session (Kyle, Dec 8 2026; docs/GM-SESSION.md): its output's schema, the checks every reply passes
 * against the stored talk before it is graded, the pushes, the SQL it submits with and the week for the report.
 */
import { describe, expect, it } from "vitest";
import {
  GM_REPLY_MAX_AGE_MS,
  MAX_GM_REPLIES,
  type GmSession,
  type TalkPost,
  type TradeOffer,
  acceptMismatch,
  checkGmReply,
  gmReplyPush,
  gmSubmitSql,
  gmSummaryPush,
  gmWeek,
  parseGmSession,
  resolveAssets,
} from "../src";
import { buildWeeklyReport } from "../src/weekly-report";

const DM = "D095YV7KX6U";
const NOW = new Date("2026-12-09T17:20:00Z"); // Wed 9:20 AM PST

const post = (over: Partial<TalkPost>): TalkPost => ({
  id: `${DM}:1796600000.000100`,
  at: "2026-12-09T05:00:00Z",
  channel: { id: DM, kind: "dm" },
  kind: "dm",
  author: "Denver Nuggets (Sam)",
  teamId: "den",
  teamName: "Denver Nuggets",
  withTeamId: "den",
  withTeamName: "Denver Nuggets",
  mine: false,
  text: "Would you take Poeltl straight up for Achiuwa?",
  shopping: [],
  wants: [],
  mentions: [],
  needs: [],
  offers: [],
  openToAll: false,
  unmatched: [],
  ...over,
});
const theirs = post({});
const posts = [theirs, post({ id: `${DM}:1796500000.000100`, at: "2026-12-08T01:00:00Z", mine: true, author: "Kyle", text: "Would you do Achiuwa for Poeltl + your 2032 2nd?" })];

const session = (over: Partial<GmSession> = {}): unknown => ({
  version: 1,
  ranAt: "2026-12-09T17:15:00Z",
  readThrough: "2026-12-09T05:00:00Z",
  summary: "Denver came back on Achiuwa: Poeltl straight up. Take it.",
  conversations: [
    {
      conv: DM,
      team: "Denver Nuggets",
      read: "Accept: Poeltl's $14.0M ends this season and Achiuwa's three years go; the 2nd was a bonus.",
      action: "reply",
      reply: { replyTo: theirs.id, kind: "trade_accept", text: "Deal: Precious Achiuwa for Jakob Poeltl. Send it over and I'll accept.", give: ["Precious Achiuwa"], get: ["Jakob Poeltl"] },
    },
  ],
  ...over,
});

describe("parseGmSession", () => {
  it("takes a well-formed output and fills the defaults", () => {
    const { session: s, errors } = parseGmSession(session());
    expect(errors).toEqual([]);
    expect(s!.rulings).toEqual([]);
    expect(s!.notes).toEqual([]);
    expect(s!.conversations[0]!.reply!.give).toEqual(["Precious Achiuwa"]);
  });
  it("refuses it whole, naming every problem", () => {
    const bad = parseGmSession(session({ conversations: [{ conv: DM, read: "x", action: "reply" } as never, { conv: "nope", read: "x", action: "none" } as never] }));
    expect(bad.session).toBeUndefined();
    expect(bad.errors.join(" ")).toMatch(/a reply goes with action "reply"/);
    expect(bad.errors.join(" ")).toMatch(/conversations\.1\.conv/);
    expect(parseGmSession({ ...(session() as object), extra: 1 }).errors.join(" ")).toMatch(/extra|Unrecognized/i);
    expect(parseGmSession(session({ summary: "" })).errors.length).toBeGreaterThan(0);
    const long = "x".repeat(301);
    expect(parseGmSession(session({ conversations: [{ conv: DM, read: "r", action: "reply", reply: { replyTo: theirs.id, kind: "dm_reply", text: long } }] as never })).errors.join(" ")).toMatch(/text/);
  });
  it("refuses a conversation listed twice", () => {
    const c = { conv: DM, read: "r", action: "none" };
    expect(parseGmSession(session({ conversations: [c, c] as never })).errors[0]).toMatch(/twice/);
  });
});

describe("checkGmReply", () => {
  const reply = (over: object = {}) => ({ replyTo: theirs.id, kind: "dm_reply" as const, text: "Not right now, thanks. I'll circle back after the weekend.", give: [], get: [], ...over });
  it("passes a reply to the owner's unanswered post in Kyle's DM with him", () => {
    const c = checkGmReply({ conv: DM }, reply(), posts, NOW);
    expect(c).toMatchObject({ ok: true, to: DM, teamId: "den", team: "Denver Nuggets" });
  });
  it("refuses a group DM, a post not in the talk, Kyle's own, an owner not matched, an old post and one Kyle answered", () => {
    expect(checkGmReply({ conv: "G0123456789" }, reply({ replyTo: "G0123456789:1.1" }), posts, NOW).reasons.join(" ")).toMatch(/one-to-one DM/);
    expect(checkGmReply({ conv: DM }, reply({ replyTo: `${DM}:9.9` }), posts, NOW).reasons.join(" ")).toMatch(/not in the stored talk/);
    expect(checkGmReply({ conv: DM }, reply({ replyTo: posts[1]!.id }), posts, NOW).reasons.join(" ")).toMatch(/Kyle's own/);
    const unmatched = [post({ withTeamId: undefined, withTeamName: undefined })];
    expect(checkGmReply({ conv: DM }, reply(), unmatched, NOW).reasons.join(" ")).toMatch(/not matched/);
    expect(checkGmReply({ conv: DM }, reply(), posts, new Date(Date.parse(theirs.at) + GM_REPLY_MAX_AGE_MS + 60_000)).reasons.join(" ")).toMatch(/hours old/);
    const answered = [...posts, post({ id: `${DM}:1796700000.1`, at: "2026-12-09T06:00:00Z", mine: true, text: "Let me think" })];
    expect(checkGmReply({ conv: DM }, reply(), answered, NOW).reasons.join(" ")).toMatch(/Kyle answered after it/);
  });
  it("keeps the words Kyle's own: no AI, no pings, no links", () => {
    expect(checkGmReply({ conv: DM }, reply({ text: "My assistant says no." }), posts, NOW).ok).toBe(false);
    expect(checkGmReply({ conv: DM }, reply({ text: "Ask <@U123> about it" }), posts, NOW).ok).toBe(false);
    expect(checkGmReply({ conv: DM }, reply({ text: "See https://example.com" }), posts, NOW).ok).toBe(false);
  });
  it("sends a trade through the grade: a dm_reply that reads as one, or a trade kind without both sides, is refused", () => {
    expect(checkGmReply({ conv: DM }, reply({ text: "Would you do Achiuwa for Poeltl?" }), posts, NOW).reasons.join(" ")).toMatch(/read as a trade/);
    expect(checkGmReply({ conv: DM }, reply({ text: "How about your 2030 1st?" }), posts, NOW).ok).toBe(false);
    expect(checkGmReply({ conv: DM }, reply({ kind: "trade_counter", text: "Would you do Achiuwa for Poeltl?", give: ["Precious Achiuwa"] }), posts, NOW).reasons.join(" ")).toMatch(/names both sides/);
    expect(checkGmReply({ conv: DM }, reply({ kind: "offer_decline", text: "That's more than I can do.", give: ["Precious Achiuwa"] }), posts, NOW).reasons.join(" ")).toMatch(/names no trade/);
  });
  it("needs the message to name every player in the trade it carries", () => {
    const r = reply({ kind: "trade_counter", text: "Would you do Achiuwa for Poeltl?", give: ["Precious Achiuwa"], get: ["Jakob Poeltl", "Bruce Brown", "2032 2nd (DEN)"] });
    expect(checkGmReply({ conv: DM }, r, posts, NOW).reasons.join(" ")).toMatch(/does not name every player.*brown/);
    expect(checkGmReply({ conv: DM }, { ...r, get: ["Jakob Poeltl", "2032 2nd (DEN)"], text: "Would you do Achiuwa for Poeltl and your 2032 2nd?" }, posts, NOW).ok).toBe(true);
  });
});

describe("acceptMismatch", () => {
  const offer = { id: theirs.id, unresolved: [], versions: [{ give: ["a"], get: ["p"], givePicks: [], getPicks: [], giveNames: ["Precious Achiuwa"], getNames: ["Jakob Poeltl"], unresolvedPicks: [] }] } as unknown as TradeOffer;
  it("takes their version as written, in any order or case", () => {
    expect(acceptMismatch({ replyTo: theirs.id, give: ["precious achiuwa"], get: ["Jakob Poeltl"] }, [offer])).toBeUndefined();
  });
  it("refuses a different trade, a post that is no offer, and an offer read only in part", () => {
    expect(acceptMismatch({ replyTo: theirs.id, give: ["Precious Achiuwa"], get: ["Jakob Poeltl", "2032 2nd (DEN)"] }, [offer])).toMatch(/not one of their offer's versions/);
    expect(acceptMismatch({ replyTo: `${DM}:9.9`, give: ["x"], get: ["y"] }, [offer])).toMatch(/not/);
    expect(acceptMismatch({ replyTo: theirs.id, give: ["Precious Achiuwa"], get: ["Jakob Poeltl"] }, [{ ...offer, unresolved: [{ text: "Bob", why: "neither roster" }] }])).toMatch(/only in part/);
  });
});

describe("resolveAssets", () => {
  const pool = [
    { id: "a1", name: "Precious Achiuwa" },
    { id: "pick:2032|2|DEN", name: "2032 2nd (DEN)" },
    { id: "j1", name: "Jalen Williams" },
    { id: "j2", name: "Jalen Williams" },
    { id: "n1", name: "Nikola Jokić" },
  ];
  it("matches names and picks without accents or case; two that fit and none are named, never guessed", () => {
    expect(resolveAssets(["precious achiuwa", "2032 2nd (DEN)", "Nikola Jokic"], pool)).toEqual({ ids: ["a1", "pick:2032|2|DEN", "n1"], missing: [], ambiguous: [] });
    expect(resolveAssets(["Jalen Williams", "Nobody Here"], pool)).toEqual({ ids: [], missing: ["Nobody Here"], ambiguous: ["Jalen Williams"] });
  });
});

describe("pushes", () => {
  const s = parseGmSession(session()).session!;
  it("the reply's push: their words, the read, the grade and the exact message", () => {
    const p = gmReplyPush({ team: "Denver", post: theirs, conversation: s.conversations[0]!, reply: s.conversations[0]!.reply!, grade: { mePerGame: 0.4, themPerGame: -0.2, salary: "legal" } });
    expect(p.title).toBe("Denver: accept? Approve to send");
    expect(p.body).toContain('"Would you take Poeltl straight up for Achiuwa?"');
    expect(p.body).toContain("GM's read: Accept:");
    expect(p.body).toContain("Grade: +0.40/g for you, -0.20/g for them; salary legal.");
    expect(p.body).toContain(`"${s.conversations[0]!.reply!.text}"`);
  });
  it("the summary: what waits on Kyle, what he answers himself, the checks' stops, the read-through time in PT", () => {
    const sum = gmSummaryPush(
      {
        session: { ...s, conversations: [...s.conversations, { conv: "D0000000002", team: "Memphis Grizzlies", read: "Fee talk.", action: "kyle" }] },
        replies: [
          { conv: DM, replyTo: theirs.id, kind: "trade_accept", text: "x", status: "drafted", reasons: [] },
          { conv: DM, replyTo: theirs.id, kind: "dm_reply", text: "x", status: "refused", reasons: ["r"] },
        ],
        rulings: [{ postId: "C1:1.1", status: "added", reasons: [] }],
      },
      NOW,
    );
    expect(sum.title).toBe("GM desk, Wed, Dec 9");
    expect(sum.body).toContain("1 reply waiting for your tap.");
    expect(sum.body).toContain("Yours to answer yourself: Memphis Grizzlies.");
    expect(sum.body).toContain("1 draft stopped by the checks");
    expect(sum.body).toContain("1 possible ruling for the Admin tab.");
    expect(sum.body).toContain("DMs read through Tue 9:00 PM PT.");
    expect(sum.path).toBe("/autopilot#gm");
  });
});

describe("gmSubmitSql", () => {
  const s = parseGmSession(session()).session!;
  it("one statement: the draft snapshot and its read request, the JSON dollar-quoted", () => {
    const q = gmSubmitSql(s, "2026-12-09");
    expect(q).toContain("'gm-session-draft', '2026-12-09'");
    expect(q).toContain("insert into read_requests (id, league_id, kind, target, requested_by)");
    expect(q).toContain(`$gm$${JSON.stringify(s)}$gm$::jsonb`);
    expect(q.trim().endsWith(";")).toBe(true);
  });
  it("refuses a bad day and a JSON holding the quote's tag", () => {
    expect(() => gmSubmitSql(s, "Dec 9")).toThrow(/not a day/);
    expect(() => gmSubmitSql({ ...s, summary: "costs $gm$" }, "2026-12-09")).toThrow(/\$gm\$/);
  });
});

describe("the week, for the Sunday report", () => {
  it("counts the mornings, what the drafted replies became and the rulings; the report gets a GM desk section", () => {
    const s = parseGmSession(session({ notes: ["Sam answers within the hour."] })).session!;
    const rec = (id: string, status: "drafted" | "refused") => ({ conv: DM, replyTo: theirs.id, kind: "dm_reply" as const, text: "x", status, actionId: id, reasons: [] });
    const week = gmWeek(
      [
        { day: "2026-12-09", record: { session: s, replies: [rec("a1", "drafted"), rec("a2", "drafted")], rulings: [{ postId: "C:1.1", status: "added", reasons: [] }] } },
        { day: "2026-12-10", record: { session: { ...s, summary: "Quiet day." }, replies: [rec("a3", "refused")], rulings: [] } },
      ],
      [
        { id: "a1", status: "confirmed" },
        { id: "a2", status: "expired" },
      ],
    );
    expect(week).toMatchObject({ days: ["2026-12-09", "2026-12-10"], drafted: 2, refused: 1, rulings: 1, sent: 1, expired: 1, waiting: 0, latest: { day: "2026-12-10", summary: "Quiet day." } });
    const report = buildWeeklyReport({ now: NOW, waiting: [], settled: [], decisions: [], gm: week });
    const gm = report.sections.find((x) => x.id === "gm")!;
    expect(gm.headline).toBe("GM desk: 2 runs, 2 replies drafted (1 sent).");
    expect(gm.lines).toContain("Replies: 2 drafted for your tap (1 sent, 1 expired); 1 stopped by the checks.");
    expect(gm.lines.join(" ")).toContain("Sam answers within the hour.");
  });
  it("caps a session's replies (the intake's own limit)", () => {
    expect(MAX_GM_REPLIES).toBe(5);
  });
});
