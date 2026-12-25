/**
 * The second tap (audit Dec 22 2026, U-09; Kyle's card Dec 24 2026, "Add a second tap"): an Approve of a move that cannot
 * be taken back (a message as Kyle, a bid, an offer, a drop) asks "Yes, send it" before it goes out, on the site and on
 * the alert link's page; a lineup stays one tap.
 */
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Db, history, leagues, recordIntent } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { signApproval } from "@fa/notify";

vi.stubGlobal("React", React);
const h = vi.hoisted(() => ({ db: undefined as unknown, redirects: [] as string[] }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    h.redirects.push(url);
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("@/lib/db", () => ({ db: () => h.db }));
const { DecisionButtons } = await import("../components/DecisionButtons");
const { decideMove } = await import("../app/actions");
const { SECOND_TAP_MISSING, decideFromSite } = await import("../lib/decide");
const { GET } = await import("../app/a/[token]/route");

const SECRET = "test-approval-secret";
let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await openMemoryDb());
  h.db = db;
  // Pitches and lineups on the ladder (an executor may run them), so each gets Approve.
  await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "auto", trade_propose: "approve", gleague_bid: "approve" } } });
});
afterAll(async () => close());
afterEach(() => vi.unstubAllEnvs());

let n = 0;
const waiting = async (type: "set_lineup" | "trade_propose" | "gleague_bid") =>
  (await recordIntent(db, { leagueId: "hawks", period: { season: 2027, date: "2026-12-24" }, type, payload: { n: ++n }, actor: "planner", explanation: { summary: `move ${n}` }, firstStep: { to: "awaiting_approval", actor: "notifier" } })).action.id;
const formOf = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};
async function run(entries: Record<string, string>): Promise<URL> {
  await expect(decideMove(formOf(entries))).rejects.toThrow("NEXT_REDIRECT");
  return new URL(h.redirects.at(-1)!, "https://site.example");
}
const statusOf = async (id: string) => (await history(db, id)).at(-1)!.toStatus;
const noWake = { wake: async () => ({ woken: [], failed: [] }) };

describe("the site's Approve on a move that cannot be taken back (audit U-09)", () => {
  it("opens \"Yes, send it\" first; a lineup's Approve stays one tap", () => {
    const twice = renderToStaticMarkup(React.createElement(DecisionButtons, { actionId: "a1", status: "awaiting_approval", type: "trade_propose", back: "/" }));
    expect(twice).toContain('<details class="second-tap"><summary class="btn go">Approve</summary>');
    expect(twice).toContain("This can&#x27;t be taken back once it goes out.");
    expect(twice).toMatch(/<div class="second-tap-ask">.*<button type="submit" value="approve" class="btn go" name="decision">Yes, send it<\/button><\/div><\/details>/);
    expect(twice).toContain('name="confirm" value="yes"');
    // Reject is one tap, outside the second step.
    expect(twice).toMatch(/<\/details><button type="submit" value="reject" class="btn" name="decision">Reject<\/button>/);
    for (const props of [{ type: "set_lineup" }, {}]) {
      const once = renderToStaticMarkup(React.createElement(DecisionButtons, { actionId: "a1", status: "awaiting_approval", back: "/", ...props }));
      expect(once).not.toContain("second-tap");
      expect(once).toContain('<button type="submit" value="approve" class="btn go" name="decision">Approve</button>');
    }
    // Done / Skip and Cancel are never asked twice.
    expect(renderToStaticMarkup(React.createElement(DecisionButtons, { actionId: "a1", status: "alerted", type: "trade_propose", back: "/" }))).not.toContain("second-tap");
    expect(renderToStaticMarkup(React.createElement(DecisionButtons, { actionId: "a1", status: "submitted", type: "gleague_bid", back: "/" }))).toContain(">Cancel</button>");
  });

  it("sends only with \"Yes, send it\": an Approve without it is refused and the move keeps waiting", async () => {
    const pitch = await waiting("trade_propose");
    const refused = await run({ id: pitch, decision: "approve", back: "/" });
    expect(Object.fromEntries(refused.searchParams)).toMatchObject({ flash: SECOND_TAP_MISSING, tone: "bad" });
    expect(await statusOf(pitch)).toBe("awaiting_approval");
    expect(await decideFromSite(db, { actionId: pitch, decision: "approve", confirmed: false }, noWake)).toEqual({ ok: false, text: SECOND_TAP_MISSING });
    const sent = await run({ id: pitch, decision: "approve", confirm: "yes", back: "/" });
    expect(sent.searchParams.get("tone")).toBe("good");
    expect(sent.searchParams.get("flash")).toMatch(/^Approved\./);
    expect(await statusOf(pitch)).toBe("submitted");
    // Reject needs no second tap; a lineup's Approve needs none either.
    const bid = await waiting("gleague_bid");
    expect((await decideFromSite(db, { actionId: bid, decision: "reject" }, noWake)).ok).toBe(true);
    expect(await statusOf(bid)).toBe("cancelled");
    const lineup = await waiting("set_lineup");
    expect((await decideFromSite(db, { actionId: lineup, decision: "approve" }, noWake)).text).toMatch(/^Approved\./);
    expect(await statusOf(lineup)).toBe("submitted");
  });
});

describe("the alert link's page (audit U-09)", () => {
  const page = async (actionId: string, decision: "approve" | "reject") => {
    const token = signApproval(SECRET, { actionId, decision, expiresAt: Date.now() + 3_600_000 });
    return (await GET(new Request(`https://site.test/a/${token}`), { params: Promise.resolve({ token }) })).text();
  };
  it("asks \"Yes, send it\" for an Approve of a move that cannot be taken back, and \"Yes\" for the rest", async () => {
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    const bid = await waiting("gleague_bid");
    const twice = await page(bid, "approve");
    expect(twice).toContain("<p>This can't be taken back once it goes out.</p>");
    expect(twice).toContain(">Yes, send it</button>");
    expect(await page(bid, "reject")).toContain(">Yes</button>");
    expect(await page(await waiting("set_lineup"), "approve")).toContain(">Yes</button>");
  });
});
