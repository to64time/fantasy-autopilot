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
  boundGmTimes,
  checkGmReply,
  gmReplyPush,
  gmSubmitSql,
  gmSummaryPush,
  gmWeek,
  namesATrade,
  parseGmSession,
  onlyDeclinesOrDefers,
  readsAsAgreement,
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

describe("checkGmReply on the words themselves (audit S-02, B-45)", () => {
  const reply = (over: object = {}) => ({ replyTo: theirs.id, kind: "dm_reply" as const, text: "Not right now, thanks.", give: [] as string[], get: [] as string[], ...over });
  const ctx = { untouchable: ["Darryn Peterson"], rosterNames: ["Darryn Peterson", "Precious Achiuwa", "Jalen Smith", "Jakob Poeltl", "Paolo Banchero", "Tre Jones", "Jaren Jackson Jr.", "Onyeka Okongwu"] };
  const check = (r: ReturnType<typeof reply>, c: object = ctx) => checkGmReply({ conv: DM }, r, posts, NOW, c);

  it("refuses any message that names a protected player, whatever its kind", () => {
    for (const text of ["I'd send you Darryn Peterson for Banchero straight up, let me know", "Peterson for Banchero and it's done", "Peterson's not going anywhere."]) {
      expect(check(reply({ text })).reasons.join(" "), text).toMatch(/untouchable/);
    }
    expect(check(reply({ kind: "offer_decline", text: "No thanks, but I'd send you Peterson and a first for Banchero" })).reasons.join(" ")).toMatch(/untouchable/);
    const counter = reply({ kind: "trade_counter", text: "I'll give you Smith and Darryn Peterson for Jones", give: ["Jalen Smith"], get: ["Tre Jones"] });
    expect(check(counter).reasons.join(" ")).toMatch(/untouchable/);
  });

  it("refuses a reply or a decline whose words propose a trade", () => {
    const trades = [
      "I'd send you Smith for Jones straight up, let me know",
      "Smith for Jones and it's done",
      "No thanks, but I'd send you Smith and a first for Banchero",
      "Not that one. Achiuwa for a 2031 2nd?",
      "I could do Achiuwa and a second for Poeltl",
    ];
    for (const text of trades) {
      expect(namesATrade(text, ctx.rosterNames), text).toBe(true);
      expect(check(reply({ kind: "offer_decline", text })).ok, text).toBe(false);
      expect(check(reply({ text })).ok, text).toBe(false);
    }
    // With no roster at hand a capital word inside a sentence stands for a player.
    expect(check(reply({ kind: "offer_decline", text: "No thanks, but I'd send you Smith for Jones" }), {}).ok).toBe(false);
  });

  it("lets plain words through, a player named or not", () => {
    const fine = [
      "Not right now, thanks. I'll circle back after the weekend.",
      "Thanks for asking about Achiuwa. I'm holding him for now.",
      "That's more than I can do.",
      "I like Poeltl, just not at that price. Let me think on it.",
      "Give me a day to look at it.",
    ];
    for (const text of fine) {
      expect(namesATrade(text, ctx.rosterNames), text).toBe(false);
      expect(check(reply({ kind: "offer_decline", text })).ok, text).toBe(true);
    }
  });

  it("holds a counter's words to the graded trade: no other roster player, every pick by year and round", () => {
    const base = reply({ kind: "trade_counter", text: "Would you do Smith for Jones?", give: ["Jalen Smith"], get: ["Tre Jones"] });
    expect(check(base).ok).toBe(true);
    expect(check({ ...base, text: "I'll give you Smith and Achiuwa for Jones" }).reasons.join(" ")).toMatch(/names a player the graded trade does not have \(Precious Achiuwa\)/);
    expect(check({ ...base, text: "Would you do Smith and my 2030 1st for Jones?" }).reasons.join(" ")).toMatch(/names a pick/);
    const withPick = { ...base, get: ["Tre Jones", "2032 2nd (DEN)"] };
    expect(check({ ...withPick, text: "Would you do Smith for Jones and your 2032 2nd?" }).ok).toBe(true);
    expect(check({ ...withPick, text: "Would you do Smith for Jones and a pick?" }).reasons.join(" ")).toMatch(/every pick in the trade by its year and round/);
    expect(check({ ...withPick, text: "Would you do Smith for Jones and your 2030 2nd?" }).ok).toBe(false);
    expect(check({ ...withPick, text: "Would you do Smith for Jones, your 2032 2nd and your 2030 2nd?" }).reasons.join(" ")).toMatch(/a year the graded picks do not have \(2030\)/);
  });

  it("reads a last name with the suffix set aside", () => {
    const r = reply({ kind: "trade_counter", text: "Okongwu for Jackson works for me", give: ["Onyeka Okongwu"], get: ["Jaren Jackson Jr."] });
    expect(check(r)).toMatchObject({ ok: true, reasons: [] });
    // "iii" in the words is not a name.
    expect(check({ ...r, get: ["Trey Murphy III"], text: "Okongwu for option iii works" }).reasons.join(" ")).toMatch(/does not name every player.*murphy/);
  });
});

