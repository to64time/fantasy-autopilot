/**
 * Trade inquiries on Slack in the worker (Kyle, Dec 1 2026, multiple choice: "Counters for inquiries", "DMs only", "3
 * versions + theirs", "Notify me, post nothing"; docs/SLACK-INTEL.md → Trade inquiries). After each rebuild of the
 * league talk, `inquiriesIn` reads the DMs that ask about one of Kyle's players without offering anything
 * (`@fa/planner` `detectInquiries`, on tonight's league map). When the hourly read has one to notify, `inquiryPushes`
 * builds the brainstorm's input from the stored reads (the `hawks-league` snapshot's values and map, FODS's My Team and
 * Rosters pages, the talk, Kyle's reactions: `brainstormInput`, as the nightly brainstorm reads them), the counters for
 * each player asked about (`inquiryCounters`), the lead counter's lottery effect on last night's finish odds, and the
 * contracts board's call on the player. Kyle's own notification only: nothing goes to Slack, FODS or Fantrax.
 */
import type { FodsCapPage, FodsRostersPage } from "@fa/connector-fods";
import { type Db, snapshots } from "@fa/db";
import { easternDay } from "@fa/ingest";
import { type BrainstormInput, type CounterVersion, type InquiryCounter, type InquiryPush, type LeagueTalk, type MarketTrade, type SalaryBook, type TradeInquiry, detectInquiries, fodsPayroll, inquiryCounters, myFodsBook, inquiryPush, leadCounter, teamShortName } from "@fa/planner";
import { type FinishSnapshot, FINISH_KIND, lotteryAlertLines } from "@fa/planner/nba-finish-odds";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq } from "drizzle-orm";
import { brainstormInput, franchiseKey, freshSalaryRead, latestPickLedger, staleSalaryNote, tradeReactions } from "./hawks-brainstorm";
import { frontOfficeConfig } from "./hawks-contracts";
import { ideaLotteries } from "./hawks-finish";
import { hawksDpeInForce } from "./hawks-dpe";
import { hawksConfig } from "./hawks";
import { type HawksLeagueSnapshot, partnerBook, teamAssets, withResign } from "./hawks-league";
import { offerTeams } from "./hawks-offers";
import { leagueMarketTrades, tradePasses } from "./trade-market";

const HAWKS = "hawks";
/** Inquiry pushes per read at most, beside the offers' and League talk's own caps (the rest wait for the next read). */
export const MAX_INQUIRY_PUSHES = 3;

async function latest<T>(db: Db, kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, kind))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row ? { payload: row.payload as T, fetchedAt: row.fetchedAt } : undefined;
}

/** The inquiries among the talk's posts, on tonight's league map (never a post already read as an offer). */
export function inquiriesIn(talk: LeagueTalk, league: Pick<HawksLeagueSnapshot, "values" | "map" | "myTeamId">, nicknames: Record<string, string> = {}): TradeInquiry[] {
  return detectInquiries(talk.posts, { myTeamId: league.myTeamId, teams: offerTeams(league), nicknames, offers: talk.offers ?? [] });
}

/**
 * The brainstorm's input from the stored reads, as the nightly sweep builds it (salary is checked, not weighed: the
 * going rate is the contracts board's, read at night). Undefined, with the reason, without the Hawks' dynasty values or
 * Kyle's trade rules.
 */
