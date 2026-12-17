/** The Hawks' daily plan: the latest `hawks-plan` snapshot (one per hawks-daily run) and the day's ledger row. */
import { and, desc, eq, like } from "drizzle-orm";
import { actions, snapshots } from "@fa/db";
import { latestSnapshotFields } from "@/lib/data";
import { db } from "@/lib/db";
import { statusLabel } from "@/lib/format";
import { siteClock, siteStamp } from "@/lib/site-time";
import type { DynastyPayload } from "@/lib/hawks-trade";
import { hawksPlanView } from "@/lib/today";

/** "Injuries as of …": ESPN's live read in Pacific time when the run used it, else the daily file's day (audit, Dec 1 2026). */
export function injuriesAsOf(a: { injuries?: string; liveInjuries?: string }): string {
  return a.liveInjuries ? `Injuries: ESPN live ${siteStamp(new Date(a.liveInjuries))}` : `Injuries as of ${a.injuries ?? "?"}`;
}

export interface HawksPlanPayload {
  date: string;
  /** Kyle's Fantrax team id (plans since Oct 27 2026). */
  teamId?: string;
  /** Every team in the league and the whole roster with Fantrax's statuses (plans since Oct 27 2026). */
  teams?: Array<{ id: string; name: string; shortName: string }>;
  roster?: Array<{ id: string; name: string; positions: string[]; status: "active" | "reserve" | "ir" | "minors" }>;
  fantraxPeriod?: number;
  record?: string;
  rank?: string;
  model: string;
  games: number;
  expected: number;
  currentExpected: number;
  moves: Array<{ name: string; from: string; to: string }>;
  starters: Array<{ slot: string; id?: string; name: string; expected: number; note: string }>;
  bench: Array<{ id?: string; name: string; slot: string; expected: number; note: string }>;
  emptyValueSlots: string[];
  unmatched: string[];
  /** Later-season values (plans since the dynasty values shipped, docs/NBA-DYNASTY.md). */
  dynasty?: DynastyPayload;
  /** Rest-of-season values (plans made with a fit). */
  ros?: Array<{ id: string; name: string; gamesRemaining: number; perGame: number; pPlay: number; ros: number; horizonGames: number; horizon: number; note: string }>;
  matchup?: { opponentTeamId: string; opponentName?: string; dates: string[]; window?: "fantrax" | "assumed"; period?: number; periodLabel?: string; daysPlayed?: number; pWin: number; expected: number; theirExpected: number; p10: number; p90: number; rosterNote?: string };
  /** The period's other head-to-head opponents (audit BUG-154), same shape. */
  moreMatchups?: Array<NonNullable<HawksPlanPayload["matchup"]>>;
  matchupNote?: string;
  /** The lock heuristic against the schedule at plan time (plans since Oct 22 2026). */
  lockCheck?: { at: string; started: Array<{ name: string; fantraxLocked: boolean }>; lockedBeforeTipoff: Array<{ name: string }>; verdict: string };
  /** `liveInjuries`: when ESPN's live list was read (ISO), when the run used it; `injuries` is the daily file's day. */
  sourcesAsOf: { injuries?: string; liveInjuries?: string; depth?: string; fetchedAt: string };
}

/** One line for the lock check, or nothing while no run has seen a started game. */
export function lockCheckLine(c: HawksPlanPayload["lockCheck"]): string | undefined {
  if (!c || c.verdict === "no started games") return undefined;
  const open = c.started.filter((p) => !p.fantraxLocked).map((p) => p.name);
  // In Pacific with the zone named, never bare UTC (audit BUG-041).
  if (c.verdict === "rows agree") return `Lock check at ${siteClock(c.at)}: ${c.started.length} started game(s), Fantrax's rows locked for all of them.`;
  return `Lock check at ${siteClock(c.at)}: rows disagree with the schedule${open.length ? ` (still open: ${open.join(", ")})` : ""}${c.lockedBeforeTipoff.length ? ` (locked before tip-off: ${c.lockedBeforeTipoff.map((p) => p.name).join(", ")})` : ""}; the schedule wins.`;
}

export interface HawksView {
  plan: HawksPlanPayload;
  fetchedAt: Date;
  action?: { status: string; updatedAt: Date | null };
}

/** The plan's day's lineup row on the ledger (the newest one). */
async function lineupRowOf(leagueId: string, date: string): Promise<HawksView["action"]> {
  const key = hawksLineupKey(date);
  if (!key) return undefined;
  const acts = await db()
    .select({ status: actions.status, updatedAt: actions.updatedAt })
    .from(actions)
    .where(and(eq(actions.leagueId, leagueId), eq(actions.type, "set_lineup"), like(actions.periodKey, key)))
    .orderBy(desc(actions.createdAt))
    .limit(1);
  return acts[0];
}

export async function latestHawksPlan(leagueId = "hawks"): Promise<HawksView | undefined> {
  const rows = await db().select().from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "hawks-plan"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const snap = rows[0];
  if (!snap) return undefined;
  const plan = snap.payload as HawksPlanPayload;
  return { plan, fetchedAt: snap.fetchedAt, action: await lineupRowOf(leagueId, plan.date) };
}

/**
 * The same, with only the named fields of the plan read from the database (audit P-06, Dec 17 2026): the plan carries
 * the roster, 30 teams, the rest-of-season values and the five-season dynasty payload, and Home's card shows six
 * numbers of it. `date` is always read (the day's lineup row is found by it). A field the plan lacks is undefined, as
 * it is on the whole plan.
 */
