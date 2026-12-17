/**
 * Database schema (Postgres, via Drizzle). Supabase in production, PGlite in tests.
 *
 * The action ledger is the heart of it: `actions.idempotency_key` is UNIQUE, so the same move can
 * never be recorded twice, and `action_events` is append-only (a trigger refuses UPDATE and DELETE),
 * so the history of every move is permanent.
 *
 * Every table has row-level security on with no policies (migration 0004), so Supabase's Data API gives the anon key
 * nothing; the app connects as the tables' owner, which RLS does not restrict. A new table's migration needs the same
 * `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` (test/rls.test.ts checks every table).
 */
import { ACTION_STATUSES, ACTION_TYPES, AUTOMATION_LEVELS } from "@fa/core";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const sportEnum = pgEnum("sport", ["nfl", "nba", "mlb"]);
export const platformEnum = pgEnum("platform", ["yahoo", "fods", "fantrax", "manual"]);
export const actionTypeEnum = pgEnum("action_type", ACTION_TYPES);
export const actionStatusEnum = pgEnum("action_status", ACTION_STATUSES);
export const automationLevelEnum = pgEnum("automation_level", AUTOMATION_LEVELS);
export const rulesetStatusEnum = pgEnum("ruleset_status", ["draft", "accepted", "superseded"]);
export const exceptionStatusEnum = pgEnum("exception_status", ["open", "resolved", "overridden"]);
export const overrideKindEnum = pgEnum("override_kind", ["detected", "explicit"]);
export const documentKindEnum = pgEnum("document_kind", [
  "platform-settings",
  "rulebook",
  "cba",
  "user-statement",
  "derived-data",
]);

const createdAt = () => timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow();

/** One fantasy team we manage. Adding a league is adding a row here plus a ruleset. */
export const leagues = pgTable("leagues", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  sport: sportEnum("sport").notNull(),
  platform: platformEnum("platform").notNull(),
  /** The platform's own league id, e.g. Yahoo "751011". */
  platformLeagueId: text("platform_league_id"),
  /** Our team within the league, e.g. Yahoo team "6". */
  platformTeamId: text("platform_team_id"),
  timezone: text("timezone").notNull().default("America/Los_Angeles"),
  /** Strategy and per-action automation levels; validated by application code. */
  settings: jsonb("settings").$type<LeagueSettings>().notNull().default({}),
  /**
   * The league registry (registry.ts): mode, my team, ruleset and fit, team names, schedule, waiver alert. Seeded from
   * leagues/leagues.json by `pnpm db:seed`, then the jobs and the site read it here; null until the first seed.
   */
  registry: jsonb("registry").$type<LeagueRegistry>(),
  createdAt: createdAt(),
});

export const LEAGUE_MODES = ["observe", "recommend"] as const;
export type LeagueMode = (typeof LEAGUE_MODES)[number];
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** One league's registry entry (the `registry` column); every field is checked by `parseRegistry` before it is written. */
export interface LeagueRegistry {
  /** observe = record only; recommend = alert Kyle with one-tap Approve for every move the ladder allows. */
  mode: LeagueMode;
  /** Our team's number in the league (Yahoo team 6); null where the platform uses its own id (Fantrax: platformTeamId). */
  myTeam: number | null;
  /** Repo paths the jobs read at run time. */
  rulesetPath: string;
  fitPath: string | null;
  /** Display names by team number. */
  teamNames: Record<string, string>;
  /** week -> [[a, b], ...] head-to-head pairs for the regular season. */
  schedule: Record<string, Array<[number, number]>>;
  /** When to send the "file your claims tonight" alert, league local time. */
  waivers?: { alert?: { day: Weekday; time: string } };
  /** When the registry was first written from leagues.json, and the last change from the site. */
  seededAt?: string;
  editedAt?: string;
  editedBy?: string;
}

export interface TradeNote {
  /** The other team's number, when known. */
  team?: number;
  give?: string[];
  get?: string[];
  date?: string;
  note?: string;
}

