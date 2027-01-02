/**
 * The Hawks' trade brainstorm in the worker (Kyle, Oct 31 2026; docs/TRADE-BRAINSTORM.md): built in the nightly
 * league sweep from the same reads as the League tab's ideas (every team's values and Fantrax picks, FODS's salaries,
 * the league map's timelines, the Slack talk) and Kyle's rules (`front-office.json` `trades`) and reactions
 * (`leagues.settings.tradeReactions`), saved as one `hawks-brainstorm` snapshot for the site's Brainstorm page; and the
 * Monday digest (9 AM PT run): the best ideas per tag, once a week. Nothing is sent anywhere but Kyle's own push.
 */
import type { FodsCapPage, FodsContract, FodsRostersPage, PickLedgerPage } from "@fa/connector-fods";
import { type Db, leagues, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { BRAINSTORM_TAGS, type Brainstorm, type BrainstormAsset, type BrainstormInput, type BrainstormTag, type BrainstormTeam, type HawksTradeRules, type LeagueTalk, type LeagueTeamView, type SalaryBook, type TradeReaction, brainstormLine, brainstormSalaryCheck, brainstormTrades, leagueScaleRank, nbaNameKey, pacificDay, pickSlotModelOf, seasonText, tradePickValues } from "@fa/planner";
import type { DynastyFit } from "@fa/models";
import type { FinishSnapshot } from "@fa/planner/nba-finish-odds";
import { DEFAULT_PICK_TERM_RULES, type PickTermAsset, type TermPick, protectedTerms, swapTerms } from "@fa/planner/nba-pick-terms";
import type { Ruleset } from "@fa/rules";
import { and, desc, eq } from "drizzle-orm";
import type { HawksTeamValues } from "./hawks";
import { franchiseKey, frontOfficeConfig } from "./hawks-contracts";

export const HAWKS = "hawks";
export const BRAINSTORM_KIND = "hawks-brainstorm";
/** FODS's Pick Ledger as the nightly salary read saves it (`readHawksPickLedger`). */
export const PICK_LEDGER_KIND = "fods-pick-ledger";
/** A ledger older than this is not used: a protection or swap agreed since would be missed. */
export const PICK_LEDGER_MAX_AGE_HOURS = 72;
/**
 * A FODS salary read (My Team, the Rosters page) older than this checks no trade: a trade or a signing since would be
 * missed, so the CBA's check is "unchecked", which keeps an idea from being pitched (audit D-17; the Pick Ledger's rule).
 */
export const SALARY_READ_MAX_AGE_HOURS = 72;

/** The read when it is fresh enough to check a trade against (`SALARY_READ_MAX_AGE_HOURS`); else undefined. */
export function freshSalaryRead<T extends { fetchedAt: Date }>(read: T | undefined, now: Date): T | undefined {
  return read && now.getTime() - read.fetchedAt.getTime() <= SALARY_READ_MAX_AGE_HOURS * 3_600_000 ? read : undefined;
}

/** Why the salaries go unchecked when a read is too old ("FODS's My Team read 2026-12-18 ..."); undefined when none is. */
export function staleSalaryNote(reads: Record<string, { fetchedAt: Date } | undefined>, now: Date): string | undefined {
  const old = Object.entries(reads).flatMap(([label, r]) => (r && !freshSalaryRead(r, now) ? [`${label} read ${r.fetchedAt.toISOString().slice(0, 10)}`] : []));
  return old.length ? `salaries unchecked: FODS's ${old.join(" and ")} is over ${SALARY_READ_MAX_AGE_HOURS} hours old, so no idea is pitched on it` : undefined;
}
export const DIGEST_KIND = "hawks-brainstorm-digest";

export interface BrainstormSnapshot extends Brainstorm {
  date: string;
  generatedAt: string;
  myTeamId: string;
  myName: string;
  rules: Pick<HawksTradeRules, "weights" | "untouchable" | "sell" | "withhold" | "maxPerSide"> & { perGroup: number };
  /** What the salary checks could use. */
  salaries: string;
  /**
   * Salary weighed (Kyle, Nov 22 2026: "add salary to the brainstorm too"; front-office.json `trades.salaryCost`): in
   * "shadow" the ideas keep tonight's versions and ranking, each version carrying its cost, and the ideas built and
   * ranked by the net are saved here beside them.
   */
  salaryIdeas?: Brainstorm["ideas"];
  /** The rate and the salaries known (the League tab's note), or why salary was not weighed. */
  salaryNote?: string;
}

const NOT_DEAL = new Set(["cap-hold", "qualifying-offer", "qo-extended", "ufa-year"]);
/** The last season of the deal itself (options in; cap holds and qualifying-offer years out). */
export function dealThrough(c: Pick<FodsContract, "years">): string | undefined {
  return c.years.filter((y) => y.salary !== null && !(y.kind && NOT_DEAL.has(y.kind))).at(-1)?.season;
}

/** "Los Angeles Clippers" and "LA Clippers" are one franchise (as in `hawks-league.ts` and on the site). */
// One definition (lib/hawks-contracts.ts); re-exported for this module's callers.
export { franchiseKey };

/**
 * My picks: FODS's (the Stepien lock is FODS's) when its My Team read lists any, else Fantrax's. An empty FODS list is
 * no reading, never "the Hawks own no picks" (audit BUG-174: FODS's My Team listed none from Nov 22 2026, and `??`
 * never fell back on an empty array).
 */
export function myPicksOf<F, P>(fodsPicks: readonly F[] | undefined, fantraxPicks: readonly P[] | undefined): readonly F[] | readonly P[] {
  return fodsPicks?.length ? fodsPicks : (fantraxPicks ?? []);
}

const pickId = (p: { year: number; round: 1 | 2; from: string }) => `pick:${p.year}|${p.round}|${p.from}`;
const pickName = (p: { year: number; round: 1 | 2; from: string }) => `${p.year} ${p.round === 1 ? "1st" : "2nd"} (${p.from})`;

export interface BuildContext {
  now: Date;
  date: string;
  ruleset: Ruleset;
  rules: HawksTradeRules;
  /** Every team's values, as the sweep reads them or as the `hawks-league` snapshot stores them. */
  values: readonly BrainstormValues[];
  myTeamId: string;
  map: readonly LeagueTeamView[];
  /** Each team's players as league assets (`teamAssets`: this season's rest of season, then the dynasty seasons). */
  assets: (v: BrainstormValues) => Array<{ id: string; name: string; kind: "player" | "pick"; values: number[]; note?: string; flags?: string[] }>;
  capRead?: { payload: { page: FodsCapPage } };
  rostersPage?: FodsRostersPage;
  talk?: LeagueTalk;
  myBook?: SalaryBook;
  bookFor: (teamId: string) => SalaryBook | undefined;
  /** Set when a FODS salary read was too old to check against (`staleSalaryNote`, audit D-17): the page says why. */
  salariesStale?: string;
  decay: number;
  gamesLeft: number;
  reactions: readonly TradeReaction[];
  /** Salary weighed, as the League tab's ideas weigh it (`salaryLookup`, the board's going rate, the mode). */
  salaryCost?: BrainstormInput["salaryCost"];
  salaryNote?: string;
  /**
   * Each player's deal end from the cap tables (`salaryLookup`'s `through`): the buyer screen's take-backs, expiring
   * first (build D, Dec 3 2026). Other teams' players have no deal end without it (the Rosters page has this season only).
   */
  through?: (id: string) => string | undefined;
  /** The league's real trades (`leagueMarketTrades`): what a first buys here (Kyle, Dec 8 2026, fix 5). */
  market?: BrainstormInput["market"];
  /** Passes per team and player (`tradePasses`): one lowers the price a step, two and no more pitches (fix 4). */
  passes?: BrainstormInput["passes"];
  /**
   * Protected picks and swaps (Kyle, Dec 21 2026; docs/TRADE-BRAINSTORM.md → Protected picks and swaps): the dynasty
   * fit, tonight's finish odds and FODS's pick ledger. No terms without the ledger (a pick already protected or in a
   * swap would look free); without the odds, none on this season's or next season's draft.
   */
  pickTerms?: { fit: DynastyFit; finish?: Pick<FinishSnapshot, "odds">; ledger?: PickLedgerPage };
}

/** What FODS's ledger says of one pick, for the ideas. */
export interface LedgerFlag {
  /** Protected, in a swap, frozen, a backup waiting on another pick, or terms the parser does not know: never offered plain, no new term on it. */
  encumbered: boolean;
  /** 🔒 STEPIEN: cannot go plain (a swap on it still can). */
  stepienLocked: boolean;
  /** The lottery's limits (CBA Pg. 10 (B)). */
  limit?: { noFirst: boolean; noTop?: number };
}

/** FODS's ledger by pick ("2027|1|NYK"). */
export function ledgerFlags(ledger: PickLedgerPage | undefined): Map<string, LedgerFlag> {
  const out = new Map<string, LedgerFlag>();
  for (const p of ledger?.picks ?? []) {
    const limit = p.parsed.find((t) => t.kind === "lottery-limit");
    const encumbered = p.swap || p.protected || p.frozen || p.parsed.some((t) => t.kind !== "none" && t.kind !== "lottery-limit") || (!p.tradeable && !p.stepien);
    out.set(`${p.year}|${p.round}|${p.from}`, { encumbered, stepienLocked: p.stepien, ...(limit?.kind === "lottery-limit" ? { limit: { noFirst: limit.noFirst, ...(limit.noTop !== undefined ? { noTop: limit.noTop } : {}) } } : {}) });
  }
  return out;
}

/** The newest ledger read with a page, when it is fresh enough to trust (`PICK_LEDGER_MAX_AGE_HOURS`). */
export async function latestPickLedger(db: Db, now: Date): Promise<PickLedgerPage | undefined> {
  const rows = await db
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, PICK_LEDGER_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(10);
  const r = rows.find((x) => (x.payload as { page?: PickLedgerPage }).page);
  return r && now.getTime() - r.fetchedAt.getTime() <= PICK_LEDGER_MAX_AGE_HOURS * 3_600_000 ? (r.payload as { page: PickLedgerPage }).page : undefined;
}

/** What the brainstorm reads of a team's values: the sweep's, or the `hawks-league` snapshot's. */
export type BrainstormValues = Pick<HawksTeamValues, "teamId" | "teamName" | "players" | "ros" | "dynasty" | "picks">;

/**
 * The brainstorm's input from tonight's reads (every team's players and picks with their values, salaries and the CBA's
 * check, Kyle's rules and reactions); undefined without dynasty values for the Hawks. The nightly brainstorm and the
 * inquiries' counters (`hawks-inquiries.ts`) read the same.
 */
export function brainstormInput(ctx: BuildContext): BrainstormInput | undefined {
  const mine = ctx.values.find((v) => v.teamId === ctx.myTeamId);
  if (!mine?.dynasty?.values.length) return undefined;
  const timelineOf = new Map(ctx.map.map((t) => [t.teamId, t.timeline]));
  // A pick's original team by its code: the Fantrax picks carry both.
  const teamOfCode = new Map<string, string>();
  for (const v of ctx.values) for (const p of v.picks ?? []) if (p.fromTeamId) teamOfCode.set(p.from, p.fromTeamId);
  const pickTable = mine.dynasty.picks;
  // A pick this season or next by its original team's rank on tonight's map (B2: firsts v1.3, seconds v1.4); else the round's.
  // (on the whole league's scale when the map is partial, as the map prices them: audit BUG-131)
  const rankOf = new Map(ctx.map.map((t) => [t.teamId, leagueScaleRank(t.nowRank, t.partial)]));
  // A pick after this season's draft: this draft's pick of its round, ×0.9 a year, never cut off at the window (Kyle's
  // card, Dec 22 2026: "Far-off picks count"; `tradePickValues`).
  const pickValues = (p: { year: number; round: 1 | 2; from: string; fromTeamId?: string }) =>
    tradePickValues(pickTable, mine.dynasty!.pickRanks, p, mine.dynasty!.currentSeason, rankOf.get(p.fromTeamId ?? teamOfCode.get(p.from) ?? ""));
  const ageOf = (v: BrainstormValues) => new Map((v.dynasty?.values ?? []).map((d) => [d.id, d.age]));
  const myContracts = ctx.capRead?.payload.page.units.flatMap((u) => u.contracts) ?? [];
  const contractFor = <T extends { name: string }>(contracts: readonly T[], name: string): T | undefined => {
    const hits = contracts.filter((c) => nbaNameKey(c.name) === nbaNameKey(name));
    return hits.length === 1 ? hits[0] : undefined;
  };
  const players = (v: BrainstormValues, salaryOf: (name: string) => { salary?: number | null; through?: string }): BrainstormAsset[] => {
    const ages = ageOf(v);
    // Fantrax's positions: the buyer screen's "fits their need" (build D).
    const positions = new Map(v.players.map((p) => [p.id, p.positions]));
    return ctx.assets(v).filter((a) => a.kind === "player").map((a) => {
      const age = ages.get(a.id);
      const pos = positions.get(a.id);
      const own = salaryOf(a.name);
      const through = own.through ?? ctx.through?.(a.id);
      return { ...a, ...(age !== undefined ? { age } : {}), ...(pos?.length ? { positions: pos } : {}), ...own, ...(through ? { through } : {}) };
    });
  };
  const myPlayers = players(mine, (name) => {
    const c = contractFor(myContracts, name);
    const through = c ? dealThrough(c) : undefined;
    return c ? { salary: c.salary, ...(through ? { through } : {}) } : {};
  });
  // My picks from FODS (the Stepien lock is FODS's), else Fantrax's (also when FODS lists none: audit BUG-174).
  const ownPicks: ReadonlyArray<{ year: number; round: 1 | 2; from: string; tradeable?: boolean }> = myPicksOf(ctx.capRead?.payload.page.picks, mine.picks);
  const pickAsset = (p: { year: number; round: 1 | 2; from: string }): BrainstormAsset => {
    const from = teamOfCode.get(p.from);
    const tl = from ? timelineOf.get(from) : undefined;
    return { id: pickId(p), name: pickName(p), kind: "pick" as const, values: pickValues(p), pick: { year: p.year, round: p.round, from: p.from, ...(tl ? { fromTimeline: tl } : {}) } };
  };
  // FODS's ledger (when read): a pick already protected, in a swap or frozen is never offered plain (its terms go with it).
  const flags = ledgerFlags(ctx.pickTerms?.ledger);
  const flagOf = (p: { year: number; round: 1 | 2; from: string }) => flags.get(`${p.year}|${p.round}|${p.from}`);
  const plainOk = (p: { year: number; round: 1 | 2; from: string }) => !flagOf(p)?.encumbered;
  const myPicks: BrainstormAsset[] = ownPicks.filter((p) => (!("tradeable" in p) || (p as { tradeable?: boolean }).tradeable !== false) && plainOk(p)).map(pickAsset);
  // Every pick in the coming draft, a Stepien-locked one too: players by next summer (the summer plan's roster).
  const draftees = ownPicks.filter((p) => p.year === mine.dynasty!.currentSeason).map(pickAsset);
  const talkOf = new Map((ctx.talk?.teams ?? []).map((t) => [t.teamId, t]));
  const needsOf = new Map(ctx.map.map((t) => [t.teamId, t.needs]));
  const teams: BrainstormTeam[] = ctx.values
    .filter((v) => v.teamId !== ctx.myTeamId)
    .map((v) => {
      const book = ctx.bookFor(v.teamId);
      // By franchise, as `bookFor` finds the same block ("LA Clippers" on one site, "Los Angeles Clippers" on the other: audit BUG-130).
      const block = ctx.rostersPage?.teams.find((t) => franchiseKey(t.name) === franchiseKey(v.teamName));
      const talk = talkOf.get(v.teamId);
      const team: BrainstormTeam = {
        teamId: v.teamId,
        name: v.teamName,
        timeline: timelineOf.get(v.teamId) ?? "middle",
        ...(block?.payroll !== undefined ? { payroll: block.payroll } : {}),
        players: players(v, (name) => {
          const c = book ? contractFor(book.contracts, name) : undefined;
          return c ? { salary: c.salary } : {};
        }),
        picks: (v.picks ?? []).filter(plainOk).map((p) => {
          const tl = p.fromTeamId ? timelineOf.get(p.fromTeamId) : undefined;
          return { id: pickId(p), name: pickName(p), kind: "pick" as const, values: pickValues(p), pick: { year: p.year, round: p.round, from: p.from, ...(tl ? { fromTimeline: tl } : {}) } };
        }),
        shopping: (talk?.shopping ?? []).map((s) => s.name),
        ...(talk?.openToAll ? { openToAll: true } : {}),
        ...(needsOf.get(v.teamId)?.length ? { needs: [...needsOf.get(v.teamId)!] } : {}),
      };
      return team;
    });
  const myOwned = ownPicks.map((p) => ({ year: p.year, round: p.round, from: p.from }));
  // Protected picks and swaps (Kyle, Dec 21 2026): theirs to us (their protected 1sts, swaps of their 1st with our
  // weakest), ours to them (our protected 1sts), valued on the fit and tonight's odds.
  const terms = pickTermsFor(ctx, { mine: mine as BrainstormValues & { dynasty: NonNullable<BrainstormValues["dynasty"]> }, ownPicks, flagOf, pickValues, teamOfCode, timelineOf });
  if (terms) {
    for (const t of teams) {
      const got = terms.theirs(t.teamId);
      if (got.length) t.pickTerms = got;
    }
  }
  // A team whose picks are not read has no list (never an empty one: the check would read that as owning no pick; audit B-43).
  const ownedOf = new Map(ctx.values.filter((v) => v.picks).map((v) => [v.teamId, v.picks!.map((p) => ({ year: p.year, round: p.round, from: p.from }))]));
  const teamNameOf = new Map(ctx.values.map((v) => [v.teamId, v.teamName]));
  const input: BrainstormInput = {
    me: { name: mine.teamName, players: myPlayers, picks: myPicks, draftees, ...(terms?.mine.length ? { pickTerms: terms.mine } : {}) },
    teams,
    rules: ctx.rules,
    decay: ctx.decay,
    gamesLeft: ctx.gamesLeft,
    // "This season" as the dynasty values count it, as the League tab does (audit BUG-098: the ruleset's fixed "2026-27"
    // would keep the compete index and the expiring list on last season after the rollover).
    currentSeason: seasonText(mine.dynasty.currentSeason),
    ...(ctx.ruleset.cap ? { apron2: ctx.ruleset.cap.bands.apron2, cap: ctx.ruleset.cap } : {}),
    // A side whose salaries are not read still carries its picks: the Stepien rule needs nothing else (audit BUG-123).
    salary: (teamId, give, get, withheld) => {
      const theirs = ctx.bookFor(teamId);
      const theirOwned = ownedOf.get(teamId);
      return brainstormSalaryCheck(
        ctx.ruleset,
        ctx.date,
        ctx.myBook ? { ...ctx.myBook, ownedPicks: myOwned } : { team: mine.teamName, contracts: [], ownedPicks: myOwned },
        theirs ? { ...theirs, ...(theirOwned ? { ownedPicks: theirOwned } : {}) } : theirOwned ? { team: teamNameOf.get(teamId) ?? teamId, contracts: [], ownedPicks: theirOwned } : undefined,
        give,
        get,
        withheld,
      );
    },
    reactions: ctx.reactions,
    // The approved DPE in force, as the books carry it: the pickup list (Kyle, Dec 6 2026: "Add a DPE pickup list").
    ...(ctx.myBook?.dpe ? { dpe: ctx.myBook.dpe } : {}),
    // The Pacific day of the run, not the snapshot's Eastern day (already tomorrow at the nightly run): "not now" hides
    // an idea for 14 nights, not 13 (audit BUG-125).
    date: pacificDay(ctx.now),
    // Kyle's compete season from front-office.json, so the "young player" filter and the Red Team / GM text follow it
    // (audit BUG-061) instead of the planner's default.
    competeSeason: frontOfficeConfig().competeSeason,
    ...(ctx.salaryCost ? { salaryCost: ctx.salaryCost } : {}),
    ...(ctx.market?.length ? { market: ctx.market } : {}),
    ...(ctx.passes ? { passes: ctx.passes } : {}),
  };
  return input;
}

type PickRef = { year: number; round: 1 | 2; from: string };

/**
 * The term assets of every team and the Hawks (`@fa/planner/nba-pick-terms`); undefined without the fit, the cap rules or
 * FODS's ledger, or when Kyle's rules turn both kinds off. Each pick a team owns on Fantrax tonight, flagged by the ledger.
 */
function pickTermsFor(
  ctx: BuildContext,
  o: {
    mine: BrainstormValues & { dynasty: NonNullable<BrainstormValues["dynasty"]> };
    ownPicks: ReadonlyArray<PickRef & { tradeable?: boolean }>;
    flagOf: (p: PickRef) => LedgerFlag | undefined;
    pickValues: (p: PickRef) => number[];
    teamOfCode: ReadonlyMap<string, string>;
    timelineOf: ReadonlyMap<string, LeagueTeamView["timeline"]>;
  },
): { theirs: (teamId: string) => BrainstormAsset[]; mine: BrainstormAsset[] } | undefined {
  const pt = ctx.pickTerms;
  const cap = ctx.ruleset.cap;
  const rules = ctx.rules.pickTerms ?? DEFAULT_PICK_TERM_RULES;
  if (!pt?.ledger || !cap || !(rules.protected || rules.swaps)) return undefined;
  const currentSeason = o.mine.dynasty.currentSeason;
  const finish = pt.finish;
  const limits = new Map<string, NonNullable<LedgerFlag["limit"]>>();
  for (const v of ctx.values) for (const p of v.picks ?? []) {
    const l = o.flagOf(p)?.limit;
    if (l) limits.set(`${p.year}|${p.round}|${p.from}`, l);
  }
  const model = pickSlotModelOf(pt.fit, currentSeason, {
    ...(finish ? { odds: (from: string, round: 1 | 2) => { const id = o.teamOfCode.get(from); const f = finish.odds.find((x) => x.teamId === id); return round === 1 ? f?.firstDist : f?.secondDist; } } : {}),
    limits,
  });
  // Without the odds a pick of this draft or the next would be valued as an even one: none of those.
  const firstYear = finish ? currentSeason : currentSeason + 2;
  const termPick = (p: PickRef & { tradeable?: boolean }): TermPick => {
    const f = o.flagOf(p);
    return { year: p.year, round: p.round, from: p.from, ...(f?.encumbered ? { encumbered: true } : {}), ...(f?.stepienLocked || p.tradeable === false ? { stepienLocked: true } : {}) };
  };
  const inWindow = (p: PickRef) => p.year >= firstYear;
  const opts = { model, cap, rules, plain: o.pickValues, weights: ctx.rules.weights, date: ctx.date };
  const asAsset = (a: PickTermAsset): BrainstormAsset => {
    const from = o.teamOfCode.get(a.pick.from);
    const tl = from ? o.timelineOf.get(from) : undefined;
    return { id: a.id, name: a.name, kind: "pick", values: a.values, pick: { ...a.pick, ...(tl ? { fromTimeline: tl } : {}) }, terms: a.terms, ...(a.note ? { note: a.note } : {}) };
  };
  const ours = o.ownPicks.map(termPick);
  const oursInWindow = ours.filter(inWindow);
  const valuesOf = new Map(ctx.values.map((v) => [v.teamId, v]));
  return {
    theirs: (teamId) => {
      const v = valuesOf.get(teamId);
      if (!v?.picks) return [];
      // Every pick they own goes in (the Stepien check reads them all); the terms kept are the window's.
      const all = v.picks.map(termPick);
      return [...protectedTerms(opts, all), ...swapTerms(opts, all.filter(inWindow), oursInWindow)].filter((a) => inWindow(a.pick)).map(asAsset);
    },
    mine: protectedTerms(opts, ours).filter((a) => inWindow(a.pick)).map(asAsset),
  };
}

/** The brainstorm from tonight's reads; undefined without dynasty values for the Hawks. */
export function buildBrainstorm(ctx: BuildContext): BrainstormSnapshot | undefined {
  const input = brainstormInput(ctx);
  const mine = ctx.values.find((v) => v.teamId === ctx.myTeamId);
  if (!input || !mine) return undefined;
  const brainstorm = brainstormTrades(input);
  // In shadow, the ideas built and ranked by my gain less the salary's cost, saved beside for Kyle to compare.
  const salaryIdeas = ctx.salaryCost && !ctx.salaryCost.rank ? brainstormTrades({ ...input, salaryCost: { ...ctx.salaryCost, rank: true } }).ideas : undefined;
  return {
    ...brainstorm,
    ...(salaryIdeas ? { salaryIdeas } : {}),
    ...(ctx.salaryNote ? { salaryNote: ctx.salaryNote } : {}),
    date: ctx.date,
    generatedAt: ctx.now.toISOString(),
    myTeamId: ctx.myTeamId,
    myName: mine.teamName,
    rules: { weights: ctx.rules.weights, untouchable: ctx.rules.untouchable, sell: ctx.rules.sell, withhold: ctx.rules.withhold, maxPerSide: ctx.rules.maxPerSide, perGroup: ctx.rules.delivery.digest.perGroup },
    salaries: ctx.salariesStale ?? (ctx.myBook ? (ctx.rostersPage ? `FODS: My Team and the League Index (${ctx.rostersPage.teams.length} teams${ctx.rostersPage.verified ? "" : ", not all checked out"})` : "FODS: My Team only; other teams' salaries unchecked") : "salaries unchecked (no FODS read yet)"),
  };
}

/** Kyle's reactions on the Brainstorm page, from the Hawks' settings. */
export async function tradeReactions(db: Db): Promise<TradeReaction[]> {
  const [row] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, HAWKS));
  return (row?.settings.tradeReactions ?? []) as TradeReaction[];
}

