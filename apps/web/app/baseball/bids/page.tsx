import { BASEBALL_BID_WATCH_KIND, type BidWatch } from "@fa/planner/mlb-bid-watch";
import { snapshots } from "@fa/db";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

type Stored = BidWatch & { outcome?: { supersede?: Array<{ player: string; why: string; cancelled: boolean }> } };

/**
 * The rival bid watch (Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct";
 * docs/BASEBALL-BID-WATCH.md): the newest `baseball-bid-watch` snapshot, built by the morning's moves run and by each
 * pass between mornings while a target is in a live auction, from FODS's AAA pending bids and bid history. Read only:
 * every bid waits for Kyle's Approve on the to-do.
 */
export default async function BidsPage() {
  const [row] = await db()
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, "gwinnett"), eq(snapshots.kind, BASEBALL_BID_WATCH_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const w = row?.payload as Stored | undefined;
  const withdrawn = (w?.outcome?.supersede ?? []).filter((s) => s.cancelled);
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Free-agent bids</h1>
      {!w ? (
        <p className="empty">No read yet: the first one comes with the next morning&apos;s moves run, after the desk&apos;s read.</p>
      ) : (
        <>
          <p className="muted">
            Read {when(row!.fetchedAt)} ({w.pass === "morning" ? "the morning's run" : "a watch pass"}). While a target is in a live auction it is read again in the
            afternoon and before the first one ends. Every bid waits for your Approve on the <a href="/l/gwinnett">to-do</a>; the NL East
            picture is on <a href="/baseball/rivals">the rivals page</a>.
          </p>
          {withdrawn.length ? (
            <section className="card stack-sm" aria-labelledby="b-withdrawn">
              <h2 id="b-withdrawn" className="eyebrow">Withdrawn asks</h2>
              <ul className="plain">{withdrawn.map((s, i) => <li key={i}>{s.player}: {s.why}.</li>)}</ul>
            </section>
          ) : null}
          {w.sections.map((s) => (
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
