import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScrape, rosterFromScrape } from "@fa/connector-manual";
import { type PassContext, RecordedBrowser, runPass, teamPageUrl } from "@fa/connector-yahoo";
import { actions, leagues, notifications, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { PushChannels, PushMessage } from "@fa/notify";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { renderTeamPage } from "../../../packages/connectors/yahoo/test/synthetic";
import { outcomeNotifier, passWithPushes } from "../src/outcomes";

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" });
  const r = await recordIntent(h.db, { leagueId: "hypeseason", period: { season: 2026, week: 8 }, type: "set_lineup", payload: { n: 1 }, actor: "planner", explanation: { summary: "Set lineup: Caleb Williams BN→QB" } });
  return { ...h, id: r.action.id };
}

// 2 PM Pacific: outside the quiet hours, so every push rings whenever the tests run.
const DAYTIME = new Date("2026-11-05T22:00:00Z");

describe("the PC's saved / not-saved pushes", () => {
  it("a confirmed save goes to the Slack DM with the move's own summary, once per move; ntfy only when turned back on", async () => {
    const { db, close, id } = await setup();
    const sent: Array<{ channels: PushChannels; m: PushMessage }> = [];
    const notify = outcomeNotifier(db, { leagueId: "hypeseason", now: () => DAYTIME, env: { NTFY_TOPIC: "t", SLACK_BOT_TOKEN: "xoxb-1", SLACK_CHANNEL: "U1" }, send: async (channels, m) => void sent.push({ channels, m }), error: () => undefined });
    const report = { considered: 1, results: [{ actionId: id, type: "set_lineup" as const, outcome: "confirmed" as const, note: "saved and re-read" }] };
    await notify(report);
    await notify(report); // the end-of-pass call: already told
    expect(sent).toHaveLength(1);
    expect(sent[0]!.channels).toEqual({ slack: { token: "xoxb-1", channel: "U1" } });
    expect(sent[0]!.m.ntfy).toMatchObject({ topic: "t", title: "Saved on Yahoo: lineup", body: "✓ Set lineup: Caleb Williams BN→QB\nPC, checked on Yahoo's page after the save." });
    // NTFY_ON brings ntfy back beside Slack (off since Nov 13 2026).
    const both = outcomeNotifier(db, { leagueId: "hypeseason", now: () => DAYTIME, env: { NTFY_ON: "1", NTFY_TOPIC: "t", SLACK_BOT_TOKEN: "xoxb-1", SLACK_CHANNEL: "U1" }, send: async (channels, m) => void sent.push({ channels, m }), error: () => undefined });
    await both({ considered: 1, results: [{ actionId: "other", type: "set_lineup" as const, outcome: "confirmed" as const, note: "saved and re-read" }] });
    expect(sent[1]!.channels).toEqual({ ntfyServer: "https://ntfy.sh", slack: { token: "xoxb-1", channel: "U1" } });
    await close();
  });
  it("without a channel it says so once; a held move says nothing yet; a failing push is logged, never thrown", async () => {
    const { db, close, id } = await setup();
    const errors: string[] = [];
    const quiet = outcomeNotifier(db, { leagueId: "hypeseason", now: () => DAYTIME, env: {}, send: async () => expect.unreachable(), error: (l) => void errors.push(l) });
    await quiet({ considered: 1, results: [{ actionId: id, type: "set_lineup", outcome: "held", note: "Yahoo would not show the page" }] });
    expect(errors).toEqual([]);
    await quiet({ considered: 1, results: [{ actionId: id, type: "set_lineup", outcome: "failed", note: "a wanted move touches a locked row" }] });
    expect(errors).toEqual([expect.stringMatching(/^No push channel on this PC/)]);
    // Nothing rings, but the outcome is in the inbox, as the line says (audit BUG-108).
    expect((await db.select().from(notifications)).map((n) => [n.kind, n.title])).toEqual([["yahoo-outcome", "PC: an approved move was not made"]]);
    // ntfy alone is no channel any more (NTFY_TOPIC without NTFY_ON).
    const ntfyOnly = outcomeNotifier(db, { leagueId: "hypeseason", now: () => DAYTIME, env: { NTFY_TOPIC: "t" }, send: async () => expect.unreachable(), error: (l) => void errors.push(l) });
    await ntfyOnly({ considered: 1, results: [{ actionId: id, type: "set_lineup", outcome: "failed", note: "a wanted move touches a locked row" }] });
    expect(errors.at(-1)).toMatch(/^No push channel on this PC/);
    const failing = outcomeNotifier(db, { leagueId: "hypeseason", now: () => DAYTIME, env: { SLACK_BOT_TOKEN: "xoxb-1", SLACK_CHANNEL: "U1" }, send: async () => { throw new Error("slack: not_authed"); }, error: (l) => void errors.push(l) });
    await failing({ considered: 1, results: [{ actionId: id, type: "set_lineup", outcome: "failed", note: "a wanted move touches a locked row" }] });
    expect(errors.at(-1)).toBe("push failed (PC: an approved move was not made): slack: not_authed");
    await close();
  });
});

