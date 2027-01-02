/**
 * Gwinnett's trade agent in the worker (thread "Build Gwinnett's trade agent"; Kyle, Dec 11 2026: "all of them if you
 * can", to "Trade agent. Sends fair offers from the trade finder to the right GMs and tracks their replies", and his
 * card "Slack DM as you"; docs/BASEBALL-TRADE-AGENT.md). Three steps, each in a job that already runs:
 *
 * 1. Pick and ask (`planBaseballPitches`, from the hourly `baseball-slack` run, 9 AM-7 PM Pacific): the trade finder's
 *    offer sheet (`leagues/baseball/trade-offers.json`, written by `fa-mlb offers`) checked against FODS as the desk
 *    last read it and the talks so far (`@fa/planner/mlb-trade-agent` `pickPitches`: both sides gain, never one-sided,
 *    no core player, one talk a team, two a day at most), each pick judged by the autopilot (`gwinnett` `trade_pitch`:
 *    approve) and recorded as a Gwinnett `trade_propose` row, then one push each with Approve / Reject.
 * 2. Send (`sendBaseballPitches`, from `hawks-execute` and its Approve wake): an approved row goes as a DM from Kyle in
 *    the AAA Slack with the send-only token (`SLACK_BASEBALL_SEND_TOKEN`, SETUP §17), checked to be the AAA
 *    workspace's, re-read before it reads confirmed (`pitch-send.ts`).
 * 3. Track (`trackBaseballTalks`, from the same hourly Slack read): each sent pitch's DM read for their answer (yes,
 *    pass, counter, question), one push per new answer, the talk closed by a pass, a trade on FODS or a quiet week;
 *    the talks stored for the site's trades page, the weekly report and the next day's picks.
 *
 * Nothing here makes a trade: a yes is Kyle's to make on FODS himself. Nothing runs until the league row `gwinnett`
 * exists (the registration, PR #247).
 */
import { readFileSync } from "node:fs";
import type { Move } from "@fa/autopilot";
import { SlackSender, type SlackIdentity, type SlackMessage, type SlackUser } from "@fa/connector-slack";
import { type Db, actions, leagues, recordDecisionResult, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { BASEBALL_DESK_READ_KIND, BASEBALL_LEAGUE_ROSTERS_KIND, type BaseballDeskRead, type BaseballRosterPage } from "@fa/planner/mlb-desk";
import { withDeadlinePitches } from "@fa/planner/mlb-deadline";
import { withDraftPitches } from "@fa/planner/mlb-draft-day";
import {
  type AgentSnapshot,
  BASEBALL_TRADE_AGENT_KIND,
  BASEBALL_TRADE_TALKS_KIND,
  type PickInput,
  type PickResult,
  type TalksSnapshot,
  type PitchRow,
  type RosterView,
  type SentPitch,
  type Talk,
  type TalkActivity,
  type TradeAgentConfig,
  type TradeProtections,
  type TradeSheet,
  nameKey,
  parseTradeAgentConfig,
  parseTradeProtections,
  parseTradeSheet,
  pickPitches,
  talkPostIds,
  talkPushes,
  trackTalks,
} from "@fa/planner/mlb-trade-agent";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { composeAlert } from "@fa/notify";
import { secondTapFor } from "./alerts";
import { decideAndRecord } from "./autopilot";
import { BASEBALL_SLACK_MESSAGES_KIND, baseballSlackConfig } from "./baseball-slack";
import { env, repoFile } from "./env";
import { push } from "./push";
import { type PitchPayload, type PitchSendResult, pushWaitingPitches, recordPitch, sendSubmittedPitches } from "./pitch-send";
import { deadlinePitches } from "./baseball-deadline";
import { baseballPitchCheck } from "./baseball-pitch-checks";
import { plannedTendersNotOnPayroll } from "./baseball-rivals";
import { DRAFT_PITCH_HOURS, draftPitchStillGood, draftPitches } from "./baseball-draft";
import { pacificDay } from "@fa/core";

export const GWINNETT = "gwinnett";
export { BASEBALL_TRADE_AGENT_KIND, BASEBALL_TRADE_TALKS_KIND };
/** Picks are made in these Pacific hours only (the desk reads FODS after 8 AM; quiet hours are 11 PM-8 AM). */
export const PICK_HOURS: readonly [number, number] = [9, 19];
/** How Kyle's Slack is named in the pushes. */
const WHERE = "your AAA Slack";

const pacificHour = (d: Date) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(d));

