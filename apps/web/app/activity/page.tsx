import { desc, inArray } from "drizzle-orm";
import { actionEvents, actions } from "@fa/db";
import { db } from "@/lib/db";
import { latestNotes } from "@/lib/executor-state";

export const dynamic = "force-dynamic";

export default async function Activity() {
  const rows = await db().select().from(actions).orderBy(desc(actions.createdAt)).limit(100);
  // Each move's newest ledger note: why it failed, or that it is held because Yahoo would not show a page it needs.
  const events = rows.length ? await db().select({ actionId: actionEvents.actionId, note: actionEvents.note, at: actionEvents.at }).from(actionEvents).where(inArray(actionEvents.actionId, rows.map((r) => r.id))) : [];
  const notes = latestNotes(events);
  return (
    <div>
      <h1>Activity</h1>
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14 }}>
        <thead><tr><th align="left">When</th><th align="left">Period</th><th align="left">Type</th><th align="left">Status</th><th align="left">Summary</th><th align="left">Latest note</th></tr></thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id} style={{ borderTop: "1px solid #2a2d35" }}>
              <td>{a.createdAt.toISOString().slice(0, 16).replace("T", " ")}</td><td>{a.periodKey}</td><td>{a.type}</td><td>{a.status}</td><td>{(a.explanation as { summary?: string } | null)?.summary ?? ""}</td><td title={notes.get(a.id)?.note}>{(notes.get(a.id)?.note ?? "").slice(0, 140)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
