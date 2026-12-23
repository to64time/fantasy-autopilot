/**
 * The approval links and Slack's buttons without a usable APPROVAL_SECRET (audit BUG-040), the GET page's escaping, and
 * Slack's ack-then-reply on `response_url` (audit BUG-038).
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actions, history, leagues, recordIntent, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { signApproval } from "@fa/notify";
import { NOT_RECORDED, slackApprover, slackInteract, slackResponseUrl } from "../lib/slack-interact";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({ db: () => holder.db }));
const { GET, POST } = await import("../app/a/[token]/route");

const SECRET = "test-approval-secret";
const SIGNING = "slack-signing-secret";
const RESPONSE_URL = "https://hooks.slack.com/actions/T1/123/abc";
const inHour = () => Date.now() + 3_600_000;
/** A token minted with an empty key, as anyone could while the site had no APPROVAL_SECRET. */
function emptyKeyToken(actionId: string, decision = "approve") {
  const body = Buffer.from(JSON.stringify({ a: actionId, d: decision, e: inHour() })).toString("base64url");
  return `${body}.${createHmac("sha256", "").update(body).digest("base64url")}`;
}

async function waiting() {
  const h = await openMemoryDb();
  holder.db = h.db;
  await h.db.insert(leagues).values({ id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", platformLeagueId: "751011", platformTeamId: "6", settings: { automation: { set_lineup: "recommend" } } });
  const r = await recordIntent(h.db, { leagueId: "hypeseason", period: { season: 2026, week: 9 }, type: "set_lineup", payload: { lineup: [] }, actor: "planner", explanation: { summary: "Set lineup" } });
  await transition(h.db, { actionId: r.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
  const status = async () => (await h.db.select().from(actions))[0]!.status;
  return { ...h, id: r.action.id, status };
}
const ctx = (token: string) => ({ params: Promise.resolve({ token }) });

// A session whose own environment sets SLACK_CHANNEL (a cloud chat's) would make every tap below "not the approver":
// each test starts without one, and the test of the approver sets its own.
beforeEach(() => vi.stubEnv("SLACK_CHANNEL", ""));
afterEach(() => vi.unstubAllEnvs());

describe("approval links without a usable APPROVAL_SECRET (audit BUG-040)", () => {
  for (const missing of ["", "   "]) {
    it(`GET and POST answer 500 and change nothing (${missing ? "blank" : "unset"} key)`, async () => {
      const { close, id, status } = await waiting();
      vi.stubEnv("APPROVAL_SECRET", missing);
      const forged = emptyKeyToken(id);
      const page = await GET(new Request("https://site.test/a/x"), ctx(forged));
      expect(page.status).toBe(500);
      const html = await page.text();
      expect(html).toMatch(/APPROVAL_SECRET is not set/);
      expect(html).not.toContain("<form");
      expect((await POST(new Request("https://site.test/a/x", { method: "POST" }), ctx(forged))).status).toBe(500);
      expect(await status()).toBe("awaiting_approval");
      await close();
    });
  }

  it("a real key refuses the empty-key forgery, and the page escapes what the token carries", async () => {
    const { close, id, status } = await waiting();
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    expect(await (await GET(new Request("https://site.test/a/x"), ctx(emptyKeyToken(id)))).text()).toContain("This link is not valid.");
    expect((await POST(new Request("https://site.test/a/x", { method: "POST" }), ctx(emptyKeyToken(id)))).status).toBe(400);
    expect(await status()).toBe("awaiting_approval");
    // Even a correctly signed token is never trusted to carry markup into the page.
    const evil = signApproval(SECRET, { actionId: `<img src=x onerror="alert(1)">'&`, decision: "approve", expiresAt: inHour() });
    const html = await (await GET(new Request("https://site.test/a/x"), ctx(evil))).text();
    expect(html).not.toContain("<img");
    // A move the ledger does not know is named as that, never by what the token carried, and has no Yes (audit R-19).
    expect(html).toContain("A move that no longer exists");
    expect(html).not.toContain("<form");
    const ok = await GET(new Request("https://site.test/a/x"), ctx(signApproval(SECRET, { actionId: id, decision: "approve", expiresAt: inHour() })));
    expect(ok.headers.get("content-type")).toBe("text/html; charset=utf-8");
    // The page says what the move is: its own summary, the line the alert carried (audit R-19).
    const okHtml = await ok.text();
    expect(okHtml).toContain("Record <b>approve</b> for this move?");
    expect(okHtml).toContain("<li>Set lineup</li>");
    // Never kept, never framed, no Referer (audit S-11).
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(ok.headers.get("referrer-policy")).toBe("no-referrer");
    expect(ok.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    await close();
  });

  it("a handled move shows no Yes, and a database error answers like Slack's path instead of a blank 500 (audit R-19)", async () => {
    const { db, close, id } = await waiting();
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    const token = signApproval(SECRET, { actionId: id, decision: "approve", expiresAt: inHour() });
    const first = await POST(new Request("https://site.test/a/x", { method: "POST" }), ctx(token));
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const after = await (await GET(new Request("https://site.test/a/x"), ctx(token))).text();
    expect(after).toContain("already handled");
    expect(after).toContain("<li>Set lineup</li>");
    expect(after).not.toContain("<form");
    await close();
    // The database is gone: the GET still shows the Yes without a list, the POST says it was not recorded.
    void db;
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const page = await GET(new Request("https://site.test/a/x"), ctx(token));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(`for move ${id}?`);
    const failed = await POST(new Request("https://site.test/a/x", { method: "POST" }), ctx(token));
    expect(failed.status).toBe(500);
    expect(await failed.text()).toBe("Not recorded: an error on the site. Try again, or decide on the site's to-do.");
    err.mockRestore();
  });
});

function slackRequest(token: string, opts: { responseUrl?: string | null; signing?: string; ts?: number; user?: string } = {}) {
  const payload = { type: "block_actions", actions: [{ value: `https://site.test/a/${token}` }], ...(opts.user ? { user: { id: opts.user } } : {}), ...(opts.responseUrl === null ? {} : { response_url: opts.responseUrl ?? RESPONSE_URL }) };
  const raw = `payload=${encodeURIComponent(JSON.stringify(payload))}`;
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
  const sig = `v0=${createHmac("sha256", opts.signing ?? SIGNING).update(`v0:${ts}:${raw}`).digest("hex")}`;
  return new Request("https://site.test/api/slack/interact", { method: "POST", body: raw, headers: { "x-slack-request-timestamp": ts, "x-slack-signature": sig, "content-type": "application/x-www-form-urlencoded" } });
}

function slackDeps(db: unknown) {
  const deferred: Array<() => Promise<void>> = [];
  const posts: Array<{ url: string; body: { replace_original: boolean; text: string } }> = [];
  const logs: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    posts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response("ok");
  }) as unknown as typeof fetch;
  const wakes: string[][] = [];
  return {
    deferred,
    posts,
    logs,
    wakes,
    runDeferred: async () => {
      while (deferred.length) await deferred.shift()!();
    },
    deps: { db: () => db as never, defer: (t: () => Promise<void>) => void deferred.push(t), fetch: fetchFn, wake: async (_d: unknown, ids: readonly string[]) => (wakes.push([...ids]), { woken: [...ids] }), log: (m: string) => void logs.push(m) },
  };
}

describe("Slack's buttons (audit BUG-038, BUG-040)", () => {
  it("acks at once with an empty 200, then records the decision and replies on response_url", async () => {
    const { db, close, id, status } = await waiting();
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING);
    const s = slackDeps(db);
    const res = await slackInteract(slackRequest(signApproval(SECRET, { actionId: id, decision: "approve", expiresAt: inHour() })), s.deps);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
    // The ack goes out before any of the work: nothing recorded yet.
    expect(await status()).toBe("awaiting_approval");
    expect(s.deferred).toHaveLength(1);
    await s.runDeferred();
    expect(await status()).toBe("submitted");
    expect((await history(db, id)).at(-1)).toMatchObject({ toStatus: "submitted", actor: "kyle:slack" });
    expect(s.wakes).toEqual([[id]]);
    expect(s.posts).toEqual([{ url: RESPONSE_URL, body: { replace_original: false, text: expect.stringMatching(/^Recorded approve for 1 move\. Saving it now/) } }]);
    // A second tap: acked, nothing changes, and Slack says so.
    const again = slackDeps(db);
    expect((await slackInteract(slackRequest(signApproval(SECRET, { actionId: id, decision: "approve", expiresAt: inHour() })), again.deps)).status).toBe(200);
    await again.runDeferred();
    expect(again.posts[0]!.body.text).toMatch(/^Already handled/);
    await close();
  });

  it("a failure to record says so in a fixed sentence; the error's own text goes to the log only (audit S-08)", async () => {
    const { db, close, id, status } = await waiting();
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING);
    const s = slackDeps(db);
    const broken = { ...s.deps, db: () => { throw new Error('connect ECONNREFUSED 10.0.0.1:6543 password authentication failed for user "postgres.secret"'); } };
    await slackInteract(slackRequest(signApproval(SECRET, { actionId: id, decision: "approve", expiresAt: inHour() })), broken as never);
    await s.runDeferred();
    expect(s.posts).toEqual([{ url: RESPONSE_URL, body: { replace_original: false, text: NOT_RECORDED } }]);
    expect(NOT_RECORDED).toBe("Not recorded: an error on the site. Try again, or decide on the site's to-do.");
    expect(s.logs.join("\n")).toContain("ECONNREFUSED");
    expect(await status()).toBe("awaiting_approval");
    await close();
  });

  it("checks Slack's signature first, and refuses without a usable APPROVAL_SECRET", async () => {
    const { db, close, id, status } = await waiting();
    const token = signApproval(SECRET, { actionId: id, decision: "approve", expiresAt: inHour() });
    vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING);
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    const bad = slackDeps(db);
    expect((await slackInteract(slackRequest(token, { signing: "not-slack" }), bad.deps)).status).toBe(401);
    expect((await slackInteract(slackRequest(token, { ts: Math.floor(Date.now() / 1000) - 600 }), bad.deps)).status).toBe(401);
    expect(bad.deferred).toHaveLength(0);
    for (const missing of ["", "   "]) {
      vi.stubEnv("APPROVAL_SECRET", missing);
      const s = slackDeps(db);
      const res = await slackInteract(slackRequest(emptyKeyToken(id)), s.deps);
      expect(res.status).toBe(500);
      expect(s.deferred).toHaveLength(0);
    }
    expect(await status()).toBe("awaiting_approval");
    await close();
  });

  it("with SLACK_CHANNEL a member id, takes a tap only from that member (audit #12)", async () => {
    const { db, close, id, status } = await waiting();
    vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING);
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    vi.stubEnv("SLACK_CHANNEL", "U0KYLE");
    const token = () => signApproval(SECRET, { actionId: id, decision: "approve", expiresAt: inHour() });
    for (const user of ["U0SOMEONE", undefined]) {
      const s = slackDeps(db);
      expect((await slackInteract(slackRequest(token(), { user }), s.deps)).status).toBe(200);
      await s.runDeferred();
      expect(s.posts[0]!.body.text).toMatch(/^Only the account these alerts go to/);
    }
    expect(await status()).toBe("awaiting_approval");
    const kyle = slackDeps(db);
    await slackInteract(slackRequest(token(), { user: "U0KYLE" }), kyle.deps);
    await kyle.runDeferred();
    expect(await status()).toBe("submitted");
    // A channel id (not a member) or nothing: every signed tap, as before.
    expect(slackApprover({ SLACK_CHANNEL: "C0PRIVATE" })).toBeUndefined();
    expect(slackApprover({})).toBeUndefined();
    expect(slackApprover({ SLACK_CHANNEL: " U0KYLE " })).toBe("U0KYLE");
    await close();
  });

  it("answers a forged or expired link on response_url and records nothing", async () => {
    const { db, close, id, status } = await waiting();
    vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING);
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    const s = slackDeps(db);
    expect((await slackInteract(slackRequest(emptyKeyToken(id)), s.deps)).status).toBe(200);
    expect((await slackInteract(slackRequest(signApproval(SECRET, { actionId: id, decision: "approve", expiresAt: Date.now() - 1000 })), s.deps)).status).toBe(200);
    await s.runDeferred();
    expect(s.posts.map((p) => p.body.text)).toEqual(["Link bad-signature.", "Link expired: approve on the site's to-do instead."]);
    expect(await status()).toBe("awaiting_approval");
    await close();
  });

  it("answers a signed payload that is not an object with a 400, and a button value that is not text as a bad link (audit BUG-202)", async () => {
    const { db, close, status } = await waiting();
    vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING);
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    const signed = (payload: string) => {
      const raw = `payload=${encodeURIComponent(payload)}`;
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = `v0=${createHmac("sha256", SIGNING).update(`v0:${ts}:${raw}`).digest("hex")}`;
      return new Request("https://site.test/api/slack/interact", { method: "POST", body: raw, headers: { "x-slack-request-timestamp": ts, "x-slack-signature": sig } });
    };
    const s = slackDeps(db);
    for (const p of ["null", "3", "\"x\"", "[]"]) expect((await slackInteract(signed(p), s.deps)).status, p).toBe(400);
    expect(s.deferred).toHaveLength(0);
    expect((await slackInteract(signed(JSON.stringify({ actions: [{ value: 42 }], response_url: RESPONSE_URL })), s.deps)).status).toBe(200);
    await s.runDeferred();
    expect(s.posts.map((p) => p.body.text)).toEqual([expect.stringMatching(/^Link /)]);
    expect(await status()).toBe("awaiting_approval");
    await close();
  });

  it("replies only on Slack's own webhook host; without one the decision is still recorded and logged", async () => {
    expect(slackResponseUrl(RESPONSE_URL)).toBe(RESPONSE_URL);
    for (const x of ["http://hooks.slack.com/actions/x", "https://evil.example/actions", "https://hooks.slack.com.evil.example/x", "not a url", undefined]) expect(slackResponseUrl(x)).toBeUndefined();
    const { db, close, id, status } = await waiting();
    vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING);
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    const s = slackDeps(db);
    await slackInteract(slackRequest(signApproval(SECRET, { actionId: id, decision: "reject", expiresAt: inHour() }), { responseUrl: "https://evil.example/hook" }), s.deps);
    await s.runDeferred();
    expect(await status()).toBe("cancelled");
    expect(s.posts).toEqual([]);
    expect(s.logs[0]).toMatch(/not Slack's host.*Recorded reject/);
    await close();
  });
});

