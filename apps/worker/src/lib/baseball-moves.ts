/**
 * Gwinnett's offseason autopilot (Kyle, Dec 11 2026: "Offseason autopilot": the planner's bids and the one restructure
 * placed on FODS only after his Approve, each one; docs/BASEBALL-OFFSEASON-AUTOPILOT.md). Three parts:
 *
 * - `runBaseballMoves` (the `baseball-moves` task, once a morning after the desk's read; started by the Hawks executor's
 *   first pass that finds today's desk read): reads FODS's AAA market for the plan's bid targets in the read-only cloud
 *   browser (the pending bids, the league's bid history, the free-agent search, the player page of each one found: about
 *   one Browserless unit), builds the rival bid watch (`lib/baseball-bid-watch.ts`: who is bidding on what, Kyle's
 *   stretch against a competing division rival, AAA's clock), then `@fa/planner` `planOffseasonMoves` over the plan
 *   (`leagues/baseball/offseason-moves.json`), the desk's read of Gwinnett's roster and the ledger. An ask another team's
 *   bid has passed since is withdrawn for a new one. Each move through the autopilot (`offseason_bid`, `restructure`:
 *   approve) to a ledger row on Kyle's to-do with one push (`recordOffseasonMoves`, shared with the watch's passes
 *   between mornings, `lib/baseball-bid-watch-pass.ts`). The tenders: one push with the list when FODS opens the window
 *   (its form has not been seen, so Kyle sends them himself).
 * - `executeBaseballSubmitted` (the Hawks executor, every 15 minutes 9 AM - 7 PM and at once on Approve): each approved
 *   bid (`fa_bid`, the offseason's and the pickups') and restructure through `@fa/connector-fods` in a Browserless browser
 *   opened for those two writes only (hard rule 7), read first and confirmed only from the re-read (hard rule 3).
 *   Never retried blindly: a failed row stays failed and the next morning proposes afresh.
 *
 * Never an extension, a tender, a MiLB signing or a commissioner control: the write gate refuses them.
 */
import { FODS_LOGIN_REQUIRED, type FodsSignInNotice, fodsLogin, noteFodsSignIn, openFodsSignInSince } from "./fods-session";
import { LEFT_FOR_NEXT_PASS } from "./pass-budget";
import { readFileSync } from "node:fs";
import { type BaseballBidResult, type BaseballFreeAgentRow, type BaseballPendingBid, type BaseballRestructureResult, FODS_ORIGIN, FREE_AGENT_LIST_PAGES, type FodsBrowser, LoginRequiredError, baseballNameKey, findLeagueFreeAgent, highBid, readBaseballFreeAgentList, readBaseballPendingBids, readBaseballPlayer, scrubLogin, submitBaseballBid, submitBaseballRestructure } from "@fa/connector-fods";
import { type Policy, pacificHour } from "@fa/autopilot";
import { executionPolicy, isKyleActor, mayRunSubmitted, periodKey } from "@fa/core";
import { type Action, type Db, type FirstStep, type NoticeGroup, actions, exceptions, expireLapsed, histories, history, isPaused, openExceptions, raiseException, recordIntent, reportWriteAfterEnd, resolveOpenExceptions, settingsInForce, snapshots, transition } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { pacificDay } from "@fa/planner";
import { type LedgerBid, type MarketEntry, type OffseasonMovesOutcome, type OffseasonMovesPlan, REJECT_MEANS, commitmentText, nameKey, offseasonMovesPush, offseasonOver, payrollWithBid, planOffseasonMoves, ptTime, tenderDeadlineFrom, tenderPush, validateOffseasonMovesPlan } from "@fa/planner/mlb-offseason-moves";
import { type BidMarketRead, type BidWatch, type BidWatchConfig, bidWatchPush, stretchCap, stretchRivals } from "@fa/planner/mlb-bid-watch";
import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import { MARKET_UNREAD_KIND, emptyMorningsBefore, marketHealth } from "./baseball-market-health";
import { autopilotPolicy, decideAndRecord } from "./autopilot";
import { composeAlert } from "@fa/notify";
import { secondTapFor } from "./alerts";
import { env, repoFile } from "./env";
import { gwinnettMoneyInForce } from "./gwinnett-money";
import type { GwinnettMoney } from "@fa/rules";
import { push } from "./push";
import { bidWatchConfig, bookEndGame, cancelSuperseded, readBidMarket, saveWatch, tryWatch, watchContext, watchSummary } from "./baseball-bid-watch";

export const GWINNETT = "gwinnett";
export const BASEBALL_MOVES_TASK = "baseball-moves";
export const MOVES_PLAN_KIND = "baseball-moves-plan";
export const MOVES_PUSHED_KIND = "baseball-moves-pushed";
export const MOVES_ACTOR = "planner:baseball-offseason";
export const MOVES_EXECUTOR = "executor:fods-baseball";
/** The desk's morning read (`lib/baseball-desk.ts`), stored without a league. */
const DESK_READ_KIND = "baseball-desk-read";
/** An approved move goes within this long, or not at all (the next morning proposes afresh). */
const APPROVAL_HOURS = 30;
/** The desk's read is the word on Gwinnett's payroll and roster for this long. */
export const DESK_MAX_AGE_MS = 30 * 3_600_000;
const LEDGER_DAYS = 150;

/**
 * The plan file. `FA_OFFSEASON_MOVES` names another one (the tests pin the Dec 11 2026 plan in `fixtures/`, so a new bid
 * list from `fa-mlb bids` never changes what they check).
 */
export function offseasonMovesConfig(
  read: () => string = () => readFileSync(repoFile(process.env.FA_OFFSEASON_MOVES || "leagues/baseball/offseason-moves.json"), "utf8"),
  money: (season: number) => GwinnettMoney = gwinnettMoneyInForce,
): OffseasonMovesPlan {
  const plan = validateOffseasonMovesPlan(JSON.parse(read()));
  // The tax line and the allowance come from the one file that holds them (audit H-14), not the plan's own copy.
  const m = money(plan.season);
  return { ...plan, budget: { ...plan.budget, taxLine: m.taxLine, overMax: m.overMax } };
}

/** The desk's read, as far as this needs it (`BaseballDeskRead` in lib/baseball-desk.ts). */
interface DeskReadLike {
  readAt: string;
  myTeam?: {
    counts: Record<string, { n: number; max?: number }>;
    financials: Record<string, Record<string, number>>;
    players: Array<{ id: string; name: string; contract: Record<string, number | string | null> }>;
  };
  windows?: Record<string, { text?: string; words?: string; title?: string } & Record<string, unknown>>;
  calendars?: Array<{ year?: number; dates: Array<{ date: string; event: string; when?: string }> }>;
}

/** Desk reads looked through for one that has Gwinnett's roster (the desk reads at most four times a morning). */
const DESK_READS_BACK = 8;

/** Whether a desk read has what the bids need: Gwinnett's roster page with its Total Payroll for the season. */
export function deskReadHasRoster(payload: DeskReadLike | undefined, season: number): payload is DeskReadLike & { myTeam: NonNullable<DeskReadLike["myTeam"]> } {
  const v = payload?.myTeam?.financials?.["Total Payroll"]?.[String(season)];
  return typeof v === "number" && Number.isFinite(v) && v > 0 && (payload?.myTeam?.players?.length ?? 0) > 0;
}

/**
 * The newest desk read inside the 30 hours that has Gwinnett's roster with the season's Total Payroll (audit R-02: a
 * morning whose roster page alone failed is stored too, and the newest read whatever it held stopped the day's bids,
 * the watch and every approved send while yesterday's good read was still in time). `today` says whether the newest
 * read of all is of today's Pacific day, so a run can tell "missing" from "read without the roster".
 */
export async function usableDeskRead(db: Db, now: Date, season: number): Promise<{ payload: DeskReadLike & { myTeam: NonNullable<DeskReadLike["myTeam"]> }; fetchedAt: Date; newestToday: boolean } | undefined> {
  const rows = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(isNull(snapshots.leagueId), eq(snapshots.kind, DESK_READ_KIND), gte(snapshots.fetchedAt, new Date(now.getTime() - DESK_MAX_AGE_MS)))).orderBy(desc(snapshots.fetchedAt)).limit(DESK_READS_BACK);
  const newestToday = !!rows[0] && pacificDay(new Date(rows[0].fetchedAt)) === pacificDay(now);
  for (const r of rows) {
    const fetchedAt = new Date(r.fetchedAt);
    if (fetchedAt.getTime() > now.getTime()) continue;
    const payload = r.payload as DeskReadLike;
    if (deskReadHasRoster(payload, season)) return { payload, fetchedAt, newestToday };
  }
  return undefined;
}

