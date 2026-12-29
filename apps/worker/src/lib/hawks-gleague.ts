/**
 * The Hawks' G-League roster, run by the system (Kyle, Dec 6 2026: "i dont want you to call anybody up i just want you
 * to pick up players and have a roaster", "so lets build it out where you can do it", "so lets set it up where you run
 * this"; docs/GLEAGUE.md). Three parts, each small:
 *
 * - `readGleagueFa` (nightly, `hawks-cap`, about 1 Browserless unit): FODS's G-League free-agency page (budget, live
 *   auctions) and a search for each of the best few targets (in the pool or not, his FODS uuid, his games), saved as
 *   `fods-gleague-fa`. Reads only.
 * - `planGleagueRun` (hourly after the Slack read, and after the nightly read; no browser): the bot's posts in
 *   #gleaguebidding and #rostertransactions (already stored by the Slack read), FODS's page, My Team's G-League unit,
 *   the free-agent lists and Kyle's rules (`front-office.json` `gLeague`) through `@fa/planner` `planGleague`. Each bid
 *   or two-way switch it wants is a ledger row (`gleague_bid`, `two_way`) waiting for Kyle's Approve on the to-do (or,
 *   at `auto`, submitted), with one push. A Hawks auction that ends (won or lost) is one push, once.
 * - `executeGleagueSubmitted` (the Hawks executor, every 15 minutes and at once on Approve): each approved row through
 *   `@fa/connector-fods` `placeGleagueBid` / `switchToTwoWay` in a Browserless browser opened for those two writes only
 *   (never from Trigger.dev itself, hard rule 7), read before and confirmed from a re-read (hard rule 3). Never retried
 *   blindly: a failed row stays failed. A raise FODS refused because another team bid again first (nothing posted) is
 *   planned again from the price FODS showed; any other failure keeps its player out of the plan for three days.
 *
 * Never a call-up, never a commissioner control (the write gate refuses both).
 */
import { autopilotPolicy } from "./autopilot";
import { type FodsSignInNotice, noteFodsSignIn } from "./fods-session";
import { LEFT_FOR_NEXT_PASS } from "./pass-budget";
import { type FodsBrowser, type GleagueFaPage, HAWKS_TEAM_ID, LoginRequiredError, findRow, gleagueFaUrl, isFodsId, isSignInPage, parseGleagueFaPage, placeGleagueBid, switchToTwoWay, waiveGleaguePlayer } from "@fa/connector-fods";
import { type Limits, gleagueBidLimits } from "@fa/autopilot";
import { executionPolicy, isKyleActor, isProtectedPlayer, mayRunSubmitted } from "@fa/core";
import { type Action, type Db, type FirstStep, actions, histories, isPaused, openExceptions, raiseException, recordDecision, recordIntent, reportWriteAfterEnd, settingsInForce, snapshots, transition } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { nbaSeasonOfDay } from "@fa/models";
import {
  DEFAULT_GLEAGUE_POLICY,
  type FeedMessage,
  type GleagueCandidate,
  type GleaguePlan,
  type GleaguePolicy,
  type GleagueRoster,
  HAWKS_FRANCHISE,
  bidCap,
  gleagueBoard,
  gleagueFeed,
  gleaguePlanPush,
  nameKey,
  neverDropped,
  pacificDay,
  planGleague,
  targetRefusal,
  withFodsAuctions,
} from "@fa/planner";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { autoFirstStep, startAuto } from "./auto";
import { frontOfficeConfig } from "./hawks-contracts";
import type { FreeAgentsSnapshot } from "./hawks-free-agents";
import { pacificTime } from "./hawks-opponent";
import { FODS_PAGE_KIND, fodsLogin, scrubCapturedPage } from "./hawks-reads";
import { storedMessages } from "./hawks-slack";

export const HAWKS = "hawks";
export const GLEAGUE_READ_KIND = "fods-gleague-fa";
export const GLEAGUE_PLAN_KIND = "hawks-gleague-plan";
export const GLEAGUE_PUSHED_KIND = "hawks-gleague-pushed";
export const GLEAGUE_ACTOR = "planner:gleague";
export const GLEAGUE_EXECUTOR = "executor:fods-gleague";
/** The G-League rows: bids, two-way switches and drops (Kyle, Dec 7 2026; lib/hawks-gleague-drops.ts). */
export const GLEAGUE_TYPES = ["gleague_bid", "two_way", "gleague_drop"] as const;
/** The feed read back this far (an auction is a day; a signing post can come a day after). */
export const FEED_DAYS = 21;
/** Targets searched on FODS's page each night (one connection; each search is one page load). */
export const SEARCHES = 8;
/** The two-way switch's last day: the commissioner's Jan 1, a day early (his time zone is not known; docs/GLEAGUE.md). */
export function twoWayDeadline(season: number): string {
  return `${season - 1}-12-31`;
}
/** A row that failed or that Kyle turned down keeps its player out of the plan this long. */
const FAILED_QUIET_MS = 3 * 86_400_000;
const REJECTED_QUIET_MS = 14 * 86_400_000;

export interface GleagueFaSnapshot {
  readAt: string;
  page: Pick<GleagueFaPage, "periodOpen" | "budget" | "live">;
  /** Each target searched: on the page or not, with what FODS showed. */
  searched: Record<string, { found: boolean; id?: string; gp?: number; nbaTeam?: string; high?: number; leader?: string }>;
}

/** Kyle's G-League rules could not be read (front-office.json `gLeague`): nothing is planned until they can. */
export class GleaguePolicyError extends Error {}

/** Every one of Kyle's G-League limits by name: the planner's type, whose every key is required (audit H-09). */
const POLICY_KEYS = Object.keys(DEFAULT_GLEAGUE_POLICY) as Array<keyof GleaguePolicy>;

/**
 * Kyle's rules (front-office.json `gLeague`). Every limit is his and written there: a key left out or misspelt stops
 * the plan with an error naming it (`GleaguePolicyError`, pushed once by `planGleagueRun`), never the planner's
 * built-in values (8 spots, 3 two-ways, $5,000, no swaps), which contradict his (audit H-09).
 */
export function gleaguePolicy(read: () => { gLeague?: Partial<GleaguePolicy> } = frontOfficeConfig): GleaguePolicy {
  const raw = (read().gLeague ?? {}) as Record<string, unknown>;
  const missing = POLICY_KEYS.filter((k) => raw[k] === undefined);
  if (missing.length) throw new GleaguePolicyError(`front-office.json gLeague is missing ${missing.join(", ")} (each limit is Kyle's and written there; none is filled in by the code)`);
  const p = Object.fromEntries(POLICY_KEYS.map((k) => [k, raw[k]])) as unknown as GleaguePolicy;
  for (const k of ["fillTo", "twoWays", "openingBid", "raiseStep", "maxBid", "mustHaveMaxBid", "seasonSpend", "seasonBudget", "youthWeight", "maxAge", "maxOpenBids", "minCompeteValue"] as const) {
    if (typeof p[k] !== "number" || !Number.isFinite(p[k]) || p[k] < 0) throw new GleaguePolicyError(`front-office.json gLeague.${k} must be a number >= 0`);
  }
  if (p.openingBid % 1_000 || p.raiseStep % 1_000 || p.maxBid % 1_000 || p.mustHaveMaxBid % 1_000) throw new GleaguePolicyError("front-office.json gLeague: bids are in $1,000 steps");
  if (!Array.isArray(p.mustHave) || p.mustHave.some((n) => typeof n !== "string")) throw new GleaguePolicyError("front-office.json gLeague.mustHave must be a list of names");
  if (!Array.isArray(p.exclude) || p.exclude.some((n) => typeof n !== "string")) throw new GleaguePolicyError("front-office.json gLeague.exclude must be a list of names");
  if (typeof p.autoRaise !== "boolean") throw new GleaguePolicyError("front-office.json gLeague.autoRaise must be true or false");
  if (typeof p.autoSwap !== "boolean") throw new GleaguePolicyError("front-office.json gLeague.autoSwap must be true or false");
  if (typeof p.swapMargin !== "number" || !Number.isFinite(p.swapMargin) || p.swapMargin < 0) throw new GleaguePolicyError("front-office.json gLeague.swapMargin must be a number >= 0");
  // A player Kyle named for a drop is never bid on again (Dec 7 2026; lib/hawks-gleague-drops.ts).
  const drops = ((read().gLeague as { drop?: Array<{ player?: unknown }> } | undefined)?.drop ?? []).map((d) => d.player).filter((n): n is string => typeof n === "string");
  return drops.length ? { ...p, exclude: [...p.exclude, ...drops] } : p;
}

