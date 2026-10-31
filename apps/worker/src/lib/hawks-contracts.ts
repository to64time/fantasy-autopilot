/**
 * The contracts board in the worker (Kyle, Oct 28 2026; docs/CONTRACTS-BOARD.md). `buildContractBoard` puts together
 * FODS's contracts (the latest `fods-my-team` read), the players' values (the nightly league map's, else the latest
 * plan's), the league's going rate (FODS's Rosters page against the league map) and the 2029-30 starter line, and saves
 * a `hawks-contracts` snapshot; it runs inside the nightly league sweep (whose sell list then leads the trade ideas)
 * and after every salary read. `contractReminders` (each Hawks plan run) turns the board's deadlines into Kyle's
 * reminders: 14 days before a deadline a by-hand `contract` row per decision (the to-do's Done / Skip) and one push;
 * 3 days before, one more push for those still open; after the date, the open rows expire. Nothing is ever sent to a
 * league site: every extension, option, QO, renouncement and trade is Kyle's to make and post on WordPress.
 */
import { readFileSync } from "node:fs";
import type { FodsCapPage, FodsRostersPage } from "@fa/connector-fods";
import { type Db, actionEvents, actions, recordIntent, recordNote, snapshots, transition } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { type BoardValue, type ContractBoard, type ExpiringDefault, type HawksCalendar, type HawksTradeRules, type RosPlayerValue, contractBoard, daysUntil, goingRate, pacificDay, parseHawksCalendar, parseTradeRules, rateSamples, seasonText, starterLine } from "@fa/planner";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq, inArray } from "drizzle-orm";
import { repoFile } from "./env";

export const HAWKS = "hawks";
export const CONTRACTS_ACTOR = "operations:contracts";
/** The starter line's rank per team (2 G, 2 F, C, FLEX). */
export const STARTERS_PER_TEAM = 6;
/** Fewest league contracts for a going rate. */
export const RATE_MIN_CONTRACTS = 30;

export interface FrontOffice {
  competeSeason: number;
  goingRate: "league";
  expiringDefault: ExpiringDefault;
  reminders: { daysBefore: number[]; push: boolean; todo: boolean };
  /** The free-agent suggestions (Kyle, Oct 28 2026; docs/FREE-AGENTS.md). */
  freeAgents?: { perList: number; push: "would-start" | "never"; gLeagueClaimsInSeason: boolean };
  /** The league's Slack as data (Kyle, Oct 28 2026; docs/SLACK-INTEL.md). */
  slack?: { connection: "user-token"; channels: "all"; dms: boolean; draft: boolean; push: boolean; days: number };
  /** How trade ideas think (Kyle, Oct 31 2026; docs/TRADE-BRAINSTORM.md). */
  trades?: HawksTradeRules;
}

export function frontOfficeConfig(): FrontOffice {
  const raw = JSON.parse(readFileSync(repoFile("leagues/hawks/front-office.json"), "utf8")) as Partial<FrontOffice>;
  if (typeof raw.competeSeason !== "number" || !raw.expiringDefault || !raw.reminders) throw new Error("leagues/hawks/front-office.json: competeSeason, expiringDefault and reminders are required");
  const trades = raw.trades ? parseTradeRules(raw.trades, raw.trades.weights?.length ?? 0) : undefined;
  return { competeSeason: raw.competeSeason, goingRate: "league", expiringDefault: raw.expiringDefault, reminders: raw.reminders, ...(raw.freeAgents ? { freeAgents: raw.freeAgents } : {}), ...(raw.slack ? { slack: raw.slack } : {}), ...(trades ? { trades } : {}) };
}

/** A team's values as `hawksTeamValues` / the plan carry them (only what the board reads). */
export interface TeamValuesLike {
  teamId?: string;
  teamName?: string;
  ros?: ReadonlyArray<Pick<RosPlayerValue, "id" | "name" | "gamesRemaining" | "perGame" | "pPlay" | "ros">>;
  players?: ReadonlyArray<{ id: string; name: string }>;
  dynasty?: { currentSeason: number; values: ReadonlyArray<{ id: string; name: string; age?: number; later: number[]; flags: string[] }> };
}

