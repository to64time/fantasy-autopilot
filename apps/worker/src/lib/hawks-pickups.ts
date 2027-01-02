/**
 * The Hawks' pickups, run by the system (Kyle, Dec 7 2026: "Auto NBA waivers: picks up and drops players
 * within your rules, which while tanking means young upside, not wins"; docs/PICKUPS.md). Three parts, each small:
 *
 * - `readPickupPool` (nightly, `hawks-cap`, in the G-League read's FODS session: two page loads): FODS's free-agent
 *   pool and the Hawks' My Offers, saved as `fods-fa-pool`. Reads only.
 * - `planPickupRun` (nightly, after the league map rebuilds the free-agent lists; no browser): `@fa/planner`
 *   `planPickups` over the lists, the pool, the contracts board and My Team, then each offer through the autopilot
 *   (`fa_offer`: shadow = journaled only; approve = a ledger row on Kyle's to-do with one push; auto = sent). No drops or
 *   waive ideas (Kyle, Dec 7 2026: "drop the waiver part"). A change on My Offers (an agency signed, rejected or countered) is one push.
 * - `executePickupsSubmitted` (the Hawks executor, every 15 minutes and at once on Approve): each approved offer through
 *   `@fa/connector-fods` `submitFaOffer` in a Browserless browser opened for that one write (hard rule 7), read before
 *   and confirmed only from the re-read of My Offers (hard rule 3). Never retried blindly.
 *
 * Never a call-up, never a commissioner control, never the race room (the write gate refuses all three).
 */
import { type FodsSignInNotice, noteFodsSignIn } from "./fods-session";
import { FODS_STOP_TOLD, JOB_MISSED } from "./watchdog";
import { LEFT_FOR_NEXT_PASS } from "./pass-budget";
import { type FaOfferResult, type FodsBrowser, type FodsFreeAgent, HAWKS_TEAM_ID, LoginRequiredError, type MyOfferRow, CLOSED_OFFER, MY_OFFERS_URL, freeAgentsUrl, isFodsId, isSignInPage, parseFreeAgentsPage, parseMyOffers, submitFaOffer } from "@fa/connector-fods";
import type { Policy } from "@fa/autopilot";
import { executionPolicy, isKyleActor, mayRunSubmitted } from "@fa/core";
import { type Action, type Db, actions, exceptions, histories, history, isPaused, openExceptions, raiseException, recordIntent, reportWriteAfterEnd, resolveOpenExceptions, settingsInForce, snapshots, transition } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { nbaSeasonOfDay } from "@fa/models";
import { DEFAULT_PICKUP_POLICY, type PickupCandidate, type PickupPlan, type PickupPolicy, type PickupRoster, nameKey, pacificDay, pickupPlanPush, planPickups } from "@fa/planner";
import type { Cap } from "@fa/rules";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { autoFirstStep, startAuto } from "./auto";
import { autopilotPolicy, decideAndRecord } from "./autopilot";
import { frontOfficeConfig } from "./hawks-contracts";
import { pacificTime } from "./hawks-opponent";
import type { FreeAgentsSnapshot } from "./hawks-free-agents";
import { latestFinish, pickupTankCost } from "./hawks-tank";
import { type TankCost, tankGuardFacts } from "@fa/planner/nba-tank";
import type { Ruleset } from "@fa/rules";

export const HAWKS = "hawks";
export const PICKUP_POOL_KIND = "fods-fa-pool";
export const PICKUP_PLAN_KIND = "hawks-pickups-plan";
export const PICKUP_PUSHED_KIND = "hawks-pickups-pushed";
export const PICKUP_ACTOR = "planner:pickups";
export const PICKUP_EXECUTOR = "executor:fods-fa-offer";
/** An approved offer goes within this long, or not at all (the plan proposes afresh each night). */
const APPROVAL_HOURS = 30;
const FAILED_QUIET_MS = 3 * 86_400_000;
const REJECTED_QUIET_MS = 30 * 86_400_000;
/** The pool read is the word on who is free for this long. */
const POOL_MAX_AGE_MS = 36 * 3_600_000;
/** My Team older than this plans no offer (audit R-09): the same two days as the G-League drop check. */
const MY_TEAM_MAX_AGE_MS = 48 * 3_600_000;

export interface PickupPoolSnapshot {
  readAt: string;
  pool: FodsFreeAgent[];
  offers: MyOfferRow[];
}