async function latestOwn<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date; periodKey: string } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt, periodKey: snapshots.periodKey }).from(snapshots).where(and(eq(snapshots.leagueId, GWINNETT), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: new Date(row.fetchedAt), periodKey: row.periodKey ?? "" } : undefined;
}

/**
 * Whether this morning's moves run has been made: its plan saved for today's Pacific day and marked complete (audit
 * B-19: the plan is saved first with `complete: false` and again once the rows are recorded and the push attempted, so
 * a run that stopped part way is made again). A plan saved before the flag existed counts as complete.
 */
export async function movesRunToday(db: Db, now: Date): Promise<boolean> {
  const plan = await latestOwn<{ complete?: boolean }>(db, MOVES_PLAN_KIND);
  return plan?.periodKey === pacificDay(now) && plan.payload.complete !== false;
}

/** How many mornings in a row before `day` the saved plan found none of its targets (the last week's plans). */
async function emptyMornings(db: Db, day: string): Promise<number> {
  const rows = await db
    .select({ periodKey: snapshots.periodKey, payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, GWINNETT), eq(snapshots.kind, MOVES_PLAN_KIND), gte(snapshots.fetchedAt, new Date(Date.parse(`${day}T12:00:00Z`) - 8 * 86_400_000))))
    .orderBy(desc(snapshots.fetchedAt));
  return emptyMorningsBefore(rows.map((r) => ({ day: r.periodKey ?? "", market: (r.payload as { market?: MarketEntry[] } | null)?.market ?? [] })), day);
}

/** Passes after one that stopped part way, a day (each reads FODS's market again: 1-2 Browserless units). */
const MOVES_RETRIES = 2;
/** From this Pacific hour the morning's jobs no longer wait for today's desk read (audit R-12; as the news watch). */
export const WITHOUT_DESK_FROM_HOUR = 11;

/** Whether the offseason plan still has a moves run on the Pacific day of `at` (the watchdog's next-run mark). */
export function movesActiveOn(at: Date, plan: () => OffseasonMovesPlan = offseasonMovesConfig): boolean {
  try {
    return !offseasonOver(plan(), pacificDay(at));
  } catch {
    return false;
  }
}

/** This morning's saved plan (its market read is what the watch's passes lay the newest pages over), if it ran today. */
export async function movesPlanToday(db: Db, now: Date): Promise<{ market: MarketEntry[]; fetchedAt: Date } | undefined> {
  const r = await latestOwn<{ market?: MarketEntry[] }>(db, MOVES_PLAN_KIND);
  return r && r.periodKey === pacificDay(now) ? { market: r.payload.market ?? [], fetchedAt: r.fetchedAt } : undefined;
}

/**
 * The newest saved plan inside the 30 hours, today's or yesterday's: what a booked end-game pass lays the pages over
 * when it falls before the day's morning run (audit R-16: one between midnight and about 9:15 AM PT skipped, so a late
 * bid on an auction ending that morning went unanswered). The pending page it reads is fresh either way.
 */
export async function movesPlanRecent(db: Db, now: Date): Promise<{ market: MarketEntry[]; fetchedAt: Date } | undefined> {
  const r = await latestOwn<{ market?: MarketEntry[] }>(db, MOVES_PLAN_KIND);
  return r && r.fetchedAt.getTime() <= now.getTime() && now.getTime() - r.fetchedAt.getTime() <= DESK_MAX_AGE_MS ? { market: r.payload.market ?? [], fetchedAt: r.fetchedAt } : undefined;
}

/**
 * The Hawks executor's pass starts the morning's run once today's desk read with Gwinnett's roster is in and today's run
 * is not; `start` triggers the task with a key for the day in the global scope (a plain string from inside a task is
 * scoped to that run in Trigger.dev v4: the desk's hourly runs, PR #246). From 11 AM PT it starts without it (audit
 * R-12: one failed desk read no longer stops the day's bids): on the newest read with the roster inside the run's
 * 30-hour limit, or, with none, so the run says once that no bid is planned today (audit R-02). Such a start has a key
 * of its own (`-nodesk`): when it finds no read with the roster and stops, today's desk read coming in later (a FODS
 * sign-in cleared at 10:46 AM, read at 11:43 on Dec 27 2026) still starts the day's run under the day's key. A pass
 * that stopped part way is started again under a key of its own (`-r1`, `-r2`), since the day's key already ran; one
 * that stopped at FODS's sign-in, once the hold is cleared (`-s1`, ...; audit BUG-027).
 */
export async function startBaseballMovesIfDue(db: Db, now: Date, start: (key: string) => Promise<unknown>, plan: () => OffseasonMovesPlan = offseasonMovesConfig): Promise<string | undefined> {
  const day = pacificDay(now);
  const p = plan();
  if (offseasonOver(p, day)) return undefined;
  // Today's passes so far: one that finished ends the day; one that stopped part way (its plan saved, not marked
  // complete: audit B-19) is followed by another, with its own key, twice at most.
  const passes = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, GWINNETT), eq(snapshots.kind, MOVES_PLAN_KIND), eq(snapshots.periodKey, day)));
  if (passes.some((p) => (p.payload as { complete?: boolean } | null)?.complete !== false)) return undefined;
  if (passes.length > MOVES_RETRIES) return undefined;
  // A run FODS's sign-in stopped (audit BUG-027): started again only once the hold is cleared, under a key of its own.
  const stops = await signInStopsOn(db, day);
  if (stops && (stops >= MOVES_SIGNIN_STOPS || (await fodsHoldOpen(db)))) return undefined;
  const withDesk = await deskReadToday(db, now, p.season);
  if (!withDesk && pacificHour(now) < WITHOUT_DESK_FROM_HOUR) return undefined;
  const base = withDesk ? `baseball-moves-${day}` : `baseball-moves-${day}-nodesk`;
  const key = `${passes.length ? `${base}-r${passes.length}` : base}${stops ? `-s${stops}` : ""}`;
  await start(key);
  return key;
}

/** A moves run FODS's sign-in stopped before it read anything (audit BUG-027): one a stop, by its Pacific day. */
export const MOVES_SIGNIN_STOP_KIND = "baseball-moves-signin-stop";
/** Runs a day that may stop at a sign-in: each one past the first starts only after the hold cleared. */
export const MOVES_SIGNIN_STOPS = 6;

async function signInStopsOn(db: Db, day: string): Promise<number> {
  const rows = await db.select({ id: snapshots.id }).from(snapshots).where(and(eq(snapshots.leagueId, GWINNETT), eq(snapshots.kind, MOVES_SIGNIN_STOP_KIND), eq(snapshots.periodKey, day)));
  return rows.length;
}

/** FODS's sign-in hold is open: a FODS job would only stop at it again. */
async function fodsHoldOpen(db: Db): Promise<boolean> {
  const [row] = await db
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(and(eq(exceptions.kind, FODS_LOGIN_REQUIRED), eq(exceptions.status, "open")))
    .limit(1);
  return !!row;
}

/**
 * The moves run met FODS's sign-in (audit BUG-027): the hold opens (or stays open) through `noteFodsSignIn`, as the
 * executors' sends do, so no job types a refused login again; the stop is remembered for the day, so the run starts
 * again under a key of its own once the hold clears; and Kyle is told once a day that no bid is planned until then.
 */
async function movesSignInStop(db: Db, e: unknown, deps: BaseballMovesDeps, day: string): Promise<BaseballMovesResult> {
  const first = (await signInStopsOn(db, day)) === 0;
  const said = scrubLogin((e as Error).message ?? String(e), fodsLogin()).slice(0, 300);
  await saveSnapshot(db, { leagueId: GWINNETT, source: "worker", kind: MOVES_SIGNIN_STOP_KIND, periodKey: day, fetchedAt: deps.now, payload: { at: deps.now.toISOString(), error: said } });
  const hold = await noteFodsSignIn(db, e, { waiting: "Gwinnett's offseason moves (bids, raises, the restructure and the bid watch)", read: true }).catch(() => undefined);
  const skipped = `FODS asked for a sign-in, so the moves run read nothing: ${said}`;
  if (!first) return { skipped, signIn: true, recorded: [], pushed: 0 };
  try {
    await deps.notify({
      title: NO_BIDS_TITLE,
      body: `FODS asked for a sign-in, so this morning's moves run read nothing: no bid, raise or restructure is planned, and the bid watch's passes wait. A bid you approved waits too. ${hold?.created ? hold.body : "The \"FODS needs a sign-in\" item on the to-do says what clears it."} The run starts again by itself once the sign-in is cleared.`,
      mode: "info",
    });
    return { skipped, signIn: true, recorded: [], pushed: 1 };
  } catch (err) {
    deps.warn?.("baseball moves: the sign-in push failed", { error: (err as Error).message });
    return { skipped, signIn: true, recorded: [], pushed: 0 };
  }
}