async function latest<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

/** The free agents the lists valued, as G-League candidates (the stash list first: it carries the 2029-30 values). */
export function candidatesFrom(fa: FreeAgentsSnapshot | undefined, read: GleagueFaSnapshot | undefined): GleagueCandidate[] {
  if (!fa) return [];
  const seen = new Set<string>();
  const out: GleagueCandidate[] = [];
  for (const p of [...fa.lists.stash, ...fa.lists.helpNow]) {
    const key = nameKey(p.name);
    if (seen.has(key) || p.competeValue === undefined) continue;
    seen.add(key);
    const route = p.routes.find((r) => r.route === "g-league")?.text ?? "";
    const g = route.match(/(\d+) NBA games/);
    const s = read?.searched[key];
    out.push({
      name: p.name,
      competeValue: p.competeValue,
      perGame: p.perGame,
      ...(p.age !== undefined ? { age: p.age } : {}),
      ...(p.nbaTeam ? { nbaTeam: p.nbaTeam } : {}),
      ...(g ? { nbaGames: { games: Number(g[1]), complete: !/seasons read here/.test(route) } } : {}),
      ...(s ? { onFodsList: s.found, fodsSearchedAt: read!.readAt, ...(s.id ? { fodsId: s.id } : {}) } : {}),
    });
  }
  return out;
}

type MyTeamContract = { id: string; name: string; tags?: string[]; salary?: number | null; years?: Array<{ salary?: number | null }> };

/**
 * Whether My Team shows an NBA salary on the contract in any year: a rookie deal from the league's draft carries one
 * (Essengue $6.0M, Ngoy $2.0M), a G-League bid contract none (audit BUG-040, the Dec 28 2026 read). Undefined when the
 * read shows no contract years, which no drop takes as an answer.
 */
export function contractSalaried(c: Pick<MyTeamContract, "salary" | "years">): boolean | undefined {
  if (!Array.isArray(c.years)) return typeof c.salary === "number" && c.salary > 0 ? true : undefined;
  return (typeof c.salary === "number" && c.salary > 0) || c.years.some((y) => typeof y?.salary === "number" && y.salary > 0);
}

/** The autopilot's untouchable Hawks (`leagues/autopilot.json` limits): never dropped (audit BUG-040). */
export function hawksUntouchable(): string[] {
  return autopilotPolicy().leagues[HAWKS]?.limits.untouchable ?? [];
}
type MyTeamPayload = { page?: Record<string, unknown> & { units?: Array<{ unit: string; contracts?: MyTeamContract[] }> }; from?: string };
/** My Team's newest read as the G-League decisions use it (`gleagueMyTeam`). */
export interface GleagueMyTeam {
  payload: MyTeamPayload;
  fetchedAt: Date;
  /**
   * The cap table stood in for My Team's rows (`from: "cap-table"`, lib/hawks-reads.ts): each player's tags are the
   * newest real read's (`tagsFrom`), and `unknown` lists the G-League and two-way players no real read shows.
   */
  standIn?: { tagsFrom?: Date; unknown: string[] };
}

/**
 * My Team's newest read for every G-League decision that rests on a contract's tags (audit X-03). The cap table that
 * stands in when FODS serves My Team short tags a league-drafted rookie only "GL", as it does any G-League contract, so
 * on a stand-in each player's tags are taken from the newest real My Team read that lists him (a rookie deal does not
 * change), and a player no real read lists carries no tags at all: nothing that rests on "never a rookie" is done for
 * him (`rosterFrom` marks him `tagsKnown: false`; `dropBlocked` and the two-way check refuse him).
 */
export async function gleagueMyTeam(db: Db): Promise<GleagueMyTeam | undefined> {
  const read = await latest<MyTeamPayload>(db, "fods-my-team");
  if (!read || read.payload.from !== "cap-table") return read;
  const [real] = await db
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, "fods-my-team"), sql`(${snapshots.payload} ->> 'from') is null`))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const known = new Map<string, string[]>();
  for (const u of (real?.payload as MyTeamPayload | undefined)?.page?.units ?? []) {
    for (const c of u.contracts ?? []) {
      if (!Array.isArray(c.tags)) continue;
      known.set(`id:${c.id}`, c.tags);
      known.set(`name:${nameKey(c.name)}`, c.tags);
    }
  }
  const unknown: string[] = [];
  const units = (read.payload.page?.units ?? []).map((u) => ({
    ...u,
    contracts: (u.contracts ?? []).map((c) => {
      const tags = known.get(`id:${c.id}`) ?? known.get(`name:${nameKey(c.name)}`);
      if (tags) return { ...c, tags };
      if (u.unit === "g-league" || u.unit === "two-way") unknown.push(c.name);
      const { tags: _standIn, ...rest } = c;
      return rest;
    }),
  }));
  return { payload: { ...read.payload, page: { ...read.payload.page, units } }, fetchedAt: read.fetchedAt, standIn: { ...(real ? { tagsFrom: real.fetchedAt } : {}), unknown } };
}

/** The Hawks' G-League unit from My Team (and FODS's G-League page for the budget, when newer); `readAt`: when My Team was read. */
export function rosterFrom(myTeam: { page?: Record<string, unknown> } | undefined, read: GleagueFaSnapshot | undefined, readAt?: Date): GleagueRoster | undefined {
  const page = myTeam?.page as
    | { capacity?: Record<string, { used: number; max: number }>; gLeagueBudget?: number; units?: Array<{ unit: string; contracts?: MyTeamContract[] }> }
    | undefined;
  const cap = page?.capacity;
  if (!page || !cap?.["G-LEAGUE"] || !cap["TWO-WAY UNIT"]) return undefined;
  const players = (page.units ?? [])
    .filter((u) => u.unit === "g-league" || u.unit === "two-way")
    // No tag list is "not known" (a cap-table stand-in with no real read of him: `gleagueMyTeam`), never "no tags".
    .flatMap((u) =>
      (u.contracts ?? []).map((c) => {
        const salaried = contractSalaried(c);
        return { id: c.id, name: c.name, tags: Array.isArray(c.tags) ? c.tags : [], ...(Array.isArray(c.tags) ? {} : { tagsKnown: false as const }), ...(salaried !== undefined ? { salaried } : {}), unit: u.unit as "g-league" | "two-way" };
      }),
    );
  // What is left: FODS's "Available" plus what its leading bids hold ("Committed"), never more than its "Budget" (audit
  // D-25: if "Budget" is the season's allotment and does not fall after a win, it alone left the spent money at $0).
  const t = read?.page.budget;
  const budget = t ? Math.min(t.budget, t.available + t.committed) : page.gLeagueBudget;
  if (budget === undefined) return undefined;
  // The page's budget is as of the page's read, not My Team's (audit BUG-009).
  const budgetReadAt = t && read?.readAt ? { budgetReadAt: read.readAt } : {};
  return { ...(readAt ? { readAt: readAt.toISOString() } : {}), ...budgetReadAt, gLeague: cap["G-LEAGUE"], twoWay: cap["TWO-WAY UNIT"], budget, players };
}

/** The night's read of FODS's G-League page and the best targets' searches. Reads only. */
export async function readGleagueFa(db: Db, browser: FodsBrowser, deps: { now: Date; policy?: GleaguePolicy }): Promise<GleagueFaSnapshot> {
  const policy = deps.policy ?? gleaguePolicy();
  const get = async (url: string) => {
    const p = await browser.get(url);
    if (isSignInPage(p)) throw new LoginRequiredError(p.finalUrl);
    if (p.status >= 400) throw new Error(`FODS answered HTTP ${p.status} for its G-League page`);
    return parseGleagueFaPage(p.html);
  };
  const page = await get(gleagueFaUrl());
  const fa = (await latest<FreeAgentsSnapshot>(db, "hawks-free-agents"))?.payload;
  const targets = candidatesFrom(fa, undefined)
    .filter((c) => !targetRefusal({ ...c, onFodsList: true }, policy))
    .sort((a, b) => b.competeValue - a.competeValue)
    .slice(0, SEARCHES);
  const searched: GleagueFaSnapshot["searched"] = {};
  for (const t of targets) {
    const found = findRow(await get(gleagueFaUrl(t.name)), { name: t.name });
    searched[nameKey(t.name)] = found ? { found: true, id: found.row.id, ...(found.row.gp !== undefined ? { gp: found.row.gp } : {}), ...(found.row.nbaTeam ? { nbaTeam: found.row.nbaTeam } : {}), high: found.row.high, ...(found.row.leader ? { leader: found.row.leader } : {}) } : { found: false };
  }
  const snapshot: GleagueFaSnapshot = { readAt: deps.now.toISOString(), page: { periodOpen: page.periodOpen, ...(page.budget ? { budget: page.budget } : {}), live: page.live }, searched };
  await saveSnapshot(db, { leagueId: HAWKS, source: "fods", kind: GLEAGUE_READ_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload: snapshot });
  return snapshot;
}