/** Kyle's rules over the defaults (front-office.json `pickups`). */
export function pickupPolicy(read: () => { pickups?: Partial<PickupPolicy> } = frontOfficeConfig): PickupPolicy {
  const p = { ...DEFAULT_PICKUP_POLICY, ...(read().pickups ?? {}) };
  for (const k of ["maxAge", "minCompeteValue", "maxOpenOffers", "offersPerWeek", "years", "maxSalary", "keepOpenSpots"] as const) {
    if (typeof p[k] !== "number" || !Number.isFinite(p[k]) || p[k] < 0) throw new Error(`front-office.json pickups.${k} must be a number >= 0`);
  }
  if (!Number.isInteger(p.years) || p.years < 1 || p.years > 2) throw new Error("front-office.json pickups.years: 1 or 2 (FODS's minimum deal runs at most 2 years)");
  if (!["", "team", "player"].includes(p.finalYearOption)) throw new Error('front-office.json pickups.finalYearOption: "", "team" or "player"');
  if (typeof p.raisePct !== "number" || !Number.isFinite(p.raisePct) || p.raisePct < 0 || p.raisePct > 8) throw new Error("front-office.json pickups.raisePct: a percent from 0 to 8 (FODS's offer form)");
  if (typeof p.tank !== "boolean") throw new Error("front-office.json pickups.tank must be true or false");
  if (!Array.isArray(p.exclude) || p.exclude.some((n) => typeof n !== "string")) throw new Error("front-office.json pickups.exclude must be a list of names");
  return p;
}

async function latest<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

/** The night's read of FODS's free-agent pool and the Hawks' offers. Reads only. */
export async function readPickupPool(db: Db, browser: FodsBrowser, deps: { now: Date }): Promise<PickupPoolSnapshot> {
  const get = async (url: string, what: string) => {
    const p = await browser.get(url);
    if (isSignInPage(p)) throw new LoginRequiredError(p.finalUrl);
    if (p.status >= 400) throw new Error(`FODS answered HTTP ${p.status} for ${what}`);
    return p.html;
  };
  const pool = parseFreeAgentsPage(await get(freeAgentsUrl(), "the free-agent scan"));
  const offers = parseMyOffers(await get(MY_OFFERS_URL, "My Offers"));
  const snapshot: PickupPoolSnapshot = { readAt: deps.now.toISOString(), pool, offers };
  await saveSnapshot(db, { leagueId: HAWKS, source: "fods", kind: PICKUP_POOL_KIND, periodKey: pacificDay(deps.now), fetchedAt: deps.now, payload: snapshot });
  return snapshot;
}

/** The free agents the lists valued, as pickup candidates, with their FODS rows. */
export function pickupCandidates(fa: FreeAgentsSnapshot | undefined, pool: PickupPoolSnapshot | undefined): PickupCandidate[] {
  if (!fa) return [];
  const byName = new Map<string, FodsFreeAgent[]>();
  for (const r of pool?.pool ?? []) byName.set(nameKey(r.name), [...(byName.get(nameKey(r.name)) ?? []), r]);
  const seen = new Set<string>();
  const out: PickupCandidate[] = [];
  for (const p of [...fa.lists.stash, ...fa.lists.helpNow]) {
    const key = nameKey(p.name);
    if (seen.has(key) || p.competeValue === undefined) continue;
    seen.add(key);
    // The G-League route says "(82 or more)" only when his games close it; a full unit or an empty budget is not that.
    const gl = p.routes.find((r) => r.route === "g-league");
    const gleagueRoute: PickupCandidate["gleagueRoute"] = gl && /\(82 or more\)/.test(gl.text) ? "no" : gl?.open === "yes" ? "yes" : "check";
    const rows = byName.get(key) ?? [];
    out.push({
      name: p.name,
      ...(/^[0-9a-z]{5}$/.test(p.id) ? { fantraxId: p.id } : {}),
      ...(p.age !== undefined ? { age: p.age } : {}),
      ...(p.nbaTeam ? { nbaTeam: p.nbaTeam } : {}),
      competeValue: p.competeValue,
      perGame: p.perGame,
      wouldStart: p.wouldStart,
      windowGain: p.windowGain,
      gleagueRoute,
      // Two pool rows with his name: neither is taken (the namesake rule of the free-agent lists).
      ...(rows.length === 1 ? { fods: { id: rows[0]!.id, ...(rows[0]!.status ? { status: rows[0]!.status } : {}) } } : {}),
    });
  }
  return out;
}