/** Whether a desk read of today with Gwinnett's roster and payroll is in (the moves run needs them: audit R-02). */
export async function deskReadToday(db: Db, now: Date, season: number): Promise<boolean> {
  const r = await usableDeskRead(db, now, season);
  return !!r && pacificDay(r.fetchedAt) === pacificDay(now);
}

/** The team-control window's words from the desk's read (`baseballPageState`). */
function teamControlText(read: DeskReadLike | undefined): string | undefined {
  const w = read?.windows?.["team-control"];
  if (!w) return undefined;
  return [w.title, w.text, w.words, ...(Array.isArray((w as { tables?: unknown }).tables) ? [JSON.stringify((w as { tables: unknown }).tables)] : [])].filter((x) => typeof x === "string").join(" ");
}

/** The players FODS's team-control page lists (its table's Player column), when the desk read the page's table. */
function teamControlPlayers(read: DeskReadLike | undefined): string[] | undefined {
  const tables = (read?.windows?.["team-control"] as { tables?: Array<{ rows?: Array<{ cells?: Record<string, unknown> }> }> } | undefined)?.tables;
  if (!Array.isArray(tables)) return undefined;
  const names = tables.flatMap((t) => (t.rows ?? []).map((r) => r.cells?.Player)).filter((x): x is string => typeof x === "string" && x.trim() !== "");
  return names.length ? names : undefined;
}

type Row = Pick<Action, "id" | "type" | "status" | "payload" | "updatedAt" | "createdAt" | "approvalExpiresAt">;

/** The ledger's free-agent bids and restructures for Gwinnett (any source), with Kyle's no on a cancelled one. */
export async function ledgerMoves(db: Db, now: Date): Promise<{ bids: LedgerBid[]; restructures: Array<{ status: string; player: string; updatedAt?: Date }> }> {
  const rows: Row[] = await db
    .select({ id: actions.id, type: actions.type, status: actions.status, payload: actions.payload, updatedAt: actions.updatedAt, createdAt: actions.createdAt, approvalExpiresAt: actions.approvalExpiresAt })
    .from(actions)
    .where(and(eq(actions.leagueId, GWINNETT), inArray(actions.type, ["fa_bid", "restructure"]), gte(actions.createdAt, new Date(now.getTime() - LEDGER_DAYS * 86_400_000))));
  const bids: LedgerBid[] = [];
  const restructures: Array<{ status: string; player: string; updatedAt?: Date }> = [];
  for (const row of rows) {
    // An ask whose Approve ran out reads as expired even before the sweep closes it (audit B-02: it was read as live).
    // The two days before it is asked again count from the lapse itself, whenever the sweep closed the row.
    const lapsed = (row.status === "proposed" || row.status === "awaiting_approval") && !!row.approvalExpiresAt && row.approvalExpiresAt < now;
    const r = lapsed ? { ...row, status: "expired" as const, updatedAt: row.approvalExpiresAt! } : row.status === "expired" && row.approvalExpiresAt && row.approvalExpiresAt < row.updatedAt ? { ...row, updatedAt: row.approvalExpiresAt } : row;
    const p = r.payload as { player?: string; aav?: number; years?: number; points?: number; source?: string; endsAt?: string };
    if (r.type === "restructure") {
      restructures.push({ status: r.status, player: String(p.player ?? ""), updatedAt: r.updatedAt });
      continue;
    }
    const events = r.status === "cancelled" || r.status === "failed" ? await history(db, r.id) : [];
    const ending = events.at(-1);
    bids.push({
      id: r.id,
      player: String(p.player ?? ""),
      status: r.status,
      aav: Number(p.aav ?? 0),
      years: Number(p.years ?? 0),
      points: Number(p.points ?? 0),
      ...(p.source ? { source: p.source } : {}),
      ...(r.status === "cancelled" && isKyleActor(ending?.actor) ? { byKyle: true } : {}),
      ...(ending?.note ? { note: ending.note } : {}),
      ...(typeof p.endsAt === "string" ? { endsAt: p.endsAt } : {}),
      updatedAt: r.updatedAt,
    });
  }
  return { bids, restructures };
}

/**
 * The plan's bid targets in AAA's own market: one read of the pending bids (or the one the watch just made), the
 * free-agent search for each, and the player page of each one found (his high bid this offseason, or the team that
 * signed him; `since` leaves out an earlier season's bids on his page). A target in neither the pool nor the pending
 * bids has his page opened by the plan's id (audit D-05: once an auction is over he is on a roster, and only his page
 * says whose): a team on it is the signing, Gwinnett's or a rival's, and only that team counts him as signed or lost.
 * `teams` (the league's teams by name key) refuses a team from another league's page. A sign-in stop ends the read;
 * any other failure is that player's `readError` (nothing is proposed for him today).
 */
export async function readOffseasonMarket(browser: FodsBrowser, plan: OffseasonMovesPlan, o: { since?: string; pending?: BaseballPendingBid[]; teams?: ReadonlySet<string>; pendingMissed?: (error: string) => void; listMissed?: (error: string) => void } = {}): Promise<MarketEntry[]> {
  let pending: BaseballPendingBid[] | undefined = o.pending;
  if (!pending) {
    try {
      pending = await readBaseballPendingBids(browser, plan.fodsLeagueId);
    } catch (e) {
      if (e instanceof LoginRequiredError) throw e;
      // The targets are still read; the run says the auctions' clocks were not (audit R-10).
      o.pendingMissed?.((e as Error).message.slice(0, 200));
    }
  }
  // Every target, one Kyle turned down too: his Reject is "not at this price", so his price is read again (audit U-07).
  const targets = plan.bids;
  // FODS's free-agent list from the top, once for every target (the name search found none of them on Dec 22-24 2026,
  // though each was on the list's first two pages); a list that does not read leaves each target to the search.
  let list: BaseballFreeAgentRow[] | undefined;
  try {
    const inList = (rows: readonly BaseballFreeAgentRow[], b: OffseasonMovesPlan["bids"][number]) => rows.some((r) => (b.fodsId ? r.id === b.fodsId : nameKey(r.name) === nameKey(b.player)));
    if (targets.length) list = await readBaseballFreeAgentList(browser, plan.fodsLeagueId, { pages: FREE_AGENT_LIST_PAGES, done: (rows) => targets.every((b) => inList(rows, b)) });
  } catch (e) {
    if (e instanceof LoginRequiredError) throw e;
    o.listMissed?.((e as Error).message.slice(0, 200));
  }
  const out: MarketEntry[] = [];
  for (const b of targets) {
    try {
      const m = await findLeagueFreeAgent(browser, plan.fodsLeagueId, b.player, b.fodsId, { ...(pending ? { pendingBids: pending } : {}), ...(list ? { list } : { listPages: 0 }) });
      if (!m) {
        // Not in the pool or the pending bids: not a free agent yet, or his auction is over. His page says which.
        const page = b.fodsId ? await readBaseballPlayer(browser, b.fodsId) : undefined;
        if (page && nameKey(page.name) !== nameKey(b.player)) out.push({ player: b.player, found: false, fodsId: b.fodsId!, readError: `the plan's id for him opens ${page.name}'s page` });
        else if (page?.fantasyTeam && o.teams && !o.teams.has(nameKey(page.fantasyTeam))) out.push({ player: b.player, found: false, fodsId: b.fodsId!, readError: `his page shows ${page.fantasyTeam}, not a team of this league` });
        else if (page?.fantasyTeam) out.push({ player: b.player, found: false, fodsId: b.fodsId!, fantasyTeam: page.fantasyTeam });
        else out.push({ player: b.player, found: false });
        continue;
      }
      const page = await readBaseballPlayer(browser, m.id);
      const high = highBid(page, o.since ? { since: o.since } : {});
      const endsAt = pending?.find((x) => x.playerId === m.id)?.endsAt;
      out.push({
        player: b.player,
        found: true,
        fodsId: m.id,
        ...(page.fantasyTeam ? { fantasyTeam: page.fantasyTeam } : {}),
        // `exact: false` rides along when only the rounded header gave the high (audit X-16: the planner prices it as the sender does).
        ...(high ? { high: { team: high.team, points: high.points, ...(high.exact ? {} : { exact: false }), ...(high.years ? { years: high.years } : {}), ...(high.aav ? { aav: high.aav } : {}), ...(high.at ? { at: high.at } : {}) } } : {}),
        ...(endsAt ? { endsAt } : {}),
      });
    } catch (e) {
      if (e instanceof LoginRequiredError) throw e;
      out.push({ player: b.player, found: false, readError: (e as Error).message.slice(0, 200) });
    }
  }
  return out;
}