describe("the PC pass's pushes however it ends (audit BUG-013)", () => {
  const root = new URL("../../../", import.meta.url).pathname;
  const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
  const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
  const scrape = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
  const team6 = scrape.filter((r) => r.team === 6);
  const current = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: scrape, ruleset, index });
  const brissett = current.players.find((p) => p.name === "Jacoby Brissett")!;
  const caleb = current.players.find((p) => p.name === "Caleb Williams")!;
  const bench = current.players.find((p) => p.slot === "BN" && p.position === "WR")!;
  const swapped = current.lineup.map((a) => (a.playerId === brissett.id ? { ...a, slot: "BN" } : a.playerId === caleb.id ? { ...a, slot: "QB" } : a));
  const ref = { leagueId: "751011", team: 6 };
  const url = teamPageUrl(ref, 6, 5);
  const period = { season: 2026, week: 5 };

  it("a save followed by a sign-in page on the next move is still told 'Saved on Yahoo'", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo", settings: { automation: { set_lineup: "recommend", add_drop: "recommend" } } });
    const lineup = await recordIntent(db, { leagueId: "hypeseason", period, type: "set_lineup", payload: { lineup: swapped }, actor: "planner", explanation: { summary: "Set lineup: Caleb Williams BN→QB" } });
    await transition(db, { actionId: lineup.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });
    const pickup = await recordIntent(db, { leagueId: "hypeseason", period, type: "add_drop", payload: { add: "00-0000001", drop: bench.id, position: "WR" }, actor: "planner" });
    await transition(db, { actionId: pickup.action.id, from: "proposed", to: "submitted", actor: "kyle:link" });

    // The lineup saves and its re-read confirms it; then Yahoo shows its sign-in page to the pickup's first page load.
    const saves = new RecordedBrowser({ [url]: renderTeamPage(team6, index) }, (_u, _b, pages) => {
      pages.set(url, renderTeamPage(team6.map((r) => (r.yahooId === brissett.yahooId ? { ...r, slot: "BN" } : r.yahooId === caleb.yahooId ? { ...r, slot: "QB" } : r)), index));
    });
    let readsAfterSave = 0;
    const browser: PassContext["browser"] = {
      get: async (u) => (saves.posts.length && readsAfterSave++ >= 1 ? { html: renderTeamPage([], index, { login: true }), finalUrl: u, status: 200, fetchedAt: new Date() } : saves.get(u)),
      post: (u, b) => saves.post(u, b),
    };
    const sent: PushMessage[] = [];
    const notify = outcomeNotifier(db, { leagueId: "hypeseason", now: () => DAYTIME, env: { NTFY_TOPIC: "t", SLACK_BOT_TOKEN: "xoxb-1", SLACK_CHANNEL: "U1" }, send: async (_c, m) => void sent.push(m), error: () => undefined });
    const ctx: PassContext = { db, browser, leagueId: "hypeseason", ref, season: 2026, ruleset, index, teams: [6], holder: "pc:host:1", log: () => undefined, error: () => undefined };
    const r = await passWithPushes(notify, (report, onMovesDone) => runPass(ctx, { week: 5, report, onMovesDone }), () => undefined);

    // The pass stopped on the sign-in page (runPass never reached its own onMovesDone), yet the save was told, once.
    expect(r).toMatchObject({ outcome: "login-required" });
    expect(saves.posts).toHaveLength(1);
    const rows = await db.select().from(actions);
    expect(rows.find((a) => a.id === lineup.action.id)!.status).toBe("confirmed");
    expect(rows.find((a) => a.id === pickup.action.id)!.status).toBe("submitted");
    expect(sent.map((m) => m.ntfy?.title)).toEqual(["Saved on Yahoo: lineup"]);
    await close();
  });

  it("a push that throws at the end never hides the pass's own result or error", async () => {
    const errors: string[] = [];
    const failing = async () => {
      throw new Error("database gone");
    };
    expect(await passWithPushes(failing, async () => "done", (l) => void errors.push(l))).toBe("done");
    await expect(passWithPushes(failing, async () => { throw new Error("pass blew up"); }, (l) => void errors.push(l))).rejects.toThrow("pass blew up");
    expect(errors).toEqual(["outcome pushes failed: database gone", "outcome pushes failed: database gone"]);
  });
});
