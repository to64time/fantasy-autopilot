/**
 * The counter-offer autopilot (Kyle, Dec 6 2026: "when someone counters a pitch, it drafts a short reply for your one
 * tap"): which conversations hold a counter, the reply behind his Approve (one row per counter, ever), the push with
 * the exact message, and the send after his tap.
 */
import { describe, expect, it } from "vitest";
import { actions, history, leagues, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { SentDm, SlackSender } from "@fa/connector-slack";
import { readFileSync } from "node:fs";
import { type BrainstormAsset, type BrainstormInput, type BrainstormTeam, type LeagueTalk, type OfferRow, type OfferVersion, parseTradeRules } from "@fa/planner";
import { requireRuleset } from "@fa/rules";
import { eq } from "drizzle-orm";
import { countersDue, draftCounterReplies } from "../src/lib/counter-replies";
import { PITCH_PUSHED, sendSubmittedPitches } from "../src/lib/pitch-send";

const root = new URL("../../../", import.meta.url).pathname;
const rules = parseTradeRules(JSON.parse(readFileSync(root + "leagues/hawks/front-office.json", "utf8")).trades, 5)!;
const ruleset = requireRuleset(JSON.parse(readFileSync(root + "leagues/hawks/ruleset.v1.json", "utf8")));

const player = (id: string, values: number[], extra: Partial<BrainstormAsset> = {}): BrainstormAsset => ({ id, name: extra.name ?? id, kind: "player", values, ...extra });
const pick = (year: number, round: 1 | 2, from: string, values: number[], fromTimeline?: BrainstormTeam["timeline"]): BrainstormAsset => ({ id: `pick:${year}|${round}|${from}`, name: `${year} ${round === 1 ? "1st" : "2nd"} (${from})`, kind: "pick", values, pick: { year, round, from, ...(fromTimeline ? { fromTimeline } : {}) } });
const depth = (prefix: string, n: number, v: number, salary: number) => Array.from({ length: n }, (_, i) => player(`${prefix}${i}`, [v, v, v, v, v], { salary, through: "2028-29", age: 27 }));
const input: BrainstormInput = {
  me: { name: "Atlanta Hawks", players: [player("kuz", [1200, 900, 600, 300, 100], { name: "Kyle Kuzma", salary: 35_000_000, through: "2026-27", age: 31 }), ...depth("a", 6, 800, 5_000_000)], picks: [] },
  teams: [{ teamId: "den", name: "Denver Nuggets", timeline: "contender", payroll: 205_000_000, players: [...depth("c", 7, 900, 6_000_000), player("kid", [300, 500, 800, 1000, 1100], { name: "Kid Prospect", age: 21, salary: 3_000_000 })], picks: [pick(2027, 1, "DEN", [0, 629, 826, 901, 893], "contender"), pick(2028, 1, "DEN", [0, 0, 629, 826, 901], "contender"), pick(2027, 2, "DEN", [0, 161, 219, 225, 236], "contender")], shopping: [] }],
  rules,
  decay: 0.9,
  gamesLeft: 60,
  currentSeason: "2026-27",
  date: "2026-12-07",
  salary: () => ({ verdict: "legal" }),
};

const NOON = new Date("2026-12-07T20:00:00Z"); // 12 PM PST
const DM = "D095YV7KX6U";
const ov = (getPicks: string[], getNames: string[]): OfferVersion => ({ give: ["kuz"], get: [], givePicks: [], getPicks, giveNames: ["Kyle Kuzma"], getNames, unresolvedPicks: [] });
const mine = { id: `${DM}:1`, at: "2026-12-07T17:00:00Z", text: "Would you do Kuzma for your 2027 1st + Kid Prospect?", versions: [ov(["2027|1|DEN"], ["2027 1st (DEN)"])], teamId: "den", teamName: "Denver Nuggets", channel: { id: DM, kind: "dm" }, sent: true };
const theirs = { id: `${DM}:2`, at: "2026-12-07T19:00:00Z", text: "I'd do Kuzma for the 2027 1st straight up", versions: [ov(["2027|1|DEN"], ["2027 1st (DEN)"])], unresolved: [], teamId: "den", teamName: "Denver Nuggets", channel: { id: DM, kind: "dm" } };
const talk = { posts: [], offers: [theirs], sent: [mine] } as unknown as LeagueTalk;

function row(over: { channel?: { id: string; kind: string }; lastBy?: "me" | "them"; offers?: Array<{ id: string; at: string; by: "me" | "them" }>; status?: OfferRow["status"] } = {}): OfferRow {
  const offers = over.offers ?? [{ id: mine.id, at: mine.at, by: "me" as const }, { id: theirs.id, at: theirs.at, by: "them" as const }];
  const newest = offers[offers.length - 1]!;
  return { thread: { key: DM, teamId: "den", teamName: "Denver Nuggets", channel: (over.channel ?? { id: DM, kind: "dm" }) as never, offers, last: { id: newest.id, at: newest.at, by: over.lastBy ?? newest.by, text: "" } }, by: newest.by, status: over.status ?? "open", move: "me", conflicts: [] } as OfferRow;
}

describe("countersDue", () => {
  it("finds their offer after Kyle's in a DM, unanswered and recent", () => {
    const due = countersDue(talk, [row()], NOON);
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ to: DM, offer: { id: theirs.id }, pitched: { id: mine.id } });
  });
  it("skips one Kyle already answered, a group DM, a closed row, a first offer of theirs and an old one", () => {
    expect(countersDue(talk, [row({ lastBy: "me" })], NOON)).toEqual([]);
    expect(countersDue(talk, [row({ channel: { id: "G0123456789", kind: "group-dm" } })], NOON)).toEqual([]);
    expect(countersDue(talk, [row({ status: "dead" })], NOON)).toEqual([]);
    expect(countersDue(talk, [row({ offers: [{ id: theirs.id, at: theirs.at, by: "them" }] })], NOON)).toEqual([]);
    expect(countersDue(talk, [row()], new Date(Date.parse(theirs.at) + 49 * 3_600_000))).toEqual([]);
  });
});

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { trade_propose: "approve" } } as never });
  return h;
}

