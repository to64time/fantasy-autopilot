import { BASEBALL_RIVALS_KIND, type RivalTracker } from "@fa/planner/mlb-rivals";
import { snapshots } from "@fa/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * The NL East rival tracker (Kyle, Dec 16 2026: "lets start all of these"; docs/BASEBALL-RIVALS.md): the newest
 * `baseball-rivals` snapshot, built each morning after the GM desk's read: the race with Gwinnett's bid plan against
 * the threat's best response, the counters, each rival's roster, money and moves. Read only: every move is Kyle's own,
 * on FODS.
 */
export default async function RivalsPage() {
  const [row] = await db()
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_RIVALS_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const t = row?.payload as RivalTracker | undefined;
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>NL East rivals</h1>
      {!t ? (
        <p className="empty">No read yet: the first one comes the morning after the desk&apos;s next read.</p>
      ) : (
        <>
          <p className="muted">
            Built {when(row!.fetchedAt)}, again each morning after the <a href="/baseball">desk</a>&apos;s read. Moves are yours on{" "}
            <a href="https://frontofficedynastysports.com/baseball">FODS</a>. The Sunday picture: the <a href="/baseball/report">weekly report</a>.
          </p>
          {t.sections.map((s) => (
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
