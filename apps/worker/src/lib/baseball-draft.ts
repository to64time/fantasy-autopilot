/**
 * Gwinnett's rookie draft day board in the worker (Kyle, Dec 16 2026: "lets do all of them. take your time and build
 * them correct", item 6: "Rookie draft day. A live board that updates as picks are made and suggests trading up or
 * down"; `@fa/planner` mlb/draft-day.ts; docs/BASEBALL-DRAFT-DAY.md).
 *
 * Two kinds of run, one task (`baseball-draft`):
 * - **from the desk** (no Browserless unit): each morning once the GM desk's read is in, the board is built from the
 *   room as the desk read it (`/baseball/draft-room`, a window of `desk.json`): before the draft, the plan for each slot
 *   Gwinnett can have; the day the desk finds the room open, the live reads start.
 * - **live** (one read-only Browserless session, FODS's `/baseball/draft-room` only): while the room is open, hourly
 *   7 AM-11 PM PT and every 15 minutes once Gwinnett is 3 picks or fewer away; while it is closed, once each evening
 *   and after a commissioner's Slack post about the draft (`draftReadDue`). `scans-dispatch` (every 15 minutes) starts
 *   them with a key per quarter hour in the global scope.
 *
 * Each run saves a `baseball-draft` snapshot (the site's /baseball/draft) and pushes at most once (the room opening,
 * Gwinnett 3 and 1 picks away and on the clock with the pick to make, its pick made, the pool under zero, the draft
 * over; each event once). An open room the board cannot read is kept whole once a day (`baseball-draft-room-html`)
 * for a session to fit the reader. Nothing here makes a pick: Kyle makes it on FODS. A trade for another team's
 * competitive-balance pick goes to the trade agent (`draftPitches`), a DM from Kyle only after his Approve, and is
 * never sent once the pick is made (`draftPitchStillGood`).
 */
import { readFileSync } from "node:fs";
import { type FodsBrowser, baseballPageState, baseballUrls } from "@fa/connector-fods";
import { type Db, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import {
  BASEBALL_DRAFT_KIND,
  BASEBALL_DRAFT_ROOM_HTML_KIND,
  type ClassFile,
  type DraftBoard,
  type DraftConfig,
  type DraftInput,
  type DraftRoom,
  type DraftTradeIdea,
  MLB_FYPD_FILE,
  buildDraftBoard,
  draftReadDue,
  draftSummary,
  parseClassFile,
  parseDraftConfig,
  readDraftRoom,
} from "@fa/planner/mlb-draft-day";
import { BASEBALL_DESK_READ_KIND, type BaseballDeskRead } from "@fa/planner/mlb-desk";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { mlbValues } from "./baseball-report";
import { noteFodsSignIn } from "./fods-session";
import { getBaseball } from "./baseball-desk";
import { BASEBALL_SLACK_MESSAGES_KIND, baseballSlackConfig } from "./baseball-slack";
import { repoFile } from "./env";

export { BASEBALL_DRAFT_KIND } from "@fa/planner/mlb-draft-day";
export const BASEBALL_DRAFT_TASK = "baseball-draft";

type Read = (path: string) => string;
const readRepo: Read = (path) => readFileSync(repoFile(path), "utf8");
const TZ = "America/Los_Angeles";
const pacificDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
const HOUR = 3_600_000;
/** The desk's read of the room stands this long (a morning read is the day's). */
const DESK_ROOM_MAX_AGE_MS = 36 * HOUR;
/** A draft pitch is good this long after the board that made it (the pick may be made soon after). */
export const DRAFT_PITCH_HOURS = 3;
/** The room's page kept whole: at most this much of it. */
const HTML_MAX = 400_000;

interface Stored<T> {
  payload: T;
  fetchedAt: Date;
  periodKey: string | null;
}

async function newest<T>(db: Db, kind: string, n = 1): Promise<Stored<T>[]> {
  const rows = await db
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt, periodKey: snapshots.periodKey })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, kind)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(n);
  return rows.map((r) => ({ payload: r.payload as T, fetchedAt: new Date(r.fetchedAt), periodKey: r.periodKey }));
}

/** The rules file with desk.json's team (throws on a bad file: nothing is built from half a rule). */
export function loadDraftConfig(read: Read = readRepo): DraftConfig {
  return parseDraftConfig(JSON.parse(read("leagues/baseball/draft.json")), JSON.parse(read("leagues/baseball/desk.json")));
}