type Card = { name: string; unit: string; competeValue?: number; keeper?: boolean; salary?: number; years?: Array<{ season: string; salary: number | null; kind?: string }> };
type MyTeamPage = { payroll?: number; space?: Record<string, number>; capacity?: Record<string, { used: number; max: number }> };

/** The Hawks' main roster with each contract (the contracts board) and the cap lines (the ruleset, FODS's payroll). */
export function pickupRoster(page: MyTeamPage | undefined, cards: readonly Card[], cap: Cap | undefined, feePerMillion: number | undefined, season: number): PickupRoster | undefined {
  const main = page?.capacity?.["15-MAN ROSTER"];
  if (!page || !main || !cap) return undefined;
  const s = page.space ?? {};
  const payroll = s.luxuryTax !== undefined ? cap.bands.luxuryTax - s.luxuryTax : s.apron1 !== undefined ? cap.bands.apron1 - s.apron1 : page.payroll;
  if (payroll === undefined) return undefined;
  const first = `${season - 1}-${String(season).slice(2)}`;
  const players = cards
    .filter((c) => c.unit === "active")
    .map((c) => {
      // Everything still owed, this season's included: a waiver keeps it all as dead money (ruled Nov 30 2026). A cap
      // hold is no salary owed.
      const owed = (c.years ?? []).filter((y) => y.season >= first && y.kind !== "cap-hold").reduce((t, y) => t + (y.salary ?? 0), 0);
      return { name: c.name, ...(c.competeValue !== undefined ? { competeValue: c.competeValue } : {}), ...(c.keeper ? { keeper: true } : {}), salary: c.salary ?? 0, owed };
    });
  return { main, payroll, apron1: cap.bands.apron1, taxLine: cap.bands.luxuryTax, ...(feePerMillion !== undefined ? { feePerMillion } : {}), players };
}

type Row = Pick<Action, "id" | "status" | "payload" | "updatedAt" | "createdAt" | "approvalExpiresAt">;
const playerOf = (r: Pick<Action, "payload">) => nameKey(String((r.payload as { player?: string }).player ?? ""));

/**
 * The ledger's offers: players left alone (open, a recent failure, Kyle's no), offers the ledger holds open, and rows
 * made this week. `open` counts every offer not yet on FODS's My Offers as the pool read saw it (audit D-14): a row
 * waiting on Kyle's Approve (until its ask lapses), by hand or approved and not yet sent, and one confirmed after the
 * pool read (`poolReadAt`); the offers open on My Offers are added by the caller. An ask that waited a night used to
 * count as none, so a second offer was proposed past the limit of one, for the same last spot and the same payroll.
 */
export async function offerRows(db: Db, now: Date, poolReadAt?: Date): Promise<{ pending: Set<string>; open: number; week: number }> {
  const rows: Row[] = await db
    .select({ id: actions.id, status: actions.status, payload: actions.payload, updatedAt: actions.updatedAt, createdAt: actions.createdAt, approvalExpiresAt: actions.approvalExpiresAt })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "fa_offer"), gte(actions.updatedAt, new Date(now.getTime() - REJECTED_QUIET_MS))));
  const pending = new Set<string>();
  let open = 0;
  let week = 0;
  for (const r of rows) {
    // An ask that lapsed (audit B-02: the sweep expires it) stays quiet from the lapse itself, whenever it was swept.
    const endedAt = r.status === "expired" && r.approvalExpiresAt && r.approvalExpiresAt < r.updatedAt ? r.approvalExpiresAt : r.updatedAt;
    const age = now.getTime() - endedAt.getTime();
    if (["proposed", "awaiting_approval", "alerted", "submitted"].includes(r.status)) {
      pending.add(playerOf(r));
      const lapsed = (r.status === "proposed" || r.status === "awaiting_approval") && !!r.approvalExpiresAt && r.approvalExpiresAt < now;
      if (!lapsed) open++;
    } else if (r.status === "confirmed") {
      pending.add(playerOf(r));
      if (now.getTime() - r.createdAt.getTime() < 7 * 86_400_000) week++;
      if (!poolReadAt || r.updatedAt > poolReadAt) open++;
    } else if (r.status === "failed" || r.status === "expired") {
      if (age < FAILED_QUIET_MS) pending.add(playerOf(r));
    } else if (r.status === "cancelled") {
      const ending = (await history(db, r.id)).at(-1);
      if (isKyleActor(ending?.actor) || age < FAILED_QUIET_MS) pending.add(playerOf(r));
    }
  }
  return { pending, open, week };
}