/** A hand-kept injury timeline (leagues.json → preferences.injuryOverrides, resolved to a canonical id by `pnpm db:seed`). */
export interface InjuryOverride {
  playerId: string;
  name: string;
  /** The last week he is out; the planner sets P(play) = 0 through it. */
  outThrough: number;
  /** P(play) in the first week after `outThrough`, 0-1; later weeks rise geometrically (0.6 a week). */
  pReturn: number;
  note?: string;
  date?: string;
}

/** Owner preferences the planner and the executor honour (seeded from leagues/leagues.json → preferences). */
export interface LeagueSettings {
  strategy?: "compete" | "rebuild";
  automation?: Partial<Record<(typeof ACTION_TYPES)[number], (typeof AUTOMATION_LEVELS)[number]>>;
  /**
   * Levels that take over from `automation` once the platform has confirmed the league's first lineup save made by an
   * executor (`firstLineupSave`; derived from the ledger by `settingsInForce`, never written when it happens).
   */
  automationAfterFirstSave?: Partial<Record<(typeof ACTION_TYPES)[number], (typeof AUTOMATION_LEVELS)[number]>>;
  /** Canonical ids never dropped or offered by the system. */
  protectedPlayerIds?: string[];
  /** Names beside the ids, for pages and alerts. */
  protectedPlayers?: Array<{ id: string; name: string; note?: string }>;
  /** Positions the planner never suggests pickups for ("QB": Kyle keeps his QBs). */
  hiddenPickupPositions?: string[];
  /** Trades Kyle already declined or has pending on the platform, so the system does not re-propose them. */
  declinedTrades?: TradeNote[];
  pendingTrades?: TradeNote[];
  /** Points of weighted rest-of-season value over the best free agent that make a player "valuable" (his drop needs Kyle's approval); default 10. */
  valuableMargin?: number;
  /** Weighted rest-of-season gain a playoff stash must clear before it is suggested; default 8. */
  stashMargin?: number;
  /** Breakout alerts shown on the plan (default 6) and whether other managers' players are included (default false). */
  breakouts?: { limit?: number; includeOtherTeams?: boolean };
  /** Owner injury timelines that beat the fitted injury curves for the players listed. */
  injuryOverrides?: InjuryOverride[];
  approvalExpiryMinutes?: number;
  /**
   * What Kyle changed on the site's Settings page (`site-settings.ts`): the move types whose level and the preference
   * keys he set there. Set up database keeps them unless registry_from_file is ticked (Kyle, Oct 27 2026).
   */
  siteEdits?: SiteEdits;
  /**
   * Kyle's reactions on the Hawks' Brainstorm page (Oct 31 2026; docs/TRADE-BRAINSTORM.md), oldest first: a thumbs-up,
   * or a thumbs-down with one reason that later ideas follow. Set up database never touches them.
   */
  tradeReactions?: TradeReactionRecord[];
  /**
   * Which groups of pushes ring for this league and which only land in the inbox (Kyle, Nov 5 2026;
   * docs/NOTIFICATIONS-APP.md). A group left out takes `DEFAULT_RING`. Set on the site only; Set up database never
   * touches it.
   */
  notify?: { groups?: Partial<Record<NoticeGroup, NoticeRing>> };
  /**
   * Kyle's Done and Dead on the Hawks' open offers list (build E, Dec 3 2026: "Button + 7 days quiet"), oldest first: a
   * row stays closed while its newest offer is `offerId`. Set on the site only; Set up database never touches them.
   */
  offerCloses?: OfferCloseRecord[];
  /**
   * Kyle's Keep / Renounce on each of his cap holds for next summer (build F, Dec 5 2026: "Switch per player"), by the
   * player's name as FODS shows it, the newest per player. Set on the Cap tab only; Set up database never touches them.
   */
  holdChoices?: HoldChoiceRecord[];
  /**
   * Disabled Player Exceptions (CBA Pg. 10; Kyle, Dec 5 2026: "Flag + use once approved"), one per player and season:
   * flagged by the Hawks' daily run when one of his players is out for the season, then Approved (Memphis granted it)
   * or Used by Kyle on the Cap tab. Set by the worker (the flag) and the site; Set up database never touches them.
   */
  dpes?: DpeRecord[];
  /**
   * Kyle's Confirm or Not a ruling on a Possible ruling of the league admin desk (Kyle, Dec 8 2026; docs/ADMIN-DESK.md),
   * by the commissioner's post id, the newest per post. Set on the Admin tab only; Set up database never touches them.
   */
  deskDecisions?: DeskDecisionRecord[];
}