describe("boundGmTimes (audit B-46)", () => {
  const s = (over: Partial<GmSession> = {}) => parseGmSession(session(over)).session!;
  it("takes times that fit the clock and the talk as they are", () => {
    const r = boundGmTimes(s(), NOW, posts);
    expect(r).toMatchObject({ refuse: [], notes: [] });
    expect(r.session.readThrough).toBe("2026-12-09T05:00:00Z");
  });
  it("brings a readThrough in the future, or past the newest stored post, down with a note", () => {
    const future = boundGmTimes(s({ readThrough: "2026-12-10T17:00:00Z" }), NOW);
    expect(future.session.readThrough).toBe("2026-12-09T17:15:00.000Z");
    expect(future.notes.join(" ")).toMatch(/later than now/);
    const past = boundGmTimes(s({ readThrough: "2026-12-09T16:00:00Z" }), NOW, posts);
    expect(past.session.readThrough).toBe("2026-12-09T05:00:00.000Z");
    expect(past.notes.join(" ")).toMatch(/newest post in the stored talk/);
    expect(past.refuse).toEqual([]);
  });
  it("refuses a ranAt in the future or days old", () => {
    expect(boundGmTimes(s({ ranAt: "2026-12-09T19:00:00Z" }), NOW).refuse.join(" ")).toMatch(/in the future/);
    expect(boundGmTimes(s({ ranAt: "2026-12-06T17:00:00Z" }), NOW).refuse.join(" ")).toMatch(/48 hours old/);
    expect(boundGmTimes(s({ ranAt: "2026-12-09T17:25:00Z" }), NOW).refuse).toEqual([]);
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

describe("a plain reply that agrees to an offer (audit X-17)", () => {
  const PETE = `${DM}:1796610000.000100`;
  const offerPost = post({ id: PETE, at: "2026-12-09T08:00:00Z", text: "Would you do Darryn Peterson for Paolo Banchero and our 2028 1st?" });
  const talkPosts = [offerPost, ...posts];
  const offer = {
    id: PETE,
    at: offerPost.at,
    channel: { id: DM, kind: "dm" as const },
    versions: [{ give: ["p1"], get: ["b1"], givePicks: [], getPicks: ["2028|1|DEN"], giveNames: ["Darryn Peterson"], getNames: ["Paolo Banchero", "2028 1st (DEN)"], unresolvedPicks: [] }],
  };
  const plain = (text: string, replyTo = PETE) => ({ replyTo, kind: "dm_reply" as const, text, give: [] as string[], get: [] as string[] });
  const ctx = { untouchable: ["Darryn Peterson"], offers: [offer] };

  it("refuses the agreeing replies the audit found passing, naming what the offer asks for", () => {
    for (const text of ["Sounds good, let's do it. Send it over.", "Yes, I'm in. Send it over and I'll hit accept on my end.", "That works for me, we have an agreement.", "Deal. Send it over."]) {
      const c = checkGmReply({ conv: DM }, plain(text), talkPosts, NOW, ctx);
      expect(c.ok, text).toBe(false);
      expect(c.reasons.join(" "), text).toMatch(/agree to their offer \(it asks for Darryn Peterson\): an accept goes as trade_accept/);
    }
  });
  it("refuses one that answers a later post while the offer is open in that DM", () => {
    const later = post({ id: `${DM}:1796620000.000100`, at: "2026-12-09T10:00:00Z", text: "Let me know when you can." });
    const c = checkGmReply({ conv: DM }, plain("Sounds good, send it over.", later.id), [later, ...talkPosts], NOW, ctx);
    expect(c.reasons.join(" ")).toMatch(/agree to the offer they made in this DM at .* PT \(it asks for Darryn Peterson\)/);
    expect(c.offer).toMatchObject({ postId: PETE, answered: false, asks: ["Darryn Peterson"] });
  });
  it("passes a reply that does not agree, and one that says no in agreeing words", () => {
    for (const text of ["Not right now, thanks. I'll circle back after the weekend.", "I can't accept that one.", "No deal on that, sorry.", "Let me think about it tonight."]) {
      expect(checkGmReply({ conv: DM }, plain(text), talkPosts, NOW, ctx).reasons, text).toEqual([]);
    }
  });
  it("refuses a yes in other words while the offer is open: only a decline or a deferral passes (audit BUG-005)", () => {
    for (const text of ["I'd do that.", "I'm down.", "Bet.", "Done.", "Lock it in.", "Go for it.", "Let's go!", "Put it through.", "Love it, send it", "What else would you add?"]) {
      const c = checkGmReply({ conv: DM }, plain(text), talkPosts, NOW, ctx);
      expect(c.ok, text).toBe(false);
      expect(c.reasons.join(" "), text).toMatch(/agree to their offer|while their offer \(it asks for Darryn Peterson\) is open, a plain reply only turns it down or puts it off/);
    }
    for (const text of ["No thanks, I'll pass on that one.", "Not interested in moving him.", "Can't do that one, sorry.", "I'll get back to you after the weekend.", "Holding off for now."]) {
      expect(onlyDeclinesOrDefers(text), text).toBe(true);
      expect(checkGmReply({ conv: DM }, plain(text), talkPosts, NOW, ctx).ok, text).toBe(true);
    }
    expect(onlyDeclinesOrDefers("Sounds good, I'll get back to you on the paperwork.")).toBe(false);
  });
  it("refuses a reply to a post the owner wrote again after (audit BUG-016)", () => {
    const again = post({ id: `${DM}:1796615000.000100`, at: "2026-12-09T09:20:00Z", text: "never mind, done dealing this week" });
    const c = checkGmReply({ conv: DM }, plain("No thanks, I'll pass."), [again, ...talkPosts], NOW, ctx);
    expect(c.ok).toBe(false);
    expect(c.reasons.join(" ")).toMatch(/they posted again after it \(2026-12-09T09:20:00Z\): "never mind, done dealing this week"/);
  });
  it("passes an agreeing reply when no offer is open there: none read, none in the words, or older than the reply window", () => {
    const chat = post({ id: `${DM}:1796630000.000100`, at: "2026-12-09T11:00:00Z", text: "Want to grab the 7 PM game thread later?" });
    expect(checkGmReply({ conv: DM }, plain("Sounds good.", chat.id), [chat], NOW, {}).ok).toBe(true);
    const old = { ...offer, at: "2026-12-01T08:00:00Z" };
    expect(checkGmReply({ conv: DM }, plain("Sounds good.", chat.id), [chat], NOW, { offers: [old] }).ok).toBe(true);
  });
  it("without the offer reader's list, a post whose words propose a trade stands for an offer", () => {
    const c = checkGmReply({ conv: DM }, plain("Yep, works for me.", theirs.id), posts, NOW, {});
    expect(c.reasons.join(" ")).toMatch(/agree to their offer: an accept goes as trade_accept/);
    expect(c.offer).toMatchObject({ postId: theirs.id, byWords: true, asks: [] });
  });
  it("leaves a graded accept and a decline alone", () => {
    expect(readsAsAgreement("Deal: Precious Achiuwa for Jakob Poeltl.")).toBe(true);
    const decline = { ...plain("Sure, but I'll pass on this one."), kind: "offer_decline" as const };
    expect(checkGmReply({ conv: DM }, decline, talkPosts, NOW, ctx).reasons.join(" ")).not.toMatch(/agree to/);
  });
  it("every reply push says whether an offer is open and what it asks for", () => {
    const r = { ...plain("Not right now, thanks."), why: undefined };
    const asked = gmReplyPush({ team: "Denver", post: offerPost, conversation: { read: "r" }, reply: r, offer: { postId: PETE, at: offerPost.at, answered: true, asks: ["Darryn Peterson"], gets: ["Paolo Banchero", "2028 1st (DEN)"] } });
    expect(asked.body).toContain("Their post was read as an offer: it asks for Darryn Peterson for Paolo Banchero, 2028 1st (DEN).");
    expect(gmReplyPush({ team: "Denver", post: offerPost, conversation: { read: "r" }, reply: r }).body).toContain("Their post was not read as an offer");
    expect(gmReplyPush({ team: "Denver", post: offerPost, conversation: { read: "r" }, reply: r, offer: { postId: PETE, at: offerPost.at, answered: false, asks: [], gets: [], byWords: true } }).body).toMatch(/Their earlier post \(.* PT\) reads as a trade offer that was not read in full/);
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
