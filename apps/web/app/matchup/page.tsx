import { desc, eq } from "drizzle-orm";
import { snapshots } from "@fa/db";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
type Dist = { mean: number; p10: number; p90: number };
type Odds = { weeks: number[]; spots: number; mine: { playoff: number; ifWinThisWeek?: number; ifLoseThisWeek?: number; expectedWins: number }; teams: Array<{ team: number; playoff: number; expectedWins: number; weeklyMean: number; record: { wins: number; losses: number; ties: number } }>; notes: string[] };
type Plan = { periodKey: string; myTotal: Dist; opponentTotal?: Dist; winProbability?: number; lineup: Array<{ slot: string; playerId: string }>; forecasts: Record<string, { name: string; expected: number; sdIfPlays: number; pPlay: number; position: string }>; playoffs?: Odds };
const pct = (x: number | undefined) => (x === undefined ? "n/a" : `${(100 * x).toFixed(0)}%`);

export default async function Matchup() {
  const rows = await db().select().from(snapshots).where(eq(snapshots.kind, "plan")).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const plan = rows[0]?.payload as Plan | undefined;
  if (!plan) return <p>No plan recorded yet.</p>;
  const starters = plan.lineup.filter((a) => a.slot !== "BN" && a.slot !== "IR").map((a) => ({ slot: a.slot, ...plan.forecasts[a.playerId]! }));
  // Swing players: the starters whose outcome spread matters most (sd × chance to play).
  const swing = [...starters].sort((a, b) => b.sdIfPlays * b.pPlay - a.sdIfPlays * a.pPlay).slice(0, 4);
  return (
    <div>
      <h1>Matchup · {plan.periodKey}</h1>
      <p style={{ fontSize: 20 }}>
        Me {plan.myTotal.mean.toFixed(1)} <small>({plan.myTotal.p10.toFixed(0)}–{plan.myTotal.p90.toFixed(0)})</small>
        {plan.opponentTotal ? <> vs {plan.opponentTotal.mean.toFixed(1)} <small>({plan.opponentTotal.p10.toFixed(0)}–{plan.opponentTotal.p90.toFixed(0)})</small></> : null}
        {plan.winProbability !== undefined ? <> · win {(100 * plan.winProbability).toFixed(0)}%</> : null}
      </p>
      <h2>Swing players</h2>
      <ul>{swing.map((s) => <li key={s.name}>{s.slot} {s.name}: {s.expected.toFixed(1)} ± {s.sdIfPlays.toFixed(1)}{s.pPlay < 1 ? ` · plays ${(100 * s.pPlay).toFixed(0)}%` : ""}</li>)}</ul>
      {plan.playoffs ? (
        <>
          <h2>Playoffs</h2>
          <p>Make the playoffs: <b>{pct(plan.playoffs.mine.playoff)}</b> · win this week {pct(plan.playoffs.mine.ifWinThisWeek)}, lose {pct(plan.playoffs.mine.ifLoseThisWeek)} · {plan.playoffs.mine.expectedWins.toFixed(1)} expected wins · {plan.playoffs.spots} spots, weeks {plan.playoffs.weeks[0]}–{plan.playoffs.weeks[plan.playoffs.weeks.length - 1]}</p>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead><tr><th align="left">Team</th><th align="left">Record</th><th align="right">Exp wins</th><th align="right">PPG</th><th align="right">Playoffs</th></tr></thead>
            <tbody>{plan.playoffs.teams.map((t) => (
              <tr key={t.team} style={{ borderTop: "1px solid #2a2d35" }}><td>Team {t.team}</td><td>{t.record.wins}-{t.record.losses}-{t.record.ties}</td><td align="right">{t.expectedWins.toFixed(1)}</td><td align="right">{t.weeklyMean.toFixed(0)}</td><td align="right">{pct(t.playoff)}</td></tr>
            ))}</tbody>
          </table>
          <ul style={{ color: "#999", fontSize: 13 }}>{plan.playoffs.notes.map((n, k) => <li key={k}>{n}</li>)}</ul>
        </>
      ) : null}
      <p style={{ color: "#999" }}>Opponent lineup detail arrives with the next plan version; odds already include their roster.</p>
    </div>
  );
}
