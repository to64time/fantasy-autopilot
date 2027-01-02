/**
 * Shared domain types for every sport, platform and league.
 * Nothing in here knows about a specific league's rules; those live in rulesets.
 */
import { createHash } from "node:crypto";

export type Sport = "nfl" | "nba" | "mlb";
export type PlatformId = "yahoo" | "fods" | "fantrax" | "manual";

/** A player's stat line for one game or scoring period, keyed by canonical stat names. */
export type StatLine = Readonly<Record<string, number>>;

/** NFL: a season + week. NBA and MLB: a season + calendar date (YYYY-MM-DD). */
export interface Period {
  season: number;
  week?: number;
  date?: string;
}

export function periodKey(p: Period): string {
  if (p.week !== undefined) return `${p.season}-w${String(p.week).padStart(2, "0")}`;
  if (p.date !== undefined) return `${p.season}-${p.date}`;
  return `${p.season}`;
}

export const ACTION_TYPES = [
  "set_lineup",
  "move_to_ir",
  "add",
  "drop",
  "add_drop",
  "waiver_claim",
  "trade_propose",
  "trade_respond",
  "contract",
  "draft_pick",
  // The Hawks' G-League roster on FODS (Kyle, Dec 6 2026): a bid in G-League free agency, a G-League signing switched
  // to a two-way contract. Never a call-up.
  "gleague_bid",
  "two_way",
  // A minimum-contract offer to a free agent's agency on FODS (Kyle, Dec 7 2026: "Auto NBA waivers"; docs/PICKUPS.md).
  "fa_offer",
  // A G-League signing let go on FODS's owner waive form (Kyle, Dec 7 2026: yes to the cloud dropping G-League players,
  // each on his Approve). Never the commissioner's force-drop.
  "gleague_drop",
  // A DM to the commissioner from the league admin desk (Kyle, Dec 8 2026: "start building the league admin desk"):
  // the open rules questions he ticked, drafted by "Ask Memphis"; sent as him only behind his Approve, and only once
  // the autopilot's `commish_question` tier is `approve` (his word); otherwise a draft he sends himself.
  "league_message",
  // The baseball league (Gwinnett Stripers, AAA on FODS; Kyle, Dec 11 2026, his pick "Offseason autopilot": place the
  // planned bids and tenders on FODS, each one on his Approve). A bid on FODS's free-agent auction (/baseball/bid); a
  // team-control or arbitration decision (accept or non-tender); a contract restructure (/baseball/restructure).
  "fa_bid",
  "tender",
  "restructure",
  // Gwinnett's roster moves on FODS (the lineups thread): option, activate, IL, DFA (/baseball/roster/move/*).
  "roster_move",
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/**
 * The kinds of move whose Approve asks once more, "Yes, send it", before it goes out (audit Dec 22 2026 U-09; Kyle's card
 * Dec 24 2026, "Add a second tap"): what cannot be taken back once sent. A message sent as Kyle (a trade pitch, the reply
 * to a counter or a DM: `trade_propose`; Ask Memphis: `league_message`), a trade answered on the platform, a bid, an
 * offer, a drop. Lineups and every other kind stay one tap. The site's Approve, Slack's button, the alert link's page
 * and ntfy's action all read this one list (`needsSecondTap`).
 */
export const SECOND_TAP_TYPES: ReadonlySet<ActionType> = new Set<ActionType>(["trade_propose", "trade_respond", "league_message", "gleague_bid", "fa_bid", "fa_offer", "gleague_drop", "drop", "add_drop"]);

/** Whether an Approve of this kind of move asks "Yes, send it" first (`SECOND_TAP_TYPES`). */
export function needsSecondTap(type: string): boolean {
  return SECOND_TAP_TYPES.has(type as ActionType);
}

/**
 * Lifecycle of a move. `confirmed` is only ever set after re-reading the platform.
 * `reported_done` means you said you did it but the platform could not be checked.
 */
export const ACTION_STATUSES = [
  "proposed",
  "awaiting_approval",
  "alerted",
  "submitted",
  "confirmed",
  "reported_done",
  "failed",
  "expired",
  "cancelled",
] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

export const TERMINAL_STATUSES: ReadonlySet<ActionStatus> = new Set([
  "confirmed",
  "reported_done",
  "failed",
  "expired",
  "cancelled",
]);

/**
 * Allowed status changes. Anything else is refused by the ledger.
 *  - `awaiting_approval → alerted`: a move waiting for Approve becomes a by-hand move (its type left the ladder after
 *    the alert went out, and Kyle makes it himself, then Done; audit BUG-012).
 *  - `submitted → cancelled`: Kyle withdraws a move he approved before an executor ran it (audit BUG-014). The
 *    executors re-read the row right before each save, so a withdrawn move is not sent.
 *  - `reported_done → alerted`: Kyle takes back a Done he tapped by mistake, within 24 hours, and the by-hand card is
 *    back (audit U-08; his card Dec 22 2026, "Undo for 24 hours"). Only @fa/db `undoDone` takes this step.
 */
export const ACTION_TRANSITIONS: Readonly<Record<ActionStatus, readonly ActionStatus[]>> = {
  proposed: ["awaiting_approval", "alerted", "submitted", "expired", "cancelled"],
  awaiting_approval: ["submitted", "alerted", "expired", "cancelled"],
  alerted: ["confirmed", "reported_done", "expired", "cancelled"],
  submitted: ["confirmed", "failed", "expired", "cancelled"],
  confirmed: [],
  reported_done: ["confirmed", "alerted"],
  failed: [],
  expired: [],
  cancelled: [],
};

/**
 * What a tap on an alert button means for the ledger: the step whose `from` is the action's current
 * status. "Done" only applies to a move that was alerted (the alert marks it so when it goes out);
 * approve and reject also take a move still `proposed`, the state a planner-queued move is in. Reject also takes an
 * approved move no executor has run yet (`submitted`): Kyle withdrawing his Approve (audit BUG-014).
 */
export type ApprovalDecision = "approve" | "reject" | "done";
export const APPROVAL_TRANSITIONS: Readonly<Record<ApprovalDecision, ReadonlyArray<{ from: ActionStatus; to: ActionStatus }>>> = {
  done: [{ from: "alerted", to: "reported_done" }],
  approve: [{ from: "awaiting_approval", to: "submitted" }, { from: "proposed", to: "submitted" }],
  reject: [{ from: "awaiting_approval", to: "cancelled" }, { from: "alerted", to: "cancelled" }, { from: "proposed", to: "cancelled" }, { from: "submitted", to: "cancelled" }],
};

export const AUTOMATION_LEVELS = ["off", "observe", "recommend", "approve", "auto"] as const;
export type AutomationLevel = (typeof AUTOMATION_LEVELS)[number];

/**
 * JSON with object keys sorted at every level, so equal content always hashes the same. Plain JSON only: a Date, Map,
 * Set or other class instance, an undefined array element, a non-finite number, a function, a symbol or a bigint throws
 * (audit BUG-206: they used to read as `{}`, `[]` or `null`, so two different moves could share an idempotency key). An
 * object property that is undefined is left out, as JSON leaves it out.
 */
export function canonicalJson(value: unknown): string {
  return canonical(value, "");
}

function canonical(value: unknown, path: string): string {
  const notJson = (what: string) => new TypeError(`canonicalJson: ${path || "the value"} is not plain JSON (${what})`);
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw notJson(String(value));
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    // Array.from visits holes as undefined, so a sparse array is refused like an undefined element.
    return `[${Array.from(value, (v: unknown, i) => {
      if (v === undefined) throw notJson(`element ${i} is undefined`);
      return canonical(v, `${path}[${i}]`);
    }).join(",")}]`;
  }
  if (typeof value === "object") {
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw notJson(`a ${(value as { constructor?: { name?: string } }).constructor?.name || "non-plain object"}`);
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v, path ? `${path}.${k}` : k)}`).join(",")}}`;
  }
  throw notJson(typeof value);
}

