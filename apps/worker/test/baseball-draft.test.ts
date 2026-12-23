/**
 * Gwinnett's draft day board in the worker (lib/baseball-draft.ts; docs/BASEBALL-DRAFT-DAY.md) on an in-memory
 * database: FODS's real closed draft room (Dec 10 2026) read as closed; the morning build from the desk's read (no
 * browser); when a live read is due (the evening check of a closed room, a commissioner's Slack post, hourly while open,
 * every quarter hour near Gwinnett's pick, never at night); a live read of an open room with its pick table, one push,
 * the page kept; a failed read marked and told once; and a trade for another team's competitive-balance pick going to
 * the trade agent, its Approve short, never sent once the pick is made.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { type FodsRemoteBrowser, RecordedBrowser, baseballPageState, baseballUrls } from "@fa/connector-fods";
import { actions, exceptions, leagues, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { saveSnapshot } from "@fa/ingest";
import { BASEBALL_DRAFT_ROOM_HTML_KIND, type DraftBoard, type DraftTradeIdea } from "@fa/planner/mlb-draft-day";
import { BASEBALL_DESK_READ_KIND, BASEBALL_LEAGUE_ROSTERS_KIND, type BaseballDeskRead } from "@fa/planner/mlb-desk";
import type { TradeAgentConfig, TradeSheet } from "@fa/planner/mlb-trade-agent";
import { and, eq, isNull } from "drizzle-orm";
import { BASEBALL_DRAFT_KIND, BASEBALL_DRAFT_READ_FAILED_KIND, draftPitchStillGood, draftPitches, loadClassFile, loadDraftConfig, readRoomLive, runBaseballDraft, startBaseballDraftIfDue } from "../src/lib/baseball-draft";
import { BASEBALL_SLACK_MESSAGES_KIND } from "../src/lib/baseball-slack";
import { FODS_LOGIN_REQUIRED, fodsLoginTag, fodsSessionState } from "../src/lib/fods-session";
import { openFods } from "../src/lib/hawks-reads";
import { GWINNETT, planBaseballPitches, sendBaseballPitches } from "../src/lib/baseball-trades";

const closedHtml = readFileSync(new URL("../../../fixtures/baseball/fods/draft-room-2026-12-10.html", import.meta.url), "utf8");
const config = loadDraftConfig();
const file = loadClassFile(config.draftYear)!;
const ME = config.myTeam.name;
/** 10 AM PST, Thu Dec 17. */
const MORNING = new Date("2026-12-17T18:00:00Z");
const at = (pt: string) => new Date(`2026-12-17T${pt}:00-08:00`);

class Browser extends RecordedBrowser {
  readonly asked: string[] = [];
  closed = 0;
  override async get(url: string) {
    this.asked.push(url);
    return super.get(url);
  }
  async close() {
    this.closed++;
  }
}

/** An open room: picks 1-60 (Gwinnett 24 and 54), the first `made` taken in the real draft's order, Gwinnett's pool. */
function openRoomHtml(made: number): string {
  const byPick = [...file.players].sort((a, b) => a.pick - b.pick);
  const rows = Array.from({ length: 60 }, (_, i) => {
    const n = i + 1;
    const team = n === 24 || n === 54 ? ME : `Team ${(i % 30) + 1}`;
    return `<tr><td>${Math.floor(i / 30) + 1}.${String((i % 30) + 1).padStart(2, "0")}</td><td>${team}</td><td>${i < made ? byPick[i]!.name : "—"}</td><td></td></tr>`;
  }).join("");
  const r = Math.floor(made / 30) + 1;
  const p = String((made % 30) + 1).padStart(2, "0");
  return `<html><body><main><h1>Draft Room</h1><p>On the clock: Pick ${r}.${p} Team ${(made % 30) + 1}</p>
<table><thead><tr><th>Pick</th><th>Team</th><th>Player</th><th>Bonus</th></tr></thead><tbody>${rows}</tbody></table>
<table><thead><tr><th>Team</th><th>Bonus Pool</th><th>Remaining</th></tr></thead><tbody><tr><td>${ME}</td><td>$8,179,900</td><td>$8,179,900</td></tr></tbody></table>
</main></body></html>`;
}

const deskRead = (when: Date, room = closedHtml): BaseballDeskRead => ({ readAt: when.toISOString(), calendars: [], windows: { "draft-room": baseballPageState(room) }, missed: [] });