/** `leagues/baseball/trade-offers.json` (the trade finder's offer sheet). Throws when unreadable. */
export function loadTradeSheet(read: () => string = () => readFileSync(repoFile("leagues/baseball/trade-offers.json"), "utf8")): TradeSheet {
  return parseTradeSheet(JSON.parse(read()));
}

/** `leagues/baseball/trade-agent.json` (the owners and the agent's settings). Throws when unreadable. */
export function loadTradeAgentConfig(read: () => string = () => readFileSync(repoFile("leagues/baseball/trade-agent.json"), "utf8")): TradeAgentConfig {
  return parseTradeAgentConfig(JSON.parse(read()));
}

/**
 * The names Kyle keeps (`offseason-2027.json` `trades.realism.keep`), the core he named (`deadline-2027.json`
 * `core.named`) and the 2027 ceiling: the files the Python finder and the deadline plan read (audit B-14, B-62, B-64).
 * Throws when either is unreadable: the pick run then pitches nothing.
 */
export function loadTradeProtections(read: (file: string) => string = (file) => readFileSync(repoFile(`leagues/baseball/${file}`), "utf8")): TradeProtections {
  return parseTradeProtections(JSON.parse(read("offseason-2027.json")), JSON.parse(read("deadline-2027.json")));
}

/** Whether the league row exists (the registration): the ledger's rows need it. */
export async function gwinnettRegistered(db: Db): Promise<boolean> {
  const rows = await db.select({ id: leagues.id }).from(leagues).where(eq(leagues.id, GWINNETT)).limit(1);
  return rows.length > 0;
}

async function latest<T>(db: Db, kind: string, n = 1): Promise<Array<{ payload: T; fetchedAt: Date }>> {
  const rows = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(isNull(snapshots.leagueId), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(n);
  return rows.map((r) => ({ payload: r.payload as T, fetchedAt: new Date(r.fetchedAt) }));
}

/**
 * A push about one of Gwinnett's pitches: with Approve / Reject when it waits for his tap, else a link to the row on the
 * site (`/l/gwinnett/activity/<id>`). One inbox row per push (`noticeId`), so a retried push never shows twice.
 */
export async function notifyTradeAgent(
  db: Db,
  a: { kind: string; title: string; body: string; actionId: string; mode: "approve" | "info"; expiresAt?: Date; noticeId?: string; warn?: (m: string, d?: Record<string, unknown>) => void },
): Promise<void> {
  const path = `/l/${GWINNETT}/activity/${a.actionId}`;
  const expiresAt = a.expiresAt ?? new Date(Date.now() + 24 * 3_600_000);
  const alert = composeAlert({
    title: a.title,
    body: a.body,
    actionId: a.actionId,
    mode: a.mode,
    // A pitch goes out as Kyle and cannot be taken back: its Approve asks "Yes, send it" (audit U-09).
    secondTap: a.mode === "approve" && (await secondTapFor(db, [a.actionId])),
    platformUrl: `${env.approvalBaseUrl()}${path}`,
    platformLabel: "Open the site",
    approvalBaseUrl: env.approvalBaseUrl(),
    secret: env.approvalSecret(),
    expiresAt,
    ntfyTopic: env.ntfyTopic(),
    priority: 3,
  });
  alert.ntfy.tags = ["baseball"];
  const notice = { leagueId: GWINNETT, group: a.mode === "approve" ? ("decision" as const) : ("outcome" as const), kind: a.kind, path, actionId: a.actionId, ...(a.mode === "approve" ? { dueBy: expiresAt } : {}) };
  await push(db, notice, alert, { ...(a.warn ? { warn: a.warn } : {}), ...(a.noticeId ? { noticeId: a.noticeId } : {}) });
}

/* ------------------------------------------------------------ the ledger's rows ------------------------------------------------------------ */

interface PitchActionRow {
  id: string;
  status: string;
  payload: Partial<PitchPayload>;
  createdAt: Date;
  updatedAt: Date;
  platformRef: string | null;
}

/** Gwinnett's pitch rows (never a reply: the agent sends none). */
async function pitchActions(db: Db): Promise<PitchActionRow[]> {
  const rows = await db
    .select({ id: actions.id, status: actions.status, payload: actions.payload, createdAt: actions.createdAt, updatedAt: actions.updatedAt, platformRef: actions.platformRef })
    .from(actions)
    .where(and(eq(actions.leagueId, GWINNETT), eq(actions.type, "trade_propose")));
  return rows.map((r) => ({ ...r, payload: r.payload as Partial<PitchPayload>, createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt) })).filter((r) => r.payload.ideaKey && !r.payload.replyTo);
}

