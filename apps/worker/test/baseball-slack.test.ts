/**
 * The baseball league's Slack in the worker on an in-memory database and recorded answers (Kyle, Dec 9 2026): the first
 * read backfills and sends one summary, a later read pushes each new post worth a look once, a quiet read pushes nothing,
 * the Hawks' token or another workspace's is refused before anything is stored, and a refused token is one non-blocking
 * exception and one push, closed by the next good read. Nothing here ever touches the Hawks' rows.
 */
import { describe, expect, it } from "vitest";
import { RecordedSlack, SlackAuthError, type SlackMessage } from "@fa/connector-slack";
import { exceptions, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { BaseballPush } from "@fa/planner/mlb-league-slack";
import { saveSnapshot } from "@fa/ingest";
import { and, eq, isNull } from "drizzle-orm";
import {
  BASEBALL_SLACK_DIGEST_KIND,
  BASEBALL_SLACK_EXCEPTION,
  BASEBALL_SLACK_MESSAGES_KIND,
  BASEBALL_SLACK_WINDOW_KIND,
  type BaseballMessagesSnapshot,
  type BaseballWindowSnapshot,
  MissingBaseballTokenError,
  WrongWorkspaceError,
  baseballSlackConfig,
  baseballSlackFailed,
  readBaseballSlack,
} from "../src/lib/baseball-slack";

const identity = { userId: "UKYLE", teamId: "TAAA", team: "AAA", url: "https://aaa.slack.com/" };
const config = { workspace: "TAAA", notWorkspaces: ["THAWKS"], commissioners: [], myTeam: ["Gwinnett"], notOwners: [] };
const users = [
  { id: "UJUSTIN", handle: "justin", displayName: "Memphis Redbirds (Justin)", isBot: false, deleted: false, isOwner: true },
  { id: "UKYLE", handle: "kyle", displayName: "Kyle", isBot: false, deleted: false },
  { id: "UNATE", handle: "nate", displayName: "WooSox (Nathan)", isBot: false, deleted: false },
];
const conversations = [
  { id: "CGEN", name: "general", kind: "channel" as const },
  { id: "CANN", name: "league-announcements", kind: "channel" as const },
  { id: "DJUSTIN", kind: "dm" as const, userId: "UJUSTIN" },
];
const msg = (channelId: string, userId: string, at: string, text: string): SlackMessage => {
  const ts = `${Date.parse(at) / 1000}.000100`;
  return { id: `${channelId}:${ts}`, channelId, userId, ts, at, text };
};
const old = [
  msg("CANN", "UJUSTIN", "2026-11-04T21:29:00Z", "<!channel> Still looking to fill the vacancies in this league. once I do, you can expect the offseason to begin (draft also)."),
  msg("CGEN", "UJUSTIN", "2026-11-21T03:16:00Z", "Just need to fill Gwinnett."),
  msg("CGEN", "UJUSTIN", "2026-12-08T20:27:00Z", "New site completely"),
];
const pins = { CANN: [msg("CANN", "UJUSTIN", "2025-10-17T14:57:00Z", "The 2025 FYPD is now live: <https://docs.google.com/spreadsheets/d/FYPD/edit>")] };

async function setup() {
  const h = await openMemoryDb();
  const pushes: BaseballPush[] = [];
  return { ...h, pushes, notify: async (p: BaseballPush) => void pushes.push(p) };
}
const rows = async (db: Awaited<ReturnType<typeof openMemoryDb>>["db"], kind: string) => db.select({ payload: snapshots.payload, leagueId: snapshots.leagueId }).from(snapshots).where(eq(snapshots.kind, kind));

describe("the baseball Slack read", () => {
  it("backfills with one summary push, then pushes each new post worth a look once", async () => {
    const { db, close, pushes, notify } = await setup();
    const slack1 = new RecordedSlack({ messages: old, conversations, users, identity, pins });
    const r1 = await readBaseballSlack(db, { now: new Date("2026-12-09T21:00:00Z"), client: slack1, notify, config });
    expect(slack1.searches).toEqual(["2026-09-10"]); // 90 days back, Pacific
    expect(r1.backfill).toBe(true);
    expect(r1.fresh).toBe(3);
    expect(r1.pushed).toEqual([]);
    expect(pushes.map((p) => p.title)).toEqual(["Baseball Slack: first read done"]);
    expect(pushes[0]!.body).toContain("AAA: 3 messages since 2026-09-10");
    expect(pushes[0]!.body).toContain("Pinned:");
    const stored = await rows(db, BASEBALL_SLACK_MESSAGES_KIND);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.leagueId).toBeNull();
    expect(stored[0]!.payload as BaseballMessagesSnapshot).toMatchObject({ since: "2026-09-10", count: 3, backfill: true, identity });
    expect((stored[0]!.payload as BaseballMessagesSnapshot).pins).toHaveLength(1);
    expect(await rows(db, BASEBALL_SLACK_DIGEST_KIND)).toHaveLength(1);

    // An hour later: the commissioner's DM and a post naming Gwinnett are new.
    const fresh = [
      msg("DJUSTIN", "UJUSTIN", "2026-12-09T21:30:00Z", "Welcome! Fees are $150, pay by Dec 20. Gwinnett is yours once paid."),
      msg("CGEN", "UNATE", "2026-12-09T21:40:00Z", "Who's the new Gwinnett guy?"),
      msg("CGEN", "UNATE", "2026-12-09T21:41:00Z", "lol"),
    ];
    const slack2 = new RecordedSlack({ messages: [...old, ...fresh], conversations, users, identity, pins });
    const r2 = await readBaseballSlack(db, { now: new Date("2026-12-09T22:00:00Z"), client: slack2, notify, config });
    expect(slack2.searches).toEqual(["2026-12-06"]); // two days before the newest message seen
    expect(r2.fresh).toBe(3);
    expect(r2.pushed).toEqual([fresh[0]!.id, fresh[1]!.id]);
    expect(pushes.slice(1).map((p) => p.title)).toEqual(["Baseball: DM (Memphis Redbirds (Justin))", "Baseball: About you (WooSox (Nathan) in #general)"]);
    expect(r2.note).toMatch(/3 new; .* 2 pushed$/);
    // Same day: the pins are not read again.
    expect((await rows(db, BASEBALL_SLACK_MESSAGES_KIND)).filter((r) => (r.payload as BaseballMessagesSnapshot).pins)).toHaveLength(1);

    // A quiet hour: nothing new, nothing pushed again.
    const r3 = await readBaseballSlack(db, { now: new Date("2026-12-09T23:00:00Z"), client: slack2, notify, config });
    expect(r3.fresh).toBe(0);
    expect(r3.pushed).toEqual([]);
    expect(pushes).toHaveLength(3);

    // The commissioner edits his DM (same ts, new words): stored again, pushed once more as edited (audit BUG-015).
    const edited = { ...fresh[0]!, text: "Welcome! Fees are $175, pay by Dec 22. Gwinnett is yours once paid." };
    const slack3 = new RecordedSlack({ messages: [...old, edited, fresh[1]!, fresh[2]!], conversations, users, identity, pins });
    const r4 = await readBaseballSlack(db, { now: new Date("2026-12-09T23:30:00Z"), client: slack3, notify, config });
    expect(r4.fresh).toBe(0);
    expect(r4.pushed).toEqual([fresh[0]!.id]);
    expect(pushes[3]!.title).toBe("Edited: Baseball: DM (Memphis Redbirds (Justin))");
    expect(pushes[3]!.body).toContain("$175");
    expect(r4.digest!.posts.filter((p) => p.id === fresh[0]!.id).map((p) => p.text)).toEqual([edited.text]);
    const r5 = await readBaseballSlack(db, { now: new Date("2026-12-10T00:00:00Z"), client: slack3, notify, config });
    expect(r5.pushed).toEqual([]);
    expect(pushes).toHaveLength(4);
    await close();
  });

  it("a quiet hour reads one rolling copy, not the archive; a copy behind the archive is rebuilt from it (audit P-04)", async () => {
    const queries: string[] = [];
    const h = await openMemoryDb({ onQuery: (q) => void queries.push(q) });
    const db = h.db;
    const notify = async () => undefined;
    const archiveReads = () => queries.filter((q) => /-> 'messages'/.test(q)).length;
    const windows = async () => (await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(eq(snapshots.kind, BASEBALL_SLACK_WINDOW_KIND))).sort((a, b) => a.fetchedAt.getTime() - b.fetchedAt.getTime()).map((r) => r.payload as BaseballWindowSnapshot);
    const slack = new RecordedSlack({ messages: old, conversations, users, identity, pins });

    // The first read: nothing stored yet, so the archive is asked (and is empty); the copy is written with the batch.
    const r1 = await readBaseballSlack(db, { now: new Date("2026-12-09T21:00:00Z"), client: slack, notify, config });
    expect(archiveReads()).toBe(1);
    let w = await windows();
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ through: "2026-12-09T21:00:00.000Z" });
    expect(w[0]!.batches.map((b) => [b.fetchedAt, b.messages.length, b.pins.length])).toEqual([["2026-12-09T21:00:00.000Z", 3, 1]]);

    // A quiet hour: the copy is level with the archive, so the archive's rows are not read and nothing is stored.
    const r2 = await readBaseballSlack(db, { now: new Date("2026-12-09T22:00:00Z"), client: slack, notify, config });
    expect(archiveReads()).toBe(1);
    expect(r2.fresh).toBe(0);
    expect(r2.digest!.posts.map((p) => p.id)).toEqual(r1.digest!.posts.map((p) => p.id));
    // The pins come from the copy too (they are read from Slack once a day).
    expect(r1.digest!.pins).toHaveLength(1);
    expect(r2.digest!.pins).toEqual(r1.digest!.pins);
    expect(await windows()).toHaveLength(1);
    expect(await rows(db, BASEBALL_SLACK_MESSAGES_KIND)).toHaveLength(1);

    // New messages: one more archive row, and a new copy with both batches, newest first.
    const more = [msg("CGEN", "UNATE", "2026-12-09T22:30:00Z", "Who's the new Gwinnett guy?")];
    const slack2 = new RecordedSlack({ messages: [...old, ...more], conversations, users, identity, pins });
    const r3 = await readBaseballSlack(db, { now: new Date("2026-12-09T23:00:00Z"), client: slack2, notify, config });
    expect(archiveReads()).toBe(1);
    expect(r3.fresh).toBe(1);
    w = await windows();
    expect(w).toHaveLength(2);
    expect(w[1]!.through).toBe("2026-12-09T23:00:00.000Z");
    expect(w[1]!.batches.map((b) => b.messages.length)).toEqual([1, 3]);

    // An archive row the copy does not have (its own write failed after the archive's): the copy is behind, so the
    // archive is read, the message is not taken for new again, and a level copy is written for the next hour.
    const missed = msg("CGEN", "UNATE", "2026-12-09T23:10:00Z", "Gwinnett trade block is up");
    await saveSnapshot(db, { source: "slack", kind: BASEBALL_SLACK_MESSAGES_KIND, periodKey: "2026-12-09", fetchedAt: new Date("2026-12-09T23:30:00Z"), payload: { since: "2026-12-07", readAt: "2026-12-09T23:30:00.000Z", count: 1, newest: missed.at, messages: [missed] } satisfies BaseballMessagesSnapshot });
    const slack3 = new RecordedSlack({ messages: [...old, ...more, missed], conversations, users, identity, pins });
    const r4 = await readBaseballSlack(db, { now: new Date("2026-12-10T00:00:00Z"), client: slack3, notify, config });
    expect(archiveReads()).toBe(2);
    expect(r4.fresh).toBe(0);
    expect(r4.digest!.posts.some((p) => p.id === missed.id)).toBe(true);
    expect(await rows(db, BASEBALL_SLACK_MESSAGES_KIND)).toHaveLength(3);
    w = await windows();
    expect(w).toHaveLength(3);
    expect(w[2]!.through).toBe("2026-12-09T23:30:00.000Z");
    expect(w[2]!.batches.map((b) => b.messages.length)).toEqual([1, 1, 3]);
    await readBaseballSlack(db, { now: new Date("2026-12-10T01:00:00Z"), client: slack3, notify, config });
    expect(archiveReads()).toBe(2);

    // A batch older than the digest's 120 days leaves the copy's read as it leaves the archive's: the first batch's
    // messages are no longer known (Slack returning them again would store them again, as before), the later ones are.
    const r5 = await readBaseballSlack(db, { now: new Date("2027-04-08T22:00:00Z"), client: slack3, notify, config });
    expect(archiveReads()).toBe(2);
    // Slack is asked from two days before the newest message: of the first batch only the Dec 8 post comes back.
    expect(r5.fresh).toBe(1);
    w = await windows();
    expect(w.at(-1)!.batches.map((b) => b.messages.map((m) => m.id))).toEqual([[old[2]!.id], [missed.id], [more[0]!.id]]);
    await h.close();
  });

  it("a push that failed is tried at the next read", async () => {
    const { db, close, pushes, notify } = await setup();
    await readBaseballSlack(db, { now: new Date("2026-12-09T21:00:00Z"), client: new RecordedSlack({ messages: old, conversations, users, identity }), notify, config });
    const dm = msg("DJUSTIN", "UJUSTIN", "2026-12-09T21:30:00Z", "Can you pay the fee by Friday?");
    let fail = true;
    const flaky = async (p: BaseballPush) => {
      if (fail) throw new Error("slack: down");
      pushes.push(p);
    };
    const r1 = await readBaseballSlack(db, { now: new Date("2026-12-09T22:00:00Z"), client: new RecordedSlack({ messages: [...old, dm], conversations, users, identity }), notify: flaky, config });
    expect(r1.pushed).toEqual([]);
    expect(r1.note).toMatch(/a push failed \(slack: down\)/);
    fail = false;
    const r2 = await readBaseballSlack(db, { now: new Date("2026-12-09T23:00:00Z"), client: new RecordedSlack({ messages: [...old, dm], conversations, users, identity }), notify: flaky, config });
    expect(r2.pushed).toEqual([dm.id]);
    await close();
  });

  it("refuses the Hawks' token, or any other workspace's, before anything is stored", async () => {
    const { db, close, notify } = await setup();
    const hawks = new RecordedSlack({ messages: old, conversations, users, identity: { userId: "UK2", teamId: "THAWKS", team: "The Dynasty Association" } });
    await expect(readBaseballSlack(db, { now: new Date("2026-12-09T21:00:00Z"), client: hawks, notify, config })).rejects.toBeInstanceOf(WrongWorkspaceError);
    const other = new RecordedSlack({ messages: old, conversations, users, identity: { userId: "UK3", teamId: "TOTHER" } });
    await expect(readBaseballSlack(db, { now: new Date("2026-12-09T21:00:00Z"), client: other, notify, config })).rejects.toThrow(/not the baseball league's workspace/);
    expect(hawks.searches).toEqual([]);
    expect(await rows(db, BASEBALL_SLACK_MESSAGES_KIND)).toHaveLength(0);
    await close();
  });

  it("a refused token is one exception and one push; no token at all is neither; the next good read closes it", async () => {
    const { db, close, notify } = await setup();
    const told: string[] = [];
    const tell = async (title: string) => void told.push(title);
    expect(await baseballSlackFailed(db, new MissingBaseballTokenError(), { notify: tell })).toMatchObject({ kind: "missing", raised: false });
    expect(await baseballSlackFailed(db, new Error("timeout"), { notify: tell })).toMatchObject({ kind: "other", raised: false });
    expect(await baseballSlackFailed(db, new SlackAuthError("token_revoked"), { notify: tell })).toMatchObject({ kind: "auth", raised: true });
    expect(await baseballSlackFailed(db, new SlackAuthError("token_revoked"), { notify: tell })).toMatchObject({ kind: "auth", raised: false });
    expect(told).toEqual(["Baseball Slack: the read stopped"]);
    const open = () => db.select().from(exceptions).where(and(isNull(exceptions.leagueId), eq(exceptions.kind, BASEBALL_SLACK_EXCEPTION), eq(exceptions.status, "open")));
    expect(await open()).toHaveLength(1);
    await readBaseballSlack(db, { now: new Date("2026-12-09T21:00:00Z"), client: new RecordedSlack({ messages: old, conversations, users, identity }), notify, config });
    expect(await open()).toHaveLength(0);
    await close();
  });

  it("reads its config from the repo, and an unreadable one is empty", () => {
    const c = baseballSlackConfig();
    expect(c.workspace).toBe("T04N19DPL3U");
    expect(c.notWorkspaces).toContain("T022S1CA466");
    expect(baseballSlackConfig(() => "not json")).toEqual({});
  });
});
