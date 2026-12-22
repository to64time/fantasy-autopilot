/**
 * The daily GM session's intake (Kyle, Dec 8 2026; docs/GM-SESSION.md): a draft is checked against the stored talk,
 * every trade graded and judged before a reply becomes a row behind Kyle's Approve; a draft is taken once; rulings
 * join the admin desk's Possible rulings; the hand-off runs through `hawks-read`'s request.
 */
import { describe, expect, it } from "vitest";
import { actions, claimReadRequest, leagues, readRequests, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { readFileSync } from "node:fs";
import { type AdminDesk, type BrainstormAsset, type BrainstormInput, type GmSessionRecord, type LeagueTalk, type TalkPost, GM_DRAFT_KIND, GM_RECORD_KIND, parseAdminDesk, parseTradeRules } from "@fa/planner";
import { requireRuleset } from "@fa/rules";
import { and, eq } from "drizzle-orm";
import { runGmIntake } from "../src/lib/gm-session";
import { runReadRequest } from "../src/lib/hawks-reads";
import { DESK_CANDIDATES_KIND } from "../src/lib/admin-desk";

const root = new URL("../../../", import.meta.url).pathname;
const rules = parseTradeRules(JSON.parse(readFileSync(root + "leagues/hawks/front-office.json", "utf8")).trades, 5)!;
const ruleset = requireRuleset(JSON.parse(readFileSync(root + "leagues/hawks/ruleset.v1.json", "utf8")));

const player = (id: string, values: number[], extra: Partial<BrainstormAsset> = {}): BrainstormAsset => ({ id, name: extra.name ?? id, kind: "player", values, ...extra });
const depth = (prefix: string, n: number, v: number, salary: number) => Array.from({ length: n }, (_, i) => player(`${prefix}${i}`, [v, v, v, v, v], { salary, through: "2028-29", age: 27, name: `${prefix} Depth${i}` }));
const input: BrainstormInput = {
  me: {
    name: "Atlanta Hawks",
    players: [
      player("ach", [300, 100, 50, 0, 0], { name: "Precious Achiuwa", salary: 16_000_000, through: "2029-30", age: 27 }),
      player("pet", [300, 900, 1400, 1800, 2000], { name: "Darryn Peterson", age: 19 }),
      ...depth("a", 6, 800, 5_000_000),
    ],
    picks: [],
  },
  teams: [
    {
      teamId: "den",
      name: "Denver Nuggets",
      timeline: "contender",
      payroll: 205_000_000,
      players: [player("poe", [800, 0, 0, 0, 0], { name: "Jakob Poeltl", salary: 14_000_000, through: "2026-27", age: 31 }), player("star", [2000, 2000, 2000, 2000, 2000], { name: "Big Star", salary: 15_000_000, through: "2029-30", age: 26 }), ...depth("c", 7, 900, 6_000_000)],
      picks: [],
      shopping: [],
    },
  ],
  rules,
  decay: 0.9,
  gamesLeft: 60,
  currentSeason: "2026-27",
  date: "2026-12-09",
  salary: () => ({ verdict: "legal" }),
};

const DM = "D095YV7KX6U";
const NOW = new Date("2026-12-09T17:30:00Z"); // Wed 9:30 AM PST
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
  text: "Still want to move Achiuwa? What would it take?",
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
const ruling = post({ id: "C02DX2HGKBK:1796600100.000200", at: "2026-12-09T06:00:00Z", channel: { id: "C02DX2HGKBK", name: "questions-or-commish-help", kind: "channel" }, kind: "general", author: "Memphis Grizzlies (Commish)", teamId: "mem", teamName: "Memphis Grizzlies", withTeamId: undefined, withTeamName: undefined, text: "Bids close at noon ET the first of the year." });
const talk = { posts: [theirs, ruling], offers: [], sent: [] } as unknown as LeagueTalk;
const source = { source: "cba-2026-27", locator: "Pg. 1" };
const desk: AdminDesk = parseAdminDesk({
  season: "2026-27",
  commissioner: { team: "Memphis Grizzlies", author: "\\bcommish\\b", channels: ["questions-or-commish-help"] },
  rulings: [],
  questions: [{ id: "jan1-cutoff", question: "What time on Jan 1 does G-League free agency close?", why: "Last bid day.", status: "open", words: "\\bjan(uary)? 1\\b", source }],
});

const session = (conversations: unknown[], extra: object = {}) => ({ version: 1, ranAt: "2026-12-09T17:15:00Z", readThrough: "2026-12-09T06:00:00Z", summary: "Denver asked about Achiuwa again.", conversations, ...extra });
const counter = (over: object = {}) => ({ conv: DM, team: "Denver Nuggets", read: "Sell: Poeltl's money ends this season.", action: "reply", reply: { replyTo: theirs.id, kind: "trade_counter", text: "Would you do Achiuwa for Poeltl?", give: ["Precious Achiuwa"], get: ["Jakob Poeltl"], ...over } });

async function setup(payload: unknown) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { trade_propose: "approve" } } as never });
  const draftId = await saveSnapshot(h.db, { leagueId: "hawks", source: "claude", kind: GM_DRAFT_KIND, periodKey: "2026-12-09", fetchedAt: NOW, payload });
  const pushes: Array<{ title: string; body: string; actionId?: string; mode: string; kind: string }> = [];
  const armed: string[] = [];
  const deps = { now: NOW, ruleset, talk, input, desk, notify: async (p: { title: string; body: string; actionId?: string; mode: "approve" | "info"; kind: string }) => void pushes.push(p), arm: async (id: string) => void armed.push(id) };
  return { ...h, draftId, pushes, armed, deps };
}

