import { BASEBALL_RULE5_KIND, type Rule5Plan } from "@fa/planner/mlb-rule5";
import { snapshots } from "@fa/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * Gwinnett's Rule V draft plan (Kyle, Jan 1 2027: "Gwinnett Rule V draft plan"; docs/BASEBALL-RULE5.md): the newest
 * `baseball-rule5` snapshot, built each morning after the GM desk's read: who Gwinnett could lose, who deserves a 40-man
 * spot, the best players to take, and which rules are FODS's, Justin's or a working reading until he posts his. Read
 * only: protecting and picking are Kyle's on FODS.
 */
export default async function Rule5Page() {
  const [row] = await db()
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_RULE5_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const p = row?.payload as Rule5Plan | undefined;
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Rule V draft</h1>
      {!p ? (
        <p className="empty">No plan yet: the first one comes the morning after the desk&apos;s next read.</p>
      ) : (
        <>
          <p className="muted">
            Built {when(row!.fetchedAt)}, again each morning after the <a href="/baseball">desk</a>&apos;s read. Protecting and picking are yours on{" "}
            <a href="https://frontofficedynastysports.com/baseball/rule5-draft">FODS</a>; the commissioner has posted no Rule V rules yet, so each rule below says whether it is FODS&apos;s, his, or MLB&apos;s standing in.
          </p>
          {p.sections.map((s) => (
            <section key={s.id} className="card stack-sm" aria-labelledby={`r5-${s.id}`}>
              <h2 id={`r5-${s.id}`} className="eyebrow">{s.title}</h2>
              <ul className="plain">{s.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            </section>
          ))}
        </>
      )}
    </main>
  );
}
