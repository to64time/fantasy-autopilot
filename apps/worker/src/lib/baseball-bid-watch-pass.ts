/**
 * The rival bid watch's passes between mornings (Kyle, Dec 16 2026: "lets do all of them. take your time and build them
 * correct": track who else bids in free agency and adjust Gwinnett's bids when a rival moves on one of its targets;
 * docs/BASEBALL-BID-WATCH.md). The morning's moves run reads the market and builds the first watch of the day
 * (`lib/baseball-moves.ts`); these passes read FODS's two AAA league pages again, only while one of the plan's targets
 * (or a Gwinnett bid) is in a live auction:
 *
 * - at the settings' Pacific slots (12:30 and 4:30 PM), started by the Hawks executor's pass that finds one due
 *   (`startBidWatchIfDue`, a key for the slot in the global scope);
 * - once `endGameHours` before the first live auction's end, booked as a delayed run by the run before it.
 *
 * Each pass lays the newest pages over the morning's read of each target, plans again (`planOffseasonMoves` with Kyle's
 * stretch and AAA's clock; the restructure and the tenders stay the morning's), withdraws an untapped ask another bid
 * has passed, records each new ask on Kyle's to-do with its own Approve push, and pushes what else matters. At most
 * `maxPerDay` a day and `maxPerMonth` a month (about one Browserless unit each). Nothing is placed without his tap.
 */
import { LoginRequiredError, type FodsBrowser } from "@fa/connector-fods";
import type { Policy } from "@fa/autopilot";
import type { Db } from "@fa/db";
import { pacificDay } from "@fa/planner";
import { type BidMarketRead, type BidWatchConfig, type BidWatchSettings, bidWatchPush, overlayMarket, passDue } from "@fa/planner/mlb-bid-watch";
import { type OffseasonMovesPlan, nameKey, offseasonOver, planOffseasonMoves } from "@fa/planner/mlb-offseason-moves";
import { bidWatchConfig, bookEndGame, cancelSuperseded, latestWatch, pacificMonthStart, readBidMarket, saveWatch, tryWatch, watchContext, watchPasses } from "./baseball-bid-watch";
import { noteFodsSignIn } from "./fods-session";
import { type BaseballMovesDeps, DESK_MAX_AGE_MS, ledgerMoves, movesPlanRecent, movesPlanToday, movesRunToday, offseasonMovesConfig, recordOffseasonMoves, usableDeskRead } from "./baseball-moves";

export interface BidWatchPassDeps {
  now: Date;
  /** The slot this pass was started for ("12:30"). */
  slot?: string;
  /** The end-game booking's key (`<day> end <endsAt>`), for a booked pass. */
  end?: string;
  /** The read-only cloud browser, closed when the read is done. */
  openFods: () => FodsBrowser & { close(): Promise<void> };
  notify: BaseballMovesDeps["notify"];
  arm?: BaseballMovesDeps["arm"];
  book?: BaseballMovesDeps["book"];
  warn?: BaseballMovesDeps["warn"];
  plan?: OffseasonMovesPlan;
  autopilot?: Policy;
  watchConfig?: BidWatchConfig;
  read?: (path: string) => string;
  /** A pass by hand: past the slot, the caps and the live check (never past the morning's run). */
  force?: boolean;
}

export interface BidWatchPassResult {
  skipped?: string;
  key?: string;
  recorded: string[];
  pushed: number;
  superseded: number;
  live?: number;
  booked?: string;
  missed?: BidMarketRead["missed"];
}

const none = (skipped: string): BidWatchPassResult => ({ skipped, recorded: [], pushed: 0, superseded: 0 });

/** Whether the day's and the month's caps leave room for one more pass. */
export function capsLeft(passes: ReadonlyArray<{ key: string; at: Date }>, day: string, monthStart: Date, settings: Pick<BidWatchSettings, "passes">): string | undefined {
  if (passes.filter((p) => p.key.startsWith(day)).length >= settings.passes.maxPerDay) return `today's ${settings.passes.maxPerDay} passes are used`;
  if (passes.filter((p) => p.at >= monthStart).length >= settings.passes.maxPerMonth) return `this month's ${settings.passes.maxPerMonth} passes are used`;
  return undefined;
}

