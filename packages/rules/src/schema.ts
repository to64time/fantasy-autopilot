/**
 * The ruleset format. One ruleset = one league's rules for a span of time.
 * Every rule points back to the document it came from (`source`), so an interpreted
 * rule can always be checked against the original wording.
 */
import { z } from "zod";

export const RULESET_SCHEMA_ID = "fantasy-autopilot/ruleset@1" as const;

/** Where a rule came from: a source document id plus an optional section/page and quote. */
export const SourceRef = z.object({
  source: z.string().min(1),
  locator: z.string().optional(),
  quote: z.string().optional(),
  /** The reader's own note on the citation (why a number was chosen, what is still unverified); never a rule. */
  note: z.string().optional(),
});
export type SourceRef = z.infer<typeof SourceRef>;

/** A calendar date, "YYYY-MM-DD": the checks compare dates as strings, so any other spelling would compare wrongly (audit BUG-217). */
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const SourceDoc = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: z.enum(["platform-settings", "rulebook", "cba", "user-statement", "derived-data"]),
  url: z.string().optional(),
  capturedAt: z.string().min(1),
  note: z.string().optional(),
});
export type SourceDoc = z.infer<typeof SourceDoc>;

/**
 * Positions a rule applies to. "*" = every player whose line has the stat: an MLB points league scores the batting keys
 * (b_*) for anyone who bats and the pitching keys (p_*) for anyone who pitches, so a two-way player scores both.
 */
const Positions = z.array(z.string().min(1)).min(1);
export const ANY_POSITION = "*";

/** Linear points: `points` per unit of `stat` for players at the listed positions. */
export const PointsRule = z.object({
  id: z.string().min(1),
  stat: z.string().min(1),
  points: z.number(),
  appliesTo: Positions,
  source: SourceRef,
});
export type PointsRule = z.infer<typeof PointsRule>;

/** Bands applied to one stat's value, lowest first; the last band has max = null (no upper bound). */
export const BracketRule = z.object({
  id: z.string().min(1),
  stat: z.string().min(1),
  appliesTo: Positions,
  bands: z
    .array(z.object({ max: z.number().nullable(), points: z.number() }))
    .min(2),
  source: SourceRef,
});
export type BracketRule = z.infer<typeof BracketRule>;

/** A one-time bonus when a stat reaches a threshold in a single game (e.g. 100+ rushing yards). */
export const ThresholdBonus = z.object({
  id: z.string().min(1),
  stat: z.string().min(1),
  atLeast: z.number(),
  points: z.number(),
  appliesTo: Positions,
  source: SourceRef,
});
export type ThresholdBonus = z.infer<typeof ThresholdBonus>;

export const PointsScoring = z.object({
  kind: z.literal("points"),
  decimals: z.number().int().min(0).max(4),
  rules: z.array(PointsRule).min(1),
  brackets: z.array(BracketRule).default([]),
  bonuses: z.array(ThresholdBonus).default([]),
});
export type PointsScoring = z.infer<typeof PointsScoring>;

/** One stat, or the sum of several (WHIP's hits + walks, OBP's times on base). */
const StatSum = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);
export type StatSum = z.infer<typeof StatSum>;

export const Category = z.object({
  id: z.string().min(1),
  stat: z.string().min(1),
  higherIsBetter: z.boolean(),
  /**
   * For ratio categories: scale × sum(num) / sum(den) over the period. FG% is { num: "fgm", den: "fga" }; ERA is
   * { num: "p_er", den: "p_outs", scale: 27 }; WHIP { num: ["p_h", "p_bb"], den: "p_outs", scale: 3 }.
   */
  ratioOf: z.object({ num: StatSum, den: StatSum, scale: z.number().positive().optional() }).optional(),
  /** For net counting categories: the signed sum of stats (net steals: b_sb − b_cs; saves + holds). `stat` is its name. */
  sumOf: z.array(z.object({ stat: z.string().min(1), sign: z.union([z.literal(1), z.literal(-1)]) })).min(1).optional(),
  /**
   * A minimum the team must reach for the category to count in a period (baseball's innings minimum for ERA and WHIP):
   * below it the category is lost (`lose`) or left out of the matchup (`void`).
   */
  qualifier: z.object({ stat: StatSum, atLeast: z.number().min(0), effect: z.enum(["lose", "void"]) }).optional(),
  source: SourceRef,
});
export type Category = z.infer<typeof Category>;