/** This season's pace on the 82-game scale: rest-of-season points per remaining team game × 82. */
export function seasonPace(r: Pick<RosPlayerValue, "gamesRemaining" | "perGame" | "pPlay" | "ros">): number {
  return r.gamesRemaining > 0 ? (r.ros / r.gamesRemaining) * 82 : r.perGame * r.pPlay * 82;
}

/** Every player's values by season: this season's pace, then the dynasty curve's later seasons. */
export function boardValues(v: TeamValuesLike): BoardValue[] {
  const ids = new Map<string, string>();
  for (const p of v.players ?? []) ids.set(p.id, p.name);
  for (const r of v.ros ?? []) ids.set(r.id, r.name);
  for (const d of v.dynasty?.values ?? []) if (!ids.has(d.id)) ids.set(d.id, d.name);
  return [...ids].map(([id, name]) => {
    const r = v.ros?.find((x) => x.id === id);
    const d = v.dynasty?.values.find((x) => x.id === id);
    return { id, name, ...(d?.age !== undefined ? { age: d.age } : {}), seasons: [r ? seasonPace(r) : 0, ...(d?.later ?? [])], ...(d?.flags.length ? { flags: d.flags } : {}) };
  });
}

/** "Los Angeles Clippers" and "LA Clippers" are one franchise (as in the sweep). */
const franchiseKey = (s: string) => s.toLowerCase().replace(/^los angeles clippers$/, "la clippers").replace(/[^a-z0-9]/g, "");

export interface ContractsSnapshot extends ContractBoard {
  generatedAt: string;
  frontOffice: FrontOffice;
  sources: { myTeamAt: string; rostersAt?: string; valuesAt?: string; valuesFrom: "hawks-league" | "hawks-plan" | "none" };
  calendar?: HawksCalendar;
}

export interface BoardBuildInput {
  now: Date;
  page: FodsCapPage;
  myTeamAt: Date;
  /** Kyle's own values (his team's entry in the league map, or the plan's). */
  mine?: TeamValuesLike;
  /** Every team's values tonight (the league map's), for the starter line and the rate. */
  league?: { values: Record<string, TeamValuesLike>; myTeamId: string; at: Date };
  valuesFrom: ContractsSnapshot["sources"]["valuesFrom"];
  rosters?: { page?: FodsRostersPage; error?: string; at: Date };
  ruleset: Ruleset;
  calendar?: HawksCalendar;
  fo: FrontOffice;
  /** NBA_SEASON when no values carry one (2027 = 2026-27). */
  season: number;
}

