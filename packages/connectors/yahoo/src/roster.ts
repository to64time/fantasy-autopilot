/**
 * Read part: Yahoo team pages -> validated roster snapshots in canonical ids, through the same
 * builder the scrape and paste importers use. Reading all teams replaces the weekly manual import.
 */
import type { Period } from "@fa/core";
import { periodKey } from "@fa/core";
import { type ImportedPlayer, type RosterSnapshot, moveShowsOnRoster, rosterFromRows } from "@fa/connector-manual";
import { type Db, type Action, actions, raiseException, resolveOpenExceptions, snapshots, transition } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import type { PlayerIndex } from "@fa/players";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { type FetchedPage, LoginRequiredError, PageUnavailableError, type YahooBrowser, isSignInPage, isTransientStatus } from "./browser";
import { parseTeamPage, type TeamOverview, type YahooRosterRow } from "./team-page";
import { type IncomingOffer, offersFromTeamPage } from "./trades";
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
      positions: r.position,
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

/**
 * A team page, or why not: a sure sign-in page throws LoginRequiredError (a signed-in error page also carries the top
 * bar's login.yahoo.com links, so only the strict test counts); an error status or a page without the roster tables
 * (Yahoo's "Something went wrong", maintenance or consent page) is a PageUnavailableError, which holds a move with its
 * approval kept; any other error status (a 404, a 400) is a plain error (the address or request is wrong).
 */
export async function fetchTeamPage(browser: YahooBrowser, url: string): Promise<FetchedPage> {
  const page = await browser.get(url);
  if (isSignInPage(page)) throw new LoginRequiredError(url);
  if (isTransientStatus(page.status)) throw new PageUnavailableError(`Yahoo returned ${page.status} for ${url}`);
  if (page.status >= 400) throw new Error(`Yahoo returned ${page.status} for ${url}`);
  if (!/statTable/.test(page.html)) throw new PageUnavailableError(`not a team page (no roster tables): ${url}`);
  return page;
}

/** How often the proof of a save is read (audit X-06), and the wait between tries. */
export const REREAD_TRIES = 3;
export const REREAD_WAIT_MS = 3_000;

/**
 * The team page read as the proof of a save just posted (audit X-06): tried up to three times, a few seconds apart,
 * before the write is called unverified. One slow or failed page load used to mark a saved lineup failed and hold the
 * league behind an `unverified-write` exception. Only the read is repeated, never the save; a sign-in page stops at
 * once (nothing gets past a login prompt).
 */
