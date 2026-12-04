/**
 * The same-day refresh (Kyle, Dec 3 2026, build B: "Button + auto on trades", "2 a day", "Only if it touches my
 * offers"). The league map, every roster, payroll and the ideas built on them are read once a night; a trade in the
 * day left them stale until then. A `league-refresh` read (`hawks-read`, the Hawks executor's slot, Browserless) reads
 * FODS's salaries and then sweeps the league again as at night, without ESPN's news (`runReadRequest`). Kyle starts one
 * from the site; the hourly Slack read starts one when the site's feed (#woj-bombs) posts a trade
 * (`planAutoRefresh`): at most `MAX_AUTO_REFRESHES` a Pacific day, never in the hour before Kyle's first tip-off (the
 * lineup run 30 minutes before it needs the same slot), never while the nightly salary read and sweep are due
 * (10:30 PM-midnight) and never while another refresh is asked for. Fantrax can show a trade later than the feed: a
 * trade whose sent players are still on the sending team's roster after its refresh (`reflectedOn`) gets one more
 * refresh at a later hourly read. A trade with a team Kyle has an open offer with (the Trades page's open offers list)
 * pushes once, after its first refresh, or at once when the day's refreshes are used up (`refreshPushes`); trades of
 * his own push nothing. The same read closes the open offers each new feed trade settles, once per trade (Kyle, Dec 3
 * 2026: "Offers close themselves", "Mine + others' trades", "Push if not my trade"; `planFeedCloses`): his trade's
 * partner Done, any other row naming a player who moved Dead, a push only when another team's trade did it; Reopen on
 * the site sticks. The state is one `hawks-refresh` snapshot, rewritten under an advisory lock. Reads the platforms only.
 */
import { type FeedClose, type LeagueTalk, type OfferRow, feedClosePush, feedCloses, offerSummary, offerTime, pacificDay, plainFeed } from "@fa/planner";
import { type Db, readRequests, recordOfferClose, snapshots } from "@fa/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { LEAGUE_TALK_KIND, offerCloses, talkRows } from "./hawks-slack";

export const REFRESH_KIND = "hawks-refresh";
/** Automatic refreshes a Pacific day at most (Kyle: "2 a day"); the site's button is not counted. */
export const MAX_AUTO_REFRESHES = 2;
/** Refreshes per trade at most: one, and one more when Fantrax did not show it yet. */
export const MAX_REFRESH_ATTEMPTS = 2;
/** No automatic refresh in this long before Kyle's first tip-off of the day (the pre-tip lineup run's slot). */
export const QUIET_BEFORE_TIP_MS = 60 * 60_000;
/** Trades are kept in the state this long after their post. */
export const REFRESH_KEEP_MS = 3 * 86_400_000;
/** The nightly salary read (`hawks-cap`, 10:40 PM, up to an hour late on the free plan) and its sweep: no refresh then. */
export const NIGHTLY_FROM_MINUTE = 22 * 60 + 30;

/**
 * - `seen`: in the feed before this build's first read (never refreshed, never pushed);
 * - `pending`: waiting for a refresh (new, or Fantrax did not show it at the first);
 * - `requested`: a refresh was asked for it;
 * - `capped`: the day's automatic refreshes were used up (the nightly sweep reads it);
 * - `covered`: a refresh or the nightly sweep read the league after it.
 */
export type RefreshStatus = "seen" | "pending" | "requested" | "capped" | "covered";

export interface RefreshTrade {
  postId: string;
  at: string;
  /** The feed line in plain words ("Golden State Warriors send X to Portland Trail Blazers for Y"). */
  line: string;
  teams: Array<{ teamId: string; name: string; sent: string[] }>;
  status: RefreshStatus;
  /** Refreshes that read the league after it (a button's, an automatic one's or the nightly sweep). */
  attempts: number;
  /** The first read after it: when, which, and whether Fantrax showed the trade (undefined: no player to check by). */
  covered?: { at: string; by: "refresh" | "nightly"; reflected?: boolean; notYet?: string[]; unchecked?: true };
  /** The last refresh's check, when it differs from the first. */
  last?: { at: string; reflected?: boolean; notYet?: string[] };
  /** When it was pushed (once): its refresh push, or the push for the offers it closed. */
  pushed?: string;
  /** When the open offers it settles were closed (once per trade, so a Reopen sticks), and which. */
  offers?: { at: string; closed: Array<{ key: string; teamName: string; how: "done" | "dead"; moved: string[] }> };
}

