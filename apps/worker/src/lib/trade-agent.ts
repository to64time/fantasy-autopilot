/**
 * The trade agent, v1 (Phase 2 of the autopilot, Dec 6 2026; Kyle's pick "Foundation + Hawks deadline run"): each night,
 * after the brainstorm is saved, the best few ideas become pitches, each with the Slack message it would send, and each
 * goes through `@fa/autopilot` decide and into the journal. `trade_pitch` is at `approve` (Kyle, Dec 6 2026: "i want you
 * to send them but not say sent using claude"; card "One tap per pitch"): a pitch it lets through becomes a
 * `trade_propose` row waiting for his Approve (`pitch-send.ts`), pushed at the next morning's Hawks run, and sent as him
 * in his DM with that owner once he taps it. A pitch to a team whose owner's DM is not known is logged, never guessed.
 */
import type { Move } from "@fa/autopilot";
import { type Db, autopilotDecisions, recordDecisionResult } from "@fa/db";
import { type BrainstormIdea, type DeadlineBoardTarget, type LeagueTalk, nbaNameKey, pacificDay } from "@fa/planner";
import { and, eq, gte } from "drizzle-orm";
import { type TankCost, tankCostOfView, tankGuardFacts } from "@fa/planner/nba-tank";
import { decideAndRecord } from "./autopilot";
import { pitchRecipient, recordPitch } from "./pitch-send";
import type { BrainstormSnapshot } from "./hawks-brainstorm";
import { tankGuard } from "./hawks-tank";

/**
 * The DM a pitch sends, short and to the point (Kyle, Dec 6 2026: "when you send the message i want them to be short and
 * to the point"): one question, the trade and nothing else.
 */