/** One Confirm or Not a ruling on the Admin tab (`@fa/planner` `CandidateDecision`). */
export interface DeskDecisionRecord {
  /** The commissioner's post (`<channel>:<ts>`). */
  postId: string;
  status: "confirmed" | "rejected";
  at: string;
  by: string;
}

/** One Disabled Player Exception (`settings.dpes`): flagged, approved by the commissioner, or used. */
export interface DpeRecord {
  /** The injured player's name as FODS shows it. */
  player: string;
  /** "2026-27": the DPE expires at that season's trade deadline. */
  season: string;
  /** Half his salary this season, in dollars (Pg. 10), when the flag knew his salary. */
  amount?: number;
  status: "flagged" | "approved" | "used";
  /** Why it was flagged: ESPN's out-for-season status or its expected return. */
  why?: string;
  /** The trade deadline it expires at ("2027-01-15", the calendar's when flagged). */
  until?: string;
  at: string;
  by: string;
}

/** One Keep, Renounce or Sign-and-trade on the Cap tab's summer plan (`@fa/planner` `HoldChoice`); "default" clears it. */
export interface HoldChoiceRecord {
  name: string;
  choice: "keep" | "renounce" | "sign-and-trade";
  at: string;
  by: string;
}

/** One Done or Dead on the open offers list (`@fa/planner` `OfferClose`). */
export interface OfferCloseRecord {
  /** The conversation's key: the DM's channel id, or `<channel>:<thread ts>`. */
  key: string;
  /** The newest offer in it when Kyle closed it. */
  offerId: string;
  teamId: string;
  teamName: string;
  how: "done" | "dead";
  at: string;
  by: string;
  /** Why, when the system closed it ("the trade of <time>: <the feed's line>"; actor `auto:feed-trade`). */
  note?: string;
}

export interface TradeReactionRecord {
  /** The idea's key (`sell:<player>:<team id>`). */
  key: string;
  kind: "sell" | "buy" | "absorb";
  teamId: string;
  teamName: string;
  focus: string;
  reason: "up" | "gives-too-much" | "wrong-player" | "wrong-team" | "not-now";
  player?: string;
  /** YYYY-MM-DD (Pacific). */
  date: string;
  by?: string;
  at?: string;
}

export interface SiteEdits {
  automation?: Array<(typeof ACTION_TYPES)[number]>;
  preferences?: PreferenceKey[];
  at?: string;
  by?: string;
}

/** The owner preferences the site can edit (protectedPlayers covers protectedPlayerIds too). */
export const PREFERENCE_KEYS = ["protectedPlayers", "hiddenPickupPositions", "declinedTrades", "pendingTrades", "valuableMargin", "stashMargin"] as const;
export type PreferenceKey = (typeof PREFERENCE_KEYS)[number];

/** Original rulebooks, CBAs and settings pages, kept unchanged. The file itself lives in Supabase storage. */
export const documents = pgTable("documents", {
  id: text("id").primaryKey(),
  leagueId: text("league_id")
    .notNull()
    .references(() => leagues.id),
  title: text("title").notNull(),
  kind: documentKindEnum("kind").notNull(),
  /** Path in file storage, or a URL for a captured page. */
  storagePath: text("storage_path"),
  sha256: text("sha256").notNull(),
  capturedAt: timestamp("captured_at", { withTimezone: true, mode: "date" }).notNull(),
  note: text("note"),
  createdAt: createdAt(),
});

