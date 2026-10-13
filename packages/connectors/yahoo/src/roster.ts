/**
 * Read part: Yahoo team pages -> validated roster snapshots in canonical ids, through the same
 * builder the scrape and paste importers use. Reading all teams replaces the weekly manual import.
 */
import type { Period } from "@fa/core";
import { periodKey } from "@fa/core";
import { type ImportedPlayer, type RosterSnapshot, rosterFromRows } from "@fa/connector-manual";
import { type Db, type Action, actions, manualOverrides, snapshots, transition } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import type { PlayerIndex } from "@fa/players";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq, inArray } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { type FetchedPage, LoginRequiredError, type YahooBrowser, looksLikeLogin } from "./browser";
import { parseTeamPage, type TeamOverview, type YahooRosterRow } from "./team-page";
import { type IncomingOffer, offersFromTeamPage } from "./trades";
import { normalizeSlot } from "./roster-form";
import { type YahooLeagueRef, teamPageUrl } from "./urls";

/** Yahoo's team abbreviations as shown on the page -> our canonical codes (nflverse). */
export const YAHOO_TEAM_LABELS: Record<string, string> = {
  Ari: "ARI", Atl: "ATL", Bal: "BAL", Buf: "BUF", Car: "CAR", Chi: "CHI", Cin: "CIN", Cle: "CLE", Dal: "DAL",
  Den: "DEN", Det: "DET", GB: "GB", Hou: "HOU", Ind: "IND", Jax: "JAX", KC: "KC", LV: "LV", LAC: "LAC", LAR: "LA",
  Mia: "MIA", Min: "MIN", NE: "NE", NO: "NO", NYG: "NYG", NYJ: "NYJ", Phi: "PHI", Pit: "PIT", SF: "SF", Sea: "SEA",
  TB: "TB", Ten: "TEN", Was: "WAS",
};

export function rosterFromTeamPage(input: {
  leagueId: string;
  period: Period;
  rows: YahooRosterRow[];
  ruleset: Ruleset;
  index: PlayerIndex;
}): RosterSnapshot {
  return rosterFromRows({
    source: "yahoo-page",
    leagueId: input.leagueId,
    period: input.period,
    ruleset: input.ruleset,
    index: input.index,
    rows: input.rows.map((r) => ({
      slot: r.slot,
      name: r.name,
      yahooId: r.key,
      position: r.position?.split(",")[0],
      team: r.teamLabel ? YAHOO_TEAM_LABELS[r.teamLabel] : undefined,
      status: r.status,
      bye: r.bye,
      projected: r.projected,
      points: r.points,
    })),
  });
}

export interface TeamRead {
  team: number;
  url: string;
  fetchedAt: Date;
  snapshot: RosterSnapshot;
  rows: YahooRosterRow[];
  /** Record, rank, points for and waiver priority from the page header. */
  overview: TeamOverview;
  /** Trade offers pending on the page (read for our own team only), in canonical ids. */
  tradeOffers: IncomingOffer[];
}

export async function fetchTeamPage(browser: YahooBrowser, url: string): Promise<FetchedPage> {
  const page = await browser.get(url);
  if (looksLikeLogin(page)) throw new LoginRequiredError(url);
  if (page.status >= 400 || !page.html) throw new Error(`Yahoo returned ${page.status} for ${url}`);
  return page;
}

/** One team's roster for a week, straight from its Yahoo page. */
export async function readTeam(browser: YahooBrowser, input: {
  ref: Pick<YahooLeagueRef, "leagueId"> & Partial<Pick<YahooLeagueRef, "team">>;
  team: number;
  leagueId: string;
  period: Period;
  ruleset: Ruleset;
  index: PlayerIndex;
}): Promise<TeamRead> {
  const url = teamPageUrl(input.ref, input.team, input.period.week);
  const page = await fetchTeamPage(browser, url);
  const parsed = parseTeamPage(page.html);
  if (!parsed.rows.length) throw new Error(`No roster rows found at ${url}; is this a Yahoo team page?`);
  const snapshot = rosterFromTeamPage({ leagueId: input.leagueId, period: input.period, rows: parsed.rows, ruleset: input.ruleset, index: input.index });
  const tradeOffers = input.ref.team === input.team ? offersFromTeamPage(page.html, { ref: { leagueId: input.ref.leagueId, team: input.team }, index: input.index, rows: parsed.rows, mine: snapshot.players }).offers : [];
  return { team: input.team, url, fetchedAt: page.fetchedAt, snapshot, rows: parsed.rows, overview: { record: parsed.record, rank: parsed.rank, pointsFor: parsed.pointsFor, waiverPriority: parsed.waiverPriority }, tradeOffers };
}

