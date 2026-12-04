/**
 * Every DM to Kyle read (Kyle, Dec 3 2026: "any dm that is sent to me should be read and analyzed"; "Push + chat", "All
 * but acks"): one push per conversation and poster with the system's read, none for acks alone unless they answer Kyle.
 * The DMs of Thu Dec 3 2026 verbatim (Sam's extension question, Billy the Kid Sports Agency's buyout answer, the acks).
 * Pure.
 */
import { describe, expect, it } from "vitest";
import { type DmPushContext, type DmQuestion, dmGroups, dmPush, dmPushes, isAck, questionsTouched, substantive } from "../src/nba/dm-reads";
import type { NamedPlayer, TalkPost } from "../src/nba/league-talk";
import type { OfferRow } from "../src/nba/open-offers";

const ATL = "ey8ec4urmo1jpsti";
const DEN = "n8oc3tr2mo1jpstj";
const MEM = "w5swaj3gmo1jpstj";
const kuzma: NamedPlayer = { id: "kuzma", name: "Kyle Kuzma", teamId: ATL, teamName: "Atlanta Hawks" };
const pwilliams: NamedPlayer = { id: "pwilliams", name: "Patrick Williams", teamId: DEN, teamName: "Denver Nuggets" };

let n = 0;
function post(channel: string, at: string, text: string, o: Partial<TalkPost> = {}): TalkPost {
  return {
    id: `${channel}:${1796300000 + n++}.000100`,
    at,
    channel: { id: channel, kind: "dm" },
    kind: "dm",
    author: "Denver Nuggets (Sam)",
    teamId: DEN,
    teamName: "Denver Nuggets",
    mine: false,
    text,
    shopping: [],
    wants: [],
    mentions: [],
    needs: [],
    offers: [],
    openToAll: false,
    unmatched: [],
    ...o,
  };
}
const billy = (at: string, text: string, mentions: NamedPlayer[] = []) => post("D_BILLY", at, text, { author: "Billy the Kid Sports Agency", teamId: undefined, teamName: undefined, mentions });
const kyle = (channel: string, at: string, text: string, mentions: NamedPlayer[] = []) => post(channel, at, text, { author: "Atlanta Hawks", teamId: ATL, teamName: "Atlanta Hawks", mine: true, mentions });

const questions: DmQuestion[] = [
  { id: "withheld-salary", summary: "A team may withhold up to 50% of a player's year-1 salary (Pg. 5). On the league's books the withheld share stays." },
  { id: "buyouts", summary: "A one-year buyout is negotiated with the player's agent when the team asks; a part-buyout is up to the agent." },
];
const ctx = (o: Partial<DmPushContext> = {}): DmPushContext => ({
  myTeamId: ATL,
  boardCall: (id) => (id === "kuzma" ? "sell by Jan 15, $35.0M expiring" : undefined),
  isAgent: (a) => a === "Billy the Kid Sports Agency",
  questions,
  ...o,
});

describe("acks", () => {
  it("reads Thursday's acknowledgements as acks and anything with something in it as not", () => {
    for (const t of ["Ok", "Thanks ", ":handshake:", "Sounds like a plan ", "Sure thing", "Gotcha.", "Yup", "ok thanks", "👍", "Hey there."]) expect(isAck(t), t).toBe(true);
    for (const t of ["No", "Shit", "Sent ", "Gotcha. \n\nAyton’s contract is the same $ and off the books after this year. ", "Have you had extension talks on Kuz at all?", "Ill think about it"]) expect(isAck(t), t).toBe(false);
  });

  it("pushes an ack that answers Kyle's question or offer, and nothing for acks alone", () => {
    const ask = kyle("D_DEN", "2026-12-03T22:00:00Z", "Would you do Patrick Williams for Thybulle?", [pwilliams]);
    const yup = post("D_DEN", "2026-12-03T22:05:00Z", "Yup");
    expect(substantive({ key: "k", posts: [yup] }, [ask, yup]).map((p) => p.text)).toEqual(["Yup"]);
    const told = kyle("D_DEN", "2026-12-03T22:00:00Z", "I'll send it through WordPress tonight.");
    const ok = post("D_DEN", "2026-12-03T22:05:00Z", "Ok");
    expect(dmPush({ key: "k", posts: [ok] }, ctx({ allPosts: [told, ok] }))).toBeUndefined();
  });
});

