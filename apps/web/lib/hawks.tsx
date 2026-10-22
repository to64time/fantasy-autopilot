/** The Hawks card on Home: the latest `hawks-plan` snapshot (one per hawks-daily run) and the day's ledger row. */
import { and, desc, eq } from "drizzle-orm";
import { actions, snapshots } from "@fa/db";
import { db } from "@/lib/db";

export interface HawksPlanPayload {
  date: string;
  fantraxPeriod?: number;
  record?: string;
  rank?: string;
  model: string;
  games: number;
  expected: number;
  currentExpected: number;
  moves: Array<{ name: string; from: string; to: string }>;
  starters: Array<{ slot: string; name: string; expected: number; note: string }>;
  bench: Array<{ name: string; slot: string; expected: number; note: string }>;
  emptyValueSlots: string[];
  unmatched: string[];
  /** Rest-of-season values (plans made with a fit). */
  ros?: Array<{ id: string; name: string; gamesRemaining: number; perGame: number; pPlay: number; ros: number; horizonGames: number; horizon: number; note: string }>;
  matchup?: { opponentTeamId: string; opponentName?: string; dates: string[]; window?: "fantrax" | "assumed"; period?: number; periodLabel?: string; daysPlayed?: number; pWin: number; expected: number; theirExpected: number; p10: number; p90: number };
  matchupNote?: string;
  /** The lock heuristic against the schedule at plan time (plans since Oct 22 2026). */
  lockCheck?: { at: string; started: Array<{ name: string; fantraxLocked: boolean }>; lockedBeforeTipoff: Array<{ name: string }>; verdict: string };
  sourcesAsOf: { injuries?: string; depth?: string; fetchedAt: string };
}

/** One line for the lock check, or nothing while no run has seen a started game. */
export function lockCheckLine(c: HawksPlanPayload["lockCheck"]): string | undefined {
  if (!c || c.verdict === "no started games") return undefined;
  const open = c.started.filter((p) => !p.fantraxLocked).map((p) => p.name);
  if (c.verdict === "rows agree") return `Lock check at ${c.at.slice(11, 16)} UTC: ${c.started.length} started game(s), Fantrax's rows locked for all of them.`;
  return `Lock check at ${c.at.slice(11, 16)} UTC: rows disagree with the schedule${open.length ? ` (still open: ${open.join(", ")})` : ""}${c.lockedBeforeTipoff.length ? ` (locked before tip-off: ${c.lockedBeforeTipoff.map((p) => p.name).join(", ")})` : ""}; the schedule wins.`;
}

export interface HawksView {
  plan: HawksPlanPayload;
  fetchedAt: Date;
  action?: { status: string; updatedAt: Date | null };
}

export async function latestHawksPlan(): Promise<HawksView | undefined> {
  const d = db();
  const rows = await d.select().from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, "hawks-plan"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const snap = rows[0];
  if (!snap) return undefined;
  const plan = snap.payload as HawksPlanPayload;
  const acts = await d
    .select({ status: actions.status, updatedAt: actions.updatedAt })
    .from(actions)
    .where(and(eq(actions.leagueId, "hawks"), eq(actions.type, "set_lineup"), eq(actions.periodKey, `2027-${plan.date}`)))
    .orderBy(desc(actions.createdAt))
    .limit(1);
  return { plan, fetchedAt: snap.fetchedAt, action: acts[0] };
}

export function HawksCard({ hawks }: { hawks: HawksView | undefined }) {
  if (!hawks) {
    return (
      <section>
        <h2>Hawks</h2>
        <p>No daily plan recorded yet (the hawks-daily job writes one at 9 AM and 3 PM Pacific).</p>
      </section>
    );
  }
  const p = hawks.plan;
  const gain = p.expected - p.currentExpected;
  return (
    <section>
      <h2><a href="/hawks" style={{ color: "inherit" }}>Hawks</a> · {p.date}</h2>
      <p>
        {p.games} NBA games · best lineup {p.expected.toFixed(1)} vs current {p.currentExpected.toFixed(1)} ({gain >= 0 ? "+" : ""}
        {gain.toFixed(1)}) · {p.model}
        {hawks.action ? ` · ledger: ${hawks.action.status}` : p.moves.length ? "" : " · no moves needed"}
      </p>
      {p.moves.length > 0 && <p>Moves: {p.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join("; ")}</p>}
      {p.matchup && <p>Matchup vs {p.matchup.opponentName ?? p.matchup.opponentTeamId} ({p.matchup.window === "fantrax" ? `period ${p.matchup.period}: ` : ""}{p.matchup.dates.join(" + ")}{p.matchup.daysPlayed ? `, ${p.matchup.daysPlayed} day${p.matchup.daysPlayed === 1 ? "" : "s"} already played` : ""}{p.matchup.window === "assumed" ? ", today + tomorrow assumed" : ""}): <b>P(win) {(100 * p.matchup.pWin).toFixed(0)}%</b> · {p.matchup.expected.toFixed(0)} vs {p.matchup.theirExpected.toFixed(0)} expected · my p10-p90 {p.matchup.p10.toFixed(0)}-{p.matchup.p90.toFixed(0)}</p>}
      <table>
        <tbody>
          {p.starters.map((s) => (
            <tr key={`${s.slot}-${s.name}`}>
              <td>{s.slot}</td>
              <td>{s.name}</td>
              <td style={{ textAlign: "right" }}>{s.expected.toFixed(1)}</td>
              <td style={{ opacity: 0.7 }}>{s.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {p.bench.length > 0 && <p style={{ opacity: 0.8 }}>Bench: {p.bench.map((b) => `${b.name} ${b.expected.toFixed(1)}`).join(", ")}</p>}
      {p.emptyValueSlots.length > 0 && <p>Slots with nobody worth starting: {p.emptyValueSlots.join(", ")}</p>}
      {p.unmatched.length > 0 && <p>No ESPN data: {p.unmatched.join(", ")}</p>}
      {lockCheckLine(p.lockCheck) && <p style={{ opacity: 0.8 }}>{lockCheckLine(p.lockCheck)}</p>}
      <p style={{ opacity: 0.7 }}>
        Injuries as of {p.sourcesAsOf.injuries ?? "?"} · planned {hawks.fetchedAt.toISOString().slice(0, 16).replace("T", " ")} UTC
      </p>
    </section>
  );
}
