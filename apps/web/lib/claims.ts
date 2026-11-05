/**
 * A pickup the executor confirmed as a waiver claim placed is not done yet: the claim waits until Yahoo runs waivers,
 * then it is won or lost. Read from the roster imports after it, the same way as the scorecard
 * (`@fa/connector-manual` `waiverClaimOutcome`), so the Activity pages never show a bare "confirmed" for a claim.
 */
import { WAIVER_CLAIM_SETTLE_MS, isWaiverClaimNote } from "@fa/core";
import { waiverClaimOutcome } from "@fa/connector-manual/roster-check";
import { type Db, type RegisteredLeague, snapshots } from "@fa/db";
import { and, asc, eq, gt, sql } from "drizzle-orm";

export type ClaimState = "pending" | "won" | "lost";

type Row = { id: string; leagueId: string; type: string; payload: unknown; status: string };
type Event = { actionId: string; toStatus: string; note: string | null; at: Date };
/** My roster in one import, with the read's unresolved rows (a missing player may be one of them: audit BUG-051). */
type Import = { fetchedAt: Date; roster: ReadonlyArray<{ id: string; slot: string }>; unresolved?: readonly unknown[] };

/** When the executor placed the claim (its `confirmed` event with the claim note), or undefined for any other move. */
export function claimPlacedAt(row: Row, events: readonly Event[]): Date | undefined {
  if (row.status !== "confirmed") return undefined;
  return events.find((e) => e.actionId === row.id && e.toStatus === "confirmed" && isWaiverClaimNote(e.note))?.at;
}

/** Each claim's state from the league's imports (oldest first). Moves that are not claims are left out. */
export function claimStatesFrom(rows: readonly Row[], events: readonly Event[], imports: ReadonlyMap<string, readonly Import[]>): Map<string, ClaimState> {
  const out = new Map<string, ClaimState>();
  for (const r of rows) {
    const at = claimPlacedAt(r, events);
    if (!at) continue;
    out.set(r.id, waiverClaimOutcome({ type: r.type as never, payload: r.payload }, at, (imports.get(r.leagueId) ?? []) as never, WAIVER_CLAIM_SETTLE_MS).state);
  }
  return out;
}

/** Load my roster from each import made after the league's earliest claim, then read every claim's state. */
export async function claimStates(db: Db, rows: readonly Row[], events: readonly Event[], leagues: readonly RegisteredLeague[]): Promise<Map<string, ClaimState>> {
  const earliest = new Map<string, Date>();
  for (const r of rows) {
    const at = claimPlacedAt(r, events);
    if (at && (!earliest.has(r.leagueId) || at < earliest.get(r.leagueId)!)) earliest.set(r.leagueId, at);
  }
  if (!earliest.size) return new Map();
  const imports = new Map<string, Import[]>();
  for (const [leagueId, since] of earliest) {
    const myTeam = leagues.find((l) => l.id === leagueId)?.registry?.myTeam;
    if (!myTeam) continue;
    const found = await db
      .select({
        fetchedAt: snapshots.fetchedAt,
        roster: sql<Import["roster"] | null>`${snapshots.payload}->'rosters'->(${String(myTeam)}::text)`,
        unresolved: sql<unknown[] | null>`${snapshots.payload}->'unresolved'->(${String(myTeam)}::text)`,
      })
      .from(snapshots)
      .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "roster-import"), gt(snapshots.fetchedAt, since)))
      .orderBy(asc(snapshots.fetchedAt));
    imports.set(leagueId, found.map((f) => ({ fetchedAt: f.fetchedAt, roster: f.roster ?? [], ...(f.unresolved?.length ? { unresolved: f.unresolved } : {}) })));
  }
  return claimStatesFrom(rows, events, imports);
}

export const CLAIM_LABEL: Record<ClaimState, { text: string; tone: string }> = {
  pending: { text: "claim placed, waivers not run yet", tone: "warn" },
  won: { text: "claim won", tone: "good" },
  lost: { text: "claim lost", tone: "bad" },
};