/** The class file for the draft's year (`fa-mlb fypd`); undefined when it is missing. */
export function loadClassFile(year: number, read: Read = readRepo): ClassFile | undefined {
  try {
    return parseClassFile(JSON.parse(read(MLB_FYPD_FILE(year))));
  } catch {
    return undefined;
  }
}

/** The newest board (any day). */
export async function newestBoard(db: Db): Promise<Stored<DraftBoard> | undefined> {
  const [r] = await newest<DraftBoard>(db, BASEBALL_DRAFT_KIND);
  return r;
}

/** The room as the desk's newest read shows it, when that read is recent. */
async function deskRoom(db: Db, now: Date, config: DraftConfig): Promise<DraftInput["room"] | undefined> {
  const [r] = await newest<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND);
  const s = r?.payload.windows?.["draft-room"];
  if (!r || !s || now.getTime() - r.fetchedAt.getTime() > DESK_ROOM_MAX_AGE_MS) return undefined;
  return { state: readDraftRoom(s, { teams: config.teams, rounds: config.rounds, myTeam: config.myTeam.name }), readAt: r.fetchedAt.toISOString(), source: "desk" };
}

/** Gwinnett's roster from the desk's newest read (the prospects a trade could offer). */
async function gwinnettRoster(db: Db): Promise<DraftInput["gwinnett"]> {
  const [r] = await newest<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND);
  return r?.payload.myTeam;
}

/** Live reads of the room so far today and the newest one's time (the board says where its room came from). */
async function liveReads(db: Db, now: Date): Promise<{ today: number; lastAt?: Date }> {
  const since = new Date(now.getTime() - 26 * HOUR);
  const rows = await db
    .select({ fetchedAt: snapshots.fetchedAt, source: sql<string | null>`${snapshots.payload} ->> 'source'`, readAt: sql<string | null>`${snapshots.payload} ->> 'roomReadAt'` })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_DRAFT_KIND), gte(snapshots.fetchedAt, since)))
    .orderBy(desc(snapshots.fetchedAt));
  const live = rows.filter((r) => r.source === "room").map((r) => new Date(r.readAt ?? r.fetchedAt));
  // A failed live read leaves a mark too (so a dead room is not read every quarter hour).
  const fails = await db
    .select({ fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_DRAFT_READ_FAILED_KIND), gte(snapshots.fetchedAt, since)));
  const all = [...live, ...fails.map((f) => new Date(f.fetchedAt))].sort((a, b) => b.getTime() - a.getTime());
  return { today: all.filter((d) => pacificDay(d) === pacificDay(now)).length, ...(all[0] ? { lastAt: all[0] } : {}) };
}

/** A live read that failed (its time and why), so the cadence counts it. */
export const BASEBALL_DRAFT_READ_FAILED_KIND = "baseball-draft-read-failed";

/** The newest commissioner Slack post that talks about the draft (the stored hourly reads of the AAA Slack). */
async function commissionerDraftPost(db: Db, now: Date, read: Read): Promise<Date | undefined> {
  const commissioners = new Set(baseballSlackConfig(() => read("leagues/baseball/slack.json")).commissioners ?? []);
  if (!commissioners.size) return undefined;
  const [r] = await newest<{ messages?: Array<{ userId?: string; text: string; at: string }> }>(db, BASEBALL_SLACK_MESSAGES_KIND);
  const posts = (r?.payload.messages ?? []).filter((m) => m.userId && commissioners.has(m.userId) && /\b(draft|fypd)\b/i.test(m.text) && now.getTime() - Date.parse(m.at) < 3 * 24 * HOUR);
  const at = posts.map((m) => Date.parse(m.at)).sort((a, b) => b - a)[0];
  return at ? new Date(at) : undefined;
}

/** Whether a desk-based build is due (none saved today, today's desk read in). */
async function deskBuildDue(db: Db, now: Date): Promise<boolean> {
  const b = await newestBoard(db);
  if (b && pacificDay(b.fetchedAt) === pacificDay(now)) return false;
  const [r] = await newest<unknown>(db, BASEBALL_DESK_READ_KIND);
  return !!r && pacificDay(r.fetchedAt) === pacificDay(now);
}

/**
 * The dispatcher's check (`scans-dispatch`, every 15 minutes): starts a live read when `draftReadDue` says so, else
 * the morning's desk-based build once today's desk read is in. `start` triggers the task with a global key.
 */