/**
 * The league's teams by name key (`leagues/baseball/desk.json`: the 30 rosters and Gwinnett), for telling a signing in
 * this league from a page of another; undefined when the file does not read (then any team on his page counts).
 */
export function leagueTeamKeys(read: (path: string) => string = (path) => readFileSync(repoFile(path), "utf8")): Set<string> | undefined {
  try {
    const d = JSON.parse(read("leagues/baseball/desk.json")) as { myTeam?: { name?: string }; teams?: Array<{ name?: string }> };
    const names = [d.myTeam?.name, ...(d.teams ?? []).map((t) => t.name)].filter((x): x is string => !!x);
    return names.length > 1 ? new Set(names.map(nameKey)) : undefined;
  } catch {
    return undefined;
  }
}

export interface BaseballMovesDeps {
  now: Date;
  /** The read-only cloud browser (`openFods()`), closed when the read is done. */
  openFods: () => FodsBrowser & { close(): Promise<void> };
  notify: (p: { title: string; body: string; actionId?: string; mode: "approve" | "info"; expiresAt?: Date; kind?: string }) => Promise<void>;
  arm?: (actionId: string, expiresAt: Date) => Promise<unknown>;
  /** Book the watch's end-game pass (a delayed run of `baseball-bid-watch` with this key). */
  book?: (b: { at: Date; key: string; endsAt: string }) => Promise<unknown>;
  warn?: (message: string, data?: Record<string, unknown>) => void;
  plan?: OffseasonMovesPlan;
  autopilot?: Policy;
  /** The watch's settings (else `leagues/baseball/bid-watch.json`); null turns the watch off. */
  watchConfig?: BidWatchConfig | null;
  /** The repo's files (the values file, the rival settings), for the tests. */
  read?: (path: string) => string;
  /** Run again though today's plan is saved (a request). */
  force?: boolean;
}

export interface BaseballMovesResult {
  skipped?: string;
  /** Skipped for want of a desk read with Gwinnett's roster, and Kyle was told (audit R-02). */
  noRoster?: boolean;
  /** Stopped at a FODS sign-in before anything was read, and Kyle was told (audit BUG-027). */
  signIn?: boolean;
  outcome?: OffseasonMovesOutcome;
  recorded: string[];
  pushed: number;
  watch?: { live: number; matters: number; booked?: string; superseded: number };
}

export interface RecordMovesDeps {
  now: Date;
  notify: BaseballMovesDeps["notify"];
  arm?: BaseballMovesDeps["arm"];
  warn?: BaseballMovesDeps["warn"];
  autopilot?: Policy;
  /** Asks withdrawn for these (the push says each new one replaces the untapped one). */
  replaced?: ReadonlyArray<{ player: string; why: string }>;
  /**
   * What has been pushed so far (`row:<id>`, `tenders-open:<season>`, `tenders-remind:<season>`); the rows pushed here are added. The morning's run
   * passes its own and saves it with the tenders'; without it the ids are read and saved here (the watch's passes).
   */
  pushedIds?: Set<string>;
}

/** What has been pushed so far (`row:<id>`, the tenders' `tenders-open:` / `tenders-remind:<season>`): no pass pushes a row twice (audit B-19). */
async function pushedSoFar(db: Db): Promise<Set<string>> {
  return new Set((await latestOwn<{ ids: string[] }>(db, MOVES_PUSHED_KIND))?.payload.ids ?? []);
}

/** Notes the pushes made. The tenders' id is kept whatever else is noted (once a season; the rows' only matter for a day). */
async function savePushed(db: Db, now: Date, day: string, ids: ReadonlySet<string>): Promise<void> {
  const tenderIds = [...ids].filter((id) => id.startsWith("tenders"));
  const rowIds = [...ids].filter((id) => !id.startsWith("tenders")).slice(-(50 - tenderIds.length));
  await saveSnapshot(db, { leagueId: GWINNETT, source: "worker", kind: MOVES_PUSHED_KIND, periodKey: day, fetchedAt: now, payload: { ids: [...tenderIds, ...rowIds] } });
}

/**
 * Each move the planner proposed through the autopilot (`offseason_bid`, `restructure`: approve) to a ledger row on
 * Kyle's to-do, and its push: one Approve push for one move, one summary for more. Rows an earlier pass of today put on
 * the to-do and never pushed (it stopped part way: audit B-19) are found, armed again and pushed with these. Shared by
 * the morning's run and the watch's passes between mornings.
 */