/** A plain decimal (sign, digits, point, exponent): `Number` alone reads " " as 0 and "0x10" as 16 (audit BUG-213). */
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * The one strict reading of a data cell as a number, shared by every CSV parser (audits BUG-213, H-13): `missing` for an
 * absent, blank, whitespace or "NA" cell; `invalid` for text that is not a plain decimal (hex, words, "1,234") or is
 * not finite; else the number.
 */
export function strictNumber(raw: unknown): number | "missing" | "invalid" {
  const v = raw === undefined || raw === null ? "" : String(raw).trim();
  if (v === "" || v === "NA") return "missing";
  if (!DECIMAL.test(v)) return "invalid";
  const n = Number(v);
  return Number.isFinite(n) ? n : "invalid";
}

/** The calendar day in Pacific time ("YYYY-MM-DD"). The one copy (audit H-15: 17 files each had their own). */
export function pacificDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/**
 * The NFL season (its start year: 2026 = 2026-27) a moment falls in, by its Pacific date: from March on (the NFL's league
 * year), that year's; January and February belong to the season that began the September before. The one copy: the
 * worker's `env.season()` and the PC executor's default `--season` (audit BUG-041 of Dec 27 2026: the PC's was a fixed 2026).
 */
export function nflSeasonAt(now: Date): number {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" }).format(now).split("-").map(Number);
  return y! - (m! < 3 ? 1 : 0);
}