async function setup() {
  const h = await openMemoryDb();
  const pushes: Array<{ title: string; body: string; noticeId: string; urgent: boolean }> = [];
  return { ...h, pushes, notify: async (p: (typeof pushes)[number]) => void pushes.push(p) };
}
const boards = async (db: Awaited<ReturnType<typeof openMemoryDb>>["db"]) =>
  (await db.select().from(snapshots).where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_DRAFT_KIND)))).map((r) => r.payload as DraftBoard);

describe("the room", () => {
  it("reads FODS's closed draft room of Dec 10 as closed, from /baseball/draft-room only", async () => {
    const b = new Browser({ [baseballUrls.draftRoom()]: closedHtml });
    const r = await readRoomLive(b, config);
    expect(b.asked).toEqual(["https://frontofficedynastysports.com/baseball/draft-room"]);
    expect(r.room.status).toBe("closed");
    expect(r.room.words).toMatch(/has not opened the draft room/);
  });
});

describe("the morning build from the desk's read", () => {
  it("builds the closed board with no browser and no push, and is due once a day", async () => {
    const h = await setup();
    try {
      const started: string[] = [];
      const start = async (key: string) => void started.push(key);
      // No desk read yet: nothing to start in the morning.
      expect(await startBaseballDraftIfDue(h.db, MORNING, start)).toBeUndefined();
      await saveSnapshot(h.db, { source: "fods", kind: BASEBALL_DESK_READ_KIND, fetchedAt: at("08:40"), payload: deskRead(at("08:40")) });
      expect(await startBaseballDraftIfDue(h.db, MORNING, start)).toBe("baseball-draft-desk-2026-12-17");
      const r = await runBaseballDraft(h.db, { now: MORNING, notify: h.notify });
      expect(r.board?.status).toBe("closed");
      expect(r.board?.source).toBe("desk");
      expect(r.board?.plans.map((p) => p.slot)).toEqual([19, 20, 21, 22, 23, 24, 25, 26, 27, 28]);
      expect(r.pushed).toBe(false);
      expect(r.note).toMatch(/closed/);
      // Built today: no second morning build.
      expect(await startBaseballDraftIfDue(h.db, new Date(MORNING.getTime() + 15 * 60_000), start)).toBeUndefined();
    } finally {
      await h.close();
    }
  });
});

describe("when to read the room live", () => {
  async function withBoard(board: Partial<DraftBoard>, fetchedAt: Date, source: "room" | "desk" = "room") {
    const h = await setup();
    await saveSnapshot(h.db, { source: "worker", kind: BASEBALL_DRAFT_KIND, periodKey: "2026-12-17", fetchedAt, payload: { draftYear: 2026, status: "closed", source, roomReadAt: fetchedAt.toISOString(), ...board } });
    return h;
  }
  const start = async () => undefined;

  it("checks a closed room once each evening, and after the commissioner posts about the draft", async () => {
    const h = await withBoard({ status: "closed" }, at("09:00"), "desk");
    try {
      expect(await startBaseballDraftIfDue(h.db, at("12:00"), start)).toBeUndefined();
      expect(await startBaseballDraftIfDue(h.db, at("17:05"), start)).toBe("baseball-draft-live-2026-12-18T01:00");
      await saveSnapshot(h.db, { source: "worker", kind: BASEBALL_DRAFT_KIND, periodKey: "2026-12-17", fetchedAt: at("17:06"), payload: { draftYear: 2026, status: "closed", source: "room", roomReadAt: at("17:06").toISOString() } });
      expect(await startBaseballDraftIfDue(h.db, at("18:00"), start)).toBeUndefined();
      // Justin posts about the draft: one read after it.
      await saveSnapshot(h.db, { source: "slack", kind: BASEBALL_SLACK_MESSAGES_KIND, fetchedAt: at("18:10"), payload: { messages: [{ id: "C1:1", channelId: "C1", userId: "U04MYB8NMLM", ts: "1", at: at("18:02").toISOString(), text: "Draft room opens tonight at 8 ET" }] } });
      expect(await startBaseballDraftIfDue(h.db, at("18:15"), start)).toMatch(/^baseball-draft-live-/);
      // Never at night.
      expect(await startBaseballDraftIfDue(h.db, at("23:30"), start)).toBeUndefined();
    } finally {
      await h.close();
    }
  });

  it("reads an open room hourly, and every quarter hour once Gwinnett is three picks away", async () => {
    const far = await withBoard({ status: "open", next: { overall: 54, picksAway: 20, round: 2 } }, at("13:00"));
    try {
      expect(await startBaseballDraftIfDue(far.db, at("13:30"), start)).toBeUndefined();
      expect(await startBaseballDraftIfDue(far.db, at("14:00"), start)).toMatch(/^baseball-draft-live-/);
    } finally {
      await far.close();
    }
    const near = await withBoard({ status: "open", next: { overall: 24, picksAway: 2, round: 1 } }, at("13:00"));
    try {
      expect(await startBaseballDraftIfDue(near.db, at("13:15"), start)).toMatch(/^baseball-draft-live-/);
    } finally {
      await near.close();
    }
    const done = await withBoard({ status: "done" }, at("13:00"));
    try {
      expect(await startBaseballDraftIfDue(done.db, at("17:30"), start)).toBeUndefined();
    } finally {
      await done.close();
    }
  });
});

