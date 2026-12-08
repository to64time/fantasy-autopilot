/**
 * The league admin desk in the worker (Kyle, Dec 8 2026: "start building the league admin desk"; docs/ADMIN-DESK.md):
 * after each hourly Slack read, the commissioner's new posts in his channels or a DM with Kyle whose words touch an open
 * question (`leagues/hawks/admin-desk.json`) become Possible rulings, stored in the `admin-desk-candidates` snapshot
 * and pushed once each (a post older than two days is stored without a push). Kyle's Confirm or Not a ruling is made on
 * the Admin tab. Nothing is posted and no rule changes here.
 */
import { readFileSync } from "node:fs";
import { type Db, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { type AdminDesk, type LeagueTalk, type RulingCandidate, pacificDay, parseAdminDesk, rulingCandidatePush, rulingCandidates } from "@fa/planner";
import { and, desc, eq } from "drizzle-orm";
import { repoFile } from "./env";

const HAWKS = "hawks";
export const DESK_CANDIDATES_KIND = "admin-desk-candidates";
/** A Possible ruling posted longer ago than this is stored, not pushed (the first read finds the talk's whole window). */
export const CANDIDATE_PUSH_MAX_AGE_MS = 48 * 3_600_000;
export const MAX_CANDIDATE_PUSHES = 3;
const KEPT = 200;

export interface DeskCandidatesSnapshot {
  candidates: RulingCandidate[];
  /** Post ids whose push went out. */
  pushed: string[];
}

export function adminDesk(): AdminDesk {
  return parseAdminDesk(JSON.parse(readFileSync(repoFile("leagues/hawks/admin-desk.json"), "utf8")));
}

export async function latestCandidates(db: Db): Promise<DeskCandidatesSnapshot> {
  const [row] = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, DESK_CANDIDATES_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const p = row?.payload as Partial<DeskCandidatesSnapshot> | undefined;
  return { candidates: p?.candidates ?? [], pushed: p?.pushed ?? [] };
}

/**
 * Find the new Possible rulings in this read's talk, store them, and push the recent ones (at most three a read; a push
 * no channel took is tried again at the next read). Never throws: a failure is the returned note.
 */
export async function scanRulings(
  db: Db,
  deps: { talk: Pick<LeagueTalk, "posts">; now: Date; notify: (p: { title: string; body: string; path: string }) => Promise<unknown>; desk?: AdminDesk },
): Promise<{ note: string; found: string[]; pushed: string[] }> {
  try {
    const desk = deps.desk ?? adminDesk();
    const was = await latestCandidates(db);
    const seen = new Set(was.candidates.map((c) => c.postId));
    const found = rulingCandidates(deps.talk.posts, desk, seen);
    const candidates = [...was.candidates, ...found].slice(-KEPT);
    const pushedBefore = new Set(was.pushed);
    const due = candidates.filter((c) => !pushedBefore.has(c.postId) && deps.now.getTime() - Date.parse(c.at) <= CANDIDATE_PUSH_MAX_AGE_MS && c.questionIds.some((id) => desk.questions.some((q) => q.id === id && (q.status === "open" || q.status === "asked"))));
    const pushed: string[] = [];
    const errors: string[] = [];
    for (const c of due.slice(0, MAX_CANDIDATE_PUSHES)) {
      try {
        await deps.notify(rulingCandidatePush(c, desk));
        pushed.push(c.postId);
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    if (found.length || pushed.length) {
      await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: DESK_CANDIDATES_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload: { candidates, pushed: [...was.pushed, ...pushed].slice(-KEPT) } satisfies DeskCandidatesSnapshot });
    }
    const note = found.length || pushed.length || errors.length ? `${found.length} possible ruling${found.length === 1 ? "" : "s"} found, ${pushed.length} pushed${errors.length ? `; push failed (${errors[0]})` : ""}` : "";
    return { note, found: found.map((c) => c.postId), pushed };
  } catch (e) {
    return { note: `admin desk not read: ${(e as Error).message}`, found: [], pushed: [] };
  }
}
