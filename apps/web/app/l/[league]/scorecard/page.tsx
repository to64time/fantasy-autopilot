import { Why } from "@/components/Why";
import { latestSnapshot, leagueOr404, snapshotsOf } from "@/lib/data";
import { signed } from "@/lib/format";
import { siteDay } from "@/lib/site-time";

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
type HawksGrade = { date: string; model: string; recommended: number; atPlanTime: number; saved?: number; savedFrom?: "confirmed" | "unchanged"; oracle: number; projectedRecommended: number; starterMae: number; starterBias: number; recommendedDnp: string[] };
/** What was actually set on Fantrax (audit BUG-156); a grade from before Nov 2026 has none and counts its recommendation, as it did. */
const savedOf = (h: HawksGrade) => h.saved ?? h.recommended;

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const words = (o: string) => o.replace(/_/g, " ");

export default async function Scorecard({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  if (l.sport === "nba") {
    const hawks = await snapshotsOf<HawksGrade>(l.id, "hawks-grade", 30);
    return (
      <section className="card tight" aria-labelledby="days">
        <h2 id="days" className="eyebrow" style={{ margin: "0 8px 8px" }}>Daily lineups</h2>
        {hawks.length === 0 ? <p className="empty" style={{ margin: "0 8px" }}>No graded days yet. The hawks-grade job scores each day at 6 AM Pacific once the box scores are in.</p> : (
          <>
            <p className="num" style={{ margin: "0 8px 10px" }}>
              Over {hawks.length} days: saved on Fantrax {sum(hawks.map(savedOf)).toFixed(0)} · morning lineup {sum(hawks.map((h) => h.atPlanTime)).toFixed(0)} ({signed(sum(hawks.map((h) => savedOf(h) - h.atPlanTime)))} from the saves) · last recommended {sum(hawks.map((h) => h.recommended)).toFixed(0)} · hindsight best {sum(hawks.map((h) => h.oracle)).toFixed(0)} · starter MAE {avg(hawks.map((h) => h.starterMae))?.toFixed(1)} · bias {signed(avg(hawks.map((h) => h.starterBias)))}
            </p>
            <div className="scroll">
              <table style={{ fontSize: 14 }}>
                <thead><tr><th scope="col">Day</th><th scope="col" className="r">Projected</th><th scope="col" className="r">Saved</th><th scope="col" className="r">Recommended</th><th scope="col" className="r">Morning</th><th scope="col" className="r">Best</th><th scope="col" className="r">MAE</th><th scope="col">Did not play</th></tr></thead>
                <tbody>{hawks.map((h) => (
                  <tr key={h.date}><td>{h.date}</td><td className="r">{h.projectedRecommended.toFixed(1)}</td><td className="r">{h.saved !== undefined ? h.saved.toFixed(1) : "—"}</td><td className="r">{h.recommended.toFixed(1)}</td><td className="r">{h.atPlanTime.toFixed(1)}</td><td className="r">{h.oracle.toFixed(1)}</td><td className="r">{h.starterMae.toFixed(1)}</td><td>{h.recommendedDnp.join(", ")}</td></tr>
                ))}</tbody>
              </table>
            </div>
          </>
        )}
      </section>
    );
  }
  // Read together (audit P-08).
  const [grades, recSnap, reviewSnap] = await Promise.all([snapshotsOf<Grade>(l.id, "grade", 30), latestSnapshot<RecSnapshot>(l.id, "recommendations"), latestSnapshot<{ periodKey: string; text?: string[] }>(l.id, "week-review")]);
  const recs = recSnap?.payload;
  const review = reviewSnap?.payload;
  const withSources = grades.filter((g) => g.sources);
  const tally = withSources[0]?.sources?.summary;
  const f = (x: number | undefined, d = 2) => (x === undefined || Number.isNaN(x) ? "—" : x.toFixed(d));
  return (
    <>
      <section className="card stack-sm" aria-labelledby="review">
        <h2 id="review" className="eyebrow">Week in review{review ? ` · ${review.periodKey}` : ""}</h2>
        {!review?.text ? <p className="empty">No week reviewed yet. The Tuesday grader writes one with the week grade: every recommended move, what you decided, what Yahoo confirmed, and the lineup against the one you saved.</p> : (
          <div style={{ whiteSpace: "pre-wrap", fontSize: 15 }}>{review.text.join("\n")}</div>
        )}
      </section>

      <section className="card tight" aria-labelledby="recs">
        <h2 id="recs" className="eyebrow" style={{ margin: "0 8px 8px" }}>Recommendations</h2>
        {!recs ? <p className="empty" style={{ margin: "0 8px" }}>No recommendation grades yet. They are rebuilt every Tuesday with the week grade.</p> : (
          <>
            <p style={{ margin: "0 8px 10px" }}>{recs.headline} <span className="muted">(rebuilt {siteDay(recs.generatedAt)}; deltas = points of the players added minus the players dropped, from the week first recommended through week {recs.throughWeek})</span></p>
            <div className="scroll">
              <table style={{ fontSize: 14 }}>
                <thead><tr><th scope="col">Kind</th><th scope="col">Outcome</th><th scope="col" className="r">N</th><th scope="col" className="r">Per week</th><th scope="col" className="r">Total</th><th scope="col" className="r">Win weeks</th><th scope="col" className="r">Expected</th><th scope="col" className="r">Real − exp</th></tr></thead>
                <tbody>{recs.summary.rows.map((r) => (
                  <tr key={`${r.kind}|${r.outcome}`}><td>{words(r.kind)}</td><td>{words(r.outcome)}</td><td className="r">{r.count}</td><td className="r">{signed(r.meanPerWeek)}</td><td className="r">{signed(r.meanCumulative)}</td><td className="r">{(100 * r.winRate).toFixed(0)}%</td><td className="r">{signed(r.meanExpectedPerWeek)}</td><td className="r">{signed(r.meanRealizedMinusExpected)}</td></tr>
                ))}</tbody>
              </table>
            </div>
            <div className="scroll" style={{ marginTop: 12 }}>
              <table style={{ fontSize: 14 }}>
                <thead><tr><th scope="col">Week</th><th scope="col">Recommendation</th><th scope="col">Outcome</th><th scope="col" className="r">Weeks</th><th scope="col" className="r">Per week</th><th scope="col" className="r">Total</th><th scope="col" className="r">Won</th><th scope="col" className="r">Expected</th><th scope="col" className="r">No box</th></tr></thead>
                <tbody>{[...recs.records].sort((a, b) => a.week - b.week || a.kind.localeCompare(b.kind)).map((r) => (
                  <tr key={r.key} className={r.outcome === "not_sent" ? "dim" : undefined}>
                    <td>{r.week}{r.repeats.length ? ` (+${r.repeats.length})` : ""}</td><td className="wrap-text">{r.summary}</td><td><Why note={r.evidence}><span>{words(r.outcome)}</span></Why></td><td className="r">{r.weeks.length}</td><td className="r">{r.weeks.length ? signed(r.perWeek) : "—"}</td><td className="r">{r.weeks.length ? signed(r.cumulative) : "—"}</td><td className="r">{r.weeks.length ? `${r.winWeeks}/${r.weeks.length}` : "—"}</td><td className="r">{signed(r.expectedPerWeek)}</td><td className="r">{r.noBoxScore || ""}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <section className="card tight" aria-labelledby="grades">
        <h2 id="grades" className="eyebrow" style={{ margin: "0 8px 8px" }}>Weekly grades</h2>
        {grades.length === 0 ? <p className="empty" style={{ margin: "0 8px" }}>No graded weeks yet. Grades post on Tuesdays.</p> : (
          <>
            <p className="num" style={{ margin: "0 8px 10px" }}>Average bench points left: {avg(grades.map((g) => g.benchPointsLeft))?.toFixed(1)} · starter MAE: {avg(grades.map((g) => g.starterMae))?.toFixed(1)} · Brier: {avg(grades.filter((g) => g.brier !== undefined).map((g) => g.brier!))?.toFixed(3) ?? "—"}</p>
            <div className="scroll">
              <table style={{ fontSize: 14 }}>
                <thead><tr><th scope="col">Week</th><th scope="col" className="r">Proj</th><th scope="col" className="r">Actual</th><th scope="col" className="r">MAE</th><th scope="col" className="r">Bias</th><th scope="col" className="r">Bench left</th><th scope="col" className="r">Win%</th><th scope="col">Result</th></tr></thead>
                <tbody>{grades.map((g) => (
                  <tr key={g.periodKey}><td>{g.periodKey}</td><td className="r">{g.projectedTotal.toFixed(1)}</td><td className="r">{g.actualTotal.toFixed(1)}</td><td className="r">{g.starterMae.toFixed(1)}</td><td className="r">{g.starterBias.toFixed(1)}</td><td className="r">{g.benchPointsLeft.toFixed(1)}</td><td className="r">{g.winProbability !== undefined ? (100 * g.winProbability).toFixed(0) : "—"}</td><td>{g.won === undefined ? "—" : g.won ? "won" : "lost"}</td></tr>
                ))}</tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {withSources.length > 0 ? (
        <section className="card tight" aria-labelledby="sources">
          <h2 id="sources" className="eyebrow" style={{ margin: "0 8px 8px" }}>Sources</h2>
          <p className="notes" style={{ margin: "0 8px 8px" }}>Yahoo&apos;s projection and FantasyPros&apos; scored beside ours on every imported roster, per player the latest run before his kickoff (item E). A week counts only with all rosters, Yahoo on ≥ 90% of players, a same-week import under 48 h old at kickoff.</p>
          {tally ? (
            <p style={{ margin: "0 8px 10px" }}>
              <b>Tally:</b> {tally.countedWeeks} counted week{tally.countedWeeks === 1 ? "" : "s"} · MAE ours {f(tally.pooled.ours.mae)} · Yahoo {f(tally.pooled.yahoo.mae)} ({tally.maeVsOurs.yahoo.mean >= 0 ? "+" : ""}{f(tally.maeVsOurs.yahoo.mean)} [{f(tally.maeVsOurs.yahoo.ci90[0])}, {f(tally.maeVsOurs.yahoo.ci90[1])}]) · blend {f(tally.pooled.blend.mae)} ({tally.maeVsOurs.blend.mean >= 0 ? "+" : ""}{f(tally.maeVsOurs.blend.mean)} [{f(tally.maeVsOurs.blend.ci90[0])}, {f(tally.maeVsOurs.blend.ci90[1])}]) · bench left ours {f(tally.regret.ours, 1)} / blend {f(tally.regret.blend, 1)} ({tally.regretVsOurs.blend.mean >= 0 ? "+" : ""}{f(tally.regretVsOurs.blend.mean)} [{f(tally.regretVsOurs.blend.ci90[0])}, {f(tally.regretVsOurs.blend.ci90[1])}]) · <b>{tally.verdict}</b>: {tally.verdictText}
            </p>
          ) : null}
          <div className="scroll">
            <table style={{ fontSize: 14 }}>
              <thead><tr><th scope="col">Week</th><th scope="col" className="r">Players</th><th scope="col" className="r">Yahoo cov.</th>{SOURCE_COLS.map(([k, label]) => <th scope="col" key={k} className="r">MAE {label}</th>)}{SOURCE_COLS.map(([k, label]) => <th scope="col" key={`r-${k}`} className="r">Bench left {label}</th>)}<th scope="col">Counted</th></tr></thead>
              <tbody>{withSources.map((g) => {
                const s = g.sources!;
                return (
                  <tr key={g.periodKey}>
                    <td>{g.periodKey}</td><td className="r">{s.scored}</td><td className="r">{(100 * s.yahooCoverage).toFixed(0)}%</td>
                    {SOURCE_COLS.map(([k]) => <td key={k} className="r">{s.metrics[k].n ? f(s.metrics[k].mae) : "—"}{k === "fantasypros" && s.fpMapped ? "*" : ""}</td>)}
                    {SOURCE_COLS.map(([k]) => <td key={`r-${k}`} className="r">{f(s.regret[k], 1)}</td>)}
                    <td>{s.counted ? "yes" : `no: ${s.countReasons.join(", ")}`}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          {withSources.some((g) => g.sources!.fpMapped) && <p className="notes" style={{ margin: "8px 8px 0" }}>* FantasyPros mapped onto league points by the walk-forward linear fit from earlier counted weeks.</p>}
        </section>
      ) : null}
    </>
  );
}