/** Every version of a league's ruleset. Versions never change in place; an amendment is a new row. */
export const rulesetVersions = pgTable(
  "ruleset_versions",
  {
    id: text("id").primaryKey(),
    leagueId: text("league_id")
      .notNull()
      .references(() => leagues.id),
    version: integer("version").notNull(),
    status: rulesetStatusEnum("status").notNull(),
    effectiveSeason: integer("effective_season").notNull(),
    effectiveFromWeek: integer("effective_from_week"),
    effectiveFromDate: text("effective_from_date"),
    /** The full ruleset JSON, as validated by @fa/rules. */
    ruleset: jsonb("ruleset").notNull(),
    sha256: text("sha256").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("ruleset_versions_league_version").on(t.leagueId, t.version)],
);

/**
 * Point-in-time copies of every input a decision can use: rosters, injuries, projections, lines.
 * A backtest may only read snapshots fetched before the decision it re-creates.
 */
export const snapshots = pgTable(
  "snapshots",
  {
    id: text("id").primaryKey(),
    leagueId: text("league_id").references(() => leagues.id),
    /** Where it came from: "yahoo", "manual-import", "nflverse", "sleeper", "odds-api", "fods"... */
    source: text("source").notNull(),
    /** What it is: "roster", "injuries", "projections", "lines", "cap-sheet"... */
    kind: text("kind").notNull(),
    periodKey: text("period_key"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true, mode: "date" }).notNull(),
    sha256: text("sha256").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("snapshots_lookup").on(t.leagueId, t.kind, t.fetchedAt),
    // The reads with no league (the watchdog's heartbeats every 15 minutes, the freshness strip) and the reads by
    // period (a week's plans, a day's digest marker): each walked the whole table or every row of the kind (audit,
    // Dec 1 2026; migration 0013).
    index("snapshots_kind_fetched").on(t.kind, t.fetchedAt),
    index("snapshots_league_kind_period").on(t.leagueId, t.kind, t.periodKey),
  ],
);

/**
 * The action ledger. One row per intended move. `idempotency_key` comes from @fa/core's
 * idempotencyKey(league, period, type, payload) and is UNIQUE, so a duplicate insert is impossible.
 */
