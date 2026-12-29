/**
 * The counter-offer autopilot in the worker (Kyle, Dec 6 2026: "Counter-offer autopilot: when someone counters a pitch,
 * it drafts a short reply for your one tap"; "build them all"). After each hourly Slack read, an open trade conversation
 * in a DM whose newest offer is the other owner's, made after one of Kyle's (the trade agent's pitch or his own), and
 * not yet answered by him, is a counter (`countersDue`). Each gets one drafted reply (`@fa/planner` `draftCounterReply`:
 * accept, counter or decline, graded as the Brainstorm grades, the CBA's salary check, the untouchable list), judged by
 * `@fa/autopilot` decide (`trade_accept`, `trade_counter`, `offer_decline`; all at `approve`), and recorded as a Hawks
 * `trade_propose` row with the reply in its payload (`replyTo`, `reply`), waiting for his Approve. The push goes out at
 * once with Approve / Reject; his tap sends it from his Slack as him (`pitch-send.ts` `sendSubmittedPitches`, the send
 * token, re-read, never 11 PM-8 AM PT). One draft per counter ever: a second read finds the row by `replyTo`. Nothing
 * is sent without his tap.
 */
import { type Db, actions, recordDecisionResult, recordNote, snapshots } from "@fa/db";
import type { Move, MoveKind } from "@fa/autopilot";
import { type BrainstormInput, type CounterDraft, type LeagueTalk, type OfferRow, type SentOffer, type TradeOffer, draftCounterReply, gainOf, offerSummary, offerTime, pacificDay, teamShortName } from "@fa/planner";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { autopilotPolicy, decideAndRecord } from "./autopilot";
import type { HawksLeagueSnapshot } from "./hawks-league";
import { inquiryInput } from "./hawks-inquiries";
import { type PitchPayload, PITCH_PUSHED, recordPitch, talkSeenThrough } from "./pitch-send";
import { latestFinish, tradeTankCost } from "./hawks-tank";
import { type TankCost, tankGuardFacts } from "@fa/planner/nba-tank";
import type { FinishSnapshot } from "@fa/planner/nba-finish-odds";

const HAWKS = "hawks";
/** A counter read more than this long after it was posted gets no draft: it is old news, answered or not. */
export const COUNTER_MAX_AGE_MS = 48 * 3_600_000;
/** Drafts per read at most; the rest wait for the next read. */
export const MAX_COUNTER_DRAFTS = 3;
const DM_ID = /^D[A-Z0-9]{6,12}$/;

export interface CounterDue {
  row: OfferRow;
  /** Their counter. */
  offer: TradeOffer;
  /** Kyle's offer just before it in the conversation, when read. */
  pitched?: SentOffer;
  /** Kyle's DM with that owner: where the reply goes. */
  to: string;
}

/**
 * The counters waiting for a reply: an open row in a one-to-one DM whose newest offer is theirs, after an offer of
 * Kyle's there, with nothing from Kyle since and posted within `maxAgeMs`. Oldest first. A group DM is left out (the
 * send token posts to one owner's DM only).
 */
export function countersDue(talk: Pick<LeagueTalk, "offers" | "sent">, rows: readonly OfferRow[], now: Date, maxAgeMs = COUNTER_MAX_AGE_MS): CounterDue[] {
  const out: CounterDue[] = [];
  for (const row of rows) {
    if (row.status !== "open" || row.by !== "them" || row.thread.last.by !== "them") continue;
    if (row.thread.channel.kind !== "dm" || !DM_ID.test(row.thread.channel.id)) continue;
    const offers = row.thread.offers;
    const newest = offers[offers.length - 1]!;
    const mine = offers.slice(0, -1).filter((o) => o.by === "me");
    if (!mine.length) continue;
    if (now.getTime() - Date.parse(newest.at) > maxAgeMs) continue;
    const offer = (talk.offers ?? []).find((o) => o.id === newest.id);
    if (!offer || !offer.versions.length) continue;
    const pitched = (talk.sent ?? []).find((o) => o.id === mine[mine.length - 1]!.id);
    out.push({ row, offer, ...(pitched ? { pitched } : {}), to: row.thread.channel.id });
  }
  return out.sort((a, b) => Date.parse(a.offer.at) - Date.parse(b.offer.at));
}

/** The counters among `ids` that already have a reply row (any status): never drafted twice. */
export async function alreadyDrafted(db: Db, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db
    .select({ replyTo: sql<string>`${actions.payload}->>'replyTo'` })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "trade_propose"), inArray(sql<string>`${actions.payload}->>'replyTo'`, [...ids])));
  return new Set(rows.map((r) => r.replyTo));
}