describe("a live read", () => {
  it("reads the open room, names Gwinnett's pick, pushes once, keeps the page once a day", async () => {
    const h = await setup();
    try {
      await runBaseballDraft(h.db, { now: at("09:00"), notify: h.notify }); // the closed board first
      const b = new Browser({ [baseballUrls.draftRoom()]: openRoomHtml(21) });
      const r = await runBaseballDraft(h.db, { now: at("19:00"), notify: h.notify, openFods: () => b });
      expect(b.closed).toBe(1);
      expect(r.board?.status).toBe("open");
      expect(r.board?.source).toBe("room");
      expect(r.board?.order.myPicks).toEqual([24, 54]);
      expect(r.board?.pool).toMatchObject({ total: 8_179_900, left: 8_179_900, source: "room" });
      expect(r.board?.next).toEqual({ overall: 24, picksAway: 2, round: 1 });
      expect(r.board?.recommend?.overall).toBe(24);
      expect(h.pushes).toHaveLength(1);
      expect(h.pushes[0]).toMatchObject({ urgent: true, noticeId: "baseball-draft-2026-open" });
      expect(h.pushes[0]!.body).toMatch(/Take /);
      const kept = await h.db.select().from(snapshots).where(eq(snapshots.kind, BASEBALL_DRAFT_ROOM_HTML_KIND));
      expect(kept).toHaveLength(1);
      // The same room an hour later: no new push, the page not kept again.
      await runBaseballDraft(h.db, { now: at("20:00"), notify: h.notify, openFods: () => new Browser({ [baseballUrls.draftRoom()]: openRoomHtml(21) }) });
      expect(h.pushes).toHaveLength(1);
      expect(await h.db.select().from(snapshots).where(eq(snapshots.kind, BASEBALL_DRAFT_ROOM_HTML_KIND))).toHaveLength(1);
      // On the clock.
      await runBaseballDraft(h.db, { now: at("20:15"), notify: h.notify, openFods: () => new Browser({ [baseballUrls.draftRoom()]: openRoomHtml(23) }) });
      expect(h.pushes.at(-1)!.title).toBe("Gwinnett is on the clock (No. 24)");
      expect((await boards(h.db)).length).toBe(4);
    } finally {
      await h.close();
    }
  });

  it("tells an event again at the next read when its push failed (the board is stored after the push)", async () => {
    const h = await setup();
    try {
      await runBaseballDraft(h.db, { now: at("09:00"), notify: h.notify });
      const failing = async () => {
        throw new Error("inbox down");
      };
      const r = await runBaseballDraft(h.db, { now: at("19:00"), notify: failing, openFods: () => new Browser({ [baseballUrls.draftRoom()]: openRoomHtml(21) }) });
      expect(r.pushed).toBe(false);
      expect(r.note).toMatch(/the push failed \(inbox down\), told again at the next read/);
      expect(r.board?.told).not.toContain("open");
      expect(h.pushes).toHaveLength(0);
      const again = await runBaseballDraft(h.db, { now: at("20:00"), notify: h.notify, openFods: () => new Browser({ [baseballUrls.draftRoom()]: openRoomHtml(21) }) });
      expect(again.pushed).toBe(true);
      expect(h.pushes).toHaveLength(1);
      expect(h.pushes[0]).toMatchObject({ noticeId: "baseball-draft-2026-open" });
      expect(again.board?.told).toContain("open");
    } finally {
      await h.close();
    }
  });

  it("marks a failed read (the cadence counts it) and tells it once a day while the room is open", async () => {
    const h = await setup();
    try {
      await runBaseballDraft(h.db, { now: at("19:00"), notify: h.notify, openFods: () => new Browser({ [baseballUrls.draftRoom()]: openRoomHtml(5) }) });
      const before = h.pushes.length;
      const broken = () => new Browser({});
      const r = await runBaseballDraft(h.db, { now: at("20:00"), notify: h.notify, openFods: broken });
      expect(r.note).toMatch(/read failed/);
      expect(h.pushes.slice(before).map((p) => p.noticeId)).toEqual(["baseball-draft-readfail-2026-12-17"]);
      expect(await h.db.select().from(snapshots).where(eq(snapshots.kind, BASEBALL_DRAFT_READ_FAILED_KIND))).toHaveLength(1);
      // An hour after the failure, not before.
      expect(await startBaseballDraftIfDue(h.db, at("20:30"), async () => undefined)).toBeUndefined();
      expect(await startBaseballDraftIfDue(h.db, at("21:00"), async () => undefined)).toMatch(/^baseball-draft-live-/);
    } finally {
      await h.close();
    }
  });
});