/** Every team's roster, one page each, read one after another (no need to hurry Yahoo). */
export async function readLeagueRosters(browser: YahooBrowser, input: {
  ref: Pick<YahooLeagueRef, "leagueId"> & Partial<Pick<YahooLeagueRef, "team">>;
  teams: number[];
  leagueId: string;
  period: Period;
  ruleset: Ruleset;
  index: PlayerIndex;
}): Promise<TeamRead[]> {
  const out: TeamRead[] = [];
  for (const team of input.teams) out.push(await readTeam(browser, { ...input, team }));
  return out;
}

export interface ImportResult {
  snapshotId: string;
  teams: number;
  problems: Array<{ team: number; unresolved: RosterSnapshot["unresolved"]; violations: RosterSnapshot["violations"] }>;
  /** Players on our team whose slot differs from the previous import without a confirmed move of ours. */
  detectedOverrides: Array<{ playerId: string; from: string; to: string }>;
  /** Trade offers pending on our team page at import time (stored in the snapshot as `tradeOffers`). */
  tradeOffers: IncomingOffer[];
  /** Moves of ours the ledger had as alerted or reported done that this read of the team page shows: now confirmed. */
  confirmed: Array<{ actionId: string; type: Action["type"] }>;
}

/**
 * Does the roster as Yahoo shows it carry out this move? A lineup: every wanted slot. A pickup: the
 * added player is on the roster and the dropped one is gone. Anything else cannot be read off the page.
 */
export function moveShowsOnRoster(a: Pick<Action, "type" | "payload">, roster: readonly ImportedPlayer[]): boolean {
  const slot = new Map(roster.map((p) => [p.id, normalizeSlot(p.slot)]));
  const payload = (a.payload ?? {}) as { lineup?: Array<{ slot: string; playerId: string }>; add?: string | null; drop?: string | null };
  if (a.type === "set_lineup") {
    const wanted = payload.lineup ?? [];
    return wanted.length > 0 && wanted.every((w) => slot.get(w.playerId) === normalizeSlot(w.slot));
  }
  if (a.type === "add" || a.type === "add_drop" || a.type === "waiver_claim" || a.type === "drop") {
    const addOk = payload.add ? slot.has(payload.add) : a.type !== "add" && a.type !== "add_drop" && a.type !== "waiver_claim";
    const dropOk = payload.drop ? !slot.has(payload.drop) : a.type !== "drop";
    return addOk && dropOk;
  }
  return false;
}

/**
 * Rule 3: a move is confirmed only from the platform. The alert's Done tap records what Kyle said
 * (`reported_done`); a move still `alerted` may have been made without the tap. Either way, when the
 * team page shows the move, the ledger says `confirmed`, with the page and the read time as the ref.
 */
export async function confirmFromReadback(db: Db, input: { leagueId: string; periodKey: string; roster: readonly ImportedPlayer[]; url: string; fetchedAt: Date }): Promise<ImportResult["confirmed"]> {
  const rows = await db
    .select()
    .from(actions)
    .where(and(eq(actions.leagueId, input.leagueId), eq(actions.periodKey, input.periodKey), inArray(actions.status, ["alerted", "reported_done"])));
  const out: ImportResult["confirmed"] = [];
  for (const a of rows) {
    if (!moveShowsOnRoster(a, input.roster)) continue;
    const r = await transition(db, { actionId: a.id, from: a.status, to: "confirmed", actor: "verifier:yahoo-page", note: "the team page re-read shows the move", platformRef: `${input.url} @ ${input.fetchedAt.toISOString()}` });
    if (r.ok) out.push({ actionId: a.id, type: a.type });
  }
  return out;
}

/**
 * Read the league and save a "roster-import" snapshot the planner reads (same shape the manual tool
 * writes). Then compare our team with the previous import: a slot change the ledger did not make is
 * Kyle's and is recorded as a detected manual override for the period (Kyle's decision, Oct 10).
 */
