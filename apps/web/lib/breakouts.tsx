import { and, desc, eq } from "drizzle-orm";
import { snapshots } from "@fa/db";
import { db } from "@/lib/db";

/** The latest `breakouts` snapshot (role-change alerts the Tuesday job stored), as the pages read it. */
export type BreakoutsPayload = {
  periodKey: string;
  week: number;
  version: string;
  alerts: Array<{ kind: string; rule: string; rules: string[]; id: string; name: string; position: string; team: string; mine: boolean; jump: string; expected?: number; value?: number; summary: string }>;
};

export async function latestBreakouts(leagueId: string): Promise<BreakoutsPayload | undefined> {
  const rows = await db().select().from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "breakouts"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return rows[0]?.payload as BreakoutsPayload | undefined;
}

/** "Role changes": usage spikes and vacated volume for the coming week, mine first. Alerts never drive a move. */
export function RoleChanges({ snap }: { snap: BreakoutsPayload | undefined }) {
  return (
    <section className="card stack-sm" aria-labelledby="roles">
      <h2 id="roles" className="eyebrow">Role changes{snap ? ` · ${snap.periodKey}` : ""}</h2>
      {!snap ? <p className="empty">No role-change alerts recorded yet (the Tuesday job stores them).</p> : snap.alerts.length === 0 ? <p className="empty">None flagged for week {snap.week}.</p> : (
        <ul className="plain">
          {snap.alerts.map((a) => (
            <li key={`${a.id}|${a.kind}`}>
              <span className={`tag ${a.mine ? "good" : ""}`}>{a.mine ? "mine" : "free agent"}</span> <b>{a.name}</b> <span className="muted">{a.position}, {a.team}</span> · {a.kind === "vacated-volume" ? "vacated volume" : `usage spike: ${a.rules.join(", ")}`} · {a.jump}
              {a.expected !== undefined ? ` · ${a.expected.toFixed(1)} proj` : ""}
            </li>
          ))}
        </ul>
      )}
      {snap ? <p className="notes">Thresholds {snap.version}; alerts are notes, never a move.</p> : null}
    </section>
  );
}
