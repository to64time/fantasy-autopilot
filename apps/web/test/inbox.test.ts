/**
 * The inbox on the site (Kyle, Nov 5 2026; docs/NOTIFICATIONS-APP.md): its words, where a tap goes (`/n/<id>`, read
 * first, only to a page on this site), Settings → Notifications, and Mark all read.
 */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_RING, deliverNotice, inboxNotices, leagues, noticeGroups } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { eq } from "drizzle-orm";
import { deliveryText, groupLabel, moveStateText, noticeHref, noticeTarget } from "../lib/inbox";
import { parseNotifyForm } from "../lib/notify-form";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({ db: () => holder.db }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
const { GET } = await import("../app/n/[id]/route");
const { saveNotifications } = await import("../app/l/[league]/settings/actions");
const { markInboxRead } = await import("../app/actions");

const DAYTIME = new Date("2026-11-05T22:00:00Z");
const sent = async () => ({ delivered: ["ntfy", "slack"], failed: [] });

async function setup() {
  const h = await openMemoryDb();
  holder.db = h.db;
  await h.db.insert(leagues).values([
    { id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo", registry: { mode: "recommend", myTeam: 6, rulesetPath: "x", teamNames: {} } as never },
    { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" },
  ]);
  return h;
}

/** A server action's redirect, as `/api/act` reads it. */
async function redirectOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (e) {
    const digest = (e as { digest?: string }).digest ?? "";
    if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2]!;
    throw e;
  }
  throw new Error("no redirect");
}

describe("the inbox's words", () => {
  it("say each group, how a push went out and the move's state", () => {
    expect(groupLabel("intel")).toBe("League intel");
    expect(groupLabel("odd")).toBe("odd");
    expect(deliveryText({ delivery: "inbox", sentAt: null, heldUntil: null, channels: [], error: null })).toBe("Inbox only");
    expect(deliveryText({ delivery: "ring", sentAt: DAYTIME, heldUntil: null, channels: ["ntfy", "slack"], error: null })).toBe("Rang (ntfy + slack)");
    // A held push says when it actually rang, not a fixed "7 AM" (a release can run later; audit section 5, item 14).
    expect(deliveryText({ delivery: "held", sentAt: DAYTIME, heldUntil: DAYTIME, channels: ["slack"], error: null }, new Date("2026-11-06T01:00:00Z"))).toBe("Rang after quiet hours, Thu 2:00 PM (slack)");
    expect(deliveryText({ delivery: "held", sentAt: new Date("2026-11-06T17:20:00Z"), heldUntil: new Date("2026-11-06T15:00:00Z"), channels: ["slack"], error: null }, new Date("2026-11-06T18:00:00Z"))).toBe("Rang after quiet hours, Fri 9:20 AM (slack)");
    expect(deliveryText({ delivery: "held", sentAt: null, heldUntil: new Date("2026-11-06T15:00:00Z"), channels: [], error: null }, new Date("2026-11-06T07:30:00Z"))).toMatch(/^Quiet hours: rings /);
    expect(deliveryText({ delivery: "ring", sentAt: null, heldUntil: null, channels: [], error: "ntfy: 429" })).toBe("Not delivered: ntfy: 429");
    // A channel that failed while another rang is said (audit BUG-084: "Rang (slack)" hid a week of ntfy 429s).
    expect(deliveryText({ delivery: "ring", sentAt: DAYTIME, heldUntil: null, channels: ["slack"], error: "ntfy: 429" })).toBe("Rang (slack); failed on ntfy: 429");
    expect(moveStateText("awaiting_approval")).toBe("The move: waiting for your Approve.");
  });

  it("send a tap to the push's own page on this site, else its row in its league's inbox", () => {
    expect(noticeHref("a b")).toBe("/n/a%20b");
    expect(noticeTarget({ id: "1", path: "/l/hawks/brainstorm", leagueId: "hawks" })).toBe("/l/hawks/brainstorm");
    expect(noticeTarget({ id: "1", path: "/l/hawks/league#talk", leagueId: "hawks" })).toBe("/l/hawks/league#talk");
    expect(noticeTarget({ id: "2", path: null, leagueId: "hawks" })).toBe("/inbox/hawks#n-2");
    expect(noticeTarget({ id: "3", path: null, leagueId: null })).toBe("/inbox#n-3");
    // Never another site, whatever the row says.
    expect(noticeTarget({ id: "4", path: "https://evil.example/x", leagueId: "hawks" })).toBe("/inbox/hawks#n-4");
    expect(noticeTarget({ id: "5", path: "//evil.example", leagueId: null })).toBe("/inbox#n-5");
  });

  it("read Settings' switches: only the groups that changed, known values only", () => {
    const f = new FormData();
    f.set("notify-report", "ring");
    f.set("notify-intel", "ring"); // unchanged
    f.set("notify-outcome", "loud");
    expect(parseNotifyForm(f, DEFAULT_RING)).toEqual({ report: "ring" });
  });
});

describe("/n/<id>", () => {
  it("marks the row read and opens its page; an unknown id goes to the inbox", async () => {
    const { db, close } = await setup();
    const out = await deliverNotice(db, { leagueId: "hawks", group: "intel", kind: "trade-digest", title: "Trade ideas", body: "b", path: "/l/hawks/brainstorm" }, {}, sent, { now: DAYTIME });
    // The route checks the session itself (audit H-06): without the cookie it reads nothing and marks nothing read.
    vi.stubEnv("SITE_SECRET", "test-site-secret");
    const signedOut = await GET(new NextRequest(`https://fa.example.com/n/${out.id}`), { params: Promise.resolve({ id: out.id! }) });
    expect(signedOut.status).toBe(307);
    expect(signedOut.headers.get("location")).toBe(`https://fa.example.com/login?next=${encodeURIComponent(`/n/${out.id}`)}`);
    expect((await inboxNotices(db))[0]?.readAt).toBeNull();
    const cookie = `fa_session=${createHmac("sha256", "test-site-secret").update("session-v1").digest("hex")}`;
    const res = await GET(new NextRequest(`https://fa.example.com/n/${out.id}`, { headers: { cookie } }), { params: Promise.resolve({ id: out.id! }) });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://fa.example.com/l/hawks/brainstorm");
    expect((await inboxNotices(db))[0]?.readAt).toBeInstanceOf(Date);
    const none = await GET(new NextRequest("https://fa.example.com/n/nope", { headers: { cookie } }), { params: Promise.resolve({ id: "nope" }) });
    expect(none.headers.get("location")).toBe("https://fa.example.com/inbox");
    vi.unstubAllEnvs();
    await close();
  });
});

describe("Settings → Notifications and Mark all read", () => {
  it("saves a league's switches and says so; nothing changed says that", async () => {
    const { db, close } = await setup();
    const f = new FormData();
    f.set("league", "hypeseason");
    f.set("notify-report", "ring");
    f.set("notify-intel", "inbox");
    expect(await redirectOf(() => saveNotifications(f))).toBe("/l/hypeseason/settings?saved=notify");
    const [row] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, "hypeseason"));
    expect(noticeGroups(row?.settings)).toEqual({ ...DEFAULT_RING, report: "ring", intel: "inbox" });
    expect(await redirectOf(() => saveNotifications(f))).toBe("/l/hypeseason/settings?saved=none");
    await close();
  });

  it("marks one league's rows read, or every row", async () => {
    const { db, close } = await setup();
    for (const leagueId of ["hawks", "hypeseason"]) await deliverNotice(db, { leagueId, group: "outcome", kind: "k", title: "t", body: "b" }, {}, sent, { now: DAYTIME });
    const f = new FormData();
    f.set("league", "hawks");
    f.set("back", "/inbox/hawks");
    expect(decodeURIComponent(await redirectOf(() => markInboxRead(f)))).toMatch(/^\/inbox\/hawks\?flash=Marked\+1\+read\./);
    expect((await inboxNotices(db)).filter((r) => !r.readAt).map((r) => r.leagueId)).toEqual(["hypeseason"]);
    const all = new FormData();
    all.set("back", "/inbox");
    expect(decodeURIComponent(await redirectOf(() => markInboxRead(all)))).toMatch(/Marked\+1\+read/);
    expect(decodeURIComponent(await redirectOf(() => markInboxRead(all)))).toMatch(/Nothing\+was\+unread/);
    await close();
  });
});