export interface RefreshState {
  /** The Pacific day `auto` counts. */
  day: string;
  auto: number;
  trades: RefreshTrade[];
  updatedAt: string;
}

/** The site's feed trades in a talk, one per post, oldest first (`TeamDeal` of type "trade", credited to both teams). */
export function feedTrades(talk: Pick<LeagueTalk, "teams">): Array<Pick<RefreshTrade, "postId" | "at" | "line" | "teams">> {
  const byPost = new Map<string, Pick<RefreshTrade, "postId" | "at" | "line" | "teams">>();
  for (const team of talk.teams) {
    for (const d of team.deals) {
      if (d.type !== "trade") continue;
      // The post's own words, without the feed's "Trade —" ("Golden State Warriors send X to Portland … for Y").
      const t = byPost.get(d.postId) ?? { postId: d.postId, at: d.at, line: plainFeed(d.text).replace(/^Trade\s*[—–-]+\s*/i, "").replace(/\.$/, ""), teams: [] };
      if (!t.teams.some((x) => x.teamId === team.teamId)) t.teams.push({ teamId: team.teamId, name: team.name, sent: d.sent ?? [] });
      byPost.set(d.postId, t);
    }
  }
  return [...byPost.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const minuteOfDay = (now: Date) => {
  const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now).split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** Kyle's first tip-off on the plan's day still to come or under way: the earliest tip-off on `now`'s Pacific day. */
export function firstTipToday(tipoffs: ReadonlyArray<string | undefined>, now: Date): Date | undefined {
  const day = pacificDay(now);
  const today = tipoffs.filter((t): t is string => !!t && !Number.isNaN(Date.parse(t))).map((t) => new Date(t)).filter((t) => pacificDay(t) === day);
  return today.length ? new Date(Math.min(...today.map((t) => t.getTime()))) : undefined;
}

export interface AutoRefreshInput {
  state?: RefreshState;
  talk: Pick<LeagueTalk, "teams">;
  now: Date;
  /** The newest league map's start (a refresh's or the nightly's `generatedAt`). */
  sweptAt?: Date;
  /** Kyle's first tip-off today (`firstTipToday` over the newest Hawks plan). */
  firstTip?: Date;
  /** A `league-refresh` already pending or running. */
  busy: boolean;
}

export interface AutoRefreshPlan {
  state: RefreshState;
  /** Ask for a refresh now. */
  request: boolean;
  /** Why not, or what is asked for. */
  reason: string;
}

/**
 * The hourly read's decision: the feed's new trades into the state (all `seen` on the first read; `covered` when a
 * sweep already started after the post), and one refresh for the trades waiting, unless the day's automatic refreshes
 * are used up (they are `capped`), Kyle's first tip-off is within the hour, the nightly read is due, or one is asked for.
 */
export function planAutoRefresh(input: AutoRefreshInput): AutoRefreshPlan {
  const { now } = input;
  const day = pacificDay(now);
  const seed = !input.state;
  const prev = input.state ?? { day, auto: 0, trades: [], updatedAt: now.toISOString() };
  const keepFrom = now.getTime() - REFRESH_KEEP_MS;
  const trades = prev.trades.filter((t) => Date.parse(t.at) >= keepFrom).map((t) => ({ ...t }));
  const known = new Set(trades.map((t) => t.postId));
  const swept = input.sweptAt?.getTime();
  for (const t of feedTrades(input.talk)) {
    if (known.has(t.postId) || Date.parse(t.at) < keepFrom) continue;
    if (seed) trades.push({ ...t, status: "seen", attempts: 0 });
    else if (swept !== undefined && swept > Date.parse(t.at)) trades.push({ ...t, status: "covered", attempts: 0, covered: { at: input.sweptAt!.toISOString(), by: "nightly", unchecked: true } });
    else trades.push({ ...t, status: "pending", attempts: 0 });
  }
  const state: RefreshState = { day, auto: prev.day === day ? prev.auto : 0, trades, updatedAt: now.toISOString() };
  const due = trades.filter((t) => t.status === "pending");
  if (!due.length) return { state, request: false, reason: seed ? `first read: ${trades.length} trade(s) in the feed marked seen` : "no trade waiting" };
  const names = due.map((t) => t.line || t.postId).join("; ");
  if (input.busy) return { state, request: false, reason: `a refresh is already asked for (waiting: ${names})` };
  if (minuteOfDay(now) >= NIGHTLY_FROM_MINUTE) return { state, request: false, reason: `the nightly salary read and sweep are due (waiting: ${names})` };
  if (input.firstTip && now.getTime() >= input.firstTip.getTime() - QUIET_BEFORE_TIP_MS && now.getTime() < input.firstTip.getTime()) {
    return { state, request: false, reason: `within the hour before the first tip-off, ${offerTime(input.firstTip.toISOString())} (waiting: ${names})` };
  }
  if (state.auto >= MAX_AUTO_REFRESHES) {
    for (const t of due) if (t.attempts === 0) t.status = "capped";
    // A second try for Fantrax's lag stays pending: tomorrow's count, or the nightly sweep, covers it.
    return { state, request: false, reason: `${state.auto} automatic refreshes today already: the nightly sweep reads ${names}` };
  }
  for (const t of due) t.status = "requested";
  state.auto += 1;
  return { state, request: true, reason: `refresh ${state.auto} of ${MAX_AUTO_REFRESHES} today for ${names}` };
}

/** Lower case, letters only, suffixes and initials' dots gone ("Kelly Oubre Jr." and "Kelly Oubre" are one). */
const nameKey = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, "")
    .replace(/\b(?:jr|sr|ii|iii|iv)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();

export interface RosterView {
  players: ReadonlyArray<{ name: string }>;
}

/**
 * Whether Fantrax shows the trade: false when a player a team sent is still on its roster (named in `notYet`), true when
 * none is and at least one is on the other team's, undefined when there is nothing to check by (picks only, or the names
 * on neither roster: never guessed).
 */
export function reflectedOn(trade: Pick<RefreshTrade, "teams">, rosters: Readonly<Record<string, RosterView | undefined>>): { reflected?: boolean; notYet: string[] } {
  const keys = (teamId: string) => new Set((rosters[teamId]?.players ?? []).map((p) => nameKey(p.name)));
  const notYet: string[] = [];
  let moved = 0;
  for (const side of trade.teams) {
    const mine = keys(side.teamId);
    const others = trade.teams.filter((t) => t.teamId !== side.teamId).map((t) => keys(t.teamId));
    for (const name of side.sent) {
      const k = nameKey(name);
      if (mine.has(k)) notYet.push(name);
      else if (others.some((o) => o.has(k))) moved++;
    }
  }
  if (notYet.length) return { reflected: false, notYet };
  return moved ? { reflected: true, notYet } : { notYet };
}

/**
 * A league read finished (a refresh, by "refresh", or the nightly sweep): every trade waiting that was posted before it
 * started is read on the new rosters. A refresh's trade that Fantrax does not show yet waits for one more
 * (`MAX_REFRESH_ATTEMPTS`); the nightly sweep closes everything it covers.
 */
export function afterSweep(state: RefreshState, input: { sweptAt: Date; by: "refresh" | "nightly"; rosters: Readonly<Record<string, RosterView | undefined>> }): RefreshState {
  const swept = input.sweptAt.getTime();
  const at = input.sweptAt.toISOString();
  const trades = state.trades.map((t) => {
    if (!["pending", "requested", "capped"].includes(t.status) || Date.parse(t.at) >= swept) return t;
    const check = reflectedOn(t, input.rosters);
    const attempts = t.attempts + 1;
    const seen = { at, ...(check.reflected !== undefined ? { reflected: check.reflected } : {}), ...(check.notYet.length ? { notYet: check.notYet } : {}) };
    const again = input.by === "refresh" && check.reflected === false && attempts < MAX_REFRESH_ATTEMPTS;
    return { ...t, attempts, status: again ? ("pending" as const) : ("covered" as const), ...(t.covered ? { last: seen } : { covered: { ...seen, by: input.by } }) };
  });
  return { ...state, trades };
}

export interface RefreshPush {
  postId: string;
  title: string;
  body: string;
  path: string;
}

/**
 * The pushes due (Kyle: "Only if it touches my offers"): a trade not pushed yet, once a read covered it (or the day's
 * refreshes ran out), with a team Kyle has an open offer with; never his own trade. Marks them pushed in the returned
 * state; the caller saves it only once a push went out.
 */
export function refreshPushes(state: RefreshState, input: { rows: readonly OfferRow[]; myTeamId?: string; now: Date; league?: string }): { state: RefreshState; pushes: RefreshPush[] } {
  const open = input.rows.filter((r) => r.status === "open");
  const pushes: RefreshPush[] = [];
  const trades = state.trades.map((t) => {
    if (t.pushed || t.status === "seen" || !(t.covered || t.status === "capped")) return t;
    if (input.myTeamId && t.teams.some((x) => x.teamId === input.myTeamId)) return t;
    const touched = open.filter((r) => t.teams.some((x) => x.teamId === r.thread.teamId));
    if (!touched.length) return t;
    const lines = [`${t.line || "A trade in the feed"} (${offerTime(t.at)}).`];
    for (const r of touched) {
      const offer = r.offer ? `${r.by === "me" ? "you offered" : "they offered"} ${offerSummary(r.offer)}` : "the newest offer is no longer in the talk";
      lines.push(`Your open offer with ${r.thread.teamName}: ${offer} (${offerTime(r.thread.offers[r.thread.offers.length - 1]!.at)}; ${r.move === "me" ? "your move" : "their move"}).`);
    }
    lines.push(coverLine(t));
    pushes.push({ postId: t.postId, title: `Trade by ${touched.map((r) => r.thread.teamName).join(" and ")}: your open offer`, body: lines.join("\n"), path: `/l/${input.league ?? "hawks"}/trades#offers` });
    return { ...t, pushed: input.now.toISOString() };
  });
  return { state: { ...state, trades }, pushes };
}

/** The actor of a close the hourly read makes. */
export const FEED_CLOSE_ACTOR = "auto:feed-trade";

/**
 * The open offers the state's trades settle, each trade once (`offers` marks it, so Kyle's Reopen is not undone at the
 * next read): Done or Dead per `feedCloses`, the push for another team's trade that closed one (none for Kyle's own, none
 * for a trade in the feed before build B's first read), and the rows as they stand after. The caller records the closes
 * (`recordOfferClose`) and unmarks a trade whose closes could not be recorded.
 */
export function planFeedCloses(state: RefreshState, input: { rows: readonly OfferRow[]; myTeamId: string; now: Date; league?: string }): { state: RefreshState; closes: FeedClose[]; pushes: RefreshPush[]; rows: OfferRow[] } {
  const fresh = state.trades.filter((t) => !t.offers);
  if (!fresh.length) return { state, closes: [], pushes: [], rows: [...input.rows] };
  const closes = feedCloses({ rows: input.rows, trades: fresh, myTeamId: input.myTeamId });
  const at = input.now.toISOString();
  const byKey = new Map(closes.map((c) => [c.key, c]));
  const rows = input.rows.map((r) => {
    const c = byKey.get(r.thread.key);
    return c ? { ...r, status: c.how, closed: { key: c.key, offerId: c.offerId, teamId: c.teamId, teamName: c.teamName, how: c.how, at, by: FEED_CLOSE_ACTOR, note: c.note } } : r;
  });
  const pushes: RefreshPush[] = [];
  const trades = state.trades.map((t) => {
    if (t.offers) return t;
    const mine = closes.filter((c) => c.postId === t.postId);
    const next: RefreshTrade = { ...t, offers: { at, closed: mine.map((c) => ({ key: c.key, teamName: c.teamName, how: c.how, moved: c.moved })) } };
    // The rows after every close: the push's "still open" lines leave out a row an earlier trade closed.
    const p = t.status === "seen" || t.pushed ? undefined : feedClosePush(t, mine, rows, input.league ? { league: input.league } : {});
    if (p) {
      pushes.push({ postId: p.postId, title: p.title, body: p.body, path: p.path });
      next.pushed = at;
    }
    return next;
  });
  return { state: { ...state, trades }, closes, pushes, rows };
}

function coverLine(t: RefreshTrade): string {
  if (!t.covered) return "Not refreshed: the day's two automatic refreshes are used; tonight's sweep reads it (or Refresh on the Trades page).";
  const when = offerTime(t.covered.at);
  const which = t.covered.by === "nightly" ? "The league sweep" : "A refresh";
  if (t.covered.reflected === false) return `${which} at ${when} read Fantrax before it showed the trade (${t.covered.notYet?.join(", ")} still with the old team): ${t.status === "pending" ? "one more refresh at a later hourly read" : "tonight's sweep reads it again"}.`;
  return `${which} at ${when} read the rosters and payrolls after it: the Trades page, its buyers and the ideas use them${t.covered.unchecked || t.covered.reflected !== undefined ? "" : " (no player to check on Fantrax)"}.`;
}

/** The state, newest. */
export async function loadRefreshState(db: Db, league = "hawks"): Promise<RefreshState | undefined> {
  const [row] = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, league), eq(snapshots.kind, REFRESH_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row?.payload as RefreshState | undefined;
}

/**
 * Read, change and save the state in one transaction under an advisory lock (the hourly read and a refresh's end can
 * meet). `change` is pure (no other database call, no push: the lock's connection is the transaction's); it returns
 * the new state, or none to save nothing, and its result rides back.
 */
export async function withRefreshState<T>(db: Db, now: Date, change: (state: RefreshState | undefined) => { state?: RefreshState; result: T }, league = "hawks"): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${REFRESH_KIND}|${league}`}, 0))`);
    const [row] = await tx.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, league), eq(snapshots.kind, REFRESH_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1);
    const prev = row?.payload as RefreshState | undefined;
    const out = change(prev);
    // Unchanged (the hourly read with nothing new): no row; the snapshot is a log of changes only.
    const same = (a: RefreshState | undefined, b: RefreshState) => !!a && JSON.stringify({ ...a, updatedAt: "" }) === JSON.stringify({ ...b, updatedAt: "" });
    if (out.state && !same(prev, out.state)) {
      const payload = out.state as unknown as Record<string, unknown>;
      await tx.insert(snapshots).values({ id: randomUUID(), leagueId: league, source: "planner:hawks", kind: REFRESH_KIND, periodKey: pacificDay(now), fetchedAt: now, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex"), payload });
    }
    return out.result;
  });
}