export function toPitchRows(rows: readonly PitchActionRow[]): PitchRow[] {
  return rows.map((r) => ({ actionId: r.id, key: r.payload.ideaKey!, team: r.payload.team ?? "?", give: r.payload.give ?? [], status: r.status, createdAt: r.createdAt.toISOString(), day: pacificDay(r.createdAt) }));
}

/** The pitches Slack confirmed: `platformRef` is `<channel>:<ts>` (pitch-send.ts). */
export function toSentPitches(rows: readonly PitchActionRow[]): SentPitch[] {
  const out: SentPitch[] = [];
  for (const r of rows) {
    if (r.status !== "confirmed" || !r.platformRef) continue;
    const at = r.platformRef.lastIndexOf(":");
    const channel = r.platformRef.slice(0, at);
    const ts = r.platformRef.slice(at + 1);
    if (!channel || !/^\d+(\.\d+)?$/.test(ts)) continue;
    const p = r.payload;
    out.push({
      actionId: r.id,
      key: p.ideaKey!,
      team: p.team ?? "?",
      ...(p.teamId ? { teamId: p.teamId } : {}),
      ...(p.toUser ? { to: p.toUser } : {}),
      channel,
      ts,
      sentAt: new Date(Number(ts) * 1000).toISOString(),
      give: p.give ?? [],
      get: p.get ?? [],
      text: p.text ?? "",
    });
  }
  return out;
}

/* ------------------------------------------------------------ FODS as the desk read it ------------------------------------------------------------ */

interface LeagueRostersSnapshot {
  readAt: string;
  teams: Array<{ team: string; teamId?: string; players: Array<{ id: string; name: string }> }>;
}

const view = (team: string, teamId: string | undefined, readAt: string, players: ReadonlyArray<{ id: string; name: string }>): RosterView => ({
  team,
  ...(teamId ? { teamId } : {}),
  readAt,
  ids: new Set(players.map((p) => p.id)),
  names: new Set(players.map((p) => nameKey(p.name))),
});

/** Gwinnett's roster from the newest morning read that has it, the 30 rosters, and the transaction log. */
export async function fodsViews(db: Db): Promise<{ gwinnett?: RosterView; rosters: RosterView[]; activity: TalkActivity[]; payroll?: Record<string, number>; payrollReadAt?: string; myTeam?: BaseballRosterPage }> {
  const reads = await latest<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND, 7);
  const mine = reads.find((r) => r.payload.myTeam);
  const [league] = await latest<LeagueRostersSnapshot>(db, BASEBALL_LEAGUE_ROSTERS_KIND);
  const activity = reads.find((r) => r.payload.activity)?.payload.activity ?? [];
  return {
    ...(mine?.payload.myTeam ? { gwinnett: view(mine.payload.myTeam.team, undefined, mine.payload.readAt, mine.payload.myTeam.players) } : {}),
    rosters: (league?.payload.teams ?? []).map((t) => view(t.team, t.teamId, league!.payload.readAt, t.players)),
    activity: activity.map((a) => ({ at: a.at, type: a.type, team: a.team, details: a.details })),
    // FODS's own payroll by year, from the same read as the roster (the ceiling test, audit B-64).
    ...(mine?.payload.myTeam?.financials?.["Total Payroll"] ? { payroll: mine.payload.myTeam.financials["Total Payroll"], payrollReadAt: mine.payload.readAt } : {}),
    ...(mine?.payload.myTeam ? { myTeam: mine.payload.myTeam } : {}),
  };
}