export async function latestHawksPlanFields<K extends keyof HawksPlanPayload & string>(leagueId: string, keys: readonly K[]): Promise<{ plan: Pick<HawksPlanPayload, K | "date">; fetchedAt: Date; action?: HawksView["action"] } | undefined> {
  const snap = await latestSnapshotFields<HawksPlanPayload, K | "date">(leagueId, "hawks-plan", [...new Set<K | "date">(["date", ...keys])]);
  if (!snap) return undefined;
  const plan = snap.payload as Pick<HawksPlanPayload, K | "date">;
  return { plan, fetchedAt: snap.fetchedAt, action: typeof plan.date === "string" ? await lineupRowOf(leagueId, plan.date) : undefined };
}

/**
 * The day's lineup row by the plan's own date, whatever the season in front of it: the worker keys the row
 * `${NBA_SEASON}-${date}` and the snapshot carries only the date, so a year written here ("2027-") lost the row the
 * day NBA_SEASON or the season changed (audit BUG-042). A date names one day of one season, so matching
 * `<season>-<date>` on the date alone finds the same row. A date that is not YYYY-MM-DD matches nothing.
 */
export function hawksLineupKey(date: string | undefined): string | undefined {
  return date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? `%-${date}` : undefined;
}

/** The matchup line: opponent, window, P(win) and the expected totals. */
export function matchupLine(m: NonNullable<HawksPlanPayload["matchup"]>): string {
  const window = `${m.window === "fantrax" ? `period ${m.period}: ` : ""}${m.dates.join(" + ")}${m.daysPlayed ? `, ${m.daysPlayed} day${m.daysPlayed === 1 ? "" : "s"} already played` : ""}${m.window === "assumed" ? ", today + tomorrow assumed" : ""}`;
  return `vs ${m.opponentName ?? m.opponentTeamId} (${window}) · ${m.expected.toFixed(0)} vs ${m.theirExpected.toFixed(0)} expected · my p10-p90 ${m.p10.toFixed(0)}-${m.p90.toFixed(0)}${m.rosterNote ? ` · ${m.rosterNote}` : ""}`;
}

/** Today's plan on the Hawks' This week page: the six starters, the bench, what the day needs. */
export function HawksToday({ hawks }: { hawks: HawksView | undefined }) {
  if (!hawks) {
    return (
      <section className="card stack-sm">
        <h2 className="eyebrow">Today</h2>
        <p className="ink2">No daily plan recorded yet. The hawks-daily job writes one at 9 AM and 3 PM Pacific once the Fantrax cookie and the Browserless token are on Trigger.dev (docs/SETUP.md §8).</p>
      </section>
    );
  }
  const p = hawks.plan;
  const gain = p.expected - p.currentExpected;
  // Yesterday's plan is the last plan, not today's (audit BUG-167).
  const day = hawksPlanView(p, hawks.action, new Date());
  return (
    <section className="card stack-sm" aria-labelledby="hawks-today">
      <h2 id="hawks-today" className={`eyebrow ${day.stale ? "warn" : ""}`}>{day.stale ? day.heading : `Today · ${p.date}`}</h2>
      <p>
        {p.games} NBA games{day.stale ? ` on ${p.date}` : ""} · best lineup <b className="num">{p.expected.toFixed(1)}</b> vs current {p.currentExpected.toFixed(1)} (<span className={gain > 0 ? "good" : ""}>{gain >= 0 ? "+" : ""}{gain.toFixed(1)}</span>) · {p.model}
        {hawks.action ? ` · ${day.stale ? "that day's" : "today's"} lineup: ${statusLabel(hawks.action.status)}` : p.moves.length ? "" : " · no moves needed"}
      </p>
      {p.moves.length > 0 && <p><b>Moves:</b> {p.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join("; ")}</p>}
      {p.matchup ? <p>{matchupLine(p.matchup)} · <b className="good">P(win) {(100 * p.matchup.pWin).toFixed(0)}%</b></p> : p.matchupNote ? <p className="muted">Matchup odds: {p.matchupNote}</p> : null}
      <div className="scroll">
        <table>
          <thead><tr><th scope="col">Slot</th><th scope="col">Player</th><th scope="col" className="r">Proj</th><th scope="col">Why</th></tr></thead>
          <tbody>
            {p.starters.map((s) => (
              <tr key={`${s.slot}-${s.name}`}><td>{s.slot}</td><td>{s.name}</td><td className="r">{s.expected.toFixed(1)}</td><td className="muted wrap-text">{s.note}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {p.bench.length > 0 && <p className="muted">Bench: {p.bench.map((b) => `${b.name} ${b.expected.toFixed(1)}`).join(", ")}</p>}
      {p.emptyValueSlots.length > 0 && <p>Slots with nobody worth starting: {p.emptyValueSlots.join(", ")}</p>}
      {p.unmatched.length > 0 && <p className="muted">No ESPN data: {p.unmatched.join(", ")}</p>}
      {lockCheckLine(p.lockCheck) && <p className="muted">{lockCheckLine(p.lockCheck)}</p>}
      <p className="notes">{injuriesAsOf(p.sourcesAsOf)} · planned {siteStamp(hawks.fetchedAt)}</p>
    </section>
  );
}