export async function inquiryInput(db: Db, league: HawksLeagueSnapshot, deps: { now: Date; ruleset: Ruleset; talk?: LeagueTalk }): Promise<{ input?: BrainstormInput; note?: string }> {
  const rules = frontOfficeConfig().trades;
  if (!rules) return { note: "no trade rules in front-office.json" };
  const values = Object.values(league.values);
  const mine = league.values[league.myTeamId];
  if (!mine) return { note: "the Hawks are not on the league map" };
  const seasons = league.window?.seasons ?? 5;
  const [capRead, rostersRead, finish, pickLedger] = await Promise.all([
    latest<{ page: FodsCapPage }>(db, "fods-my-team"),
    latest<{ page?: FodsRostersPage }>(db, "fods-rosters"),
    latest<FinishSnapshot>(db, FINISH_KIND),
    latestPickLedger(db, deps.now).catch(() => undefined),
  ]);
  // A read over 72 hours old checks nothing (audit D-17), as the nightly sweep reads them.
  const page = freshSalaryRead(capRead, deps.now)?.payload.page;
  const rostersPage = freshSalaryRead(rostersRead, deps.now)?.payload.page;
  const salariesStale = staleSalaryNote({ "My Team": capRead, "Rosters page": rostersRead?.payload.page ? rostersRead : undefined }, deps.now);
  // FODS's own count (its space to the lines), as the nightly brainstorm reads it (Kyle's "Payroll fix", Dec 3 2026).
  const myPayroll = page && deps.ruleset.cap ? fodsPayroll(page, deps.ruleset.cap) : page?.payroll;
  // The mid-level as FODS shows it and an approved DPE until the deadline (Kyle, Dec 5 2026), as the nightly sweep reads them.
  const dpe = await hawksDpeInForce(db, { today: easternDay(deps.now), season: deps.ruleset.cap?.season });
  const myBook: SalaryBook | undefined = page && myPayroll !== undefined ? myFodsBook(page, { team: mine.teamName, payroll: myPayroll, mainRoster: mine.players.filter((p) => p.status === "active" || p.status === "reserve").length, ...(dpe ? { dpe } : {}) }) : undefined;
  const bookFor = (teamId: string): SalaryBook | undefined => {
    const v = league.values[teamId];
    const block = v && rostersPage?.teams.find((t) => franchiseKey(t.name) === franchiseKey(v.teamName));
    return v && block ? partnerBook(v, block) : undefined;
  };
  const input = brainstormInput({
    now: deps.now,
    date: easternDay(deps.now),
    ruleset: deps.ruleset,
    rules,
    values,
    myTeamId: league.myTeamId,
    map: league.map,
    // Re-sign or walk as last night's ideas counted it (build C; none on snapshots before it).
    assets: (v) => withResign(teamAssets(v, seasons), league.resign),
    ...(page ? { capRead: { payload: { page } } } : {}),
    ...(rostersPage ? { rostersPage } : {}),
    ...(deps.talk ? { talk: deps.talk } : {}),
    ...(myBook ? { myBook } : {}),
    bookFor,
    ...(salariesStale ? { salariesStale } : {}),
    decay: league.window?.decay ?? 0.9,
    gamesLeft: Math.max(0, ...mine.ros.map((r) => r.gamesRemaining)),
    reactions: await tradeReactions(db),
    // What the asks learn from (Kyle, Dec 8 2026: "Apply all five fixes"): the league's trades and the passes.
    ...(await marketAndPasses(db, deps)),
    // Protected picks and swaps, as the nightly ideas offer them (Kyle, Dec 21 2026).
    pickTerms: { fit: hawksConfig().dynastyFit, ...(finish ? { finish: finish.payload } : {}), ...(pickLedger ? { ledger: pickLedger } : {}) },
  });
  return input ? { input } : { note: "no dynasty values for the Hawks on the league map" };
}

/** The league's real trades and the passes, for a counter priced as the nightly ideas are; none when the read fails. */
async function marketAndPasses(db: Db, deps: { now: Date; talk?: LeagueTalk }): Promise<{ market?: MarketTrade[]; passes?: Record<string, number> }> {
  try {
    // hawks-slack imports this module: loaded here, at run time, so neither waits on the other.
    const { offerCloses, talkRows } = await import("./hawks-slack");
    const rows = deps.talk ? talkRows(deps.talk, await offerCloses(db), deps.now) : [];
    return { market: await leagueMarketTrades(db), passes: await tradePasses(db, rows) };
  } catch {
    return {};
  }
}

