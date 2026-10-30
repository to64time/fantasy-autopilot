import { describe, expect, it } from "vitest";
import { leagues, recordIntent } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { PushChannels, PushMessage } from "@fa/notify";
import { outcomeNotifier } from "../src/outcomes";

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
  const r = await recordIntent(h.db, { leagueId: "hypeseason", period: { season: 2026, week: 8 }, type: "set_lineup", payload: { n: 1 }, actor: "planner", explanation: { summary: "Set lineup: Caleb Williams BN→QB" } });
  return { ...h, id: r.action.id };
}

describe("the PC's saved / not-saved pushes", () => {
  it("a confirmed save goes to ntfy and the Slack DM with the move's own summary, once per move", async () => {
    const { db, close, id } = await setup();
    const sent: Array<{ channels: PushChannels; m: PushMessage }> = [];
    const notify = outcomeNotifier(db, { env: { NTFY_TOPIC: "t", SLACK_BOT_TOKEN: "xoxb-1", SLACK_CHANNEL: "U1" }, send: async (channels, m) => void sent.push({ channels, m }), error: () => undefined });
    const report = { considered: 1, results: [{ actionId: id, type: "set_lineup" as const, outcome: "confirmed" as const, note: "saved and re-read" }] };
    await notify(report);
    await notify(report); // the end-of-pass call: already told
    expect(sent).toHaveLength(1);
    expect(sent[0]!.channels).toEqual({ ntfyServer: "https://ntfy.sh", slack: { token: "xoxb-1", channel: "U1" } });
    expect(sent[0]!.m.ntfy).toMatchObject({ topic: "t", title: "Saved on Yahoo: lineup", body: "✓ Set lineup: Caleb Williams BN→QB\nPC, checked on Yahoo's page after the save." });
    await close();
  });
  it("without NTFY_TOPIC it says so once; a held move says nothing yet; a failing push is logged, never thrown", async () => {
    const { db, close, id } = await setup();
    const errors: string[] = [];
    const quiet = outcomeNotifier(db, { env: {}, send: async () => expect.unreachable(), error: (l) => void errors.push(l) });
    await quiet({ considered: 1, results: [{ actionId: id, type: "set_lineup", outcome: "held", note: "Yahoo would not show the page" }] });
    expect(errors).toEqual([]);
    await quiet({ considered: 1, results: [{ actionId: id, type: "set_lineup", outcome: "failed", note: "a wanted move touches a locked row" }] });
    expect(errors).toEqual([expect.stringMatching(/^NTFY_TOPIC is not set on this PC/)]);
    const failing = outcomeNotifier(db, { env: { NTFY_TOPIC: "t" }, send: async () => { throw new Error("ntfy 503"); }, error: (l) => void errors.push(l) });
    await failing({ considered: 1, results: [{ actionId: id, type: "set_lineup", outcome: "failed", note: "a wanted move touches a locked row" }] });
    expect(errors.at(-1)).toBe("push failed (PC: an approved move was not made): ntfy 503");
    await close();
  });
});