type Row = Pick<Action, "id" | "type" | "status" | "payload" | "updatedAt" | "approvalExpiresAt">;
const playerOf = (r: Pick<Action, "payload">) => nameKey(String((r.payload as { player?: string }).player ?? ""));

/** The two-way switches still open (proposed, waiting on Kyle, approved): each holds a two-way slot. */
export async function openTwoWays(db: Db): Promise<Set<string>> {
  const rows = await db
    .select({ payload: actions.payload })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "two_way"), inArray(actions.status, ["proposed", "awaiting_approval", "alerted", "submitted"])));
  return new Set(rows.map(playerOf));
}

/**
 * Bids planned and not on FODS yet (proposed, waiting on Kyle, approved): name key to amount. The plan holds their spots.
 * With `now`, an ask whose Approve has run out holds nothing (audit B-02: ignored suggestions held spots and budget for
 * good); the executor's pass expires those rows.
 */
export async function waitingBids(db: Db, now?: Date): Promise<Map<string, number>> {
  const rows = await db
    .select({ payload: actions.payload, status: actions.status, approvalExpiresAt: actions.approvalExpiresAt })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "gleague_bid"), inArray(actions.status, ["proposed", "awaiting_approval", "alerted", "submitted"])));
  const out = new Map<string, number>();
  for (const r of rows) {
    if (now && (r.status === "proposed" || r.status === "awaiting_approval") && r.approvalExpiresAt && r.approvalExpiresAt < now) continue;
    const p = r.payload as { player?: string; amount?: number };
    if (p.player) out.set(nameKey(p.player), Math.max(out.get(nameKey(p.player)) ?? 0, Number(p.amount ?? 0)));
  }
  return out;
}

/**
 * The G-League drops in flight: a row open (proposed, waiting on Kyle, approved), or made after My Team's last read
 * (FODS's My Team still lists him until the next one, the bot's release post may not be stored yet). The plan takes
 * them off the unit, so a drop on its way never leads to a second one.
 */
export async function dropsInFlight(db: Db, myTeamReadAt: Date | undefined): Promise<Set<string>> {
  const rows = await db
    .select({ payload: actions.payload, status: actions.status, updatedAt: actions.updatedAt })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "gleague_drop"), inArray(actions.status, ["proposed", "awaiting_approval", "alerted", "submitted", "confirmed", "reported_done"])));
  return new Set(rows.filter((r) => !["confirmed", "reported_done"].includes(r.status) || !myTeamReadAt || r.updatedAt > myTeamReadAt).map(playerOf));
}

/**
 * G-League drops that failed in the last 14 days, the newest failure per player (name key to when; audit D-03): the plan
 * keeps the player among the signings it may let go, and drops or swaps nobody by itself while a failure is newer than
 * My Team's read.
 */
export async function dropFailures(db: Db, now: Date): Promise<Map<string, string>> {
  const rows = await db
    .select({ payload: actions.payload, updatedAt: actions.updatedAt })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "gleague_drop"), eq(actions.status, "failed"), gte(actions.updatedAt, new Date(now.getTime() - REJECTED_QUIET_MS))));
  const out = new Map<string, string>();
  for (const r of rows) {
    const k = playerOf(r);
    if (k && (!out.has(k) || out.get(k)! < r.updatedAt.toISOString())) out.set(k, r.updatedAt.toISOString());
  }
  return out;
}

/**
 * 2029-30 values from the last week's free-agent lists, newest first: a player the Hawks signed drops off the next list,
 * and his two-way switch is still ranked by his value.
 */
export async function knownValues(db: Db, now: Date): Promise<Map<string, { value: number; age?: number }>> {
  const rows = await db
    .select({ payload: snapshots.payload })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, "hawks-free-agents"), gte(snapshots.fetchedAt, new Date(now.getTime() - 7 * 86_400_000))))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(10);
  const out = new Map<string, { value: number; age?: number }>();
  for (const r of rows) {
    const fa = r.payload as FreeAgentsSnapshot;
    // Every valued free agent (`values`, since Dec 7 2026), then the two lists (older snapshots carry only those).
    for (const p of [...(fa.lists?.values ?? []), ...(fa.lists?.stash ?? []), ...(fa.lists?.helpNow ?? [])]) {
      const key = nameKey(p.name);
      if (p.competeValue !== undefined && !out.has(key)) out.set(key, { value: p.competeValue, ...(p.age !== undefined ? { age: p.age } : {}) });
    }
  }
  return out;
}

/** A row still `proposed` holds its player this long: a healthy run takes it out of `proposed` in the same transaction. */
export const PROPOSED_HOLD_MS = 3_600_000;

/** Players the plan leaves alone now: a row open, a recent failure, a recent refusal by Kyle. */
export async function pendingPlayers(db: Db, now: Date): Promise<Set<string>> {
  return new Set((await pendingDetail(db, now)).why.keys());
}

/** What a G-League row is, for the line that says why its player is left alone. */
function rowLabel(type: string): string {
  return type === "two_way" ? "a two-way switch for him" : type === "gleague_drop" ? "a drop of him" : "a bid on him";
}

/** A raise FODS refused because another team bid again first, nothing posted: the high bid it showed (audit D-04). */
function priceMovedOf(data: unknown): { high: number; leader?: string } | undefined {
  const m = (data as { priceMoved?: { high?: unknown; leader?: unknown } } | null)?.priceMoved;
  return m && typeof m.high === "number" ? { high: m.high, ...(typeof m.leader === "string" ? { leader: m.leader } : {}) } : undefined;
}

/**
 * The players the plan leaves alone now, each with why (`why`: name key to a line Kyle reads), and the high bids FODS
 * showed on raises it refused because the price moved (`seenHighs`, the last 26 hours). Such a raise holds nobody: the
 * next plan answers the price FODS showed, inside the cap, while the auction is open (audit D-04: a 3-day quiet outlived
 * the 24-hour auction and the player went for less than his cap). FODS's "already been won" and Kyle's Reject still do.
 */
export async function pendingDetail(db: Db, now: Date): Promise<{ why: Map<string, string>; seenHighs: Map<string, { amount: number; team?: string; at: string }> }> {
  const rows: Row[] = await db
    .select({ id: actions.id, type: actions.type, status: actions.status, payload: actions.payload, updatedAt: actions.updatedAt, approvalExpiresAt: actions.approvalExpiresAt })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), inArray(actions.type, [...GLEAGUE_TYPES]), gte(actions.updatedAt, new Date(now.getTime() - REJECTED_QUIET_MS))));
  const why = new Map<string, string>();
  const seenHighs = new Map<string, { amount: number; team?: string; at: string }>();
  // An open row says more than an ended one: it wins the line.
  const hold = (r: Row, line: string, open = false) => {
    const k = playerOf(r);
    if (open || !why.has(k)) why.set(k, line);
  };
  // The endings of the failed and cancelled rows in one query (audit H-05).
  const hist = await histories(db, rows.filter((r) => r.status === "failed" || r.status === "cancelled").map((r) => r.id));
  for (const r of rows) {
    const label = rowLabel(r.type);
    // An ask that lapsed (audit B-02: the sweep expires it) stays quiet from the lapse itself, whenever it was swept.
    const endedAt = r.status === "expired" && r.approvalExpiresAt && r.approvalExpiresAt < r.updatedAt ? r.approvalExpiresAt : r.updatedAt;
    const age = now.getTime() - endedAt.getTime();
    // A row left `proposed` (a run that died between recording it and its first step, before the two became one
    // transaction: audit R-01) holds its player for an hour, not for the 14 days this looks back (audit H-05): after
    // that the plan may bid again (recording the same bid that day places the stranded row itself).
    if (r.status === "proposed") {
      if (now.getTime() - r.updatedAt.getTime() < PROPOSED_HOLD_MS) hold(r, `${label} was just planned`, true);
    } else if (r.status === "awaiting_approval") hold(r, `${label} waits for Kyle's Approve`, true);
    else if (r.status === "alerted") hold(r, `${label} waits for Kyle to make it on FODS by hand`, true);
    else if (r.status === "submitted") hold(r, `${label} is approved and on its way to FODS`, true);
    else if (r.status === "failed" || r.status === "expired") {
      const ending = r.status === "failed" ? hist.get(r.id)?.at(-1) : undefined;
      // FODS's "already been won" (a released two-way stays won: Tobi Lawal, Dec 6 2026) is no passing refusal.
      if (/already been won/i.test(ending?.note ?? "")) hold(r, "FODS says he has already been won");
      else if (r.type === "gleague_bid" && r.status === "failed" && priceMovedOf(ending?.data)) {
        const moved = priceMovedOf(ending?.data)!;
        const at = ending!.at.toISOString();
        const k = playerOf(r);
        if (now.getTime() - ending!.at.getTime() < 26 * 3_600_000 && (!seenHighs.has(k) || seenHighs.get(k)!.at < at)) seenHighs.set(k, { amount: moved.high, ...(moved.leader ? { team: moved.leader } : {}), at });
      } else if (age < FAILED_QUIET_MS) hold(r, r.status === "failed" ? `${label} failed lately (${(ending?.note ?? "no reason recorded").slice(0, 120)})` : `the last ask (${label}) lapsed without a tap`);
    } else if (r.status === "cancelled") {
      const ending = hist.get(r.id)?.at(-1);
      if (isKyleActor(ending?.actor)) hold(r, `Kyle turned ${label} down`);
      else if (age < FAILED_QUIET_MS) hold(r, `${label} was cancelled lately`);
    }
  }
  return { why, seenHighs };
}

