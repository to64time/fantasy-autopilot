/**
 * The Hawks' sell plan to the Jan 15 trade deadline in the worker (Kyle, Dec 6 2026: "a week-by-week sell plan for
 * Kuzma, Achiuwa, Grant Williams and the rest, with targets for each"; docs/DEADLINE-PLAN.md). Each night, in the league
 * sweep, the plan (`leagues/hawks/deadline-plan.json`) is checked against tonight's reads: who is still a Hawk (FODS's
 * My Team), whose players and picks are still theirs, the CBA validators on FODS's payrolls (as the brainstorm checks
 * its ideas), the open offers list (a team in an open conversation waits; a dead one is skipped). The board is saved
 * as the `hawks-deadline` snapshot for the site's Deadline page, and its due targets go to the trade agent ahead of the
 * brainstorm's ideas, each still waiting for Kyle's Approve before anything is sent.
 */
import { readFileSync } from "node:fs";
import { type Db, autopilotDecisions } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { parsePickTermLabel, pickTermPicks } from "@fa/rules";
import { pickTermId } from "@fa/planner/nba-pick-terms";
import { type CheckPiece, type DeadlineBoard, type DeadlineCheck, type DeadlinePlan, type OfferRow, ANSWER_DAYS, brainstormSalaryCheck, deadlineBoard, hawksSide, nbaNameKey, parseDeadlinePlan, parsePickName } from "@fa/planner";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { myPicksOf } from "./hawks-brainstorm";
import type { BuildContext } from "./hawks-brainstorm";
import { repoFile } from "./env";
import { neverPitched } from "./pitch-send";

export const DEADLINE_KIND = "hawks-deadline";
const HAWKS = "hawks";

export function deadlinePlanConfig(): DeadlinePlan {
  return parseDeadlinePlan(JSON.parse(readFileSync(repoFile("leagues/hawks/deadline-plan.json"), "utf8")));
}

export interface DeadlineSnapshot extends DeadlineBoard {
  generatedAt: string;
  /** What the salary checks used. */
  salaries: string;
}

/** The autopilot's outcomes that put a pitch in front of Kyle (a refusal or a Stop-time log is tried again the next night). */
const PITCHED = ["ask", "act", "veto", "wait"];

/** Every deadline pitch the trade agent journaled for Kyle, by its key, with the day (PT) of the first. */
export async function deadlinePitches(db: Db): Promise<Map<string, string>> {
  const rows = await db
    .select({ key: sql<string>`${autopilotDecisions.facts}->>'ideaKey'`, at: autopilotDecisions.createdAt, result: autopilotDecisions.result })
    .from(autopilotDecisions)
    .where(and(eq(autopilotDecisions.leagueId, HAWKS), eq(autopilotDecisions.kind, "trade_pitch"), like(sql`${autopilotDecisions.facts}->>'ideaKey'`, "deadline|%"), inArray(autopilotDecisions.outcome, PITCHED)));
  const out = new Map<string, string>();
  const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(d);
  // A pitch a per-owner limit held (audit B-22), or one with no one to send to, never reached Kyle: its target stays due.
  for (const r of rows.sort((a, b) => a.at.getTime() - b.at.getTime())) if (r.key && !out.has(r.key) && !neverPitched(r.result)) out.set(r.key, day(r.at));
  return out;
}

/**
 * The open offers list as the board reads it: a team is busy while its conversation is open and either it is Kyle's
 * move (they answered) or the last post is under `ANSWER_DAYS` days old; the Hawks players in such a conversation's
 * newest offer wait for it. A conversation closed as dead marks that team and those players.
 */
export function offerState(rows: readonly OfferRow[], now: Date): { busyTeams: Set<string>; inTalks: Set<string>; dead: Set<string> } {
  const busyTeams = new Set<string>();
  const inTalks = new Set<string>();
  const dead = new Set<string>();
  for (const r of rows) {
    const mine = r.offer ? hawksSide(r.offer).map((x) => nbaNameKey(x.name)) : [];
    if (r.status === "dead") {
      for (const k of mine) dead.add(`${r.thread.teamId}|${k}`);
      continue;
    }
    if (r.status !== "open") continue;
    const fresh = now.getTime() - Date.parse(r.thread.last.at) < ANSWER_DAYS * 86_400_000;
    if (r.move === "me" || fresh) {
      busyTeams.add(r.thread.teamId);
      for (const k of mine) inTalks.add(k);
    }
  }
  return { busyTeams, inTalks, dead };
}

