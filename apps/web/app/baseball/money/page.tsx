import { BASEBALL_MONEY_KIND, type MoneyPlan } from "@fa/planner/mlb-money";
import { snapshots } from "@fa/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * Gwinnett's money beyond 2027 (Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct";
 * docs/BASEBALL-MONEY.md): the newest `baseball-money` snapshot, built each morning after the GM desk's read: each
 * season's payroll 2027-2031 against the line (FODS's, and the two MLB proposals'), Kyle's 2027 ceiling, when to dump
 * salary, the extensions and restructures with their winters, strength by season. Read only: every move is Kyle's on
 * FODS.
 */
export default async function MoneyPage() {
  const [row] = await db()
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_MONEY_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const p = row?.payload as MoneyPlan | undefined;
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Money, 2027-2031</h1>
      {!p ? (
        <p className="empty">No plan yet: the first one comes the morning after the desk&apos;s next read.</p>
      ) : (
        <>
          <p className="muted">
            Built {when(row!.fetchedAt)}, again each morning after the <a href="/baseball">desk</a>&apos;s read, on the model&apos;s run of {p.modelDate}. Every move is yours to make on{" "}
            <a href="https://frontofficedynastysports.com/baseball">FODS</a>. In season: the <a href="/baseball/deadline">trade deadline</a> plan.
          </p>
          {p.sections.map((s) => (
            <section key={s.id} className="card stack-sm" aria-labelledby={`m-${s.id}`}>
              <h2 id={`m-${s.id}`} className="eyebrow">{s.title}</h2>
              <ul className="plain">{s.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            </section>
          ))}
        </>
      )}
    </main>
  );
}