export async function importRosters(db: Db, browser: YahooBrowser, input: {
  ref: YahooLeagueRef;
  teams: number[];
  leagueId: string;
  period: Period;
  ruleset: Ruleset;
  index: PlayerIndex;
  /** Canonical ids whose slot the ledger itself just changed (confirmed set_lineup payloads); not overrides. */
  ledgerMoved?: ReadonlySet<string>;
}): Promise<ImportResult> {
  const reads = await readLeagueRosters(browser, input);
  const previous = await latestImport(db, input.leagueId);
  const rosters: Record<string, ImportedPlayer[]> = {};
  const standings: Record<string, TeamOverview> = {};
  const problems: ImportResult["problems"] = [];
  const tradeOffers = reads.find((r) => r.team === input.ref.team)?.tradeOffers ?? [];
  for (const r of reads) {
    rosters[String(r.team)] = r.snapshot.players;
    standings[String(r.team)] = r.overview;
    if (!r.snapshot.ok) problems.push({ team: r.team, unresolved: r.snapshot.unresolved, violations: r.snapshot.violations.filter((v) => v.severity === "error") });
  }
  const pk = periodKey(input.period);
  const snapshotId = await saveSnapshot(db, {
    leagueId: input.leagueId,
    source: "yahoo-page",
    kind: "roster-import",
    periodKey: pk,
    fetchedAt: reads[reads.length - 1]?.fetchedAt ?? new Date(),
    payload: { rosters, standings, tradeOffers, urls: reads.map((r) => r.url) },
  });
  const detectedOverrides: ImportResult["detectedOverrides"] = [];
  const mine = rosters[String(input.ref.team)];
  const myRead = reads.find((r) => r.team === input.ref.team);
  // Moves the ledger was waiting on (alerted / reported done) that this page shows are confirmed now, and the
  // players they moved are not manual overrides.
  const confirmed = mine && myRead ? await confirmFromReadback(db, { leagueId: input.leagueId, periodKey: pk, roster: mine, url: myRead.url, fetchedAt: myRead.fetchedAt }) : [];
  const movedByLedger = new Set(input.ledgerMoved ?? []);
  if (confirmed.length) {
    const ids = new Set(confirmed.map((c) => c.actionId));
    for (const a of await db.select().from(actions).where(inArray(actions.id, [...ids]))) {
      const payload = (a.payload ?? {}) as { lineup?: Array<{ playerId: string }>; add?: string | null; drop?: string | null };
      for (const w of payload.lineup ?? []) movedByLedger.add(w.playerId);
      if (payload.add) movedByLedger.add(payload.add);
      if (payload.drop) movedByLedger.add(payload.drop);
    }
  }
  const before = previous?.periodKey === pk ? previous.rosters[String(input.ref.team)] : undefined;
  if (mine && before) {
    const prevSlot = new Map(before.map((p) => [p.id, p.slot]));
    for (const p of mine) {
      const was = prevSlot.get(p.id);
      if (was === undefined || was === p.slot || movedByLedger.has(p.id)) continue;
      detectedOverrides.push({ playerId: p.id, from: was, to: p.slot });
      await db
        .insert(manualOverrides)
        .values({ id: randomUUID(), leagueId: input.leagueId, periodKey: pk, kind: "detected", playerId: p.id, slot: p.slot, snapshotId, note: `seen ${was} -> ${p.slot} on Yahoo, not a ledger move` })
        .onConflictDoNothing();
    }
  }
  return { snapshotId, teams: reads.length, problems, detectedOverrides, tradeOffers, confirmed };
}

/** The latest roster import: when it was read, for which week, and the rosters (the executor's re-import check reads the first two). */
export async function latestImport(db: Db, leagueId: string): Promise<{ periodKey: string | null; fetchedAt: Date; rosters: Record<string, ImportedPlayer[]> } | undefined> {
  const rows = await db
    .select()
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "roster-import")))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const latest = rows[0];
  if (!latest) return undefined;
  return { periodKey: latest.periodKey, fetchedAt: new Date(latest.fetchedAt), rosters: (latest.payload as { rosters: Record<string, ImportedPlayer[]> }).rosters };
}
