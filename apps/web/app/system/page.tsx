import { desc, eq, sql } from "drizzle-orm";
import { browserSessions, executorLeases, pauses, snapshots } from "@fa/db";
import { db } from "@/lib/db";
import { describeCloudCheck, describeLease } from "@/lib/executor-state";

export const dynamic = "force-dynamic";

export default async function System() {
  const d = db();
  const freshness = await d
    .select({ source: snapshots.source, kind: snapshots.kind, latest: sql<string>`max(${snapshots.fetchedAt})` })
    .from(snapshots)
    .groupBy(snapshots.source, snapshots.kind)
    .orderBy(desc(sql`max(${snapshots.fetchedAt})`));
  const active = await d.select().from(pauses).where(sql`${pauses.clearedAt} is null`);
  const now = new Date();
  const leases = await d.select().from(executorLeases);
  // The sealed text never leaves the database: only when and how the session was last used.
  const [cloud] = await d
    .select({ exportedAt: browserSessions.exportedAt, savedBy: browserSessions.savedBy, savedAt: browserSessions.savedAt, lastCheck: browserSessions.lastCheck, lastCheckedAt: browserSessions.lastCheckedAt })
    .from(browserSessions)
    .where(eq(browserSessions.platform, "yahoo"));
  const check = cloud ? describeCloudCheck(cloud.lastCheck) : undefined;
  const when = (t: Date | null | undefined) => (t ? `${t.toISOString().slice(0, 16).replace("T", " ")} UTC` : "never");
  return (
    <div>
      <h1>System</h1>
      <h2>Pauses</h2>
      {active.length === 0 ? <p>None.</p> : <ul>{active.map((p) => <li key={p.id}>{p.leagueId ?? "global"} {p.actionType ?? ""}: {p.reason}</li>)}</ul>}
      <h2>Executors</h2>
      {leases.length === 0 ? <p>No executor has worked on Yahoo yet.</p> : <ul>{leases.map((l) => <li key={l.leagueId}>{l.leagueId}: {describeLease(l, now)}</li>)}</ul>}
      <h2>Cloud browser</h2>
      {!cloud || !check ? (
        <p>Not set up: no Yahoo session exported yet (SETUP §8).</p>
      ) : (
        <ul>
          <li>Last check: {check.label} ({when(cloud.lastCheckedAt)})</li>
          {check.todo ? <li>To do: {check.todo}</li> : null}
          <li>Session exported from the PC {when(cloud.exportedAt)}; last saved by {cloud.savedBy} {when(cloud.savedAt)}</li>
        </ul>
      )}
      <h2>Data freshness</h2>
      <table style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">Source</th><th align="left">Kind</th><th align="left">Latest</th></tr></thead>
        <tbody>{freshness.map((f) => <tr key={`${f.source}|${f.kind}`} style={{ borderTop: "1px solid #2a2d35" }}><td>{f.source}</td><td>{f.kind}</td><td>{String(f.latest).slice(0, 16)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
