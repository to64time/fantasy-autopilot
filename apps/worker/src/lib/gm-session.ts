/**
 * The daily GM session's intake (Kyle, Dec 8 2026: "lets do 1 and 3", 1 being the daily GM session; his cards "One tap
 * each, sent as you" and "Morning, about 9:15 AM PT"; docs/GM-SESSION.md). The Claude session writes its output as a
 * `gm-session-draft` snapshot and a `gm-session` read request; the quarter-hour pass starts `hawks-read`, which runs
 * this. Nothing the session wrote is trusted: every reply is checked against the newest stored talk (`checkGmReply`),
 * every trade is graded by the Brainstorm's own `gradeTrade` with the CBA's salary check and judged by `@fa/autopilot`
 * decide (Peterson untouchable, the value floor, illegal or unclear refused), an ask that costs the other team more
 * than `GM_REALISTIC_SLACK` a game is refused (Kyle, Dec 8 2026: the asks were "way too much"), and only then is the
 * reply a `trade_propose` row behind Kyle's Approve, pushed at once; his tap sends it from his Slack as him
 * (`pitch-send.ts`, never 11 PM-8 AM PT). The commissioner posts the session read as rulings join the admin desk's
 * Possible rulings for Kyle's Confirm. One `gm-session` record per draft, and one summary push.
 */
import { type Db, actions, recordDecisionResult, recordNote, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import type { Move, MoveKind, Policy } from "@fa/autopilot";
import {
  type AdminDesk,
  type BrainstormInput,
  GM_DRAFT_KIND,
  GM_REALISTIC_SLACK,
  GM_RECORD_KIND,
  type GmReply,
  type GmReplyResult,
  type GmRulingResult,
  type GmSession,
  type GmSessionRecord,
  MAX_GM_REPLIES,
  type LeagueTalk,
  type RulingCandidate,
  acceptMismatch,
  boundGmTimes,
  checkGmReply,
  gainOf,
  gmReplyPush,
  gmSummaryPush,
  gradeTrade,
  isCommissionerPost,
  openQuestions,
  pacificDay,
  parseGmSession,
  resolveAssets,
  rulingCandidatePush,
} from "@fa/planner";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { DESK_CANDIDATES_KIND, type DeskCandidatesSnapshot, adminDesk, latestCandidates } from "./admin-desk";
import { autopilotPolicy, decideAndRecord } from "./autopilot";
import { alreadyDrafted } from "./counter-replies";
import { inquiryInput } from "./hawks-inquiries";
import type { HawksLeagueSnapshot } from "./hawks-league";
import { PITCH_PUSHED, type PitchPayload, recordPitch } from "./pitch-send";

const HAWKS = "hawks";
const KEPT_CANDIDATES = 200;

export interface GmIntakeDeps {
  now: Date;
  ruleset: Ruleset;
  /** The request that carried the draft, for the record. */
  requestId?: string;
  /** The newest stored talk; read when not given. */
  talk?: LeagueTalk;
  /** The Brainstorm's input; built from the stored reads when a trade reply needs it (tests pass one). */
  input?: BrainstormInput;
  desk?: AdminDesk;
  /** The autopilot's policy (its untouchable list); the repo's file when not given. */
  policy?: Policy;
  /** A reply's Approve push (with its row), the Possible ruling's and the summary's. */
  notify: (p: { title: string; body: string; actionId?: string; path?: string; expiresAt?: Date; mode: "approve" | "info"; kind: string }) => Promise<unknown>;
  arm?: (actionId: string, expiresAt: Date) => Promise<unknown>;
  warn?: (m: string, d?: Record<string, unknown>) => void;
}

async function latestPayload<T>(db: Db, kind: string): Promise<T | undefined> {
  const [row] = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row?.payload as T | undefined;
}

/** The record already made from this draft, if any: a draft is taken once. */
async function recordFor(db: Db, draftId: string): Promise<GmSessionRecord | undefined> {
  const [row] = await db
    .select({ payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, GM_RECORD_KIND), sql`${snapshots.payload}->>'draftId' = ${draftId}`))
    .limit(1);
  return row?.payload as GmSessionRecord | undefined;
}

