import { desc, eq } from "drizzle-orm";
import { snapshots } from "@fa/db";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
type Grade = { periodKey: string; modelVersion: string; projectedTotal: number; actualTotal: number; starterMae: number; starterBias: number; benchPointsLeft: number; winProbability?: number; won?: boolean; brier?: number };

export default async function Scorecard() {
  const rows = await db().select().from(snapshots).where(eq(snapshots.kind, "grade")).orderBy(desc(snapshots.fetchedAt)).limit(30);
  const grades = rows.map((r) => r.payload as Grade);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
  return (
    <div>
      <h1>Scorecard</h1>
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