// ---- In the worker: the hourly read's start, a read's end, a failed refresh ----

/** A refresh failed (Browserless, Fantrax, a timeout): its trades wait again, for a later hourly read or tonight's sweep. */
export function refreshFailedState(state: RefreshState, now: Date): RefreshState {
  return { ...state, updatedAt: now.toISOString(), trades: state.trades.map((t) => (t.status === "requested" ? { ...t, status: "pending" as const } : t)) };
}

export async function refreshFailed(db: Db, now: Date): Promise<void> {
  await withRefreshState(db, now, (s) => ({ ...(s ? { state: refreshFailedState(s, now) } : {}), result: undefined }));
}

/** The open offers list's rows from the newest talk and Kyle's Done / Dead. */
export async function openOfferRows(db: Db, now: Date, talk?: LeagueTalk): Promise<OfferRow[]> {
  const t = talk ?? ((await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, LEAGUE_TALK_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1))[0]?.payload as LeagueTalk | undefined);
  return t ? talkRows(t, await offerCloses(db), now) : [];
}

/**
 * Send the pushes the state already marks as sent; one that throws (no channel took it) is unmarked again, for the next
 * read. Outside the lock.
 */
async function sendPushes(db: Db, now: Date, pushes: readonly RefreshPush[], notify: ((p: RefreshPush) => Promise<void>) | undefined): Promise<string[]> {
  const sent: string[] = [];
  const failed = new Set<string>();
  for (const p of pushes) {
    try {
      if (!notify) throw new Error("no notifier");
      await notify(p);
      sent.push(p.postId);
    } catch {
      failed.add(p.postId);
    }
  }
  if (failed.size) {
    await withRefreshState(db, now, (s) => ({ ...(s ? { state: { ...s, trades: s.trades.map((t) => (failed.has(t.postId) ? (({ pushed: _p, ...rest }) => rest)(t) : t)) } } : {}), result: undefined }));
  }
  return sent;
}

