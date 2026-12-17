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
import { readFileSync } from "node:fs";
import { type BaseballBidResult, type BaseballPendingBid, type BaseballRestructureResult, FODS_ORIGIN, type FodsBrowser, LoginRequiredError, baseballNameKey, findLeagueFreeAgent, highBid, readBaseballPendingBids, readBaseballPlayer, submitBaseballBid, submitBaseballRestructure } from "@fa/connector-fods";
import type { Policy } from "@fa/autopilot";
import { executionPolicy, isKyleActor } from "@fa/core";
import { type Action, type Db, type NoticeGroup, actions, history, isPaused, openExceptions, raiseException, recordIntent, settingsInForce, snapshots, transition } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { pacificDay } from "@fa/planner";
import { type LedgerBid, type MarketEntry, type OffseasonMovesOutcome, type OffseasonMovesPlan, nameKey, offseasonMovesPush, offseasonOver, planOffseasonMoves, validateOffseasonMovesPlan } from "@fa/planner/mlb-offseason-moves";
import { type BidMarketRead, type BidWatch, type BidWatchConfig, bidWatchPush, stretchCap, stretchRivals } from "@fa/planner/mlb-bid-watch";
import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import { AUTO_ACTOR } from "./auto";
import { autopilotPolicy, decideAndRecord } from "./autopilot";
import { composeAlert } from "@fa/notify";
import { env, repoFile } from "./env";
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
export function offseasonMovesConfig(read: () => string = () => readFileSync(repoFile(process.env.FA_OFFSEASON_MOVES || "leagues/baseball/offseason-moves.json"), "utf8")): OffseasonMovesPlan {
  return validateOffseasonMovesPlan(JSON.parse(read()));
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
}

export async function latestDeskRead(db: Db): Promise<{ payload: DeskReadLike; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(isNull(snapshots.leagueId), eq(snapshots.kind, DESK_READ_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as DeskReadLike, fetchedAt: new Date(row.fetchedAt) } : undefined;
}

async function latestOwn<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date; periodKey: string } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt, periodKey: snapshots.periodKey }).from(snapshots).where(and(eq(snapshots.leagueId, GWINNETT), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: new Date(row.fetchedAt), periodKey: row.periodKey ?? "" } : undefined;
}

/** Whether this morning's moves run has been made (its plan saved for today's Pacific day). */
export async function movesRunToday(db: Db, now: Date): Promise<boolean> {
  return (await latestOwn(db, MOVES_PLAN_KIND))?.periodKey === pacificDay(now);
}

/** This morning's saved plan (its market read is what the watch's passes lay the newest pages over), if it ran today. */
export async function movesPlanToday(db: Db, now: Date): Promise<{ market: MarketEntry[]; fetchedAt: Date } | undefined> {
  const r = await latestOwn<{ market?: MarketEntry[] }>(db, MOVES_PLAN_KIND);
  return r && r.periodKey === pacificDay(now) ? { market: r.payload.market ?? [], fetchedAt: r.fetchedAt } : undefined;
}

/**
 * The Hawks executor's pass starts the morning's run once today's desk read is in and today's run is not; `start` triggers
 * the task with a key for the day in the global scope (a plain string from inside a task is scoped to that run in
 * Trigger.dev v4: the desk's hourly runs, PR #246).
 */
export async function startBaseballMovesIfDue(db: Db, now: Date, start: (key: string) => Promise<unknown>, plan: () => OffseasonMovesPlan = offseasonMovesConfig): Promise<string | undefined> {
  if (offseasonOver(plan(), pacificDay(now))) return undefined;
  if (await movesRunToday(db, now)) return undefined;
  if (!(await deskReadToday(db, now))) return undefined;
  const key = `baseball-moves-${pacificDay(now)}`;
  await start(key);
  return key;
}

/** Whether today's desk read is in (the moves run needs its payroll and roster). */
export async function deskReadToday(db: Db, now: Date): Promise<boolean> {
  const r = await latestDeskRead(db);
  return !!r && pacificDay(r.fetchedAt) === pacificDay(now);
}

