import { WEEKLY_REPORT_KIND, type WeeklyReport } from "@fa/planner/weekly-report";
import { snapshots } from "@fa/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * The weekly GM report (Kyle, Dec 6 2026: "a Sunday summary of the tank standings, trade talks, G League, and upcoming
 * deadlines"): the newest `weekly-gm-report` snapshot, written by the Sunday 6 PM `weekly-report` run. Read only.
 */
export default async function Report() {
  const [row] = await db()
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, WEEKLY_REPORT_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const report = row?.payload as WeeklyReport | undefined;
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Weekly GM report</h1>
      {!report ? (
        <p className="empty">No report yet: the first one comes Sunday at 6 PM.</p>
      ) : (
        <>
          <p className="muted">Built {when(row!.fetchedAt)}. The next one: Sunday at 6 PM. Gwinnett has its own: the <a href="/baseball/report">Gwinnett weekly report</a>.</p>
          {report.sections.map((s) => (
            <section key={s.id} className="card stack-sm" aria-labelledby={`r-${s.id}`}>
              <h2 id={`r-${s.id}`} className="eyebrow">{s.title}</h2>
              <ul className="plain">{s.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            </section>
          ))}
        </>
      )}
    </main>
  );
}
