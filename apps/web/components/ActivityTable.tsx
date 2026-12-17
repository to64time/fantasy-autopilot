import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { actionEvents, actions } from "@fa/db";
import { CLAIM_LABEL, claimStates } from "@/lib/claims";
import { allLeagues } from "@/lib/data";
import { db } from "@/lib/db";
import { latestNotes } from "@/lib/executor-state";
import { actionLabel, periodLabel, statusLabel, when } from "@/lib/format";
import { ACTIVITY_PAGE, pageOf } from "@/lib/paging";
import { movePath, moveTitle, readableNote } from "@/lib/todo";

const TONE: Record<string, string> = { confirmed: "good", reported_done: "good", failed: "bad", awaiting_approval: "warn", alerted: "warn", submitted: "", expired: "", cancelled: "", proposed: "" };

/**
 * The ledger, newest first: one league's moves, or every league's with a League column. Each move opens its history.
 * A page is 100 moves; "Older" opens the ones before it (audit U-05: older moves opened only by typing their address).
 */
export async function ActivityTable({ leagueId, before }: { leagueId?: string; before?: Date }) {
  const base = leagueId ? `/l/${encodeURIComponent(leagueId)}/activity` : "/activity";
  const read = await db()
    .select()
    .from(actions)
    .where(and(leagueId ? eq(actions.leagueId, leagueId) : undefined, before ? lt(actions.createdAt, before) : undefined))
    .orderBy(desc(actions.createdAt))
    .limit(ACTIVITY_PAGE + 1);
  const { rows, older } = pageOf(read, ACTIVITY_PAGE, base);
  // Each move's newest ledger note: why it failed, or that it is held because the site would not show a page it needs.
  // Read with the registry (audit P-08).
  const [events, leagues] = await Promise.all([
    rows.length ? db().select({ actionId: actionEvents.actionId, toStatus: actionEvents.toStatus, note: actionEvents.note, at: actionEvents.at }).from(actionEvents).where(inArray(actionEvents.actionId, rows.map((r) => r.id))) : Promise.resolve([]),
    allLeagues(),
  ]);
  const notes = latestNotes(events);
  const names = new Map(leagues.map((l) => [l.id, l.name]));
  // A confirmed waiver claim reads pending, won or lost from the roster imports, never a bare "done".
  const claims = await claimStates(db(), rows, events, leagues);
  const now = new Date();
  if (rows.length === 0) return before ? <p className="empty">No moves before {when(before, now)}. <a href={base}>Newest moves</a></p> : <p className="empty">No moves recorded yet.</p>;
  return (
    <>
    {before ? <p className="notes">Moves before {when(before, now)}. <a href={base}>Newest moves</a></p> : older ? <p className="notes">The newest {rows.length} moves; older ones are under the table.</p> : null}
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
                  {/* The whole note opens on a tap when it was cut (audit U-02: it was a hover title a phone cannot reach). */}
                  {note ? <td className="wrap-text muted">{readableNote(note, 160) === note ? note : <details className="why"><summary>{readableNote(note, 160)}</summary><p>{note}</p></details>}</td> : <td className="wrap-text" />}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
    {older ? <p><a className="btn" href={older}>Older moves</a></p> : null}
    </>
  );
}