export const actions = pgTable(
  "actions",
  {
    id: text("id").primaryKey(),
    leagueId: text("league_id")
      .notNull()
      .references(() => leagues.id),
    periodKey: text("period_key").notNull(),
    type: actionTypeEnum("type").notNull(),
    status: actionStatusEnum("status").notNull().default("proposed"),
    idempotencyKey: text("idempotency_key").notNull(),
    /** The move itself, platform-neutral (e.g. the slot assignments, the add/drop pair). */
    payload: jsonb("payload").notNull(),
    /** Why: reasons, alternatives and numbers shown in Activity. */
    explanation: jsonb("explanation"),
    /** Replay inputs: snapshot ids, model version, ruleset version, seed. */
    provenance: jsonb("provenance").$type<ActionProvenance>(),
    /** Several moves planned together share a plan id ("drop A, claim B, start B"). */
    planId: text("plan_id"),
    /** After this time an unapproved move is never executed. */
    approvalExpiresAt: timestamp("approval_expires_at", { withTimezone: true, mode: "date" }),
    /** What the platform showed on re-read, when the move was confirmed. */
    platformRef: text("platform_ref"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("actions_idempotency_key").on(t.idempotencyKey),
    // A move's revisions are found by a prefix LIKE ('<key>:r%', ledger.ts latestRevisionIn), which the unique index
    // cannot serve under a non-C collation (audit BUG-208); this one can.
    index("actions_idempotency_key_prefix").on(t.idempotencyKey.op("text_pattern_ops")),
    index("actions_league_status").on(t.leagueId, t.status),
    index("actions_league_period").on(t.leagueId, t.periodKey),
    // What waits on Kyle across every league (the to-do, the app badge on every push).
    index("actions_status").on(t.status),
  ],
);

export interface ActionProvenance {
  snapshotIds?: string[];
  rulesetVersionId?: string;
  modelVersion?: string;
  seed?: number;
}

/** Append-only history of every status change and attempt. Never updated or deleted (trigger-enforced). */
export const actionEvents = pgTable(
  "action_events",
  {
    id: text("id").primaryKey(),
    actionId: text("action_id")
      .notNull()
      .references(() => actions.id),
    fromStatus: actionStatusEnum("from_status"),
    toStatus: actionStatusEnum("to_status").notNull(),
    /** Who or what caused it: "planner", "executor:fods", "kyle:ntfy", "reconciler"... */
    actor: text("actor").notNull(),
    note: text("note"),
    data: jsonb("data"),
    at: timestamp("at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [index("action_events_action").on(t.actionId, t.at)],
);

/** Anything blocked or needing Kyle. Nothing in an open exception's path executes. */
export const exceptions = pgTable(
  "exceptions",
  {
    id: text("id").primaryKey(),
    leagueId: text("league_id").references(() => leagues.id),
    actionId: text("action_id").references(() => actions.id),
    /** "stale-data", "source-conflict", "unvalidated-rule", "ambiguous-write", "login-challenge", "page-changed"... */
    kind: text("kind").notNull(),
    message: text("message").notNull(),
    /** What this exception blocks: action types, players, periods. */
    blocks: jsonb("blocks"),
    status: exceptionStatusEnum("status").notNull().default("open"),
    createdAt: createdAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true, mode: "date" }),
    resolution: text("resolution"),
  },
  (t) => [index("exceptions_open").on(t.status, t.leagueId)],
);

/** Global, per-league and per-action-type pauses. A pause with no league is global. */
export const pauses = pgTable(
  "pauses",
  {
    id: text("id").primaryKey(),
    leagueId: text("league_id").references(() => leagues.id),
    actionType: actionTypeEnum("action_type"),
    reason: text("reason").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    clearedAt: timestamp("cleared_at", { withTimezone: true, mode: "date" }),
  },
  (t) => [
    index("pauses_active").on(t.clearedAt, t.leagueId, t.actionType),
    // An action-type pause must belong to a league; a global pause covers everything.
    check("pauses_scope", sql`${t.actionType} IS NULL OR ${t.leagueId} IS NOT NULL`),
  ],
);

/**
 * Not in use (audit H-09): nothing writes or reads this table now. It was meant for a change Kyle made himself (a
 * roster change the ledger did not make, or a player he locked or benched in the app). The Yahoo import only reports
 * such slot changes in its result (`detectedOverrides`) and stores none; keeping Kyle's edits is
 * `mergeApprovedLineup`'s job. The table stays until a migration drops it.
 */
export const manualOverrides = pgTable(
  "manual_overrides",
  {
    id: text("id").primaryKey(),
    leagueId: text("league_id")
      .notNull()
      .references(() => leagues.id),
    periodKey: text("period_key").notNull(),
    kind: overrideKindEnum("kind").notNull(),
    playerId: text("player_id").notNull(),
    /** Slot the player was moved to, when known. */
    slot: text("slot"),
    /** Snapshot in which the change was first seen (detected overrides). */
    snapshotId: text("snapshot_id").references(() => snapshots.id),
    note: text("note"),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("manual_overrides_unique").on(t.leagueId, t.periodKey, t.playerId, t.kind)],
);

/**
 * One executor at a time per league: Kyle's PC or the cloud browser on Trigger.dev. An executor takes the lease before
 * it reads the platform or runs a move and gives it back after, so two executors never post the same ledger row. A
 * crashed holder's lease runs out at `expires_at`.
 */
export const executorLeases = pgTable("executor_leases", {
  leagueId: text("league_id")
    .primaryKey()
    .references(() => leagues.id),
  /** "pc:<host>:<pid>" or "cloud:<run id>", unique per process. */
  holder: text("holder").notNull(),
  acquiredAt: timestamp("acquired_at", { withTimezone: true, mode: "date" }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  /** The start of the latest pass that ran moves, by any holder (a read-only pass or a renewal leaves it, audit BUG-049): the site's "executor last seen". */
  lastPassAt: timestamp("last_pass_at", { withTimezone: true, mode: "date" }),
});

/**
 * Kyle's signed-in platform session for the cloud browser: the browser's cookies and storage, exported from his PC and
 * sealed (AES-256-GCM) with a key that lives only in the executors' environments. Never a password.
 */
export const browserSessions = pgTable("browser_sessions", {
  platform: platformEnum("platform").primaryKey(),
  /** `v1.` + base64(iv | tag | ciphertext); see @fa/connector-yahoo `sealSession`. */
  sealed: text("sealed").notNull(),
  /** The user agent of the browser the session came from, so the cloud browser presents the same one. */
  userAgent: text("user_agent"),
  /** Who wrote this version: "pc:export" when Kyle exported it, "cloud:<run id>" when a cloud run saved refreshed cookies. */
  savedBy: text("saved_by").notNull(),
  savedAt: timestamp("saved_at", { withTimezone: true, mode: "date" }).notNull(),
  /** When Kyle last exported it from his PC (a cloud refresh keeps this). */
  exportedAt: timestamp("exported_at", { withTimezone: true, mode: "date" }).notNull(),
  /** The last cloud check: "signed-in" or "login-page", and when. */
  lastCheck: text("last_check"),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true, mode: "date" }),
});