export interface PickupRunDeps {
  now: Date;
  notify: (p: { title: string; body: string; path?: string }) => Promise<void>;
  start?: (actionId: string) => Promise<unknown>;
  arm?: (actionId: string, expiresAt: Date) => Promise<unknown>;
  warn?: (message: string, data?: Record<string, unknown>) => void;
  policy?: PickupPolicy;
  /** The autopilot's policy (tests); else leagues/autopilot.json. */
  autopilot?: Policy;
  cap?: Cap;
  /** The Hawks' ruleset, for each offer's tank cost (the tank tracker); without it the offers carry none. */
  ruleset?: Ruleset;
}

export interface PickupRunResult {
  plan?: PickupPlan;
  skipped?: string;
  /** Each offer's verdict: log (shadow), ask, act, kyle, refuse, wait. */
  verdicts: Array<{ player: string; outcome: string }>;
  recorded: string[];
  pushed: number;
}

/** The pickups' notice that they stopped on an old pool read (audit Dec 27 2026, BUG-026). Never blocks. */
export const PICKUP_POOL_STALE = "pickup-pool-stale";

/**
 * The pool read is too old to plan on: one non-blocking exception and one push for each pool read it stops on (the
 * exception names the read's time), so Kyle hears that the pickups stopped instead of nothing. Not when that stop was
 * told already (FODS's sign-in hold, the nightly read's failure, the watchdog's gap). The next fresh read closes it.
 */
async function stalePoolNotice(db: Db, deps: Pick<PickupRunDeps, "notify" | "warn">, readAt: Date): Promise<number> {
  try {
    // Told already: FODS's sign-in hold, the nightly read's own failure, or the watchdog's stale-pool gap.
    const told = await db
      .select({ kind: exceptions.kind, message: exceptions.message })
      .from(exceptions)
      .where(and(inArray(exceptions.kind, [...FODS_STOP_TOLD, JOB_MISSED]), eq(exceptions.status, "open")));
    if (told.some((x) => x.kind !== JOB_MISSED || x.message.includes(`(${PICKUP_POOL_KIND})`))) return 0;
    const raised = await raiseException(db, { leagueId: HAWKS, kind: PICKUP_POOL_STALE, message: `Pickups stopped: FODS's free-agent pool was last read ${pacificTime(readAt)}, over ${POOL_MAX_AGE_MS / 3_600_000} hours ago, so no offer is planned until a nightly read works.`, blocks: false });
    if (!raised.created) return 0;
    await deps.notify({ title: "Hawks pickups: stopped on an old pool read", body: `FODS's free-agent pool was last read ${pacificTime(readAt)}. No pickup offer is planned on a read that old; the nightly read tries again, and the first one that works starts them again. Lineups are not affected.`, path: "/exceptions" });
    return 1;
  } catch (e) {
    deps.warn?.("pickups: the stale-pool notice was not sent", { error: (e as Error).message });
    return 0;
  }
}

