import { desc, eq } from "drizzle-orm";
import { snapshots } from "@fa/db";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
type Metrics = { n: number; mae: number; bias: number; rmse: number; spearman?: number };
type SourceName = "ours" | "yahoo" | "fantasypros" | "blend" | "blend21";
/** Item E (docs/MODEL.md → E.): Yahoo's and FantasyPros' projections scored beside ours, written by the Tuesday grader. */
type Sources = {
  scored: number; teams: number; yahooCoverage: number; counted: boolean; countReasons: string[]; fpMapped: boolean; medianYahooAgeHours?: number;
  metrics: Record<SourceName, Metrics>; regret: Record<SourceName, number>;
  summary?: { countedWeeks: number; verdict: string; verdictText: string; pooled: Record<SourceName, Metrics>; regret: Record<SourceName, number>; maeVsOurs: Record<SourceName, { mean: number; ci90: [number, number] }>; regretVsOurs: Record<SourceName, { mean: number; ci90: [number, number] }> };
};
type Grade = { periodKey: string; modelVersion: string; projectedTotal: number; actualTotal: number; starterMae: number; starterBias: number; benchPointsLeft: number; winProbability?: number; won?: boolean; brier?: number; sources?: Sources };
const SOURCE_COLS: Array<[SourceName, string]> = [["ours", "Ours"], ["yahoo", "Yahoo"], ["fantasypros", "FP"], ["blend", "Blend 50/50"]];
type GradedRec = { key: string; kind: string; week: number; summary: string; outcome: string; evidence: string; weeks: number[]; cumulative: number; perWeek: number; winWeeks: number; noBoxScore: number; expectedPerWeek?: number; realizedMinusExpected?: number; repeats: Array<{ week: number }> };
type RecSnapshot = { periodKey: string; throughWeek: number; generatedAt: string; records: GradedRec[]; headline: string; summary: { rows: Array<{ kind: string; outcome: string; count: number; meanPerWeek: number; meanCumulative: number; winRate: number; expectedCount: number; meanExpectedPerWeek?: number; meanRealizedMinusExpected?: number }> } };
const signed = (x: number | undefined) => (x === undefined ? "—" : `${x >= 0 ? "+" : ""}${x.toFixed(1)}`);
type HawksGrade = { date: string; model: string; recommended: number; atPlanTime: number; oracle: number; projectedRecommended: number; starterMae: number; starterBias: number; recommendedDnp: string[] };

