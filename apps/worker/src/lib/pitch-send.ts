/**
 * Trade pitches as moves (Kyle, Dec 6 2026: "i want you to send them but not say sent using claude"). A pitch the
 * autopilot lets go ahead (`ask`, `veto` or `act`) becomes a Hawks `trade_propose` row in the ledger, its payload the
 * exact message and where it goes (Kyle's DM with that owner); the idempotency key (league, day, type, payload) makes a
 * second row for the same message on the same day impossible. Every row waits for his Approve, whatever the tier in
 * `autopilot.json` says (audit S-03: a message goes out as Kyle only after his tap on that message; `veto` and `act`
 * are recorded as asks, and the sender refuses a row with no approve event of his).
 *
 * `sendSubmittedPitches` is the executor (run by `hawks-execute`, 9 AM-7 PM Pacific): one Slack post per approved row,
 * with the send token, re-read from Slack before it reads `confirmed`. A "sending" claim is written first (`claimNote`,
 * one winner under the row's lock: audit R-10), so two passes never both send and a pass that dies mid-send never sends
 * again: a later pass finds the claim and closes the row failed for Kyle to check. A send Slack never answered is
 * settled by the DM's re-read, else closed as "may have been sent" (audit B-08). A row Kyle cancelled, or that expired,
 * while its send was under way keeps that status; the ledger gets an event with what Slack shows, an exception that
 * holds nothing, and Kyle is told (audit B-06).
 */
import { type ActionType, kyleApproved } from "@fa/core";
import { type Db, type FirstStep, actions, WROTE_AFTER_END, claimNote, databaseNow, history, isPaused, recordIntent, recordNote, reportWriteAfterEnd, transition } from "@fa/db";
import { SLACK_DM_ID, SlackAuthError, SlackSender, type SentDm, retryableSlackError } from "@fa/connector-slack";
import { type LeagueTalk, conditionLine } from "@fa/planner";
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
/**
 * A claim older than this with no outcome is a pass that died mid-send (a send is at most four Slack calls of 20
 * seconds each); a younger one is another pass sending right now, and the row is left to it.
 */
export const SEND_CLAIM_STALE_MS = 3 * 60_000;
/** The exception (it holds nothing) for a message that went out although its row had ended (audit B-06). */
export const SENT_AFTER_END = WROTE_AFTER_END;
/**
 * How a journal row's result starts when a per-owner limit held a pitch (audit B-22: no row, no push that night): the
 * trade agent and the deadline board read it as not pitched, so it comes back once the limit allows.
 */
export const PITCH_HELD = "held:";
/**
 * How a journal row's result starts when its pitch found no one to send to (no DM, no owner on record): never in front
 * of Kyle or the other owner, so it is not pitched either and comes back once the owner can be reached (Dec 23 2026:
 * the Dec 21 Kuzma pitch to San Antonio was counted as tried and its target skipped).
 */
