import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifications as notificationsTable, exceptions, inboxNotices, leagues, recordIntent, transition, updateNotifyGroups } from "@fa/db";
import { type PushMessage, fromStored, storedMessage } from "@fa/notify";
import { openMemoryDb } from "@fa/db/testing";
import { env } from "../src/lib/env";
import { type OutboxPush, deliverOnce, pendingPushes, push, releaseHeld } from "../src/lib/push";

// Marking a held push sent fails this many times (a database hiccup); every other test uses the real one.
const markFailures = vi.hoisted(() => ({ left: 0 }));
vi.mock("@fa/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@fa/db")>();
  return {
    ...real,
    markNoticesSent: async (...args: Parameters<typeof real.markNoticesSent>) => {
      if (markFailures.left > 0) {
        markFailures.left--;
        throw new Error("statement timeout");
      }
      return real.markNoticesSent(...args);
    },
  };
});

describe("deliverOnce: a push that must reach Kyle once (audit BUG-059)", () => {
  it("keeps a push no channel took, sends it on the retry, and never sends a delivered one twice", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
    const sent: OutboxPush[] = [];
    let down = true;
    const send = async (m: OutboxPush) => {
      if (down) throw new Error("every push channel failed");
      sent.push(m);
    };
    const card = { title: "Graded 2026-w08", body: "Bench points left: 3.1", priority: 2 as const, tags: ["bar_chart"] };
    expect(await deliverOnce(db, { leagueId: "hypeseason", key: "scorecard|2026-w08", message: card }, send)).toEqual({ status: "failed", error: "every push channel failed" });
    // The retry finds it pending (the grading itself is skipped as done) and sends the kept text.
    const since = new Date(Date.now() - 86_400_000);
    expect(await pendingPushes(db, "hypeseason", { prefix: "scorecard|", since })).toEqual([{ key: "scorecard|2026-w08", message: card }]);
    down = false;
    expect((await deliverOnce(db, { leagueId: "hypeseason", key: "scorecard|2026-w08", message: card }, send)).status).toBe("sent");
    expect(sent).toEqual([card]);
    expect(await pendingPushes(db, "hypeseason", { prefix: "scorecard|", since })).toEqual([]);
    expect((await deliverOnce(db, { leagueId: "hypeseason", key: "scorecard|2026-w08", message: card }, send)).status).toBe("already");
    expect(sent).toHaveLength(1);
    // Another key is its own push.
    expect((await deliverOnce(db, { leagueId: "hypeseason", key: "trade-ideas|2026-w09", message: { title: "Trade ideas", body: "…" } }, send)).status).toBe("sent");
    expect(await pendingPushes(db, "hypeseason", { prefix: "trade-ideas|", since })).toEqual([]);
    await close();
  });
});