const KIND: Record<CounterDraft["reply"], MoveKind> = { accept: "trade_accept", counter: "trade_counter", decline: "offer_decline" };
const clip = (t: string, n = 280) => {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
};

/** The push for one draft: their words, what Kyle offered, why this reply, and the exact message Approve sends. */
export function counterPush(d: CounterDue, draft: CounterDraft, teams: ReadonlyArray<{ name: string }> = [], tank?: TankCost): { title: string; body: string } {
  const team = teamShortName(d.row.thread.teamName, teams);
  const lines = [`${team} countered your offer (${offerTime(d.offer.at)}): "${clip(d.offer.text)}"`];
  if (d.pitched) lines.push(`You offered: ${offerSummary(d.pitched)}.`);
  lines.push(...draft.why);
  const v = draft.reply === "accept" ? draft.theirs : draft.ours;
  // The tank tracker's line when the trade was played out on the finish odds (Kyle, Dec 10 2026); else the old rule of thumb.
  if (tank && draft.reply !== "decline") lines.push(tank.line);
  else if (v && v.mePerGameToday > 0.5) lines.push(`It makes you better this season (${v.mePerGameToday.toFixed(2)}/g): you're playing for a bottom-3 finish.`);
  if (/\bcash\b/i.test(d.offer.text)) lines.push("They mention cash: G-League cash is no trade asset in this league (your Dec 6 call), so the draft leaves it out.");
  lines.push("", "Approve sends this from your Slack, as you:", `"${draft.message}"`, "", "Reject sends nothing; you can answer yourself any time.");
  const what = draft.reply === "accept" ? "accept" : draft.reply === "counter" ? "counter" : "decline";
  return { title: `${team} countered: ${what}? Approve to send`, body: lines.join("\n") };
}

export interface CounterRunDeps {
  now: Date;
  talk: LeagueTalk;
  rows: readonly OfferRow[];
  /** The stored league map (`hawks-league`); read when not given. */
  league?: HawksLeagueSnapshot;
  ruleset: Ruleset;
  /** The brainstorm's input; built from the stored reads (`inquiryInput`) when not given (tests pass one). */
  input?: BrainstormInput;
  teams?: ReadonlyArray<{ name: string }>;
  notify: (p: { title: string; body: string; actionId: string; expiresAt?: Date }) => Promise<unknown>;
  arm?: (actionId: string, expiresAt: Date) => Promise<unknown>;
  warn?: (m: string, d?: Record<string, unknown>) => void;
}

/**
 * Draft a reply for each counter due, record those the autopilot lets through behind Kyle's Approve, and push each.
 * Never throws for one counter: its failure is a note, and the next read tries it again (no row was recorded).
 */