export function buildBoardSnapshot(input: BoardBuildInput): ContractsSnapshot {
  const { page, fo } = input;
  const currentSeason = input.mine?.dynasty?.currentSeason ?? input.season;
  const k = Math.max(0, fo.competeSeason - currentSeason);
  const competeText = seasonText(fo.competeSeason);
  // The starter line: every valued player in the league that season, 6 per team read.
  let line: ReturnType<typeof starterLine>;
  let starterNote: string | undefined;
  if (!input.league) starterNote = "no starter line yet: it comes from the nightly league map (after the 10:40 PM PT salary read)";
  else {
    const teams = Object.values(input.league.values);
    const all = teams.flatMap(boardValues);
    if (!teams.some((t) => t.dynasty?.values.length)) starterNote = "no starter line: tonight's league map has no dynasty values";
    else {
      line = starterLine(all, k, competeText, STARTERS_PER_TEAM * teams.length);
      if (!line) starterNote = `no starter line: fewer than ${STARTERS_PER_TEAM * teams.length} players valued for ${competeText}`;
    }
  }
  // The going rate: the league's standard contracts (FODS's Rosters page) against tonight's values, and mine.
  let rate: ReturnType<typeof goingRate>;
  let rateNote: string | undefined;
  const contracts = page.units.flatMap((u) => u.contracts);
  if (!input.rosters?.page) rateNote = `no league rate yet: FODS's Rosters page has not been read${input.rosters?.error ? ` (${input.rosters.error})` : ""}`;
  // The League Index cards show one season's salary and no contract type: rookie-scale and 2nd-round deals (set by the
  // CBA, not the market) cannot be told from standard ones, and a rate with them in it would be guessed.
  else if (input.rosters.page.layout === "cards") rateNote = "no league rate: FODS's Rosters page shows each player's salary for this season only, without the contract type, so rookie-scale and 2nd-round deals cannot be left out";
  else if (!input.league) rateNote = "no league rate yet: it needs the nightly league map's values";
  else {
    const teams = Object.entries(input.league.values).map(([teamId, v]) => {
      if (teamId === input.league!.myTeamId) return { contracts, values: boardValues(v) };
      const block = input.rosters!.page!.teams.find((t) => franchiseKey(t.name) === franchiseKey(v.teamName ?? ""));
      return { contracts: block?.contracts ?? [], values: boardValues(v) };
    });
    const samples = rateSamples(teams);
    rate = goingRate(samples, page.season ?? seasonText(currentSeason), RATE_MIN_CONTRACTS);
    rateNote = rate
      ? `${rate.n} standard contracts across the league; FODS's Rosters page parser is not yet checked on a real page, so treat the rate with care`
      : `no league rate: ${samples.length} league contracts matched a value (${RATE_MIN_CONTRACTS} needed) or salary did not rise with value`;
  }
  const board = contractBoard({
    date: pacificDay(input.now),
    currentSeason,
    competeSeason: fo.competeSeason,
    expiringDefault: fo.expiringDefault,
    contracts,
    values: input.mine ? boardValues(input.mine) : [],
    ...(rate ? { rate } : {}),
    ...(rateNote ? { rateNote } : {}),
    ...(line ? { starterLine: line } : {}),
    ...(starterNote ? { starterNote } : {}),
    ...(input.calendar ? { calendar: input.calendar } : {}),
    ...(input.ruleset.cap ? { cap: input.ruleset.cap } : {}),
    ...(page.units.find((u) => u.unit === "active")?.totals ? { fodsTotals: page.units.find((u) => u.unit === "active")!.totals } : {}),
  });
  return {
    ...board,
    generatedAt: input.now.toISOString(),
    frontOffice: fo,
    sources: { myTeamAt: input.myTeamAt.toISOString(), ...(input.rosters ? { rostersAt: input.rosters.at.toISOString() } : {}), ...(input.league ? { valuesAt: input.league.at.toISOString() } : {}), valuesFrom: input.valuesFrom },
    ...(input.calendar ? { calendar: input.calendar } : {}),
  };
}

async function latestPayload<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

/**
 * Builds and saves the board from the latest reads; `league` is tonight's map when the sweep calls it, else the
 * newest `hawks-league` snapshot (and the newest plan for Kyle's values when there is no map). Undefined without a
 * FODS read (no salaries, no board).
 */