/** A card of the contracts board (`hawks-contracts`): the call on one of Kyle's players. */
export type BoardCard = { name: string; fantraxId?: string; call: string; brief?: string };
/** The board's call on a player of Kyle's as a phrase ("keeper, 1,021 now → 813 in 2029-30"); none without a card. */
export const boardCall = (cards: readonly BoardCard[], id: string): string | undefined => {
  const c = cards.find((x) => x.fantraxId === id);
  return c ? `${c.call.replace(/-/g, " ")}${c.brief ? `, ${c.brief}` : ""}` : undefined;
};
/** The contracts board's call on a player of Kyle's, as one line; none when the board has no card. */
const boardLine = (cards: readonly BoardCard[], id: string): string[] => {
  const call = boardCall(cards, id);
  return call ? [`Your contracts board: ${call}.`] : [];
};

export interface InquiryDue {
  q: TradeInquiry;
  /** A later post naming their players, after the inquiry itself was notified. */
  followUp?: { postId: string; at: string; text: string };
}

/**
 * The pushes for the inquiries due: the counters per player asked about, the lead counter's lottery effect (last
 * night's finish odds with their inputs; none before the first such night), the contracts board's call on each player.
 * The input is built once for them all.
 */
export async function inquiryPushes(db: Db, due: readonly InquiryDue[], league: HawksLeagueSnapshot, deps: { now: Date; ruleset: Ruleset; talk?: LeagueTalk; teams: ReadonlyArray<{ name: string }> }): Promise<{ pushes: InquiryPush[]; note: string }> {
  if (!due.length) return { pushes: [], note: "" };
  const notes: string[] = [];
  const { input, note } = await inquiryInput(db, league, deps);
  if (!input && note) notes.push(`no counters (${note})`);
  const [finish, board] = await Promise.all([latest<FinishSnapshot>(db, FINISH_KIND), latest<{ cards?: BoardCard[] }>(db, "hawks-contracts")]);
  const cards = board?.payload.cards ?? [];
  if (!finish?.payload.inputs) notes.push("lottery effect left out (no finish odds with their inputs yet)");
  const counted = new Map<string, InquiryCounter[]>();
  const pushes: InquiryPush[] = [];
  for (const d of due) {
    let counters = counted.get(d.q.id);
    if (!counters && input) {
      counters = d.q.players.map((p) => inquiryCounters(input, { teamId: d.q.teamId, focusId: p.id, theirIds: d.q.theirs.map((t) => t.id) })).filter((c): c is InquiryCounter => !!c);
      counted.set(d.q.id, counters);
    }
    const q: TradeInquiry = { ...d.q, ...(counters ? { counters } : { countersNote: `No counters: ${note ?? "not built"}.` }) };
    // The lead counter's lottery effect (the follow-up's: the version built on what they named).
    let lottery: string[] = [];
    const lead = counters?.map((c) => (d.followUp ? c.theirs : leadCounter(c))).find((v): v is CounterVersion => !!v);
    if (lead && finish?.payload.inputs) {
      try {
        const r = ideaLotteries({ finish: finish.payload, ruleset: deps.ruleset, trades: [{ key: "lead", teamId: q.teamId, give: lead.give, get: lead.get }], theirPicks: (id) => league.values[id]?.picks ?? [] });
        const view = r.byKey.get("lead");
        if (view) lottery = lotteryAlertLines(view, { theirShort: teamShortName(q.teamName, deps.teams) }).map((l, k) => (k === 0 ? l.replace(/^Lottery effect/, "Lottery effect of the lead counter") : l));
      } catch (e) {
        notes.push(`lottery effect failed (${(e as Error).message})`);
      }
    }
    const boardNotes = Object.fromEntries(q.players.map((p) => [p.id, boardLine(cards, p.id)]));
    pushes.push(inquiryPush(q, { teams: deps.teams, lottery, notes: boardNotes, ...(d.followUp ? { followUp: d.followUp } : {}) }));
  }
  return { pushes, note: notes.length ? `; inquiries: ${[...new Set(notes)].join("; ")}` : "" };
}