/** The team-control window's words from the desk's read (`baseballPageState`). */
function teamControlText(read: DeskReadLike | undefined): string | undefined {
  const w = read?.windows?.["team-control"];
  if (!w) return undefined;
  return [w.title, w.text, w.words, ...(Array.isArray((w as { tables?: unknown }).tables) ? [JSON.stringify((w as { tables: unknown }).tables)] : [])].filter((x) => typeof x === "string").join(" ");
}

type Row = Pick<Action, "id" | "type" | "status" | "payload" | "updatedAt" | "createdAt">;

/** The ledger's free-agent bids and restructures for Gwinnett (any source), with Kyle's no on a cancelled one. */
export async function ledgerMoves(db: Db, now: Date): Promise<{ bids: LedgerBid[]; restructures: Array<{ status: string; player: string }> }> {
  const rows: Row[] = await db
    .select({ id: actions.id, type: actions.type, status: actions.status, payload: actions.payload, updatedAt: actions.updatedAt, createdAt: actions.createdAt })
    .from(actions)
    .where(and(eq(actions.leagueId, GWINNETT), inArray(actions.type, ["fa_bid", "restructure"]), gte(actions.createdAt, new Date(now.getTime() - LEDGER_DAYS * 86_400_000))));
  const bids: LedgerBid[] = [];
  const restructures: Array<{ status: string; player: string }> = [];
  for (const r of rows) {
    const p = r.payload as { player?: string; aav?: number; years?: number; points?: number; source?: string };
    if (r.type === "restructure") {
      restructures.push({ status: r.status, player: String(p.player ?? "") });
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
      updatedAt: r.updatedAt,
    });
  }
  return { bids, restructures };
}

/**
 * The plan's bid targets in AAA's own market: one read of the pending bids (or the one the watch just made), the
 * free-agent search for each, and the player page of each one found (his high bid this offseason, or the team that
 * signed him; `since` leaves out an earlier season's bids on his page). A sign-in stop ends the read; any other failure
 * is that player's `readError` (nothing is proposed for him today).
 */
export async function readOffseasonMarket(browser: FodsBrowser, plan: OffseasonMovesPlan, skip: ReadonlySet<string> = new Set(), o: { since?: string; pending?: BaseballPendingBid[] } = {}): Promise<MarketEntry[]> {
  let pending: BaseballPendingBid[] | undefined = o.pending;
  if (!pending) {
    try {
      pending = await readBaseballPendingBids(browser, plan.fodsLeagueId);
    } catch (e) {
      if (e instanceof LoginRequiredError) throw e;
    }
  }
  const out: MarketEntry[] = [];
  for (const b of plan.bids) {
    if (skip.has(nameKey(b.player))) continue;
    try {
      const m = await findLeagueFreeAgent(browser, plan.fodsLeagueId, b.player, b.fodsId, pending);
      if (!m) {
        out.push({ player: b.player, found: false });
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
        ...(high ? { high: { team: high.team, points: high.points, ...(high.years ? { years: high.years } : {}), ...(high.aav ? { aav: high.aav } : {}), ...(high.at ? { at: high.at } : {}) } } : {}),
        ...(endsAt ? { endsAt } : {}),
      });
    } catch (e) {
      if (e instanceof LoginRequiredError) throw e;
      out.push({ player: b.player, found: false, readError: (e as Error).message.slice(0, 200) });
    }
  }
  return out;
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
}

/**
 * Each move the planner proposed through the autopilot (`offseason_bid`, `restructure`: approve) to a ledger row on
 * Kyle's to-do, and its push: one Approve push for one move, one summary for more. Shared by the morning's run and the
 * watch's passes between mornings.
 */