export function pitchMessage(v: { giveNames: readonly string[]; getNames: readonly string[]; withheld?: { name: string; amount: number } }): string {
  const keep = v.withheld ? `, with me keeping $${(v.withheld.amount / 1e6).toFixed(1)}M of ${v.withheld.name}'s salary` : "";
  return `Would you do ${v.giveNames.join(" + ")} for ${v.getNames.join(" + ")}${keep}?`;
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
 * every idea that does not, and its push says so.
 */
export function pickPitches(ideas: readonly BrainstormIdea[], recentKeys: ReadonlySet<string>, n = PITCHES_PER_NIGHT, taken: { teams?: ReadonlySet<string>; players?: ReadonlySet<string> } = {}, guard = tankGuard()): Pitch[] {
  const out: Pitch[] = [];
  const teams = new Set<string>(taken.teams);
  const players = new Set<string>();
  const cost = new Map(ideas.map((i) => [i, tankCostOfView(i.lottery, guard)]));
  const hurts = (i: BrainstormIdea) => (cost.get(i)?.hurts ? 1 : 0);
  for (const i of [...ideas].sort((a, b) => hurts(a) - hurts(b) || b.score - a.score)) {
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
  return { ideaKey: t.key, kind: "deadline", team: t.team, teamId: t.teamId, focus: player, give: t.give, get: t.get, mePerGame: 0, themPerGame: 0, legal: "legal", message: pitchMessage({ giveNames: t.give, getNames: t.get }), line, ...(tank ? { tank } : {}) };
}

/** The idea keys journaled as pitches in the last `REPITCH_DAYS` days. */
export async function recentPitchKeys(db: Db, now: Date): Promise<Set<string>> {
  const rows = await db
    .select({ facts: autopilotDecisions.facts })
    .from(autopilotDecisions)
    .where(and(eq(autopilotDecisions.leagueId, HAWKS), eq(autopilotDecisions.kind, "trade_pitch"), gte(autopilotDecisions.createdAt, new Date(now.getTime() - REPITCH_DAYS * 86_400_000))));
  return new Set(rows.map((r) => (r.facts as { ideaKey?: string } | null)?.ideaKey).filter((k): k is string => !!k));
}

/** The deadline board's pitches for tonight, and the players it sells (the brainstorm leaves them to it). */
export interface DeadlinePitches {
  due: Array<{ player: string; target: DeadlineBoardTarget; tank?: TankCost }>;
  /** Name keys (`nbaNameKey`) of the players on the plan's sell list still on the roster. */
  players: ReadonlySet<string>;
}

/** Who the pitches go to: the league talk's DMs and Kyle's owners list (leagues/hawks/slack.json). */
export interface PitchRouting {
  talk?: Pick<LeagueTalk, "posts">;
  owners?: Record<string, string>;
}

/** Journal tonight's pitches and record those the autopilot lets through; returns a note for the run's summary. */
export async function journalPitches(db: Db, snap: BrainstormSnapshot, now: Date, routing: PitchRouting = {}, warn?: (m: string, d?: Record<string, unknown>) => void, deadline?: DeadlinePitches): Promise<string> {
  // The deadline plan's due targets first (Kyle, Dec 6 2026: the week-by-week sell plan), then the brainstorm's best
  // ideas in the nights' remaining slots, never about a player the plan is selling or a team it pitched tonight.
  const planned = (deadline?.due ?? []).slice(0, PITCHES_PER_NIGHT).map((d) => deadlinePitch(d.target, d.player, d.tank));
  const pitches = [...planned, ...pickPitches(snap.ideas, await recentPitchKeys(db, now), PITCHES_PER_NIGHT - planned.length, { teams: new Set(planned.map((p) => p.teamId)), players: deadline?.players ?? new Set() })];
  const outcomes: string[] = [];
  for (const p of pitches) {
    const to = pitchRecipient(p.teamId, routing.talk, routing.owners);
    const plan = p.kind === "deadline";
    const move: Move = { leagueId: HAWKS, kind: "trade_pitch", subject: `Pitch ${p.line}`, counterparty: p.team, outgoing: p.give, ...(plan ? {} : { valueDelta: p.mePerGame }), legal: p.legal, ...(p.tank ? { tank: tankGuardFacts(p.tank) } : {}) };
    const facts = { ideaKey: p.ideaKey, kind: p.kind, give: p.give, get: p.get, mePerGame: p.mePerGame, themPerGame: p.themPerGame, message: p.message, from: snap.date, ...(to ? { to } : {}), ...(p.tank ? { tank: p.tank } : {}) };
    // The nightly sweep runs at about 10:40 PM: judged at the next 9 AM, when the push goes out, not inside quiet hours.
    const v = await decideAndRecord(db, move, { source: "trade-agent", facts, ...(warn ? { warn } : {}) });
    if (v.outcome === "ask" || v.outcome === "act" || v.outcome === "veto" || v.outcome === "wait") {
      const id = v.journalId;
      if (!to) {
        if (id) await recordDecisionResult(db, id, `not sent: no DM with ${p.team}'s owner on record (add him to leagues/hawks/slack.json owners)`);
        outcomes.push("no recipient");
        continue;
      }
      const outcome = v.outcome === "wait" ? "ask" : v.outcome;
      const why = plan ? `${p.line} (the deadline plan: ${p.focus}'s target tonight)` : `${p.line} (+${p.mePerGame.toFixed(2)}/g for us, +${p.themPerGame.toFixed(2)}/g for them)`;
      const rec = await recordPitch(db, { payload: { channel: "slack-dm", to, teamId: p.teamId, team: p.team, text: p.message, ideaKey: p.ideaKey, give: p.give, get: p.get }, day: pacificDay(now), outcome, ...(v.until ? { dueAt: v.until } : {}), now, explanation: p.tank ? `${why}. ${p.tank.line}` : why, ...(p.tank ? { tank: p.tank } : {}) });
      if (id) await recordDecisionResult(db, id, rec.created ? `waiting for Kyle's Approve (move ${rec.action.id})` : `already recorded (move ${rec.action.id}, ${rec.action.status})`);
      outcomes.push(outcome);
    } else outcomes.push(v.outcome);
  }
  return pitches.length ? `trade agent: ${pitches.length} pitch${pitches.length === 1 ? "" : "es"}${planned.length ? ` (${planned.length} from the deadline plan)` : ""} (${outcomes.join(", ")})` : "trade agent: no pitch tonight";
}