/**
 * How an Approve tap starts the cloud executor at once instead of at its next scheduled pass: the job that sends the
 * alert stores a Trigger.dev token that may trigger one task, once, until the approval expires (a public trigger
 * token: it can start that task and nothing else); the approval endpoint takes it and triggers the task. A move with
 * no row here, or a trigger that fails, still runs at the next scheduled pass.
 */
export const executorWakeups = pgTable("executor_wakeups", {
  actionId: text("action_id")
    .primaryKey()
    .references(() => actions.id),
  /** The Trigger.dev task the token may trigger, e.g. "hawks-execute-now". */
  taskId: text("task_id").notNull(),
  token: text("token").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  /** Set when the approval endpoint took the token (it is single use either way). */
  usedAt: timestamp("used_at", { withTimezone: true, mode: "date" }),
  createdAt: createdAt(),
});

/**
 * Reads Kyle asks for from the site (Kyle, Oct 27 2026): another team's roster from Fantrax for a trade grade, or the
 * salaries from FODS. The site writes a row and starts the worker's `hawks-read` task with the token in `task_tokens`;
 * the task claims the row (pending → running), reads through Browserless, archives snapshots and closes it (done or
 * failed with the reason). A row nobody started is picked up by the next quarter-hour executor pass.
 */
export const readRequests = pgTable(
  "read_requests",
  {
    id: text("id").primaryKey(),
    leagueId: text("league_id")
      .notNull()
      .references(() => leagues.id),
    /** "fantrax-team" (target = the Fantrax team id), "fods-cap", "league-refresh" or "fods-page" (target = the FODS path). */
    kind: text("kind").notNull(),
    target: text("target"),
    /** pending → running → done | failed. */
    status: text("status").notNull().default("pending"),
    requestedBy: text("requested_by").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
    /** What the read found, or why it failed. */
    note: text("note"),
  },
  (t) => [index("read_requests_lookup").on(t.leagueId, t.kind, t.requestedAt), check("read_requests_status", sql`${t.status} in ('pending', 'running', 'done', 'failed')`)],
);

/**
 * A Trigger.dev public trigger token per task the site may start without a secret key of its own: minted inside a
 * worker run (scope `trigger:tasks:<taskId>`, multi-use, a day or so), refreshed by the runs that mint it. It can start
 * that one task and nothing else.
 */
export const taskTokens = pgTable("task_tokens", {
  taskId: text("task_id").primaryKey(),
  token: text("token").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  createdAt: createdAt(),
});

/** The NFL custom scans (Kyle, Oct 29 2026; docs/DASHBOARD.md step 6): what each checks, when, and its threshold. */
export const SCAN_KINDS = ["starter-trouble", "waiver-gem", "trade-watch", "matchup-check"] as const;
export type ScanKind = (typeof SCAN_KINDS)[number];
/** Days (league-local weekdays) and either clock times or every N hours between two times, all "HH:MM" local. */
export type ScanSchedule = { days: Array<(typeof WEEKDAYS)[number]>; times: string[] } | { days: Array<(typeof WEEKDAYS)[number]>; everyHours: number; from: string; to: string };
/** Per kind: `margin` (waiver gem, points a week), `minGain` (trade watch, points a week), `below` (matchup, P(win)), `preview` (matchup). */
export interface ScanParams {
  margin?: number;
  minGain?: number;
  below?: number;
  preview?: boolean;
}

