import { desc, eq } from "drizzle-orm";
import { snapshots } from "@fa/db";
import { db } from "@/lib/db";
import { RoleChanges, latestBreakouts } from "@/lib/breakouts";

export const dynamic = "force-dynamic";
type Plan = { periodKey: string; lineup: Array<{ slot: string; playerId: string }>; forecasts: Record<string, { name: string; expected: number; rank?: number; status: string; onBye: boolean; locked: boolean; meanIfPlays: number; sdIfPlays: number }>; streaming: Array<{ position: string; reason: string; recommend: boolean }>; scratches: Array<{ reason: string }> };
const ORDER = ["QB", "RB", "WR", "TE", "W/T", "W/R", "K", "DEF", "BN", "IR"];

export default async function Team() {
  const rows = await db().select().from(snapshots).where(eq(snapshots.kind, "plan")).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const plan = rows[0]?.payload as Plan | undefined;
  const breakouts = await latestBreakouts();
  if (!plan) return <p>No plan recorded yet.</p>;
  const lineup = [...plan.lineup].sort((a, b) => ORDER.indexOf(a.slot) - ORDER.indexOf(b.slot));
  return (
    <div>
      <h1>Team · {plan.periodKey}</h1>
      <table style={{ borderCollapse: "collapse", width: "100%" }}>
        <thead><tr><th align="left">Slot</th><th align="left">Player</th><th align="right">Proj</th><th align="right">Range</th><th align="left">Rank</th><th align="left">Status</th></tr></thead>
        <tbody>
          {lineup.map((a) => {
            const f = plan.forecasts[a.playerId]!;
            const lo = Math.max(0, f.meanIfPlays - 1.28 * f.sdIfPlays), hi = f.meanIfPlays + 1.28 * f.sdIfPlays;
            return (
              <tr key={a.playerId} style={{ borderTop: "1px solid #2a2d35", opacity: a.slot === "BN" ? 0.7 : 1 }}>
                <td>{a.slot}</td><td>{f.name}</td><td align="right">{f.expected.toFixed(1)}</td><td align="right">{f.onBye ? "bye" : `${lo.toFixed(0)}–${hi.toFixed(0)}`}</td><td>{f.rank ? `#${f.rank.toFixed(0)}` : ""}</td><td>{f.onBye ? "BYE" : f.status}{f.locked ? " · locked" : ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <h2>Streaming</h2>
      <ul>{plan.streaming.map((s) => <li key={s.position}>{s.position}: {s.reason}{s.recommend ? " → recommend" : ""}</li>)}</ul>
      {plan.scratches.length > 0 && <><h2>Scratches</h2><ul>{plan.scratches.map((s, i) => <li key={i}>{s.reason}</li>)}</ul></>}
      <RoleChanges snap={breakouts} />
    </div>
  );
}
