import { desc, eq, inArray } from "drizzle-orm";
import { actionEvents, actions } from "@fa/db";
import { CLAIM_LABEL, claimStates } from "@/lib/claims";
import { allLeagues } from "@/lib/data";
import { db } from "@/lib/db";
import { latestNotes } from "@/lib/executor-state";
import { actionLabel, periodLabel, statusLabel, when } from "@/lib/format";
import { movePath, moveTitle, readableNote } from "@/lib/todo";

const TONE: Record<string, string> = { confirmed: "good", reported_done: "good", failed: "bad", awaiting_approval: "warn", alerted: "warn", submitted: "", expired: "", cancelled: "", proposed: "" };

/** The ledger, newest first: one league's moves, or every league's with a League column. Each move opens its history. */
export async function ActivityTable({ leagueId }: { leagueId?: string }) {
  const rows = await db().select().from(actions).where(leagueId ? eq(actions.leagueId, leagueId) : undefined).orderBy(desc(actions.createdAt)).limit(100);
  // Each move's newest ledger note: why it failed, or that it is held because the site would not show a page it needs.
  const events = rows.length ? await db().select({ actionId: actionEvents.actionId, toStatus: actionEvents.toStatus, note: actionEvents.note, at: actionEvents.at }).from(actionEvents).where(inArray(actionEvents.actionId, rows.map((r) => r.id))) : [];
  const notes = latestNotes(events);
  const leagues = await allLeagues();
  const names = new Map(leagues.map((l) => [l.id, l.name]));
  // A confirmed waiver claim reads pending, won or lost from the roster imports, never a bare "done".
  const claims = await claimStates(db(), rows, events, leagues);
  const now = new Date();
  if (rows.length === 0) return <p className="empty">No moves recorded yet.</p>;
  return (
    <section className="card tight">
      <div className="scroll">
        <table className="rtable" style={{ fontSize: 14 }}>
          <thead>
            <tr>
              <th scope="col">When</th>
              {leagueId ? null : <th scope="col">League</th>}
              <th scope="col">Period</th><th scope="col">Move</th><th scope="col">Status</th><th scope="col">What</th><th scope="col">Latest note</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => {
              const note = notes.get(a.id)?.note;
              const claim = claims.get(a.id);
              const status = claim ? CLAIM_LABEL[claim] : { text: statusLabel(a.status), tone: TONE[a.status] ?? "" };
              return (
                <tr key={a.id}>
                  <td className="nw" data-label="When">{when(a.createdAt, now)}</td>
                  {leagueId ? null : <td data-label="League"><a href={`/l/${a.leagueId}/activity`}>{names.get(a.leagueId) ?? a.leagueId}</a></td>}
                  <td className="nw" data-label="Period">{periodLabel(a.periodKey)}</td>
                  <td data-label="Move">{actionLabel(a.type)}</td>
                  <td><span className={`tag ${status.tone}`}>{status.text}</span></td>
                  <td className="wrap-text"><a href={movePath(a)}>{moveTitle(a)}</a></td>
                  {note ? <td className="wrap-text muted" title={note}>{readableNote(note, 160)}</td> : <td className="wrap-text" />}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
