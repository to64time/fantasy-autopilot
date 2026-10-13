import { desc, eq } from "drizzle-orm";
import { snapshots } from "@fa/db";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
type Grade = { periodKey: string; modelVersion: string; projectedTotal: number; actualTotal: number; starterMae: number; starterBias: number; benchPointsLeft: number; winProbability?: number; won?: boolean; brier?: number };
type GradedRec = { key: string; kind: string; week: number; summary: string; outcome: string; evidence: string; weeks: number[]; cumulative: number; perWeek: number; winWeeks: number; noBoxScore: number; expectedPerWeek?: number; realizedMinusExpected?: number; repeats: Array<{ week: number }> };
type RecSnapshot = { periodKey: string; throughWeek: number; generatedAt: string; records: GradedRec[]; headline: string; summary: { rows: Array<{ kind: string; outcome: string; count: number; meanPerWeek: number; meanCumulative: number; winRate: number; expectedCount: number; meanExpectedPerWeek?: number; meanRealizedMinusExpected?: number }> } };
const signed = (x: number | undefined) => (x === undefined ? "—" : `${x >= 0 ? "+" : ""}${x.toFixed(1)}`);

export default async function Scorecard() {
  const rows = await db().select().from(snapshots).where(eq(snapshots.kind, "grade")).orderBy(desc(snapshots.fetchedAt)).limit(30);
  const grades = rows.map((r) => r.payload as Grade);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
  const recRows = await db().select().from(snapshots).where(eq(snapshots.kind, "recommendations")).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const recs = recRows[0]?.payload as RecSnapshot | undefined;
  const outcomeLabel = (o: string) => o.replace(/_/g, " ");
  return (
    <div>
      <h1>Scorecard</h1>
      <h2>Recommendations</h2>
      {!recs ? <p>No recommendation grades yet. They are rebuilt every Tuesday with the week grade.</p> : (
        <>
          <p>{recs.headline} <span style={{ opacity: 0.7 }}>(rebuilt {recs.generatedAt.slice(0, 10)}; deltas = points of the players added minus the players dropped, from the week first recommended through week {recs.throughWeek})</span></p>
          <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14, marginBottom: 16 }}>
            <thead><tr><th align="left">Kind</th><th align="left">Outcome</th><th align="right">N</th><th align="right">Per week</th><th align="right">Total</th><th align="right">Win weeks</th><th align="right">Expected</th><th align="right">Real − exp</th></tr></thead>
            <tbody>{recs.summary.rows.map((r) => (
              <tr key={`${r.kind}|${r.outcome}`} style={{ borderTop: "1px solid #2a2d35" }}>
                <td>{r.kind.replace(/_/g, " ")}</td><td>{outcomeLabel(r.outcome)}</td><td align="right">{r.count}</td><td align="right">{signed(r.meanPerWeek)}</td><td align="right">{signed(r.meanCumulative)}</td><td align="right">{(100 * r.winRate).toFixed(0)}%</td><td align="right">{signed(r.meanExpectedPerWeek)}</td><td align="right">{signed(r.meanRealizedMinusExpected)}</td>
              </tr>
            ))}</tbody>
          </table>
          <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14, marginBottom: 24 }}>
            <thead><tr><th align="left">Week</th><th align="left">Recommendation</th><th align="left">Outcome</th><th align="right">Weeks</th><th align="right">Per week</th><th align="right">Total</th><th align="right">Won</th><th align="right">Expected</th><th align="right">No box</th></tr></thead>
            <tbody>{[...recs.records].sort((a, b) => a.week - b.week || a.kind.localeCompare(b.kind)).map((r) => (
              <tr key={r.key} style={{ borderTop: "1px solid #2a2d35", opacity: r.outcome === "not_sent" ? 0.6 : 1 }}>
                <td>{r.week}{r.repeats.length ? ` (+${r.repeats.length})` : ""}</td><td>{r.summary}</td><td title={r.evidence}>{outcomeLabel(r.outcome)}</td><td align="right">{r.weeks.length}</td><td align="right">{r.weeks.length ? signed(r.perWeek) : "—"}</td><td align="right">{r.weeks.length ? signed(r.cumulative) : "—"}</td><td align="right">{r.weeks.length ? `${r.winWeeks}/${r.weeks.length}` : "—"}</td><td align="right">{signed(r.expectedPerWeek)}</td><td align="right">{r.noBoxScore || ""}</td>
              </tr>
            ))}</tbody>
          </table>
        </>
      )}
      <h2>Weekly grades</h2>
      {grades.length === 0 ? <p>No graded weeks yet. Grades post on Tuesdays.</p> : (
        <>
          <p>Average bench points left: {avg(grades.map((g) => g.benchPointsLeft))?.toFixed(1)} · starter MAE: {avg(grades.map((g) => g.starterMae))?.toFixed(1)} · Brier: {avg(grades.filter((g) => g.brier !== undefined).map((g) => g.brier!))?.toFixed(3) ?? "—"}</p>
          <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14 }}>
            <thead><tr><th align="left">Week</th><th align="right">Proj</th><th align="right">Actual</th><th align="right">MAE</th><th align="right">Bias</th><th align="right">Bench left</th><th align="right">Win%</th><th align="left">Result</th></tr></thead>
            <tbody>{grades.map((g) => (
              <tr key={g.periodKey} style={{ borderTop: "1px solid #2a2d35" }}>
                <td>{g.periodKey}</td><td align="right">{g.projectedTotal.toFixed(1)}</td><td align="right">{g.actualTotal.toFixed(1)}</td><td align="right">{g.starterMae.toFixed(1)}</td><td align="right">{g.starterBias.toFixed(1)}</td><td align="right">{g.benchPointsLeft.toFixed(1)}</td><td align="right">{g.winProbability !== undefined ? (100 * g.winProbability).toFixed(0) : "—"}</td><td>{g.won === undefined ? "—" : g.won ? "won" : "lost"}</td>
              </tr>
            ))}</tbody>
          </table>
        </>
      )}
    </div>
  );
}
