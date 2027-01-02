/**
 * The trade agent, v1 (Phase 2 of the autopilot, Dec 6 2026; Kyle's pick "Foundation + Hawks deadline run"): each night,
 * after the brainstorm is saved, the best few ideas become pitches, each with the Slack message it would send, and each
 * goes through `@fa/autopilot` decide and into the journal. `trade_pitch` is at `approve` (Kyle, Dec 6 2026: "i want you
 * to send them but not say sent using claude"; card "One tap per pitch"): a pitch it lets through becomes a
 * `trade_propose` row waiting for his Approve (`pitch-send.ts`), pushed at the next morning's Hawks run, and sent as him
 * in his DM with that owner once he taps it. A pitch to a team whose owner's DM is not known is logged, never guessed.
 */
import { type Move, type Policy, decide, inQuietHours, pacificHour, quietEnds } from "@fa/autopilot";
import { type Db, actions, autopilotDecisions, histories, mayHaveReachedPlatform, recordDecisionResult } from "@fa/db";
import { type BrainstormIdea, type DeadlineBoardTarget, type LeagueTalk, type Scouting, nbaNameKey, pacificDay, scoutingBonus, scoutingLine } from "@fa/planner";
import { parsePickTermLabel } from "@fa/rules";
import { and, eq, gte, inArray } from "drizzle-orm";
import { type TankCost, tankCostOfView, tankGuardFacts } from "@fa/planner/nba-tank";
import { autopilotPolicy, decideAndRecord } from "./autopilot";
import { PITCH_HELD, PITCH_NOT_SENT, type PitchPayload, greetTeam, neverPitched, pitchRoute, recordPitch, talkSeenThrough } from "./pitch-send";
import type { BrainstormSnapshot } from "./hawks-brainstorm";
import { tankGuard } from "./hawks-tank";

/**
 * The DM a pitch sends, short and to the point (Kyle, Dec 6 2026: "when you send the message i want them to be short and
 * to the point"): one question, the trade and nothing else.
 */
export function pitchMessage(v: { giveNames: readonly string[]; getNames: readonly string[]; withheld?: { name: string; amount: number }; deal?: { name: string; text: string } }): string {
  const whose = v.withheld && v.giveNames.length === 1 && nbaNameKey(v.giveNames[0]!) === nbaNameKey(v.withheld.name) ? "his" : `${v.withheld?.name}'s`;
  const keep = v.withheld ? `, with me keeping $${(v.withheld.amount / 1e6).toFixed(1)}M of ${whose} salary` : "";
  // His deal beside his name (Kyle, Dec 21 2026, on Kuzma: say "his deal" in what goes out about him).
  const give = v.giveNames.map((n) => (v.deal && nbaNameKey(n) === nbaNameKey(v.deal.name) ? `${n} (${v.deal.text})` : n));
  // A swap they give says who takes which pick (protected picks read as written: "2028 1st (PHI) top-5 protected, else ...").
  const get = v.getNames.map((n) => {
    const t = parsePickTermLabel(n);
    return t?.kind === "swap" ? `a ${t.pick.year} ${t.pick.round === 1 ? "1st" : "2nd"}-round swap (I take the better of your ${t.pick.from} pick and my ${t.with.from} pick)` : n;
  });
  return `Would you do ${give.join(" + ")} for ${get.join(" + ")}${keep}?`;
}

const HAWKS = "hawks";
/** Pitches a night, each to a different team about a different player. */
export const PITCHES_PER_NIGHT = 3;
/** An idea pitched (or logged) is not pitched again for this many days. */
export const REPITCH_DAYS = 7;

export interface Pitch {
  ideaKey: string;
  /** "deadline": a target of the deadline plan (lib/hawks-deadline.ts); else the brainstorm's kind. */
  kind: BrainstormIdea["kind"] | "deadline";
  team: string;
  teamId: string;
  focus: string;
  give: string[];
  get: string[];
  mePerGame: number;
  themPerGame: number;
  legal: "legal" | "illegal" | "unclear";
  message: string;
  line: string;
  /** Its effect on the tank (Kyle, Dec 10 2026, the tank tracker): from the idea's lottery effect, when played out. */
  tank?: TankCost;
  /** Its legal holds only if their mid-level is unused (`SalaryVerdict.condition`): the push says so (audit D-16). */
  condition?: string;
}