export async function refreshContractBoard(db: Db, deps: { now: Date; ruleset: Ruleset; season: number; league?: BoardBuildInput["league"]; fo?: FrontOffice; calendar?: HawksCalendar }): Promise<ContractsSnapshot | undefined> {
  const cap = await latestPayload<{ page: FodsCapPage }>(db, "fods-my-team");
  if (!cap) return undefined;
  const rostersRead = await latestPayload<{ page?: FodsRostersPage; error?: string }>(db, "fods-rosters");
  let league = deps.league;
  if (!league) {
    const l = await latestPayload<{ myTeamId: string; values: Record<string, TeamValuesLike> }>(db, "hawks-league");
    if (l) league = { values: l.payload.values, myTeamId: l.payload.myTeamId, at: l.fetchedAt };
  }
  let mine: TeamValuesLike | undefined = league?.values[league.myTeamId];
  let valuesFrom: ContractsSnapshot["sources"]["valuesFrom"] = mine ? "hawks-league" : "none";
  if (!mine?.dynasty) {
    const plan = await latestPayload<Omit<TeamValuesLike, "players"> & { roster?: Array<{ id: string; name: string }> }>(db, "hawks-plan");
    if (plan && (plan.payload.dynasty || !mine)) {
      mine = { ros: plan.payload.ros, dynasty: plan.payload.dynasty, players: plan.payload.roster };
      valuesFrom = "hawks-plan";
    }
  }
  const calendar = deps.calendar ?? parseHawksCalendar(JSON.parse(readFileSync(repoFile("leagues/hawks/calendar.json"), "utf8")));
  const snap = buildBoardSnapshot({
    now: deps.now,
    page: cap.payload.page,
    myTeamAt: cap.fetchedAt,
    ...(mine ? { mine } : {}),
    ...(league ? { league } : {}),
    valuesFrom,
    ...(rostersRead ? { rosters: { ...rostersRead.payload, at: rostersRead.fetchedAt } } : {}),
    ruleset: deps.ruleset,
    calendar,
    fo: deps.fo ?? frontOfficeConfig(),
    season: deps.season,
  });
  await saveSnapshot(db, { leagueId: HAWKS, source: "fods", kind: "hawks-contracts", periodKey: snap.date, fetchedAt: deps.now, payload: snap });
  return snap;
}

// ---- Reminders: push + to-do (Kyle, Oct 28 2026) ----

export interface ReminderPush {
  title: string;
  body: string;
  /** The site page the push opens (the Cap tab). */
  path: string;
}

const SHORT_TITLE: Record<string, string> = { "final-year-extensions": "the extension deadline", "trade-deadline": "the trade deadline" };
const dayText = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const THREE_DAY = "3-day reminder";

function pushFor(deadline: { id: string; date: string; title: string }, daysLeft: number, lines: readonly string[], again: boolean): ReminderPush {
  const when = daysLeft === 0 ? "today" : daysLeft === 1 ? "tomorrow" : `in ${daysLeft} days`;
  const shown = lines.slice(0, 6);
  const more = lines.length - shown.length;
  return {
    title: `Hawks: ${SHORT_TITLE[deadline.id] ?? deadline.title} is ${dayText(deadline.date)} (${when})`,
    body: [...shown, ...(more > 0 ? [`and ${more} more`] : []), again ? "Still open on your to-do: decide, post on WordPress if you act, then Done or Skip." : "On your to-do: decide, post on WordPress if you act, then Done or Skip. The board is on the Cap tab."].join("\n"),
    path: "/l/hawks/cap",
  };
}

/**
 * The reminders for every deadline on the latest board: rows and the first push from `daysBefore`'s largest, the
 * second push from its smallest; rows of a passed deadline expire, and a row whose player left the board's list is
 * cancelled. Safe to run many times a day: the ledger's idempotency key and the 3-day note make each step happen once.
 */