/**
 * A league read finished (`by`: a refresh, Kyle's or automatic, or the nightly sweep): the trades it covers, their
 * Fantrax check, and the pushes for those with a team Kyle has an open offer with. Never throws: a refresh that read
 * the league stands without its bookkeeping.
 */
export async function finishSweep(db: Db, input: { now: Date; sweptAt: Date; by: "refresh" | "nightly"; rosters: Readonly<Record<string, RosterView | undefined>>; myTeamId?: string; notify?: (p: RefreshPush) => Promise<void> }): Promise<string> {
  try {
    const rows = await openOfferRows(db, input.now);
    const out = await withRefreshState(db, input.now, (s) => {
      if (!s) return { result: { text: "no trade watched yet (the hourly Slack read starts the list)", pushes: [] as RefreshPush[] } };
      const swept = afterSweep(s, input);
      const p = refreshPushes(swept, { rows, ...(input.myTeamId ? { myTeamId: input.myTeamId } : {}), now: input.now });
      const covered = p.state.trades.filter((t, i) => t.attempts !== s.trades[i]?.attempts);
      const again = covered.filter((t) => t.status === "pending").length;
      const text = covered.length
        ? `trades read: ${covered.map((t) => { const r = (t.last ?? t.covered)?.reflected; return `${t.line || t.postId} (${r === false ? "Fantrax did not show it yet" : r ? "on Fantrax" : "no player to check"})`; }).join("; ")}${again ? `; ${again} to read again` : ""}`
        : "no trade waiting";
      return { state: { ...p.state, updatedAt: input.now.toISOString() }, result: { text, pushes: p.pushes } };
    });
    const sent = await sendPushes(db, input.now, out.pushes, input.notify);
    return `${out.text}${sent.length ? `; ${sent.length} pushed` : ""}`;
  } catch (e) {
    return `trade bookkeeping failed: ${(e as Error).message}`;
  }
}

