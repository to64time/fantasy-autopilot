import { desc, sql } from "drizzle-orm";
import { pauses, snapshots } from "@fa/db";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function System() {
  const d = db();
  const freshness = await d
    .select({ source: snapshots.source, kind: snapshots.kind, latest: sql<string>`max(${snapshots.fetchedAt})` })
    .from(snapshots)
    .groupBy(snapshots.source, snapshots.kind)
    .orderBy(desc(sql`max(${snapshots.fetchedAt})`));
  const active = await d.select().from(pauses).where(sql`${pauses.clearedAt} is null`);
  return (
    <div>
      <h1>System</h1>
      <h2>Pauses</h2>
      {active.length === 0 ? <p>None.</p> : <ul>{active.map((p) => <li key={p.id}>{p.leagueId ?? "global"} {p.actionType ?? ""}: {p.reason}</li>)}</ul>}
      <h2>Data freshness</h2>
      <table style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">Source</th><th align="left">Kind</th><th align="left">Latest</th></tr></thead>
        <tbody>{freshness.map((f) => <tr key={`${f.source}|${f.kind}`} style={{ borderTop: "1px solid #2a2d35" }}><td>{f.source}</td><td>{f.kind}</td><td>{String(f.latest).slice(0, 16)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
