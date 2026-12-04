/**
 * Trade offers on Slack in the worker (Kyle, Nov 25 2026: "When this happens I would like to see the trade and all the
 * player contracts and/or draft picks"; docs/SLACK-INTEL.md → Trade offers). After each rebuild of the league talk,
 * `withOffers` reads the offers among its posts against tonight's league map (`@fa/planner` `detectTradeOffers`: the
 * two rosters and their Fantrax picks) and gives every player in them his FODS contract (`offerContracts`): the Hawks'
 * from My Team, then their cap table; the other team's from its cap table (every season: the monthly read, its kept
 * pages read again by today's parser), then the nightly Rosters page (this season only). The offers ride on the
 * `hawks-league-talk` snapshot, so the Trades page shows them without a table of their own. `offerPushFor` makes the one
 * push per offer post, with this season's salaries; `readSlack` sends it only for an offer that is new, under a day old
 * and not yet answered by Kyle. Kyle's own offers in his DMs are read the same way, with the same contracts (build E,
 * Dec 3 2026: `sent` and the conversations, `offerThreads`, for the open offers list). Reads only: nothing goes to Slack
 * or FODS from here.
 */
import { franchiseKey } from "./hawks-contracts";
import { type FodsCapPage, type FodsRostersPage, rereadCapTables } from "@fa/connector-fods";
import { type Db, snapshots } from "@fa/db";
import { type LeagueTalk, type OfferContractSource, type OfferPush, type OfferTeam, type OfferThread, type SentOffer, type TradeOffer, detectSentOffers, detectTradeOffers, offerContracts, offerPush, offerThreads, teamShortName } from "@fa/planner";
import { type FinishSnapshot, lotteryAlertLines, tradeFinishEffect, tradeLotteryView } from "@fa/planner/nba-finish-odds";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq } from "drizzle-orm";
import type { HawksLeagueSnapshot } from "./hawks-league";

const HAWKS = "hawks";
/** Offer pushes per run at most: their own cap, beside the 3 of League talk's (the rest wait on the Trades page). */
export const MAX_OFFER_PUSHES = 3;
/** An offer read more than a day after it was posted is not pushed: it is on the Trades page, and no longer news. */
export const OFFER_PUSH_MAX_AGE_MS = 24 * 3_600_000;

/** "LA Clippers" and "Los Angeles Clippers" are one franchise (as on the site and the cap tables). */

/** The league map's teams as the offer reader wants them: each roster (Fantrax ids), code and Fantrax picks. */
export function offerTeams(league: Pick<HawksLeagueSnapshot, "values" | "map">): OfferTeam[] {
  return Object.values(league.values).map((v) => {
    const shortName = league.map.find((m) => m.teamId === v.teamId)?.shortName;
    return { teamId: v.teamId, name: v.teamName, ...(shortName ? { shortName } : {}), players: v.players.map((p) => ({ id: p.id, name: p.name })), picks: (v.picks ?? []).map((p) => ({ year: p.year, round: p.round, from: p.from, ...(p.fromTeamId ? { fromTeamId: p.fromTeamId } : {}) })) };
  });
}

async function latest<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

type CapTables = { teams: Array<{ name: string; teamId: string; at?: string; page?: FodsCapPage; error?: string }>; html?: Record<string, string> };

const fromPage = (page: FodsCapPage) => page.units.flatMap((u) => u.contracts.map((c) => ({ name: c.name, unit: c.unit, salary: c.salary, years: c.years })));

/**
 * The offers in the talk with every player's contract: the other owners' to Kyle, and Kyle's own in his DMs (build E,
 * Dec 3 2026: `detectSentOffers`), with the trade conversations they make (`offerThreads`, the open offers list's rows).
 * Undefined when no post offers a trade either way. The cap tables are read only when there is an offer, and only the
 * pages of the teams in one are parsed again.
 */