export default async function Scorecard() {
  const rows = await db().select().from(snapshots).where(eq(snapshots.kind, "grade")).orderBy(desc(snapshots.fetchedAt)).limit(30);
  const grades = rows.map((r) => r.payload as Grade);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
  const recRows = await db().select().from(snapshots).where(eq(snapshots.kind, "recommendations")).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const recs = recRows[0]?.payload as RecSnapshot | undefined;
  const outcomeLabel = (o: string) => o.replace(/_/g, " ");
  const reviewRows = await db().select().from(snapshots).where(eq(snapshots.kind, "week-review")).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const review = reviewRows[0]?.payload as { periodKey: string; text?: string[] } | undefined;
  const hawksRows = await db().select().from(snapshots).where(eq(snapshots.kind, "hawks-grade")).orderBy(desc(snapshots.periodKey)).limit(30);
  const hawks = hawksRows.map((r) => r.payload as HawksGrade);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  return (
    <div>
      <h1>Scorecard</h1>
      <h2>Hawks · daily lineups</h2>
      {hawks.length === 0 ? <p>No graded days yet. The hawks-grade job scores each day at 6 AM Pacific once the box scores are in.</p> : (
        <>
          <p>
            Over {hawks.length} days: recommended {sum(hawks.map((h) => h.recommended)).toFixed(0)} · lineup at plan time {sum(hawks.map((h) => h.atPlanTime)).toFixed(0)} ({signed(sum(hawks.map((h) => h.recommended - h.atPlanTime)))} from the alerts) · hindsight best {sum(hawks.map((h) => h.oracle)).toFixed(0)} · starter MAE {avg(hawks.map((h) => h.starterMae))?.toFixed(1)} · bias {signed(avg(hawks.map((h) => h.starterBias)))}
          </p>
          <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14, marginBottom: 24 }}>
            <thead><tr><th align="left">Day</th><th align="right">Projected</th><th align="right">Recommended</th><th align="right">At plan time</th><th align="right">Best</th><th align="right">MAE</th><th align="left">Did not play</th></tr></thead>
            <tbody>{hawks.map((h) => (
              <tr key={h.date} style={{ borderTop: "1px solid #2a2d35" }}>
                <td>{h.date}</td><td align="right">{h.projectedRecommended.toFixed(1)}</td><td align="right">{h.recommended.toFixed(1)}</td><td align="right">{h.atPlanTime.toFixed(1)}</td><td align="right">{h.oracle.toFixed(1)}</td><td align="right">{h.starterMae.toFixed(1)}</td><td>{h.recommendedDnp.join(", ")}</td>
              </tr>
            ))}</tbody>
          </table>
        </>
      )}
      <h2>Week in review</h2>
      {!review?.text ? <p>No week reviewed yet. The Tuesday grader writes one with the week grade: every recommended move, what you decided, what Yahoo confirmed, and the lineup against the one you saved.</p> : (
        <div style={{ whiteSpace: "pre-wrap", fontSize: 14, marginBottom: 24 }}>{review.text.join("\n")}</div>
      )}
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
          {grades.some((g) => g.sources) && (() => {
            const withSources = grades.filter((g) => g.sources);
            const tally = withSources[0]?.sources?.summary;
            const f = (x: number | undefined, d = 2) => (x === undefined || Number.isNaN(x) ? "—" : x.toFixed(d));
            return (
              <>
                <h2 style={{ marginTop: 24 }}>Sources</h2>
                <p style={{ fontSize: 14 }}>Yahoo&apos;s projection and FantasyPros&apos; scored beside ours on every imported roster, per player the latest run before his kickoff (item E). A week counts only with all rosters, Yahoo on ≥ 90% of players, a same-week import under 48 h old at kickoff.</p>
                {tally && (
                  <p>
                    <strong>Tally:</strong> {tally.countedWeeks} counted week{tally.countedWeeks === 1 ? "" : "s"} · MAE ours {f(tally.pooled.ours.mae)} · Yahoo {f(tally.pooled.yahoo.mae)} ({tally.maeVsOurs.yahoo.mean >= 0 ? "+" : ""}{f(tally.maeVsOurs.yahoo.mean)} [{f(tally.maeVsOurs.yahoo.ci90[0])}, {f(tally.maeVsOurs.yahoo.ci90[1])}]) · blend {f(tally.pooled.blend.mae)} ({tally.maeVsOurs.blend.mean >= 0 ? "+" : ""}{f(tally.maeVsOurs.blend.mean)} [{f(tally.maeVsOurs.blend.ci90[0])}, {f(tally.maeVsOurs.blend.ci90[1])}]) · bench left ours {f(tally.regret.ours, 1)} / blend {f(tally.regret.blend, 1)} ({tally.regretVsOurs.blend.mean >= 0 ? "+" : ""}{f(tally.regretVsOurs.blend.mean)} [{f(tally.regretVsOurs.blend.ci90[0])}, {f(tally.regretVsOurs.blend.ci90[1])}]) · <strong>{tally.verdict}</strong>: {tally.verdictText}
                  </p>
                )}
                <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14 }}>
                  <thead><tr><th align="left">Week</th><th align="right">Players</th><th align="right">Yahoo cov.</th>{SOURCE_COLS.map(([k, label]) => <th key={k} align="right">MAE {label}</th>)}{SOURCE_COLS.map(([k, label]) => <th key={`r-${k}`} align="right">Bench left {label}</th>)}<th align="left">Counted</th></tr></thead>
                  <tbody>{withSources.map((g) => {
                    const s = g.sources!;
                    return (
                      <tr key={g.periodKey} style={{ borderTop: "1px solid #2a2d35" }}>
                        <td>{g.periodKey}</td><td align="right">{s.scored}</td><td align="right">{(100 * s.yahooCoverage).toFixed(0)}%</td>
                        {SOURCE_COLS.map(([k]) => <td key={k} align="right">{s.metrics[k].n ? f(s.metrics[k].mae) : "—"}{k === "fantasypros" && s.fpMapped ? "*" : ""}</td>)}
                        {SOURCE_COLS.map(([k]) => <td key={`r-${k}`} align="right">{f(s.regret[k], 1)}</td>)}
                        <td>{s.counted ? "yes" : `no: ${s.countReasons.join(", ")}`}</td>
                      </tr>
                    );
                  })}</tbody>
                </table>
                {withSources.some((g) => g.sources!.fpMapped) && <p style={{ fontSize: 12 }}>* FantasyPros mapped onto league points by the walk-forward linear fit from earlier counted weeks.</p>}
              </>
            );
          })()}
        </>
      )}
    </div>
  );
}