/** How old a desk read of the payroll the ceiling test may stand on (audit BUG-071): the bids' own limit, 30 hours. */
export const PAYROLL_MAX_AGE_MS = 30 * 3_600_000;

/**
 * Gwinnett's 2027 money for the pitches' ceiling test (audit BUG-071): FODS's payroll only from a desk read of the last
 * 30 hours (as the bids), the open bids, and the plan's tenders FODS does not carry yet (`plannedTendersNotOnPayroll`, as
 * the bids and the rival tracker count them). An offer that adds salary waits while the payroll is not known.
 */
export async function pitchMoney(db: Db, fods: Awaited<ReturnType<typeof fodsViews>>, input: { now: Date; season: number; moves?: unknown }): Promise<NonNullable<PickInput["money"]>> {
  const payroll = fods.payroll?.[String(input.season)];
  const heldBids = await openBidsHeld(db);
  const tenders = plannedTendersNotOnPayroll(input.moves, [fods.myTeam]);
  if (payroll === undefined) return { heldBids, tenders };
  const age = fods.payrollReadAt ? input.now.getTime() - Date.parse(fods.payrollReadAt) : Number.NaN;
  if (!(age <= PAYROLL_MAX_AGE_MS)) {
    const days = Math.floor(age / 86_400_000);
    const old = !Number.isFinite(age) ? "of an unknown time" : days >= 1 ? `${days} day${days === 1 ? "" : "s"} old` : `${Math.round(age / 3_600_000)} hours old`;
    return { heldBids, tenders, payrollNote: `the desk's last read of it is ${old}, past the 30 hours the bids allow` };
  }
  return { payroll2027: payroll, heldBids, tenders };
}

/**
 * What Gwinnett's open free-agent bids hold of the budget: each player's newest bid row that waits for Approve, waits
 * for its send or was confirmed on FODS, at its AAV. A bid that became a signing is in FODS's payroll too, so this can
 * count it twice: that only holds a pitch back, never lets one through.
 */
export async function openBidsHeld(db: Db): Promise<number> {
  const rows = await db
    .select({ payload: actions.payload, createdAt: actions.createdAt })
    .from(actions)
    .where(and(eq(actions.leagueId, GWINNETT), eq(actions.type, "fa_bid"), inArray(actions.status, ["awaiting_approval", "submitted", "confirmed"])));
  const newest = new Map<string, { at: number; aav: number }>();
  for (const r of rows) {
    const p = r.payload as { player?: unknown; aav?: unknown } | null;
    if (typeof p?.player !== "string" || typeof p.aav !== "number" || !(p.aav > 0)) continue;
    const at = new Date(r.createdAt).getTime();
    const key = nameKey(p.player);
    if (!newest.has(key) || newest.get(key)!.at < at) newest.set(key, { at, aav: p.aav });
  }
  return [...newest.values()].reduce((n, b) => n + b.aav, 0);
}

/**
 * Owners who have left the AAA Slack (the newest directory read). A batch carries the directory only when it changed
 * (audit P-04), so this takes the newest batch that has one, and only its `users` (audit O-02).
 */
async function goneUsers(db: Db): Promise<Set<string>> {
  const [row] = await db
    .select({ users: sql<SlackUser[] | string | null>`${snapshots.payload} -> 'users'` })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_SLACK_MESSAGES_KIND), sql`jsonb_exists(${snapshots.payload}, 'users')`))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const users = Array.isArray(row?.users) ? row.users : typeof row?.users === "string" ? (JSON.parse(row.users) as SlackUser[]) : [];
  return new Set(users.filter((u) => u.deleted).map((u) => u.id));
}

/* ------------------------------------------------------------ 1. pick and ask ------------------------------------------------------------ */