export const CategoryScoring = z.object({
  kind: z.literal("categories"),
  format: z.enum(["h2h-each-category", "h2h-most-categories", "rotisserie"]),
  categories: z.array(Category).min(1),
});
export type CategoryScoring = z.infer<typeof CategoryScoring>;

export const Scoring = z.discriminatedUnion("kind", [PointsScoring, CategoryScoring]);
export type Scoring = z.infer<typeof Scoring>;

export const StarterSlot = z.object({
  slot: z.string().min(1),
  count: z.number().int().min(1),
  eligible: Positions,
});
export type StarterSlot = z.infer<typeof StarterSlot>;

export const Roster = z.object({
  starters: z.array(StarterSlot).min(1),
  bench: z.number().int().min(0),
  ir: z.object({
    count: z.number().int().min(0),
    eligibleStatuses: z.array(z.string()),
  }),
  /**
   * Minor-league (prospect) slots, slot "MIN": a dynasty baseball league stashes prospects here. Who may go there is the
   * league's own rule (rookie limits, service time), kept as its wording in `eligibility`; the platform's flag on the
   * player (`minorsEligible`) is what the lineup check reads.
   */
  minors: z.object({ count: z.number().int().min(0), eligibility: z.string().min(1), source: SourceRef }).optional(),
  source: SourceRef,
});
export type Roster = z.infer<typeof Roster>;

export const Lineup = z.object({
  cadence: z.enum(["weekly", "daily"]),
  lock: z.enum(["player-game-start", "first-game-of-period", "period-start"]),
  source: SourceRef,
});
export type Lineup = z.infer<typeof Lineup>;

export const Waivers = z.object({
  type: z.enum(["rolling", "reverse-standings", "faab", "none"]),
  clearDays: z.number().int().min(0).optional(),
  faab: z.object({ budget: z.number().min(0), minBid: z.number().min(0) }).optional(),
  addLimit: z
    .object({ perWeek: z.number().int().min(0).optional(), perSeason: z.number().int().min(0).optional() })
    .optional(),
  source: SourceRef,
});
export type Waivers = z.infer<typeof Waivers>;

export const Trades = z.object({
  deadline: IsoDate.nullable(),
  /**
   * An earlier deadline another source gives (audit BUG-081, Nov 2026: Fantrax's rules page says Dec 31 where the CBA
   * says Jan 15). Until the commissioner answers, a trade between the two dates is `unclear`, never legal.
   */
  disputedEarlierDeadline: z.object({ date: IsoDate, provision: z.string(), source: SourceRef }).optional(),
  /**
   * The last day of the season the deadline belongs to (playoffs included), and the day trading opens again, each with
   * its source (audit B-41). After `seasonEnds` with no `reopens` written, a trade check answers `unclear`, never
   * `illegal` for good; a league's reopening date is never guessed.
   */
  seasonEnds: z.object({ date: IsoDate, source: SourceRef }).optional(),
  reopens: z.object({ date: IsoDate, source: SourceRef }).optional(),
  review: z.enum(["none", "commissioner", "league-vote"]),
  source: SourceRef,
});
export type Trades = z.infer<typeof Trades>;

export const Playoffs = z.object({
  teams: z.number().int().min(0),
  weeks: z.array(z.number().int()),
  source: SourceRef,
});

/**
 * A usage limit (baseball's innings cap, a weekly starts maximum, games per position): `stat` summed over `per`, for the
 * team or for the listed slots, at most `max` and/or at least `min`. What happens past it is the league's wording in
 * `effect` (e.g. "stats past the cap do not count").
 */
export const UsageLimit = z.object({
  id: z.string().min(1),
  stat: z.string().min(1),
  max: z.number().min(0).optional(),
  min: z.number().min(0).optional(),
  per: z.enum(["period", "week", "season"]),
  scope: z.enum(["team", "slots"]),
  slots: z.array(z.string().min(1)).optional(),
  effect: z.string().min(1),
  source: SourceRef,
});
export type UsageLimit = z.infer<typeof UsageLimit>;

/** A cited value: the number or switch a rule uses, and the page it comes from. */
const cited = <T extends z.ZodType>(value: T) => z.object({ value, source: SourceRef });

/**
 * An NBA-style salary cap (the Hawks' CBA): the season's bands, the tax by tier, and the trade rules that depend on
 * payroll. Dollars throughout. The checks that read it are in `cap.ts`; anything the document leaves open is a
 * provision (`ask-commissioner`), never a guess here.
 */
