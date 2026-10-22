import { and, desc, eq } from "drizzle-orm";
import { actions, snapshots } from "@fa/db";
import { db } from "@/lib/db";
import { type HawksPlanPayload, latestHawksPlan, lockCheckLine } from "@/lib/hawks";
import { type HawksGradePayload, playerRecords, rosterRows } from "@/lib/hawks-team";

export const dynamic = "force-dynamic";
const signed = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;

export default async function Hawks() {
  const d = db();
  const latest = await latestHawksPlan();
  const gradeRows = await d.select().from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, "hawks-grade"))).orderBy(desc(snapshots.periodKey)).limit(60);
  const grades = gradeRows.map((r) => r.payload as HawksGradePayload);
  const ledger = await d.select().from(actions).where(and(eq(actions.leagueId, "hawks"), eq(actions.type, "set_lineup"))).orderBy(desc(actions.createdAt)).limit(14);
  if (!latest) {
    return (
      <div>
        <h1>Hawks</h1>
        <p>No daily plan recorded yet. The hawks-daily job writes one at 9 AM and 3 PM Pacific once the Fantrax cookie is in place (docs/SETUP.md §8).</p>
      </div>
    );
  }
  const plan: HawksPlanPayload = latest.plan;
  const records = playerRecords(grades);
  const rows = rosterRows(plan, records);
  const ros = new Map((plan.ros ?? []).map((r) => [r.id, r]));
  const gain = plan.expected - plan.currentExpected;
  const fromAlerts = grades.reduce((s, g) => s + g.recommended - g.atPlanTime, 0);
  return (
    <div>
      <h1>Hawks · {plan.date}{plan.record ? <span style={{ opacity: 0.7, fontSize: 18 }}> · {plan.record}{plan.rank ? `, ${plan.rank}` : ""}</span> : null}</h1>
      <p>
        Fantrax period {plan.fantraxPeriod ?? "?"} · {plan.games} NBA games · best lineup {plan.expected.toFixed(1)} vs current {plan.currentExpected.toFixed(1)} ({signed(gain)}) · {plan.model}
        {latest.action ? ` · today's ledger row: ${latest.action.status}` : plan.moves.length ? "" : " · no moves needed"}
      </p>
      {plan.moves.length > 0 && <p>Moves: {plan.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join("; ")}</p>}
      {plan.matchup ? (
        <p>Matchup vs {plan.matchup.opponentName ?? plan.matchup.opponentTeamId} ({plan.matchup.window === "fantrax" ? `period ${plan.matchup.period}: ` : ""}{plan.matchup.dates.join(" + ")}{plan.matchup.daysPlayed ? `, ${plan.matchup.daysPlayed} day${plan.matchup.daysPlayed === 1 ? "" : "s"} already played` : ""}{plan.matchup.window === "assumed" ? ", today + tomorrow assumed" : ""}): <b>P(win) {(100 * plan.matchup.pWin).toFixed(0)}%</b> · {plan.matchup.expected.toFixed(0)} vs {plan.matchup.theirExpected.toFixed(0)} expected · my p10-p90 {plan.matchup.p10.toFixed(0)}-{plan.matchup.p90.toFixed(0)}</p>
      ) : plan.matchupNote ? <p style={{ opacity: 0.7 }}>Matchup odds: {plan.matchupNote}</p> : null}
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14 }}>
        <thead>
          <tr>
            <th align="left">Slot</th><th align="left">Player</th><th align="left">Pos</th><th align="right">Proj</th><th align="left">Why</th><th align="right">Days</th><th align="right">Avg proj</th><th align="right">Avg actual</th><th align="left">Last games</th><th align="right">Next 7d</th><th align="right">ROS</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} style={{ borderTop: "1px solid #2a2d35", opacity: r.recommendedSlot ? 1 : r.currentSlot === "IR" ? 0.5 : 0.75 }}>
              <td>{r.recommendedSlot ?? r.currentSlot}{r.recommendedSlot && r.recommendedSlot !== r.currentSlot ? <span style={{ opacity: 0.6 }}> ← {r.currentSlot}</span> : null}</td>
              <td>{r.name}</td>
              <td>{r.positions.join("/")}</td>
              <td align="right">{r.expected.toFixed(1)}</td>
              <td style={{ opacity: 0.75, fontSize: 13 }}>{r.note}</td>
              <td align="right">{r.record ? `${r.record.gamesPlayed}/${r.record.gamesProjected}` : "—"}</td>
              <td align="right">{r.record ? r.record.meanExpected.toFixed(1) : "—"}</td>
              <td align="right">{r.record ? r.record.meanActual.toFixed(1) : "—"}</td>
              <td style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }}>{r.record ? r.record.recent.map((x) => x.toFixed(0)).join(" ") : ""}</td>
              <td align="right" title={ros.get(r.id)?.note}>{ros.has(r.id) ? `${ros.get(r.id)!.horizon.toFixed(0)} (${ros.get(r.id)!.horizonGames}g)` : "—"}</td>
              <td align="right" title={ros.get(r.id)?.note}>{ros.has(r.id) ? `${ros.get(r.id)!.ros.toFixed(0)} (${ros.get(r.id)!.gamesRemaining}g)` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {plan.unmatched.length > 0 && <p style={{ opacity: 0.8 }}>No ESPN data (treated as no game): {plan.unmatched.join(", ")}</p>}
      {lockCheckLine(plan.lockCheck) && <p style={{ opacity: 0.8 }}>{lockCheckLine(plan.lockCheck)}</p>}
      <p style={{ opacity: 0.7 }}>
        Injuries as of {plan.sourcesAsOf.injuries ?? "?"}, depth charts {plan.sourcesAsOf.depth ?? "?"} · planned {latest.fetchedAt.toISOString().slice(0, 16).replace("T", " ")} UTC · "Days" = games played / graded days with a projection; "Last games" = actual points, oldest first; "ROS" = projection × remaining regular-season games (injury rules are assumptions: OUT misses 5, GTD half a game, OFS 0).
      </p>

      <h2>Graded days</h2>
      {grades.length === 0 ? <p>None yet: the hawks-grade job scores each day at 6 AM Pacific once the box scores are in.</p> : (
        <>
          <p>{grades.length} days · {signed(fromAlerts)} points from the alerts (recommended lineup minus the lineup at plan time) · hindsight best left {signed(-grades.reduce((s, g) => s + g.oracle - g.recommended, 0))}</p>
          <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14 }}>
            <thead><tr><th align="left">Day</th><th align="right">Recommended</th><th align="right">At plan time</th><th align="right">Best</th><th align="left">Did not play</th></tr></thead>
            <tbody>
              {grades.slice(0, 14).map((g) => (
                <tr key={g.date} style={{ borderTop: "1px solid #2a2d35" }}>
                  <td>{g.date}</td><td align="right">{g.recommended.toFixed(1)}</td><td align="right">{g.atPlanTime.toFixed(1)}</td><td align="right">{g.oracle.toFixed(1)}</td>
                  <td style={{ opacity: 0.8 }}>{g.players.filter((p) => p.recommendedSlot && !p.played && p.expected > 0).map((p) => p.name).join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <h2>Lineup ledger</h2>
      {ledger.length === 0 ? <p>No lineup rows yet.</p> : (
        <ul style={{ fontSize: 14 }}>
          {ledger.map((a) => {
            const ex = a.explanation as { moves?: Array<{ name: string; from: string; to: string }>; expected?: number; currentExpected?: number } | null;
            return (
              <li key={a.id}>
                {a.periodKey.replace(/^\d{4}-/, "")} · <b>{a.status}</b>
                {ex?.expected !== undefined && ex.currentExpected !== undefined ? ` · ${signed(ex.expected - ex.currentExpected)}` : ""}
                {ex?.moves?.length ? ` · ${ex.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join("; ")}` : ""}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