export async function withOffers(db: Db, talk: LeagueTalk, league: HawksLeagueSnapshot, nicknames: Record<string, string> = {}): Promise<{ offers: TradeOffer[]; sent: SentOffer[]; threads: OfferThread[]; note: string } | undefined> {
  const teams = offerTeams(league);
  const offers = detectTradeOffers(talk.posts, { myTeamId: league.myTeamId, teams, nicknames });
  const sent = detectSentOffers(talk.posts, { myTeamId: league.myTeamId, teams, nicknames });
  if (!offers.length && !sent.length) return undefined;
  const [myTeam, rosters, capTables] = await Promise.all([latest<{ page: FodsCapPage }>(db, "fods-my-team"), latest<{ page?: FodsRostersPage; error?: string }>(db, "fods-rosters"), latest<CapTables>(db, "fods-cap-tables")]);
  const mine = teams.find((t) => t.teamId === league.myTeamId)!;
  const wanted = new Set([mine.name, ...offers.map((o) => o.teamName), ...sent.map((o) => o.teamName)].map(franchiseKey));
  const tables = capTables ? rereadCapTables(capTables.payload.teams.filter((t) => wanted.has(franchiseKey(t.name))), capTables.payload.html) : [];
  const tableOf = (name: string): OfferContractSource[] => {
    const t = tables.find((x) => (franchiseKey(x.name) === franchiseKey(name) || (x.page?.team && franchiseKey(x.page.team) === franchiseKey(name))) && x.page?.units.length && !x.error);
    return t?.page ? [{ source: "cap-table", at: t.at ?? capTables!.fetchedAt.toISOString(), contracts: fromPage(t.page) }] : [];
  };
  const rosterOf = (name: string): OfferContractSource[] => {
    const block = rosters?.payload.page?.teams.find((t) => franchiseKey(t.name) === franchiseKey(name));
    return block ? [{ source: "rosters", at: rosters!.fetchedAt.toISOString(), contracts: block.contracts.map((c) => ({ name: c.name, unit: c.unit, salary: c.salary, years: c.years })) }] : [];
  };
  const mySources: OfferContractSource[] = [...(myTeam?.payload.page ? [{ source: "my-team" as const, at: myTeam.fetchedAt.toISOString(), contracts: fromPage(myTeam.payload.page) }] : []), ...tableOf(mine.name), ...rosterOf(mine.name)];
  const withContracts = <T extends TradeOffer | SentOffer>(o: T): T => {
    const theirs = teams.find((t) => t.teamId === o.teamId)!;
    const c = offerContracts(o, { mine: mine.players, theirs: theirs.players }, { mine: mySources, theirs: [...tableOf(o.teamName), ...rosterOf(o.teamName)] });
    return { ...o, contracts: c.contracts, contractsNote: c.note };
  };
  const out = offers.map(withContracts);
  const sentOut = sent.map(withContracts);
  const threads = offerThreads(talk.posts, out, sentOut);
  const sources = [capTables ? `cap tables read ${capTables.fetchedAt.toISOString().slice(0, 10)}` : "no cap tables yet", rosters ? `Rosters page read ${rosters.fetchedAt.toISOString().slice(0, 10)}` : "no Rosters page yet"];
  return { offers: out, sent: sentOut, threads, note: `${out.length} trade offer${out.length === 1 ? "" : "s"}, ${sentOut.length} of Kyle's, ${threads.length} conversation${threads.length === 1 ? "" : "s"} (${sources.join(", ")})` };
}

/**
 * The lottery effect of an offer's first version for its push (Kyle, Nov 30 2026: "build the lottery effect into offer
 * alerts"): the season played out with and without it on last night's finish odds (`tradeFinishEffect`, as the Trades
 * page plays it), in a few lines. Empty, with the reason, when the finish odds or their inputs are not there yet.
 */
export function offerLotteryLines(
  offer: TradeOffer,
  input: { finish?: FinishSnapshot; ruleset: Ruleset; theirPicks: ReadonlyArray<{ year: number; round: 1 | 2; from: string; fromTeamId?: string; fromName?: string }>; teams: ReadonlyArray<{ name: string }>; sims?: number },
): { lines: string[]; note?: string } {
  const f = input.finish;
  if (!f?.inputs) return { lines: [], note: "no finish odds with their inputs yet" };
  const v = offer.versions[0];
  if (!v) return { lines: [], note: "the offer has no version" };
  const year = f.seasonEnds ? Number(f.seasonEnds.slice(0, 4)) : (f.picks[0]?.year ?? 0);
  const parse = (key: string) => {
    const [y, r, from] = key.split("|");
    return { year: Number(y), round: Number(r), from: from ?? "" };
  };
  const giveCodes = v.givePicks.map(parse).filter((p) => p.year === year && p.round === 1).map((p) => p.from);
  const getKeys = new Set(v.getPicks);
  const getFirsts = input.theirPicks.filter((p) => p.year === year && p.round === 1 && getKeys.has(`${p.year}|${p.round}|${p.from}`));
  const eff = tradeFinishEffect({ inputs: f.inputs, ruleset: input.ruleset, c: f.c, tau: f.tau, trade: { a: f.myTeamId, b: offer.teamId, aGives: v.give, bGives: v.get }, ...(input.sims ? { sims: input.sims } : {}) });
  const view = tradeLotteryView({ before: eff.before, after: eff.after, myTeamId: f.myTeamId, theirTeamId: offer.teamId, myFirsts: f.picks, giveCodes, getFirsts, year });
  return { lines: lotteryAlertLines(view, { theirShort: teamShortName(offer.teamName, input.teams), version: 1, versions: offer.capped?.of ?? offer.versions.length }) };
}

/** The offer's push, with this season's salary of each player named (his contract's first season, as FODS shows it). */
export function offerPushFor(offer: TradeOffer, teams: ReadonlyArray<{ name: string }>, lottery?: readonly string[]): OfferPush {
  const salary = (id: string) => {
    const c = offer.contracts?.find((x) => x.id === id);
    return c?.source ? (c.salary ?? c.years[0]?.salary ?? null) : undefined;
  };
  return offerPush(offer, { salaryOf: salary, teams, ...(lottery?.length ? { lottery } : {}) });
}
