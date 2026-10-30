import { afterEach, describe, expect, it } from "vitest";
import { env } from "../src/lib/env";
import { push } from "../src/lib/push";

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
