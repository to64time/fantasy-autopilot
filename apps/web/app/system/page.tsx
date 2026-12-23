import { desc, eq, sql } from "drizzle-orm";
import { browserSessions, browserlessMonth, executorLeases, latestExecutorVersion, pauses, snapshots } from "@fa/db";
import { Strip } from "@/components/Strip";
import { allLeagues } from "@/lib/data";
import { db } from "@/lib/db";
import { describeCloudCheck, describeLease } from "@/lib/executor-state";
import { ago, when } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function System() {
  const d = db();
  // Read together (audit P-08). The group-by passes over every snapshot row; this page is opened rarely (audit P-09).
  // The sealed text never leaves the database: only when and how the session was last used.
  const now = new Date();
  const [freshness, active, leases, [cloud], leagueRows] = await Promise.all([
    d
      .select({ leagueId: snapshots.leagueId, source: snapshots.source, kind: snapshots.kind, latest: sql<string>`max(${snapshots.fetchedAt})` })
      .from(snapshots)
      .groupBy(snapshots.leagueId, snapshots.source, snapshots.kind)
      .orderBy(desc(sql`max(${snapshots.fetchedAt})`)),
    d.select().from(pauses).where(sql`${pauses.clearedAt} is null`),
    d.select().from(executorLeases),
    d
      .select({ exportedAt: browserSessions.exportedAt, savedBy: browserSessions.savedBy, savedAt: browserSessions.savedAt, lastCheck: browserSessions.lastCheck, lastCheckedAt: browserSessions.lastCheckedAt })
      .from(browserSessions)
      .where(eq(browserSessions.platform, "yahoo")),
    allLeagues(),
  ]);
  // The code each PC loop last said it runs (audit X-01); none before a loop on that code has started.
  const versions = new Map(await Promise.all(leases.map(async (l) => [l.leagueId, await latestExecutorVersion(d, l.leagueId).catch(() => undefined)] as const)));
  const codeLine = (leagueId: string): string => {
    const v = versions.get(leagueId);
    if (!v) return "";
    const behind = v.behindExecutor === undefined ? "" : v.behindExecutor === 0 ? ", up to date with main" : `, ${v.behindExecutor} change${v.behindExecutor > 1 ? "s" : ""} behind main: run restart-loop.cmd`;
    return ` · PC code ${v.commit.slice(0, 7)}${v.branch && v.branch !== "main" ? ` on ${v.branch}` : ""}${behind} (checked ${when(v.at, now)})`;
  };
  // The month's Browserless use by the jobs' own count (audit R-05); a failed read leaves the card out.
  const units = await browserlessMonth(d, now).catch(() => undefined);
  const check = cloud ? describeCloudCheck(cloud.lastCheck) : undefined;
  const names = new Map(leagueRows.map((l) => [l.id, l.name]));
  const league = (id: string | null) => (id ? (names.get(id) ?? id) : "all leagues");
  return (
    <main className="wrap stack">
      <div className="stack-sm">
        <h1 className="disp" style={{ fontSize: 34 }}>System</h1>
        <Strip />
      </div>
      <section className="card stack-sm" aria-labelledby="pauses">
        <h2 id="pauses" className="eyebrow">Pauses</h2>
        {active.length === 0 ? <p className="empty">None.</p> : <ul className="plain">{active.map((p) => <li key={p.id}>{league(p.leagueId)} {p.actionType ?? ""}: {p.reason}</li>)}</ul>}
      </section>
      <section className="card stack-sm" aria-labelledby="executors">
        <h2 id="executors" className="eyebrow">Executors</h2>
        {leases.length === 0 ? <p className="empty">No executor has worked on Yahoo yet.</p> : (
          <ul className="plain">{leases.map((l) => <li key={l.leagueId}><b>{league(l.leagueId)}</b>: {describeLease(l, now)}{l.lastPassAt ? ` · last pass ${when(l.lastPassAt, now)} (${ago(l.lastPassAt, now)})` : ""} · last holder {l.holder}{codeLine(l.leagueId)}</li>)}</ul>
        )}
      </section>
      <section className="card stack-sm" aria-labelledby="cloud">
        <h2 id="cloud" className="eyebrow">Cloud browser</h2>
        {!cloud || !check ? (
          <p className="empty">Not set up: no Yahoo session exported yet (SETUP §9).</p>
        ) : (
          <ul className="plain">
            <li>Last check: {check.label} ({when(cloud.lastCheckedAt, now)})</li>
            {check.todo ? <li>To do: {check.todo}</li> : null}
            <li>Session exported from the PC {when(cloud.exportedAt, now)}; last saved by {cloud.savedBy} {when(cloud.savedAt, now)}</li>
          </ul>
        )}
      </section>
      {units ? (
        <section className="card stack-sm" aria-labelledby="units">
          <h2 id="units" className="eyebrow">Browserless units</h2>
          <ul className="plain">
            <li className={units.level >= 90 ? "bad" : units.level >= 70 ? "warn" : undefined}>
              About {units.units.toLocaleString("en-US")} of {units.cap.toLocaleString("en-US")} used in {units.month} ({units.percent}%), over {units.connections} connection{units.connections === 1 ? "" : "s"}
            </li>
            {units.byLabel.length > 0 && <li>By site: {units.byLabel.map((r) => `${r.label} ${r.units}`).join(" · ")}</li>}
            <li>The jobs' own count since the meter went live; Browserless's dashboard has the exact figure. You get one push at 70% and one at 90%.</li>
          </ul>
        </section>
      ) : null}
      <section className="card tight" aria-labelledby="fresh">
        <h2 id="fresh" className="eyebrow" style={{ margin: "0 8px 8px" }}>Data freshness</h2>
        <div className="scroll">
          <table style={{ fontSize: 14 }}>
            <thead><tr><th scope="col">League</th><th scope="col">Source</th><th scope="col">Kind</th><th scope="col">Latest</th><th scope="col" className="r">Age</th></tr></thead>
            <tbody>{freshness.map((f) => <tr key={`${f.leagueId}|${f.source}|${f.kind}`}><td>{f.leagueId ? league(f.leagueId) : "shared"}</td><td>{f.source}</td><td>{f.kind}</td><td>{when(new Date(f.latest), now)}</td><td className="r">{ago(new Date(f.latest), now)}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