export interface GleagueRunDeps {
  now: Date;
  /** One push to Kyle. */
  notify: (p: { title: string; body: string; path?: string }) => Promise<void>;
  /** Start the executor now for rows the `auto` level submitted. */
  start?: (actionId: string) => Promise<unknown>;
  /** Store the Approve wake token for a row waiting on Kyle. */
  arm?: (actionId: string, expiresAt: Date) => Promise<unknown>;
  warn?: (message: string, data: Record<string, unknown>) => void;
  policy?: GleaguePolicy;
  /** For tests: front-office.json's contents, read for the policy when `policy` is left out. */
  frontOffice?: () => { gLeague?: Partial<GleaguePolicy> };
  /** The autopilot file's Hawks limits (`leagues/autopilot.json`), for tests; the file's when left out. */
  limits?: Limits;
  /** For tests: the feed's messages instead of the stored Slack reads. */
  messages?: FeedMessage[];
}

export interface GleagueRunResult {
  plan?: GleaguePlan;
  skipped?: string;
  recorded: string[];
  pushed: number;
}

/** A value as JSON with its keys in order and `undefined` left out, so a stored copy (jsonb reorders keys) compares equal to a fresh one. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => stable(x === undefined ? null : x)).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** Whether a stored G-League plan says what a fresh one does (its `generatedAt` aside). */
export function samePlan(stored: Record<string, unknown>, plan: object): boolean {
  const { generatedAt: _at, ...rest } = stored;
  return stable(rest) === stable(plan);
}