/**
 * The version a pitch sends (Kyle, Dec 8 2026: "the trades you keep asking for are way to much"; his card "Apply all
 * five fixes"): the walk-away, the version that leaves them the most while the Hawks still gain, else the expected.
 * The ask and the expected are even by our own model, and our model likes our players more than other owners do.
 */
export function pitchVersion(i: BrainstormIdea) {
  return i.versions.find((v) => v.label === "walk-away") ?? i.versions.find((v) => v.label === "expected") ?? i.versions[0];
}

/**
 * Tonight's pitches: the ideas by score, each in its `pitchVersion`, a gain for the Hawks and a gain for them, the
 * salary judged legal, one per team and one per player, none pitched in the last `REPITCH_DAYS` days. An idea that
 * hurts the tank (the tank tracker's guard, Kyle, Dec 10 2026: the Hawks play for a bottom-3 finish) goes only after
 * every idea that does not, and its push says so. `aim` (the scouting reports, Kyle, Dec 27 2026: "used to aim your
 * trade pitches"; `scoutingBonus`) adds each team's nudge to the score: at most half a point a game either way, so a
 * team that asked about our player or buys what we sell comes first among close ideas, and one that just passed waits.
 */
export function pickPitches(ideas: readonly BrainstormIdea[], recentKeys: ReadonlySet<string>, n = PITCHES_PER_NIGHT, taken: { teams?: ReadonlySet<string>; players?: ReadonlySet<string> } = {}, guard = tankGuard(), aim: ReadonlyMap<string, number> = new Map()): Pitch[] {
  const out: Pitch[] = [];
  const teams = new Set<string>(taken.teams);
  const players = new Set<string>();
  const cost = new Map(ideas.map((i) => [i, tankCostOfView(i.lottery, guard)]));
  const hurts = (i: BrainstormIdea) => (cost.get(i)?.hurts ? 1 : 0);
  const ranked = (i: BrainstormIdea) => i.score + (aim.get(i.teamId) ?? 0);
  for (const i of [...ideas].sort((a, b) => hurts(a) - hurts(b) || ranked(b) - ranked(a))) {
    if (out.length >= n) break;
    const v = pitchVersion(i);
    if (!v || recentKeys.has(i.key) || teams.has(i.teamId) || players.has(i.focus.id) || taken.players?.has(nbaNameKey(i.focus.name))) continue;
    if (!(v.mePerGame > 0) || !(v.themPerGame > 0)) continue;
    if (v.salary.verdict !== "legal") continue;
    teams.add(i.teamId);
    players.add(i.focus.id);
    out.push({
      ideaKey: i.key,
      kind: i.kind,
      team: i.teamName,
      teamId: i.teamId,
      focus: i.focus.name,
      give: v.giveNames,
      get: v.getNames,
      mePerGame: v.mePerGame,
      themPerGame: v.themPerGame,
      legal: "legal",
      ...(v.salary.condition ? { condition: v.salary.condition } : {}),
      message: pitchMessage(v),
      line: `${i.teamName}: ${v.giveNames.join(" + ")} for ${v.getNames.join(" + ")}`,
      ...(cost.get(i) ? { tank: cost.get(i)! } : {}),
    });
  }
  return out;
}

/**
 * A deadline plan target due tonight as a pitch (the board already holds one per team and one per player, checked
 * legal on tonight's FODS payrolls). Its gain is not graded: the plan's targets are Kyle's sell list priced by phase.
 */
export function deadlinePitch(t: DeadlineBoardTarget, player: string, tank?: TankCost): Pitch {
  const line = `${t.team}: ${t.give.join(" + ")} for ${t.get.join(" + ")}`;
  return { ideaKey: t.key, kind: "deadline", team: t.team, teamId: t.teamId, focus: player, give: t.give, get: t.get, mePerGame: 0, themPerGame: 0, legal: "legal", ...(t.check?.condition ? { condition: t.check.condition } : {}), message: pitchMessage({ giveNames: t.give, getNames: t.get, ...(t.keep ? { withheld: t.keep } : {}), ...(t.deal ? { deal: { name: player, text: t.deal } } : {}) }), line: t.keep ? `${line} (keep $${(t.keep.amount / 1e6).toFixed(1)}M)` : line, ...(tank ? { tank } : {}) };
}