describe("the link and Slack Approve check the ladder and the approval time, as the site does (audit BUG-198)", () => {
  /** A lineup alerted for Approve, then its type lowered to observe (off the ladder), and one whose approval ran out. */
  async function lowered() {
    const h = await waiting();
    await h.db.update(leagues).set({ settings: { automation: { set_lineup: "observe" } } });
    const late = await recordIntent(h.db, { leagueId: "hypeseason", period: { season: 2026, week: 9 }, type: "set_lineup", payload: { lineup: [1] }, actor: "planner", approvalExpiresAt: new Date(Date.now() - 60_000) });
    await transition(h.db, { actionId: late.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    const statusOf = async (id: string) => (await h.db.select().from(actions)).find((a) => a.id === id)!.status;
    return { ...h, late: late.action.id, statusOf };
  }

  it("the alert's link refuses an Approve the executor would fail, says why, and leaves the row waiting", async () => {
    const { db, close, id, late, statusOf } = await lowered();
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    const tap = async (actionId: string, decision: "approve" | "reject" = "approve") => POST(new Request("https://site.test/a/x", { method: "POST" }), ctx(signApproval(SECRET, { actionId, decision, expiresAt: inHour() })));
    const off = await tap(id);
    expect(off.status).toBe(409);
    expect(await off.text()).toMatch(/^Not approved: this kind of move is not on the ladder \(level observe\)/);
    expect(await statusOf(id)).toBe("awaiting_approval");
    await db.update(leagues).set({ settings: { automation: { set_lineup: "recommend" } } });
    const ranOut = await tap(late);
    expect(ranOut.status).toBe(409);
    expect(await ranOut.text()).toMatch(/^Not approved: the time to approve this move ran out/);
    expect(await statusOf(late)).toBe("awaiting_approval");
    // Reject (Skip) still works on it, and the in-time move is approved now that its type is back on the ladder.
    expect((await tap(late, "reject")).status).toBe(200);
    expect(await statusOf(late)).toBe("cancelled");
    expect((await tap(id)).status).toBe(200);
    expect(await statusOf(id)).toBe("submitted");
    await close();
  });

  it("Slack's Approve refuses it the same way and replies why", async () => {
    const { db, close, id, late, statusOf } = await lowered();
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING);
    const s = slackDeps(db);
    await slackInteract(slackRequest(signApproval(SECRET, { actionId: id, decision: "approve", expiresAt: inHour() })), s.deps);
    await s.runDeferred();
    expect(s.posts[0]!.body.text).toMatch(/^Not approved: this kind of move is not on the ladder \(level observe\)/);
    expect(await statusOf(id)).toBe("awaiting_approval");
    await db.update(leagues).set({ settings: { automation: { set_lineup: "recommend" } } });
    const t = slackDeps(db);
    await slackInteract(slackRequest(signApproval(SECRET, { actionId: late, decision: "approve", expiresAt: inHour() })), t.deps);
    await t.runDeferred();
    expect(t.posts[0]!.body.text).toMatch(/^Not approved: the time to approve this move ran out/);
    expect(await statusOf(late)).toBe("awaiting_approval");
    await close();
  });
});

describe("a Done from the alert's link or Slack (audit U-08)", () => {
  it("says the move's page on the site can undo it for 24 hours", async () => {
    const { db, close, id } = await waiting();
    vi.stubEnv("APPROVAL_SECRET", SECRET);
    vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING);
    // Done takes a by-hand card: both moves wait in `alerted`.
    await transition(db, { actionId: id, from: "awaiting_approval", to: "alerted", actor: "notifier" });
    const other = await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 9 }, type: "set_lineup", payload: { lineup: [2] }, actor: "planner", firstStep: { to: "alerted", actor: "notifier" } });
    const link = await POST(new Request("https://site.test/a/x", { method: "POST" }), ctx(signApproval(SECRET, { actionId: id, decision: "done", expiresAt: inHour() })));
    expect(link.status).toBe(200);
    expect(await link.text()).toMatch(/^Recorded: done for 1 move \(set_lineup now reported_done\)\. Tapped it by mistake\? You can undo it within 24 hours on the move's page on the site\.$/);
    const s = slackDeps(db);
    await slackInteract(slackRequest(signApproval(SECRET, { actionId: other.action.id, decision: "done", expiresAt: inHour() })), s.deps);
    await s.runDeferred();
    expect(s.posts[0]!.body.text).toBe("Recorded done for 1 move. Tapped it by mistake? You can undo it within 24 hours on the move's page on the site.");
    // The link's Done is Kyle's own tap, so the move's page offers Undo for it.
    expect((await history(db, id)).at(-1)).toMatchObject({ toStatus: "reported_done", actor: "kyle:link" });
    await close();
  });
});