export async function draftCounterReplies(db: Db, deps: CounterRunDeps): Promise<{ note: string; drafted: string[] }> {
  const due = countersDue(deps.talk, deps.rows, deps.now);
  if (!due.length) return { note: "", drafted: [] };
  const done = await alreadyDrafted(db, due.map((d) => d.offer.id));
  const todo = due.filter((d) => !done.has(d.offer.id)).slice(0, MAX_COUNTER_DRAFTS);
  if (!todo.length) return { note: "", drafted: [] };
  let input = deps.input;
  if (!input) {
    if (!deps.league) {
      const [row] = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, "hawks-league"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
      if (row) deps = { ...deps, league: row.payload as HawksLeagueSnapshot };
    }
    if (!deps.league) return { note: `; counters: ${todo.length} not drafted (no league map)`, drafted: [] };
    const built = await inquiryInput(db, deps.league, { now: deps.now, ruleset: deps.ruleset, talk: deps.talk });
    if (!built.input) return { note: `; counters: ${todo.length} not drafted (${built.note ?? "no brainstorm input"})`, drafted: [] };
    input = built.input;
  }
  const limits = autopilotPolicy().leagues[HAWKS]?.limits ?? {};
  const untouchable = [...new Set([...input.rules.untouchable, ...(limits.untouchable ?? [])])];
  const floor = limits.tradeValueFloor ?? 0;
  const drafted: string[] = [];
  const notes: string[] = [];
  let finish: FinishSnapshot | undefined;
  // The replies are drafted from this talk: a post in the DM after its newest one is not seen (audit BUG-016).
  const seenThrough = talkSeenThrough(deps.talk);
  for (const d of todo) {
    const team = d.row.thread.teamName;
    try {
      const unread = [...d.offer.unresolved.map((u) => u.text), ...d.offer.versions.flatMap((v) => v.unresolvedPicks.map((u) => u.text))];
      const draft = draftCounterReply(input, { teamId: d.row.thread.teamId, teamName: team, theirs: d.offer.versions, ...(d.pitched?.versions[0] ? { pitched: d.pitched.versions[0] } : {}), unread: [...new Set(unread)], untouchable, floor });
      if (!draft) {
        notes.push(`${team}: nothing to grade`);
        continue;
      }
      const v = draft.reply === "accept" ? draft.theirs : draft.ours;
      const verdict = v?.salary.verdict;
      // Its tank cost (the tank tracker): the trade the reply proposes or accepts, played out on the newest finish odds.
      let tank: TankCost | undefined;
      if (draft.reply !== "decline") {
        finish ??= await latestFinish(db).catch(() => undefined);
        try {
          tank = tradeTankCost({ finish, ruleset: deps.ruleset, teamId: d.row.thread.teamId, give: draft.give, get: draft.get });
        } catch (e) {
          deps.warn?.("counter reply: tank cost failed", { team, error: (e as Error).message });
        }
      }
      const move: Move = {
        leagueId: HAWKS,
        kind: KIND[draft.reply],
        subject: `Reply to ${team}: ${draft.message}`,
        counterparty: team,
        outgoing: draft.giveNames,
        ...(v ? { valueDelta: gainOf(v) } : {}),
        ...(tank ? { tank: tankGuardFacts(tank) } : {}),
        ...(draft.reply !== "decline" ? { legal: verdict === "legal" ? ("legal" as const) : verdict === "illegal" ? ("illegal" as const) : ("unclear" as const) } : {}),
      };
      const facts = { replyTo: d.offer.id, reply: draft.reply, message: draft.message, give: draft.giveNames, get: draft.getNames, why: draft.why, theirs: d.offer.text, ...(v ? { mePerGame: v.mePerGame, themPerGame: v.themPerGame } : {}), ...(tank ? { tank } : {}) };
      const verdictOf = await decideAndRecord(db, move, { source: "counter-autopilot", now: deps.now, actionType: "trade_propose", facts, ...(deps.warn ? { warn: deps.warn } : {}) });
      if (verdictOf.outcome !== "ask" && verdictOf.outcome !== "wait" && verdictOf.outcome !== "veto" && verdictOf.outcome !== "act") {
        notes.push(`${team}: ${verdictOf.outcome} (${verdictOf.reasons.at(-1) ?? verdictOf.tier})`);
        continue;
      }
      const payload: PitchPayload = { channel: "slack-dm", to: d.to, teamId: d.row.thread.teamId, team, text: draft.message, ideaKey: `reply:${d.offer.id}`, give: draft.giveNames, get: draft.getNames, replyTo: d.offer.id, reply: draft.reply };
      // Every reply waits for Kyle's tap, whatever the tier says ("for your one tap"): `act` and `veto` are asked too.
      const rec = await recordPitch(db, { payload, day: pacificDay(deps.now), outcome: "ask", now: deps.now, actor: "counter-autopilot", explanation: [...draft.why, ...(tank ? [tank.line] : [])].join(" "), ...(seenThrough ? { seenThrough } : {}), ...(tank ? { tank } : {}), ...(draft.condition ? { condition: draft.condition } : {}) });
      if (verdictOf.journalId) await recordDecisionResult(db, verdictOf.journalId, rec.created ? `waiting for Kyle's Approve (move ${rec.action.id})` : `already recorded (move ${rec.action.id}, ${rec.action.status})`);
      if (!rec.created) continue;
      const push = counterPush(d, draft, deps.teams, tank);
      const expiresAt = rec.action.approvalExpiresAt ?? new Date(deps.now.getTime() + 24 * 3_600_000);
      try {
        await deps.arm?.(rec.action.id, expiresAt);
        await deps.notify({ ...push, actionId: rec.action.id, expiresAt });
        await recordNote(db, { actionId: rec.action.id, status: "awaiting_approval", actor: "notifier", note: PITCH_PUSHED });
      } catch (e) {
        // The row waits; the 9 AM run pushes any reply whose push no channel took.
        notes.push(`${team}: push failed (${(e as Error).message})`);
      }
      drafted.push(rec.action.id);
    } catch (e) {
      notes.push(`${team}: ${(e as Error).message}`);
    }
  }
  const n = drafted.length;
  return { note: `; counters: ${n} repl${n === 1 ? "y" : "ies"} drafted${notes.length ? ` (${notes.join("; ")})` : ""}`, drafted };
}
