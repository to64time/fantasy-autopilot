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
import { type BrainstormIdea, type LeagueTalk, pacificDay } from "@fa/planner";
import { and, eq, gte } from "drizzle-orm";
import { decideAndRecord } from "./autopilot";
import { pitchRecipient, recordPitch } from "./pitch-send";
import type { BrainstormSnapshot } from "./hawks-brainstorm";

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
  kind: BrainstormIdea["kind"];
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
}

/** The expected version of an idea (else its first). */
function expected(i: BrainstormIdea) {
  return i.versions.find((v) => v.label === "expected") ?? i.versions[0];
}

/**
 * Tonight's pitches: the ideas by score, the expected version only, each a gain for the Hawks and a gain for them, the
 * salary judged legal, one per team and one per player, none pitched in the last `REPITCH_DAYS` days.
 */
export function pickPitches(ideas: readonly BrainstormIdea[], recentKeys: ReadonlySet<string>, n = PITCHES_PER_NIGHT): Pitch[] {
  const out: Pitch[] = [];
  const teams = new Set<string>();
  const players = new Set<string>();
  for (const i of [...ideas].sort((a, b) => b.score - a.score)) {
    if (out.length >= n) break;
    const v = expected(i);
    if (!v || recentKeys.has(i.key) || teams.has(i.teamId) || players.has(i.focus.id)) continue;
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
    });
  }
  return out;
}

/** The idea keys journaled as pitches in the last `REPITCH_DAYS` days. */
export async function recentPitchKeys(db: Db, now: Date): Promise<Set<string>> {
  const rows = await db
    .select({ facts: autopilotDecisions.facts })
    .from(autopilotDecisions)
    .where(and(eq(autopilotDecisions.leagueId, HAWKS), eq(autopilotDecisions.kind, "trade_pitch"), gte(autopilotDecisions.createdAt, new Date(now.getTime() - REPITCH_DAYS * 86_400_000))));
  return new Set(rows.map((r) => (r.facts as { ideaKey?: string } | null)?.ideaKey).filter((k): k is string => !!k));
}

/** Who the pitches go to: the league talk's DMs and Kyle's owners list (leagues/hawks/slack.json). */
export interface PitchRouting {
  talk?: Pick<LeagueTalk, "posts">;
  owners?: Record<string, string>;
}

/** Journal tonight's pitches and record those the autopilot lets through; returns a note for the run's summary. */
export async function journalPitches(db: Db, snap: BrainstormSnapshot, now: Date, routing: PitchRouting = {}, warn?: (m: string, d?: Record<string, unknown>) => void): Promise<string> {
  const pitches = pickPitches(snap.ideas, await recentPitchKeys(db, now));
  const outcomes: string[] = [];
  for (const p of pitches) {
    const to = pitchRecipient(p.teamId, routing.talk, routing.owners);
    const move: Move = { leagueId: HAWKS, kind: "trade_pitch", subject: `Pitch ${p.line}`, counterparty: p.team, outgoing: p.give, valueDelta: p.mePerGame, legal: p.legal };
    const facts = { ideaKey: p.ideaKey, kind: p.kind, give: p.give, get: p.get, mePerGame: p.mePerGame, themPerGame: p.themPerGame, message: p.message, from: snap.date, ...(to ? { to } : {}) };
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
      const rec = await recordPitch(db, { payload: { channel: "slack-dm", to, teamId: p.teamId, team: p.team, text: p.message, ideaKey: p.ideaKey, give: p.give, get: p.get }, day: pacificDay(now), outcome, ...(v.until ? { dueAt: v.until } : {}), now, explanation: `${p.line} (+${p.mePerGame.toFixed(2)}/g for us, +${p.themPerGame.toFixed(2)}/g for them)` });
      if (id) await recordDecisionResult(db, id, rec.created ? `waiting for Kyle's Approve (move ${rec.action.id})` : `already recorded (move ${rec.action.id}, ${rec.action.status})`);
      outcomes.push(outcome);
    } else outcomes.push(v.outcome);
  }
  return pitches.length ? `trade agent: ${pitches.length} pitch${pitches.length === 1 ? "" : "es"} (${outcomes.join(", ")})` : "trade agent: no pitch tonight";
}
