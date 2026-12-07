/**
 * The trade agent, v1 (Phase 2 of the autopilot, Dec 6 2026; Kyle's pick "Foundation + Hawks deadline run"): each night,
 * after the brainstorm is saved, the best few ideas become pitches, each with the Slack message it would send, and each
 * goes through `@fa/autopilot` decide and into the journal. `trade_pitch` is at `shadow` in `leagues/autopilot.json`
 * until Kyle picks how messages go out, so today every pitch is logged ("would pitch"), never sent: the journal shows
 * him what the agent would have done, night by night, before he lifts it.
 */
import type { Move } from "@fa/autopilot";
import { type Db, autopilotDecisions } from "@fa/db";
import { type BrainstormIdea, draftBrainstormSlack } from "@fa/planner";
import { and, eq, gte } from "drizzle-orm";
import { decideAndRecord } from "./autopilot";
import type { BrainstormSnapshot } from "./hawks-brainstorm";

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
      message: draftBrainstormSlack(i, v),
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

/** Journal tonight's pitches; returns a note for the run's summary. A failure never costs the nightly sweep. */
export async function journalPitches(db: Db, snap: BrainstormSnapshot, now: Date, warn?: (m: string, d?: Record<string, unknown>) => void): Promise<string> {
  const pitches = pickPitches(snap.ideas, await recentPitchKeys(db, now));
  const outcomes: string[] = [];
  for (const p of pitches) {
    const move: Move = { leagueId: HAWKS, kind: "trade_pitch", subject: `Pitch ${p.line}`, counterparty: p.team, outgoing: p.give, valueDelta: p.mePerGame, legal: p.legal };
    const v = await decideAndRecord(db, move, { source: "trade-agent", facts: { ideaKey: p.ideaKey, kind: p.kind, give: p.give, get: p.get, mePerGame: p.mePerGame, themPerGame: p.themPerGame, message: p.message, from: snap.date }, ...(warn ? { warn } : {}) });
    outcomes.push(v.outcome);
  }
  return pitches.length ? `trade agent: ${pitches.length} pitch${pitches.length === 1 ? "" : "es"} (${outcomes.join(", ")})` : "trade agent: no pitch tonight";
}