export async function fetchTeamPageAfterSave(browser: YahooBrowser, url: string, opts: { tries?: number; waitMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<FetchedPage> {
  const tries = Math.max(1, opts.tries ?? REREAD_TRIES);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    if (i > 0) await sleep(opts.waitMs ?? REREAD_WAIT_MS);
    try {
      return await fetchTeamPage(browser, url);
    } catch (e) {
      if (e instanceof LoginRequiredError) throw e;
      last = e;
    }
  }
  throw new Error(`${(last as Error).message} (read ${tries} times)`);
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
  // A page showing another week than the one asked for (a mistyped --week Yahoo answered with its own week) is never
  // stored as that week's roster (audit R-25). A page that does not say its week is read as before.
  if (parsed.week !== undefined && parsed.week !== input.period.week) throw new Error(`Yahoo shows week ${parsed.week} at ${url}, not week ${input.period.week}; nothing read`);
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
  /**
   * Players on our team whose slot differs from the previous import without a move of ours: logged by the pass, stored
   * nowhere (audit H-09). Once a lineup row exists for the week every roster player counts as moved by the ledger, so
   * this goes quiet; "keep Kyle's edits" is `mergeApprovedLineup`'s job, not this list's.
   */
  detectedOverrides: Array<{ playerId: string; from: string; to: string }>;
  /** Trade offers pending on our team page at import time (stored in the snapshot as `tradeOffers`). */
  tradeOffers: IncomingOffer[];
  /** Moves of ours the ledger had as alerted or reported done that this read of the team page shows: now confirmed. */
  confirmed: Array<{ actionId: string; type: Action["type"] }>;
  /** Teams whose rosters were carried over from the previous import instead of read again (`onlyMyTeam`). */
  carried: number[];
}

/**
 * My team's read must resolve at least this share of its rows (and at least one player), or the import is refused
 * (audit R-23). One or two unresolved rows (a rookie the crosswalk does not know yet, BUG-051) still save; a page whose
 * rows mostly fail (the wrong season's crosswalk, a slot label Yahoo renamed) would otherwise become the newest
 * import and read as an empty or short roster to every job after it.
 */
export const MIN_MY_TEAM_RESOLVED_SHARE = 0.75;
/** The (informational) exception a refused import opens; the next import that saves resolves it. */
export const ROSTER_IMPORT_REFUSED = "roster-import-refused";

/** The roster check lives with the import shapes (`@fa/connector-manual`); re-exported here for the executor and the tests. */
export { moveShowsOnRoster } from "@fa/connector-manual";

/**
 * Rule 3: a move is confirmed only from the platform. The alert's Done tap records what Kyle said
 * (`reported_done`); a move still `alerted` may have been made without the tap. Either way, when the
 * team page shows the move, the ledger says `confirmed`, with the page and the read time as the ref.
 */
export async function confirmFromReadback(db: Db, input: { leagueId: string; periodKey: string; roster: readonly ImportedPlayer[]; url: string; fetchedAt: Date; unresolved?: RosterSnapshot["unresolved"] }): Promise<ImportResult["confirmed"]> {
  const rows = await db
    .select()
    .from(actions)
    .where(and(eq(actions.leagueId, input.leagueId), eq(actions.periodKey, input.periodKey), inArray(actions.status, ["alerted", "reported_done"])));
  const out: ImportResult["confirmed"] = [];
  for (const a of rows) {
    // A read with unresolved rows cannot show a player gone (audit BUG-051): no drop or trade away is confirmed from it.
    if (!moveShowsOnRoster(a, input.roster, { unresolved: input.unresolved })) continue;
    const r = await transition(db, { actionId: a.id, from: a.status, to: "confirmed", actor: "verifier:yahoo-page", note: "the team page re-read shows the move", platformRef: `${input.url} @ ${input.fetchedAt.toISOString()}` });
    if (r.ok) out.push({ actionId: a.id, type: a.type });
  }
  return out;
}

/**
 * Read the league and save a "roster-import" snapshot the planner reads (same shape the manual tool
 * writes). Then compare our team with the previous import: a slot change the ledger did not make is
 * Kyle's and is returned as a detected manual override for the pass to log. Nothing is written to
 * `manual_overrides` any more: no planner, executor or page ever read that table (audit H-09).
 *
 * `onlyMyTeam` (after a confirmed lineup save, audit O-07): only my team's page is read; the other teams' rosters,
 * standings and unresolved rows are carried over from the previous import of the same week, each with its own read
 * time (`readAt` per team, `oldestReadAt` for the stale check). Without such an import every team is read.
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
  onlyMyTeam?: boolean;
}): Promise<ImportResult> {
  const pk = periodKey(input.period);
  const previous = await latestImport(db, input.leagueId);
  // Carried over only from an import of the same week that has every other team asked for.
  const others = input.teams.filter((t) => t !== input.ref.team);
  const carry = input.onlyMyTeam && previous?.periodKey === pk && input.teams.includes(input.ref.team) && others.every((t) => Array.isArray(previous.rosters[String(t)])) ? previous : undefined;
  const reads = await readLeagueRosters(browser, carry ? { ...input, teams: [input.ref.team] } : input);
  // No team read, or my own team missing: saved as the newest import, it read as an empty league to every job after
  // it (audit, Dec 1 2026; `tools/import-roster.ts` already refuses this, BUG-184).
  if (!reads.length) throw new Error("roster import: no team was read (check --teams); nothing saved");
  if (!reads.some((r) => r.team === input.ref.team)) throw new Error(`roster import: my team (${input.ref.team}) is not among the teams read (${reads.map((r) => r.team).join(", ")}); nothing saved`);
  // My team's rows read but none, or too few, resolved (audit R-23): refused like the two cases above, so the previous
  // import stays the newest and the stale-data alert speaks.
  const myRead = reads.find((r) => r.team === input.ref.team)!;
  const myResolved = myRead.snapshot.players.length;
  const myRows = myResolved + myRead.snapshot.unresolved.length;
  if (!myResolved || myResolved < Math.ceil(myRows * MIN_MY_TEAM_RESOLVED_SHARE)) {
    const message = `roster import: only ${myResolved} of my team's ${myRows} rows resolved to a player (check the season's crosswalk and Yahoo's slot labels); nothing saved`;
    // Told on the site's Exceptions page, without blocking: the earlier import stays in use.
    await raiseException(db, { leagueId: input.leagueId, kind: ROSTER_IMPORT_REFUSED, message: `${message}. The earlier import stays the newest one.`, dedupeOn: "roster import: only ", blocks: false });
    throw new Error(message);
  }
  await resolveOpenExceptions(db, input.leagueId, ROSTER_IMPORT_REFUSED, "a later import resolved my team's rows");
  const rosters: Record<string, ImportedPlayer[]> = {};
  const standings: Record<string, TeamOverview> = {};
  /** When each team's page was read (ISO): a carried team keeps the time of the import it came from. */
  const readAt: Record<string, string> = {};
  const carried: number[] = [];
  if (carry) {
    for (const t of others) {
      rosters[String(t)] = carry.rosters[String(t)]!;
      if (carry.standings?.[String(t)]) standings[String(t)] = carry.standings[String(t)]!;
      readAt[String(t)] = carry.readAt?.[String(t)] ?? carry.fetchedAt.toISOString();
      carried.push(t);
    }
  }
  // The rows each team's read could not resolve, kept beside the rosters: a player missing from `rosters` may be one of
  // them, so the graders reading this snapshot later never take his absence for a drop (audit BUG-051).
  const unresolved: Record<string, RosterSnapshot["unresolved"]> = {};
  if (carry) for (const t of others) if (carry.unresolved?.[String(t)]?.length) unresolved[String(t)] = carry.unresolved[String(t)]!;
  const problems: ImportResult["problems"] = [];
  const tradeOffers = reads.find((r) => r.team === input.ref.team)?.tradeOffers ?? [];
  for (const r of reads) {
    rosters[String(r.team)] = r.snapshot.players;
    standings[String(r.team)] = r.overview;
    readAt[String(r.team)] = r.fetchedAt.toISOString();
    if (r.snapshot.unresolved.length) unresolved[String(r.team)] = r.snapshot.unresolved;
    if (!r.snapshot.ok) problems.push({ team: r.team, unresolved: r.snapshot.unresolved, violations: r.snapshot.violations.filter((v) => v.severity === "error") });
  }
  const oldestReadAt = Object.values(readAt).sort()[0]!;
  const snapshotId = await saveSnapshot(db, {
    leagueId: input.leagueId,
    source: "yahoo-page",
    kind: "roster-import",
    periodKey: pk,
    fetchedAt: reads[reads.length - 1]?.fetchedAt ?? new Date(),
    payload: {
      rosters, standings, tradeOffers, urls: reads.map((r) => r.url), ...(Object.keys(unresolved).length ? { unresolved } : {}),
      // Only when teams were carried over: a full read's one `fetchedAt` already says when every page was read.
      ...(carried.length ? { readAt, oldestReadAt, carriedTeams: carried } : {}),
    },
  });
  const detectedOverrides: ImportResult["detectedOverrides"] = [];
  const mine = rosters[String(input.ref.team)];
  // Moves the ledger was waiting on (alerted / reported done) that this page shows are confirmed now, and the
  // players they moved are not manual overrides.
  const confirmed = mine && myRead ? await confirmFromReadback(db, { leagueId: input.leagueId, periodKey: pk, roster: mine, url: myRead.url, fetchedAt: myRead.fetchedAt, unresolved: myRead.snapshot.unresolved }) : [];
  const movedByLedger = new Set(input.ledgerMoved ?? []);
  // ...and so are the players of every move the ledger made or saw made this period: the executor's own confirmed
  // writes (submitted -> confirmed), moves Kyle reported done, and approved moves about to run.
  const addPayload = (a: { payload: unknown }) => {
    const payload = (a.payload ?? {}) as { lineup?: Array<{ playerId: string }>; add?: string | null; drop?: string | null };
    for (const w of payload.lineup ?? []) movedByLedger.add(w.playerId);
    if (payload.add) movedByLedger.add(payload.add);
    if (payload.drop) movedByLedger.add(payload.drop);
  };
  if (confirmed.length) for (const a of await db.select().from(actions).where(inArray(actions.id, confirmed.map((c) => c.actionId)))) addPayload(a);
  for (const a of await db.select().from(actions).where(and(eq(actions.leagueId, input.leagueId), eq(actions.periodKey, pk), inArray(actions.status, ["confirmed", "reported_done", "submitted"])))) addPayload(a);
  const before = previous?.periodKey === pk ? previous.rosters[String(input.ref.team)] : undefined;
  if (mine && before) {
    const prevSlot = new Map(before.map((p) => [p.id, p.slot]));
    for (const p of mine) {
      const was = prevSlot.get(p.id);
      if (was === undefined || was === p.slot || movedByLedger.has(p.id)) continue;
      detectedOverrides.push({ playerId: p.id, from: was, to: p.slot });
    }
  }
  return { snapshotId, teams: reads.length + carried.length, problems, detectedOverrides, tradeOffers, confirmed, carried };
}