/** A row already waiting for Kyle's tap in that DM: one reply at a time per owner. */
async function waitingTo(db: Db, to: string): Promise<string | undefined> {
  const [row] = await db
    .select({ id: actions.id })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "trade_propose"), eq(actions.status, "awaiting_approval"), sql`${actions.payload}->>'to' = ${to}`))
    .limit(1);
  return row?.id;
}

const KIND: Record<GmReply["kind"], MoveKind> = { dm_reply: "dm_reply", trade_counter: "trade_counter", trade_accept: "trade_accept", offer_decline: "offer_decline" };

/**
 * Take one draft: check it, record and push what passes, store the record, push the summary. Throws only when the draft
 * itself cannot be read (the request then fails with the reason, and the next session sees it).
 */
export async function runGmIntake(db: Db, draftId: string | null | undefined, deps: GmIntakeDeps): Promise<{ note: string; record: GmSessionRecord }> {
  if (!draftId) throw new Error("a gm-session request names its draft snapshot as its target");
  const [draft] = await db.select({ kind: snapshots.kind, leagueId: snapshots.leagueId, payload: snapshots.payload }).from(snapshots).where(eq(snapshots.id, draftId)).limit(1);
  if (!draft || draft.kind !== GM_DRAFT_KIND || draft.leagueId !== HAWKS) throw new Error(`no ${GM_DRAFT_KIND} snapshot ${draftId} for the Hawks`);
  const was = await recordFor(db, draftId);
  if (was) return { note: `already taken at ${was.intakeAt}`, record: was };
  const parsed = parseGmSession(draft.payload);
  if (!parsed.session) throw new Error(`the GM session's output was refused whole: ${parsed.errors.slice(0, 6).join("; ")}`);
  const talk = deps.talk ?? (await latestPayload<LeagueTalk>(db, "hawks-league-talk"));
  const posts = talk?.posts ?? [];
  // The hand-off's times are held to the clock and the stored talk (audit B-46).
  const times = boundGmTimes(parsed.session, deps.now, posts);
  if (times.refuse.length) throw new Error(`the GM session's output was refused whole: ${times.refuse.join("; ")}`);
  const session = times.session;
  const listed = (deps.policy ?? autopilotPolicy()).leagues[HAWKS]?.limits.untouchable ?? [];

  const replies: GmReplyResult[] = [];
  let input = deps.input;
  let inputNote: string | undefined;
  const brainstorm = async (): Promise<BrainstormInput | undefined> => {
    if (input || inputNote) return input;
    const league = await latestPayload<HawksLeagueSnapshot>(db, "hawks-league");
    if (!league) {
      inputNote = "no league map stored";
      return undefined;
    }
    const built = await inquiryInput(db, league, { now: deps.now, ruleset: deps.ruleset, ...(talk ? { talk } : {}) });
    input = built.input;
    if (!input) inputNote = built.note ?? "no brainstorm input";
    return input;
  };

  for (const conv of session.conversations) {
    const reply = conv.reply;
    if (!reply) continue;
    const base = { conv: conv.conv, replyTo: reply.replyTo, kind: reply.kind, text: reply.text, ...(conv.team ? { team: conv.team } : {}) };
    const refuse = (reasons: string[]) => replies.push({ ...base, status: "refused", reasons });
    if (replies.filter((r) => r.status === "drafted").length >= MAX_GM_REPLIES) {
      refuse([`${MAX_GM_REPLIES} replies already drafted this session`]);
      continue;
    }
    try {
      // The words are checked against the protected list and the two rosters (audit S-02).
      const post = posts.find((p) => p.id === reply.replyTo);
      const map = await brainstorm();
      const them0 = map?.teams.find((t) => t.teamId === post?.withTeamId);
      const rosterNames = map && them0 ? [...map.me.players, ...them0.players].map((p) => p.name) : undefined;
      const untouchable = [...new Set([...listed, ...(map?.rules.untouchable ?? [])])];
      const check = checkGmReply(conv, reply, posts, deps.now, { untouchable, offers: talk?.offers ?? [], ...(rosterNames ? { rosterNames } : {}) });
      if (!check.ok || !check.to || !check.teamId || !check.post) {
        refuse(check.reasons);
        continue;
      }
      const team = check.team || conv.team || "their team";
      const done = await alreadyDrafted(db, [reply.replyTo]);
      if (done.size) {
        replies.push({ ...base, team, status: "duplicate", reasons: ["a reply to that post was already drafted (the counter-offer autopilot or an earlier session)"] });
        continue;
      }
      const waiting = await waitingTo(db, check.to);
      if (waiting) {
        replies.push({ ...base, team, status: "duplicate", actionId: waiting, reasons: ["a reply to this owner is already waiting for Kyle's tap"] });
        continue;
      }

      // A trade is graded here, never taken from the session's words.
      let grade: GmReplyResult["grade"];
      let move: Move = { leagueId: HAWKS, kind: KIND[reply.kind], subject: `GM reply to ${team}: ${reply.text}`, counterparty: team };
      let giveNames: string[] = [];
      let getNames: string[] = [];
      if (reply.kind === "trade_counter" || reply.kind === "trade_accept") {
        if (reply.kind === "trade_accept") {
          const why = acceptMismatch(reply, talk?.offers ?? []);
          if (why) {
            refuse([why]);
            continue;
          }
        }
        const inp = await brainstorm();
        if (!inp) {
          refuse([`not graded: ${inputNote ?? "no brainstorm input"}`]);
          continue;
        }
        const them = inp.teams.find((t) => t.teamId === check.teamId);
        if (!them) {
          refuse([`${team} is not in the Brainstorm's league map`]);
          continue;
        }
        const give = resolveAssets(reply.give, [...inp.me.players, ...inp.me.picks]);
        const get = resolveAssets(reply.get, [...them.players, ...them.picks]);
        const unread = [...give.missing, ...get.missing].map((n) => `${n} (not found)`).concat([...give.ambiguous, ...get.ambiguous].map((n) => `${n} (two fit)`));
        if (unread.length) {
          refuse([`names not matched on the two rosters, never guessed: ${unread.join(", ")}`]);
          continue;
        }
        const g = gradeTrade(inp, { teamId: check.teamId, give: give.ids, get: get.ids, label: "theirs" });
        const v = g.version;
        if (!v) {
          refuse([`the trade could not be graded${g.missing.length ? ` (${g.missing.join(", ")})` : ""}`]);
          continue;
        }
        grade = { mePerGame: gainOf(v), themPerGame: v.themPerGame, salary: `${v.salary.verdict}${v.salary.note ? ` (${v.salary.note})` : ""}`, ...(v.salary.condition ? { condition: v.salary.condition } : {}) };
        giveNames = v.giveNames;
        getNames = v.getNames;
        if (reply.kind === "trade_counter" && v.themPerGame < -GM_REALISTIC_SLACK) {
          replies.push({ ...base, team, status: "refused", grade, reasons: [`it asks too much: they lose ${Math.abs(v.themPerGame).toFixed(2)} a game by our numbers (the line is ${GM_REALISTIC_SLACK}; Kyle, Dec 8: realistic asks)`] });
          continue;
        }
        move = { ...move, outgoing: v.giveNames, valueDelta: gainOf(v), legal: v.salary.verdict === "legal" ? "legal" : v.salary.verdict === "illegal" ? "illegal" : "unclear" };
      }

      const facts = { replyTo: reply.replyTo, kind: reply.kind, message: reply.text, give: giveNames, get: getNames, read: conv.read, ...(grade ? { grade } : {}), draftId };
      const verdict = await decideAndRecord(db, move, { source: "gm-session", now: deps.now, actionType: "trade_propose", facts, ...(deps.warn ? { warn: deps.warn } : {}) });
      if (verdict.outcome !== "ask" && verdict.outcome !== "wait" && verdict.outcome !== "veto" && verdict.outcome !== "act") {
        replies.push({ ...base, team, status: "refused", ...(grade ? { grade } : {}), reasons: [`autopilot: ${verdict.outcome} (${verdict.reasons.at(-1) ?? verdict.tier})`] });
        continue;
      }
      const payload: PitchPayload = { channel: "slack-dm", to: check.to, teamId: check.teamId, team, text: reply.text, ideaKey: `gm:${reply.replyTo}`, give: giveNames, get: getNames, replyTo: reply.replyTo, gm: reply.kind };
      // Every GM reply waits for Kyle's tap, whatever the tier says ("One tap each, sent as you").
      // The session's words were drafted from the talk it read through `readThrough` (bounded above): a post in the DM
      // after it is one the session never saw, and the send refuses it (audit BUG-016).
      const rec = await recordPitch(db, { payload, day: pacificDay(deps.now), outcome: "ask", now: deps.now, actor: "gm-session", explanation: [conv.read, reply.why].filter(Boolean).join(" "), seenThrough: session.readThrough, ...(grade?.condition ? { condition: grade.condition } : {}) });
      if (verdict.journalId) await recordDecisionResult(db, verdict.journalId, rec.created ? `waiting for Kyle's Approve (move ${rec.action.id})` : `already recorded (move ${rec.action.id}, ${rec.action.status})`);
      if (!rec.created) {
        replies.push({ ...base, team, status: "duplicate", actionId: rec.action.id, reasons: ["the same reply was recorded today"] });
        continue;
      }
      replies.push({ ...base, team, status: "drafted", actionId: rec.action.id, reasons: verdict.reasons, ...(grade ? { grade } : {}) });
      const push = gmReplyPush({ team, post: check.post, conversation: conv, reply, ...(grade ? { grade } : {}), ...(check.offer ? { offer: check.offer } : {}) });
      const expiresAt = rec.action.approvalExpiresAt ?? new Date(deps.now.getTime() + 24 * 3_600_000);
      try {
        await deps.arm?.(rec.action.id, expiresAt);
        await deps.notify({ ...push, actionId: rec.action.id, expiresAt, mode: "approve", kind: "gm-reply" });
        await recordNote(db, { actionId: rec.action.id, status: "awaiting_approval", actor: "notifier", note: PITCH_PUSHED });
      } catch (e) {
        // The row waits on the to-do; the 9 AM run's pitch pushes take any reply no channel took.
        deps.warn?.("gm reply push failed", { actionId: rec.action.id, error: (e as Error).message });
      }
    } catch (e) {
      refuse([`failed: ${(e as Error).message.slice(0, 200)}`]);
    }
  }

  const rulings = await takeRulings(db, session, posts, deps);
  const record: GmSessionRecord = { draftId, ...(deps.requestId ? { requestId: deps.requestId } : {}), intakeAt: deps.now.toISOString(), session, replies, rulings, pushed: false, ...(times.notes.length ? { timeNotes: times.notes } : {}) };
  try {
    await deps.notify({ ...gmSummaryPush(record, deps.now), mode: "info", kind: "gm-session", expiresAt: new Date(deps.now.getTime() + 86_400_000) });
    record.pushed = true;
  } catch (e) {
    deps.warn?.("gm summary push failed", { error: (e as Error).message });
  }
  await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: GM_RECORD_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload: record });
  const n = (s: GmReplyResult["status"]) => replies.filter((r) => r.status === s).length;
  const note = `GM session: ${session.conversations.length} conversation(s) read; replies ${n("drafted")} drafted, ${n("refused")} refused, ${n("duplicate")} already there; rulings ${rulings.filter((r) => r.status === "added").length} added`;
  return { note, record };
}

