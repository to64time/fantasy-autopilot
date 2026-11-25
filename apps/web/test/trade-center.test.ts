/**
 * The trade center's round trips on PGlite: a thumbs-up is one trade_propose row of Kyle's own plus a pending note, a
 * thumbs-down a declined note, an answer to a pending offer a trade_respond row; while trades are off the ladder
 * every row waits as a by-hand move, on Approve otherwise; nothing reaches `submitted` (the only status an executor
 * runs) without Kyle's own Approve.
 */
import { describe, expect, it } from "vitest";
import type { TradeIdea } from "@fa/decisions";
import { type LeagueSettings, applyDecision, history, leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { knownPlayers, moveShowsOnRoster } from "@fa/connector-manual/roster-check";
import { answerOffer, dislikeIdea, filterIdeas, likeIdea, parseIdeaFilters, positionsById, sameTrade, tradeNoteFor, tradeOutcome, tradeRows } from "../lib/trade-center";

const names: Record<string, string> = { "DEF:DEN": "DEN D/ST", "00-0037240": "Jameson Williams", "00-0040129": "Emeka Egbuka", "00-0026498": "Matthew Stafford", "00-0039999": "Caleb Williams", "00-0031111": "Some RB", "00-0032222": "Other RB" };
const nameOf = (id: string) => names[id];
const grade = (me: number, them: number) => ({ mine: { perWeek: me, delta: me * 10 }, theirs: { perWeek: them, delta: them * 10 }, reason: `+${me}/wk`, verdict: "accept" }) as unknown as TradeIdea["grade"];
const idea = (team: number, give: string[], get: string[], me: number, them: number, shape: "1-for-1" | "2-for-1" = "1-for-1"): TradeIdea => ({ team, shape, offer: { give, get }, giveNames: give.map((i) => names[i]!), getNames: get.map((i) => names[i]!), grade: grade(me, them) });
const ideas = [
  idea(8, ["DEF:DEN"], ["00-0037240"], 3.9, 2.2),
  idea(11, ["00-0040129"], ["00-0026498"], 1.5, 0.4),
  idea(3, ["00-0031111", "00-0032222"], ["00-0037240"], 2.0, 1.2, "2-for-1"),
];
const teams = { "6": [{ id: "DEF:DEN", positions: ["DEF"] }, { id: "00-0040129", positions: ["WR"] }, { id: "00-0031111", positions: ["RB"] }, { id: "00-0032222", positions: ["RB"] }], "8": [{ id: "00-0037240", positions: ["WR"] }], "11": [{ id: "00-0026498", positions: ["QB"] }] } as never;

async function setup(automation: LeagueSettings["automation"] = { set_lineup: "recommend" }) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo", settings: { automation, pendingTrades: [], declinedTrades: [{ give: ["Justin Herbert"], get: ["Trey McBride"], date: "2026-09-24" }] } });
  return h;
}

describe("filters", () => {
  it("keeps every idea by default and narrows by team, position, shape and their gain", () => {
    const pos = positionsById(teams);
    expect(filterIdeas(ideas, parseIdeaFilters({}), pos)).toHaveLength(3);
    expect(filterIdeas(ideas, parseIdeaFilters({ fteam: "8" }), pos).map((i) => i.team)).toEqual([8]);
    expect(filterIdeas(ideas, parseIdeaFilters({ fpos: "QB" }), pos).map((i) => i.team)).toEqual([11]);
    expect(filterIdeas(ideas, parseIdeaFilters({ fpos: "WR" }), pos).map((i) => i.team)).toEqual([8, 11, 3]);
    expect(filterIdeas(ideas, parseIdeaFilters({ fshape: "2-for-1" }), pos).map((i) => i.team)).toEqual([3]);
    expect(filterIdeas(ideas, parseIdeaFilters({ fgain: "1" }), pos).map((i) => i.team)).toEqual([8, 3]);
    expect(parseIdeaFilters({ fteam: "x", fpos: "LB", fshape: "3-for-1", fgain: "yes" })).toEqual({});
  });
});