export const Cap = z.object({
  /** The cap season, e.g. "2026-27"; its first year dates the Nov 15 rule and the pick horizon. */
  season: z.string().regex(/^\d{4}-\d{2}$/),
  bands: z.object({
    floor: z.number().positive(),
    softCap: z.number().positive(),
    luxuryTax: z.number().positive(),
    apron1: z.number().positive(),
    apron2: z.number().positive(),
    source: SourceRef,
  }),
  /** Tax per $1M of payroll above each tier's start, lowest first. */
  tax: z.object({ tiers: z.array(z.object({ above: z.number().positive(), perMillion: z.number().min(0) })).min(1), source: SourceRef }),
  /** Incoming salary allowed over the cap: `share` × outgoing + `plus` (125% + $100k). */
  match: cited(z.object({ share: z.number().positive(), plus: z.number().min(0) })),
  /** Within apron #1: incoming at most this share of outgoing (110%). */
  apron1Share: cited(z.number().positive()),
  /** Within apron #2: equal or less salary back, each outgoing contract covering an incoming one by itself. */
  apron2NoAggregation: cited(z.boolean()),
  /** Under the soft cap after the trade: any salary fits (the room route of "the soft cap OR 125% + $100k"). */
  underCapRoom: cited(z.boolean()),
  /** The band a trade is judged in is the payroll after the trade (true) or before it. */
  bandAfterTrade: cited(z.boolean()),
  /** Whether two-way contracts count for salary matching. */
  twoWaysInMatching: cited(z.boolean()),
  /** The share of a player's year-1 salary a team may withhold to comply. */
  withholdMaxShare: cited(z.number().min(0).max(1)),
  /**
   * Which figure salary matching uses when salary is withheld (provision withheld-salary): `reduced`, only the part that
   * moves (the commissioner, Dec 7 2026); `full`, the whole salaries. Absent: not ruled, both readings are judged.
   */
  withheldMatching: cited(z.enum(["full", "reduced"])).optional(),
  /** Players signed or extended in the offseason may be traded from this day of the season's first year ("MM-DD"). */
  offseasonSignedTradeableFrom: cited(z.string().regex(/^\d{2}-\d{2}$/)),
  /** Picks tradeable this many drafts out; Stepien: a 1st in any two consecutive drafts. */
  picks: z.object({
    yearsOut: z.number().int().min(1),
    stepien: z.boolean(),
    source: SourceRef,
    /**
     * Protected picks (`picks.ts`): a top-N protection with N from `bannedTop.from` to `bannedTop.to` may not be attached
     * to a traded pick (the Hawks' CBA Pg. 10 (C)); a protected pick needs a backup provision and every chain must end
     * (`backup`). Absent: the league's rules say nothing, and a protected pick is unknown.
     */
    protections: z
      .object({
        bannedTop: z.object({ from: z.number().int().min(1), to: z.number().int().min(1) }),
        source: SourceRef,
        backup: z.object({ required: z.literal(true), source: SourceRef }),
      })
      .optional(),
    /** Whether a swap of two picks may be traded (also in a draft whose 1st the Stepien rule holds back). */
    swaps: z.object({ allowed: z.boolean(), source: SourceRef }).optional(),
  }),
  /** Within apron #2 the pick this many drafts out is frozen. */
  apron2FrozenPickYearsOut: cited(z.number().int().min(1)),
  /**
   * First-round rookie-scale team options on next season's contract (the 3rd- or 4th-year option) are accepted or
   * declined by a date set before the offseason; an undecided one is accepted. `first` dates the rule's first season
   * ("2026-11-30": the 2027-28 options), `thereafter` ("MM-DD") every season after. Options on 2nd-round and standard
   * contracts are not dated by it.
   */
  rookieOptionsDue: cited(z.object({ first: IsoDate, thereafter: z.string().regex(/^\d{2}-\d{2}$/), undecided: z.literal("accepted") })).optional(),
  /**
   * The full mid-level as a trade exception (Pg. 9): only a team under the luxury tax line (never the TPMLE); incoming
   * players whose salaries together fit under its unused part, never added to outgoing salary to reach a bigger one;
   * with `parse`, a trade may be split in two, outgoing salary matching some incoming players and the exception the rest
   * ("Simultaneous Trades"). Used this way it cannot sign free agents.
   */
  mleTradeException: cited(z.object({ underTaxOnly: z.literal(true), parse: z.boolean() })).optional(),
  /** The full mid-level's amount this season, as the league's site shows it. */
  mleAmount: cited(z.number().positive()).optional(),
  /**
   * The Disabled Player Exception (Pg. 10): applied for when a player is out for the season, approved by the
   * commissioner; `share` of his salary; one transaction; in a trade, one expiring contract whose salary is below it;
   * never with another tool; it expires at the trade deadline.
   */
  dpe: cited(z.object({ share: z.number().min(0).max(1) })).optional(),
  /** G-League cash as a trade consideration (Pg. 6): at least this many dollars. */
  gLeagueCashMin: cited(z.number().min(0)).optional(),
  /** Whether G-League cash may go in a trade at all (false for the Hawks: Kyle, Dec 6 2026, over Pg. 6). */
  gLeagueCashTradeable: cited(z.boolean()).optional(),
  /**
   * Sign-and-trades (Pg. 5-6): matched on the new contract; the receiving team must end below apron #1; a sender above
   * apron #2 takes no salary back; an RFA who signed with another team goes only to that team (the Deni Avdija rule).
   */
  signAndTrade: cited(z.object({ receiverEndsBelowApron1: z.literal(true), senderOverApron2TakesNoSalary: z.literal(true), offerSheetTeamOnly: z.literal(true) })).optional(),
  /**
   * Contract limits (the league office tab and CBA Pg. 9-10): the max as a share of the soft cap and the minimum salary,
   * each by NBA tenure (`minYears` and up, lowest first); the most seasons a free agent signs for without Bird rights
   * (cap room, an RFA's offer sheet, the MLE: four), with raises of `raise` of year 1 each season after; a max with Bird
   * rights up to `birdMaxSeasons` at `birdMaxRaise`; a player `age38.age` or older at most `age38.seasons`.
   */
  contracts: cited(
    z.object({
      maxShare: z.array(z.object({ minYears: z.number().int().min(0), share: z.number().positive().max(1) })).min(1),
      minimum: z.array(z.object({ minYears: z.number().int().min(0), salary: z.number().positive() })).min(1),
      seasons: z.number().int().min(1),
      raise: z.number().min(0),
      birdMaxSeasons: z.number().int().min(1),
      birdMaxRaise: z.number().min(0),
      age38: z.object({ age: z.number().int().positive(), seasons: z.number().int().min(1) }),
    }),
  ).optional(),
  /** The reversal (Pg. 6): within `hours` of both teams accepting, for these reasons. */
  reversal: cited(z.object({ hours: z.number().positive(), reasons: z.array(z.string().min(1)).min(1) })).optional(),
});
export type Cap = z.infer<typeof Cap>;

