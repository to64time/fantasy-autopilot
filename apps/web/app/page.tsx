import { desc, eq, inArray } from "drizzle-orm";
import { actions, exceptions, leagues, snapshots } from "@fa/db";
import { db } from "@/lib/db";
import { RoleChanges, latestBreakouts } from "@/lib/breakouts";
import { HawksCard, latestHawksPlan } from "@/lib/hawks";

export const dynamic = "force-dynamic";

export default async function Home() {
  const d = db();
  const ls = await d.select().from(leagues);
  const awaiting = await d.select().from(actions).where(inArray(actions.status, ["awaiting_approval", "alerted"])).orderBy(desc(actions.createdAt)).limit(20);
  const open = await d.select().from(exceptions).where(eq(exceptions.status, "open")).orderBy(desc(exceptions.createdAt)).limit(10);
  const lastPlan = await d.select().from(snapshots).where(eq(snapshots.kind, "plan")).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const plan = lastPlan[0]?.payload as { winProbability?: number; myTotal?: { mean: number; p10: number; p90: number }; periodKey?: string } | undefined;
  const breakouts = await latestBreakouts();
  const hawks = await latestHawksPlan();
  return (
    <div style={{ display: "grid", gap: 20 }}>
      <h1>Home</h1>
      <section>
        <h2>Leagues</h2>
        <ul>{ls.map((l) => <li key={l.id}>{l.name} · {l.sport.toUpperCase()} · {l.platform}</li>)}</ul>
      </section>
      <section>
        <h2>Latest plan {plan?.periodKey ? `(${plan.periodKey})` : ""}</h2>
        {plan?.myTotal ? <p>Projected {plan.myTotal.mean.toFixed(1)} ({plan.myTotal.p10.toFixed(0)}–{plan.myTotal.p90.toFixed(0)}){plan.winProbability !== undefined ? ` · win ${(100 * plan.winProbability).toFixed(0)}%` : ""}</p> : <p>No plan recorded yet.</p>}
      </section>
      <HawksCard hawks={hawks} />
      <RoleChanges snap={breakouts} />
      <section>
        <h2>Awaiting you ({awaiting.length})</h2>
        {awaiting.length === 0 ? <p>Nothing waiting.</p> : <ul>{awaiting.map((a) => <li key={a.id}>{a.type} · {a.status} · {(a.explanation as { summary?: string } | null)?.summary ?? ""}</li>)}</ul>}
      </section>
      <section>
        <h2>Exceptions ({open.length})</h2>
        {open.length === 0 ? <p>None open.</p> : <ul>{open.map((e) => <li key={e.id}>{e.kind}: {e.message}</li>)}</ul>}
      </section>
    </div>
  );
}