export async function recordOffseasonMoves(db: Db, plan: OffseasonMovesPlan, outcome: OffseasonMovesOutcome, deps: RecordMovesDeps): Promise<{ recorded: Array<{ id: string; type: "fa_bid" | "restructure"; player: string; title: string; body: string }>; pushed: number; expiresAt: Date }> {
  const { now } = deps;
  const day = pacificDay(now);
  const ap = deps.autopilot ?? autopilotPolicy();
  const { settings } = await settingsInForce(db, GWINNETT);
  const expiresAt = new Date(now.getTime() + APPROVAL_HOURS * 3_600_000);
  const recorded: Array<{ id: string; type: "fa_bid" | "restructure"; player: string; title: string; body: string }> = [];
  const money = (n: number) => `$${(n / 1e6).toFixed(2)}M`;
  // Each row's ask runs out after the usual hours, or with his auction if that ends first (audit U-07).
  const expiresBy = new Map<string, Date>();
  const record = async (input: { kind: "offseason_bid" | "restructure"; type: "fa_bid" | "restructure"; player: string; subject: string; payrollAfter?: number; payload: Record<string, unknown>; facts: unknown; summary: string; text: string; todo: string; endsAt?: string }) => {
    const end = input.endsAt ? Date.parse(input.endsAt) : NaN;
    const rowExpires = Number.isFinite(end) && end > now.getTime() && end < expiresAt.getTime() ? new Date(end) : expiresAt;
    const v = await decideAndRecord(db, { leagueId: GWINNETT, kind: input.kind, subject: input.subject, ...(input.payrollAfter !== undefined ? { payrollAfter: input.payrollAfter, ceiling: outcome.ceiling } : {}), legal: "legal" }, { source: "baseball-offseason", now, actionType: input.type, facts: input.facts, policy: ap, ...(deps.warn ? { warn: deps.warn } : {}) });
    if (v.outcome !== "ask" && v.outcome !== "act" && v.outcome !== "kyle") return;
    const level = executionPolicy(settings.automation?.[input.type]);
    // Every offseason move waits for Kyle's Approve, even at a level of auto (his words: each one before it goes in).
    // The row and its first step are one transaction; a row an earlier run left `proposed` takes the step now (R-01).
    const firstStep: FirstStep = level === "never" ? { to: "alerted", actor: "notifier", note: "by hand: make it on FODS, then Done" } : { to: "awaiting_approval", actor: "notifier", note: "on Kyle's to-do: Approve to place it on FODS" };
    const r = await recordIntent(db, { leagueId: GWINNETT, period: { season: plan.season, date: day }, type: input.type, payload: input.payload, actor: MOVES_ACTOR, explanation: { summary: input.summary, text: input.text, todo: input.todo, ...(v.journalId ? { journalId: v.journalId } : {}) }, approvalExpiresAt: rowExpires, firstStep });
    if (!r.placed) return;
    if (r.action.status === "awaiting_approval") await deps.arm?.(r.action.id, rowExpires);
    expiresBy.set(r.action.id, rowExpires);
    recorded.push({ id: r.action.id, type: input.type, player: input.player, title: input.summary, body: input.text });
  };
  for (const b of outcome.bids) {
    await record({
      kind: "offseason_bid",
      type: "fa_bid",
      player: b.player,
      subject: `${b.kind === "raise" ? "Raise the bid on" : "Bid on"} ${b.player}: ${b.years}y ${money(b.aav)}`,
      payrollAfter: b.payrollAfter,
      payload: { player: b.player, fodsId: b.fodsId, years: b.years, aav: b.aav, points: b.points, maxAav: b.maxAav, source: "offseason", ...(b.vs ? { vs: b.vs } : {}), ...(b.stretch ? { stretch: b.stretch } : {}), ...(b.endsAt ? { endsAt: b.endsAt } : {}) },
      facts: b,
      summary: `Gwinnett: ${b.kind === "raise" ? "raise the bid on" : "bid on"} ${b.player}, ${b.years}y ${money(b.aav)}, ${commitmentText(b.years, b.aav)} (${b.points.toFixed(2)} pts)`,
      // When his auction ends (the ask lasts no longer) and what Reject does, on the ask itself (audit U-07).
      text: `${b.kind === "raise" ? "Raise the bid on" : "Bid on"} ${b.player}: ${b.years} years at ${money(b.aav)} a year, ${commitmentText(b.years, b.aav)}, ${b.points.toFixed(2)} points. ${b.why}.${b.endsAt ? ` His auction ends ${ptTime(b.endsAt)}; this ask lasts until then.` : ""} ${REJECT_MEANS}.`,
      ...(b.endsAt ? { endsAt: b.endsAt } : {}),
      todo: `Bid on FODS yourself (${b.player}'s page → Make an Offer: ${b.years} years, AAV ${b.aav}), then tap Done.`,
    });
  }
  const r = outcome.restructure;
  if (r) {
    await record({
      kind: "restructure",
      type: "restructure",
      player: r.player,
      subject: `Restructure ${r.player}: ${money(r.amount)} from ${r.fromYear} to ${r.toYear}`,
      ...(r.payrollAfter !== undefined ? { payrollAfter: r.payrollAfter } : {}),
      payload: { player: r.player, fodsId: r.fodsId, fromYear: r.fromYear, toYear: r.toYear, amount: r.amount, allowAfterEarlier: r.allowAfterEarlier, teamId: plan.team.id },
      facts: r,
      summary: `Gwinnett: restructure ${r.player}, ${money(r.amount)} from ${r.fromYear} to ${r.toYear}`,
      text: `${r.why}.`,
      todo: `Restructure on FODS yourself (${r.player}'s page → Contract Restructure: from ${r.fromYear} to ${r.toYear}, ${r.amount}), then tap Done.`,
    });
  }
  // Rows an earlier pass of today put on the to-do and never pushed (it stopped part way: audit B-19): the plan reads
  // them as waiting and proposes nothing for them, so they are found here, armed again and pushed with this pass's.
  const own = !deps.pushedIds;
  const pushedIds = deps.pushedIds ?? (await pushedSoFar(db));
  const today = await db
    .select()
    .from(actions)
    .where(and(eq(actions.leagueId, GWINNETT), inArray(actions.type, ["fa_bid", "restructure"]), eq(actions.periodKey, periodKey({ season: plan.season, date: day })), inArray(actions.status, ["awaiting_approval", "alerted"])));
  let earlier = 0;
  for (const a of today) {
    if (recorded.some((x) => x.id === a.id) || pushedIds.has(`row:${a.id}`)) continue;
    if (a.type === "fa_bid" && (a.payload as { source?: string }).source !== "offseason") continue;
    const e = (a.explanation ?? {}) as { summary?: string; text?: string };
    if (!e.summary || !e.text) continue;
    if (a.status === "awaiting_approval") await deps.arm?.(a.id, a.approvalExpiresAt ?? expiresAt);
    if (a.approvalExpiresAt) expiresBy.set(a.id, a.approvalExpiresAt);
    recorded.push({ id: a.id, type: a.type as "fa_bid" | "restructure", player: String((a.payload as { player?: string }).player ?? ""), title: e.summary, body: e.text });
    earlier++;
  }

  let pushed = 0;
  const replacedFor = (player: string) => (deps.replaced ?? []).find((x) => nameKey(x.player) === nameKey(player));
  const replacedLines = () => recorded.map((x) => replacedFor(x.player)).filter((x): x is { player: string; why: string } => !!x).map((w) => `Replaces your untapped ask on ${w.player}: ${w.why}.`);
  try {
    if (recorded.length === 1) {
      const x = recorded[0]!;
      const was = replacedFor(x.player);
      await deps.notify({ title: x.title, body: `${x.body}${was ? `\nIt replaces your untapped ask: ${was.why}.` : ""}\nIt goes on FODS only after your Approve.`, actionId: x.id, mode: "approve", expiresAt: expiresBy.get(x.id) ?? expiresAt });
      pushed++;
    } else if (recorded.length > 1 && earlier) {
      // With a row of an earlier pass among them the plan's own summary would leave it out: one line each instead.
      await deps.notify({ title: `Gwinnett: ${recorded.length} offseason moves for your Approve`, body: [...recorded.map((x) => `• ${x.title.replace(/^Gwinnett: /, "")}`), ...replacedLines(), "Each goes on FODS only after your Approve."].join("\n"), mode: "info" });
      pushed++;
    } else if (recorded.length > 1) {
      const p = offseasonMovesPush({ ...outcome, bids: outcome.bids.filter((b) => recorded.some((x) => x.type === "fa_bid" && x.player === b.player)), ...(r && recorded.some((x) => x.type === "restructure") ? {} : { restructure: undefined }) });
      if (p) {
        await deps.notify({ ...p, body: [p.body, ...replacedLines()].join("\n"), mode: "info" });
        pushed++;
      }
    }
    if (pushed) for (const x of recorded) pushedIds.add(`row:${x.id}`);
  } catch (e) {
    deps.warn?.("baseball moves: a push failed; the rows wait on the to-do", { error: (e as Error).message });
  }
  if (own && pushed) await savePushed(db, now, day, pushedIds);
  return { recorded, pushed, expiresAt };
}

export const NO_BIDS_TITLE = "Gwinnett: no bids planned yet today";

/**
 * The push of a run with no usable desk read (audit BUG-031): a desk read that comes in later today (the desk's last try
 * in the 11 AM hour PT, or one started from the site) still starts the day's run, so the push never says "tomorrow"
 * alone; an open FODS sign-in hold, when there is one, is named as the cause and how to clear it.
 */
export function noBidsBody(skipped: string, signInSince?: Date): string {
  const cause = signInSince ? `FODS's sign-in has been on hold since ${ptTime(signInSince.toISOString())}, so the desk could not read it` : "the desk's morning read of FODS missed it";
  const clear = signInSince ? " Resolve the open \"FODS needs a sign-in\" exception on the site's Exceptions page and the desk's next try signs in again." : "";
  return (
    `${skipped[0]!.toUpperCase()}${skipped.slice(1)} (${cause}), so no bid, raise or restructure is planned yet and the bid watch's passes wait. ` +
    `A bid you approved waits too, until a read has the payroll.${clear} ` +
    `If the desk's read comes in later today (its last try is in the 11 AM hour PT), the moves run then; if not, the desk reads FODS again tomorrow morning.`
  );
}

