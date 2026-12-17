/**
 * Trade pitches as moves (Kyle, Dec 6 2026: "i want you to send them but not say sent using claude"). A pitch the
 * autopilot lets go ahead (`ask`, `veto` or `act`) becomes a Hawks `trade_propose` row in the ledger, its payload the
 * exact message and where it goes (Kyle's DM with that owner); the idempotency key (league, day, type, payload) makes a
 * second row for the same message on the same day impossible. `ask` waits for his Approve; `veto` and `act` are
 * submitted by the autopilot (a veto row at its due time, unless he taps Stop or Reject first).
 *
 * `sendSubmittedPitches` is the executor (run by `hawks-execute`, 9 AM-7 PM Pacific): one Slack post per approved row,
 * with the send token, re-read from Slack before it reads `confirmed`. A "sending" note is written first, so a pass that
 * dies mid-send never sends again: the next pass finds the note and closes the row failed for Kyle to check.
 */
import { AUTO_ACTOR, type ActionType } from "@fa/core";
import { type Db, actions, history, isPaused, recordIntent, recordNote, transition } from "@fa/db";
import { SlackAuthError, type SlackSender, type SentDm } from "@fa/connector-slack";
import type { LeagueTalk } from "@fa/planner";
import { inQuietHours, pacificHour } from "@fa/autopilot";
import { and, eq, inArray } from "drizzle-orm";
import type { TankCost } from "@fa/planner/nba-tank";

const HAWKS = "hawks";
const TYPE: ActionType = "trade_propose";
/**
 * The rows this executor sends: trade pitches and counter replies (`trade_propose`), and the admin desk's "Ask
 * Memphis" DM (`league_message`, Dec 8 2026; only behind Approve, which needs its own Approve level and tier).
 */
export const SEND_TYPES = ["trade_propose", "league_message"] as const satisfies readonly ActionType[];
const SENDING = "sending to Slack";
const ACTOR = "executor:slack";
/** The note on a row once its Approve push went out (the 9 AM run never pushes it again). */
export const PITCH_PUSHED = "pitch pushed to Kyle";
const PUSHED = PITCH_PUSHED;

export interface PitchPayload {
  channel: "slack-dm";
  /** Kyle's DM conversation with the owner (D…) or the owner's Slack user id (U…). */
  to: string;
  teamId: string;
  team: string;
  text: string;
  ideaKey: string;
  give: string[];
  get: string[];
  /**
   * A reply to another owner's counter (the counter-offer autopilot, Dec 7 2026; lib/counter-replies.ts): the post it
   * answers (`<channel>:<ts>`) and what it says. A pitch has neither.
   */
  replyTo?: string;
  reply?: "accept" | "counter" | "decline";
  /** An "Ask Memphis" DM (the league admin desk): the questions it asks, by `admin-desk.json` id. */
  ask?: string[];
  /**
   * A reply the daily GM session drafted (Dec 8 2026; lib/gm-session.ts): its kind. With `replyTo`, never `reply` (that
   * is the counter-offer autopilot's).
   */
  gm?: "dm_reply" | "trade_counter" | "trade_accept" | "offer_decline";
  /**
   * Gwinnett's pitches (the baseball trade agent, Dec 11 2026; lib/baseball-trades.ts): the Slack workspace the DM must
   * go out in (the executor refuses a send token for any other), the owner's user id and name for the push and the
   * reply tracker.
   */
  workspace?: string;
  toUser?: string;
  toName?: string;
  /**
   * A Gwinnett pitch for another team's competitive-balance pick (the draft day board, lib/baseball-draft.ts): its
   * overall number. Never sent once the pick is made (`sendSubmittedPitches`' `check`).
   */
  draftPick?: number;
}

/** "Reply to Denver's counter" for a reply, "Reply to Denver" for the GM session's, "Trade pitch to Denver" for a pitch. */
export const pitchLabel = (p: Pick<PitchPayload, "team" | "reply" | "ask" | "gm">) => (p.ask ? `Questions to the commissioner` : p.reply ? `Reply to ${p.team}'s counter` : p.gm ? `Reply to ${p.team}` : `Trade pitch to ${p.team}`);