export const scans = pgTable(
  "scans",
  {
    id: text("id").primaryKey(),
    leagueId: text("league_id")
      .notNull()
      .references(() => leagues.id),
    kind: text("kind").$type<ScanKind>().notNull(),
    schedule: jsonb("schedule").$type<ScanSchedule>().notNull(),
    params: jsonb("params").$type<ScanParams>().notNull().default({}),
    enabled: boolean("enabled").notNull().default(true),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    /** The dispatcher's latest pass over it, and what that pass found or why it failed. */
    lastRunAt: timestamp("last_run_at", { withTimezone: true, mode: "date" }),
    lastNote: text("last_note"),
  },
  (t) => [index("scans_league").on(t.leagueId), check("scans_kind", sql`${t.kind} in ('starter-trouble', 'waiver-gem', 'trade-watch', 'matchup-check')`)],
);

/** What a scan found: one row per finding (`key` unique per scan, so a finding is pushed once), on the to-do until cleared. */
export const scanHits = pgTable(
  "scan_hits",
  {
    id: text("id").primaryKey(),
    scanId: text("scan_id")
      .notNull()
      .references(() => scans.id, { onDelete: "cascade" }),
    leagueId: text("league_id")
      .notNull()
      .references(() => leagues.id),
    key: text("key").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** The site page that shows it ("/l/hypeseason/lineup"). */
    path: text("path").notNull(),
    details: jsonb("details"),
    foundAt: timestamp("found_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    pushedAt: timestamp("pushed_at", { withTimezone: true, mode: "date" }),
    clearedAt: timestamp("cleared_at", { withTimezone: true, mode: "date" }),
    clearedBy: text("cleared_by"),
  },
  (t) => [uniqueIndex("scan_hits_scan_key").on(t.scanId, t.key), index("scan_hits_open").on(t.leagueId, t.clearedAt)],
);

/**
 * The groups a push belongs to (Kyle, Nov 5 2026; docs/NOTIFICATIONS-APP.md): decisions (Approve / Reject), system
 * warnings, move outcomes, league intel, reminders, reports. Each rings or stays in the inbox, per league.
 */
export const NOTICE_GROUPS = ["decision", "warning", "outcome", "intel", "reminder", "report"] as const;
export type NoticeGroup = (typeof NOTICE_GROUPS)[number];
export const NOTICE_RINGS = ["ring", "inbox"] as const;
export type NoticeRing = (typeof NOTICE_RINGS)[number];
/** How a push went out when it was made: rang, held for quiet hours (rings at 7 AM), or only recorded in the inbox. */
export const NOTICE_DELIVERIES = ["ring", "held", "inbox"] as const;
export type NoticeDelivery = (typeof NOTICE_DELIVERIES)[number];

/**
 * The inbox: one row per push the system made, recorded before it is sent (Kyle, Nov 5 2026; docs/NOTIFICATIONS-APP.md).
 * `league_id` and `action_id` carry no foreign key on purpose: a push is never lost to a league not seeded yet or a
 * row that moved on.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    /** The league it is about; null for one about the whole system (the test push). */
    leagueId: text("league_id"),
    group: text("notice_group").$type<NoticeGroup>().notNull(),
    /** What made it ("nfl-plan", "lock-check", "hawks-lineup-changed", ...), for the inbox and the tests. */
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** The site page a tap opens ("/l/hawks/brainstorm"); none = its row in the inbox. */
    path: text("path"),
    /** The ledger move it is about, when one: the inbox shows that move's state and buttons. */
    actionId: text("action_id"),
    /** The message as the channels get it, without the ntfy topic (a secret): a held push is sent from it. */
    message: jsonb("message"),
    delivery: text("delivery").$type<NoticeDelivery>().notNull(),
    /** A held push rings at this instant (7 AM Pacific after quiet hours). */
    heldUntil: timestamp("held_until", { withTimezone: true, mode: "date" }),
    /** When a channel took it, and which ones. */
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "date" }),
    channels: jsonb("channels").$type<string[]>().notNull().default([]),
    /** The latest failure to send it (every channel refused). */
    error: text("error"),
    readAt: timestamp("read_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("notifications_league_created").on(t.leagueId, t.createdAt),
    // The inbox's All tab: newest first with no league.
    index("notifications_created").on(t.createdAt),
    index("notifications_held").on(t.delivery, t.heldUntil),
    check("notifications_group", sql`${t.group} in ('decision', 'warning', 'outcome', 'intel', 'reminder', 'report')`),
    check("notifications_delivery", sql`${t.delivery} in ('ring', 'held', 'inbox')`),
  ],
);