describe("draftCounterReplies", () => {
  it("records one reply behind Approve, pushes the exact message once, and never drafts the same counter twice", async () => {
    const { db, close } = await setup();
    const pushes: Array<{ title: string; body: string; actionId: string }> = [];
    const armed: string[] = [];
    const deps = { now: NOON, talk, rows: [row()], ruleset, input, notify: async (p: { title: string; body: string; actionId: string }) => void pushes.push(p), arm: async (id: string) => void armed.push(id) };
    const r = await draftCounterReplies(db, deps);
    expect(r.drafted).toHaveLength(1);
    const [a] = await db.select().from(actions).where(eq(actions.id, r.drafted[0]!));
    expect(a!.status).toBe("awaiting_approval");
    expect(a!.type).toBe("trade_propose");
    expect(a!.payload).toMatchObject({ channel: "slack-dm", to: DM, team: "Denver Nuggets", reply: "accept", replyTo: theirs.id, text: "Deal: Kyle Kuzma for 2027 1st (DEN). Send it over and I'll accept." });
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.title).toBe("Denver countered: accept? Approve to send");
    expect(pushes[0]!.body).toContain(`"I'd do Kuzma for the 2027 1st straight up"`);
    expect(pushes[0]!.body).toContain(`Approve sends this from your Slack, as you:\n"Deal: Kyle Kuzma for 2027 1st (DEN). Send it over and I'll accept."`);
    expect(armed).toEqual([a!.id]);
    expect((await history(db, a!.id)).some((e) => e.note === PITCH_PUSHED)).toBe(true);
    // The next read (another day too) finds the row: no second draft, no second push.
    const again = await draftCounterReplies(db, { ...deps, now: new Date(NOON.getTime() + 20 * 3_600_000) });
    expect(again.drafted).toEqual([]);
    expect(pushes).toHaveLength(1);
    await close();
  });

  it("sends the reply as Kyle after his tap, once, as a reply", async () => {
    const { db, close } = await setup();
    const r = await draftCounterReplies(db, { now: NOON, talk, rows: [row()], ruleset, input, notify: async () => undefined });
    const id = r.drafted[0]!;
    await transition(db, { actionId: id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    const sent: Array<{ to: string; text: string }> = [];
    const sender = { sendDm: async (to: string, text: string) => (sent.push({ to, text }), { channel: to, ts: "1765137600.000100", verified: true } as SentDm) } as unknown as SlackSender;
    const out = await sendSubmittedPitches(db, sender, new Date(NOON.getTime() + 60_000), { quietHoursPT: [23, 8] });
    expect(out).toEqual([{ actionId: id, outcome: "confirmed", sent: "yes", note: "sent to Denver Nuggets", reply: true }]);
    expect(sent).toEqual([{ to: DM, text: "Deal: Kyle Kuzma for 2027 1st (DEN). Send it over and I'll accept." }]);
    expect(await sendSubmittedPitches(db, sender, new Date(NOON.getTime() + 120_000))).toEqual([]);
    await close();
  });

  it("drafts nothing while the brainstorm cannot be built, and says why", async () => {
    const { db, close } = await setup();
    const r = await draftCounterReplies(db, { now: NOON, talk, rows: [row()], ruleset, notify: async () => undefined });
    expect(r).toEqual({ note: "; counters: 1 not drafted (no league map)", drafted: [] });
    expect(await db.select().from(actions)).toEqual([]);
    await close();
  });
});