/** The hourly G-League plan: the bids and switches it wants on Kyle's to-do, one push; ended auctions pushed once. */
export async function planGleagueRun(db: Db, deps: GleagueRunDeps): Promise<GleagueRunResult> {
  const { now } = deps;
  let policy: GleaguePolicy;
  try {
    policy = deps.policy ?? gleaguePolicy(deps.frontOffice);
  } catch (e) {
    if (!(e instanceof GleaguePolicyError)) throw e;
    // Kyle's rules cannot be read: nothing is planned, and he is told once for each problem (audit H-09).
    const pushed = await noticePushes(db, deps, [{ id: `policy:${e.message}`, title: "Hawks G League: the plan is stopped", body: `${e.message}. Until it is fixed nothing is bid, raised, swapped or dropped, and no approved G-League row is sent.` }]);
    return { skipped: e.message, recorded: [], pushed };
  }
  const read = (await latest<GleagueFaSnapshot>(db, GLEAGUE_READ_KIND))?.payload;
  const myTeamRead = await gleagueMyTeam(db);
  const roster = rosterFrom(myTeamRead?.payload, read, myTeamRead?.fetchedAt);
  if (!roster) return { skipped: "FODS's My Team has no G-League unit on record yet", recorded: [], pushed: 0 };
  if (read && !read.page.periodOpen) return { skipped: "G-League free agency is closed on FODS", recorded: [], pushed: 0 };
  const messages = deps.messages ?? (await storedMessages(db, new Date(now.getTime() - FEED_DAYS * 86_400_000))).flatMap((s) => s.messages).map((m) => ({ id: m.id, at: m.at, text: m.text, ...(m.channelName ? { channelName: m.channelName } : {}) }));
  const feedBoard = gleagueBoard(gleagueFeed(messages), now);
  // FODS's live table is the word on the auctions it was read for; the feed carries what happened since (a bid or a
  // signing posted after the read wins: withFodsAuctions).
  const board = read && Date.parse(read.readAt) > now.getTime() - 26 * 3_600_000 ? withFodsAuctions(feedBoard, read.page.live, HAWKS_FRANCHISE, { readAt: read.readAt, now }) : feedBoard;
  // The plan's other inputs do not depend on one another: asked for together (audit H-05), not one after another.
  const [faRead, detail, pendingTwoWays, known, dropping, pendingBids, dropFailed] = await Promise.all([
    latest<FreeAgentsSnapshot>(db, "hawks-free-agents"),
    pendingDetail(db, now),
    openTwoWays(db),
    knownValues(db, now),
    dropsInFlight(db, myTeamRead?.fetchedAt),
    waitingBids(db, now),
    dropFailures(db, now),
  ]);
  const fa = faRead?.payload;
  const pending = new Set(detail.why.keys());
  const season = nbaSeasonOfDay(pacificDay(now));
  // My Team too old to plan the unit on (audit R-09; the drop check's two days): no new bid, swap, drop or switch.
  const myTeamStale = myTeamRead && now.getTime() - myTeamRead.fetchedAt.getTime() > MY_TEAM_MAX_AGE_MS ? `${pacificTime(myTeamRead.fetchedAt)}, over two days ago` : undefined;
  const plan = planGleague({
    roster,
    board,
    candidates: candidatesFrom(fa, read),
    policy,
    now,
    twoWayDeadline: twoWayDeadline(season),
    pending,
    pendingWhy: detail.why,
    seenHighs: detail.seenHighs,
    pendingTwoWays,
    knownValues: known,
    dropping,
    pendingBids,
    dropFailed,
    untouchable: hawksUntouchable(),
    ...(myTeamStale ? { myTeamStale } : {}),
  });
  // Saved when it differs from the last one (audit P-05): the hourly run used to store an identical plan every hour.
  const lastPlan = await latest<Record<string, unknown>>(db, GLEAGUE_PLAN_KIND);
  if (!lastPlan || !samePlan(lastPlan.payload, plan)) await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: GLEAGUE_PLAN_KIND, periodKey: plan.date, fetchedAt: now, payload: { ...plan, generatedAt: now.toISOString() } });

  const { settings } = await settingsInForce(db, HAWKS);
  const recorded: string[] = [];
  const newRows: string[] = [];
  const period = { season, date: plan.date };
  // The autopilot file's money limits on a bid (audit H-03: they were written down and checked nowhere). The planner
  // keeps Kyle's own rules (front-office.json); these are the backstop behind it: a bid past the season's budget is
  // not recorded, and one over the bid or month maximum never goes by itself, it waits for his Approve.
  const limits = deps.limits ?? autopilotPolicy().leagues[HAWKS]?.limits ?? {};
  const journal = async (outcome: "refuse" | "ask" | "act" | "log", subject: string, reasons: string[], facts: unknown, kind: "gleague_bid" | "two_way" | "gleague_drop" = "gleague_bid", tier = "approve", actionId?: string) => {
    try {
      await recordDecision(db, { leagueId: HAWKS, kind, subject, tier, outcome, reasons, facts, ...(actionId ? { actionId } : {}), source: "gleague-plan" });
    } catch (e) {
      deps.warn?.("autopilot journal write failed", { error: e instanceof Error ? e.message : String(e), kind });
    }
  };
  // Stop, a pause on the kind, or an open problem that holds the Hawks' moves holds an automatic raise or drop here,
  // before anything is recorded (audit X-10): one recorded while Stop was on stayed approved and went out after Resume
  // with no new plan and no tap. Nothing is recorded, the journal says "held", Kyle is told once, and the first run
  // after Resume plans again from FODS's page. A move that waits for his Approve is recorded as before.
  const blocking = await openExceptions(db, HAWKS);
  const notices: Array<{ id: string; title: string; body: string }> = [];
  // The bids that went to FODS by themselves this run (by name key): the push says so, not "to approve" (audit U-06).
  const wentAlone = new Set<string>();
  if (myTeamStale && myTeamRead) notices.push({ id: `stale:${myTeamRead.fetchedAt.toISOString()}`, title: "Hawks G League: no new bids until My Team is read", body: `FODS's My Team was last read ${myTeamStale}, so the plan makes no new bid, swap, drop or two-way switch on a roster that old; raises on bids you approved still answer their outbids. The nightly read tries again.` });
  const heldPlayers = new Set<string>();
  const subjectOf = (type: "gleague_bid" | "two_way" | "gleague_drop", payload: Record<string, unknown>) =>
    type === "gleague_bid" ? `Bid $${Number(payload.amount ?? 0).toLocaleString("en-US")} on ${String(payload.player)}` : type === "gleague_drop" ? `Drop ${String(payload.player)}` : `Two-way ${String(payload.player)}`;
  const record = async (type: "gleague_bid" | "two_way" | "gleague_drop", payloadIn: Record<string, unknown>, explanation: Record<string, unknown>, expiresAt: Date, autoRaise = false, held: string[] = []) => {
    const level = settings.automation?.[type];
    const policyNow = held.length && executionPolicy(level) === "auto" ? "after-approval" : executionPolicy(level);
    if (held.length) autoRaise = false;
    // Whether this row may go by itself under Approve, in the payload, which nothing can rewrite (audit Dec 22 H-03):
    // the executor reads it there. Bids and drops carry it either way; a two-way switch never goes alone.
    const payload = type === "two_way" ? payloadIn : { ...payloadIn, [GOES_ALONE]: type === "gleague_bid" ? explanation.autoRaise === true : explanation.autoSwap === true };
    // An outbid on a player the Hawks already bid on is answered by itself, inside the cap (Kyle's scope pick, Dec 6
    // 2026: "auto re-bids up to a per-player cap"), and a drop after a win past the cap goes by itself (Dec 7 2026:
    // "auto drop the worst player"), unless the level is off.
    const auto = policyNow === "auto" || (autoRaise && policyNow !== "never");
    const subject = subjectOf(type, payload);
    const player = String(payload.player ?? "a player");
    if (auto) {
      const holds = [...((await isPaused(db, HAWKS, type)) ? ["Stop is on (or these moves are paused)"] : []), ...(blocking.length ? [`an open problem holds the Hawks' moves (${blocking.map((e) => e.kind).join(", ")})`] : [])];
      if (holds.length) {
        heldPlayers.add(nameKey(player));
        await journal("log", subject, [...holds, "held: nothing recorded; planned again from a fresh read after Resume"], payload, type, "auto");
        const what = type === "gleague_bid" ? `the raise to $${Number(payload.amount ?? 0).toLocaleString("en-US")} on ${player} was not placed` : type === "gleague_drop" ? `the drop of ${player} was not made` : `the two-way switch for ${player} was not made`;
        notices.push({
          id: `held:${type}:${nameKey(player)}:${payload.amount ?? ""}`,
          title: type === "gleague_bid" ? `Hawks G League: the raise on ${player} was not placed` : type === "gleague_drop" ? `Hawks G League: the drop of ${player} was not made` : `Hawks G League: the two-way switch for ${player} was not made`,
          body: `${holds.join(", and ")}, so ${what}, and nothing waits to go after Resume: the first hourly run after it plans again from FODS's page${type === "gleague_bid" ? " (if his auction closes first, he is lost)" : ""}.`,
        });
        return;
      }
    }
    // The row and its first step are one transaction; a row an earlier run left `proposed` takes the step now (R-01).
    const firstStep: FirstStep = auto
      ? autoFirstStep(String(explanation.text ?? ""))
      : policyNow === "after-approval"
        ? { to: "awaiting_approval", actor: "notifier", note: "on Kyle's to-do: Approve to place it on FODS" }
        : { to: "alerted", actor: "notifier", note: `by hand (level ${level ?? "unset"}): make it on FODS, then Done` };
    const r = await recordIntent(db, { leagueId: HAWKS, period, type, payload, actor: GLEAGUE_ACTOR, explanation, approvalExpiresAt: expiresAt, firstStep });
    recorded.push(r.action.id);
    if (!r.placed) return;
    newRows.push(r.action.id);
    if (auto) {
      // The automatic ones are journaled when they go (audit X-10), like every other move the autopilot makes itself.
      const rule = policyNow === "auto" ? `the level for ${type} is auto` : type === "gleague_drop" ? "Kyle's rule: after a win past 10 the weakest bid signing goes by itself (front-office.json gLeague.autoSwap)" : "Kyle's rule: an outbid on a player he approved a bid on is answered by itself, inside the cap (front-office.json gLeague.autoRaise)";
      await journal("act", subject, [rule], payload, type, "auto", r.action.id);
      if (type === "gleague_bid") wentAlone.add(nameKey(player));
      await startAuto(r.action.id, { ...(deps.start ? { start: deps.start } : {}), ...(deps.warn ? { warn: deps.warn } : {}) });
    }
    else if (policyNow === "after-approval") await deps.arm?.(r.action.id, expiresAt);
  };
  for (const b of plan.bids) {
    // A raise must be placed before the auction it answers closes (15 minutes' margin); any bid within 20 hours.
    const closes = b.kind === "raise" ? board.auctions.find((a) => a.key === b.key && a.status === "open" && !a.superseded)?.closesAt : undefined;
    const expires = new Date(Math.min(now.getTime() + 20 * 3_600_000, closes ? Date.parse(closes) - 15 * 60_000 : Number.POSITIVE_INFINITY));
    // Dollars already gone or held, this player's own waiting bid aside (a raise replaces it).
    const spent = plan.money.spent;
    const held = spent + plan.money.leading + Math.max(0, (plan.money.waiting ?? 0) - (pendingBids.get(b.key) ?? 0));
    const check = gleagueBidLimits(limits, b.amount, { gleagueBudgetUsed: spent, gleagueMonthSpent: held });
    const subject = `Bid $${b.amount.toLocaleString("en-US")} on ${b.player}`;
    if (check.refuse) {
      deps.warn?.("G-League bid not recorded: the autopilot's limit refuses it", { player: b.player, amount: b.amount, why: check.refuse });
      await journal("refuse", subject, [check.refuse], { amount: b.amount, spent });
      continue;
    }
    const wouldGoAlone = executionPolicy(settings.automation?.gleague_bid) === "auto" || (b.kind === "raise" && policy.autoRaise && executionPolicy(settings.automation?.gleague_bid) !== "never");
    if (check.lifts.length && wouldGoAlone) await journal("ask", subject, check.lifts, { amount: b.amount, spent, held });
    const lifted = check.lifts.length > 0;
    await record("gleague_bid", { player: b.player, amount: b.amount, ...(b.fodsId ? { fodsId: b.fodsId } : {}) }, { kind: b.kind, autoRaise: b.kind === "raise" && policy.autoRaise && !lifted, ...(lifted ? { held: check.lifts } : {}), why: b.why, competeValue: b.competeValue, summary: `G League: bid $${b.amount.toLocaleString("en-US")} on ${b.player} (${b.why})`, text: `Bid $${b.amount.toLocaleString("en-US")} on ${b.player}: ${b.why}.`, todo: `Place it on FODS's G-League page yourself ($${b.amount.toLocaleString("en-US")}), then tap Done.` }, expires, b.kind === "raise" && policy.autoRaise, check.lifts);
  }
  for (const d of plan.drops ?? []) {
    // After a win past FODS's cap: the weakest bid signing goes by itself (policy.autoSwap; a day to be made).
    await record(
      "gleague_drop",
      { player: d.player, fodsId: d.fodsId },
      { source: "Kyle, Dec 7 2026: \"if you find better players and win the bid auto drop the worst player\" (never a rookie or a rookie deal)", via: "auto swap", autoSwap: true, why: d.why, summary: `G League: drop ${d.player} (the weakest signing, after a win)`, text: `Drop ${d.player}: ${d.why}.`, todo: `Waive ${d.player} on FODS yourself (My Team → Actions → Waive, no stretch), then tap Done.` },
      new Date(now.getTime() + 24 * 3_600_000),
      policy.autoSwap,
    );
  }
  for (const t of plan.twoWays) {
    await record("two_way", { player: t.player, fodsId: t.fodsId }, { why: t.why, summary: `G League: switch ${t.player} to a two-way contract`, text: `Two-way: ${t.player}: ${t.why}.`, todo: `Press + TWO-WAY on ${t.player}'s FODS page yourself, then tap Done.` }, new Date(`${twoWayDeadline(season)}T23:00:00-08:00`));
  }
  let pushed = 0;
  // A move held above is not on the to-do: the plan's push leaves it out (its own notice says why).
  const notHeld = <T extends { player: string }>(xs: T[]) => xs.filter((x) => !heldPlayers.has(nameKey(x.player)));
  const heldDrops = plan.drops ? notHeld(plan.drops) : undefined;
  const shown = newRows.length ? gleaguePlanPush({ ...plan, bids: notHeld(plan.bids), twoWays: notHeld(plan.twoWays), ...(heldDrops ? { drops: heldDrops.length ? heldDrops : undefined } : {}) }, { auto: wentAlone }) : undefined;
  if (shown) {
    try {
      await deps.notify({ ...shown, path: "/" });
      pushed++;
    } catch (e) {
      deps.warn?.("g-league: the plan push failed; the rows wait on the to-do", { error: (e as Error).message });
    }
  }
  pushed += await endedAuctionPushes(db, plan, deps);
  pushed += await noticePushes(db, deps, notices);
  return { plan, recorded, pushed };
}