export interface AutoRefreshDeps {
  now: Date;
  talk: LeagueTalk;
  notify?: (p: RefreshPush) => Promise<void>;
  /** Ask for the read (`requestRead`, kind league-refresh); its id. */
  request: () => Promise<{ id: string; created: boolean }>;
}

/**
 * The hourly Slack read's step (after the talk is saved): the feed's new trades, and a refresh asked for when one is due
 * (`planAutoRefresh`); the pushes of trades the day's refreshes could not cover. Returns the request to start, if any;
 * when asking for it fails, its trades wait again.
 */
export async function autoRefresh(db: Db, deps: AutoRefreshDeps): Promise<{ requestId?: string; note: string }> {
  const { now } = deps;
  const [swept] = await db.select({ at: snapshots.fetchedAt, myTeamId: sql<string | null>`${snapshots.payload}->>'myTeamId'` }).from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, "hawks-league"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const [plan] = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, "hawks"), eq(snapshots.kind, "hawks-plan"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const p = plan?.payload as { starters?: Array<{ tipoff?: string }>; bench?: Array<{ tipoff?: string }> } | undefined;
  const firstTip = firstTipToday([...(p?.starters ?? []), ...(p?.bench ?? [])].map((x) => x.tipoff), now);
  const busy = (await db.select({ id: readRequests.id }).from(readRequests).where(and(eq(readRequests.leagueId, "hawks"), eq(readRequests.kind, "league-refresh"), inArray(readRequests.status, ["pending", "running"]))).limit(1)).length > 0;
  const rows = talkRows(deps.talk, await offerCloses(db), now);
  const myTeamId = swept?.myTeamId ?? undefined;
  const planned = await withRefreshState(db, now, (s) => {
    const a = planAutoRefresh({ ...(s ? { state: s } : {}), talk: deps.talk, now, ...(swept ? { sweptAt: swept.at } : {}), ...(firstTip ? { firstTip } : {}), busy });
    // The offers the new trades settle first: a row they close is no longer open for the refresh push.
    const f = myTeamId ? planFeedCloses(a.state, { rows, myTeamId, now }) : { state: a.state, closes: [] as FeedClose[], pushes: [] as RefreshPush[], rows };
    const pushed = refreshPushes(f.state, { rows: f.rows, ...(myTeamId ? { myTeamId } : {}), now });
    return { state: pushed.state, result: { request: a.request, reason: a.reason, closes: f.closes, pushes: [...f.pushes, ...pushed.pushes] } };
  });
  let note = planned.reason;
  const closed = await recordFeedCloses(db, now, planned.closes);
  if (closed.text) note += `; ${closed.text}`;
  const pushes = planned.pushes.filter((p) => !closed.failed.has(p.postId));
  let requestId: string | undefined;
  if (planned.request) {
    try {
      const r = await deps.request();
      requestId = r.id;
      if (!r.created) note += " (joined the refresh already asked for)";
    } catch (e) {
      await refreshFailed(db, now);
      note += `; not asked: ${(e as Error).message}`;
    }
  }
  const sent = await sendPushes(db, now, pushes, deps.notify);
  if (sent.length) note += `; ${sent.length} pushed`;
  return { ...(requestId ? { requestId } : {}), note };
}

