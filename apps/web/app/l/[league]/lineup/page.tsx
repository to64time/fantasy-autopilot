import { and, desc, eq } from "drizzle-orm";
import { actions } from "@fa/db";
import { RoleChanges, latestBreakouts } from "@/lib/breakouts";
import { db } from "@/lib/db";
import { latestSnapshot, leagueOr404, snapshotsOf } from "@/lib/data";
import { periodLabel, signed, statusLabel, when } from "@/lib/format";
import { type HawksPlanPayload, latestHawksPlan, lockCheckLine } from "@/lib/hawks";
import { type HawksGradePayload, playerRecords, rosterRows } from "@/lib/hawks-team";
import { type NflPlan, sortLineup } from "@/lib/nfl";

export const dynamic = "force-dynamic";

export default async function Lineup({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  return l.sport === "nba" ? <HawksLineup leagueId={l.id} /> : <NflLineup leagueId={l.id} />;
}

async function NflLineup({ leagueId }: { leagueId: string }) {
  const snap = await latestSnapshot<NflPlan>(leagueId, "plan");
  const breakouts = await latestBreakouts(leagueId);
  const plan = snap?.payload;
  if (!plan) return <p className="empty">No plan recorded yet.</p>;
  const moved = new Map((plan.changes ?? []).map((c) => [c.playerId, c.from]));
  return (
    <>
      <section className="card tight" aria-labelledby="lineup">
        <h2 id="lineup" className="eyebrow" style={{ margin: "0 8px 8px" }}>Best lineup · {periodLabel(plan.periodKey)} · planned {when(snap!.fetchedAt)}</h2>
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Slot</th><th scope="col">Player</th><th scope="col" className="r">Proj</th><th scope="col" className="r">Range</th><th scope="col" className="r">Rank</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {sortLineup(plan).map(({ slot, playerId, f }) => {
                if (!f) return null;
                const lo = Math.max(0, f.meanIfPlays - 1.28 * f.sdIfPlays), hi = f.meanIfPlays + 1.28 * f.sdIfPlays;
                const from = moved.get(playerId);
                return (
                  <tr key={playerId} className={slot === "BN" || slot === "IR" ? "dim" : undefined}>
                    <td>{slot}{from ? <span className="warn"> ← {from}</span> : null}</td>
                    <td>{f.name} <span className="muted">{f.position}{f.team ? ` · ${f.team}` : ""}</span></td>
                    <td className="r">{f.expected.toFixed(1)}</td>
                    <td className="r">{f.onBye ? "bye" : `${lo.toFixed(0)}–${hi.toFixed(0)}`}</td>
                    <td className="r">{f.rank ? `#${f.rank.toFixed(0)}` : ""}</td>
                    <td>{f.onBye ? "BYE" : f.status}{f.locked ? " · locked" : ""}{f.pPlay < 0.95 && !f.onBye ? ` · plays ${(100 * f.pPlay).toFixed(0)}%` : ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {moved.size ? <p className="notes" style={{ margin: "8px 8px 0" }}>← marks a player the plan moves from the slot Yahoo had at the last roster read.</p> : null}
      </section>
      <section className="card stack-sm" aria-labelledby="streaming">
        <h2 id="streaming" className="eyebrow">Streaming</h2>
        <ul className="plain">{plan.streaming.map((s) => <li key={s.position}><b>{s.position}</b>: {s.reason}{s.recommend ? <span className="tag good" style={{ marginLeft: 8 }}>recommended</span> : null}</li>)}</ul>
      </section>
      {plan.scratches.length > 0 && (
        <section className="card stack-sm"><h2 className="eyebrow">Late scratches</h2><ul className="plain">{plan.scratches.map((s, i) => <li key={i}>{s.reason}</li>)}</ul></section>
      )}
      <RoleChanges snap={breakouts} />
    </>
  );
}

async function HawksLineup({ leagueId }: { leagueId: string }) {
  const latest = await latestHawksPlan(leagueId);
  if (!latest) return <p className="empty">No daily plan recorded yet. The hawks-daily job writes one at 9 AM and 3 PM Pacific once the Fantrax cookie is in place (docs/SETUP.md §8).</p>;
  const grades = await snapshotsOf<HawksGradePayload>(leagueId, "hawks-grade", 60);
  const ledger = await db().select().from(actions).where(and(eq(actions.leagueId, leagueId), eq(actions.type, "set_lineup"))).orderBy(desc(actions.createdAt)).limit(14);
  const plan: HawksPlanPayload = latest.plan;
  const rows = rosterRows(plan, playerRecords(grades));
  const ros = new Map((plan.ros ?? []).map((r) => [r.id, r]));
  return (
    <>
      <section className="card tight" aria-labelledby="roster">
        <h2 id="roster" className="eyebrow" style={{ margin: "0 8px 8px" }}>Roster · {plan.date}{plan.record ? ` · ${plan.record}${plan.rank ? `, ${plan.rank}` : ""}` : ""}</h2>
        <div className="scroll">
          <table style={{ fontSize: 14 }}>
            <thead>
              <tr><th scope="col">Slot</th><th scope="col">Player</th><th scope="col">Pos</th><th scope="col" className="r">Proj</th><th scope="col">Why</th><th scope="col" className="r">Days</th><th scope="col" className="r">Avg proj</th><th scope="col" className="r">Avg actual</th><th scope="col">Last games</th><th scope="col" className="r">Next 7d</th><th scope="col" className="r">ROS</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={r.recommendedSlot ? undefined : "dim"}>
                  <td>{r.recommendedSlot ?? r.currentSlot}{r.recommendedSlot && r.recommendedSlot !== r.currentSlot ? <span className="warn"> ← {r.currentSlot}</span> : null}</td>
                  <td>{r.name}</td>
                  <td>{r.positions.join("/")}</td>
                  <td className="r">{r.expected.toFixed(1)}</td>
                  <td className="muted wrap-text" style={{ fontSize: 13 }}>{r.note}</td>
                  <td className="r">{r.record ? `${r.record.gamesPlayed}/${r.record.gamesProjected}` : "—"}</td>
                  <td className="r">{r.record ? r.record.meanExpected.toFixed(1) : "—"}</td>
                  <td className="r">{r.record ? r.record.meanActual.toFixed(1) : "—"}</td>
                  <td className="mono">{r.record ? r.record.recent.map((x) => x.toFixed(0)).join(" ") : ""}</td>
                  <td className="r" title={ros.get(r.id)?.note}>{ros.has(r.id) ? `${ros.get(r.id)!.horizon.toFixed(0)} (${ros.get(r.id)!.horizonGames}g)` : "—"}</td>
                  <td className="r" title={ros.get(r.id)?.note}>{ros.has(r.id) ? `${ros.get(r.id)!.ros.toFixed(0)} (${ros.get(r.id)!.gamesRemaining}g)` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {plan.unmatched.length > 0 && <p className="notes" style={{ margin: "8px 8px 0" }}>No ESPN data (treated as no game): {plan.unmatched.join(", ")}</p>}
        {lockCheckLine(plan.lockCheck) && <p className="notes" style={{ margin: "8px 8px 0" }}>{lockCheckLine(plan.lockCheck)}</p>}
        <p className="notes" style={{ margin: "8px 8px 0" }}>
          Injuries as of {plan.sourcesAsOf.injuries ?? "?"}, depth charts {plan.sourcesAsOf.depth ?? "?"} · planned {when(latest.fetchedAt)} · &quot;Days&quot; = games played / graded days with a projection; &quot;Last games&quot; = actual points, oldest first; &quot;ROS&quot; = projection × remaining regular-season games (OUT misses 5, GTD half a game, OFS 0: assumptions).
        </p>
      </section>
      <section className="card stack-sm" aria-labelledby="ledger">
        <h2 id="ledger" className="eyebrow">Lineup ledger</h2>
        {ledger.length === 0 ? <p className="empty">No lineup rows yet.</p> : (
          <ul className="plain">
            {ledger.map((a) => {
              const ex = a.explanation as { moves?: Array<{ name: string; from: string; to: string }>; expected?: number; currentExpected?: number } | null;
              return (
                <li key={a.id}>
                  <b>{periodLabel(a.periodKey)}</b> · {statusLabel(a.status)}
                  {ex?.expected !== undefined && ex.currentExpected !== undefined ? ` · ${signed(ex.expected - ex.currentExpected)}` : ""}
                  {ex?.moves?.length ? <div className="muted">{ex.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join("; ")}</div> : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
