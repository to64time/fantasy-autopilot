import { BASEBALL_NEWS_KIND, type BaseballNews } from "@fa/planner/mlb-news";
import { snapshots } from "@fa/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * Gwinnett's news watch (Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct"; his card
 * "Yes, add ESPN's notes"; docs/BASEBALL-NEWS.md): the newest `baseball-news` snapshot, read each morning (and, in MLB's
 * season, each afternoon) from MLB's Stats API and ESPN's injury list: what is new, the last 30 days, who is hurt now,
 * who has no club, and in the season the 26-man's roles from MLB's box scores. Read only: nothing here is a move.
 */
export default async function NewsPage() {
  const [row] = await db()
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_NEWS_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const n = row?.payload as BaseballNews | undefined;
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Gwinnett news</h1>
      {!n?.sections ? (
        <p className="empty">No read yet: the first one comes the next morning after the desk&apos;s read.</p>
      ) : (
        <>
          <p className="muted">
            Read {when(row!.fetchedAt)} from MLB&apos;s transactions and rosters and ESPN&apos;s injury list{n.inSeason ? ", with the roles from MLB's box scores" : ""}; again{" "}
            {n.inSeason ? "this afternoon and tomorrow morning" : "tomorrow morning"}. Moves are yours on <a href="https://frontofficedynastysports.com/baseball">FODS</a>; the{" "}
            <a href="/baseball">desk</a> has the league&apos;s side.
          </p>
          {n.sections.map((s) => (
            <section key={s.id} className="card stack-sm" aria-labelledby={`n-${s.id}`}>
              <h2 id={`n-${s.id}`} className="eyebrow">{s.title}</h2>
              <ul className="plain">{s.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            </section>
          ))}
        </>
      )}
    </main>
  );
}