/**
 * The rulings the session read: each a commissioner post in the talk, in a place where he rules, touching an open
 * question (by id). New ones join the admin desk's Possible rulings with the session's read, pushed once; the hourly
 * words match never finds them twice (same post id).
 */
async function takeRulings(db: Db, session: GmSession, posts: LeagueTalk["posts"], deps: GmIntakeDeps): Promise<GmRulingResult[]> {
  if (!session.rulings.length) return [];
  const out: GmRulingResult[] = [];
  try {
    const desk = deps.desk ?? adminDesk();
    const open = new Set(openQuestions(desk).map((q) => q.id));
    const was = await latestCandidates(db);
    const known = new Set(was.candidates.map((c) => c.postId));
    const added: RulingCandidate[] = [];
    for (const r of session.rulings) {
      const post = posts.find((p) => p.id === r.postId);
      const reasons: string[] = [];
      if (!post) reasons.push("not in the stored talk");
      else if (!isCommissionerPost(post, desk)) reasons.push("not the commissioner's post in a channel where he rules or a DM");
      const ids = r.questionIds.filter((id) => open.has(id));
      if (!ids.length) reasons.push(`no open question among ${r.questionIds.join(", ")}`);
      if (reasons.length || !post) {
        out.push({ postId: r.postId, status: "refused", reasons });
        continue;
      }
      if (known.has(r.postId)) {
        out.push({ postId: r.postId, status: "known", reasons: ["already a Possible ruling"] });
        continue;
      }
      known.add(r.postId);
      added.push({
        postId: post.id,
        at: post.at,
        author: post.author,
        where: post.channel.kind === "dm" || post.channel.kind === "group-dm" ? "DM" : `#${(post.channel.name ?? post.channel.id).replace(/^#/, "")}`,
        text: post.text,
        ...(post.permalink ? { permalink: post.permalink } : {}),
        questionIds: ids,
        by: "gm-session",
        read: r.read,
      });
      out.push({ postId: r.postId, status: "added", reasons: [] });
    }
    if (added.length) {
      const pushed: string[] = [];
      for (const c of added) {
        try {
          const p = rulingCandidatePush(c, desk);
          await deps.notify({ ...p, mode: "info", kind: "possible-ruling", expiresAt: new Date(deps.now.getTime() + 3 * 86_400_000) });
          pushed.push(c.postId);
        } catch (e) {
          deps.warn?.("possible ruling push failed", { postId: c.postId, error: (e as Error).message });
        }
      }
      await saveSnapshot(db, {
        leagueId: HAWKS,
        source: "worker",
        kind: DESK_CANDIDATES_KIND,
        periodKey: pacificDay(deps.now),
        fetchedAt: deps.now,
        payload: { candidates: [...was.candidates, ...added].slice(-KEPT_CANDIDATES), pushed: [...was.pushed, ...pushed].slice(-KEPT_CANDIDATES) } satisfies DeskCandidatesSnapshot,
      });
    }
  } catch (e) {
    for (const r of session.rulings) if (!out.some((o) => o.postId === r.postId)) out.push({ postId: r.postId, status: "refused", reasons: [`failed: ${(e as Error).message.slice(0, 200)}`] });
  }
  return out;
}

/** The GM sessions since a moment, newest first (the site and the weekly report). */
export async function recentGmRecords(db: Db, since: Date): Promise<Array<{ day: string; record: GmSessionRecord }>> {
  const rows = await db
    .select({ periodKey: snapshots.periodKey, payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, GM_RECORD_KIND), gte(snapshots.fetchedAt, since)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(20);
  return rows.map((r) => ({ day: r.periodKey ?? "", record: r.payload as GmSessionRecord }));
}
