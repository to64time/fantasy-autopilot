import { BASEBALL_DESK_KIND, type BaseballDesk } from "@fa/planner/mlb-desk";
import { snapshots } from "@fa/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * The baseball GM desk (Kyle, Dec 10 2026: "and start on 1"; docs/BASEBALL-DESK.md): the newest `baseball-desk`
 * snapshot, written each morning by the `baseball-desk` run from FODS's AAA pages and the league's Slack. Read only:
 * every move is Kyle's own, on FODS.
 */
export default async function Baseball() {
  const [row] = await db()
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_DESK_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const desk = row?.payload as BaseballDesk | undefined;
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Gwinnett desk</h1>
      <p><a href="/baseball/trades">Trade talks</a> · <a href="/baseball/rivals">NL East rivals</a> · <a href="/baseball/bids">Free-agent bids</a> · <a href="/baseball/deadline">Trade deadline</a> · <a href="/baseball/money">Money, 2027-2031</a> · <a href="/baseball/draft">Draft day</a> · <a href="/baseball/rule5">Rule V draft</a> · <a href="/baseball/news">News</a></p>
      {!desk ? (
        <p className="empty">No read yet: the first one comes the next morning after 8 AM.</p>
      ) : (
        <>
          <p className="muted">
            Read {when(row!.fetchedAt)}. The next read: tomorrow morning after 8 AM. Moves are yours on{" "}
            <a href="https://frontofficedynastysports.com/baseball">FODS</a>. The Sunday picture: the <a href="/baseball/report">weekly report</a>.
          </p>
          {desk.sections.map((s) => (
            <section key={s.id} className="card stack-sm" aria-labelledby={`b-${s.id}`}>
              <h2 id={`b-${s.id}`} className="eyebrow">{s.title}</h2>
              <ul className="plain">{s.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            </section>
          ))}
        </>
      )}
    </main>
  );
}