/** The nightly pickups: the plan, each offer through the autopilot, one push for what needs Kyle. */
export async function planPickupRun(db: Db, deps: PickupRunDeps): Promise<PickupRunResult> {
  const { now } = deps;
  const policy = deps.policy ?? pickupPolicy();
  const ap = deps.autopilot ?? autopilotPolicy();
  const verdicts: PickupRunResult["verdicts"] = [];
  const pool = await latest<PickupPoolSnapshot>(db, PICKUP_POOL_KIND);
  if (!pool || now.getTime() - pool.fetchedAt.getTime() > POOL_MAX_AGE_MS) {
    const pushed = pool ? await stalePoolNotice(db, deps, pool.fetchedAt) : 0;
    return { skipped: "no fresh read of FODS's free-agent pool (the nightly read)", verdicts, recorded: [], pushed };
  }
  await resolveOpenExceptions(db, HAWKS, PICKUP_POOL_STALE, "FODS's free-agent pool was read again").catch(() => 0);
  const fa = (await latest<FreeAgentsSnapshot>(db, "hawks-free-agents"))?.payload;
  const myTeamRead = await latest<{ page?: MyTeamPage }>(db, "fods-my-team");
  const myTeam = myTeamRead?.payload.page;
  const board = (await latest<{ cards?: Card[] }>(db, "hawks-contracts"))?.payload;
  const season = nbaSeasonOfDay(pacificDay(now));
  const roster = pickupRoster(myTeam, board?.cards ?? [], deps.cap, fa?.lists.feePerMillion, season);
  if (!roster) return { skipped: "FODS's My Team or the cap lines are not on record", verdicts, recorded: [], pushed: 0 };
  const rows = await offerRows(db, now, pool.fetchedAt);
  // Every offer open on FODS at the pool read (the system's sent ones and Kyle's own), plus the ledger's not on it yet.
  const openOnFods = pool.payload.offers.filter((o) => !CLOSED_OFFER.test(o.status));
  for (const o of openOnFods) rows.pending.add(nameKey(o.name));
  const openOffers = rows.open + openOnFods.length;
  const untouchable = ap.leagues[HAWKS]?.limits.untouchable ?? [];
  const planned = planPickups({ candidates: pickupCandidates(fa, pool.payload), roster, policy, now, untouchable, pending: rows.pending, openOffers, sentThisWeek: rows.week });
  // A full roster and apron #1 are judged on My Team: never on a read that old (audit R-09; the drop check's two
  // days). No offer is planned, the plan says why, and Kyle is told once for that read; the offers' answers still go.
  const stale = myTeamRead && now.getTime() - myTeamRead.fetchedAt.getTime() > MY_TEAM_MAX_AGE_MS ? `${pacificTime(myTeamRead.fetchedAt)}, over two days ago` : undefined;
  const staleNote = stale ? `FODS's My Team was last read ${stale}: no offer is planned on a roster and payroll that old. The nightly read tries again.` : undefined;
  if (stale && planned.offers.length) deps.warn?.("pickups: My Team too old to plan offers on", { myTeamReadAt: myTeamRead!.fetchedAt.toISOString(), offers: planned.offers.map((o) => o.player) });
  const plan = staleNote ? { ...planned, offers: [], notes: [staleNote, ...planned.notes] } : planned;
  await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: PICKUP_PLAN_KIND, periodKey: plan.date, fetchedAt: now, payload: { ...plan, generatedAt: now.toISOString() } });

  const { settings } = await settingsInForce(db, HAWKS);
  const recorded: string[] = [];
  const asked: PickupPlan["offers"] = [];
  // Each offer's tank cost (Kyle, Dec 10 2026, the tank tracker): the player on the Hawks' bench, played out on the
  // newest finish odds. Pickups never take a would-be starter while tanking; this says what even a bench player adds.
  const finish = deps.ruleset && plan.offers.length ? await latestFinish(db).catch(() => undefined) : undefined;
  const tankOf = new Map<string, TankCost>();
  for (const o of plan.offers) {
    const p = [...(fa?.lists.stash ?? []), ...(fa?.lists.helpNow ?? [])].find((x) => nameKey(x.name) === nameKey(o.player));
    if (!finish || !deps.ruleset || !p) continue;
    try {
      const c = pickupTankCost({ finish, ruleset: deps.ruleset, player: { name: p.name, positions: p.positions, ...(p.nbaTeam ? { nbaTeam: p.nbaTeam } : {}), perGame: p.perGame, ros: p.ros } });
      if (c) tankOf.set(o.player, c);
    } catch (e) {
      deps.warn?.("pickups: tank cost failed", { player: o.player, error: (e as Error).message });
    }
  }
  for (const o of plan.offers) {
    const tank = tankOf.get(o.player);
    const v = await decideAndRecord(
      db,
      { leagueId: HAWKS, kind: "fa_offer", subject: `Offer ${o.player} the minimum (${o.years} yr${o.years > 1 ? "s" : ""})`, payrollAfter: o.payrollAfterMax, ceiling: roster.apron1, legal: "legal", ...(tank ? { tank: tankGuardFacts(tank) } : {}) },
      { source: "pickups", now, actionType: "fa_offer", facts: tank ? { ...o, tank } : o, policy: ap, warn: deps.warn },
    );
    verdicts.push({ player: o.player, outcome: v.outcome });
    if (v.outcome !== "ask" && v.outcome !== "act" && v.outcome !== "kyle") continue;
    const expiresAt = new Date(now.getTime() + APPROVAL_HOURS * 3_600_000);
    const level = executionPolicy(settings.automation?.fa_offer);
    const how: "auto" | "ask" | "hand" = v.outcome === "act" && level === "auto" ? "auto" : (v.outcome === "ask" || v.outcome === "act") && level !== "never" ? "ask" : "hand";
    const r = await recordIntent(db, {
      leagueId: HAWKS,
      period: { season, date: plan.date },
      type: "fa_offer",
      payload: { player: o.player, fodsId: o.fodsId, years: o.years, finalYearOption: o.finalYearOption, ...(o.years > 1 ? { raisePct: o.raisePct } : {}), maxSalary: o.maxSalary },
      actor: PICKUP_ACTOR,
      explanation: { why: o.why, competeValue: o.competeValue, summary: `Pickup: offer ${o.player} the minimum (${o.years} yr${o.years > 1 ? "s" : ""})`, text: `Offer ${o.player} the minimum: ${o.why}.${tank ? ` ${tank.line}` : ""}`, ...(tank ? { tank } : {}), todo: `Send it on FODS yourself (${o.player} → Submit offer → Minimum, ${o.years} years${o.years > 1 && o.finalYearOption ? `, ${o.finalYearOption} option` : ""}${o.years > 1 ? `, raise ${o.raisePct}%` : ""}), then tap Done.`, journalId: v.journalId },
      approvalExpiresAt: expiresAt,
      // One transaction with the insert; a row an earlier run left `proposed` takes the step now (audit R-01).
      firstStep:
        how === "auto"
          ? autoFirstStep(o.why)
          : how === "ask"
            ? { to: "awaiting_approval", actor: "notifier", note: "on Kyle's to-do: Approve to send it on FODS" }
            : { to: "alerted", actor: "notifier", note: "by hand: send it on FODS, then Done" },
    });
    recorded.push(r.action.id);
    if (!r.placed) continue;
    if (how === "auto") {
      await startAuto(r.action.id, { ...(deps.start ? { start: deps.start } : {}), ...(deps.warn ? { warn: deps.warn } : {}) });
    } else {
      if (how === "ask") await deps.arm?.(r.action.id, expiresAt);
      asked.push(o);
    }
  }

  let pushed = 0;
  const done = new Set((await latest<{ ids: string[] }>(db, PICKUP_PUSHED_KIND))?.payload.ids ?? []);
  const planPush = pickupPlanPush({ ...plan, offers: asked }, asked.length > 0);
  const tankLines = asked.map((o) => (tankOf.get(o.player) ? `${o.player}: ${tankOf.get(o.player)!.line}` : undefined)).filter((l): l is string => !!l);
  const shown = planPush && tankLines.length ? { ...planPush, body: `${planPush.body}\n${tankLines.join("\n")}` } : planPush;
  const statusLines = offerStatusLines(pool.payload.offers, done);
  const staleId = stale ? `stale:${myTeamRead!.fetchedAt.toISOString()}` : undefined;
  const staleNew = staleId && !done.has(staleId) ? staleId : undefined;
  // Each push in its own try, and an id saved only once its own push went (audit BUG-013): a plan push that threw no
  // longer marks the "offers answered" and stale notices as sent when they were never tried.
  const sent: string[] = [];
  const attempt = async (what: string, p: Parameters<typeof deps.notify>[0], ids: readonly string[] = []) => {
    try {
      await deps.notify(p);
      pushed++;
      sent.push(...ids);
    } catch (e) {
      deps.warn?.(`pickups: the ${what} push failed; ${ids.length ? "it is tried again next run" : "the rows wait on the to-do"}`, { error: (e as Error).message });
    }
  };
  if (shown) await attempt("plan", { ...shown, path: "/" });
  if (statusLines.length) {
    await attempt(
      "offers answered",
      { title: `Hawks pickups: ${statusLines.length} offer${statusLines.length > 1 ? "s" : ""} answered`, body: statusLines.map((l) => `• ${l.text}`).join("\n") },
      statusLines.map((l) => l.id),
    );
  }
  if (staleNew && staleNote) await attempt("stale My Team", { title: "Hawks pickups: no offers until My Team is read", body: staleNote }, [staleNew]);
  if (sent.length) await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: PICKUP_PUSHED_KIND, periodKey: plan.date, fetchedAt: now, payload: { ids: [...done, ...sent].slice(-300) } });
  return { plan, verdicts, recorded, pushed };
}