export async function saveBrainstorm(db: Db, snap: BrainstormSnapshot, now: Date): Promise<void> {
  await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: BRAINSTORM_KIND, periodKey: snap.date, fetchedAt: now, payload: snap });
}

const TAG_TITLE: Record<BrainstormTag, string> = { "trade-block": "On the trade block", "apron-2": "Over apron 2", contender: "Contenders for our vets", "sells-for-picks": "Our vets for picks" };

export interface DigestPush {
  title: string;
  body: string;
  path: string;
}

/**
 * The Monday digest (Kyle, Oct 31 2026: Monday about 9 AM PT, the top 3 per tag): from the Hawks run at or after the
 * hour on a Monday (Pacific), once that day, from a brainstorm built in the last two days.
 */
export async function brainstormDigest(db: Db, deps: { now: Date; rules: HawksTradeRules | undefined; notify: (p: DigestPush) => Promise<void> }): Promise<{ sent: boolean; reason?: string }> {
  const rules = deps.rules;
  if (!rules) return { sent: false, reason: "no trade rules" };
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long", hour: "numeric", hourCycle: "h23" }).formatToParts(deps.now).map((p) => [p.type, p.value]));
  if (parts.weekday?.toLowerCase() !== rules.delivery.digest.day || Number(parts.hour) < rules.delivery.digest.hourPt) return { sent: false, reason: "not the digest's day and hour" };
  const day = pacificDay(deps.now);
  const [done] = await db.select({ id: snapshots.id }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, DIGEST_KIND), eq(snapshots.periodKey, day))).limit(1);
  if (done) return { sent: false, reason: "already sent today" };
  const [row] = await db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, BRAINSTORM_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  if (!row || deps.now.getTime() - row.fetchedAt.getTime() > 2 * 86_400_000) return { sent: false, reason: "no brainstorm in the last two days" };
  const snap = row.payload as BrainstormSnapshot;
  const byKey = new Map(snap.ideas.map((i) => [i.key, i]));
  const lines: string[] = [];
  for (const tag of BRAINSTORM_TAGS) {
    const ideas = (snap.groups[tag] ?? []).map((k) => byKey.get(k)).filter((i): i is NonNullable<typeof i> => !!i);
    if (!ideas.length) continue;
    lines.push(`${TAG_TITLE[tag]}:`, ...ideas.map((i) => `· ${brainstormLine(i)}`));
  }
  if (!lines.length) return { sent: false, reason: "no ideas to send" };
  await deps.notify({ title: "Hawks: this week's trade ideas", body: [...lines, "Each in ask / expected / walk-away on the Brainstorm page; 👍 drafts the post, 👎 asks why."].join("\n"), path: "/l/hawks/brainstorm" });
  await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: DIGEST_KIND, periodKey: day, fetchedAt: deps.now, payload: { keys: Object.values(snap.groups).flat(), from: snap.date } });
  return { sent: true };
}