/**
 * Pushed already: the same id, or the same player and ending with a first bid within two minutes of it (FODS's page
 * dates a round to the second, the bot's post to the millisecond: the Dec 7 2026 wins were pushed under the page's time).
 */
export function pushedBefore(done: ReadonlySet<string>, id: string): boolean {
  if (done.has(id)) return true;
  const parse = (x: string) => {
    const first = x.indexOf(":");
    const last = x.lastIndexOf(":");
    return first < 0 || last <= first ? undefined : { key: x.slice(0, first), at: Date.parse(x.slice(first + 1, last)), status: x.slice(last + 1) };
  };
  const me = parse(id);
  if (!me || Number.isNaN(me.at)) return false;
  for (const d of done) {
    const o = parse(d);
    if (o && o.key === me.key && o.status === me.status && Math.abs(o.at - me.at) <= 120_000) return true;
  }
  return false;
}

/** Where the plan's one-off notices are remembered once pushed (a stopped plan, a held move, a stale My Team). */
export const GLEAGUE_NOTICES_KIND = "hawks-gleague-notices";

/**
 * The plan's notices that are not a row or an auction (a plan stopped by Kyle's rules, an automatic move held by Stop,
 * My Team too old to plan on): each pushed once by its id, together in one push, remembered in one snapshot a run.
 */
export async function noticePushes(db: Db, deps: Pick<GleagueRunDeps, "now" | "notify" | "warn">, notices: Array<{ id: string; title: string; body: string }>): Promise<number> {
  if (!notices.length) return 0;
  const done = new Set((await latest<{ ids: string[] }>(db, GLEAGUE_NOTICES_KIND))?.payload.ids ?? []);
  const fresh = notices.filter((n) => !done.has(n.id));
  if (!fresh.length) return 0;
  const push = fresh.length === 1 ? { title: fresh[0]!.title, body: fresh[0]!.body } : { title: `Hawks G League: ${fresh.length} things to know`, body: fresh.map((n) => `• ${n.title.replace(/^Hawks G League: /, "")}: ${n.body}`).join("\n") };
  try {
    await deps.notify({ ...push, path: "/" });
  } catch (e) {
    deps.warn?.("g-league: a notice push failed; tried again next run", { error: (e as Error).message });
    return 0;
  }
  await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: GLEAGUE_NOTICES_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload: { ids: [...done, ...fresh.map((n) => n.id)].slice(-200) } });
  return 1;
}

/** A round that settled longer ago than this is not pushed (audit Dec 27 2026, BUG-002): its result was news then. */
export const SETTLED_PUSH_MAX_AGE_MS = 3 * 86_400_000;

/**
 * A Hawks auction that ended (won, lost, or let go after an outbid): one push each, once. The id is the round's own
 * (audit BUG-002, BUG-008): a result by its signing post, a let-go by the round's first bid, both from the plan's entry
 * for that round, so a later round for the same name or an old post leaving the 21-day feed never makes a new id. An id
 * pushed under the first-bid key of before Dec 28 2026 counts, and is remembered under the new one.
 */
async function endedAuctionPushes(db: Db, plan: GleaguePlan, deps: GleagueRunDeps): Promise<number> {
  const done = new Set((await latest<{ ids: string[] }>(db, GLEAGUE_PUSHED_KIND))?.payload.ids ?? []);
  const lines: Array<{ id: string; text: string }> = [];
  const carried: string[] = [];
  const now = deps.now.getTime();
  for (const s of plan.standing) {
    const letGo = s.status === "outbid" && !!s.note?.startsWith("let go");
    if (s.status !== "won" && s.status !== "lost" && !letGo) continue;
    const key = nameKey(s.player);
    const settled = letGo ? s.closesAt : s.winner?.at;
    if (!settled || now - Date.parse(settled) > SETTLED_PUSH_MAX_AGE_MS) continue;
    const id = `${key}:${letGo ? (s.firstBidAt ?? s.closesAt) : settled}:${s.status}`;
    if (pushedBefore(done, id)) continue;
    const before = s.firstBidAt ? `${key}:${s.firstBidAt}:${s.status}` : undefined;
    if (before && pushedBefore(done, before)) {
      carried.push(id);
      continue;
    }
    if (s.status === "won") lines.push({ id, text: `Won ${s.player} for $${s.high.toLocaleString("en-US")}: he joins the G League unit.` });
    else if (s.status === "lost") lines.push({ id, text: `Lost ${s.player}: ${s.winner?.team ?? "another team"} won him at $${s.high.toLocaleString("en-US")} (your bid $${(s.mine ?? 0).toLocaleString("en-US")}).` });
    else lines.push({ id, text: `Outbid on ${s.player} ($${s.high.toLocaleString("en-US")}); ${s.note}.` });
  }
  const remember = async (ids: string[]) => saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: GLEAGUE_PUSHED_KIND, periodKey: plan.date, fetchedAt: deps.now, payload: { ids: [...done, ...ids].slice(-300) } });
  if (!lines.length) {
    if (carried.length) await remember(carried);
    return 0;
  }
  // A win past FODS's cap that the plan could not answer with a drop by itself: Kyle names one.
  const stuck = plan.spots.used > plan.spots.max && !plan.drops?.length ? plan.notes.find((n) => /cannot be chosen by itself|name a drop/.test(n)) : undefined;
  if (stuck && lines.some((l) => l.id.endsWith(":won"))) lines.push({ id: "", text: stuck });
  try {
    await deps.notify({ title: `Hawks G League: ${lines.filter((l) => l.id).length} auction${lines.filter((l) => l.id).length > 1 ? "s" : ""} settled`, body: lines.map((l) => `• ${l.text}`).join("\n") });
  } catch (e) {
    deps.warn?.("g-league: the auctions push failed; tried again next run", { error: (e as Error).message });
    if (carried.length) await remember(carried);
    return 0;
  }
  await remember([...carried, ...lines.map((l) => l.id).filter(Boolean)]);
  return 1;
}

export interface GleagueExecuteResult {
  /** A FODS sign-in stopped the pass at this row: the exception raised for it, and the push to send when it is new. */
  fodsSignIn?: FodsSignInNotice;
  actionId: string;
  type: string;
  outcome: "confirmed" | "failed" | "skipped";
  note: string;
  posted?: boolean;
  /** FODS took the move although the row had ended under the send (audit B-06): the status the ledger keeps. */
  afterEnd?: string;
}

/** The payload field that marks a G-League row as one that may go by itself under Approve (audit Dec 22 H-03). */
export const GOES_ALONE = "goesAlone";

/**
 * Whether a G-League row is marked to go by itself under Approve (an auto raise, an auto drop): its payload's mark, or,
 * on a row recorded before the payload carried one, its explanation's (`autoRaise` / `autoSwap`).
 */
export function goesAlone(a: Pick<Action, "type" | "payload" | "explanation">): boolean {
  const mark = (a.payload as Record<string, unknown> | null)?.[GOES_ALONE];
  if (typeof mark === "boolean") return mark;
  const e = (a.explanation ?? {}) as { autoRaise?: unknown; autoSwap?: unknown };
  return a.type === "gleague_bid" ? e.autoRaise === true : a.type === "gleague_drop" && e.autoSwap === true;
}

/** The approved G-League rows: any there? (The executor opens a browser only then.) */
export async function submittedGleague(db: Db): Promise<Action[]> {
  return db.select().from(actions).where(and(eq(actions.leagueId, HAWKS), eq(actions.status, "submitted"), inArray(actions.type, [...GLEAGUE_TYPES]))).orderBy(actions.createdAt);
}

/**
 * Run each approved G-League row on FODS. A stop (sign-in, Browserless) leaves the rest approved for the next pass.
 * Each settled row is one result; the caller pushes them.
 */