export async function startBaseballDraftIfDue(
  db: Db,
  now: Date,
  start: (key: string, payload: { live: boolean; reason: string }) => Promise<unknown>,
  read: Read = readRepo,
): Promise<string | undefined> {
  const config = loadDraftConfig(read);
  const board = await newestBoard(db);
  const reads = await liveReads(db, now);
  const slackAt = await commissionerDraftPost(db, now, read);
  const why = draftReadDue({
    now,
    config,
    draftYear: config.draftYear,
    ...(board ? { board: board.payload } : {}),
    ...(reads.lastAt ? { lastLiveAt: reads.lastAt } : {}),
    liveToday: reads.today,
    ...(slackAt ? { slackAt } : {}),
  });
  if (why) {
    const slot = new Date(Math.floor(now.getTime() / (15 * 60_000)) * 15 * 60_000).toISOString().slice(0, 16);
    const key = `baseball-draft-live-${slot}`;
    await start(key, { live: true, reason: why });
    return key;
  }
  if (board?.payload.status === "done" && board.payload.draftYear === config.draftYear) return undefined;
  if (await deskBuildDue(db, now)) {
    const key = `baseball-draft-desk-${pacificDay(now)}`;
    await start(key, { live: false, reason: "after the desk's read" });
    return key;
  }
  return undefined;
}

/** Everything the board reads but the room (each part on its own: a missing values file leaves trades out). */
export async function gatherDraft(db: Db, now: Date, read: Read = readRepo, warn: (m: string, d?: Record<string, unknown>) => void = () => undefined): Promise<Omit<DraftInput, "room"> | { missing: string }> {
  const config = loadDraftConfig(read);
  const file = loadClassFile(config.draftYear, read);
  if (!file) return { missing: `${MLB_FYPD_FILE(config.draftYear)} (run fa-mlb fypd --year ${config.draftYear})` };
  if (file.draftYear !== config.draftYear) return { missing: `a class file for ${config.draftYear} (the file says ${file.draftYear})` };
  const season = config.draftYear + 1;
  const values = mlbValues(season, read);
  if (!values) warn("draft: no player values file (no trade ideas)", { season });
  const previous = (await newestBoard(db))?.payload;
  const gwinnett = await gwinnettRoster(db);
  return { now, config, file, ...(previous && previous.draftYear === config.draftYear ? { previous } : {}), ...(gwinnett ? { gwinnett } : {}), ...(values ? { values } : {}) };
}

export interface RunDraftDeps {
  now: Date;
  notify: (p: { title: string; body: string; noticeId: string; urgent: boolean }) => Promise<void>;
  /**
   * A live read: the read-only cloud browser (`openFods({ state })`, with the sign-in hold and the kept session as
   * every other FODS job: audit S-01), closed when the read is done.
   */
  openFods?: () => FodsBrowser & { close(): Promise<void> };
  read?: Read;
  warn?: (m: string, d?: Record<string, unknown>) => void;
}

export interface RunDraftResult {
  note: string;
  board?: DraftBoard;
  pushed: boolean;
}

/** Read the room in the cloud browser: its page state for the board and its HTML (kept when the board can't read it). */
export async function readRoomLive(fods: FodsBrowser, config: DraftConfig): Promise<{ room: DraftRoom; html: string }> {
  const page = await getBaseball(fods, baseballUrls.draftRoom());
  const room = readDraftRoom(baseballPageState(page.html), { teams: config.teams, rounds: config.rounds, myTeam: config.myTeam.name });
  return { room, html: page.html };
}

/**
 * One run (see the module's header). A live read that fails is marked (the cadence counts it) and told once a day while
 * the room is open; a sign-in stop is told once, through the shared FODS sign-in exception.
 */