describe("the DM push", () => {
  it("reads Sam's extension question: asking you, Kuzma with the board's call, the open trade talk and its conflict", () => {
    const sam = post("D_DEN", "2026-12-03T20:16:02Z", "Have you had extension talks on Kuz at all?", { mentions: [kuzma] });
    const row = {
      thread: { key: "D_DEN", teamId: DEN, teamName: "Denver Nuggets", channel: { id: "D_DEN", kind: "dm" }, offers: [{ id: "D_DEN:1", at: "2026-12-03T19:54:01Z", by: "me" }], last: { id: sam.id, at: sam.at, by: "them", text: sam.text } },
      offer: { id: "D_DEN:1", versions: [{ give: ["thybulle"], get: ["pwilliams"], givePicks: [], getPicks: [], giveNames: ["Matisse Thybulle"], getNames: ["Patrick Williams"], unresolvedPicks: [] }] },
      by: "me",
      status: "open",
      move: "me",
      conflicts: [{ id: "thybulle", name: "Matisse Thybulle", with: [{ key: "D_BOS", teamId: "bos", teamName: "Boston Celtics", by: "me", at: "2026-12-03T19:52:29Z" }] }],
    } as unknown as OfferRow;
    const p = dmPush({ key: "D_DEN|" + DEN, posts: [sam] }, ctx({ rows: [row] }))!;
    expect(p.title).toBe('DM from Denver (Sam): "Have you had extension talks on Kuz at all?"');
    expect(p.body.split("\n")).toEqual([
      "Denver (Sam), DM, Thu, Dec 3, 12:16 PM PST:",
      '"Have you had extension talks on Kuz at all?"',
      "Denver is asking you something.",
      "In your open trade talk with Denver: your newest offer, Matisse Thybulle for Patrick Williams (Thu, Dec 3, 11:54 AM PST).",
      "Thybulle is also in your open offers with Boston (yours, Thu, Dec 3, 11:52 AM PST).".replace("Thybulle", "Matisse Thybulle"),
      "Kyle Kuzma (yours): your contracts board says sell by Jan 15, $35.0M expiring.",
      "Your next Claude chat gives every DM since the last one the full GM read.",
    ]);
    expect(p.path).toBe("/l/hawks/trades#offers");
    expect(p.postIds).toEqual([sam.id]);
  });

  it("reads Billy's two DMs as one push: an agent, Kuzma, and the open buyouts question it may answer", () => {
    const a = billy("2026-12-03T23:50:36Z", "Buyouts are case by case, depends on if we feel there will be a market for the player. I don't believe the remainder of a buyout can be stretched");
    const b = billy("2026-12-03T23:51:04Z", "I’ll look at Kuzma. The other interested party could also reach out to me and have preliminary extension negotiations.", [kuzma]);
    const [g] = dmGroups([b, a]);
    expect(g!.posts.map((p) => p.id)).toEqual([a.id, b.id]);
    const p = dmPush(g!, ctx())!;
    expect(p.title).toBe('DM from Billy the Kid Sports Agency: "Buyouts are case by case, depends on if we feel there will be a marke…"');
    expect(p.body).toContain("Billy the Kid Sports Agency, DM, Thu, Dec 3, 3:50 PM PST (2 messages):");
    expect(p.body).toContain("From an agent (Billy the Kid Sports Agency).");
    expect(p.body).toContain("Kyle Kuzma (yours): your contracts board says sell by Jan 15, $35.0M expiring.");
    expect(p.body).toContain("It may answer your open question: buyouts (A one-year buyout is negotiated with the player's agent when the team asks; a part-buyout is up to the agent.).");
    // No money or years in it: no extension numbers to record.
    expect(p.body).not.toContain("extension numbers");
    expect(p.path).toBe("/l/hawks/league#talk");
    expect(p.postId).toBe(b.id);
    const quote = billy("2026-12-04T00:30:00Z", "Kuzma would take 2 years at $28M", [kuzma]);
    expect(dmPush({ key: "b", posts: [quote] }, ctx())!.body).toContain("If these are Kuzma's extension numbers, they go in front-office.json quotes and the deals with him are re-graded (a chat does it).");
  });

  it("names the commissioner and the open questions his words touch; an owner's League talk lines ride along", () => {
    const m = post("D_MEM", "2026-12-04T01:00:00Z", "Withholding counts only the salary that moves.", { author: "Memphis Grizzlies (Commish)", teamId: MEM, teamName: "Memphis Grizzlies" });
    const p = dmPush({ key: "m", posts: [m] }, ctx())!;
    expect(p.title).toBe('DM from Memphis (the commissioner): "Withholding counts only the salary that moves."');
    expect(p.body).toContain("It may answer your open question: withheld-salary (A team may withhold up to 50% of a player's year-1 salary (Pg. 5).).");
    expect(p.path).toBe(`/l/hawks/league?fteam=${MEM}#talk`);
    const need = post("D_DEN", "2026-12-04T01:10:00Z", "Looking for a forward, anyone you'd move?", { needs: ["F"] });
    const q = dmPush({ key: "n", posts: [need] }, ctx({ news: { targets: [], sells: [{ id: "kuzma", name: "Kyle Kuzma", positions: ["F"] }] } }))!;
    expect(q.body).toContain("Denver Nuggets wants a forward; you have Kyle Kuzma to sell.");
    expect(questionsTouched("nothing about rules here", questions)).toEqual([]);
    const tpmle = { id: "tpmle-length", summary: "How long a taxpayer's mid-level (TPMLE) contract may run." };
    expect(questionsTouched("Can I give him 4 years with the TPMLE?", [...questions, tpmle]).map((x) => x.id)).toEqual(["tpmle-length"]);
  });

  it("groups per conversation and poster, leaves out Kyle's own posts and channels, and quotes at most four", () => {
    const g1 = post("G_1", "2026-12-04T02:00:00Z", "Thoughts on a three-way?", { channel: { id: "G_1", kind: "group-dm" } });
    const g2 = post("G_1", "2026-12-04T02:01:00Z", "I'm in if Kuzma moves", { channel: { id: "G_1", kind: "group-dm" }, author: "Memphis Grizzlies (Commish)", teamId: MEM, teamName: "Memphis Grizzlies" });
    const mine = kyle("G_1", "2026-12-04T02:02:00Z", "Let me think");
    const chan = post("C_TB", "2026-12-04T02:03:00Z", "Kuzma available?", { channel: { id: "C_TB", kind: "channel", name: "tradeblock" }, kind: "trade-block" });
    expect(dmGroups([g1, g2, mine, chan]).map((g) => g.posts.map((p) => p.text))).toEqual([["Thoughts on a three-way?"], ["I'm in if Kuzma moves"]]);
    const many = [1, 2, 3, 4, 5, 6].map((k) => post("D_DEN", `2026-12-04T03:0${k}:00Z`, `Message ${k}`));
    const p = dmPushes(many, ctx())[0]!;
    expect(p.body).toContain("(6 messages):");
    expect(p.body).toContain('"Message 4"');
    expect(p.body).not.toContain('"Message 5"');
    expect(p.body).toContain("…and 2 more on the League tab.");
    expect(p.postIds).toHaveLength(6);
    expect(p.title.startsWith("DM from Denver (Sam)")).toBe(true);
    expect(dmPushes([g1], ctx())[0]!.body.startsWith("Denver (Sam), group DM,")).toBe(true);
  });
});