export async function executeGleagueSubmitted(db: Db, deps: { browser: () => FodsBrowser; now?: Date; policy?: GleaguePolicy; canStart?: () => boolean }): Promise<GleagueExecuteResult[]> {
  const now = deps.now ?? new Date();
  const policy = deps.policy ?? gleaguePolicy();
  const out: GleagueExecuteResult[] = [];
  const rows = await submittedGleague(db);
  if (!rows.length) return out;
  let blocking = await openExceptions(db, HAWKS);
  const { settings } = await settingsInForce(db, HAWKS);
  let browser: FodsBrowser | undefined;
  const hist = await histories(db, rows.map((a) => a.id));
  for (const [i, a] of rows.entries()) {
    const skip = (note: string) => out.push({ actionId: a.id, type: a.type, outcome: "skipped", note });
    const fail = async (note: string, posted = false, data?: Record<string, unknown>) => {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor: GLEAGUE_EXECUTOR, note, ...(data ? { data } : {}) });
      out.push({ actionId: a.id, type: a.type, outcome: r.ok ? "failed" : "skipped", note, posted });
    };
    // The pass is near its time limit (audit R-15): the row is not started, and stays approved for the next pass.
    if (deps.canStart && !deps.canStart()) {
      skip(LEFT_FOR_NEXT_PASS);
      continue;
    }
    // Read again before each row after the first (audit BUG-019): a drop whose re-read failed earlier in this pass
    // raised a blocking exception that promises "no other G-League move is sent until this is resolved".
    if (i > 0) blocking = await openExceptions(db, HAWKS);
    if (blocking.length) {
      skip(`open exception(s) hold automation: ${blocking.map((e) => e.kind).join(", ")}`);
      continue;
    }
    const type = a.type as (typeof GLEAGUE_TYPES)[number];
    if (await isPaused(db, HAWKS, type)) {
      skip("paused");
      continue;
    }
    const level = settings.automation?.[type];
    if (executionPolicy(level) === "never") {
      await fail(`not run: the level for ${type} is ${level ?? "unset"}; nothing was posted`);
      continue;
    }
    // The two things that go by themselves under Approve: a raise on a bid Kyle approved, and a drop after a win past
    // the cap (Kyle, Dec 7 2026); his named drops still wait for his tap. The mark is read from the row's payload, which
    // nothing can rewrite (audit Dec 22 H-03: the explanation, where it was, can be); a row recorded before the payload
    // carried it (any older than a day has expired) falls back to its explanation.
    const autoRaise = goesAlone(a) && (type === "gleague_bid" ? policy.autoRaise : type === "gleague_drop" && policy.autoSwap);
    if (!mayRunSubmitted(level, hist.get(a.id) ?? [], { automatic: autoRaise })) {
      await fail(`not run: level now ${level}, which needs Kyle's own Approve; nothing was posted`);
      continue;
    }
    if (a.approvalExpiresAt && a.approvalExpiresAt < now) {
      await fail("approval expired before it could be placed; nothing was posted");
      continue;
    }
    const [fresh] = await db.select({ status: actions.status }).from(actions).where(eq(actions.id, a.id));
    if (fresh?.status !== "submitted") {
      skip(`no longer approved (now ${fresh?.status ?? "missing"})`);
      continue;
    }
    const p = a.payload as { player: string; amount?: number; fodsId?: string };
    // Only a FODS uuid goes into a page address (audit S-05): a row with anything else in its id is closed, unsent.
    if ((type !== "gleague_bid" || p.fodsId !== undefined) && !isFodsId(p.fodsId)) {
      await fail(p.fodsId ? `"${String(p.fodsId).slice(0, 60)}" is not a FODS player id; nothing was posted` : "no FODS id for the player; nothing was posted");
      continue;
    }
    try {
      browser ??= deps.browser();
      if (type === "gleague_bid") {
        const cap = bidCap(p.player, policy);
        if (!p.amount || p.amount > cap) {
          await fail(`$${p.amount ?? 0} is over the $${cap} cap for ${p.player} in front-office.json; nothing was posted`);
          continue;
        }
        const r = await placeGleagueBid(browser, { ownTeamId: HAWKS_TEAM_ID, ownTeamName: HAWKS_FRANCHISE, name: p.player, amount: p.amount, maxAmount: cap, ...(p.fodsId ? { playerId: p.fodsId } : {}) });
        if (r.outcome === "confirmed") {
          const platformRef = `fods:gleague-fa:${r.playerId} @ ${r.verifiedAt.toISOString()}`;
          const t = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: GLEAGUE_EXECUTOR, note: r.note, platformRef });
          if (!t.ok && r.posted) {
            // The row ended while the send was under way (Kyle's Reject, an expiry) and FODS took it (audit B-06): the
            // ledger keeps that status, the write is recorded on the row and told.
            const ended = t.reason === "status-mismatch" ? (t.current ?? "gone") : t.reason;
            const message = `A G-League bid on ${p.player} went through on FODS although its row was ${ended} while it was being sent (${r.note}). The ledger keeps "${ended}"; see FODS's G-League page if you did not want it.`;
            await reportWriteAfterEnd(db, { leagueId: HAWKS, actionId: a.id, actor: GLEAGUE_EXECUTOR, note: message, platformRef: platformRef }).catch(() => undefined);
            out.push({ actionId: a.id, type, outcome: "skipped", note: message, posted: true, afterEnd: ended });
          } else out.push({ actionId: a.id, type, outcome: t.ok ? "confirmed" : "skipped", note: r.note, posted: r.posted });
        } else {
          // The price FODS showed rides on the failure, so the next plan answers it (audit D-04).
          await fail(r.reason, r.posted, r.priceMoved ? { priceMoved: r.priceMoved } : undefined);
          if (r.posted) await raiseException(db, { leagueId: HAWKS, actionId: a.id, kind: "unverified-write", message: `A G-League bid on ${p.player} was sent to FODS but the re-read did not show it: ${r.reason}. Check FODS's G-League page.`, blocks: false });
        }
      } else if (type === "gleague_drop") {
        if (!p.fodsId) {
          await fail("no FODS id for the player; nothing was posted");
          continue;
        }
        // No drop, the plan's own or one Kyle named, takes a rookie, a rookie deal or Peterson (his card, Dec 7 2026:
        // "Yes, never drop them"): checked again here, at the moment it is sent, against My Team's last read, and
        // closed when that read cannot answer (audit B-07: a player not found on it, or with no tags, used to pass).
        const blocked = await dropBlocked(db, p.player, now);
        if (blocked) {
          await fail(`${p.player}: ${blocked}; nothing was posted`);
          continue;
        }
        const r = await waiveGleaguePlayer(browser, { playerId: p.fodsId, name: p.player });
        // The pages after the post are kept whole (`fods-page`), so a later session sees what FODS answered.
        for (const page of r.pages ?? []) {
          await saveSnapshot(db, { leagueId: HAWKS, source: "fods", kind: FODS_PAGE_KIND, periodKey: page.path, fetchedAt: now, payload: { path: page.path, status: page.status, html: scrubCapturedPage(page.html, fodsLogin()), actionId: a.id } }).catch(() => undefined);
        }
        if (r.outcome === "confirmed") {
          const platformRef = `fods:player:${p.fodsId}:waived @ ${r.verifiedAt.toISOString()}`;
          const t = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: GLEAGUE_EXECUTOR, note: r.note, platformRef });
          if (!t.ok && r.posted) {
            // The row ended while the send was under way (Kyle's Reject, an expiry) and FODS took it (audit B-06): the
            // ledger keeps that status, the write is recorded on the row and told.
            const ended = t.reason === "status-mismatch" ? (t.current ?? "gone") : t.reason;
            const message = `The drop of ${p.player} went through on FODS although its row was ${ended} while it was being sent (${r.note}). The ledger keeps "${ended}"; see My Team on FODS if you did not want it.`;
            await reportWriteAfterEnd(db, { leagueId: HAWKS, actionId: a.id, actor: GLEAGUE_EXECUTOR, note: message, platformRef: platformRef }).catch(() => undefined);
            out.push({ actionId: a.id, type, outcome: "skipped", note: message, posted: true, afterEnd: ended });
          } else out.push({ actionId: a.id, type, outcome: t.ok ? "confirmed" : "skipped", note: r.note, posted: r.posted });
        } else {
          await fail(r.reason, r.posted);
          // A waive that may or may not have gone through holds the Hawks' FODS moves until Kyle has looked (audits
          // B-03, B-26): the roster is not known, and no second drop is planned on a guess. Raised on the drop's row, so
          // the Fantrax lineups are not held by it (audit X-08, lib/hawks.ts lineupExceptions).
          if (r.posted) await raiseException(db, { leagueId: HAWKS, actionId: a.id, kind: "unverified-write", message: `The drop of ${p.player} was sent to FODS but the re-read did not show him gone: ${r.reason}. Check My Team on FODS: no other G-League move or free-agent offer is sent until this is resolved. The Fantrax lineups are not held.` });
        }
      } else {
        if (pacificDay(now) > twoWayDeadline(nbaSeasonOfDay(pacificDay(now)))) {
          await fail("the two-way deadline has passed; nothing was posted");
          continue;
        }
        if (!p.fodsId) {
          await fail("no FODS id for the player; nothing was posted");
          continue;
        }
        // Only a G-League free agent the Hawks won is ever switched, never a league-drafted player: checked here too,
        // and refused when My Team's last read cannot say (audit X-03: the cap table's stand-in tags a rookie "GL").
        const switchBlocked = await twoWayBlocked(db, p.player);
        if (switchBlocked) {
          await fail(`${p.player}: ${switchBlocked}; nothing was posted`);
          continue;
        }
        const r = await switchToTwoWay(browser, { playerId: p.fodsId, name: p.player });
        if (r.outcome === "confirmed") {
          const platformRef = `fods:player:${p.fodsId}:two-way @ ${r.verifiedAt.toISOString()}`;
          const t = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: GLEAGUE_EXECUTOR, note: r.note, platformRef });
          if (!t.ok && r.posted) {
            // The row ended while the send was under way (Kyle's Reject, an expiry) and FODS took it (audit B-06): the
            // ledger keeps that status, the write is recorded on the row and told.
            const ended = t.reason === "status-mismatch" ? (t.current ?? "gone") : t.reason;
            const message = `The two-way switch for ${p.player} went through on FODS although its row was ${ended} while it was being sent (${r.note}). The ledger keeps "${ended}"; see his FODS page if you did not want it.`;
            await reportWriteAfterEnd(db, { leagueId: HAWKS, actionId: a.id, actor: GLEAGUE_EXECUTOR, note: message, platformRef: platformRef }).catch(() => undefined);
            out.push({ actionId: a.id, type, outcome: "skipped", note: message, posted: true, afterEnd: ended });
          } else out.push({ actionId: a.id, type, outcome: t.ok ? "confirmed" : "skipped", note: r.note, posted: r.posted });
        } else {
          await fail(r.reason, r.posted);
          if (r.posted) await raiseException(db, { leagueId: HAWKS, actionId: a.id, kind: "unverified-write", message: `The two-way switch for ${p.player} was sent to FODS but the re-read did not show it: ${r.reason}. Check his FODS page.`, blocks: false });
        }
      }
    } catch (e) {
      // Nothing confirmed and nothing known to have been sent (a sign-in stop, Browserless down): the row stays
      // approved for the next pass, which reads the page again before anything.
      skip(`stopped before FODS answered: ${(e as Error).message.slice(0, 200)}`);
      // A sign-in stop is said, once: the reads' own exception and one push naming the move (audit R-05).
      const signIn = await noteFodsSignIn(db, e, { waiting: `The approved G-League ${a.type === "gleague_drop" ? "drop" : a.type === "two_way" ? "two-way switch" : "bid"} for ${String((a.payload as { player?: string }).player ?? "a player")}` }).catch(() => undefined);
      if (signIn) out[out.length - 1]!.fodsSignIn = signIn;
      break;
    }
  }
  return out;
}

