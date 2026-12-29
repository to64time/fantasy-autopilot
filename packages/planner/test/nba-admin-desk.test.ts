/**
 * The league admin desk (Kyle, Dec 8 2026; docs/ADMIN-DESK.md): the file's shape, Possible rulings from the
 * commissioner's posts, the Ask Memphis DM and the board.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AdminDeskError, type AdminDesk, type TalkPost, askMemphisText, commissionerDm, commissionerRoute, deskBoard, parseAdminDesk, parseHawksCalendar, rulingCandidatePush, rulingCandidates } from "../src/nba";

const root = join(__dirname, "../../../");
const real = () => parseAdminDesk(JSON.parse(readFileSync(join(root, "leagues/hawks/admin-desk.json"), "utf8")));
const source = { source: "cba-2026-27", locator: "Pg. 1" };
const desk = (over: Partial<AdminDesk> = {}): AdminDesk =>
  parseAdminDesk({
    season: "2026-27",
    commissioner: { team: "Memphis Grizzlies", author: "\\bcommish\\b", channels: ["questions-or-commish-help"] },
    rulings: [{ id: "r1", date: "2026-12-07", text: "Budget resets.", settles: "budget", source }],
    questions: [
      { id: "jan1", question: "What time on Jan 1 does it close?", why: "Last bid day.", status: "open", words: "\\bjan 1\\b", source },
      { id: "lottery", question: "How is a 3rd-worst tie broken?", why: "Bottom 3.", status: "asked", askedAt: "2026-12-08", words: "\\blottery\\b|\\btie", source },
      { id: "budget", question: "Does budget carry over?", why: "Spend.", status: "answered", answer: "r1", words: "\\bbudget\\b", source },
      { id: "old", question: "Old one?", why: "x", status: "dropped", words: "\\bold\\b", source },
    ],
    ...over,
  });

const post = (over: Partial<TalkPost>): TalkPost => ({
  id: "C1:1",
  at: "2026-12-08T15:00:00Z",
  channel: { id: "C02DX2HGKBK", name: "questions-or-commish-help", kind: "channel" },
  kind: "general",
  author: "Memphis Grizzlies (Commish)",
  mine: false,
  text: "",
  shopping: [],
  wants: [],
  mentions: [],
  needs: [],
  offers: [],
  openToAll: false,
  unmatched: [],
  ...over,
});

describe("the admin desk file", () => {
  it("parses the real file, every row with a source", () => {
    const d = real();
    expect(d.rulings.length).toBeGreaterThan(5);
    expect(d.questions.some((q) => q.status === "open")).toBe(true);
    // Newest ruling first.
    expect(d.rulings[0]!.date >= d.rulings[d.rulings.length - 1]!.date).toBe(true);
  });

  it("refuses a row without a source, an answer that names no ruling, bad words", () => {
    const base = JSON.parse(readFileSync(join(root, "leagues/hawks/admin-desk.json"), "utf8"));
    expect(() => parseAdminDesk({ ...base, rulings: [{ ...base.rulings[0], source: { source: "x" } }, ...base.rulings.slice(1)] })).toThrow(/source and locator/);
    expect(() => parseAdminDesk({ ...base, questions: [{ ...base.questions[0], status: "answered", answer: "nope" }, ...base.questions.slice(1)] })).toThrow(AdminDeskError);
    expect(() => parseAdminDesk({ ...base, questions: [{ ...base.questions[0], words: "(" }, ...base.questions.slice(1)] })).toThrow(/regular expression/);
    expect(() => parseAdminDesk({ ...base, questions: [...base.questions, base.questions[0]] })).toThrow(/used twice/);
  });
});

describe("Possible rulings", () => {
  it("finds the commissioner's post in his channel that touches an open question", () => {
    const c = rulingCandidates([post({ text: "G League FA closes Jan 1 at noon ET" })], desk());
    expect(c).toHaveLength(1);
    expect(c[0]!.questionIds).toEqual(["jan1"]);
    expect(c[0]!.where).toBe("#questions-or-commish-help");
  });

  it("counts his DM with Kyle, never Kyle's own post, another owner or another channel", () => {
    const d = desk();
    expect(rulingCandidates([post({ id: "D1:1", channel: { id: "D0123456", kind: "dm" }, text: "lottery ties go H2H" })], d)[0]!.where).toBe("DM");
    expect(rulingCandidates([post({ mine: true, text: "lottery?" })], d)).toEqual([]);
    expect(rulingCandidates([post({ author: "Zach (Magic)", text: "lottery?" })], d)).toEqual([]);
    expect(rulingCandidates([post({ channel: { id: "C9", name: "general", kind: "channel" }, text: "lottery" })], d)).toEqual([]);
  });

  it("matches only open or asked questions, never one answered or dropped, and never a post seen", () => {
    const d = desk();
    expect(rulingCandidates([post({ text: "budget resets, old rule" })], d)).toEqual([]);
    expect(rulingCandidates([post({ text: "lottery" })], d, new Set(["C1:1"]))).toEqual([]);
  });

  it("pushes his words and the question, and says nothing changes until Kyle confirms", () => {
    const d = desk();
    const p = rulingCandidatePush(rulingCandidates([post({ text: "Lottery tie goes by H2H" })], d)[0]!, d);
    expect(p.body).toContain("How is a 3rd-worst tie broken?");
    expect(p.body).toContain("Nothing changes until you confirm it");
    expect(p.path).toBe("/l/hawks/admin#possible");
  });
});

describe("Ask Memphis", () => {
  it("numbers several questions, keeps one short, and leaves out answered or unknown ones", () => {
    const d = desk();
    expect(askMemphisText(d, ["jan1", "lottery"])).toBe("Quick rules questions:\n1) What time on Jan 1 does it close?\n2) How is a 3rd-worst tie broken?");
    expect(askMemphisText(d, ["jan1", "budget", "nope", "jan1"])).toBe("Quick rules question: What time on Jan 1 does it close?");
    expect(askMemphisText(d, ["budget"])).toBeUndefined();
  });

  it("finds Kyle's DM with the commissioner's team", () => {
    const d = desk();
    expect(commissionerDm([{ channel: { id: "D0AAAAAAA", kind: "dm" }, withTeamName: "Memphis Grizzlies", at: "2026-12-04T01:00:00Z" }, { channel: { id: "D0BBBBBBB", kind: "dm" }, withTeamName: "Dallas Mavericks", at: "2026-12-05T01:00:00Z" }], d)).toBe("D0AAAAAAA");
    expect(commissionerDm([], d)).toBeUndefined();
  });

  it("never picks a deactivated member's DM and names the person it goes to (audit BUG-054)", () => {
    const d = desk();
    const posts = [
      { channel: { id: "D0OLDMEMPH", kind: "dm" as const }, withTeamName: "Memphis Grizzlies", withUserId: "U0OLDMEM01", at: "2026-12-06T01:00:00Z" },
      { channel: { id: "D0MEMPHIS1", kind: "dm" as const }, withTeamName: "Memphis Grizzlies", withUserId: "U0MEMPHIS1", at: "2026-12-04T01:00:00Z" },
    ];
    const teams = [{ name: "Memphis Grizzlies", goneIds: ["U0OLDMEM01"], ownerNames: { U0MEMPHIS1: "Memphis Grizzlies (Commish)" } }];
    expect(commissionerRoute(posts, d, teams)).toEqual({ to: "D0MEMPHIS1", toUser: "U0MEMPHIS1", toName: "Memphis Grizzlies (Commish)" });
    expect(commissionerRoute(posts.slice(0, 1), d, teams)).toBeUndefined();
    expect(commissionerRoute(posts, d)?.to).toBe("D0OLDMEMPH");
  });
});

describe("the board", () => {
  const cal = parseHawksCalendar({ season: "2026-27", dates: [{ id: "ext", date: "2026-12-31", title: "Last day to sign an extension: Dec 31", source }, { id: "far", date: "2027-03-01", title: "Far", source }], undated: [] });
  it("splits possible from confirmed, drops rejected ones and those whose question was answered since", () => {
    const d = desk();
    const cands = [
      ...rulingCandidates([post({ id: "a", text: "jan 1 noon" }), post({ id: "b", at: "2026-12-08T16:00:00Z", text: "lottery is H2H" }), post({ id: "c", text: "lottery again" })], d),
      { postId: "z", at: "2026-12-01T00:00:00Z", author: "x", where: "DM", text: "budget", questionIds: ["budget"] },
    ];
    const b = deskBoard({ desk: d, today: "2026-12-08", calendar: cal, candidates: cands, decisions: [{ postId: "b", status: "confirmed", at: "", by: "kyle" }, { postId: "c", status: "rejected", at: "", by: "kyle" }], fees: [{ id: "f", summary: "Jackson fee", status: "alerted", at: "" }] });
    expect(b.possible.map((c) => c.postId)).toEqual(["a"]);
    expect(b.confirmed.map((c) => c.postId)).toEqual(["b"]);
    expect(b.open.map((q) => q.id)).toEqual(["jan1", "lottery"]);
    expect(b.closed.map((q) => q.id)).toEqual(["old"]);
    expect(b.deadlines.map((x) => x.id)).toEqual(["ext"]);
    expect(b.summary).toBe("2 open questions for the commissioner; 1 possible ruling to confirm; 1 fee unpaid; next: Last day to sign an extension in 23 days");
  });
});