export interface PlanPitchesDeps {
  now: Date;
  notify: (p: { title: string; body: string; actionId: string; expiresAt?: Date }) => Promise<unknown>;
  arm?: (actionId: string, expiresAt: Date) => Promise<unknown>;
  warn?: (m: string, d?: Record<string, unknown>) => void;
  sheet?: TradeSheet;
  config?: TradeAgentConfig;
  /** Pick outside `PICK_HOURS` too (tests, a request by hand). */
  anyHour?: boolean;
  /** False when `SLACK_BASEBALL_SEND_TOKEN` is not set: each push then says an Approve waits for it. */
  sendReady?: boolean;
  /** The kept and core names and the ceiling (default: the two plan files, `loadTradeProtections`). */
  protect?: TradeProtections;
  /** The offseason plan's tenders for the ceiling test (default: leagues/baseball/offseason-moves.json; audit BUG-071). */
  offseasonMoves?: unknown;
}

/** The offseason plan file, for its tenders; unread, no planned tender is counted and the warning says so. */
function readOffseasonMoves(warn?: (m: string, d?: Record<string, unknown>) => void): unknown {
  try {
    return JSON.parse(readFileSync(repoFile(process.env.FA_OFFSEASON_MOVES || "leagues/baseball/offseason-moves.json"), "utf8"));
  } catch (e) {
    warn?.("baseball trade agent: the offseason plan's tenders were not read", { error: (e as Error).message });
    return undefined;
  }
}

/** The push's line while the send token is missing (Dec 16 2026: none was set, so no approved pitch could go). */
export const CANNOT_SEND = "Not sendable yet: the Gwinnett pitches token (SLACK_BASEBALL_SEND_TOKEN) is not on Trigger.dev, so an Approve waits until it is added (docs/SETUP.md §17).";

export interface PlanPitchesResult {
  note: string;
  recorded: string[];
  pushed: string[];
  result?: PickResult;
}