export async function recordOffseasonMoves(db: Db, plan: OffseasonMovesPlan, outcome: OffseasonMovesOutcome, deps: RecordMovesDeps): Promise<{ recorded: Array<{ id: string; type: "fa_bid" | "restructure"; player: string; title: string; body: string }>; pushed: number; expiresAt: Date }> {
  const { now } = deps;
  const day = pacificDay(now);
  const ap = deps.autopilot ?? autopilotPolicy();
  const { settings } = await settingsInForce(db, GWINNETT);
  const expiresAt = new Date(now.getTime() + APPROVAL_HOURS * 3_600_000);
  const recorded: Array<{ id: string; type: "fa_bid" | "restructure"; player: string; title: string; body: string }> = [];
  const money = (n: number) => `$${(n / 1e6).toFixed(2)}M`;
  const record = async (input: { kind: "offseason_bid" | "restructure"; type: "fa_bid" | "restructure"; player: string; subject: string; payrollAfter?: number; payload: Record<string, unknown>; facts: unknown; summary: string; text: string; todo: string }) => {
    const v = await decideAndRecord(db, { leagueId: GWINNETT, kind: input.kind, subject: input.subject, ...(input.payrollAfter !== undefined ? { payrollAfter: input.payrollAfter, ceiling: outcome.ceiling } : {}), legal: "legal" }, { source: "baseball-offseason", actionType: input.type, facts: input.facts, policy: ap, ...(deps.warn ? { warn: deps.warn } : {}) });
    if (v.outcome !== "ask" && v.outcome !== "act" && v.outcome !== "kyle") return;
    const r = await recordIntent(db, { leagueId: GWINNETT, period: { season: plan.season, date: day }, type: input.type, payload: input.payload, actor: MOVES_ACTOR, explanation: { summary: input.summary, text: input.text, todo: input.todo, ...(v.journalId ? { journalId: v.journalId } : {}) }, approvalExpiresAt: expiresAt });
    if (!r.created) return;
    const level = executionPolicy(settings.automation?.[input.type]);
    if (level === "never") {
      await transition(db, { actionId: r.action.id, from: "proposed", to: "alerted", actor: "notifier", note: "by hand: make it on FODS, then Done" });
    } else {
      // Every offseason move waits for Kyle's Approve, even at a level of auto (his words: each one before it goes in).
      await transition(db, { actionId: r.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier", note: "on Kyle's to-do: Approve to place it on FODS" });
      await deps.arm?.(r.action.id, expiresAt);
    }
    recorded.push({ id: r.action.id, type: input.type, player: input.player, title: input.summary, body: input.text });
  };
  for (const b of outcome.bids) {
    await record({
      kind: "offseason_bid",
      type: "fa_bid",
      player: b.player,
      subject: `${b.kind === "raise" ? "Raise the bid on" : "Bid on"} ${b.player}: ${b.years}y ${money(b.aav)}`,
      payrollAfter: b.payrollAfter,
      payload: { player: b.player, fodsId: b.fodsId, years: b.years, aav: b.aav, points: b.points, maxAav: b.maxAav, source: "offseason", ...(b.vs ? { vs: b.vs } : {}), ...(b.stretch ? { stretch: b.stretch } : {}) },
      facts: b,
      summary: `Gwinnett: ${b.kind === "raise" ? "raise the bid on" : "bid on"} ${b.player}, ${b.years}y ${money(b.aav)} (${b.points.toFixed(2)} pts)`,
      text: `${b.kind === "raise" ? "Raise the bid on" : "Bid on"} ${b.player}: ${b.years} years at ${money(b.aav)} a year, ${b.points.toFixed(2)} points. ${b.why}.`,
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

  let pushed = 0;
  const replacedFor = (player: string) => (deps.replaced ?? []).find((x) => nameKey(x.player) === nameKey(player));
  try {
    if (recorded.length === 1) {
      const x = recorded[0]!;
      const was = replacedFor(x.player);
      await deps.notify({ title: x.title, body: `${x.body}${was ? `\nIt replaces your untapped ask: ${was.why}.` : ""}\nIt goes on FODS only after your Approve.`, actionId: x.id, mode: "approve", expiresAt });
      pushed++;
    } else if (recorded.length > 1) {
      const p = offseasonMovesPush({ ...outcome, bids: outcome.bids.filter((b) => recorded.some((x) => x.type === "fa_bid" && x.player === b.player)), ...(r && recorded.some((x) => x.type === "restructure") ? {} : { restructure: undefined }) });
      if (p) {
        const was = recorded.map((x) => replacedFor(x.player)).filter((x): x is { player: string; why: string } => !!x);
        await deps.notify({ ...p, body: [p.body, ...was.map((w) => `Replaces your untapped ask on ${w.player}: ${w.why}.`)].join("\n"), mode: "info" });
        pushed++;
      }
    }
  } catch (e) {
    deps.warn?.("baseball moves: a push failed; the rows wait on the to-do", { error: (e as Error).message });
  }
  return { recorded, pushed, expiresAt };
}

/** The morning's moves run (see the module's header). */
export async function runBaseballMoves(db: Db, deps: BaseballMovesDeps): Promise<BaseballMovesResult> {
  const { now } = deps;
  const day = pacificDay(now);
  if (!deps.force && (await movesRunToday(db, now))) return { skipped: "this morning's moves run is done", recorded: [], pushed: 0 };
  const plan = deps.plan ?? offseasonMovesConfig();
  if (offseasonOver(plan, day)) return { skipped: `the offseason is over (the plan's activeUntil, ${plan.activeUntil})`, recorded: [], pushed: 0 };
  const desk = await latestDeskRead(db);
  if (!desk || now.getTime() - desk.fetchedAt.getTime() > DESK_MAX_AGE_MS || !desk.payload.myTeam) return { skipped: "no fresh desk read of Gwinnett's roster (the morning desk)", recorded: [], pushed: 0 };
  const team = desk.payload.myTeam;
  const ledger = await ledgerMoves(db, now);
  // Targets Kyle turned down are not read again.
  const declined = new Set(ledger.bids.filter((b) => b.byKyle).map((b) => nameKey(b.player)));
  // The rival bid watch's settings: a file that does not read turns the watch off, never the moves.
  let config: BidWatchConfig | undefined;
  if (deps.watchConfig !== null) {
    try {
      config = deps.watchConfig ?? bidWatchConfig(deps.read);
    } catch (e) {
      deps.warn?.("bid watch: settings not read; the watch is off this morning", { error: (e as Error).message });
    }
  }
  const fods = deps.openFods();
  let market: MarketEntry[];
  let read: BidMarketRead | undefined;
  try {
    if (config) read = await readBidMarket(fods, plan.fodsLeagueId, () => now);
    market = await readOffseasonMarket(fods, plan, declined, { ...(config ? { since: config.offseasonFrom } : {}), ...(read?.pending ? { pending: read.pending } : {}) });
  } finally {
    await fods.close();
  }
  // The watch: every team's bids this offseason, where each target stands, Kyle's stretch, AAA's clock.
  const out = new Set([...declined, ...market.filter((m) => m.fantasyTeam && nameKey(m.fantasyTeam) !== nameKey(plan.team.name)).map((m) => nameKey(m.player))]);
  let context: Awaited<ReturnType<typeof watchContext>> = {};
  if (config && read) {
    try {
      context = await watchContext(db, plan, config, deps.read);
    } catch (e) {
      deps.warn?.("bid watch: stored reads not read", { error: (e as Error).message });
    }
  }
  const watch: BidWatch | undefined = config && read ? tryWatch({ now, pass: "morning", config, plan, read, ...context, out }, deps.warn) : undefined;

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
    ...(watch && Object.keys(watch.stretch).length ? { stretch: watch.stretch } : {}),
    ...(watch?.closeAt && config ? { closeAt: watch.closeAt, lastCallHours: config.lastCallHours } : {}),
  });
  // Asks another bid has passed since: withdrawn (one Kyle approved meanwhile stays, and its player waits).
  const superseded = await cancelSuperseded(db, outcome.supersede);
  const stuck = new Set(superseded.filter((x) => !x.cancelled).map((x) => nameKey(x.player)));
  if (stuck.size) outcome.bids = outcome.bids.filter((b) => !stuck.has(nameKey(b.player)));
  await saveSnapshot(db, { leagueId: GWINNETT, source: "worker", kind: MOVES_PLAN_KIND, periodKey: day, fetchedAt: now, payload: { ...outcome, market, deskReadAt: desk.payload.readAt, generatedAt: now.toISOString(), ...(watch ? { watch: { live: watch.live, clock: watch.clock, stretch: watch.stretch } } : {}) } });

  const replaced = superseded.filter((x) => x.cancelled);
  const { recorded, pushed: movesPushed } = await recordOffseasonMoves(db, plan, outcome, { now, notify: deps.notify, ...(deps.arm ? { arm: deps.arm } : {}), ...(deps.warn ? { warn: deps.warn } : {}), ...(deps.autopilot ? { autopilot: deps.autopilot } : {}), replaced });
  let pushed = movesPushed;
  try {
    // The tenders: one push per season when FODS opens the window.
    const done = new Set((await latestOwn<{ ids: string[] }>(db, MOVES_PUSHED_KIND))?.payload.ids ?? []);
    const tenderId = `tenders:${plan.tenders.season}`;
    if (outcome.tenders.open && !done.has(tenderId)) {
      await deps.notify({ title: "Gwinnett: the tender window is open on FODS", body: `${outcome.tenders.lines.join("\n")}\nSend them on FODS's Team Control page yourself (the system has not seen that form yet). TC = the league's TC salary.`, mode: "info" });
      pushed++;
      await saveSnapshot(db, { leagueId: GWINNETT, source: "worker", kind: MOVES_PUSHED_KIND, periodKey: day, fetchedAt: now, payload: { ids: [...done, tenderId].slice(-50) } });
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
  return { outcome, recorded: recorded.map((x) => x.id), pushed, ...(watchResult ? { watch: watchResult } : {}) };
}

/* ------------------------------------------------------------------ the executor ------------------------------------------------------------------ */

export interface BaseballExecuteResult {
  actionId: string;
  type: "fa_bid" | "restructure";
  player: string;
  outcome: "confirmed" | "failed" | "skipped";
  note: string;
  posted?: boolean;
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

/** Send each approved bid and restructure on FODS. A stop (sign-in, Browserless) leaves the rest approved for the next pass. */
export async function executeBaseballSubmitted(
  db: Db,
  deps: { browser: () => FodsBrowser; now?: Date; plan?: OffseasonMovesPlan; watch?: BidWatchConfig | null; bid?: typeof submitBaseballBid; restructure?: typeof submitBaseballRestructure },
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
  for (const a of rows) {
    const type = a.type as "fa_bid" | "restructure";
    const player = String((a.payload as { player?: string }).player ?? "a player");
    const skip = (note: string) => out.push({ actionId: a.id, type, player, outcome: "skipped", note });
    const fail = async (note: string, posted = false) => {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor: MOVES_EXECUTOR, note });
      out.push({ actionId: a.id, type, player, outcome: r.ok ? "failed" : "skipped", note, posted });
    };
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
    if ((await history(db, a.id)).filter((e) => e.toStatus === "submitted" && e.fromStatus !== "submitted").at(-1)?.actor === AUTO_ACTOR && executionPolicy(level) !== "auto") {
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
      break;
    }
    if (r.outcome === "confirmed") {
      const ref = "points" in r ? `fods:bid:${r.playerId}:${r.points} @ ${r.verifiedAt.toISOString()}` : `fods:restructure:${r.playerId}:${r.from.year}->${r.to.year} @ ${r.verifiedAt.toISOString()}`;
      const t = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: MOVES_EXECUTOR, note: r.note, platformRef: ref });
      out.push({ actionId: a.id, type, player, outcome: t.ok ? "confirmed" : "skipped", note: r.note, posted: r.posted });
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
