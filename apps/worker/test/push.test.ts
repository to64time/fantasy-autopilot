import { afterEach, describe, expect, it } from "vitest";
import { leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { env } from "../src/lib/env";
import { type OutboxPush, deliverOnce, pendingPushes, push } from "../src/lib/push";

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

describe("push: every job's push goes to ntfy and, when set up, Slack", () => {
  const saved = { token: process.env.SLACK_BOT_TOKEN, channel: process.env.SLACK_CHANNEL };
  afterEach(() => {
    for (const [k, v] of [["SLACK_BOT_TOKEN", saved.token], ["SLACK_CHANNEL", saved.channel]] as const) {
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
  it("a channel that fails is a warning, not a lost push", async () => {
    process.env.SLACK_BOT_TOKEN = "xoxb-1";
    process.env.SLACK_CHANNEL = "U1";
    const warnings: unknown[] = [];
    const fetchFn = (async (url: string) =>
      url.startsWith("https://slack.com") ? new Response('{"ok":true}') : new Response("quota", { status: 429 })) as typeof fetch;
    const out = await push({ ntfy: { topic: "t", title: "Graded 2026-w08", body: "…" } }, { fetch: fetchFn, warn: (_m, d) => void warnings.push(d) });
    expect(out.delivered).toEqual(["slack"]);
    expect(warnings).toEqual([{ failed: [{ channel: "ntfy", error: "ntfy 429: quota" }], delivered: ["slack"] }]);
  });
});