describe("push: every job's push goes to Slack when set up, and to ntfy only when it is on", () => {
  const saved = { token: process.env.SLACK_BOT_TOKEN, channel: process.env.SLACK_CHANNEL, ntfy: process.env.NTFY_ON };
  afterEach(() => {
    for (const [k, v] of [["SLACK_BOT_TOKEN", saved.token], ["SLACK_CHANNEL", saved.channel], ["NTFY_ON", saved.ntfy]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  it("Slack joins only when both its settings are set", () => {
    delete process.env.SLACK_BOT_TOKEN;
    process.env.SLACK_CHANNEL = "U1";
    expect(env.pushChannels().slack).toBeUndefined();
    process.env.SLACK_BOT_TOKEN = "xoxb-1";
    expect(env.pushChannels().slack).toEqual({ token: "xoxb-1", channel: "U1" });
  });
  it("leaves ntfy out unless NTFY_ON is set (Kyle, Nov 13 2026: its shared quota refused every push)", () => {
    delete process.env.NTFY_ON;
    expect(env.pushChannels().ntfyServer).toBeUndefined();
    process.env.NTFY_ON = "1";
    expect(env.pushChannels().ntfyServer).toBe(process.env.NTFY_SERVER ?? "https://ntfy.sh");
  });
  it("a channel that fails is a warning, not a lost push", async () => {
    process.env.NTFY_ON = "1";
    process.env.SLACK_BOT_TOKEN = "xoxb-1";
    process.env.SLACK_CHANNEL = "U1";
    const warnings: unknown[] = [];
    const slackTexts: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      if (!url.startsWith("https://slack.com")) return new Response("quota", { status: 429 });
      slackTexts.push(String(JSON.parse(String(init?.body ?? "{}")).text ?? ""));
      return new Response('{"ok":true}');
    }) as typeof fetch;
    const { db, close } = await openMemoryDb();
    const notice = { leagueId: null, group: "warning" as const, kind: "test" };
    const out = await push(db, notice, { ntfy: { topic: "t", title: "Graded 2026-w08", body: "…" } }, { fetch: fetchFn, warn: (_m, d) => void warnings.push(d), now: DAYTIME });
    expect(out.delivered).toEqual(["slack"]);
    expect(out.delivery).toBe("ring");
    expect(warnings[0]).toEqual({ failed: [{ channel: "ntfy", error: "ntfy 429: quota" }], delivered: ["slack"] });
    // The channel that started failing is said once, on the channel that works (audit BUG-084), and is on the to-do.
    expect(slackTexts).toHaveLength(2);
    expect(slackTexts[1]).toMatch(/^Pushes are failing on ntfy/);
    await push(db, notice, { ntfy: { topic: "t", title: "Graded 2026-w09", body: "…" } }, { fetch: fetchFn, now: DAYTIME });
    expect(slackTexts).toHaveLength(3);
    expect((await db.select().from(exceptions)).map((e) => [e.kind, e.status])).toEqual([["push-channel-failed", "open"]]);
    await close();
  });
});

// Thu Nov 5 2026: 2 PM and 11:30 PM Pacific, and 7 AM Friday.
const DAYTIME = new Date("2026-11-05T22:00:00Z");
const NIGHT = new Date("2026-11-06T07:30:00Z");
const SEVEN_AM = new Date("2026-11-06T15:00:00Z");

describe("push through the inbox (docs/NOTIFICATIONS-APP.md)", () => {
  // ntfy only (turned on for these tests), whatever this machine's environment holds.
  const saved = { token: process.env.SLACK_BOT_TOKEN, channel: process.env.SLACK_CHANNEL, ntfy: process.env.NTFY_ON };
  beforeEach(() => {
    delete process.env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_CHANNEL;
    process.env.NTFY_ON = "1";
  });
  afterEach(() => {
    for (const [k, v] of [["SLACK_BOT_TOKEN", saved.token], ["SLACK_CHANNEL", saved.channel], ["NTFY_ON", saved.ntfy]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  async function setup() {
    const h = await openMemoryDb();
    await h.db.insert(leagues).values([
      { id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" },
      { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" },
    ]);
    const calls: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push(`${url} ${String(init?.body ?? "").slice(0, 40)}`);
      return new Response('{"ok":true}');
    }) as typeof fetch;
    return { ...h, calls, fetchFn };
  }

  it("records every push without the ntfy topic; a group set to the inbox and the quiet hours send nothing", async () => {
    const { db, close, calls, fetchFn } = await setup();
    await updateNotifyGroups(db, "hawks", { intel: "inbox" });
    const m = (title: string) => ({ ntfy: { topic: "secret-topic", title, body: "b", priority: 4 as const } });
    expect((await push(db, { leagueId: "hypeseason", group: "outcome", kind: "saved", path: "/l/hypeseason/activity" }, m("Saved on Yahoo"), { fetch: fetchFn, now: DAYTIME })).delivery).toBe("ring");
    expect(calls).toHaveLength(1);
    expect((await push(db, { leagueId: "hawks", group: "intel", kind: "league-talk" }, m("League talk"), { fetch: fetchFn, now: DAYTIME })).delivery).toBe("inbox");
    expect((await push(db, { leagueId: "hypeseason", group: "warning", kind: "held" }, m("Held"), { fetch: fetchFn, now: NIGHT })).delivery).toBe("held");
    expect((await push(db, { leagueId: "hypeseason", group: "decision", kind: "lock-check-awaiting", dueBy: new Date("2026-11-06T13:00:00Z") }, m("Approve"), { fetch: fetchFn, now: NIGHT })).delivery).toBe("ring");
    expect(calls).toHaveLength(2);
    const rows = await inboxNotices(db);
    expect(rows).toHaveLength(4);
    // The stored message is read from the table: the inbox list leaves that column out (audit, Dec 1 2026).
    const stored = await db.select().from(notificationsTable);
    expect(JSON.stringify(stored.map((r) => r.message))).not.toContain("secret-topic");
    expect(rows.find((r) => r.kind === "saved")).toMatchObject({ path: "/l/hypeseason/activity", channels: ["ntfy"] });
    expect(rows.every((r) => !("message" in r))).toBe(true);
    expect(stored.find((r) => r.kind === "saved")).toMatchObject({ message: { ntfy: { title: "Saved on Yahoo", body: "b", priority: 4 } } });
    await close();
  });

  it("the test push rings whatever the switches and the hour", async () => {
    const { db, close, calls, fetchFn } = await setup();
    const out = await push(db, { leagueId: null, group: "report", kind: "push-test", alwaysRings: true }, { ntfy: { topic: "t", title: "Test", body: "b" } }, { fetch: fetchFn, now: NIGHT });
    expect(out.delivery).toBe("ring");
    expect(calls).toHaveLength(1);
    await close();
  });

  it("a stored message goes out again with the topic from the env, its buttons kept", () => {
    const m = { ntfy: { topic: "secret", title: "T", body: "B", actions: [{ label: "Approve", url: "https://x/a/1", kind: "http" as const }] }, slack: { text: "T", blocks: [{ type: "header" }] } };
    const stored = storedMessage(m);
    expect(stored).toEqual({ ntfy: { title: "T", body: "B", actions: m.ntfy.actions }, slack: m.slack });
    expect(fromStored({ message: stored, title: "T", body: "B" }, "secret")).toEqual(m);
    expect(fromStored({ message: null, title: "Only text", body: "b" }, "t")).toEqual({ ntfy: { topic: "t", title: "Only text", body: "b", priority: 3 } });
  });

  it("at 7 AM, sends what the quiet hours held: decisions on their own, more than three others for a league as one summary", async () => {
    const { db, close, fetchFn } = await setup();
    const m = (title: string) => ({ ntfy: { topic: "t", title, body: "b" } });
    for (const t of ["Talk 1", "Talk 2", "Talk 3", "Talk 4"]) await push(db, { leagueId: "hawks", group: "intel", kind: "league-talk" }, m(t), { fetch: fetchFn, now: NIGHT });
    await push(db, { leagueId: "hawks", group: "decision", kind: "hawks-lineup" }, m("Hawks lineup"), { fetch: fetchFn, now: NIGHT });
    await push(db, { leagueId: "hypeseason", group: "warning", kind: "held" }, m("Held"), { fetch: fetchFn, now: NIGHT });
    const sent: string[] = [];
    const send = async (msg: PushMessage) => {
      sent.push(`${msg.ntfy.topic}|${msg.ntfy.title}|${msg.ntfy.body}`);
      return { delivered: ["ntfy" as const], failed: [] };
    };
    expect(await releaseHeld(db, { now: new Date("2026-11-06T14:00:00Z"), topic: "env-topic", send })).toEqual({ sent: 0, failed: 0 });
    expect(await releaseHeld(db, { now: SEVEN_AM, topic: "env-topic", send })).toEqual({ sent: 6, failed: 0 });
    expect(sent.sort()).toEqual(["env-topic|Hawks lineup|b", "env-topic|Hawks: 4 alerts from overnight|• Talk 1\n• Talk 2\n• Talk 3\n• Talk 4\nEach is in the inbox.", "env-topic|Held|b"].sort());
    expect(await releaseHeld(db, { now: SEVEN_AM, topic: "env-topic", send })).toEqual({ sent: 0, failed: 0 });
    expect((await inboxNotices(db)).every((r) => r.sentAt)).toBe(true);
    await close();
  });

  it("two releases at the same moment send a held push once (audit BUG-101)", async () => {
    const { db, close, fetchFn } = await setup();
    await push(db, { leagueId: "hypeseason", group: "warning", kind: "held" }, { ntfy: { topic: "t", title: "Held", body: "b" } }, { fetch: fetchFn, now: NIGHT });
    let sends = 0;
    const send = async () => {
      sends++;
      await new Promise((r) => setTimeout(r, 10));
      return { delivered: ["ntfy" as const], failed: [] };
    };
    // The 7 AM run and the 15-minute sweep, both at 7:01.
    const at = new Date(SEVEN_AM.getTime() + 60_000);
    const both = await Promise.all([releaseHeld(db, { now: at, topic: "t", send }), releaseHeld(db, { now: at, topic: "t", send })]);
    expect(sends).toBe(1);
    expect(both.map((r) => r.sent).sort()).toEqual([0, 1]);
    const [row] = await inboxNotices(db);
    expect(row!.sentAt).toBeTruthy();
    await close();
  });

  it("a release that died after claiming loses nothing: the push is due again once the claim runs out", async () => {
    const { db, close, fetchFn } = await setup();
    await push(db, { leagueId: "hypeseason", group: "warning", kind: "held" }, { ntfy: { topic: "t", title: "Held", body: "b" } }, { fetch: fetchFn, now: NIGHT });
    const { claimHeldNotices, HELD_CLAIM_MS } = await import("@fa/db");
    expect(await claimHeldNotices(db, SEVEN_AM)).toHaveLength(1); // claimed, never sent
    const send = async () => ({ delivered: ["ntfy" as const], failed: [] });
    expect(await releaseHeld(db, { now: new Date(SEVEN_AM.getTime() + 60_000), topic: "t", send })).toEqual({ sent: 0, failed: 0 });
    expect(await releaseHeld(db, { now: new Date(SEVEN_AM.getTime() + HELD_CLAIM_MS), topic: "t", send })).toEqual({ sent: 1, failed: 0 });
    await close();
  });

  it("a held decision whose move was settled overnight does not ring at 7 AM (audit BUG-102)", async () => {
    const { db, close, fetchFn } = await setup();
    const m = (title: string) => ({ ntfy: { topic: "t", title, body: "b" } });
    const intent = (week: number) => recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week }, type: "set_lineup", payload: { week }, actor: "planner" });
    const settled = (await intent(10)).action;
    const open = (await intent(11)).action;
    for (const a of [settled, open]) await transition(db, { actionId: a.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    await push(db, { leagueId: "hypeseason", group: "decision", kind: "nfl-plan", actionId: settled.id }, m("Approve week 10"), { fetch: fetchFn, now: NIGHT });
    await push(db, { leagueId: "hypeseason", group: "decision", kind: "nfl-plan", actionId: open.id }, m("Approve week 11"), { fetch: fetchFn, now: NIGHT });
    // Kyle approved week 10 on the site at midnight.
    await transition(db, { actionId: settled.id, from: "awaiting_approval", to: "submitted", actor: "kyle:link" });
    const sent: string[] = [];
    const send = async (msg: PushMessage) => {
      sent.push(msg.ntfy.title);
      return { delivered: ["ntfy" as const], failed: [] };
    };
    expect(await releaseHeld(db, { now: SEVEN_AM, topic: "t", send })).toEqual({ sent: 1, failed: 0 });
    expect(sent).toEqual(["Approve week 11"]);
    // It stays in the inbox, and no later sweep rings it.
    expect((await inboxNotices(db)).find((r) => r.title === "Approve week 10")).toMatchObject({ delivery: "inbox", sentAt: null });
    expect(await releaseHeld(db, { now: new Date(SEVEN_AM.getTime() + 3_600_000), topic: "t", send })).toEqual({ sent: 0, failed: 0 });
    await close();
  });

  it("a held push that went out is never sent again because marking it failed (needs-confirmation 14)", async () => {
    const { db, close, fetchFn } = await setup();
    await push(db, { leagueId: "hypeseason", group: "warning", kind: "held" }, { ntfy: { topic: "t", title: "Held", body: "b" } }, { fetch: fetchFn, now: NIGHT });
    let sends = 0;
    const send = async () => {
      sends++;
      return { delivered: ["ntfy" as const], failed: [] };
    };
    // One failed mark: tried again at once, and it holds.
    markFailures.left = 1;
    expect(await releaseHeld(db, { now: SEVEN_AM, topic: "t", send })).toEqual({ sent: 1, failed: 0 });
    expect((await inboxNotices(db))[0]!.sentAt).toBeTruthy();
    expect(await releaseHeld(db, { now: new Date(SEVEN_AM.getTime() + 15 * 60_000), topic: "t", send })).toEqual({ sent: 0, failed: 0 });
    expect(sends).toBe(1);
    // No channel failed: nothing on the to-do about one.
    expect(await db.select().from(exceptions)).toEqual([]);
    // Two failed marks: the claim is kept (not handed back to the next sweep), and it is counted as sent.
    await push(db, { leagueId: "hypeseason", group: "warning", kind: "held" }, { ntfy: { topic: "t", title: "Held 2", body: "b" } }, { fetch: fetchFn, now: NIGHT });
    markFailures.left = 2;
    const warnings: string[] = [];
    const at = new Date(SEVEN_AM.getTime() + 20 * 60_000);
    expect(await releaseHeld(db, { now: at, topic: "t", send, warn: (m) => void warnings.push(m) })).toEqual({ sent: 1, failed: 0 });
    expect(warnings).toEqual([expect.stringMatching(/sent but not marked/)]);
    expect(await releaseHeld(db, { now: new Date(at.getTime() + 60_000), topic: "t", send })).toEqual({ sent: 0, failed: 0 });
    expect(sends).toBe(2);
    expect(await db.select().from(exceptions)).toEqual([]);
    await close();
  });

  it("a held push no channel took stays held for the next sweep", async () => {
    const { db, close, fetchFn } = await setup();
    await push(db, { leagueId: "hypeseason", group: "warning", kind: "held" }, { ntfy: { topic: "t", title: "Held", body: "b" } }, { fetch: fetchFn, now: NIGHT });
    const failing = async () => {
      throw new Error("ntfy 503");
    };
    expect(await releaseHeld(db, { now: SEVEN_AM, topic: "t", send: failing })).toEqual({ sent: 0, failed: 1 });
    const [row] = await inboxNotices(db);
    expect(row).toMatchObject({ sentAt: null, error: "ntfy 503" });
    expect(await releaseHeld(db, { now: SEVEN_AM, topic: "t", send: async () => ({ delivered: ["ntfy" as const], failed: [] }) })).toEqual({ sent: 1, failed: 0 });
    await close();
  });
});
