/**
 * The rival bid watch in the worker (Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct";
 * `@fa/planner` mlb/bid-watch.ts; docs/BASEBALL-BID-WATCH.md). What the morning's moves run (`lib/baseball-moves.ts`) and
 * the passes between mornings (`lib/baseball-bid-watch-pass.ts`) share:
 *
 * - the settings (`leagues/baseball/bid-watch.json` with the rival tracker's `rivals.json` and `desk.json`);
 * - the read of FODS's two AAA league pages, the pending bids and the bid history (every team's every bid), in the
 *   read-only cloud browser: about one Browserless unit with both;
 * - what the watch reads from storage: the model's values, the newest 30 rosters, the desk's read of Gwinnett, the last
 *   watch;
 * - the snapshot (`baseball-bid-watch`, the site's /baseball/bids), the passes made, cancelling an ask another bid has
 *   passed, and the end-game booking.
 *
 * Nothing here places a bid: every bid is a ledger row on Kyle's to-do (`recordOffseasonMoves`), sent only after his tap.
 */
import { readFileSync } from "node:fs";
import { type FodsBrowser, LoginRequiredError, readBaseballBidHistory, readBaseballPendingBids } from "@fa/connector-fods";
import { type Db, snapshots, transition } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { BASEBALL_BID_WATCH_KIND, type BidMarketRead, type BidWatch, type BidWatchConfig, type BidWatchInput, endGameBooking, pacificInstant, parseBidWatchConfig, stretchRivals, watchBids } from "@fa/planner/mlb-bid-watch";
import { BASEBALL_DESK_READ_KIND, BASEBALL_LEAGUE_ROSTERS_KIND, type BaseballDeskRead } from "@fa/planner/mlb-desk";
import type { OffseasonMovesPlan } from "@fa/planner/mlb-offseason-moves";
import { parseRivalsConfig } from "@fa/planner/mlb-rivals";
import { and, desc, eq, gte, isNull } from "drizzle-orm";
import { mlbValues } from "./baseball-report";
import { rostersWithDivision } from "./baseball-rivals";
import { repoFile } from "./env";

export { BASEBALL_BID_WATCH_KIND } from "@fa/planner/mlb-bid-watch";
export const BASEBALL_BID_WATCH_TASK = "baseball-bid-watch";
/** The actor of a withdrawn ask (never Kyle's: the planner asks again, as it would not after his own no). */
export const BID_WATCH_ACTOR = "planner:baseball-bid-watch";
const GWINNETT = "gwinnett";
const TZ = "America/Los_Angeles";
const pacificDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
/** Older roster reads looked through for a division team the newest one missed (the rival tracker's rule). */
const ROSTER_READS_BACK = 4;

type Read = (path: string) => string;
const readRepo: Read = (path) => readFileSync(repoFile(path), "utf8");

/** The watch's settings, or the reason it is off (a file that does not parse turns the watch off, never the moves). */
export function bidWatchConfig(read: Read = readRepo): BidWatchConfig {
  const json = (path: string) => JSON.parse(read(path)) as unknown;
  return parseBidWatchConfig(json("leagues/baseball/bid-watch.json"), parseRivalsConfig(json("leagues/baseball/rivals.json"), json("leagues/baseball/desk.json")));
}

/**
 * The two league pages. A sign-in stop ends the read (the caller's run reports it); any other failure is that page's
 * `missed` and the other page still stands.
 */
export async function readBidMarket(browser: FodsBrowser, leagueId: string, now: () => Date = () => new Date()): Promise<BidMarketRead> {
  const read: BidMarketRead = { readAt: now().toISOString(), missed: [] };
  try {
    read.pending = await readBaseballPendingBids(browser, leagueId);
  } catch (e) {
    if (e instanceof LoginRequiredError) throw e;
    read.missed.push({ page: "pending bids", error: (e as Error).message.slice(0, 200) });
  }
  try {
    read.history = await readBaseballBidHistory(browser, leagueId);
  } catch (e) {
    if (e instanceof LoginRequiredError) throw e;
    read.missed.push({ page: "bid history", error: (e as Error).message.slice(0, 200) });
  }
  return read;
}

interface Stored<T> {
  payload: T;
  fetchedAt: Date;
  periodKey: string | null;
}

async function newestShared<T>(db: Db, kind: string, n = 1): Promise<Stored<T>[]> {
  const rows = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt, periodKey: snapshots.periodKey }).from(snapshots).where(and(isNull(snapshots.leagueId), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(n);
  return rows.map((r) => ({ payload: r.payload as T, fetchedAt: new Date(r.fetchedAt), periodKey: r.periodKey }));
}

/** A saved watch (the planner's `BidWatch`, with the pass's plan outcome beside it). */
export type StoredWatch = BidWatch & {
  outcome?: { bids: Array<{ player: string; years: number; aav: number; points: number; kind: string }>; waiting: Array<{ player: string; why: string }>; supersede: Array<{ player: string; why: string; cancelled: boolean }> };
  recorded?: string[];
  pushed?: number;
};

/** The newest watch, the morning's or a pass's. */
export async function latestWatch(db: Db): Promise<Stored<StoredWatch> | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt, periodKey: snapshots.periodKey }).from(snapshots).where(and(eq(snapshots.leagueId, GWINNETT), eq(snapshots.kind, BASEBALL_BID_WATCH_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as StoredWatch, fetchedAt: new Date(row.fetchedAt), periodKey: row.periodKey } : undefined;
}

/** The first of this Pacific month, as an instant (the month's cap on passes). */
export function pacificMonthStart(now: Date): Date {
  return pacificInstant(`${pacificDay(now).slice(0, 7)}-01`, "00:00");
}

/** The passes made between mornings since `since` (the morning's own read is the moves run's, not counted): key and time. */
export async function watchPasses(db: Db, since: Date): Promise<Array<{ key: string; at: Date }>> {
  const rows = await db.select({ periodKey: snapshots.periodKey, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, GWINNETT), eq(snapshots.kind, BASEBALL_BID_WATCH_KIND), gte(snapshots.fetchedAt, since)));
  return rows.filter((r) => r.periodKey && !r.periodKey.endsWith(" morning")).map((r) => ({ key: r.periodKey!, at: new Date(r.fetchedAt) }));
}