/** The idea keys journaled as pitches in the last `REPITCH_DAYS` days (one held by a per-owner limit, or with no one to send to, comes back). */
export async function recentPitchKeys(db: Db, now: Date): Promise<Set<string>> {
  const rows = await db
    .select({ facts: autopilotDecisions.facts, result: autopilotDecisions.result })
    .from(autopilotDecisions)
    .where(and(eq(autopilotDecisions.leagueId, HAWKS), eq(autopilotDecisions.kind, "trade_pitch"), gte(autopilotDecisions.createdAt, new Date(now.getTime() - REPITCH_DAYS * 86_400_000))));
  return new Set(rows.filter((r) => !neverPitched(r.result)).map((r) => (r.facts as { ideaKey?: string } | null)?.ideaKey).filter((k): k is string => !!k));
}

/** What the per-owner limits need to know of one team's owner (`@fa/autopilot` State). */
export interface OwnerState {
  messagesToCounterpartyToday: number;
  lastMessageToCounterparty?: Date;
}

/** A failed send this recent is looked at for "may have been sent" (longer than any per-owner limit's window). */
const MAYBE_SENT_DAYS = 7;

/**
 * Each team's owner as the ledger and the talk have him (audit B-22: the limits in `autopilot.json`, one pitch an owner a
 * day and 48 quiet hours after the last message, were never given this, so they never fired). Counted for an owner's
 * day: every pitch to him still waiting for Kyle's Approve or for its send (it will reach him once tapped), and every
 * pitch that reached Slack, or may have, on the Pacific day of `at`. The last message to him (audit D-26) is the newest
 * of: any message the system sent him as Kyle (a pitch, a counter or GM reply, an Ask Memphis DM) that Slack confirmed
 * or that may have gone out (a send that ended "posted, maybe"), and Kyle's own newest post in his DM with him in the
 * stored talk (`talk`), whoever drafted it.
 */
export async function ownerStates(db: Db, at: Date, talk?: Pick<LeagueTalk, "posts">): Promise<Map<string, OwnerState>> {
  const rows = await db
    .select({ id: actions.id, status: actions.status, payload: actions.payload, platformRef: actions.platformRef, updatedAt: actions.updatedAt })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "trade_propose"), inArray(actions.status, ["awaiting_approval", "submitted", "confirmed", "failed"])));
  const failed = rows.filter((r) => r.status === "failed" && at.getTime() - r.updatedAt.getTime() <= MAYBE_SENT_DAYS * 86_400_000);
  const events = await histories(db, failed.map((r) => r.id));
  const day = pacificDay(at);
  const out = new Map<string, OwnerState>();
  const stateOf = (teamId: string) => out.get(teamId) ?? out.set(teamId, { messagesToCounterpartyToday: 0 }).get(teamId)!;
  const sentTo = (s: OwnerState, sentAt: Date) => {
    if (!s.lastMessageToCounterparty || sentAt > s.lastMessageToCounterparty) s.lastMessageToCounterparty = sentAt;
  };
  for (const r of rows) {
    const p = r.payload as Partial<PitchPayload> | null;
    if (!p || p.channel !== "slack-dm" || !p.teamId) continue;
    const pitch = !(p.reply || p.gm || p.ask || p.replyTo);
    let sentAt: Date | undefined;
    if (r.status === "confirmed") {
      // `platformRef` is `<channel>:<ts>` (pitch-send.ts): Slack's own time of the message.
      const ts = Number(r.platformRef?.slice(r.platformRef.lastIndexOf(":") + 1));
      sentAt = Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date(r.updatedAt);
    } else if (r.status === "failed") {
      const ending = (events.get(r.id) ?? []).filter((e) => e.fromStatus !== e.toStatus).at(-1);
      if (!mayHaveReachedPlatform(r, ending)) continue;
      sentAt = ending?.at ?? r.updatedAt;
    } else if (!pitch) continue; // a reply still waiting is not a message yet
    const s = stateOf(p.teamId);
    if (!sentAt) s.messagesToCounterpartyToday += 1;
    else {
      if (pitch && pacificDay(sentAt) === day) s.messagesToCounterpartyToday += 1;
      sentTo(s, sentAt);
    }
  }
  // Kyle's own posts in his DM with the owner (read hourly), whoever wrote them: his talks count as messages too.
  for (const post of talk?.posts ?? []) {
    if (!post.mine || post.channel.kind !== "dm" || !post.withTeamId) continue;
    const t = new Date(post.at);
    if (Number.isFinite(t.getTime()) && t <= at) sentTo(stateOf(post.withTeamId), t);
  }
  return out;
}