describe("a FODS sign-in stop (audit S-01)", () => {
  // A made-up login: the draft room's read signs in as every other FODS job does, and a refusal is remembered.
  const ENV = { FODS_USERNAME: "owner@example.test", FODS_PASSWORD: "made-up-pass-1", APPROVAL_SECRET: "s".repeat(40), BROWSERLESS_TOKEN: "t" };
  /** A browser whose every page is FODS's sign-in page; what was typed is counted. */
  function signInWall() {
    const log = { typed: 0, opened: 0 };
    const connect = async (): Promise<FodsRemoteBrowser> => {
      log.opened++;
      let current = "";
      return {
        newContext: async () => ({
          addCookies: async () => undefined,
          cookies: async () => [],
          newPage: async () => ({
            goto: async (url) => {
              current = url;
              return { status: () => 200 };
            },
            url: () => (current ? "https://frontofficedynastysports.com/login" : ""),
            content: async () => '<html><body><form action="/login"><input name="username"><input type="password" name="password"></form></body></html>',
            fill: async () => void log.typed++,
            click: async () => void log.typed++,
            press: async () => void log.typed++,
            check: async () => void log.typed++,
            waitForURL: async () => undefined,
          }),
        }),
        close: async () => undefined,
      };
    };
    return { connect, log };
  }

  it("is told once through the shared FODS sign-in exception, even with the room closed, and the refused login is never typed again", async () => {
    const h = await setup();
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
    try {
      await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} as never });
      const wall = signInWall();
      // What the task does: the hold and the kept session first, then the browser with them.
      const live = async () => {
        const state = await fodsSessionState(h.db, { env: ENV });
        return () => openFods({ connect: wall.connect, env: ENV, state });
      };
      const first = await runBaseballDraft(h.db, { now: at("19:00"), notify: h.notify, openFods: await live() });
      expect(first.note).toMatch(/read failed.*did not accept the stored login/);
      expect(h.pushes).toHaveLength(1);
      expect(h.pushes[0]).toMatchObject({ title: "Draft board: FODS needs a sign-in", noticeId: "baseball-draft-signin-2026-12-17", urgent: false });
      expect(h.pushes[0]!.body).toMatch(/FODS's draft room could not be read: FODS asked for a sign-in/);
      expect(h.pushes[0]!.body).not.toContain(ENV.FODS_PASSWORD);
      const open = await h.db.select().from(exceptions).where(eq(exceptions.kind, FODS_LOGIN_REQUIRED));
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ leagueId: "hawks", status: "open", blocks: false });
      expect(open[0]!.message).toMatch(/^Nothing was read\./);
      expect(open[0]!.message).toContain(`[stored login ${fodsLoginTag({ username: ENV.FODS_USERNAME, password: ENV.FODS_PASSWORD }, ENV)}]`);
      const typed = wall.log.typed;
      expect(typed).toBeGreaterThan(0);
      // The next reads: the login is on hold, no cookie, so no browser opens and nothing is typed or told again.
      const opened = wall.log.opened;
      const second = await runBaseballDraft(h.db, { now: at("20:00"), notify: h.notify, openFods: await live() });
      expect(second.note).toMatch(/read failed.*turned the stored login down/);
      await runBaseballDraft(h.db, { now: at("21:00"), notify: h.notify, openFods: await live() });
      expect(wall.log.typed).toBe(typed);
      expect(wall.log.opened).toBe(opened);
      expect(h.pushes).toHaveLength(1);
      expect(await h.db.select().from(exceptions).where(eq(exceptions.kind, FODS_LOGIN_REQUIRED))).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      await h.close();
    }
  });
});