/** What the watch reads from storage besides the pages: values, the 30 rosters (division teams carried), Gwinnett's newest roster, the last watch. */
export async function watchContext(db: Db, plan: OffseasonMovesPlan, config: BidWatchConfig, read: Read = readRepo): Promise<Pick<BidWatchInput, "values" | "rosters" | "myRoster" | "previous">> {
  const values = mlbValues(plan.season, read);
  const rosters = rostersWithDivision(await newestShared<{ readAt?: string; teams?: [] }>(db, BASEBALL_LEAGUE_ROSTERS_KIND, 1 + ROSTER_READS_BACK), config.rivals.division.teams);
  const [desk] = await newestShared<BaseballDeskRead>(db, BASEBALL_DESK_READ_KIND);
  const previous = (await latestWatch(db))?.payload;
  return {
    ...(values ? { values } : {}),
    ...(rosters ? { rosters } : {}),
    ...(desk?.payload.myTeam ? { myRoster: desk.payload.myTeam } : {}),
    ...(previous?.seen ? { previous: { seen: previous.seen, clock: previous.clock, builtAt: previous.builtAt, ...(previous.live ? { live: previous.live } : {}) } } : {}),
  };
}

/** Save a watch: the morning's under `<day> morning`, a pass's under its slot or booking key. */
export async function saveWatch(db: Db, now: Date, key: string, watch: StoredWatch): Promise<void> {
  await saveSnapshot(db, { leagueId: GWINNETT, source: "worker", kind: BASEBALL_BID_WATCH_KIND, periodKey: key, fetchedAt: now, payload: watch });
}

/**
 * Withdraw asks another bid has passed (`planOffseasonMoves`' `supersede`): each still waiting for Kyle's tap is
 * cancelled by the watch, never by him, so the planner asks again. One Kyle approved meanwhile stays (the send reads
 * FODS first and fails clean if it is short); its player gets no new ask this time.
 */
export async function cancelSuperseded(db: Db, rows: ReadonlyArray<{ id: string; player: string; why: string }>): Promise<Array<{ id: string; player: string; why: string; cancelled: boolean }>> {
  const out: Array<{ id: string; player: string; why: string; cancelled: boolean }> = [];
  for (const s of rows) {
    let cancelled = false;
    for (const from of ["awaiting_approval", "proposed"] as const) {
      const r = await transition(db, { actionId: s.id, from, to: "cancelled", actor: BID_WATCH_ACTOR, note: `withdrawn: ${s.why}` });
      if (r.ok) {
        cancelled = true;
        break;
      }
    }
    out.push({ ...s, cancelled });
  }
  return out;
}

/** Build the watch; a failure leaves it out (the moves go on without it) and says why. */
export function tryWatch(input: BidWatchInput, warn?: (m: string, d?: Record<string, unknown>) => void): BidWatch | undefined {
  try {
    return watchBids(input);
  } catch (e) {
    warn?.("bid watch: not built", { error: (e as Error).message });
    return undefined;
  }
}

/** Book the end-game pass when one is due (`endGameBooking`); the booking's key makes a second booking for the same end a no-op. */
export async function bookEndGame(now: Date, watch: Pick<BidWatch, "live">, config: BidWatchConfig, book: ((b: { at: Date; key: string; endsAt: string }) => Promise<unknown>) | undefined, warn?: (m: string, d?: Record<string, unknown>) => void): Promise<string | undefined> {
  const b = endGameBooking(now, watch.live, config);
  if (!b || !book) return undefined;
  try {
    await book(b);
    return b.key;
  } catch (e) {
    warn?.("bid watch: end-game pass not booked", { error: (e as Error).message, key: b.key });
    return undefined;
  }
}

/** A short summary for the first push and the site. */
export function watchSummary(w: Pick<BidWatch, "targets" | "auctions" | "clock" | "live">, config: BidWatchConfig): string {
  const pending = w.auctions.filter((a) => a.pending).length;
  const onTargets = w.targets.filter((t) => t.state === "rival high" || t.state === "yours").length;
  return [
    `Watching ${w.targets.length} targets in ${config.rivals.league}: ${pending ? `${pending} live auction${pending === 1 ? "" : "s"} in the league, ${onTargets} on your targets` : "no bid in the league this offseason yet"}.`,
    `While one of them is live, FODS's bid pages are read again at ${config.passes.timesPT.map(clock12).join(" and ")} PT and ${config.passes.endGameHours} hours before the first one ends; an outbid comes back as a raise for your tap.`,
    `Against ${stretchRivals(config).join(", ") || "a competing division rival"}, a raise may go up to ${Math.round(config.stretch.maxOver * 100)}% past the walk-away (your card), never past the race value or the ceiling.`,
  ].join(" ");
}

function clock12(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