/**
 * A moment as Kyle reads it: Pacific time, "Dec 14, 9:05 AM PST" (PDT in summer). For ledger notes, console lines and
 * anything else written for him; the instant itself stays an ISO string or a Date wherever code reads it (audit B-39).
 */
export function pacificStamp(d: Date, opts: { seconds?: boolean } = {}): string {
  if (Number.isNaN(d.getTime())) return "unknown time";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...(opts.seconds ? { second: "2-digit" } : {}), timeZone: "America/Los_Angeles", timeZoneName: "short" }).format(d);
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The key that makes a move impossible to record twice: same league, period, type and contents. */
export function idempotencyKey(input: {
  leagueId: string;
  period: Period;
  type: ActionType;
  payload: unknown;
}): string {
  return sha256Hex(
    canonicalJson({
      leagueId: input.leagueId,
      period: periodKey(input.period),
      type: input.type,
      payload: input.payload,
    }),
  );
}

/**
 * The key of a move's later revision (audit BUG-004): the same move made again in the same period after its earlier row
 * ended (confirmed, failed, expired, cancelled) is a new row whose key is the base key plus `:r<n>`, n = 2, 3, ...; the
 * first row keeps the base key. The unique constraint still makes each revision impossible to record twice.
 */
export function revisionKey(baseKey: string, revision: number): string {
  return revision <= 1 ? baseKey : `${baseKey}:r${revision}`;
}

/** The base key and revision number of a stored key (`<base>` is revision 1, `<base>:r<n>` revision n). */
export function keyRevision(key: string): { base: string; revision: number } {
  const m = /^(.*):r(\d+)$/.exec(key);
  return m ? { base: m[1]!, revision: Number(m[2]) } : { base: key, revision: 1 };
}

/** True for an actor that is Kyle himself (the site, an alert link, Slack, ntfy): "kyle:site", "kyle:link"... */
export function isKyleActor(actor: string | null | undefined): boolean {
  return !!actor && /^kyle\b/i.test(actor);
}

/**
 * The ramp-up ladder (observe -> lineups/IR -> waivers -> trades) is expressed per action type as an
 * automation level. What the executor may do with a move at each level:
 *   off, observe  -> nothing is ever sent to the platform;
 *   recommend     -> Kyle is alerted; the executor runs a move only after he taps Approve (status submitted);
 *   approve       -> same as recommend, without the "do it yourself" option in the alert;
 *   auto          -> the planner may queue the move itself (proposed -> submitted) and the executor runs it.
 */
export type ExecutionPolicy = "never" | "after-approval" | "auto";

/** Who submits a move at automation level `auto` (the planner itself, no Approve), as the ledger event's actor. */
export const AUTO_ACTOR = "policy:auto";

