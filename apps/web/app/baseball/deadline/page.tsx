import { BASEBALL_DEADLINE_KIND, type DeadlinePlan } from "@fa/planner/mlb-deadline";
import { snapshots } from "@fa/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * Gwinnett's 2027 trade deadline plan (Kyle, Dec 16 2026: "start building them all if you can"; docs/BASEBALL-DEADLINE.md):
 * the newest `baseball-deadline` snapshot, built each morning after the GM desk's read: the deadline and its phases,
 * buy, hold or sell from the NL East race, the money under Kyle's ceiling, the buy and sell offers both teams should
 * take, the core never offered. Read only: each pitch goes out on Kyle's Approve through the trade agent, and a yes is
 * his to make on FODS.
 */
export default async function DeadlinePage() {
  const [row] = await db()
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_DEADLINE_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const p = row?.payload as DeadlinePlan | undefined;
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Trade deadline</h1>
      {!p ? (
        <p className="empty">No plan yet: the first one comes the morning after the desk&apos;s next read.</p>
      ) : (
        <>
          <p className="muted">
            Built {when(row!.fetchedAt)}, again each morning after the <a href="/baseball">desk</a>&apos;s read. Pitches wait for your Approve in{" "}
            <a href="/baseball/trades">trade talks</a>; a yes is yours to make on <a href="https://frontofficedynastysports.com/baseball">FODS</a>. The race:{" "}
            <a href="/baseball/rivals">NL East rivals</a>.
          </p>
          {p.sections.map((s) => (
            <section key={s.id} className="card stack-sm" aria-labelledby={`d-${s.id}`}>
              <h2 id={`d-${s.id}`} className="eyebrow">{s.title}</h2>
              <ul className="plain">{s.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            </section>
          ))}
        </>
      )}
    </main>
  );
}