/** One pick run (see the module's header, step 1). Never sends anything. */
export async function planBaseballPitches(db: Db, deps: PlanPitchesDeps): Promise<PlanPitchesResult> {
  if (!(await gwinnettRegistered(db))) return { note: "the gwinnett league is not registered yet: no pitches", recorded: [], pushed: [] };
  // The deadline plan's pitches for today come first (its deal and last-call phases; docs/BASEBALL-DEADLINE.md).
  // On draft day the board's offers for another team's competitive-balance pick come before both (docs/BASEBALL-DRAFT-DAY.md).
  const today0 = pacificDay(deps.now);
  const sheet = withDraftPitches(withDeadlinePitches(deps.sheet ?? loadTradeSheet(), await deadlinePitches(db, deps.now), today0), await draftPitches(db, deps.now), today0);
  const config = deps.config ?? loadTradeAgentConfig();
  const recorded: string[] = [];
  const outcomes: string[] = [];
  const h = pacificHour(deps.now);
  let result: PickResult | undefined;
  if (deps.anyHour || (h >= PICK_HOURS[0] && h < PICK_HOURS[1])) {
    const rows = await pitchActions(db);
    const [talksSnap] = await latest<TalksSnapshot>(db, BASEBALL_TRADE_TALKS_KIND);
    const fods = await fodsViews(db);
    const today = pacificDay(deps.now);
    // Who is never offered, and the ceiling: unreadable, nothing is picked (never a pick without the list).
    let protect: TradeProtections | undefined;
    let unread: string | undefined;
    try {
      protect = deps.protect ?? loadTradeProtections();
    } catch (e) {
      unread = (e as Error).message;
      deps.warn?.("baseball trade agent: the kept and core names could not be read", { error: unread });
    }
    result = !protect
      ? { picks: [], skipped: [], stop: `the kept and core names could not be read (${unread}): nothing is pitched without them` }
      : pickPitches({
          sheet,
          config,
          now: deps.now,
          today,
          rows: toPitchRows(rows),
          talks: talksSnap?.payload.talks ?? [],
          ...(fods.gwinnett ? { gwinnett: fods.gwinnett } : {}),
          rosters: fods.rosters,
          goneUsers: await goneUsers(db),
          protect,
          money: await pitchMoney(db, fods, { now: deps.now, season: protect.season, moves: deps.offseasonMoves ?? readOffseasonMoves(deps.warn) }),
        });
    const sent = toSentPitches(rows);
    const picks: AgentSnapshot["picks"] = [];
    for (const p of result.picks) {
      const o = p.offer;
      const give = o.give.map((x) => x.name);
      const get = o.get.map((x) => x.name);
      // The owner's user id: Slack's conversations.open finds Kyle's DM with him (or opens one).
      const to = p.owner.slackUser;
      const toName = p.owner.slackName ?? `${o.team}'s owner`;
      const last = sent.filter((s) => s.team === o.team).map((s) => Date.parse(s.sentAt)).sort((a, b) => b - a)[0];
      const move: Move = { leagueId: GWINNETT, kind: "trade_pitch", subject: `Pitch ${p.line}`, counterparty: o.team, outgoing: give, valueDelta: o.gwinnettGainM ?? 0 };
      const facts = { ideaKey: o.key, source: o.source, priority: o.priority, give, get, gwinnettGainM: o.gwinnettGainM, partnerGainM: o.partnerGainM, neutralBalanceM: o.neutralBalanceM, message: p.text, to, sheetAsOf: sheet.asOf };
      const v = await decideAndRecord(db, move, {
        source: "baseball-trade-agent",
        // The run's own clock: quiet hours and the follow-up gap are judged at deps.now, not at whatever the machine's
        // clock says (the tests' fixed day failed in Kyle's real quiet hours, Dec 22 2026).
        now: deps.now,
        actionType: "trade_propose",
        facts,
        state: { messagesToCounterpartyToday: rows.filter((r) => r.payload.team === o.team && pacificDay(r.createdAt) === today).length, ...(last ? { lastMessageToCounterparty: new Date(last) } : {}) },
        ...(deps.warn ? { warn: deps.warn } : {}),
      });
      // Every pitch waits for Kyle's tap (his card: "Slack DM as you", each on his Approve), whatever the tier says.
      if (v.outcome !== "ask" && v.outcome !== "act" && v.outcome !== "veto") {
        picks.push({ key: o.key, team: o.team, line: p.line, text: p.text, to, outcome: v.outcome });
        outcomes.push(v.outcome);
        continue;
      }
      const draftPick = o.source === "draft" ? o.get.find((x) => x.pick)?.pick?.overall : undefined;
      const gains = `Gwinnett +$${(o.gwinnettGainM ?? 0).toFixed(1)}M, ${o.team} +$${(o.partnerGainM ?? 0).toFixed(1)}M of value (${draftPick ? "the draft day board, today" : `${o.source === "deadline" ? "the deadline plan" : "the trade finder"}, ${sheet.asOf}`})`;
      const workspace = baseballSlackConfig().workspace;
      const payload: PitchPayload = { channel: "slack-dm", to, teamId: o.teamId ?? o.team, team: o.team, text: p.text, ideaKey: o.key, give, get, toUser: p.owner.slackUser, toName, ...(workspace ? { workspace } : {}) };
      if (draftPick) payload.draftPick = draftPick;
      // A draft pick is made within hours: its Approve lasts only that long (and the send checks the room again).
      const rec = await recordPitch(db, { leagueId: GWINNETT, payload, day: today, outcome: "ask", now: deps.now, explanation: `${p.line}. ${gains}.`, actor: "baseball-trade-agent", ...(draftPick ? { expiresAt: new Date(deps.now.getTime() + DRAFT_PITCH_HOURS * 3_600_000) } : {}), ...(p.why ? { why: p.why } : {}) });
      if (v.journalId) await recordDecisionResult(db, v.journalId, rec.created ? `waiting for Kyle's Approve (move ${rec.action.id})` : `already recorded (move ${rec.action.id}, ${rec.action.status})`);
      if (rec.created) recorded.push(rec.action.id);
      picks.push({ key: o.key, team: o.team, line: p.line, text: p.text, to, outcome: "ask" });
      outcomes.push("ask");
    }
    await saveAgentSnapshot(db, deps.now, { at: deps.now.toISOString(), sheetAsOf: sheet.asOf, ...(result.stop ? { stop: result.stop } : {}), picks, skipped: result.skipped });
  }
  // The pushes: one per row waiting, once (a push no channel took is tried at the next run).
  const pushes = await pushWaitingPitches(db, { leagueId: GWINNETT, where: WHERE, now: deps.now, notify: deps.notify, ...(deps.arm ? { arm: deps.arm } : {}), ...(deps.sendReady === false ? { cannotSend: CANNOT_SEND } : {}) });
  for (const e of pushes.errors) deps.warn?.("baseball pitch push failed", { error: e });
  const note = !result
    ? `outside the pick hours${pushes.pushed.length ? `; ${pushes.pushed.length} pushed` : ""}`
    : result.stop
      ? `no pitches: ${result.stop}`
      : `${result.picks.length} pitch${result.picks.length === 1 ? "" : "es"} (${outcomes.join(", ") || "none"}), ${result.skipped.length} offers waiting${pushes.pushed.length ? `; ${pushes.pushed.length} pushed` : ""}`;
  return { note, recorded, pushed: pushes.pushed, ...(result ? { result } : {}) };
}