/** Kyle acting on the site (a decision button, a move he built himself): the executors count it as his own approval. */
export const SITE_ACTOR = "kyle:site";

/**
 * The note an executor writes when a pickup is confirmed as a waiver claim placed: the platform shows the claim
 * pending, not the player on the roster. Whether the claim won is read later from the roster imports.
 */
export const WAIVER_CLAIM_NOTE = "waiver claim placed";
export function isWaiverClaimNote(note: string | null | undefined): boolean {
  return !!note && note.startsWith(WAIVER_CLAIM_NOTE);
}
/** A claim placed while the player is on waivers has resolved after the league's 2-day waiver period, plus a day. */
export const WAIVER_CLAIM_SETTLE_MS = 3 * 86_400_000;

export function executionPolicy(level: AutomationLevel | undefined): ExecutionPolicy {
  switch (level) {
    case "auto":
      return "auto";
    case "recommend":
    case "approve":
      return "after-approval";
    default:
      return "never";
  }
}

/** A step of a row's history, as `@fa/db` `history` gives it. */
export interface StatusStep {
  fromStatus: string | null;
  toStatus: string;
  actor: string;
}

/**
 * Kyle's own Approve put the row in `submitted`: the step into it (there is one at most, the lifecycle never returns
 * there; a note on a submitted row is not one) was made by him, on the site, an alert link or Slack (`isKyleActor`).
 */
export function kyleApproved(events: ReadonlyArray<StatusStep>): boolean {
  return events.some((e) => e.toStatus === "submitted" && e.fromStatus !== "submitted" && isKyleActor(e.actor));
}

/**
 * Whether an executor may run a submitted row at its type's level: one rule for every executor (audit Dec 22 2026,
 * H-03; the Hawks' and Gwinnett's used to refuse only a row the `auto` rule submitted, Yahoo's and the Slack sender's
 * asked for Kyle's own step). Below recommend, never. At `auto`, whoever submitted it. After approval (recommend,
 * approve), only a row Kyle's own Approve submitted, or one the caller names as going by itself under Approve
 * (`automatic`: the G-League auto raise and auto drop, Kyle, Dec 7 2026). A row submitted under any other name, a future
 * job's included, is not Kyle's and does not run.
 */
export function mayRunSubmitted(level: AutomationLevel | undefined, events: ReadonlyArray<StatusStep>, opts: { automatic?: boolean } = {}): boolean {
  const policy = executionPolicy(level);
  if (policy === "never") return false;
  if (policy === "auto") return true;
  return opts.automatic === true || kyleApproved(events);
}

export * from "./random";
/**
 * Yahoo's "market": how the league's managers price a player, read off the league's players list
 * (preseason rank, season-to-date rank, percent rostered). The rows are resolved to canonical ids
 * by the Yahoo connector (`resolveMarket`); the planner maps the ranks onto its own value curve
 * (`@fa/decisions` market.ts). Stored as a `market` snapshot and carried in `PlanInput.market`.
 */
export interface MarketSnapshotRow {
  /** Canonical id. */
  id: string;
  name: string;
  position: string;
  yahooId: string;
  /** The owning team's display name as Yahoo shows it. */
  owner: string;
  /** Season-to-date fantasy points under the league's scoring, as Yahoo posts them. */
  fanPts: number;
  /** Yahoo's preseason overall rank (fixed for the season). */
  preRank: number;
  /** Yahoo's current overall rank (= the season-to-date points rank). */
  curRank: number;
  /** 0-100. */
  pctRostered: number;
  /** How the row was matched: "yahoo-id" or "exact-name". */
  via: string;
}

export interface MarketSnapshot {
  season: number;
  week: number;
  /** ISO instant the page (or the psv) was read. */
  fetchedAt: string;
  /** "yahoo-page" (the players list parsed by the connector) or "atmfl-psv" (the psv ATMFL's scraper writes). */
  source: string;
  rows: MarketSnapshotRow[];
  /** Rows that did not resolve to exactly one canonical id; nothing is guessed. */
  unresolved: Array<{ name: string; yahooId: string; owner: string; reason: string }>;
}
export * from "./protected";