/**
 * The Hawks executor's pass starts a watch pass when a slot is due (`passDue`): after the morning's moves run, while the
 * last watch shows something live, inside the caps. `start` triggers the task with the key in the global scope.
 */
export async function startBidWatchIfDue(db: Db, now: Date, start: (key: string, slot: string) => Promise<unknown>, o: { plan?: () => OffseasonMovesPlan; config?: () => BidWatchConfig } = {}): Promise<string | undefined> {
  const day = pacificDay(now);
  if (offseasonOver((o.plan ?? offseasonMovesConfig)(), day)) return undefined;
  let config: BidWatchConfig;
  try {
    config = (o.config ?? bidWatchConfig)();
  } catch {
    return undefined;
  }
  if (!(await movesRunToday(db, now))) return undefined;
  const last = await latestWatch(db);
  const monthStart = pacificMonthStart(now);
  const due = passDue(now, day, config, { live: (last?.payload.live?.length ?? 0) > 0, morningDone: true, history: { passes: await watchPasses(db, monthStart) }, monthStart });
  if (!("slot" in due)) return undefined;
  const key = `baseball-bid-watch-${day} ${due.slot}`;
  await start(key, due.slot);
  return key;
}

/** One watch pass (see the module's header). */
export async function runBidWatchPass(db: Db, deps: BidWatchPassDeps): Promise<BidWatchPassResult> {
  const { now } = deps;
  const day = pacificDay(now);
  const plan = deps.plan ?? offseasonMovesConfig();
  if (offseasonOver(plan, day)) return none(`the offseason is over (the plan's activeUntil, ${plan.activeUntil})`);
  let config: BidWatchConfig;
  try {
    config = deps.watchConfig ?? bidWatchConfig(deps.read);
  } catch (e) {
    return none(`the watch's settings did not read: ${(e as Error).message.slice(0, 200)}`);
  }
  // A booked end-game pass stands on the newest plan inside the 30 hours (audit R-16: one before the day's morning run
  // skipped); a slot's pass needs this morning's.
  const morning = deps.end ? await movesPlanRecent(db, now) : await movesPlanToday(db, now);
  if (!morning) return none(deps.end ? `no moves plan of the last ${DESK_MAX_AGE_MS / 3_600_000} hours to stand on` : "the morning's moves run comes first");
  // The newest read with Gwinnett's roster and payroll inside the 30 hours, not merely the newest (audit R-02).
  const desk = await usableDeskRead(db, now, plan.season);
  if (!desk) return none(`no desk read of the last ${DESK_MAX_AGE_MS / 3_600_000} hours has Gwinnett's roster page`);

  // Which pass this is, and whether it is due.
  const monthStart = pacificMonthStart(now);
  const passes = await watchPasses(db, monthStart);
  const last = await latestWatch(db);
  const live = (last?.payload.live?.length ?? 0) > 0;
  let key: string;
  if (deps.end) {
    key = deps.end;
    if (passes.some((p) => p.key === key)) return none("this end-game pass ran");
    if (!deps.force) {
      if (!live) return none("no live auction on a target or with Gwinnett in it");
      const cap = capsLeft(passes, day, monthStart, config);
      if (cap) return none(cap);
    }
  } else {
    const due = passDue(now, day, config, { live, morningDone: true, history: { passes }, monthStart });
    if ("slot" in due) key = `${day} ${due.slot}`;
    else if (deps.force) key = `${day} ${deps.slot ?? "by hand"} ${now.toISOString().slice(11, 16)}`;
    else return none(due.skip);
  }

  // The read: the pending bids and the league's bid history, in one connection.
  const fods = deps.openFods();
  let read: BidMarketRead;
  try {
    read = await readBidMarket(fods, plan.fodsLeagueId, () => now);
  } catch (e) {
    if (e instanceof LoginRequiredError) {
      // The sign-in hold, as the executors' sends open it (audit Dec 27 2026, BUG-027): the morning's run had read FODS
      // already, so nothing else would say so; one push when the hold opens.
      const hold = await noteFodsSignIn(db, e, { waiting: "Gwinnett's bid watch pass", read: true }).catch(() => undefined);
      if (hold?.created) await deps.notify({ title: hold.title, body: hold.body, mode: "info" }).catch(() => undefined);
      return none("FODS asked for a sign-in, so the pass read nothing: the \"FODS needs a sign-in\" item on the to-do says what clears it, and the next pass reads again");
    }
    throw e;
  } finally {
    await fods.close();
  }

  const ledger = await ledgerMoves(db, now);
  // Signed elsewhere is out of play; one Kyle turned down is not (his Reject is "not at this price": audit U-07).
  const out = new Set([...morning.market.filter((m) => m.fantasyTeam && nameKey(m.fantasyTeam) !== nameKey(plan.team.name)).map((m) => nameKey(m.player))]);
  let context: Awaited<ReturnType<typeof watchContext>> = {};
  try {
    context = await watchContext(db, plan, config, deps.read);
  } catch (e) {
    deps.warn?.("bid watch: stored reads not read", { error: (e as Error).message });
  }
  const watch = tryWatch({ now, pass: key, config, plan, read, ...context, out }, deps.warn);
  if (!watch) return { ...none("the watch was not built (see the warning)"), key, missed: read.missed };
  if (!read.pending) {
    // Without the pending list nothing says which auctions are still open: no ask on a guess.
    await saveWatch(db, now, key, { ...watch, recorded: [], pushed: 0 });
    return { ...none("the pending bids did not read: nothing planned this pass"), key, live: watch.live.length, missed: read.missed };
  }

  // Plan again on the morning's read with the newest pages laid over it.
  const market = overlayMarket(morning.market, plan, watch.auctions, now);
  const team = desk.payload.myTeam;
  const counts = team.counts.Restructures;
  const outcome = planOffseasonMoves(plan, {
    now,
    ...(team.financials["Total Payroll"]?.[String(plan.season)] !== undefined ? { payroll: team.financials["Total Payroll"]![String(plan.season)]! } : {}),
    contracts: Object.fromEntries(team.players.map((p) => [nameKey(p.name), p.contract])),
    ...(counts?.max !== undefined ? { restructuresLeft: counts.max - counts.n } : {}),
    restructureRows: ledger.restructures,
    market,
    bids: ledger.bids,
    ...(Object.keys(watch.stretch).length ? { stretch: watch.stretch } : {}),
    ...(watch.closeAt ? { closeAt: watch.closeAt, lastCallHours: config.lastCallHours } : {}),
  });
  // The restructure and the tenders are the morning's.
  delete outcome.restructure;
  const superseded = await cancelSuperseded(db, outcome.supersede);
  const stuck = new Set(superseded.filter((x) => !x.cancelled).map((x) => nameKey(x.player)));
  if (stuck.size) outcome.bids = outcome.bids.filter((b) => !stuck.has(nameKey(b.player)));
  const replaced = superseded.filter((x) => x.cancelled);
  const { recorded, pushed: asked } = await recordOffseasonMoves(db, plan, outcome, { now, notify: deps.notify, ...(deps.arm ? { arm: deps.arm } : {}), ...(deps.warn ? { warn: deps.warn } : {}), ...(deps.autopilot ? { autopilot: deps.autopilot } : {}), replaced });
  let pushed = asked;

  // What else matters: the watch's own push, without the players a new ask covers.
  const askedPlayers = recorded.filter((x) => x.type === "fa_bid").map((x) => x.player);
  const p = bidWatchPush(watch, { asked: askedPlayers, superseded: replaced.filter((x) => !askedPlayers.some((a) => nameKey(a) === nameKey(x.player))) });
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
  await saveWatch(db, now, key, {
    ...watch,
    outcome: { bids: outcome.bids.map((b) => ({ player: b.player, years: b.years, aav: b.aav, points: b.points, kind: b.kind })), waiting: outcome.waiting.map((w) => ({ player: w.player, why: w.why })), supersede: superseded.map((x) => ({ player: x.player, why: x.why, cancelled: x.cancelled })) },
    recorded: recorded.map((x) => x.id),
    pushed: watchPushed,
  });
  const booked = await bookEndGame(now, watch, config, deps.book, deps.warn);
  return { key, recorded: recorded.map((x) => x.id), pushed, superseded: replaced.length, live: watch.live.length, ...(booked ? { booked } : {}), ...(read.missed.length ? { missed: read.missed } : {}) };
}