export async function contractReminders(db: Db, deps: { now: Date; notify: (p: ReminderPush) => Promise<void> }): Promise<{ created: number; pushes: number; expired: number; cancelled: number }> {
  const out = { created: 0, pushes: 0, expired: 0, cancelled: 0 };
  const latest = await latestPayload<ContractsSnapshot>(db, "hawks-contracts");
  if (!latest) return out;
  const board = latest.payload;
  const fo = board.frontOffice;
  if (!fo.reminders.todo && !fo.reminders.push) return out;
  const today = pacificDay(deps.now);
  const first = Math.max(...fo.reminders.daysBefore);
  const second = Math.min(...fo.reminders.daysBefore);
  const open = await db
    .select({ id: actions.id, payload: actions.payload, periodKey: actions.periodKey, explanation: actions.explanation })
    .from(actions)
    .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "contract"), eq(actions.status, "alerted")));
  const payloadOf = (p: unknown) => (p ?? {}) as { deadline?: string; player?: string };

  // Rows of a deadline now past expire (only the board's deadline rows: a drafted signing is a contract row too).
  for (const r of open.filter((x) => payloadOf(x.payload).deadline)) {
    const date = r.periodKey.replace(/^\d{4}-(?=\d{4}-)/, "");
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && daysUntil(today, date) < 0) {
      const t = await transition(db, { actionId: r.id, from: "alerted", to: "expired", actor: CONTRACTS_ACTOR, note: `the deadline (${date}) passed` });
      if (t.ok) out.expired++;
    }
  }

  for (const d of board.deadlines) {
    const daysLeft = daysUntil(today, d.date);
    if (daysLeft < 0 || daysLeft > first) continue;
    const created: string[] = [];
    for (const item of d.items) {
      const summary = item.text;
      const recorded = await recordIntent(db, {
        leagueId: HAWKS,
        period: { season: board.currentSeason, date: d.date },
        type: "contract",
        payload: { deadline: d.id, player: item.cardId },
        actor: CONTRACTS_ACTOR,
        note: `the contracts board's ${first}-day reminder`,
        explanation: { summary, todo: "Decide; if you act, post it on WordPress (an extension through his agent first), then tap Done. Skip if you let it pass.", deadline: { id: d.id, date: d.date, title: d.title }, call: item.call, name: item.name },
      });
      if (recorded.created) {
        await transition(db, { actionId: recorded.action.id, from: "proposed", to: "alerted", actor: CONTRACTS_ACTOR, note: "on Kyle's to-do (by hand: Done / Skip)" });
        created.push(recorded.action.id);
        out.created++;
      } else if (recorded.action.status === "alerted" && (recorded.action.explanation as { summary?: string } | null)?.summary !== summary) {
        // The board's call changed since the row went up: the to-do shows today's text.
        await db.update(actions).set({ explanation: { ...((recorded.action.explanation as object) ?? {}), summary } }).where(and(eq(actions.id, recorded.action.id), eq(actions.status, "alerted")));
      }
    }
    // A player no longer on this deadline's list (traded, extended, the call changed): his open row is cancelled.
    const keep = new Set(d.items.map((i) => i.cardId));
    for (const r of open.filter((x) => payloadOf(x.payload).deadline === d.id && !keep.has(payloadOf(x.payload).player ?? ""))) {
      const t = await transition(db, { actionId: r.id, from: "alerted", to: "cancelled", actor: CONTRACTS_ACTOR, note: "no longer on the contracts board's list for this deadline" });
      if (t.ok) out.cancelled++;
    }
    const rows = await db
      .select({ id: actions.id, explanation: actions.explanation })
      .from(actions)
      .where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "contract"), eq(actions.status, "alerted"), eq(actions.periodKey, `${board.currentSeason}-${d.date}`)));
    const lines = (ids: readonly string[]) => rows.filter((r) => ids.includes(r.id)).map((r) => (r.explanation as { summary?: string } | null)?.summary ?? "");
    if (created.length) {
      if (daysLeft <= second) for (const id of created) await recordNote(db, { actionId: id, status: "alerted", actor: CONTRACTS_ACTOR, note: THREE_DAY });
      if (fo.reminders.push) {
        await deps.notify(pushFor(d, daysLeft, lines(created), false));
        out.pushes++;
      }
    } else if (daysLeft <= second && rows.length) {
      const noted = rows.length
        ? new Set(
            (await db.select({ actionId: actionEvents.actionId }).from(actionEvents).where(and(inArray(actionEvents.actionId, rows.map((r) => r.id)), eq(actionEvents.note, THREE_DAY)))).map((e) => e.actionId),
          )
        : new Set<string>();
      const due = rows.filter((r) => !noted.has(r.id)).map((r) => r.id);
      for (const id of due) await recordNote(db, { actionId: id, status: "alerted", actor: CONTRACTS_ACTOR, note: THREE_DAY });
      if (due.length && fo.reminders.push) {
        await deps.notify(pushFor(d, daysLeft, lines(due), true));
        out.pushes++;
      }
    }
  }
  return out;
}