describe("thumbs up and down", () => {
  it("a thumbs-up while trades are off the ladder: one by-hand proposal of Kyle's own, a pending note, the idea gone", async () => {
    const { db, close } = await setup();
    const r = await likeIdea(db, { leagueId: "hypeseason", periodKey: "2026-w08", idea: ideas[0]!, teamName: "Team 8", protectedIds: [], nameOf });
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/make it on Yahoo yourself, then tap Done/);
    const [row] = await tradeRows(db, "hypeseason");
    expect(row).toMatchObject({ type: "trade_propose", status: "alerted", payload: { team: 8, give: ["DEF:DEN"], get: ["00-0037240"] } });
    expect((row!.explanation as { summary: string }).summary).toBe("Propose to Team 8: give DEN D/ST for Jameson Williams");
    const events = await history(db, row!.id);
    expect(events.map((e) => [e.toStatus, e.actor])).toEqual([["proposed", "kyle:site"], ["alerted", "kyle:site"]]);
    const [l] = await db.select().from(leagues);
    const s = l!.settings as LeagueSettings;
    expect(s.pendingTrades).toEqual([{ team: 8, give: ["DEN D/ST"], get: ["Jameson Williams"], date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), note: "liked on the site" }]);
    expect(tradeNoteFor({ team: 8, ...ideas[0]!.offer }, s, nameOf)?.kind).toBe("pending");
    // the same idea again this week is the same row
    const again = await likeIdea(db, { leagueId: "hypeseason", periodKey: "2026-w08", idea: ideas[0]!, teamName: "Team 8", protectedIds: [], nameOf });
    expect(again).toMatchObject({ ok: true, actionId: row!.id });
    expect(again.text).toMatch(/already queued \(do it by hand\)/);
    expect(await tradeRows(db, "hypeseason")).toHaveLength(1);
    // Done from the to-do: reported done by Kyle, never submitted (no executor runs it)
    const done = await applyDecision(db, { actionIds: [row!.id], decision: "done", actor: "kyle:site" });
    expect(done.applied).toBe(1);
    expect((await tradeRows(db, "hypeseason"))[0]!.status).toBe("reported_done");
    await close();
  });

  it("with trade proposals on Approve the thumbs-up waits for Kyle's Approve, and only that Approve submits it", async () => {
    const { db, close } = await setup({ set_lineup: "recommend", trade_propose: "recommend" } as LeagueSettings["automation"]);
    const r = await likeIdea(db, { leagueId: "hypeseason", periodKey: "2026-w08", idea: ideas[1]!, teamName: "Team 11", protectedIds: [], nameOf });
    expect(r.text).toMatch(/waits for your Approve/);
    const [row] = await tradeRows(db, "hypeseason");
    expect(row!.status).toBe("awaiting_approval");
    await applyDecision(db, { actionIds: [row!.id], decision: "approve", actor: "kyle:site" });
    const events = await history(db, row!.id);
    expect(events.at(-1)).toMatchObject({ toStatus: "submitted", actor: "kyle:site" });
    await close();
  });

  it("a protected player is never queued, and a thumbs-down is a declined note the planner's rule matches", async () => {
    const { db, close } = await setup();
    const caleb = idea(5, ["00-0039999"], ["00-0037240"], 5, 1);
    expect((await likeIdea(db, { leagueId: "hypeseason", periodKey: "2026-w08", idea: caleb, teamName: "Team 5", protectedIds: ["00-0039999"], nameOf })).ok).toBe(false);
    expect(await tradeRows(db, "hypeseason")).toHaveLength(0);
    const d = await dislikeIdea(db, { leagueId: "hypeseason", idea: ideas[1]!, teamName: "Team 11", nameOf });
    expect(d.text).toMatch(/will not be suggested again/);
    expect((await dislikeIdea(db, { leagueId: "hypeseason", idea: ideas[1]!, teamName: "Team 11", nameOf })).text).toBe("Already declined.");
    // Two 👎 at the same moment keep both notes (audit BUG-146).
    const [p1, p2] = await Promise.all([dislikeIdea(db, { leagueId: "hypeseason", idea: idea(3, ["00-0031111"], ["00-0037240"], 1, 1), teamName: "Team 3", nameOf }), dislikeIdea(db, { leagueId: "hypeseason", idea: idea(4, ["00-0032222"], ["00-0039999"], 1, 1), teamName: "Team 4", nameOf })]);
    expect([p1.text, p2.text].every((t) => /will not be suggested again/.test(t))).toBe(true);
    expect(((await db.select().from(leagues))[0]!.settings as LeagueSettings).declinedTrades?.map((n) => n.team).slice(-2).sort()).toEqual([3, 4]);
    const [l] = await db.select().from(leagues);
    const s = l!.settings as LeagueSettings;
    expect(s.declinedTrades).toHaveLength(4);
    expect(tradeNoteFor({ team: 11, ...ideas[1]!.offer }, s, nameOf)?.kind).toBe("declined");
    expect(tradeNoteFor({ team: 8, ...ideas[0]!.offer }, s, nameOf)).toBeUndefined();
    // kept by the next Set up database: the edit is recorded as the site's
    expect((s as { siteEdits?: { preferences?: string[] } }).siteEdits?.preferences).toContain("declinedTrades");
    await close();
  });
});