/**
 * Where a pitch to a team goes: Kyle's newest DM conversation with that team's owner, as the league talk matched it,
 * else the owner's Slack user id from `leagues/hawks/slack.json` `owners` (Kyle's own list). None: the pitch is not
 * sent (never a guess at who owns a team).
 */
export function pitchRecipient(teamId: string, talk: Pick<LeagueTalk, "posts"> | undefined, owners: Record<string, string> = {}): string | undefined {
  const dms = (talk?.posts ?? []).filter((p) => p.channel.kind === "dm" && p.withTeamId === teamId && /^D[A-Z0-9]{6,12}$/.test(p.channel.id));
  const ids = new Set(dms.map((p) => p.channel.id));
  if (ids.size === 1) return [...ids][0];
  if (ids.size > 1) return [...dms].sort((a, b) => b.at.localeCompare(a.at))[0]!.channel.id;
  const users = Object.entries(owners).filter(([k, t]) => t === teamId && /^[UW][A-Z0-9]{6,12}$/.test(k)).map(([k]) => k);
  return users.length === 1 ? users[0] : undefined;
}

/** A message cut at a word for a one-line summary ("…" when cut). */
const shortText = (t: string, n: number) => {
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const at = cut.lastIndexOf(" ");
  return `${(at > n / 2 ? cut.slice(0, at) : cut).replace(/[\s,.;:]+$/, "")}…`;
};