/** The morning's moves run (see the module's header). */
export async function runBaseballMoves(db: Db, deps: BaseballMovesDeps): Promise<BaseballMovesResult> {
  const { now } = deps;
  const day = pacificDay(now);
  if (!deps.force && (await movesRunToday(db, now))) return { skipped: "this morning's moves run is done", recorded: [], pushed: 0 };
  // Asks Kyle did not approve in time are closed first, so the plan reads them as lapsed and not as waiting (B-02).
  try {
    const lapsed = await expireLapsed(db, now, { leagueId: GWINNETT });
    if (lapsed.length) deps.warn?.("baseball moves: asks not approved in time were expired", { expired: lapsed });
  } catch (e) {
    deps.warn?.("baseball moves: the sweep of lapsed asks failed; the run goes on", { error: (e as Error).message });
  }
  const plan = deps.plan ?? offseasonMovesConfig();
  if (offseasonOver(plan, day)) return { skipped: `the offseason is over (the plan's activeUntil, ${plan.activeUntil})`, recorded: [], pushed: 0 };
  // The newest read with Gwinnett's roster and payroll inside the 30 hours (audit R-02), not merely the newest read.
  const desk = await usableDeskRead(db, now, plan.season);
  if (!desk) {
    const skipped = `no desk read of the last ${DESK_MAX_AGE_MS / 3_600_000} hours has Gwinnett's roster page with its ${plan.season} payroll`;
    let pushed = 0;
    try {
      await deps.notify({ title: NO_BIDS_TITLE, body: noBidsBody(skipped, await openFodsSignInSince(db)), mode: "info" });
      pushed = 1;
    } catch (e) {
      deps.warn?.("baseball moves: the push failed", { error: (e as Error).message });
    }
    return { skipped, noRoster: true, recorded: [], pushed };
  }
  const team = desk.payload.myTeam;
  // Said in the plan and the log when the run stands on an earlier read (audit R-12: from 11 AM PT; R-02: today's read
  // without the roster).
  const deskDay = pacificDay(desk.fetchedAt);
  const deskNote = deskDay === day ? undefined : desk.newestToday ? `today's desk read did not have Gwinnett's roster page: this run used the read of ${deskDay}` : `today's desk read is missing: this run used the read of ${deskDay}`;
  if (deskNote) deps.warn?.(`baseball moves: ${deskNote}`, { deskReadAt: desk.fetchedAt.toISOString() });
  const ledger = await ledgerMoves(db, now);
  // The rival bid watch's settings: a file that does not read turns the watch off, never the moves.
  let config: BidWatchConfig | undefined;
  if (deps.watchConfig !== null) {
    try {
      config = deps.watchConfig ?? bidWatchConfig(deps.read);
    } catch (e) {
      deps.warn?.("bid watch: settings not read; the watch is off this morning", { error: (e as Error).message });
    }
  }
  let market: MarketEntry[] = [];
  let read: BidMarketRead | undefined;
  let pendingMissed = false;
  // A FODS sign-in stop (audit Dec 27 2026, BUG-027): it opens the sign-in hold and is told once a day, and the run is
  // started again once the hold clears (`startBaseballMovesIfDue`), instead of throwing with no word.
  try {
    const fods = deps.openFods();
    try {
      if (config) read = await readBidMarket(fods, plan.fodsLeagueId, () => now);
      const teams = leagueTeamKeys(deps.read);
      market = await readOffseasonMarket(fods, plan, {
        ...(config ? { since: config.offseasonFrom } : {}),
        ...(read?.pending ? { pending: read.pending } : {}),
        ...(teams ? { teams } : {}),
        pendingMissed: () => (pendingMissed = true),
        listMissed: (error) => deps.warn?.("baseball moves: FODS's free-agent list did not read; each target was searched by name", { error }),
      });
    } finally {
      await fods.close();
    }
  } catch (e) {
    if (e instanceof LoginRequiredError) return movesSignInStop(db, e, deps, day);
    throw e;
  }
  // The watch: every team's bids this offseason, where each target stands, Kyle's stretch, AAA's clock.
  // Signed elsewhere is out of play; one Kyle turned down is not (his Reject is "not at this price": audit U-07).
  const out = new Set([...market.filter((m) => m.fantasyTeam && nameKey(m.fantasyTeam) !== nameKey(plan.team.name)).map((m) => nameKey(m.player))]);
  let context: Awaited<ReturnType<typeof watchContext>> = {};
  if (config && read) {
    try {
      context = await watchContext(db, plan, config, deps.read);
    } catch (e) {
      deps.warn?.("bid watch: stored reads not read", { error: (e as Error).message });
    }
  }
  const watch: BidWatch | undefined = config && read ? tryWatch({ now, pass: "morning", config, plan, read, ...context, out }, deps.warn) : undefined;

  // Whether the market read worked (lib/baseball-market-health.ts, audit R-10): a morning on which FODS could not be
  // read is told, once a day, instead of looking like a quiet one; a healthy read closes the notice.
  const health = marketHealth(market, { day, pendingMissed, liveAuctions: watch?.live.length ?? read?.pending?.length ?? 0, emptyBefore: await emptyMornings(db, day).catch(() => 0) });
  try {
    if (health.problem) {
      const raised = await raiseException(db, { leagueId: GWINNETT, kind: MARKET_UNREAD_KIND, message: health.problem.message, blocks: false, dedupeSince: new Date(now.getTime() - 20 * 3_600_000) });
      if (raised.created) await deps.notify({ title: health.problem.title, body: health.problem.body, mode: "info", kind: MARKET_UNREAD_KIND });
    } else if (market.length) {
      await resolveOpenExceptions(db, GWINNETT, MARKET_UNREAD_KIND, "a later morning's market read went through (closed by itself)");
    }
  } catch (e) {
    deps.warn?.("baseball moves: the market-read notice was not raised", { error: (e as Error).message });
  }

  const contracts = Object.fromEntries(team.players.map((p) => [nameKey(p.name), p.contract]));
  const counts = team.counts.Restructures;
  const outcome = planOffseasonMoves(plan, {
    now,
    ...(team.financials["Total Payroll"]?.[String(plan.season)] !== undefined ? { payroll: team.financials["Total Payroll"]![String(plan.season)]! } : {}),
    contracts,
    ...(counts?.max !== undefined ? { restructuresLeft: counts.max - counts.n } : {}),
    restructureRows: ledger.restructures,
    market,
    bids: ledger.bids,
    ...(teamControlText(desk.payload) ? { teamControlText: teamControlText(desk.payload)! } : {}),
    ...(teamControlPlayers(desk.payload) ? { teamControlPlayers: teamControlPlayers(desk.payload)! } : {}),
    ...(tenderDeadlineFrom(desk.payload.calendars, plan.tenders.season) ? { tenderDeadline: tenderDeadlineFrom(desk.payload.calendars, plan.tenders.season)! } : {}),
    ...(watch && Object.keys(watch.stretch).length ? { stretch: watch.stretch } : {}),
    ...(watch?.closeAt && config ? { closeAt: watch.closeAt, lastCallHours: config.lastCallHours } : {}),
  });
  // Asks another bid has passed since: withdrawn (one Kyle approved meanwhile stays, and its player waits).
  const superseded = await cancelSuperseded(db, outcome.supersede);
  const stuck = new Set(superseded.filter((x) => !x.cancelled).map((x) => nameKey(x.player)));
  if (stuck.size) outcome.bids = outcome.bids.filter((b) => !stuck.has(nameKey(b.player)));
  // Saved now for the site, and again with `complete: true` once the rows are recorded and the push attempted (B-19).
  const planPayload = { ...outcome, market, deskReadAt: desk.payload.readAt, ...(deskNote ? { deskNote } : {}), generatedAt: now.toISOString(), ...(watch ? { watch: { live: watch.live, clock: watch.clock, stretch: watch.stretch } } : {}) };
  await saveSnapshot(db, { leagueId: GWINNETT, source: "worker", kind: MOVES_PLAN_KIND, periodKey: day, fetchedAt: now, payload: { ...planPayload, complete: false } });
  // Rows already pushed (`row:<id>`) and the tenders' pushes (`tenders-open:` / `tenders-remind:<season>`): a second pass never pushes one twice.
  const pushedIds = await pushedSoFar(db);

  const replaced = superseded.filter((x) => x.cancelled);
  const { recorded, pushed: movesPushed } = await recordOffseasonMoves(db, plan, outcome, { now, notify: deps.notify, ...(deps.arm ? { arm: deps.arm } : {}), ...(deps.warn ? { warn: deps.warn } : {}), ...(deps.autopilot ? { autopilot: deps.autopilot } : {}), replaced, pushedIds });
  let pushed = movesPushed;
  try {
    // The tenders: one push when FODS opens the window (its TC salary shown), and one reminder before the deadline
    // while FODS still lists players the plan has a call on. (`tenders:<season>` was the old once-a-season id, spent on
    // Dec 12 2026 before the window opened; the new ids are their own.)
    const openId = `tenders-open:${plan.tenders.season}`;
    const remindId = `tenders-remind:${plan.tenders.season}`;
    const t = outcome.tenders;
    const kind = t.open && !pushedIds.has(openId) ? "open" : t.remind && !pushedIds.has(remindId) ? "remind" : undefined;
    if (kind) {
      await deps.notify({ ...tenderPush(t, kind), mode: "info" });
      pushed++;
      pushedIds.add(openId);
      // An opening this close to the deadline already says it: no second push the same week.
      if (kind === "remind" || t.remind) pushedIds.add(remindId);
    }
  } catch (e) {
    deps.warn?.("baseball moves: a push failed; the rows wait on the to-do", { error: (e as Error).message });
  }

  // The watch's own push (what the asks above do not already say), its snapshot and the end-game booking.
  let watchResult: BaseballMovesResult["watch"];
  if (watch && config) {
    const asked = recorded.filter((x) => x.type === "fa_bid").map((x) => x.player);
    const withdrawn = replaced.filter((x) => !asked.some((a) => nameKey(a) === nameKey(x.player)));
    const first = !context.previous;
    const p = bidWatchPush(watch, { asked, superseded: withdrawn, first, summary: watchSummary(watch, config) });
    let watchPushed = 0;
    if (p) {
      try {
        await deps.notify({ ...p, mode: "info", kind: "baseball-bid-watch" });
        watchPushed++;
        pushed++;
      } catch (e) {
        deps.warn?.("bid watch: the push failed", { error: (e as Error).message });
      }
    }
    await saveWatch(db, now, `${day} morning`, {
      ...watch,
      outcome: { bids: outcome.bids.map((b) => ({ player: b.player, years: b.years, aav: b.aav, points: b.points, kind: b.kind })), waiting: outcome.waiting.map((w) => ({ player: w.player, why: w.why })), supersede: superseded.map((x) => ({ player: x.player, why: x.why, cancelled: x.cancelled })) },
      recorded: recorded.map((x) => x.id),
      pushed: watchPushed,
    });
    const booked = await bookEndGame(now, watch, config, deps.book, deps.warn);
    watchResult = { live: watch.live.length, matters: watch.matters.length, superseded: replaced.length, ...(booked ? { booked } : {}) };
  }
  if (pushed) await savePushed(db, now, day, pushedIds);
  // The run is done: only now does `movesRunToday` answer yes. `fetchedAt` a millisecond on, so this is the newest.
  // Not when more than half the targets could not be read (audit R-10): the day's retries (two at most) read again.
  await saveSnapshot(db, { leagueId: GWINNETT, source: "worker", kind: MOVES_PLAN_KIND, periodKey: day, fetchedAt: new Date(now.getTime() + 1), payload: { ...planPayload, complete: !health.incomplete } });
  return { outcome, recorded: recorded.map((x) => x.id), pushed, ...(watchResult ? { watch: watchResult } : {}) };
}