/**
 * The phones signed up for the app's own web push (notifications step 2, Kyle Nov 5 2026; docs/NOTIFICATIONS-APP.md):
 * one row per browser subscription (its push service endpoint and keys), made by the home-screen app's "Turn on
 * notifications on this iPhone". A subscription the push service reports gone (404 / 410) is switched off, not deleted.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    /** What Kyle sees in the list: "iPhone", from the user agent. */
    device: text("device").notNull(),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    lastOkAt: timestamp("last_ok_at", { withTimezone: true, mode: "date" }),
    lastError: text("last_error"),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true, mode: "date" }),
    disabledAt: timestamp("disabled_at", { withTimezone: true, mode: "date" }),
  },
  (t) => [uniqueIndex("push_subscriptions_endpoint").on(t.endpoint)],
);

/**
 * The autopilot's journal (Phase 0 of the plan, Dec 6 2026): one row per verdict `@fa/autopilot` decide gave a move,
 * whatever it was (act, veto, ask, kyle, refuse, log, wait). What was seen and why (`reasons`, `facts`), the tier that
 * applied, the ledger row it became when there is one, and what came of it (`result`, written later: the platform's
 * re-read, Kyle's Stop, a week-later grade). Kept for good: the weekly report and the tier changes read it.
 */
export const autopilotDecisions = pgTable(
  "autopilot_decisions",
  {
    id: text("id").primaryKey(),
    leagueId: text("league_id").references(() => leagues.id),
    kind: text("kind").notNull(),
    subject: text("subject").notNull(),
    tier: text("tier").notNull(),
    outcome: text("outcome").notNull(),
    reasons: jsonb("reasons").$type<string[]>().notNull(),
    facts: jsonb("facts"),
    /** For a veto or a wait: when it runs unless stopped. */
    dueAt: timestamp("due_at", { withTimezone: true, mode: "date" }),
    actionId: text("action_id").references(() => actions.id),
    /** Who asked: the job or session ("hawks-daily", "gm-session"). */
    source: text("source").notNull(),
    result: text("result"),
    resultAt: timestamp("result_at", { withTimezone: true, mode: "date" }),
    createdAt: createdAt(),
  },
  (t) => [index("autopilot_decisions_recent").on(t.createdAt), index("autopilot_decisions_league_kind").on(t.leagueId, t.kind, t.createdAt)],
);

export type League = typeof leagues.$inferSelect;
export type Action = typeof actions.$inferSelect;
export type ActionEvent = typeof actionEvents.$inferSelect;
export type Exception = typeof exceptions.$inferSelect;
export type Pause = typeof pauses.$inferSelect;
export type ManualOverride = typeof manualOverrides.$inferSelect;
export type Snapshot = typeof snapshots.$inferSelect;
export type RulesetVersion = typeof rulesetVersions.$inferSelect;
export type BrowserSession = typeof browserSessions.$inferSelect;
export type ExecutorWakeup = typeof executorWakeups.$inferSelect;
export type ReadRequest = typeof readRequests.$inferSelect;
export type Scan = typeof scans.$inferSelect;
export type ScanHit = typeof scanHits.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type PushSubscription = typeof pushSubscriptions.$inferSelect;
export type AutopilotDecision = typeof autopilotDecisions.$inferSelect;
