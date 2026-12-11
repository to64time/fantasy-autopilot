import { GWINNETT_REPORT_KIND, type GwinnettReport } from "@fa/planner/mlb-weekly-report";
import { snapshots } from "@fa/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * The weekly Gwinnett report (Kyle, Dec 11 2026; docs/BASEBALL-REPORT.md): the newest `baseball-weekly-report`
 * snapshot, written by the Sunday 6 PM `baseball-report` run: the NL East race, money against the tax line, the farm,
 * the open moves and the league's week. Read only: every move is Kyle's own, on FODS.
 */
export default async function GwinnettReportPage() {
  const [row] = await db()
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, GWINNETT_REPORT_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const report = row?.payload as GwinnettReport | undefined;
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Gwinnett weekly report</h1>
      {!report ? (
        <p className="empty">No report yet: the first one comes Sunday at 6 PM.</p>
      ) : (
        <>
          <p className="muted">
            Built {when(row!.fetchedAt)}. The next one: Sunday at 6 PM. The daily read is on the <a href="/baseball">Baseball</a> page.
          </p>
          {report.sections.map((s) => (
            <section key={s.id} className="card stack-sm" aria-labelledby={`g-${s.id}`}>
              <h2 id={`g-${s.id}`} className="eyebrow">{s.title}</h2>
              <ul className="plain">{s.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            </section>
          ))}
        </>
      )}
    </main>
  );
}