/** Offers on My Offers whose status is new since the last push (the system's and Kyle's own). */
export function offerStatusLines(offers: readonly MyOfferRow[], done: ReadonlySet<string>): Array<{ id: string; text: string }> {
  const out: Array<{ id: string; text: string }> = [];
  for (const o of offers) {
    const id = `offer:${o.offerId ?? `${o.playerId}@${o.submitted}`}:${o.status}`;
    if (done.has(id)) continue;
    // The summer's offers, finalized long ago, are not news: only offers submitted this season's December on are.
    if (/^(Jul|Aug|Sep|Oct|Nov)\b/.test(o.submitted)) continue;
    const terms = `${o.years ?? "?"} yr${o.years === 1 ? "" : "s"}${o.starting !== undefined ? ` at $${o.starting.toLocaleString("en-US")}` : ""}`;
    if (/^(FINALIZED|SIGNED|ACCEPTED)/.test(o.status)) out.push({ id, text: `${o.name} signed (${terms}). FODS bills the league fee on the payroll it adds: pay it within 48 hours.` });
    else if (/^(REJECTED|DECLINED)/.test(o.status)) out.push({ id, text: `${o.name}'s agency turned the offer down (${terms}).` });
    else if (/COUNTER/.test(o.status)) out.push({ id, text: `${o.name}'s agency countered (${terms}): yours to answer on FODS.` });
  }
  return out;
}