/**
 * When the newest roster import was read and for which period: the stale check of every pass, without its rosters.
 * For an import that carried other teams over from an earlier one (`onlyMyTeam`), `fetchedAt` is the oldest page's read
 * time, so the re-import check still reads every team once the carried rosters are too old (audit O-07).
 */
export async function latestImportStamp(db: Db, leagueId: string): Promise<{ periodKey: string | null; fetchedAt: Date } | undefined> {
  const [row] = await db
    .select({ periodKey: snapshots.periodKey, fetchedAt: snapshots.fetchedAt, oldestReadAt: sql<string | null>`${snapshots.payload} ->> 'oldestReadAt'` })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "roster-import")))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  if (!row) return undefined;
  const oldest = row.oldestReadAt ? new Date(row.oldestReadAt) : undefined;
  return { periodKey: row.periodKey, fetchedAt: oldest && !Number.isNaN(oldest.getTime()) ? oldest : new Date(row.fetchedAt) };
}

/** The latest roster import: when it was saved, for which week, and the rosters (with the standings, unresolved rows and per-team read times it stored). */

export async function latestImport(db: Db, leagueId: string): Promise<{
  periodKey: string | null; fetchedAt: Date; rosters: Record<string, ImportedPlayer[]>;
  standings?: Record<string, TeamOverview>; unresolved?: Record<string, RosterSnapshot["unresolved"]>; readAt?: Record<string, string>;
} | undefined> {
  const rows = await db
    .select()
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, "roster-import")))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const latest = rows[0];
  if (!latest) return undefined;
  const payload = latest.payload as { rosters: Record<string, ImportedPlayer[]>; standings?: Record<string, TeamOverview>; unresolved?: Record<string, RosterSnapshot["unresolved"]>; readAt?: Record<string, string> };
  return { periodKey: latest.periodKey, fetchedAt: new Date(latest.fetchedAt), rosters: payload.rosters, standings: payload.standings, unresolved: payload.unresolved, readAt: payload.readAt };
}