export const PITCH_NOT_SENT = "not sent:";
/** A journal row whose pitch never reached Kyle (a held limit or no recipient): the board and the agent try it again. */
export const neverPitched = (result: string | null | undefined) => !!result && (result.startsWith(PITCH_HELD) || result.startsWith(PITCH_NOT_SENT));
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
 * Where a pitch to a team goes, and to whom (audit Dec 22 2026, X-11: Kyle's own list now comes first, a DM with a
 * member who left or no longer owns the team is skipped, and the push names the person):
 * 1. Kyle's `owners` list in `leagues/hawks/slack.json` (his word): the one user id it names for the team, through
 *    Kyle's newest DM with him when there is one; two co-owners listed: the newest DM with one of them, else nobody.
 * 2. Else Kyle's newest DM with a member the league talk matched to the team, only while that member is still among
 *    the team's owners by the same rule (`ownerIds`: deleted members and bots are left out), when the talk lists them.
 *    A deactivated member's DM never (`goneIds`, audit BUG-054), even when the team lists no current member.
 * 3. Else a Slack member whose name the league talk matched to the team: the one, or with two or more (co-owners, as
 *    Boston, the Lakers and Portland have) the first listed (Kyle, Dec 28 2026: "it doesnt matter who runs them you can
 *    just say hi and team name"). With two or more, `shared` says so, wherever it goes, and the pitch opens with "Hi"
 *    and the team's name (`greetTeam`) rather than a person's.
 */
export function pitchRoute(teamId: string, talk: Pick<LeagueTalk, "posts"> & Partial<Pick<LeagueTalk, "teams">> | undefined, owners: Record<string, string> = {}): { to: string; toUser?: string; toName?: string; shared?: true } | undefined {
  const team = (talk?.teams ?? []).find((t) => t.teamId === teamId);
  const nameOf = (user: string | undefined) => (user ? team?.ownerNames?.[user] : undefined);
  const gone = new Set(team?.goneIds ?? []);
  const route = (to: string, user?: string, shared = false) => {
    const name = nameOf(user);
    return { to, ...(user ? { toUser: user } : {}), ...(name ? { toName: name } : {}), ...(shared ? { shared: true as const } : {}) };
  };
  const dms = (talk?.posts ?? []).filter((p) => p.channel.kind === "dm" && /^D[A-Z0-9]{6,12}$/.test(p.channel.id) && !(p.withUserId && gone.has(p.withUserId))).sort((a, b) => b.at.localeCompare(a.at));
  const listed = Object.entries(owners).filter(([k, t]) => t === teamId && /^[UW][A-Z0-9]{6,12}$/.test(k)).map(([k]) => k);
  if (listed.length) {
    const dm = dms.find((p) => p.withUserId && listed.includes(p.withUserId));
    if (dm) return route(dm.channel.id, dm.withUserId);
    return listed.length === 1 ? route(listed[0]!, listed[0]) : undefined;
  }
  // A DM's member must still be one of the team's owners when the talk lists them (a former owner whose Slack name
  // still carries the team, or a deactivated account, is not).
  const current = team?.ownerIds;
  const shared = (current?.length ?? 0) > 1;
  const dm = dms.find((p) => p.withTeamId === teamId && (!current || !p.withUserId || current.includes(p.withUserId)));
  if (dm) return route(dm.channel.id, dm.withUserId, shared);
  const named = current ?? [];
  if (named.length === 1) return route(named[0]!, named[0]);
  // Co-owners and no DM with either: the first listed (either one will do, Kyle's word).
  return named.length ? route(named[0]!, named[0], true) : undefined;
}

/** A pitch to a team with more than one owner opens with "Hi" and the team's name (Kyle, Dec 28 2026). */
export function greetTeam(text: string, team: string): string {
  const rest = /^[A-Z][a-z]/.test(text) ? `${text[0]!.toLowerCase()}${text.slice(1)}` : text;
  return `Hi ${team}, ${rest}`;
}

/** The newest post a talk holds (what a drafter reading it saw through, audit BUG-016), else when it was built. */
export function talkSeenThrough(talk: Partial<Pick<LeagueTalk, "posts" | "generatedAt">> | undefined): string | undefined {
  const newest = (talk?.posts ?? []).reduce<number>((n, p) => Math.max(n, Date.parse(p.at) || 0), 0);
  return newest > 0 ? new Date(newest).toISOString() : talk?.generatedAt;
}

/** Where a pitch to a team goes (`pitchRoute`'s address alone). */
export function pitchRecipient(teamId: string, talk: Pick<LeagueTalk, "posts"> & Partial<Pick<LeagueTalk, "teams">> | undefined, owners: Record<string, string> = {}): string | undefined {
  return pitchRoute(teamId, talk, owners)?.to;
}

/** A message cut at a word for a one-line summary ("…" when cut). */
const shortText = (t: string, n: number) => {
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const at = cut.lastIndexOf(" ");
  return `${(at > n / 2 ? cut.slice(0, at) : cut).replace(/[\s,.;:]+$/, "")}…`;
};

/**
 * Record a pitch the autopilot let through; returns the row and whether it is new. `seenThrough` is the newest post the
 * drafter read (ISO): the send's "answered since" check counts posts after it (audit BUG-016). It rides on the
 * explanation, never the payload, so it does not change the row's idempotency key.
 */
export async function recordPitch(db: Db, p: { payload: PitchPayload; day: string; outcome: "ask" | "veto" | "act"; dueAt?: Date; now: Date; explanation: string; actor?: string; tank?: TankCost; leagueId?: string; expiresAt?: Date; why?: string; condition?: string; seenThrough?: string }) {
  const season = Number(p.day.slice(0, 4));
  // An Approve is good for the day it was asked; a veto row's window ends at its due time plus the send window; a
  // pitch that goes stale sooner (a draft pick about to be made) says when.
  const expires = p.expiresAt ?? new Date((p.dueAt ?? p.now).getTime() + (p.outcome === "ask" ? 24 : 12) * 3_600_000);
  // The row's first step, in the insert's transaction; a row an earlier run left `proposed` takes it now (audit R-01).
  // Never submitted here (audit S-03): whatever the tier, a message as Kyle waits for his own Approve.
  const firstStep: FirstStep = {
    to: "awaiting_approval",
    actor: "notifier",
    note: `${p.payload.reply ? "reply to a counter" : p.payload.gm ? "the GM session's reply" : "trade pitch"}: Approve sends it as Kyle${p.outcome === "ask" ? "" : ` (the tier said ${p.outcome}; a message still waits for his tap)`}`,
  };
  const rec = await recordIntent(db, { leagueId: p.leagueId ?? HAWKS, period: { season, date: p.day }, type: TYPE, payload: p.payload, actor: p.actor ?? "trade-agent", explanation: { summary: p.payload.reply === "decline" || p.payload.gm === "offer_decline" ? `${pitchLabel(p.payload)}: decline` : p.payload.gm === "dm_reply" ? `${pitchLabel(p.payload)}: "${shortText(p.payload.text, 60)}"` : `${pitchLabel(p.payload)}: ${p.payload.give.join(" + ") || "nothing"} for ${p.payload.get.join(" + ") || "nothing"}`, text: p.condition && !p.explanation.includes(p.condition) ? `${p.explanation} ${conditionLine(p.condition)}` : p.explanation, message: p.payload.text, ...(p.tank ? { tank: p.tank } : {}), ...(p.why ? { why: p.why } : {}), ...(p.condition ? { condition: p.condition } : {}), ...(p.seenThrough ? { seenThrough: p.seenThrough } : {}) }, approvalExpiresAt: expires, note: `autopilot: ${p.outcome}`, firstStep });
  return rec;
}

export interface PitchSendResult {
  actionId: string;
  outcome: "confirmed" | "failed" | "skipped";
  note: string;
  /**
   * Whether the message reached Slack, for the push: "maybe" when Slack never answered and the re-read could not tell
   * (audit B-08: never worded as "not sent"). Absent on a skipped row.
   */
  sent?: "yes" | "no" | "maybe";
  /** The status the row had ended in when its send went through anyway (audit B-06): the push says so. */
  afterEnd?: string;
  /** A reply (to a counter, or the GM session's), not a pitch (for the outcome push's title). */
  reply?: boolean;
  /** An "Ask Memphis" DM (for the outcome push's title). */
  ask?: boolean;
}

/** The end of an outcome push's title: "sent", "not sent", "may have been sent: check the DM", "sent although you cancelled it". */
export function pitchOutcomeWords(r: Pick<PitchSendResult, "outcome" | "sent" | "afterEnd">): string {
  if (r.afterEnd) return r.afterEnd === "cancelled" ? "sent although you cancelled it" : `sent although it had ${r.afterEnd}`;
  if (r.sent === "maybe") return "may have been sent: check the DM";
  return r.sent === "yes" || r.outcome === "confirmed" ? "sent" : "not sent";
}

/**
 * Kyle's own Approve is on the row (audit S-03): a step to `submitted` made by him (the site, an alert link, Slack). The
 * check every executor shares (@fa/core `kyleApproved`, audit Dec 22 H-03).
 */
export const approvedByKyle = kyleApproved;

/**
 * The Hawks' send token, checked (audit Dec 22 2026, H-06, as the baseball sender does): Slack's `auth.test` once a pass,
 * and only when a Hawks message is waiting to go. A token for another workspace (the baseball league's above all) or one
 * Slack refuses gives no sender: the rows wait, each with the reason, and nothing is sent.
 */
export async function checkedHawksSender(
  db: Db,
  token: string | undefined,
  deps: { workspaceId?: string; notWorkspaces?: readonly string[]; make?: (token: string) => SlackSender },
): Promise<{ sender?: SlackSender; noSender?: string; workspace?: string }> {
  if (!token) return {};
  const waiting = await db.select({ id: actions.id }).from(actions).where(and(eq(actions.leagueId, HAWKS), inArray(actions.type, [...SEND_TYPES]), eq(actions.status, "submitted"))).limit(1);
  if (!waiting.length) return {};
  const s = (deps.make ?? ((t: string) => new SlackSender(t)))(token);
  try {
    const who = await s.whoami();
    if ((deps.notWorkspaces ?? []).includes(who.teamId) || (deps.workspaceId && who.teamId !== deps.workspaceId)) {
      return { noSender: `SLACK_SEND_TOKEN is for ${who.team ?? who.teamId}, not The Dynasty Association: nothing sent (docs/SETUP.md §15)` };
    }
    return { sender: s, workspace: who.teamId };
  } catch (e) {
    return { noSender: `Slack refused SLACK_SEND_TOKEN (${(e as Error).message}): nothing sent (docs/SETUP.md §15)` };
  }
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
      // A legal that holds only if their mid-level is unused says so before the tap (audit D-16).
      const condition = (a.explanation as { condition?: string } | null)?.condition;
      const tail = [condition ? conditionLine(condition) : undefined, tank?.line, why, deps.cannotSend].filter(Boolean).map((l) => `\n\n${l}`).join("");
      await deps.notify({ title: `${pitchLabel({ team: payload.team ?? "?", ...(payload.reply ? { reply: payload.reply } : {}), ...(payload.ask ? { ask: payload.ask } : {}), ...(payload.gm ? { gm: payload.gm } : {}) })}: approve to send`, body: `Approve sends this from ${deps.where ?? "your Slack"}, as you, to ${payload.ask ? (payload.toName ? `the commissioner (${payload.toName})` : "the commissioner") : (payload.toName ?? `${payload.team}'s owner`)}:\n\n${payload.text}${tail}`, actionId: a.id, ...(a.approvalExpiresAt ? { expiresAt: a.approvalExpiresAt } : {}) });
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
    /**
     * A last check of the row's own facts (a draft pick still to be made; the Hawks: a named player gone, the DM answered
     * since the draft, lib/pitch-checks.ts): a reason closes it expired, unsent.
     */
    check?: (payload: Partial<PitchPayload>, row: { id: string; createdAt: Date; seenThrough?: string }) => Promise<string | undefined>;
    /** How old a "sending" claim with no outcome must be to count as a pass that died (default `SEND_CLAIM_STALE_MS`). */
    claimStaleMs?: number;
  } = {},
): Promise<PitchSendResult[]> {
  const league = opts.leagueId ?? HAWKS;
  const staleMs = opts.claimStaleMs ?? SEND_CLAIM_STALE_MS;
  const rows = await db.select().from(actions).where(and(eq(actions.leagueId, league), inArray(actions.type, [...SEND_TYPES]), eq(actions.status, "submitted")));
  const out: PitchSendResult[] = [];
  for (const a of rows) {
    const payload = a.payload as Partial<PitchPayload>;
    if (payload.channel !== "slack-dm" || !payload.to || !payload.text) continue;
    const done = (outcome: PitchSendResult["outcome"], note: string, more: Pick<PitchSendResult, "sent" | "afterEnd"> = {}) =>
      out.push({ actionId: a.id, outcome, note, ...(outcome === "skipped" ? {} : { sent: outcome === "confirmed" ? ("yes" as const) : ("no" as const) }), ...more, ...(payload.reply || payload.gm ? { reply: true } : {}), ...(payload.ask ? { ask: true } : {}) });
    /** Close the row failed; a row that moved on meanwhile (his Reject) is left as it is and says nothing more. */
    const fail = async (note: string, more: Pick<PitchSendResult, "sent"> = {}) => {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor: ACTOR, note });
      done(r.ok ? "failed" : "skipped", r.ok ? note : `${note} (the row had already moved on)`, r.ok ? more : {});
    };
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
    const events = await history(db, a.id);
    // The floor under every tier (audit S-03): no Approve of Kyle's own on the row, no send.
    if (!approvedByKyle(events)) {
      await fail("no Approve from Kyle on this row: not sent (a message goes out as him only after his tap)");
      continue;
    }
    // A claim already on the row: another pass is sending it right now, or one died mid-send (then it may have gone
    // out: closed failed for Kyle to check, never sent again). "posted" first: the ledger reads the row as one that
    // may have reached the platform (`mayHaveReachedPlatform`).
    const held = async (at: Date) => {
      if ((await databaseNow(db)).getTime() - at.getTime() < staleMs) done("skipped", "another pass is sending it now");
      else await fail("posted or not, unknown: a pass stopped while sending, so it may have gone out and is not sent again; check the DM", { sent: "maybe" });
    };
    const earlier = events.find((e) => e.note === SENDING);
    if (earlier) {
      await held(new Date(earlier.at));
      continue;
    }
    // After the "sending" check: a row that may have gone out is closed failed for Kyle to check, whatever its facts.
    const seenThrough = (a.explanation as { seenThrough?: unknown } | null)?.seenThrough;
    const stale = opts.check ? await opts.check(payload, { id: a.id, createdAt: a.createdAt, ...(typeof seenThrough === "string" ? { seenThrough } : {}) }) : undefined;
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
    // The DM first, before the claim (audit R-22): opening it posts nothing, so a Slack that gives no answer or says to
    // slow down leaves the row approved for the next pass; a DM Slack refuses to open closes it, nothing sent.
    let channel = payload.to;
    if (!SLACK_DM_ID.test(channel)) {
      try {
        channel = await sender.openDm(payload.to);
      } catch (e) {
        if (retryableSlackError(e)) done("skipped", `Slack did not open the DM (${(e as Error).message}): nothing sent, tried again at the next pass`);
        else await fail(`Slack would not open the DM, nothing sent: ${(e as Error).message}${e instanceof SlackAuthError ? " (the send token)" : ""}`);
        continue;
      }
    }
    // The claim: one pass sends this row, ever (audit R-10). Two passes that both read no claim above get one winner.
    const claim = await claimNote(db, { actionId: a.id, status: "submitted", actor: ACTOR, note: SENDING });
    if (!claim.claimed) {
      if (claim.reason === "status-mismatch") done("skipped", "the row moved on before sending");
      else await held(claim.at);
      continue;
    }
    let sent: SentDm;
    try {
      sent = await sender.sendDm(channel, payload.text);
    } catch (e) {
      // Slack refused the post (`ok: false`, a 4xx): nothing went out. Closed failed, never retried blindly (hard rule 4).
      await fail(`Slack refused it, nothing sent: ${(e as Error).message}${e instanceof SlackAuthError ? " (the send token)" : ""}`);
      continue;
    }
    if (sent.verified) {
      const platformRef = `${sent.channel}:${sent.ts}`;
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: ACTOR, note: `sent to ${payload.team}, re-read from Slack${sent.note ? ` (${sent.note})` : ""}`, platformRef });
      if (r.ok) {
        done("confirmed", `sent to ${payload.team}`);
        continue;
      }
      // The row ended while the send was under way (his Reject, an expiry): Slack has the message all the same (B-06).
      const ended = r.reason === "status-mismatch" ? (r.current ?? "gone") : r.reason;
      const label = pitchLabel({ team: payload.team ?? "?", ...(payload.reply ? { reply: payload.reply } : {}), ...(payload.ask ? { ask: payload.ask } : {}), ...(payload.gm ? { gm: payload.gm } : {}) });
      const note = `${label}: sent to ${payload.team} although the row was ${ended}: the message is in the DM (${platformRef}), re-read from Slack. It cannot be unsent here; delete it in Slack or tell ${payload.toName ?? "the owner"} if you did not mean it.`;
      await reportWriteAfterEnd(db, { leagueId: league, actionId: a.id, actor: ACTOR, note, platformRef }).catch(() => undefined);
      done("failed", note, { sent: "yes", afterEnd: ended });
    } else if (sent.uncertain) {
      await fail(`posted, maybe: ${sent.note}. It may have been sent, so it is not sent again: check the DM with ${payload.toName ?? `${payload.team}'s owner`}`, { sent: "maybe" });
    } else {
      await fail(`posted to Slack (${sent.channel}:${sent.ts || "no ts"}) but the re-read did not confirm it (${sent.note}); not sent again: check the DM`, { sent: "maybe" });
    }
  }
  return out;
}