/**
 * Why a G-League drop is not sent now, from My Team's last read (audit B-07), or undefined when it may go: the read
 * must be on record and no older than two days (it is read each night), show the player, carry his tag list (FODS
 * shows none for a bid signing past his rookie window, so an empty list is an answer; a missing one is not), in the
 * G-League unit, and not as a rookie, a rookie deal or Peterson. Anything the read cannot answer is a no.
 */
const MY_TEAM_MAX_AGE_MS = 48 * 3_600_000;
export async function dropBlocked(db: Db, player: string, now: Date = new Date()): Promise<string | undefined> {
  const read = await gleagueMyTeam(db);
  const units = read?.payload.page?.units ?? [];
  if (!read || !units.length) return "FODS's My Team is not read, so his contract cannot be checked: never dropped on a guess";
  if (now.getTime() - read.fetchedAt.getTime() > MY_TEAM_MAX_AGE_MS) return "FODS's My Team was last read over two days ago, so his contract cannot be checked: never dropped on a guess";
  const onTeam = units.flatMap((u) => (u.contracts ?? []).map((c) => ({ unit: u.unit, tags: c.tags, name: c.name, salaried: contractSalaried(c) }))).find((x) => nameKey(x.name) === nameKey(player));
  if (!onTeam) return "he is not on My Team's last read (another spelling, or signed since), so his contract cannot be checked: never dropped on a guess";
  if (!Array.isArray(onTeam.tags)) {
    return read.standIn
      ? "My Team was last read from the team's cap table, which does not show a rookie deal, and no full My Team read lists him: never dropped on a guess"
      : "My Team's last read carries no contract tags for him, so a rookie deal cannot be ruled out: never dropped on a guess";
  }
  if (isProtectedPlayer(player, hawksUntouchable())) return "on the autopilot's untouchable list: never dropped";
  if (neverDropped({ name: player, tags: onTeam.tags.map(String) })) return "a rookie, on a rookie deal or Peterson: never dropped";
  if (onTeam.unit !== "g-league") return "not on a G-League contract on My Team: never dropped here";
  // By contract, not by badge (audit BUG-040): FODS's UP/DOWN ELIG ends with the 2-year rookie window, the deal runs on.
  if (onTeam.salaried === undefined) return "My Team's last read shows no contract years for him, so a rookie deal cannot be ruled out: never dropped on a guess";
  if (onTeam.salaried) return "his contract carries an NBA salary (a rookie deal from the draft, the badge or not): never dropped";
  return undefined;
}

/**
 * Why a two-way switch is not sent now, from My Team's last read, or undefined when it may go (audit X-03): a
 * league-drafted player (UP/DOWN ELIG) is never switched, nor one whose tags the read does not carry (a cap-table
 * stand-in with no full read of him). A player the read does not list (won since it) goes as before.
 */
export async function twoWayBlocked(db: Db, player: string): Promise<string | undefined> {
  const read = await gleagueMyTeam(db);
  const onTeam = (read?.payload.page?.units ?? []).flatMap((u) => u.contracts ?? []).find((c) => nameKey(c.name) === nameKey(player));
  if (!onTeam) return undefined;
  if (!Array.isArray(onTeam.tags)) return "My Team was last read from the team's cap table, which does not show a rookie deal, and no full My Team read lists him: never switched on a guess";
  if (onTeam.tags.some((t) => /UP\/?DOWN/i.test(String(t)))) return "a league-drafted player (UP/DOWN ELIG): never a two-way switch";
  return undefined;
}

/** Kyle's push for each settled G-League row. */
export function gleagueOutcomePush(r: GleagueExecuteResult, player: string): { title: string; body: string } | undefined {
  if (r.afterEnd) return { title: `Hawks G League: the ${r.type === "two_way" ? "two-way switch" : r.type === "gleague_drop" ? "drop" : "bid"} for ${player} went through although ${r.afterEnd === "cancelled" ? "it was cancelled" : `it had ${r.afterEnd}`}`, body: r.note };
  if (r.outcome === "confirmed") return { title: r.type === "two_way" ? `Hawks G League: ${player} is on a two-way` : r.type === "gleague_drop" ? `Hawks G League: ${player} dropped` : `Hawks G League: bid placed on ${player}`, body: `FODS confirmed it on a re-read: ${r.note}.` };
  if (r.outcome === "failed") {
    // After a failed drop nobody else goes by itself until FODS's My Team is read again (audit D-03): said once, here.
    const held = r.type === "gleague_drop" ? " No other G-League player is dropped by itself until FODS's My Team is read again (each night); to choose the drop yourself, name him in front-office.json gLeague.drop." : "";
    return { title: `Hawks G League: ${r.type === "two_way" ? "two-way switch" : r.type === "gleague_drop" ? "drop" : "bid"} for ${player} not made`, body: `${r.posted ? "It was sent to FODS but not confirmed: check FODS. " : "Nothing was changed on FODS: "}${r.note}.${held}` };
  }
  return undefined;
}

/** The player a row is about (for the outcome push). */
export async function rowPlayers(db: Db, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await db.select({ id: actions.id, payload: actions.payload }).from(actions).where(inArray(actions.id, [...ids]));
  return new Map(rows.map((r) => [r.id, String((r.payload as { player?: string }).player ?? "a player")]));
}