describe("runGmIntake", () => {
  it("grades a counter, records it behind Approve with the exact message, pushes it, and stores the record", async () => {
    const { db, close, draftId, pushes, armed, deps } = await setup(session([counter()]));
    const r = await runGmIntake(db, draftId, deps);
    expect(r.record.replies).toHaveLength(1);
    const rep = r.record.replies[0]!;
    expect(rep.status).toBe("drafted");
    expect(rep.grade?.salary).toBe("legal");
    const [a] = await db.select().from(actions).where(eq(actions.id, rep.actionId!));
    expect(a!.status).toBe("awaiting_approval");
    expect(a!.payload).toMatchObject({ channel: "slack-dm", to: DM, teamId: "den", text: "Would you do Achiuwa for Poeltl?", replyTo: theirs.id, gm: "trade_counter", give: ["Precious Achiuwa"], get: ["Jakob Poeltl"] });
    expect(armed).toEqual([rep.actionId]);
    const approve = pushes.find((p) => p.mode === "approve")!;
    expect(approve).toMatchObject({ actionId: rep.actionId, kind: "gm-reply", title: "Denver Nuggets: counter? Approve to send" });
    expect(approve.body).toContain('"Would you do Achiuwa for Poeltl?"');
    const summary = pushes.find((p) => p.kind === "gm-session")!;
    expect(summary.title).toMatch(/^GM desk, Wed, Dec 9/);
    expect(summary.body).toContain("1 reply waiting for your tap.");
    const [rec] = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, GM_RECORD_KIND)));
    expect((rec!.payload as GmSessionRecord).draftId).toBe(draftId);
    expect(r.note).toMatch(/1 drafted, 0 refused/);
    // A draft is taken once.
    const again = await runGmIntake(db, draftId, deps);
    expect(again.note).toMatch(/already taken/);
    expect((await db.select().from(actions)).length).toBe(1);
    await close();
  });

  it("refuses Peterson, a counter that asks too much, names not on the rosters, and a dm_reply that is a trade", async () => {
    const convs = [
      counter({ give: ["Darryn Peterson"], text: "Would you do Peterson for Poeltl?" }),
      { ...counter({ get: ["Big Star"], text: "Would you do Achiuwa for Star?" }), conv: "D0000000002" },
    ];
    const peterson = await setup(session([convs[0]]));
    const p = await runGmIntake(peterson.db, peterson.draftId, peterson.deps);
    expect(p.record.replies[0]).toMatchObject({ status: "refused" });
    expect(p.record.replies[0]!.reasons.join(" ")).toMatch(/untouchable/);
    await peterson.close();

    const star = await setup(session([counter({ get: ["Big Star"], text: "Would you do Achiuwa for Star?" })]));
    const s = await runGmIntake(star.db, star.draftId, star.deps);
    expect(s.record.replies[0]!.status).toBe("refused");
    expect(s.record.replies[0]!.reasons.join(" ")).toMatch(/asks too much/);
    await star.close();

    const nobody = await setup(session([counter({ get: ["Nobody Real"], text: "Would you do Achiuwa for Real?" })]));
    const n = await runGmIntake(nobody.db, nobody.draftId, nobody.deps);
    expect(n.record.replies[0]!.reasons.join(" ")).toMatch(/never guessed: Nobody Real/);
    await nobody.close();

    const words = await setup(session([{ conv: DM, team: "Denver Nuggets", read: "r", action: "reply", reply: { replyTo: theirs.id, kind: "dm_reply", text: "Would you do Achiuwa for Poeltl?" } }]));
    const w = await runGmIntake(words.db, words.draftId, words.deps);
    expect(w.record.replies[0]!.reasons.join(" ")).toMatch(/read as a trade/);
    expect(await words.db.select().from(actions)).toEqual([]);
    await words.close();
  });

  it("refuses words that carry a trade the grade never saw (audit S-02) and takes no row for them", async () => {
    const words = (kind: string, text: string, over: object = {}) => ({ conv: DM, team: "Denver Nuggets", read: "r", action: "reply", reply: { replyTo: theirs.id, kind, text, ...over } });
    const cases: Array<[unknown, RegExp]> = [
      [words("dm_reply", "I'd send you Darryn Peterson for Star straight up, let me know"), /untouchable/],
      [words("offer_decline", "No thanks, but I'd send you Achiuwa and a first for Star"), /propose a trade/],
      [words("trade_counter", "I'll give you Achiuwa for Poeltl and Star", { give: ["Precious Achiuwa"], get: ["Jakob Poeltl"] }), /names a player the graded trade does not have \(Big Star\)/],
      [words("trade_counter", "Achiuwa and my 2030 1st for Poeltl?", { give: ["Precious Achiuwa"], get: ["Jakob Poeltl"] }), /names a pick/],
    ];
    for (const [conv, why] of cases) {
      const t = await setup(session([conv]));
      const r = await runGmIntake(t.db, t.draftId, t.deps);
      expect(r.record.replies[0]!.status).toBe("refused");
      expect(r.record.replies[0]!.reasons.join(" ")).toMatch(why);
      expect(await t.db.select().from(actions)).toEqual([]);
      await t.close();
    }
  });

  it("holds the hand-off's times to the clock and the talk (audit B-46)", async () => {
    const late = await setup(session([], { readThrough: "2026-12-10T06:00:00Z" }));
    const r = await runGmIntake(late.db, late.draftId, late.deps);
    // The newest stored post is the commissioner's, 10 PM PST on Dec 8.
    expect(r.record.session.readThrough).toBe("2026-12-09T06:00:00.000Z");
    expect(r.record.timeNotes?.join(" ")).toMatch(/readThrough 2026-12-10T06:00:00Z is later than/);
    await late.close();
    const future = await setup(session([], { ranAt: "2026-12-11T17:15:00Z" }));
    await expect(runGmIntake(future.db, future.draftId, future.deps)).rejects.toThrow(/ranAt .* is in the future/);
    await future.close();
  });

  it("records a words-only reply, and never a second one to the same owner while one waits", async () => {
    const { db, close, draftId, deps } = await setup(session([{ conv: DM, team: "Denver Nuggets", read: "Hold: nothing new until Friday.", action: "reply", reply: { replyTo: theirs.id, kind: "dm_reply", text: "Still open on it. Let me look at your roster and get back to you Friday." } }]));
    const r = await runGmIntake(db, draftId, deps);
    expect(r.record.replies[0]!.status).toBe("drafted");
    const [a] = await db.select().from(actions);
    expect(a!.payload).toMatchObject({ gm: "dm_reply", give: [], get: [] });
    expect((a!.explanation as { summary: string }).summary).toBe('Reply to Denver Nuggets: "Still open on it. Let me look at your roster and get back…"');
    const second = await saveSnapshot(db, { leagueId: "hawks", source: "claude", kind: GM_DRAFT_KIND, periodKey: "2026-12-09", fetchedAt: NOW, payload: session([{ conv: DM, team: "Denver Nuggets", read: "r", action: "reply", reply: { replyTo: theirs.id, kind: "dm_reply", text: "Any update on your side?" } }]) });
    const r2 = await runGmIntake(db, second, deps);
    expect(r2.record.replies[0]).toMatchObject({ status: "duplicate" });
    await close();
  });

  it("refuses an output that breaks the schema whole", async () => {
    const { db, close, draftId, deps } = await setup({ version: 1, summary: "x" });
    await expect(runGmIntake(db, draftId, deps)).rejects.toThrow(/refused whole/);
    await close();
  });

  it("adds the commissioner's post it read as a Possible ruling, once, with its read", async () => {
    const rulings = [
      { postId: ruling.id, questionIds: ["jan1-cutoff"], read: "Noon ET on Jan 1 is the last G-League bid." },
      { postId: theirs.id, questionIds: ["jan1-cutoff"], read: "Not him." },
    ];
    const { db, close, draftId, pushes, deps } = await setup(session([], { rulings }));
    const r = await runGmIntake(db, draftId, deps);
    expect(r.record.rulings).toEqual([
      { postId: ruling.id, status: "added", reasons: [] },
      { postId: theirs.id, status: "refused", reasons: ["not the commissioner's post in a channel where he rules or a DM"] },
    ]);
    const [c] = await db.select().from(snapshots).where(eq(snapshots.kind, DESK_CANDIDATES_KIND));
    expect((c!.payload as { candidates: unknown[]; pushed: string[] }).candidates).toMatchObject([{ postId: ruling.id, by: "gm-session", read: "Noon ET on Jan 1 is the last G-League bid.", questionIds: ["jan1-cutoff"] }]);
    expect((c!.payload as { pushed: string[] }).pushed).toEqual([ruling.id]);
    expect(pushes.find((p) => p.kind === "possible-ruling")!.body).toContain("GM's read: Noon ET");
    await close();
  });
});

describe("the hand-off", () => {
  it("a gm-session request runs the intake through hawks-read and closes with its note", async () => {
    const { db, close, draftId } = await setup(session([]));
    await db.insert(readRequests).values({ id: "req-1", leagueId: "hawks", kind: "gm-session", target: draftId, requestedBy: "claude:gm-session" });
    const seen: Array<[string | null, string]> = [];
    const r = await runReadRequest(db, "req-1", {
      now: () => NOW,
      openFods: () => {
        throw new Error("no browser for a GM session");
      },
      openFantrax: () => {
        throw new Error("no browser for a GM session");
      },
      sources: () => Promise.reject(new Error("none")),
      gm: async (id, req) => {
        seen.push([id, req]);
        return "GM session: taken";
      },
    });
    expect(r).toMatchObject({ status: "done", note: "GM session: taken" });
    expect(seen).toEqual([[draftId, "req-1"]]);
    expect(await claimReadRequest(db, "req-1")).toBeUndefined();
    await close();
  });
});
