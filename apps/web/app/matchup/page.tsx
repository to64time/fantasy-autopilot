import { desc, eq } from "drizzle-orm";
import { snapshots } from "@fa/db";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
type Dist = { mean: number; p10: number; p90: number };
type Plan = { periodKey: string; myTotal: Dist; opponentTotal?: Dist; winProbability?: number; lineup: Array<{ slot: string; playerId: string }>; forecasts: Record<string, { name: string; expected: number; sdIfPlays: number; pPlay: number; position: string }> };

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
      <p style={{ color: "#999" }}>Opponent lineup detail arrives with the next plan version; odds already include their roster.</p>
    </div>
  );
}