describe("offers pending on Yahoo", () => {
  const offer = { id: "o1", otherTeam: 4, give: ["00-0040129"], get: ["00-0026498"], names };
  it("Accept and Reject record Kyle's answer as a trade_respond row, by hand while trades are off the ladder", async () => {
    const { db, close } = await setup();
    const a = await answerOffer(db, { leagueId: "hypeseason", periodKey: "2026-w08", offer, decision: "accept", teamName: "Team 4", protectedIds: [] });
    expect(a.text).toMatch(/^Accept Team 4's offer: give Emeka Egbuka for Matthew Stafford: recorded\. It is on your to-do/);
    const [row] = await tradeRows(db, "hypeseason");
    expect(row).toMatchObject({ type: "trade_respond", status: "alerted", payload: { team: 4, decision: "accept" } });
    expect(sameTrade(row!.payload, { team: 4, give: offer.give, get: offer.get })).toBe(true);
    // changing his mind is a separate row (a different payload)
    expect((await answerOffer(db, { leagueId: "hypeseason", periodKey: "2026-w08", offer, decision: "reject", teamName: "Team 4", protectedIds: [] })).ok).toBe(true);
    expect(await tradeRows(db, "hypeseason")).toHaveLength(2);
    expect((await answerOffer(db, { leagueId: "hypeseason", periodKey: "2026-w08", offer: { ...offer, otherTeam: undefined }, decision: "reject", teamName: "?", protectedIds: [] })).ok).toBe(false);
    expect((await answerOffer(db, { leagueId: "hypeseason", periodKey: "2026-w08", offer: { ...offer, id: "o2", give: ["00-0039999"] }, decision: "accept", teamName: "Team 4", protectedIds: ["00-0039999"] })).ok).toBe(false);
    await close();
  });

  it("overruling the plan's reply: after Kyle skips it, his own answer of the same move is recorded as a new row (audit BUG-003/004)", async () => {
    const { db, close } = await setup({ set_lineup: "recommend", trade_respond: "recommend" } as LeagueSettings["automation"]);
    // The plan's reject, alerted for Approve; Kyle skips it from the to-do.
    const plan = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 8 }, type: "trade_respond", payload: { team: 4, give: offer.give, get: offer.get, decision: "reject" }, actor: "planner" });
    await transition(db, { actionId: plan.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    await applyDecision(db, { actionIds: [plan.action.id], decision: "reject", actor: "kyle:site" });
    const r = await answerOffer(db, { leagueId: "hypeseason", periodKey: "2026-w08", offer, decision: "reject", teamName: "Team 4", protectedIds: [] });
    expect(r).toMatchObject({ ok: true });
    expect(r.actionId).not.toBe(plan.action.id);
    expect(r.text).toMatch(/waits for your Approve/);
    const rows = await tradeRows(db, "hypeseason");
    expect(rows.map((x) => x.status).sort()).toEqual(["awaiting_approval", "cancelled"]);
    // A reply already sent on Yahoo is never sent twice: a red answer, nothing new.
    await applyDecision(db, { actionIds: [r.actionId!], decision: "approve", actor: "kyle:site" });
    await transition(db, { actionId: r.actionId!, from: "submitted", to: "confirmed", actor: "executor:yahoo", platformRef: "re-read" });
    const twice = await answerOffer(db, { leagueId: "hypeseason", periodKey: "2026-w08", offer, decision: "reject", teamName: "Team 4", protectedIds: [] });
    expect(twice).toMatchObject({ ok: false, actionId: r.actionId });
    expect(twice.text).toMatch(/^Not queued: this exact move is already done/);
    expect(await tradeRows(db, "hypeseason")).toHaveLength(2);
    await close();
  });

  it("an Accept on the plan's open accept reply moves that row on as Kyle's own instead of a green no-op (audit BUG-003)", async () => {
    const { db, close } = await setup({ set_lineup: "recommend", trade_respond: "recommend" } as LeagueSettings["automation"]);
    // Left `proposed` by the waiver run (it alerts pickups only).
    const plan = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 8 }, type: "trade_respond", payload: { team: 4, give: offer.give, get: offer.get, decision: "accept" }, actor: "planner" });
    const r = await answerOffer(db, { leagueId: "hypeseason", periodKey: "2026-w08", offer, decision: "accept", teamName: "Team 4", protectedIds: [] });
    expect(r).toMatchObject({ ok: true, actionId: plan.action.id });
    expect((await history(db, plan.action.id)).at(-1)).toMatchObject({ fromStatus: "proposed", toStatus: "awaiting_approval", actor: "kyle:site" });
    await close();
  });
});