/** The pick run's snapshot, only when it says something new (the hourly runs would repeat it). */
async function saveAgentSnapshot(db: Db, now: Date, payload: AgentSnapshot): Promise<void> {
  const [prev] = await latest<AgentSnapshot>(db, BASEBALL_TRADE_AGENT_KIND);
  const same = (a: AgentSnapshot) => JSON.stringify([a.sheetAsOf, a.stop, a.picks, a.skipped]);
  if (prev && pacificDay(prev.fetchedAt) === pacificDay(now) && same(prev.payload) === same(payload)) return;
  await saveSnapshot(db, { source: "worker", kind: BASEBALL_TRADE_AGENT_KIND, periodKey: pacificDay(now), fetchedAt: now, payload });
}

/* ------------------------------------------------------------ 2. send ------------------------------------------------------------ */

/** Whether any Gwinnett pitch waits to be sent (the executor opens no Slack client otherwise). */
async function anySubmitted(db: Db): Promise<boolean> {
  const rows = await db.select({ id: actions.id }).from(actions).where(and(eq(actions.leagueId, GWINNETT), eq(actions.type, "trade_propose"), eq(actions.status, "submitted"))).limit(1);
  return rows.length > 0;
}

/**
 * Send Kyle's approved pitches (see the module's header, step 2). The token must be the AAA workspace's: a token of any
 * other workspace (the Hawks' above all) sends nothing, and the rows wait.
 */
export async function sendBaseballPitches(
  db: Db,
  deps: { now: Date; token: string | undefined; quietHoursPT?: readonly [number, number]; sender?: (token: string) => Pick<SlackSender, "sendDm" | "openDm"> & { whoami(): Promise<SlackIdentity> }; workspace?: string },
): Promise<PitchSendResult[]> {
  if (!(await gwinnettRegistered(db)) || !(await anySubmitted(db))) return [];
  const workspace = deps.workspace ?? baseballSlackConfig().workspace;
  let sender: ReturnType<NonNullable<typeof deps.sender>> | undefined;
  let noSender = "SLACK_BASEBALL_SEND_TOKEN is not set (docs/SETUP.md §17)";
  let teamId: string | undefined;
  if (deps.token) {
    const s = (deps.sender ?? ((t: string) => new SlackSender(t)))(deps.token);
    try {
      const who = await s.whoami();
      if (!workspace || who.teamId !== workspace) noSender = `SLACK_BASEBALL_SEND_TOKEN is for ${who.team ?? who.teamId}, not the AAA workspace: nothing sent (docs/SETUP.md §17)`;
      else {
        sender = s;
        teamId = who.teamId;
      }
    } catch (e) {
      noSender = `Slack refused SLACK_BASEBALL_SEND_TOKEN (${(e as Error).message}): nothing sent (docs/SETUP.md §17)`;
    }
  }
  const stale = baseballPitchCheck(db);
  return sendSubmittedPitches(db, sender as SlackSender | undefined, deps.now, {
    leagueId: GWINNETT,
    noSender,
    ...(teamId ? { workspace: teamId } : {}),
    ...(deps.quietHoursPT ? { quietHoursPT: deps.quietHoursPT } : {}),
    // A pitch for a draft pick goes only while the pick is still to be made (the newest draft board); every pitch, only
    // while the players it names are still where it put them and nobody has posted in that DM since (audit BUG-004).
    check: async (p, row) => (p.draftPick ? await draftPitchStillGood(db, deps.now, p.draftPick) : undefined) ?? (await stale(p, row)),
  });
}

