import { describe, expect, it } from "vitest";
import { loadPolicy } from "@fa/autopilot";
import { actions, autopilotDecisions, leagues, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { type BrainstormIdea, pacificDay } from "@fa/planner";
import type { BrainstormSnapshot } from "../src/lib/hawks-brainstorm";
import { deadlinePitches } from "../src/lib/hawks-deadline";
import { PITCH_HELD, PITCH_NOT_SENT, recordPitch } from "../src/lib/pitch-send";
import { deadlinePitch, journalPitches, ownerStates, pickPitches, pitchJudgedAt, pitchMessage, pitchVersion, recentPitchKeys, teamsHeld } from "../src/lib/trade-agent";
import { pitchFocus } from "../src/lib/trade-market";

const idea = (key: string, teamId: string, focusId: string, score: number, v: { me?: number; them?: number; verdict?: "legal" | "illegal" | "unclear" | "unchecked" } = {}): BrainstormIdea =>
  ({
    key,
    kind: "sell",
    teamId,
    teamName: teamId.toUpperCase(),
    timeline: "rebuilder",
    tags: ["sells-for-picks"],
    focus: { id: focusId, name: `Player ${focusId}` },
    versions: [
      { label: "ask", give: [focusId], get: ["p1", "p2"], giveNames: [`Player ${focusId}`], getNames: ["2028 1st", "2029 2nd"], mePerGame: 9, mePerGameToday: 0, themPerGame: -1, salary: { verdict: "legal" } },
      { label: "expected", give: [focusId], get: ["p1"], giveNames: [`Player ${focusId}`], getNames: ["2028 1st"], mePerGame: v.me ?? 1.2, mePerGameToday: 0, themPerGame: v.them ?? 0.8, salary: { verdict: v.verdict ?? "legal" } },
    ],
    redTeam: [],
    rebuttal: "",
    notes: [],
    score,
  }) as BrainstormIdea;

describe("the trade agent's pitches", () => {
  it("takes the best ideas, one per team and one per player, expected version, a gain both ways and legal", () => {
    const ideas = [
      idea("a", "den", "kuz", 5),
      idea("b", "den", "ach", 4), // same team as a
      idea("c", "min", "kuz", 3.5), // same player as a
      idea("d", "phx", "ach", 3, { them: -0.2 }), // a loss for them
      idea("e", "tor", "ach", 2, { verdict: "unclear" }), // salary not judged legal
      idea("f", "nyk", "ach", 1),
      idea("g", "lal", "hard", 0.5),
    ];
    const p = pickPitches(ideas, new Set());
    expect(p.map((x) => x.ideaKey)).toEqual(["a", "f", "g"]);
    expect(p[0]!.get).toEqual(["2028 1st"]);
    expect(p[0]!.message).toBe("Would you do Player kuz for 2028 1st?");
  });
  it("carries a legal's condition (their mid-level unused) on to the pitch, a deadline target's too (audit D-16)", () => {
    const cond = "MIN: legal if its mid-level has at least $12M unused";
    const i = idea("a", "min", "kuz", 5);
    const withCond = { ...i, versions: i.versions.map((v) => (v.label === "expected" ? { ...v, salary: { verdict: "legal" as const, note: cond, condition: cond } } : v)) } as BrainstormIdea;
    expect(pickPitches([withCond], new Set())[0]!.condition).toBe(cond);
    expect(pickPitches([i], new Set())[0]!.condition).toBeUndefined();
    const t = deadlinePitch({ teamId: "min", team: "Minnesota Timberwolves", price: "ask", give: ["Deandre Ayton"], get: ["Jerami Grant"], key: "deadline|deandre ayton|min|ask", state: "due", why: "", from: "2026-12-07", check: { verdict: "legal", note: cond, condition: cond } }, "Deandre Ayton");
    expect(t.condition).toBe(cond);
  });
  it("skips an idea pitched in the last week and a loss for the Hawks", () => {
    const p = pickPitches([idea("a", "den", "kuz", 5), idea("b", "min", "ach", 4, { me: -0.1 }), idea("c", "phx", "ach", 3)], new Set(["a"]));
    expect(p.map((x) => x.ideaKey)).toEqual(["c"]);
  });
  it("pitches an idea that hurts the tank last, with its cost on the pitch (the tank tracker)", () => {
    const view = (wins: [number, number], b3: [number, number]) => ({ sims: 2000, teams: [{ teamId: "atl", name: "Atlanta Hawks", me: true, wins, playoffs: [0, 0] as [number, number], playIn: [0, 0] as [number, number], threeBalls: [0, 0] as [number, number], bottomThree: b3, firstPick: [0.05, 0.05] as [number, number] }], picks: [] });
    const buys = { ...idea("a", "den", "kuz", 5), lottery: view([15.6, 17.2], [0.975, 0.86]) } as BrainstormIdea;
    const sells = { ...idea("b", "min", "ach", 2), lottery: view([15.6, 15.1], [0.975, 0.98]) } as BrainstormIdea;
    const p = pickPitches([buys, sells, idea("c", "phx", "x", 1)], new Set(), 2);
    expect(p.map((x) => x.ideaKey)).toEqual(["b", "c"]);
    expect(p[0]!.tank?.hurts).toBe(false);
    const all = pickPitches([buys, sells], new Set(), 3);
    expect(all.map((x) => x.ideaKey)).toEqual(["b", "a"]); // still pitched when the night has room, on Kyle's Approve
    expect(all[1]!.tank?.line).toBe("Hurts the tank: +1.6 wins, bottom 3 98% → 86%.");
  });
  it("writes the DM short and to the point", () => {
    expect(pitchMessage({ giveNames: ["Kyle Kuzma"], getNames: ["Zach Collins", "2030 2nd"], withheld: { name: "Kyle Kuzma", amount: 2_500_000 } })).toBe("Would you do Kyle Kuzma for Zach Collins + 2030 2nd, with me keeping $2.5M of his salary?");
    // Protected picks read as written; a swap says who takes which pick (Dec 21 2026).
    expect(pitchMessage({ giveNames: ["Gary Trent"], getNames: ["2029 1st (PHI) top-5 protected, else 2030 1st (PHI)"] })).toBe("Would you do Gary Trent for 2029 1st (PHI) top-5 protected, else 2030 1st (PHI)?");
    expect(pitchMessage({ giveNames: ["Kyle Kuzma"], getNames: ["Zach Collins", "2028 1st swap (better of PHI and ATL)"] })).toBe("Would you do Kyle Kuzma for Zach Collins + a 2028 1st-round swap (I take the better of your PHI pick and my ATL pick)?");
  });
});

describe("the scouting reports aim the pitches (Kyle, Dec 27 2026: \"Hawks GM scouting reports\")", () => {
  it("a warm team's close idea goes first, a cold one's waits; a big gap in the ideas still wins", () => {
    const ideas = [idea("a", "den", "kuz", 3), idea("b", "min", "ach", 2.8), idea("c", "phx", "x", 2.7)];
    const aim = new Map([["den", -0.5], ["phx", 0.5]]);
    expect(pickPitches(ideas, new Set(), 3, {}, undefined, aim).map((x) => x.ideaKey)).toEqual(["c", "b", "a"]);
    expect(pickPitches([idea("a", "den", "kuz", 5), idea("c", "phx", "x", 2)], new Set(), 2, {}, undefined, aim).map((x) => x.ideaKey)).toEqual(["a", "c"]);
    expect(pickPitches(ideas, new Set()).map((x) => x.ideaKey)).toEqual(["a", "b", "c"]);
  });
});

describe("what a pitch sends (Kyle, Dec 8 2026: \"the trades you keep asking for are way to much\")", () => {
  it("the walk-away version when there is one, else the expected", () => {
    const i = idea("w", "den", "kuz", 5);
    expect(pitchVersion(i)!.label).toBe("expected");
    const walk = { ...i.versions[1]!, label: "walk-away" as const, get: ["p3"], getNames: ["2029 2nd"], mePerGame: 0.4, themPerGame: 1.5 };
    const withWalk = { ...i, versions: [...i.versions, walk] };
    expect(pitchVersion(withWalk)!.label).toBe("walk-away");
    expect(pickPitches([withWalk], new Set())[0]!.message).toBe("Would you do Player kuz for 2029 2nd?");
  });
  it("a Reject counts against the player pitched: ours for a sell or a deadline target, theirs for a buy", () => {
    expect(pitchFocus({ ideaKey: "sell:kylekuzma:den", give: ["Kyle Kuzma"], get: ["2029 2nd"] })).toBe("Kyle Kuzma");
    expect(pitchFocus({ ideaKey: "deadline|deandre ayton|min|ask", give: ["Deandre Ayton"], get: ["Jerami Grant"] })).toBe("Deandre Ayton");
    expect(pitchFocus({ ideaKey: "buy:jakelaravia:lal", give: ["Grant Williams"], get: ["Jake LaRavia"] })).toBe("Jake LaRavia");
  });
});

describe("the deadline plan in the trade agent", () => {
  it("leaves the plan's teams and players to it and fills the night's other slots", () => {
    const ideas = [idea("a", "den", "kuz", 5), idea("b", "min", "ach", 4), idea("c", "phx", "x", 3), idea("d", "tor", "y", 2)];
    // The plan pitched Denver tonight and is selling "Player ach".
    const p = pickPitches(ideas, new Set(), 2, { teams: new Set(["den"]), players: new Set(["player ach"]) });
    expect(p.map((x) => x.ideaKey)).toEqual(["c", "d"]);
  });
  it("turns a due target into a one-line pitch", () => {
    const p = deadlinePitch({ teamId: "min", team: "Minnesota Timberwolves", price: "ask", give: ["Deandre Ayton"], get: ["Jerami Grant", "2030 1st (MEM)"], key: "deadline|deandre ayton|min|ask", state: "due", why: "", from: "2026-12-07" }, "Deandre Ayton");
    expect(p.message).toBe("Would you do Deandre Ayton for Jerami Grant + 2030 1st (MEM)?");
    expect(p.kind).toBe("deadline");
    expect(p.ideaKey).toBe("deadline|deandre ayton|min|ask");
  });
  it("says Kuzma's deal and the salary Kyle keeps (Dec 21 2026)", () => {
    const p = deadlinePitch({ teamId: "sas", team: "San Antonio Spurs", price: "floor", give: ["Kyle Kuzma"], get: ["Andrew Wiggins"], key: "deadline|kyle kuzma|sas|floor|andrew wiggins|keep17500000", state: "due", why: "", from: "2026-12-22", keep: { name: "Kyle Kuzma", amount: 17_500_000 }, deal: "$35M expiring" }, "Kyle Kuzma");
    expect(p.message).toBe("Would you do Kyle Kuzma ($35M expiring) for Andrew Wiggins, with me keeping $17.5M of his salary?");
    expect(p.line).toBe("San Antonio Spurs: Kyle Kuzma for Andrew Wiggins (keep $17.5M)");
  });
});

describe("the per-owner pitch limits (audit B-22)", () => {
  const policy = loadPolicy({ version: 1, leagues: { hawks: { tiers: { trade_pitch: "approve" }, limits: { pitchesPerOwnerPerDay: 1, followUpQuietHours: 48, quietHoursPT: [23, 8] } } } });
  const owners = { U0000000DEN: "den", U0000000MIN: "min", U0000000PHX: "phx" };
  const snap = (ideas: BrainstormIdea[]) => ({ date: "2026-12-07", ideas }) as unknown as BrainstormSnapshot;
  const NIGHT = new Date("2026-12-08T07:40:00Z"); // 11:40 PM PST, Dec 7: a late nightly sweep, inside quiet hours
  const AFTERNOON = new Date("2026-12-08T22:00:00Z"); // 2 PM PST, Dec 8: a same-day refresh
  const rowsOf = async (db: Awaited<ReturnType<typeof openMemoryDb>>["db"]) => (await db.select().from(actions)).map((a) => ({ id: a.id, status: a.status, team: (a.payload as { teamId: string }).teamId, key: (a.payload as { ideaKey: string }).ideaKey, expires: a.approvalExpiresAt }));

  async function setup() {
    const h = await openMemoryDb();
    await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    return h;
  }

  it("judges a night's pitch as of the hour quiet hours end", () => {
    expect(pitchJudgedAt(NIGHT, [23, 8]).toISOString()).toBe("2026-12-08T16:00:00.000Z"); // 8 AM PST
    expect(pitchJudgedAt(AFTERNOON, [23, 8])).toBe(AFTERNOON);
    expect(pitchJudgedAt(NIGHT, undefined)).toBe(NIGHT);
  });

  it("gives an owner no second pitch while one waits, the same day it was sent, or inside the quiet hours after it", async () => {
    const { db, close } = await setup();
    // Night 1: Denver's idea is pitched (a row behind Kyle's Approve, good until a day after quiet hours end).
    expect(await journalPitches(db, snap([idea("a", "den", "kuz", 5)]), NIGHT, { owners }, undefined, undefined, policy)).toBe("trade agent: 1 pitch (ask)");
    const [first] = await rowsOf(db);
    expect(first).toMatchObject({ status: "awaiting_approval", team: "den", key: "a" });
    expect(first!.expires?.toISOString()).toBe("2026-12-09T16:00:00.000Z");
    // The same-day refresh has a different idea for Denver: while the first waits, Denver is left out and Minnesota's goes.
    const refresh = snap([idea("b", "den", "ach", 9), idea("c", "min", "x", 2)]);
    expect(await journalPitches(db, refresh, AFTERNOON, { owners }, undefined, undefined, policy)).toBe("trade agent: 1 pitch (ask); 1 team left out by the per-owner limits");
    expect((await rowsOf(db)).map((r) => r.key).sort()).toEqual(["a", "c"]);
    // The held idea was not journaled, so it is not "pitched in the last week": it comes back.
    expect((await recentPitchKeys(db, AFTERNOON)).has("b")).toBe(false);

    // Kyle approves the first and Slack confirms it at 2:30 PM: no other pitch to Denver that day...
    await transition(db, { actionId: first!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    const sentTs = Date.parse("2026-12-08T22:30:00Z") / 1000;
    await transition(db, { actionId: first!.id, from: "submitted", to: "confirmed", actor: "executor:slack", platformRef: `D0DENVER01:${sentTs}.000100` });
    const evening = new Date("2026-12-09T02:00:00Z"); // 6 PM PST, Dec 8
    const states = await ownerStates(db, evening);
    expect(states.get("den")).toMatchObject({ messagesToCounterpartyToday: 1 });
    expect(states.get("den")!.lastMessageToCounterparty!.toISOString()).toBe("2026-12-08T22:30:00.000Z");
    expect(teamsHeld(policy, states, evening).get("den")).toMatch(/already pitched den today/);
    // ...nor the next day, inside the 48 quiet hours after it...
    const nextDay = new Date("2026-12-09T22:00:00Z");
    expect(teamsHeld(policy, await ownerStates(db, nextDay), nextDay).get("den")).toMatch(/48 hours since the last message/);
    expect(await journalPitches(db, snap([idea("b", "den", "ach", 9)]), nextDay, { owners }, undefined, undefined, policy)).toBe("trade agent: no pitch tonight; 2 teams left out by the per-owner limits");
    // ...and once they have passed, the idea that was held is pitched.
    const later = new Date("2026-12-11T00:00:00Z"); // 4 PM PST, Dec 10: more than 48 hours after the send
    expect(teamsHeld(policy, await ownerStates(db, later), later).has("den")).toBe(false);
    await close();
  });

  it("counts every message to the owner as the last one: a reply sent as Kyle, a send that may have gone out, Kyle's own DM post (audit D-26)", async () => {
    const { db, close } = await setup();
    const base = { channel: "slack-dm" as const, to: "D0DENVER01", teamId: "den", team: "DEN", give: [], get: [] };
    // A counter reply to Denver Slack confirmed at 1 PM PST: a message, though not a pitch.
    const reply = await recordPitch(db, { payload: { ...base, text: "That's more than I can do.", ideaKey: "reply:D0DENVER01:1.1", replyTo: "D0DENVER01:1.1", reply: "decline" }, day: "2026-12-08", outcome: "ask", now: NIGHT, explanation: "x", actor: "counter-autopilot" });
    await transition(db, { actionId: reply.action.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    await transition(db, { actionId: reply.action.id, from: "submitted", to: "confirmed", actor: "executor:slack", platformRef: `D0DENVER01:${Date.parse("2026-12-08T21:00:00Z") / 1000}.000100` });
    // A pitch to Minnesota whose send ended "posted, maybe" (the database's clock dates it): it may have reached him.
    const maybe = await recordPitch(db, { payload: { ...base, to: "D0MINNES01", teamId: "min", team: "MIN", text: "Would you do X for Y?", ideaKey: "m1" }, day: "2026-12-08", outcome: "ask", now: NIGHT, explanation: "x" });
    await transition(db, { actionId: maybe.action.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    const before = Date.now() - 1000;
    await transition(db, { actionId: maybe.action.id, from: "submitted", to: "failed", actor: "executor:slack", note: "posted, maybe: Slack did not answer. It may have been sent, so it is not sent again: check the DM with MIN's owner" });
    const after = new Date(Date.now() + 1000);
    // A pitch that failed before anything went out is no message.
    const never = await recordPitch(db, { payload: { ...base, to: "D0PHOENIX1", teamId: "phx", team: "PHX", text: "Would you do Z for W?", ideaKey: "p1" }, day: "2026-12-08", outcome: "ask", now: NIGHT, explanation: "x" });
    await transition(db, { actionId: never.action.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site" });
    await transition(db, { actionId: never.action.id, from: "submitted", to: "failed", actor: "executor:slack", note: "Slack would not open the DM, nothing sent: channel_not_found" });
    // Kyle's own post in his DM with Toronto at 4 PM PST, typed by him.
    const talk = { posts: [{ id: "D0TORONT01:1.2", at: "2026-12-09T00:00:00Z", channel: { id: "D0TORONT01", kind: "dm" }, mine: true, withTeamId: "tor" }, { id: "D0TORONT01:1.1", at: "2026-12-09T01:00:00Z", channel: { id: "D0TORONT01", kind: "dm" }, mine: false, withTeamId: "tor" }] } as never;
    const evening = new Date("2026-12-09T02:00:00Z"); // 6 PM PST, Dec 8
    const states = await ownerStates(db, evening, talk);
    expect(states.get("den")).toEqual({ messagesToCounterpartyToday: 0, lastMessageToCounterparty: new Date("2026-12-08T21:00:00Z") });
    expect(states.has("phx")).toBe(false);
    const now = await ownerStates(db, after);
    const min = now.get("min")!;
    expect(min.lastMessageToCounterparty!.getTime()).toBeGreaterThanOrEqual(before);
    expect(min.lastMessageToCounterparty!.getTime()).toBeLessThanOrEqual(after.getTime());
    expect(min.messagesToCounterpartyToday).toBe(pacificDay(min.lastMessageToCounterparty!) === pacificDay(after) ? 1 : 0);
    expect(teamsHeld(policy, now, after).get("min")).toBeDefined();
    expect(states.get("tor")).toEqual({ messagesToCounterpartyToday: 0, lastMessageToCounterparty: new Date("2026-12-09T00:00:00Z") });
    const held = teamsHeld(policy, states, evening);
    expect(held.has("den")).toBe(true);
    expect(held.get("tor")).toMatch(/48 hours since the last message/);
    await close();
  });

  it("puts the team's scouting line in the pitch's explanation and its push (Dec 27 2026)", async () => {
    const { db, close } = await setup();
    const scouting = { reports: [{ teamId: "den", aim: { tone: "warm", angle: "They asked about Player kuz (Dec 20): lead there." } }] } as never;
    await journalPitches(db, snap([idea("a", "den", "kuz", 5), idea("b", "min", "ach", 4)]), AFTERNOON, { owners, scouting }, undefined, undefined, policy);
    const rows = await db.select().from(actions);
    const den = rows.find((r) => (r.payload as { teamId: string }).teamId === "den")!;
    const min = rows.find((r) => (r.payload as { teamId: string }).teamId === "min")!;
    expect((den.explanation as { why?: string }).why).toBe("Scouting (warm): They asked about Player kuz (Dec 20): lead there.");
    expect((den.explanation as { text: string }).text).toMatch(/\. Scouting \(warm\): They asked/);
    expect((min.explanation as { why?: string }).why).toBeUndefined();
    // Only Kyle sees it: the DM the owner gets stays the one short question (Kyle, Dec 6: short messages).
    const dm = (den.payload as { text: string }).text;
    expect(dm).toMatch(/^Would you do .+\?$/);
    expect(dm).not.toMatch(/Scouting|asked about/);
    expect((den.explanation as { message: string }).message).toBe(dm);
    await close();
  });

  it("leaves a team in open talks out of the night's pitches, saying so (audit D-26)", async () => {
    const { db, close } = await setup();
    const note = await journalPitches(db, snap([idea("a", "den", "kuz", 5), idea("b", "min", "ach", 4)]), AFTERNOON, { owners, busyTeams: new Set(["den"]) }, undefined, undefined, policy);
    expect(note).toBe("trade agent: 1 pitch (ask); 1 team in open talks left out");
    expect((await rowsOf(db)).map((r) => r.team)).toEqual(["min"]);
    await close();
  });

  it("holds a pitch the limits catch at the decision itself, and neither the agent nor the deadline board counts it as pitched", async () => {
    const { db, close } = await setup();
    // A deadline target for Denver while a pitch to Denver waits: the pre-filter leaves it out (nothing journaled).
    await journalPitches(db, snap([idea("a", "den", "kuz", 5)]), AFTERNOON, { owners }, undefined, undefined, policy);
    const target = { key: "deadline|kuz|den", teamId: "den", team: "DEN", give: ["Player kuz"], get: ["2028 1st"] } as never;
    const note = await journalPitches(db, snap([]), AFTERNOON, { owners }, undefined, { due: [{ player: "Player kuz", target }], players: new Set() }, policy);
    expect(note).toBe("trade agent: no pitch tonight; 1 team left out by the per-owner limits");
    expect((await deadlinePitches(db)).has("deadline|kuz|den")).toBe(false);
    // A journal row marked held (the backstop's wording) is read as not pitched by both.
    const [j] = await db.select().from(autopilotDecisions);
    await db.insert(autopilotDecisions).values({ ...j!, id: "held-1", outcome: "wait", facts: { ideaKey: "deadline|ach|min" }, result: `${PITCH_HELD} already pitched min today` });
    await db.insert(autopilotDecisions).values({ ...j!, id: "asked-1", outcome: "ask", facts: { ideaKey: "deadline|x|phx" }, result: "waiting for Kyle's Approve" });
    // ...and so is one that found no one to send to (Dec 23 2026: the Dec 21 Kuzma pitch to San Antonio).
    await db.insert(autopilotDecisions).values({ ...j!, id: "nodm-1", outcome: "ask", facts: { ideaKey: "deadline|kuz|sas" }, result: `${PITCH_NOT_SENT} no DM with San Antonio Spurs's owner on record` });
    expect([...(await deadlinePitches(db)).keys()]).toEqual(["deadline|x|phx"]);
    const recent = await recentPitchKeys(db, AFTERNOON);
    expect(recent.has("deadline|ach|min")).toBe(false);
    expect(recent.has("deadline|kuz|sas")).toBe(false);
    expect(recent.has("deadline|x|phx")).toBe(true);
    await close();
  });
});