/**
 * A name of a target as the CBA check takes it: a player, a pick ("2031 1st (MIN)"), or a protected pick or a swap as the
 * ideas write them ("2028 1st (PHI) top-5 protected, else 2029 1st (PHI)", "2028 1st swap (better of PHI and ATL)"),
 * checked as the term (Dec 21 2026).
 */
export function deadlinePiece(name: string): CheckPiece {
  const term = parsePickTermLabel(name);
  if (term) return { id: pickTermId(term), name, kind: "pick", pick: term.pick, terms: term };
  const pick = parsePickName(name);
  return pick ? { id: `pick:${pick.year}|${pick.round}|${pick.from}`, name, kind: "pick", pick } : { id: `name:${nbaNameKey(name)}`, name, kind: "player" };
}

/** Tonight's board from the brainstorm's reads (the same books, picks and CBA check). */
export function buildDeadlineBoard(ctx: BuildContext, o: { plan: DeadlinePlan; pitched: ReadonlyMap<string, string>; rows: readonly OfferRow[]; max?: number; passes?: Readonly<Record<string, number>> }): DeadlineSnapshot {
  const mine = ctx.values.find((v) => v.teamId === ctx.myTeamId);
  const myOwned = myPicksOf(ctx.capRead?.payload.page.picks, mine?.picks).map((p) => ({ year: p.year, round: p.round, from: p.from }));
  // A team whose picks are not read has no list (never an empty one: the check would read that as owning no pick; audit B-43).
  const ownedOf = new Map(ctx.values.filter((v) => v.picks).map((v) => [v.teamId, v.picks!.map((p) => ({ year: p.year, round: p.round, from: p.from }))]));
  const piece = deadlinePiece;
  const roster = ctx.myBook?.contracts.length ? ctx.myBook.contracts.map((c) => c.name) : undefined;
  const { busyTeams, inTalks, dead } = offerState(o.rows, ctx.now);
  const board = deadlineBoard({
    plan: o.plan,
    today: ctx.date,
    ...(roster ? { roster } : {}),
    pitched: o.pitched,
    busyTeams,
    inTalks,
    dead,
    ...(o.passes ? { passes: o.passes } : {}),
    theirs: (teamId, p) => {
      // A term's picks are theirs when they own every pick it names (a swap's own pick is ours: `with`).
      const term = parsePickTermLabel(p);
      const plain = parsePickName(p);
      const picks = term ? pickTermPicks(term) : plain ? [plain] : undefined;
      if (picks) {
        const owned = ownedOf.get(teamId);
        return owned ? picks.every((pick) => owned.some((x) => x.year === pick.year && x.round === pick.round && x.from === pick.from)) : undefined;
      }
      const book = ctx.bookFor(teamId);
      return book?.contracts.length ? book.contracts.some((c) => nbaNameKey(c.name) === nbaNameKey(p)) : undefined;
    },
    check: ({ teamId, give, get, keep }): DeadlineCheck | undefined => {
      if (!ctx.myBook) return undefined;
      const theirs = ctx.bookFor(teamId);
      if (!theirs) return undefined;
      const v = brainstormSalaryCheck(ctx.ruleset, ctx.date, { ...ctx.myBook, ownedPicks: myOwned }, { ...theirs, ...(ownedOf.get(teamId) ? { ownedPicks: ownedOf.get(teamId)! } : {}) }, give.map(piece), get.map(piece), keep ? { id: piece(keep.name).id, amount: keep.amount } : undefined);
      return { verdict: v.verdict, ...(v.note ? { note: v.note } : {}), ...(v.condition ? { condition: v.condition } : {}) };
    },
    ...(o.max !== undefined ? { max: o.max } : {}),
  });
  return { ...board, generatedAt: ctx.now.toISOString(), salaries: ctx.salariesStale ?? (ctx.myBook ? "FODS's payrolls (My Team and the Rosters page), as the brainstorm checks its ideas" : "not checked: no FODS read") };
}

export async function saveDeadlineBoard(db: Db, snap: DeadlineSnapshot, now: Date): Promise<void> {
  await saveSnapshot(db, { leagueId: HAWKS, kind: DEADLINE_KIND, source: "worker", periodKey: snap.today, fetchedAt: now, payload: snap });
}