/** Anything in a rulebook that is not (or not yet) an executable check. */
export const Provision = z.object({
  id: z.string().min(1),
  summary: z.string().min(1),
  status: z.enum(["encoded", "manual-only", "disputed", "ask-commissioner"]),
  encodedBy: z.array(z.string()).optional(),
  source: SourceRef,
});
export type Provision = z.infer<typeof Provision>;

export const Ruleset = z.object({
  schema: z.literal(RULESET_SCHEMA_ID),
  leagueId: z.string().min(1),
  version: z.number().int().min(1),
  status: z.enum(["draft", "accepted"]),
  sport: z.enum(["nfl", "nba", "mlb"]),
  platform: z.enum(["yahoo", "fods", "fantrax", "manual"]),
  /**
   * When this version takes effect. `season` is keyed per sport: the NFL by the year the season starts in (2026), the
   * NBA by the year it ends in (2027 = 2026-27, the cap block's `season` "2026-27"), MLB by its calendar year. A
   * period passed to `selectRuleset` must use the same key (audit B-42).
   */
  effective: z.object({
    season: z.number().int(),
    fromWeek: z.number().int().min(0).optional(),
    fromDate: IsoDate.optional(),
  }),
  sources: z.array(SourceDoc).min(1),
  scoring: Scoring,
  roster: Roster,
  lineup: Lineup,
  waivers: Waivers,
  trades: Trades,
  playoffs: Playoffs.optional(),
  limits: z.array(UsageLimit).default([]),
  cap: Cap.optional(),
  provisions: z.array(Provision).default([]),
});
export type Ruleset = z.infer<typeof Ruleset>;
