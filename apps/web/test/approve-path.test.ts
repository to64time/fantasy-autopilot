/**
 * The whole path of an Approve (Kyle, Oct 29 2026, after the Week 8 T-90's Approve never reached the ledger): the
 * alert's own Approve link, through the site's real `/a/<token>` route, into the ledger; the executor's save and
 * Yahoo's re-read; and the "Saved on Yahoo" push that tells Kyle it happened. An expired link says so and changes
 * nothing.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseScrape, rosterFromScrape, type ScrapeRow } from "@fa/connector-manual";
import { RecordedBrowser, executeSubmitted, moveSummaries, outcomePushes, teamPageUrl } from "@fa/connector-yahoo";
import { actions, history, leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { composeAlert } from "@fa/notify";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { renderTeamPage } from "../../../packages/connectors/yahoo/test/synthetic";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({ db: () => holder.db }));
const { POST } = await import("../app/a/[token]/route");

const root = new URL("../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const scrape = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
const team6 = scrape.filter((r) => r.team === 6);
const ref = { leagueId: "751011", team: 6 };
const url = teamPageUrl(ref, 6, 5);
const current = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: scrape, ruleset, index });
const brissett = current.players.find((p) => p.name === "Jacoby Brissett")!;
const caleb = current.players.find((p) => p.name === "Caleb Williams")!;
const swapped = current.lineup.map((a) => (a.playerId === brissett.id ? { ...a, slot: "BN" } : a.playerId === caleb.id ? { ...a, slot: "QB" } : a));
const withSlots = (rows: ScrapeRow[], changes: Record<string, string>) => rows.map((r) => (changes[r.yahooId] ? { ...r, slot: changes[r.yahooId]! } : r));
const summary = "Set lineup: Jacoby Brissett QB→BN, Caleb Williams BN→QB";
const SECRET = "test-approval-secret";

async function alerted() {
  const h = await openMemoryDb();
  holder.db = h.db;
  await h.db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { set_lineup: "recommend" } } });
  // As plan-and-alert leaves it: the planner's row, moved to awaiting_approval by the notifier, and its alert.
  const r = await recordIntent(h.db, { leagueId: "hypeseason", period: { season: 2026, week: 5 }, type: "set_lineup", payload: { lineup: swapped }, actor: "planner", explanation: { summary } });
  await transition(h.db, { actionId: r.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier", note: "T-90 CAR@GB" });
  const alert = (expiresAt: Date) => composeAlert({ title: "T-90 CAR@GB: 1 move", body: summary, actionId: r.action.id, mode: "approve", secondTap: false, approvalBaseUrl: "https://site.test", secret: SECRET, expiresAt, ntfyTopic: "t" });
  return { ...h, id: r.action.id, alert };
}
const tap = (link: string) => POST(new Request(link, { method: "POST" }), { params: Promise.resolve({ token: link.split("/a/")[1]! }) });

describe("an Approve, from the alert's button to the saved push", () => {
  beforeEach(() => vi.stubEnv("APPROVAL_SECRET", SECRET));
  afterEach(() => vi.unstubAllEnvs());

  it("the alert's Approve reaches the ledger, the executor saves and re-reads, and Kyle hears it was saved", async () => {
    const { db, close, id, alert } = await alerted();
    const a = alert(new Date(Date.now() + 3_600_000));
    // ntfy's button and Slack's carry the same signed link.
    const link = a.ntfy.actions!.find((x) => x.label === "Approve")!.url;
    expect(JSON.stringify(a.slack.blocks)).toContain(link);
    const res = await tap(link);
    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/^Recorded: approve for 1 move \(set_lineup now submitted\)/);
    expect((await history(db, id)).at(-1)).toMatchObject({ fromStatus: "awaiting_approval", toStatus: "submitted", actor: "kyle:link" });

    const browser = new RecordedBrowser({ [url]: renderTeamPage(team6, index) }, (_u, _b, pages) => {
      pages.set(url, renderTeamPage(withSlots(team6, { [brissett.yahooId!]: "BN", [caleb.yahooId!]: "QB" }), index));
    });
    const report = await executeSubmitted(db, browser, { leagueId: "hypeseason", ref, season: 2026, ruleset, index });
    expect(report.results).toEqual([{ actionId: id, type: "set_lineup", outcome: "confirmed", note: expect.stringMatching(/saved and re-read/) }]);
    expect(browser.posts).toHaveLength(1);
    expect((await db.select().from(actions))[0]!.status).toBe("confirmed");

    const pushes = outcomePushes(report.results, await moveSummaries(db, [id]), "PC");
    expect(pushes).toEqual([{ title: "Saved on Yahoo: lineup", body: `✓ ${summary}\nPC, checked on Yahoo's page after the save.`, priority: 3 }]);
    // A second tap changes nothing and says why.
    expect((await tap(link)).status).toBe(409);
    await close();
  });

  it("an expired link says so, and the move still waits for Approve on the site", async () => {
    const { db, close, id, alert } = await alerted();
    const link = alert(new Date(Date.now() - 60_000)).ntfy.actions!.find((x) => x.label === "Approve")!.url;
    const res = await tap(link);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("This link is expired: approve on the site's to-do instead.");
    expect((await db.select().from(actions))[0]!).toMatchObject({ id, status: "awaiting_approval" });
    await close();
  });
});