/** Record a pitch the autopilot let through; returns the row and whether it is new. */
export async function recordPitch(db: Db, p: { payload: PitchPayload; day: string; outcome: "ask" | "veto" | "act"; dueAt?: Date; now: Date; explanation: string; actor?: string; tank?: TankCost; leagueId?: string; expiresAt?: Date; why?: string }) {
  const season = Number(p.day.slice(0, 4));
  // An Approve is good for the day it was asked; a veto row's window ends at its due time plus the send window; a
  // pitch that goes stale sooner (a draft pick about to be made) says when.
  const expires = p.expiresAt ?? new Date((p.dueAt ?? p.now).getTime() + (p.outcome === "ask" ? 24 : 12) * 3_600_000);
  const rec = await recordIntent(db, { leagueId: p.leagueId ?? HAWKS, period: { season, date: p.day }, type: TYPE, payload: p.payload, actor: p.actor ?? "trade-agent", explanation: { summary: p.payload.reply === "decline" || p.payload.gm === "offer_decline" ? `${pitchLabel(p.payload)}: decline` : p.payload.gm === "dm_reply" ? `${pitchLabel(p.payload)}: "${shortText(p.payload.text, 60)}"` : `${pitchLabel(p.payload)}: ${p.payload.give.join(" + ") || "nothing"} for ${p.payload.get.join(" + ") || "nothing"}`, text: p.explanation, message: p.payload.text, ...(p.tank ? { tank: p.tank } : {}), ...(p.why ? { why: p.why } : {}) }, approvalExpiresAt: expires, note: `autopilot: ${p.outcome}` });
  if (!rec.created) return rec;
  if (p.outcome === "ask") await transition(db, { actionId: rec.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier", note: `${p.payload.reply ? "reply to a counter" : p.payload.gm ? "the GM session's reply" : "trade pitch"}: Approve sends it as Kyle` });
  else if (p.outcome === "act") await transition(db, { actionId: rec.action.id, from: "proposed", to: "submitted", actor: AUTO_ACTOR, note: "trade pitch: the autopilot's tier sends it" });
  else await transition(db, { actionId: rec.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier", note: `trade pitch on veto: sent at ${p.dueAt?.toISOString()} unless Kyle stops it` });
  return rec;
}

export interface PitchSendResult {
  actionId: string;
  outcome: "confirmed" | "failed" | "skipped";
  note: string;
  /** A reply (to a counter, or the GM session's), not a pitch (for the outcome push's title). */
  reply?: boolean;
  /** An "Ask Memphis" DM (for the outcome push's title). */
  ask?: boolean;
}

/**
 * One push per pitch waiting for Kyle's Approve (Kyle, Dec 6 2026: "One tap per pitch"), once per row: the exact message,
 * who it goes to, and Approve / Reject. `arm` stores the wake token so his tap sends it at once (lib/wake.ts). A push no
 * channel took is not noted, so the next run tries again.
 */
export async function pushWaitingPitches(
  db: Db,
  deps: {
    notify: (p: { title: string; body: string; actionId: string; expiresAt?: Date }) => Promise<unknown>;
    arm?: (actionId: string, expiresAt: Date) => Promise<unknown>;
    now: Date;
    only?: "pitches" | "replies";
    /** The league whose rows are pushed (default the Hawks) and the Slack it goes from ("your AAA Slack"). */
    leagueId?: string;
    where?: string;
    /** A line after the message when an Approve cannot send yet (the send token is not set). */
    cannotSend?: string;
  },
): Promise<{ pushed: string[]; errors: string[] }> {
  const rows = await db.select().from(actions).where(and(eq(actions.leagueId, deps.leagueId ?? HAWKS), inArray(actions.type, [...SEND_TYPES]), eq(actions.status, "awaiting_approval")));
  const pushed: string[] = [];
  const errors: string[] = [];
  for (const a of rows) {
    const payload = a.payload as Partial<PitchPayload>;
    if (payload.channel !== "slack-dm" || !payload.text) continue;
    if ((deps.only === "pitches" && (payload.reply || payload.ask || payload.gm)) || (deps.only === "replies" && !payload.reply && !payload.gm)) continue;
    if (a.approvalExpiresAt && a.approvalExpiresAt < deps.now) {
      await transition(db, { actionId: a.id, from: "awaiting_approval", to: "expired", actor: "notifier", note: "not approved in time: not sent" });
      continue;
    }
    if ((await history(db, a.id)).some((e) => e.note === PUSHED)) continue;
    try {
      if (a.approvalExpiresAt) await deps.arm?.(a.id, a.approvalExpiresAt);
      // The tank tracker's line (Kyle, Dec 10 2026): a trade that would cost the bottom-3 finish says so before the tap.
      const tank = (a.explanation as { tank?: TankCost } | null)?.tank;
      // Why the agent picked it (Gwinnett's trade agent, round 2, Dec 16 2026) and whether a tap can send it yet.
      const why = (a.explanation as { why?: string } | null)?.why;
      const tail = [tank?.line, why, deps.cannotSend].filter(Boolean).map((l) => `\n\n${l}`).join("");
      await deps.notify({ title: `${pitchLabel({ team: payload.team ?? "?", ...(payload.reply ? { reply: payload.reply } : {}), ...(payload.ask ? { ask: payload.ask } : {}), ...(payload.gm ? { gm: payload.gm } : {}) })}: approve to send`, body: `Approve sends this from ${deps.where ?? "your Slack"}, as you, to ${payload.ask ? "the commissioner" : (payload.toName ?? `${payload.team}'s owner`)}:\n\n${payload.text}${tail}`, actionId: a.id, ...(a.approvalExpiresAt ? { expiresAt: a.approvalExpiresAt } : {}) });
      await recordNote(db, { actionId: a.id, status: "awaiting_approval", actor: "notifier", note: PUSHED });
      pushed.push(a.id);
    } catch (e) {
      errors.push(`${a.id}: ${(e as Error).message}`);
    }
  }
  return { pushed, errors };
}

/**
 * Send every approved pitch once. `sender` is undefined while `SLACK_SEND_TOKEN` is not set: the rows wait. Inside the
 * policy's quiet hours (11 PM-8 AM Pacific) an approved pitch waits for the next pass after they end.
 */
export async function sendSubmittedPitches(
  db: Db,
  sender: SlackSender | undefined,
  now: Date,
  opts: {
    quietHoursPT?: readonly [number, number];
    /** The league whose rows are sent (default the Hawks). */
    leagueId?: string;
    /** Why `sender` is undefined, for the rows' notes (default: the Hawks' token is not set). */
    noSender?: string;
    /** The workspace the sender's token is for (the caller checked it): a row naming another is never sent with it. */
    workspace?: string;
    /** A last check of the row's own facts (a draft pick still to be made): a reason closes it expired, unsent. */
    check?: (payload: Partial<PitchPayload>) => Promise<string | undefined>;
  } = {},
): Promise<PitchSendResult[]> {
  const league = opts.leagueId ?? HAWKS;
  const rows = await db.select().from(actions).where(and(eq(actions.leagueId, league), inArray(actions.type, [...SEND_TYPES]), eq(actions.status, "submitted")));
  const out: PitchSendResult[] = [];
  for (const a of rows) {
    const payload = a.payload as Partial<PitchPayload>;
    if (payload.channel !== "slack-dm" || !payload.to || !payload.text) continue;
    const done = (outcome: PitchSendResult["outcome"], note: string) => out.push({ actionId: a.id, outcome, note, ...(payload.reply || payload.gm ? { reply: true } : {}), ...(payload.ask ? { ask: true } : {}) });
    if (await isPaused(db, league, a.type)) {
      done("skipped", "paused");
      continue;
    }
    if (opts.quietHoursPT && inQuietHours(pacificHour(now), opts.quietHoursPT)) {
      done("skipped", "quiet hours: waits for the morning");
      continue;
    }
    if (a.approvalExpiresAt && a.approvalExpiresAt < now) {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "expired", actor: ACTOR, note: "approved too long ago: not sent" });
      done(r.ok ? "failed" : "skipped", "expired unsent");
      continue;
    }
    if ((await history(db, a.id)).some((e) => e.note === SENDING)) {
      const note = "a pass stopped while sending: it may have gone out, so it is not sent again; check the DM";
      await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor: ACTOR, note });
      done("failed", note);
      continue;
    }
    // After the "sending" check: a row that may have gone out is closed failed for Kyle to check, whatever its facts.
    const stale = opts.check ? await opts.check(payload) : undefined;
    if (stale) {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "expired", actor: ACTOR, note: `not sent: ${stale}` });
      done(r.ok ? "failed" : "skipped", `not sent: ${stale}`);
      continue;
    }
    if (sender && payload.workspace && payload.workspace !== opts.workspace) {
      done("skipped", `the send token is not for this row's Slack workspace (${payload.workspace}): not sent`);
      continue;
    }
    if (!sender) {
      done("skipped", opts.noSender ?? "SLACK_SEND_TOKEN is not set (docs/SETUP.md §15)");
      continue;
    }
    if (!(await recordNote(db, { actionId: a.id, status: "submitted", actor: ACTOR, note: SENDING }))) {
      done("skipped", "the row moved on before sending");
      continue;
    }
    let sent: SentDm;
    try {
      sent = await sender.sendDm(payload.to, payload.text);
    } catch (e) {
      // Slack refused the post: nothing went out. Closed failed, never retried blindly (hard rule 4).
      const note = `Slack refused it, nothing sent: ${(e as Error).message}${e instanceof SlackAuthError ? " (the send token)" : ""}`;
      await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor: ACTOR, note });
      done("failed", note);
      continue;
    }
    if (sent.verified) {
      await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: ACTOR, note: `sent to ${payload.team}, re-read from Slack`, platformRef: `${sent.channel}:${sent.ts}` });
      done("confirmed", `sent to ${payload.team}`);
    } else {
      const note = `Slack took it (${sent.channel}:${sent.ts || "no ts"}) but the re-read did not confirm it (${sent.note}); not sent again: check the DM`;
      await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor: ACTOR, note });
      done("failed", note);
    }
  }
  return out;
}