/** A trade's closes undone in the state: `offers` gone, and its push if the closes made it (a refresh push stays). */
function unmarkCloses(t: RefreshTrade): RefreshTrade {
  const { offers, pushed, ...rest } = t;
  return pushed && pushed !== offers?.at ? { ...rest, pushed } : rest;
}

/**
 * Record the closes the feed's trades made (actor `auto:feed-trade`, the trade in the note). A trade whose closes could
 * not all be recorded is unmarked (`offers` and its push), so the next hourly read tries again; its push is not sent.
 */
async function recordFeedCloses(db: Db, now: Date, closes: readonly FeedClose[]): Promise<{ text: string; failed: Set<string> }> {
  const failed = new Set<string>();
  const made: string[] = [];
  for (const c of closes) {
    try {
      const note = c.note.length > 400 ? `${c.note.slice(0, 399)}…` : c.note;
      const r = await recordOfferClose(db, "hawks", { key: c.key, offerId: c.offerId, teamId: c.teamId, teamName: c.teamName, how: c.how, note }, FEED_CLOSE_ACTOR, now);
      if (r.changed) made.push(`${c.teamName} ${c.how === "done" ? "Done" : "Dead"}`);
    } catch {
      failed.add(c.postId);
    }
  }
  if (failed.size) {
    await withRefreshState(db, now, (s) => ({ ...(s ? { state: { ...s, trades: s.trades.map((t) => (failed.has(t.postId) ? unmarkCloses(t) : t)) } } : {}), result: undefined }));
  }
  const text = [made.length ? `offers closed by the feed: ${made.join(", ")}` : "", failed.size ? `${failed.size} trade(s) to close again next read` : ""].filter(Boolean).join("; ");
  return { text, failed };
}