/**
 * When a pitch recorded now is judged: now, or inside quiet hours (the nightly sweep runs at about 10:40 PM) the hour
 * they end, when its push goes out. The per-owner limits are read as of that time.
 */
export function pitchJudgedAt(now: Date, quiet: readonly [number, number] | undefined): Date {
  return quiet && inQuietHours(pacificHour(now), quiet) ? quietEnds(now, quiet[1]) : now;
}

/** The teams whose owner may not be pitched at `at`, by `decide`'s own per-owner checks (no journal row: a dry run). */
export function teamsHeld(policy: Policy, states: ReadonlyMap<string, OwnerState>, at: Date): Map<string, string> {
  const held = new Map<string, string>();
  for (const [teamId, s] of states) {
    const v = decide(policy, { leagueId: HAWKS, kind: "trade_pitch", subject: "per-owner limits", counterparty: teamId }, { now: at, paused: false, ...s });
    if (v.outcome === "wait") held.set(teamId, v.reasons.at(-1) ?? "a per-owner limit");
  }
  return held;
}

/** The deadline board's pitches for tonight, and the players it sells (the brainstorm leaves them to it). */
export interface DeadlinePitches {
  due: Array<{ player: string; target: DeadlineBoardTarget; tank?: TankCost }>;
  /** Name keys (`nbaNameKey`) of the players on the plan's sell list still on the roster. */
  players: ReadonlySet<string>;
}

/** Who the pitches go to: the league talk's DMs and Kyle's owners list (leagues/hawks/slack.json). */
export interface PitchRouting {
  talk?: Pick<LeagueTalk, "posts"> & Partial<Pick<LeagueTalk, "teams">>;
  owners?: Record<string, string>;
  /**
   * Teams with an open conversation (the deadline plan's `offerState`: open and Kyle's move, or its last post under a
   * few days old): no pitch goes to them while it is open (audit D-26).
   */
  busyTeams?: ReadonlySet<string>;
  /**
   * Tonight's scouting reports (Kyle, Dec 27 2026: "Hawks GM scouting reports"): the brainstorm's ideas are ranked a
   * little by each team's aim (`scoutingBonus`), and each pitch's push carries the team's line (`scoutingLine`).
   */
  scouting?: Pick<Scouting, "reports">;
}