describe("the trade agent", () => {
  const idea: DraftTradeIdea = {
    key: "draft-2026-cb-35-pros-1-a",
    team: "Durham Bulls",
    teamId: "t-dur",
    overall: 35,
    round: "CB-A",
    give: [{ name: "Joe Prospect", fodsId: "p-pros", valueM: 9 }],
    gwinnettGainM: 6,
    holderValueM: 8,
    partnerGainM: 1,
    text: "Would you do Joe Prospect for your CB-A pick (No. 35)?",
  };
  const board = (at: Date, made: number[] = [], current = 30): DraftBoard =>
    ({ draftYear: 2026, status: "open", source: "room", roomReadAt: at.toISOString(), current, made: made.map((n) => ({ overall: n, player: `P${n}`, mine: false })), trades: { note: "", cbPicks: [], ideas: [idea] } }) as unknown as DraftBoard;
  const sheet: TradeSheet = { version: 1, asOf: "2026-12-17", maxAgeDays: 21, offers: [] };
  const agent: TradeAgentConfig = { pitchesPerDay: 2, minGainM: 1, lopsidedM: 10, quietAfterDays: 5, afterPassDays: 3, passesToStop: 2, repitchExpiredDays: 7, rejectedDays: 30, rosterMaxAgeDays: 9, owners: [{ team: "Durham Bulls", teamId: "t-dur", slackUser: "U0AH3F44V44", slackName: "Durham Bulls (Mike)" }] };

  it("pitches the board's idea first, its Approve good for three hours, and never sends it once the pick is made", async () => {
    const h = await setup();
    try {
      const db = h.db;
      const now = at("11:00");
      await db.insert(leagues).values({ id: GWINNETT, name: "Gwinnett", sport: "mlb", platform: "fods", settings: { automation: { trade_propose: "approve" } } as never });
      await saveSnapshot(db, { source: "fods", kind: BASEBALL_DESK_READ_KIND, fetchedAt: at("08:30"), payload: { readAt: at("08:30").toISOString(), myTeam: { team: ME, players: [{ id: "p-pros", name: "Joe Prospect" }] }, calendars: [], windows: {}, missed: [] } });
      await saveSnapshot(db, { source: "fods", kind: BASEBALL_LEAGUE_ROSTERS_KIND, fetchedAt: at("08:30"), payload: { readAt: at("08:30").toISOString(), teams: [] } });
      // No board: nothing from the draft; an old board: nothing either.
      expect(await draftPitches(db, now)).toEqual([]);
      await saveSnapshot(db, { source: "worker", kind: BASEBALL_DRAFT_KIND, periodKey: "2026-12-17", fetchedAt: at("07:30"), payload: board(at("07:30")) });
      expect(await draftPitches(db, now)).toEqual([]);
      await saveSnapshot(db, { source: "worker", kind: BASEBALL_DRAFT_KIND, periodKey: "2026-12-17", fetchedAt: at("10:30"), payload: board(at("10:30")) });
      expect(await draftPitches(db, now)).toEqual([idea]);

      const pushes: string[] = [];
      const r = await planBaseballPitches(db, { now, sheet, config: agent, notify: async (p) => void pushes.push(p.body) });
      expect(r.result?.picks.map((p) => p.offer.key)).toEqual([idea.key]);
      const [row] = await db.select().from(actions).where(eq(actions.leagueId, GWINNETT));
      expect(row!.status).toBe("awaiting_approval");
      expect((row!.payload as { draftPick?: number }).draftPick).toBe(35);
      expect(row!.approvalExpiresAt!.getTime()).toBe(now.getTime() + 3 * 3_600_000);
      expect(pushes[0]).toContain("Would you do Joe Prospect for your CB-A pick (No. 35)?");

      // Kyle approves; while the pick is still to come it would go (no token here: it waits) ...
      await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle", note: "Approve" });
      expect(await draftPitchStillGood(db, at("11:05"), 35)).toBeUndefined();
      const waits = await sendBaseballPitches(db, { now: at("11:05"), token: undefined });
      expect(waits.map((w) => w.outcome)).toEqual(["skipped"]);
      // ... and once the room shows the pick made, it is closed unsent.
      await saveSnapshot(db, { source: "worker", kind: BASEBALL_DRAFT_KIND, periodKey: "2026-12-17", fetchedAt: at("11:10"), payload: board(at("11:10"), [35], 36) });
      expect(await draftPitchStillGood(db, at("11:15"), 35)).toBe("pick No. 35 has been made");
      const sent = await sendBaseballPitches(db, { now: at("11:15"), token: undefined });
      expect(sent).toEqual([expect.objectContaining({ outcome: "failed", note: "not sent: pick No. 35 has been made" })]);
      const [after] = await db.select().from(actions).where(eq(actions.id, row!.id));
      expect(after!.status).toBe("expired");
      // A stale board says so too.
      expect(await draftPitchStillGood(db, at("15:00"), 35)).toMatch(/more than 3 hours old/);
    } finally {
      await h.close();
    }
  });
});