/* ------------------------------------------------------------ 3. track ------------------------------------------------------------ */

export interface TrackTalksDeps {
  now: Date;
  /** Every stored message of the AAA Slack in the read's window (the hourly read's history and new ones). */
  messages: readonly SlackMessage[];
  /** Kyle's user id in the AAA workspace (the read token's `auth.test`). */
  me?: string;
  notify: (p: { title: string; body: string; actionId: string; postIds: string[] }) => Promise<unknown>;
  config?: TradeAgentConfig;
}

export interface TrackTalksResult {
  note: string;
  /** The posts the talks cover (each pitch and every message after it in its DM): the read's own DM push skips them. */
  handled: Set<string>;
  pushed: number;
  talks: Talk[];
}

/** Track each sent pitch's DM (see the module's header, step 3). */
export async function trackBaseballTalks(db: Db, deps: TrackTalksDeps): Promise<TrackTalksResult> {
  if (!(await gwinnettRegistered(db))) return { note: "not registered", handled: new Set(), pushed: 0, talks: [] };
  const config = deps.config ?? loadTradeAgentConfig();
  const sent = toSentPitches(await pitchActions(db));
  if (!sent.length) return { note: "no pitch sent yet", handled: new Set(), pushed: 0, talks: [] };
  const { activity } = await fodsViews(db);
  const talks = trackTalks(
    sent,
    deps.messages.map((m) => ({ id: m.id, channelId: m.channelId, ...(m.userId ? { userId: m.userId } : {}), ts: m.ts, at: m.at, text: m.text, ...(m.permalink ? { permalink: m.permalink } : {}) })),
    { now: deps.now, ...(deps.me ? { me: deps.me } : {}), quietAfterDays: config.quietAfterDays, activity },
  );
  const [prev] = await latest<TalksSnapshot>(db, BASEBALL_TRADE_TALKS_KIND);
  const told = new Set(prev?.payload.told ?? []);
  let pushed = 0;
  let failed = 0;
  for (const p of talkPushes(talks, told)) {
    try {
      await deps.notify({ title: p.title, body: p.body, actionId: p.actionId, postIds: p.postIds });
      for (const id of p.postIds) told.add(id);
      pushed += 1;
    } catch {
      failed += 1; // tried again at the next read
    }
  }
  const live = talkPostIds(talks);
  const payload: TalksSnapshot = { at: deps.now.toISOString(), talks, told: [...told].filter((id) => live.has(id)) };
  const same = (a: TalksSnapshot) => JSON.stringify([a.talks.map((t) => [t.actionId, t.status, t.open, t.replies.map((r) => r.id)]), a.told]);
  if (!prev || same(prev.payload) !== same(payload)) await saveSnapshot(db, { source: "worker", kind: BASEBALL_TRADE_TALKS_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload });
  const handled = new Set([...live, ...sent.map((s) => `${s.channel}:${s.ts}`)]);
  const open = talks.filter((t) => t.open).length;
  return { note: `${talks.length} talk${talks.length === 1 ? "" : "s"} (${open} open)${pushed ? `, ${pushed} answer${pushed === 1 ? "" : "s"} pushed` : ""}${failed ? `, ${failed} push${failed === 1 ? "" : "es"} failed` : ""}`, handled, pushed, talks };
}