/** Journal tonight's pitches and record those the autopilot lets through; returns a note for the run's summary. */
export async function journalPitches(db: Db, snap: BrainstormSnapshot, now: Date, routing: PitchRouting = {}, warn?: (m: string, d?: Record<string, unknown>) => void, deadline?: DeadlinePitches, policy: Policy = autopilotPolicy()): Promise<string> {
  // The per-owner limits (audit B-22): one pitch an owner a day, quiet hours after the last message. A team they hold
  // tonight is left out before the picks, so its slot goes to another team and its idea comes back another night.
  const judgedAt = pitchJudgedAt(now, policy.leagues[HAWKS]?.limits.quietHoursPT);
  const states = await ownerStates(db, judgedAt, routing.talk);
  const held = teamsHeld(policy, states, judgedAt);
  // A team in open talks gets no other pitch (audit D-26); the deadline board already marks it busy.
  for (const teamId of routing.busyTeams ?? []) if (!held.has(teamId)) held.set(teamId, "an open conversation with them");
  // The deadline plan's due targets first (Kyle, Dec 6 2026: the week-by-week sell plan), then the brainstorm's best
  // ideas in the nights' remaining slots, never about a player the plan is selling or a team it pitched tonight.
  const planned = (deadline?.due ?? []).filter((d) => !held.has(d.target.teamId)).slice(0, PITCHES_PER_NIGHT).map((d) => deadlinePitch(d.target, d.player, d.tank));
  const pitches = [...planned, ...pickPitches(snap.ideas, await recentPitchKeys(db, now), PITCHES_PER_NIGHT - planned.length, { teams: new Set([...planned.map((p) => p.teamId), ...held.keys()]), players: deadline?.players ?? new Set() }, tankGuard(), scoutingBonus(routing.scouting))];
  const outcomes: string[] = [];
  // Drafted from this talk: a post in the DM after its newest one was not seen, and the send refuses it (audit BUG-016).
  const seenThrough = talkSeenThrough(routing.talk);
  for (const p of pitches) {
    const route = pitchRoute(p.teamId, routing.talk, routing.owners);
    const to = route?.to;
    const plan = p.kind === "deadline";
    const move: Move = { leagueId: HAWKS, kind: "trade_pitch", subject: `Pitch ${p.line}`, counterparty: p.team, outgoing: p.give, ...(plan ? {} : { valueDelta: p.mePerGame }), legal: p.legal, ...(p.tank ? { tank: tankGuardFacts(p.tank) } : {}) };
    const facts = { ideaKey: p.ideaKey, kind: p.kind, give: p.give, get: p.get, mePerGame: p.mePerGame, themPerGame: p.themPerGame, message: p.message, from: snap.date, ...(to ? { to } : {}), ...(p.tank ? { tank: p.tank } : {}) };
    // The nightly sweep runs at about 10:40 PM: judged as of the hour quiet hours end, when the push goes out, with
    // what the ledger says of this owner (the limits' backstop: `held` above already left his team out).
    const v = await decideAndRecord(db, move, { source: "trade-agent", now: judgedAt, facts, state: states.get(p.teamId) ?? { messagesToCounterpartyToday: 0 }, policy, ...(warn ? { warn } : {}) });
    if (v.outcome === "wait") {
      // A per-owner limit: no row and no push tonight; the idea may be pitched again once the limit allows.
      if (v.journalId) await recordDecisionResult(db, v.journalId, `${PITCH_HELD} ${v.reasons.at(-1) ?? "a per-owner limit"}; not recorded, pitched again when allowed`);
      outcomes.push("held");
      continue;
    }
    if (v.outcome === "ask" || v.outcome === "act" || v.outcome === "veto") {
      const id = v.journalId;
      if (!to) {
        if (id) await recordDecisionResult(db, id, `${PITCH_NOT_SENT} no DM with ${p.team}'s owner on record and no one Slack member named for the team (add him to leagues/hawks/slack.json owners)`);
        outcomes.push("no recipient");
        continue;
      }
      const outcome = v.outcome;
      const why = plan ? `${p.line} (the deadline plan: ${p.focus}'s target tonight)` : `${p.line} (+${p.mePerGame.toFixed(2)}/g for us, +${p.themPerGame.toFixed(2)}/g for them)`;
      // A team run by two or more owners gets "Hi <team>," rather than a person's name (Kyle, Dec 28 2026; BUG-054).
      const text = route?.shared ? greetTeam(p.message, p.team) : p.message;
      // The team's scouting line in the push, above Approve, never in the owner's DM (Kyle, Dec 27 2026: the reports aim the pitches).
      const scout = scoutingLine(routing.scouting, p.teamId);
      const explanation = [why, p.tank?.line, scout].filter(Boolean).join(". ");
      const rec = await recordPitch(db, { payload: { channel: "slack-dm", to, teamId: p.teamId, team: p.team, text, ideaKey: p.ideaKey, give: p.give, get: p.get, ...(route?.toUser ? { toUser: route.toUser } : {}), ...(route?.toName ? { toName: route.toName } : {}) }, day: pacificDay(now), outcome, ...(judgedAt > now ? { dueAt: judgedAt } : {}), now, explanation, ...(seenThrough ? { seenThrough } : {}), ...(p.tank ? { tank: p.tank } : {}), ...(p.condition ? { condition: p.condition } : {}), ...(scout ? { why: scout } : {}) });
      if (id) await recordDecisionResult(db, id, rec.created ? `waiting for Kyle's Approve (move ${rec.action.id})` : `already recorded (move ${rec.action.id}, ${rec.action.status})`);
      outcomes.push(outcome);
    } else outcomes.push(v.outcome);
  }
  const busy = [...held.values()].filter((r) => r === "an open conversation with them").length;
  const limited = held.size - busy;
  const heldNote = `${limited ? `; ${limited} team${limited === 1 ? "" : "s"} left out by the per-owner limits` : ""}${busy ? `; ${busy} team${busy === 1 ? "" : "s"} in open talks left out` : ""}`;
  return pitches.length ? `trade agent: ${pitches.length} pitch${pitches.length === 1 ? "" : "es"}${planned.length ? ` (${planned.length} from the deadline plan)` : ""} (${outcomes.join(", ")})${heldNote}` : `trade agent: no pitch tonight${heldNote}`;
}