describe("history outcomes", () => {
  const row = (type: string, status: string, payload: unknown) => ({ id: "x", type, status, periodKey: "2026-w08", payload, explanation: null, createdAt: new Date("2026-10-27T20:00:00Z"), updatedAt: new Date("2026-10-27T20:00:00Z") });
  const roster = (ids: string[]) => ids.map((id) => ({ id, slot: "BN" })) as never as Parameters<typeof moveShowsOnRoster>[1];
  const before = { fetchedAt: new Date("2026-10-27T10:00:00Z"), roster: roster(["DEF:DEN"]) };
  const traded = { fetchedAt: new Date("2026-10-29T10:00:00Z"), roster: roster(["00-0037240"]) };
  it("reads went-through from a later import, else says where it stands", () => {
    const p = { team: 8, give: ["DEF:DEN"], get: ["00-0037240"] };
    expect(tradeOutcome(row("trade_propose", "reported_done", p), [before, traded], moveShowsOnRoster)).toBe("went through");
    expect(tradeOutcome(row("trade_propose", "reported_done", p), [before], moveShowsOnRoster)).toBe("sent; not accepted yet");
    expect(tradeOutcome(row("trade_propose", "alerted", p), [before], moveShowsOnRoster)).toBe("do it by hand");
    expect(tradeOutcome(row("trade_respond", "reported_done", { ...p, decision: "reject" }), [traded], moveShowsOnRoster)).toBe("rejected");
    expect(tradeOutcome(row("trade_respond", "confirmed", { ...p, decision: "accept" }), [before], moveShowsOnRoster)).toBe("accepted; not on the roster yet");
    // A read that left a row unresolved cannot show DEF:DEN gone: not "went through" from it (audit BUG-051).
    const unsure = { ...traded, unresolved: [{ name: "Denver", slot: "DEF", yahooId: "100007", reason: "unknown defense" }] };
    expect(tradeOutcome(row("trade_propose", "reported_done", p), [before, unsure], moveShowsOnRoster)).toBe("sent; not accepted yet");
  });
  it("an unresolved row that cannot be the player given away does not hold 'went through' back (audit BUG-114)", () => {
    const p = { team: 8, give: ["DEF:DEN"], get: ["00-0037240"] };
    const named = { fetchedAt: before.fetchedAt, roster: [{ id: "DEF:DEN", slot: "DEF", name: "Denver", yahooId: "100007" }] as never as Parameters<typeof moveShowsOnRoster>[1] };
    const other = { ...traded, unresolved: [{ name: "Some Rookie", slot: "BN", yahooId: "999999", reason: "not in the crosswalk" }] };
    const sameOne = { ...traded, unresolved: [{ name: "Denver", slot: "DEF", yahooId: "100007", reason: "unknown defense" }] };
    const known = knownPlayers([named.roster, other.roster]);
    expect(tradeOutcome(row("trade_propose", "reported_done", p), [named, other], moveShowsOnRoster, known)).toBe("went through");
    expect(tradeOutcome(row("trade_propose", "reported_done", p), [named, sameOne], moveShowsOnRoster, known)).toBe("sent; not accepted yet");
  });
});