export interface PickupExecuteResult {
  /** A FODS sign-in stopped the pass at this row: the exception raised for it, and the push to send when it is new. */
  fodsSignIn?: FodsSignInNotice;
  actionId: string;
  outcome: "confirmed" | "failed" | "skipped";
  note: string;
  posted?: boolean;
  /** FODS took the move although the row had ended under the send (audit B-06): the status the ledger keeps. */
  afterEnd?: string;
}

export async function submittedPickups(db: Db): Promise<Action[]> {
  return db.select().from(actions).where(and(eq(actions.leagueId, HAWKS), eq(actions.status, "submitted"), inArray(actions.type, ["fa_offer"]))).orderBy(actions.createdAt);
}

/** Send each approved offer on FODS. A stop (sign-in, Browserless) leaves the rest approved for the next pass. */
export async function executePickupsSubmitted(db: Db, deps: { browser: () => FodsBrowser; now?: Date; policy?: PickupPolicy; send?: typeof submitFaOffer; canStart?: () => boolean }): Promise<PickupExecuteResult[]> {
  const now = deps.now ?? new Date();
  const policy = deps.policy ?? pickupPolicy();
  const send = deps.send ?? submitFaOffer;
  const out: PickupExecuteResult[] = [];
  const rows = await submittedPickups(db);
  if (!rows.length) return out;
  const blocking = await openExceptions(db, HAWKS);
  const { settings } = await settingsInForce(db, HAWKS);
  let browser: FodsBrowser | undefined;
  const hist = await histories(db, rows.map((a) => a.id));
  for (const a of rows) {
    const skip = (note: string) => out.push({ actionId: a.id, outcome: "skipped", note });
    const fail = async (note: string, posted = false) => {
      const r = await transition(db, { actionId: a.id, from: "submitted", to: "failed", actor: PICKUP_EXECUTOR, note });
      out.push({ actionId: a.id, outcome: r.ok ? "failed" : "skipped", note, posted });
    };
    // The pass is near its time limit (audit R-15): the row is not started, and stays approved for the next pass.
    if (deps.canStart && !deps.canStart()) {
      skip(LEFT_FOR_NEXT_PASS);
      continue;
    }
    if (blocking.length) {
      skip(`open exception(s) hold automation: ${blocking.map((e) => e.kind).join(", ")}`);
      continue;
    }
    if (await isPaused(db, HAWKS, "fa_offer")) {
      skip("paused");
      continue;
    }
    const level = settings.automation?.fa_offer;
    if (executionPolicy(level) === "never") {
      await fail(`not run: the level for fa_offer is ${level ?? "unset"}; nothing was posted`);
      continue;
    }
    // After approval only Kyle's own step counts, whoever else submitted it (@fa/core `mayRunSubmitted`, audit Dec 22 H-03).
    if (!mayRunSubmitted(level, hist.get(a.id) ?? [])) {
      await fail(`not run: level now ${level}, which needs Kyle's own Approve; nothing was posted`);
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
    const p = a.payload as { player: string; fodsId?: string; years: number; finalYearOption: "" | "team" | "player"; raisePct?: number; maxSalary: number };
    // Only a FODS uuid goes into the offer form's address (audit S-05): a row with anything else is closed, unsent.
    if (p.fodsId !== undefined && !isFodsId(p.fodsId)) {
      await fail(`"${String(p.fodsId).slice(0, 60)}" is not a FODS player id; nothing was posted`);
      continue;
    }
    if (p.maxSalary > policy.maxSalary) {
      await fail(`$${p.maxSalary} is over the $${policy.maxSalary} cap in front-office.json; nothing was posted`);
      continue;
    }
    let r: FaOfferResult;
    try {
      browser ??= deps.browser();
      // My Offers is read first at the send: no offer goes while as many are open there as Kyle's rule allows (D-14).
      // The raise is the one on the ask (audit D-24); a row made before it was written there takes Kyle's rule.
      r = await send(browser, { ownTeamId: HAWKS_TEAM_ID, name: p.player, years: p.years, finalYearOption: p.finalYearOption, raisePct: p.raisePct ?? policy.raisePct, maxSalary: p.maxSalary, maxOpen: policy.maxOpenOffers, ...(p.fodsId ? { playerId: p.fodsId } : {}) });
    } catch (e) {
      // Nothing known to have been sent (a sign-in stop, Browserless down): the row stays approved for the next pass,
      // which reads My Offers again before anything.
      skip(`stopped before FODS answered: ${(e as Error).message.slice(0, 200)}`);
      // A sign-in stop is said, once: the reads' own exception and one push naming the move (audit R-05).
      const signIn = await noteFodsSignIn(db, e, { waiting: `The approved offer to ${String((a.payload as { player?: string }).player ?? "a player")}` }).catch(() => undefined);
      if (signIn) out[out.length - 1]!.fodsSignIn = signIn;
      break;
    }
    if (r.outcome === "confirmed") {
      const platformRef = `fods:offer:${r.offerId ?? r.playerId} @ ${r.verifiedAt.toISOString()}`;
      const t = await transition(db, { actionId: a.id, from: "submitted", to: "confirmed", actor: PICKUP_EXECUTOR, note: r.note, platformRef });
      if (!t.ok && r.posted) {
        // The row ended while the send was under way (Kyle's Reject, an expiry) and FODS took it (audit B-06): the
        // ledger keeps that status, the write is recorded on the row and told.
        const ended = t.reason === "status-mismatch" ? (t.current ?? "gone") : t.reason;
        const message = `An offer to ${p.player} went through on FODS although its row was ${ended} while it was being sent (${r.note}). The ledger keeps "${ended}"; withdraw it on My Offers if you did not want it.`;
        await reportWriteAfterEnd(db, { leagueId: HAWKS, actionId: a.id, actor: PICKUP_EXECUTOR, note: message, platformRef: platformRef }).catch(() => undefined);
        out.push({ actionId: a.id, outcome: "skipped", note: message, posted: true, afterEnd: ended });
      } else out.push({ actionId: a.id, outcome: t.ok ? "confirmed" : "skipped", note: r.note, posted: r.posted });
    } else {
      await fail(r.reason, r.posted);
      if (r.posted) await raiseException(db, { leagueId: HAWKS, actionId: a.id, kind: "unverified-write", message: `An offer to ${p.player} was sent to FODS but My Offers did not show it: ${r.reason}. Check My Offers on FODS.`, blocks: false });
    }
  }
  return out;
}

/** Kyle's push for each settled offer. */
export function pickupOutcomePush(r: PickupExecuteResult, player: string): { title: string; body: string } | undefined {
  if (r.afterEnd) return { title: `Hawks pickups: the offer to ${player} went through although ${r.afterEnd === "cancelled" ? "it was cancelled" : `it had ${r.afterEnd}`}`, body: r.note };
  if (r.outcome === "confirmed") return { title: `Hawks pickups: offer sent to ${player}'s agency`, body: `FODS shows it on My Offers: ${r.note}. The agency accepts, rejects or counters; the nightly read pushes the answer.` };
  if (r.outcome === "failed") return { title: `Hawks pickups: offer to ${player} not sent`, body: `${r.posted ? "It was sent to FODS but not confirmed: check My Offers. " : "Nothing was changed on FODS: "}${r.note}.` };
  return undefined;
}