export async function runBaseballDraft(db: Db, deps: RunDraftDeps): Promise<RunDraftResult> {
  const read = deps.read ?? readRepo;
  const warn = deps.warn ?? (() => undefined);
  const g = await gatherDraft(db, deps.now, read, warn);
  if ("missing" in g) return { note: `no board: missing ${g.missing}`, pushed: false };
  const day = pacificDay(deps.now);
  let room: DraftInput["room"];
  if (deps.openFods) {
    let fods: (FodsBrowser & { close(): Promise<void> }) | undefined;
    try {
      fods = deps.openFods();
      const live = await readRoomLive(fods, g.config);
      room = { state: live.room, readAt: deps.now.toISOString(), source: "room" };
      if (live.room.status !== "closed") await keepRoomPage(db, deps.now, live.html, !live.room.layoutKnown);
    } catch (e) {
      const message = (e as Error).message ?? String(e);
      await saveSnapshot(db, { source: "worker", kind: BASEBALL_DRAFT_READ_FAILED_KIND, periodKey: day, fetchedAt: deps.now, payload: { at: deps.now.toISOString(), error: message.slice(0, 300) } });
      let pushed = false;
      // A sign-in stop goes through the reads' own exception (audit S-01): a refused login is remembered there, so no
      // later read types it again, and Kyle is told once when it opens, whether or not the room is open. On hold
      // already: nothing new to say.
      const signIn = await noteFodsSignIn(db, e, { waiting: "FODS's draft room", read: true }).catch(() => undefined);
      if (signIn) {
        if (signIn.created) {
          await deps
            .notify({ title: "Draft board: FODS needs a sign-in", body: signIn.body, noticeId: `baseball-draft-signin-${day}`, urgent: false })
            .then(() => (pushed = true))
            .catch(() => undefined);
        }
      } else if (g.previous?.status === "open") {
        await deps
          .notify({ title: "Draft board: FODS's draft room could not be read", body: `${message.slice(0, 200)}\nThe board tries again at the next read; meanwhile check the room on FODS yourself.`, noticeId: `baseball-draft-readfail-${day}`, urgent: false })
          .then(() => (pushed = true))
          .catch(() => undefined);
      }
      return { note: `the room's read failed: ${message.slice(0, 200)}`, pushed };
    } finally {
      await fods?.close().catch(() => undefined);
    }
  } else {
    room = await deskRoom(db, deps.now, g.config);
  }
  const board = buildDraftBoard({ ...g, ...(room ? { room } : {}) });
  // The push before the board is stored (the Dec 17 audit's B-19): a push that failed leaves its events untold, so the
  // next read tells them; a board that then fails to store pushes again under the same notice id, which the inbox
  // sends once.
  let pushed = false;
  let pushNote = "";
  if (board.push) {
    try {
      const urgent = board.push.keys.some((k) => k.startsWith("next-") || k.startsWith("made-"));
      await deps.notify({ title: board.push.title, body: board.push.body, noticeId: `baseball-draft-${board.draftYear}-${board.push.keys[0]}`, urgent });
      pushed = true;
    } catch (e) {
      pushNote = `; the push failed (${(e as Error).message}), told again at the next read`;
      const untold = new Set(board.push.keys);
      board.told = board.told.filter((k) => !untold.has(k));
    }
  }
  await saveSnapshot(db, { source: "worker", kind: BASEBALL_DRAFT_KIND, periodKey: day, fetchedAt: deps.now, payload: board });
  return { note: `${draftSummary(board)}${pushed ? " Pushed." : ""}${pushNote}`, board, pushed };
}

/** The room's page kept whole: once a day, or whenever the board cannot read it (`unread`) and none is kept in the last hour. */
async function keepRoomPage(db: Db, now: Date, html: string, unread: boolean): Promise<void> {
  const [r] = await newest<unknown>(db, BASEBALL_DRAFT_ROOM_HTML_KIND);
  const today = !!r && pacificDay(r.fetchedAt) === pacificDay(now);
  const recent = !!r && now.getTime() - r.fetchedAt.getTime() < HOUR;
  if (today && !(unread && !recent)) return;
  await saveSnapshot(db, { source: "fods", kind: BASEBALL_DRAFT_ROOM_HTML_KIND, periodKey: pacificDay(now), fetchedAt: now, payload: { readAt: now.toISOString(), url: baseballUrls.draftRoom(), unread, html: html.slice(0, HTML_MAX) } });
}

/* ------------------------------------------------------------ the trade agent ------------------------------------------------------------ */

/** The board's trade ideas while the room is open and the board is fresh (the trade agent puts them first). */
export async function draftPitches(db: Db, now: Date): Promise<DraftTradeIdea[]> {
  const b = await newestBoard(db);
  if (!b || b.payload.status !== "open") return [];
  if (now.getTime() - b.fetchedAt.getTime() > 2 * HOUR) return [];
  return b.payload.trades?.ideas ?? [];
}

/**
 * Whether an approved draft pitch may still go out: the newest board is fresh, the room open, and the pick not made
 * (nor passed). The reason it may not, else undefined.
 */
export async function draftPitchStillGood(db: Db, now: Date, overall: number): Promise<string | undefined> {
  const b = await newestBoard(db);
  if (!b) return "no draft board";
  if (now.getTime() - b.fetchedAt.getTime() > DRAFT_PITCH_HOURS * HOUR) return `the draft board is more than ${DRAFT_PITCH_HOURS} hours old: the pick may be made`;
  if (b.payload.status !== "open") return `the draft room is ${b.payload.status}`;
  if (b.payload.made.some((m) => m.overall === overall)) return `pick No. ${overall} has been made`;
  if (b.payload.current !== undefined && b.payload.current > overall) return `pick No. ${overall} has passed`;
  return undefined;
}
