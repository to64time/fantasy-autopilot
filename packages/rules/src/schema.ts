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

export const SourceDoc = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: z.enum(["platform-settings", "rulebook", "cba", "user-statement", "derived-data"]),
  url: z.string().optional(),
  capturedAt: z.string().min(1),
  note: z.string().optional(),
});
export type SourceDoc = z.infer<typeof SourceDoc>;

const Positions = z.array(z.string().min(1)).min(1);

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

export const Category = z.object({
  id: z.string().min(1),
  stat: z.string().min(1),
  higherIsBetter: z.boolean(),
  /** For percentage categories (FG%, FT%): computed as sum(num) / sum(den) over the period. */
  ratioOf: z.object({ num: z.string(), den: z.string() }).optional(),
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
  deadline: z.string().nullable(),
  review: z.enum(["none", "commissioner", "league-vote"]),
  source: SourceRef,
});
export type Trades = z.infer<typeof Trades>;

export const Playoffs = z.object({
  teams: z.number().int().min(0),
  weeks: z.array(z.number().int()),
  source: SourceRef,
});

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
  sport: z.enum(["nfl", "nba"]),
  platform: z.enum(["yahoo", "fods", "fantrax", "manual"]),
  effective: z.object({
    season: z.number().int(),
    fromWeek: z.number().int().min(0).optional(),
    fromDate: z.string().optional(),
  }),
  sources: z.array(SourceDoc).min(1),
  scoring: Scoring,
  roster: Roster,
  lineup: Lineup,
  waivers: Waivers,
  trades: Trades,
  playoffs: Playoffs.optional(),
  provisions: z.array(Provision).default([]),
});
export type Ruleset = z.infer<typeof Ruleset>;