/* ------------------------------------------------------------------ the executor ------------------------------------------------------------------ */

export interface BaseballExecuteResult {
  /** A FODS sign-in stopped the pass at this row: the exception raised for it, and the push to send when it is new. */
  fodsSignIn?: FodsSignInNotice;
  actionId: string;
  type: "fa_bid" | "restructure";
  player: string;
  outcome: "confirmed" | "failed" | "skipped";
  note: string;
  posted?: boolean;
  /** A restructure FODS took as a request for the commissioner (the contract moves on his approval). */
  request?: boolean;
  /** FODS took the move although the row had ended under the send (audit B-06): the status the ledger keeps. */
  afterEnd?: string;
}

export async function submittedBaseballMoves(db: Db): Promise<Action[]> {
  return db.select().from(actions).where(and(eq(actions.leagueId, GWINNETT), eq(actions.status, "submitted"), inArray(actions.type, ["fa_bid", "restructure"]))).orderBy(actions.createdAt);
}

type BidPayload = { player: string; fodsId?: string; years: number; aav: number; points?: number; maxAav?: number; source?: string; stInvite?: boolean; stretch?: { rival: string; walkAwayAav: number } };
type RestructurePayload = { player: string; fodsId: string; fromYear: number; toYear: number; amount: number; allowAfterEarlier?: boolean; teamId?: string };

/**
 * What a bid row may send: whole dollars, FODS's lengths, never over its walk-away or (offseason bids) the plan's. A row
 * the bid watch stretched past the plan's walk-away (Kyle's card, Dec 16 2026: "Up to 20% past, vs Jacksonville") may go
 * up to that share past it, only against a competing division rival (`leagues/baseball/bid-watch.json`), and is sent
 * only while that rival holds the high bid (`onlyOver` at the send).
 */
export function bidPayloadProblem(p: BidPayload, plan: OffseasonMovesPlan, watch?: Pick<BidWatchConfig, "rivals" | "stretch">): string | undefined {
  if (!p.player) return "the row names no player";
  if (!Number.isInteger(p.years) || p.years < 1 || p.years > 5) return `${p.years} years is not a FODS bid length`;
  if (!Number.isInteger(p.aav) || p.aav < 760_000) return `${p.aav} is not an AAV FODS takes`;
  if (p.maxAav !== undefined && p.aav > p.maxAav) return `$${p.aav.toLocaleString("en-US")} is over the row's walk-away $${p.maxAav.toLocaleString("en-US")}`;
  if (p.source === "offseason") {
    const target = plan.bids.find((b) => nameKey(b.player) === nameKey(p.player));
    if (!target) return `${p.player} is not in leagues/baseball/offseason-moves.json`;
    if (p.years !== target.years) return `${p.years} years, the plan says ${target.years}`;
    if (p.aav > target.walkAwayAav) {
      if (!p.stretch) return `$${p.aav.toLocaleString("en-US")} is over the plan's walk-away $${target.walkAwayAav.toLocaleString("en-US")}`;
      if (!watch) return `$${p.aav.toLocaleString("en-US")} is past the plan's walk-away against ${p.stretch.rival}, and the stretch's settings (leagues/baseball/bid-watch.json) did not read`;
      const allowed = stretchRivals(watch);
      if (!allowed.some((r) => nameKey(r) === nameKey(p.stretch!.rival))) return `the stretch past the walk-away covers ${allowed.join(", ") || "no team"}, not ${p.stretch.rival}`;
      const cap = stretchCap(target.walkAwayAav, watch.stretch.maxOver);
      if (p.aav > cap) return `$${p.aav.toLocaleString("en-US")} is over the ${Math.round(watch.stretch.maxOver * 100)}% stretch past the plan's walk-away ($${cap.toLocaleString("en-US")})`;
    }
  }
  return undefined;
}

/** The bid watch's settings for the executor, or none (then no row may pass the plan's walk-away). */
function watchSettings(): BidWatchConfig | undefined {
  try {
    return bidWatchConfig();
  } catch {
    return undefined;
  }
}

/**
 * The ceiling again, at the moment an approved bid is about to be sent (audit S-04): the Total Payroll of the newest
 * desk read that has Gwinnett's roster (inside the 30 hours: audit R-02), the tenders not on it, every other bid of
 * Gwinnett's the ledger has out now (the offseason's and the pickups'), and this bid. Returns why the bid is not sent,
 * or undefined when it fits. A payroll that is not on hand is no answer, so no send, never treated as room: that one
 * `wait`s (the row stays approved until a read has the payroll or its approval runs out); over the ceiling fails it.
 */
export async function bidOverCeilingNow(db: Db, plan: OffseasonMovesPlan, bid: { player: string; aav: number }, now: Date): Promise<{ why: string; wait?: true } | undefined> {
  const money = (n: number) => `$${(n / 1e6).toFixed(2)}M`;
  const desk = await usableDeskRead(db, now, plan.season);
  if (!desk) return { why: `Gwinnett's ${plan.season} payroll is not on a desk read of the last ${DESK_MAX_AGE_MS / 3_600_000} hours, so the ceiling cannot be checked`, wait: true };
  const team = desk.payload.myTeam;
  const payroll = team.financials["Total Payroll"]![String(plan.season)]!;
  const contracts = Object.fromEntries(team.players.map((p) => [nameKey(p.name), p.contract]));
  // The morning's market read, when it is recent: it shows which of Gwinnett's confirmed bids another team has beaten.
  const saved = await latestOwn<{ market?: MarketEntry[] }>(db, MOVES_PLAN_KIND);
  const market = saved && now.getTime() - saved.fetchedAt.getTime() <= DESK_MAX_AGE_MS && Array.isArray(saved.payload.market) ? saved.payload.market : [];
  const check = payrollWithBid(plan, { now, payroll, contracts, market, bids: (await ledgerMoves(db, now)).bids }, bid);
  if (!check) return { why: `Gwinnett's ${plan.season} payroll did not read as a figure, so the ceiling cannot be checked`, wait: true };
  if (check.over) return { why: `with this bid the ${plan.season} payroll would be ${money(check.after)} (${money(check.out)} in other bids out), over the ${money(check.ceiling)} ceiling` };
  return undefined;
}

/** Send each approved bid and restructure on FODS. A stop (sign-in, Browserless) leaves the rest approved for the next pass. */
export async function executeBaseballSubmitted(
  db: Db,
  deps: { browser: () => FodsBrowser; now?: Date; plan?: OffseasonMovesPlan; bid?: typeof submitBaseballBid; watch?: BidWatchConfig | null; restructure?: typeof submitBaseballRestructure; canStart?: () => boolean },
): Promise<BaseballExecuteResult[]> {
  const now = deps.now ?? new Date();
  const out: BaseballExecuteResult[] = [];
  const rows = await submittedBaseballMoves(db);
  if (!rows.length) return out;
  const plan = deps.plan ?? offseasonMovesConfig();
  const watch = deps.watch === null ? undefined : (deps.watch ?? watchSettings());
  const blocking = await openExceptions(db, GWINNETT);
  const { settings } = await settingsInForce(db, GWINNETT);
  let browser: FodsBrowser | undefined;
  const hist = await histories(db, rows.map((a) => a.id));
  for (const a of rows) {
    const type = a.type as "fa_bid" | "restructure";
    const player = String((a.payload as { player?: string }).player ?? "a player");
    const skip = (note: string) => out.push({ actionId: a.id, type, player, outcome: "skipped", note });
    const fail = async (note: string, posted = false) => {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor: MOVES_EXECUTOR, note });
      out.push({ actionId: a.id, type, player, outcome: r.ok ? "failed" : "skipped", note, posted });
    };
    // The pass is near its time limit (audit R-15): the row is not started, and stays approved for the next pass.
    if (deps.canStart && !deps.canStart()) {
      skip(LEFT_FOR_NEXT_PASS);
      continue;
    }
    if (blocking.length) {
      skip(`open exception(s) hold Gwinnett's moves: ${blocking.map((e) => e.kind).join(", ")}`);
      continue;
    }
    if (await isPaused(db, GWINNETT, type)) {
      skip("paused");
      continue;
    }
    const level = settings.automation?.[type];
    if (executionPolicy(level) === "never") {
      await fail(`not run: the level for ${type} is ${level ?? "unset"}; nothing was posted`);
      continue;
    }
    // After approval only Kyle's own step counts, whoever else submitted it (@fa/core `mayRunSubmitted`, audit Dec 22 H-03).
    if (!mayRunSubmitted(level, hist.get(a.id) ?? [])) {
      await fail(`not run: level ${level}, which needs Kyle's own Approve; nothing was posted`);
      continue;
    }
    if (a.approvalExpiresAt && a.approvalExpiresAt < now) {
      await fail("approval expired before it could be sent; nothing was posted");
      continue;
    }
    const [fresh] = await db.select({ status: actions.status }).from(actions).where(eq(actions.id, a.id));
    if (fresh?.status !== "submitted") {
      skip(`no longer approved (now ${fresh?.status ?? "missing"})`);
      continue;
    }
    let r: BaseballBidResult | BaseballRestructureResult;
    try {
      if (type === "fa_bid") {
        const p = a.payload as BidPayload;
        const problem = bidPayloadProblem(p, plan, watch);
        if (problem) {
          await fail(`${problem}; nothing was posted`);
          continue;
        }
        // The money is checked again now, not as it stood when the row was proposed: other bids were approved since.
        const over = await bidOverCeilingNow(db, plan, p, now);
        if (over?.wait) {
          // No payroll on hand (audit R-02): never sent on a guess, never failed for it either; it waits approved.
          skip(`${over.why}; nothing was posted, and it stays approved until a desk read has the payroll`);
          continue;
        }
        if (over) {
          await fail(`${over.why}; nothing was posted`);
          continue;
        }
        // Past the plan's walk-away only over the rival Kyle allowed it against, and only while that rival is high.
        const target = p.source === "offseason" ? plan.bids.find((b) => nameKey(b.player) === nameKey(p.player)) : undefined;
        const onlyOver = p.stretch && target && p.aav > target.walkAwayAav ? p.stretch.rival : undefined;
        browser ??= deps.browser();
        r = await (deps.bid ?? submitBaseballBid)(browser, {
          leagueId: plan.fodsLeagueId,
          teamName: plan.team.name,
          player: p.player,
          ...(p.fodsId ? { fodsId: p.fodsId } : {}),
          years: p.years,
          aav: p.aav,
          ...(p.stInvite ? { stInvite: true } : {}),
          ...(watch ? { since: watch.offseasonFrom } : {}),
          ...(onlyOver ? { onlyOver } : {}),
        });
      } else {
        const p = a.payload as RestructurePayload;
        if ((p.teamId ?? plan.team.id) !== plan.team.id) {
          await fail("the row is for another team; nothing was posted");
          continue;
        }
        browser ??= deps.browser();
        r = await (deps.restructure ?? submitBaseballRestructure)(browser, { teamId: plan.team.id, player: p.player, fodsId: p.fodsId, fromYear: p.fromYear, toYear: p.toYear, amount: p.amount, ...(p.allowAfterEarlier ? { allowAfterEarlier: true } : {}) });
      }
    } catch (e) {
      // Nothing known to have been sent (a sign-in stop, Browserless down): the row stays approved for the next pass,
      // which reads FODS again before anything.
      skip(`stopped before FODS answered: ${(e as Error).message.slice(0, 200)}`);
      // A sign-in stop is said, once: the reads' own exception and one push naming the move (audit R-05).
      const signIn = await noteFodsSignIn(db, e, { waiting: `Gwinnett's approved ${type === "fa_bid" ? "bid on" : "restructure of"} ${player}` }).catch(() => undefined);
      if (signIn) out[out.length - 1]!.fodsSignIn = signIn;
      break;
    }
    if (r.outcome === "confirmed") {
      const request = "request" in r && r.request === true;
      const ref = "points" in r ? `fods:bid:${r.playerId}:${r.points} @ ${r.verifiedAt.toISOString()}` : `fods:restructure${request ? "-request" : ""}:${r.playerId}:${r.from.year}->${r.to.year} @ ${r.verifiedAt.toISOString()}`;
      const t = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: MOVES_EXECUTOR, note: r.note, platformRef: ref });
      if (!t.ok && r.posted) {
        // The row ended while the send was under way (Kyle's Reject, an expiry) and FODS took it (audit B-06): the
        // ledger keeps that status, the write is recorded on the row and told.
        const ended = t.reason === "status-mismatch" ? (t.current ?? "gone") : t.reason;
        const message = `Gwinnett's ${type === "fa_bid" ? "bid on" : "restructure of"} ${player} went through on FODS although its row was ${ended} while it was being sent (${r.note}). The ledger keeps "${ended}"; see ${player}'s page on FODS if you did not want it.`;
        await reportWriteAfterEnd(db, { leagueId: GWINNETT, actionId: a.id, actor: MOVES_EXECUTOR, note: message, platformRef: ref }).catch(() => undefined);
        out.push({ actionId: a.id, type, player, outcome: "skipped", note: message, posted: true, afterEnd: ended });
      } else out.push({ actionId: a.id, type, player, outcome: t.ok ? "confirmed" : "skipped", note: r.note, posted: r.posted, ...(request ? { request: true } : {}) });
    } else {
      await fail(r.reason, r.posted);
      if (r.posted) await raiseException(db, { leagueId: GWINNETT, actionId: a.id, kind: "unverified-write", message: `A ${type === "fa_bid" ? "bid on" : "restructure of"} ${player} was sent to FODS but the re-read did not show it: ${r.reason}. Check ${player}'s page on FODS.`, blocks: false });
    }
  }
  return out;
}

/** Kyle's push for each settled move. */
export function baseballMoveOutcomePush(r: BaseballExecuteResult): { title: string; body: string } | undefined {
  const what = r.type === "fa_bid" ? `bid on ${r.player}` : `restructure of ${r.player}`;
  if (r.afterEnd) return { title: `Gwinnett: the ${what} went through although ${r.afterEnd === "cancelled" ? "it was cancelled" : `it had ${r.afterEnd}`}`, body: r.note };
  if (r.outcome === "confirmed" && r.request) return { title: `Gwinnett: ${what} ${r.posted ? "requested" : "already requested"} on FODS`, body: `${r.note}. The desk's morning read shows his contract once it moves.` };
  if (r.outcome === "confirmed") return { title: `Gwinnett: ${what} ${r.posted ? "placed" : "already in"}`, body: `${r.note}.${r.type === "fa_bid" ? " The auction ends 48 hours after the last legal bid (CBA) or at FODS's clock; an outbid comes back as a raise for your Approve." : ""}` };
  if (r.outcome === "failed") return { title: `Gwinnett: ${what} not placed`, body: `${r.posted ? "It was sent to FODS but not confirmed: check his page. " : "Nothing was changed on FODS: "}${r.note}.` };
  return undefined;
}

/** A bid row's player key, for the site and tests. */
export const bidRowKey = (p: { player?: string }) => baseballNameKey(String(p.player ?? ""));

/**
 * A Gwinnett push: an Approve link for one move, or information; the inbox row opens the move on the site
 * (`/l/gwinnett/activity/<id>`) or the league's to-do.
 */
export async function notifyGwinnett(
  db: Db,
  a: { group: NoticeGroup; kind: string; title: string; body: string; mode: "approve" | "info"; actionId?: string; expiresAt?: Date; priority?: 1 | 2 | 3 | 4 | 5 },
  opts: { warn?: (message: string, data: Record<string, unknown>) => void } = {},
): Promise<void> {
  const path = a.actionId ? `/l/${GWINNETT}/activity/${a.actionId}` : `/l/${GWINNETT}`;
  const expiresAt = a.expiresAt ?? new Date(Date.now() + APPROVAL_HOURS * 3_600_000);
  const alert = composeAlert({
    title: a.title,
    body: a.body,
    ...(a.actionId ? { actionId: a.actionId } : {}),
    mode: a.mode,
    // A bid asks "Yes, send it" on its Approve (audit U-09).
    secondTap: a.mode === "approve" && (await secondTapFor(db, [a.actionId])),
    platformUrl: `${FODS_ORIGIN}/baseball/roster/${offseasonMovesConfig().team.id}`,
    platformLabel: "Open FODS",
    approvalBaseUrl: env.approvalBaseUrl(),
    secret: env.approvalSecret(),
    expiresAt,
    ntfyTopic: env.ntfyTopic(),
    ...(a.priority ? { priority: a.priority } : {}),
  });
  alert.ntfy.tags = ["baseball"];
  await push(db, { leagueId: GWINNETT, group: a.group, kind: a.kind, path, ...(a.actionId ? { actionId: a.actionId } : {}), ...(a.mode === "info" ? {} : { dueBy: expiresAt }) }, alert, opts.warn ? { warn: opts.warn } : {});
}
