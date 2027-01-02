/**
 * Gwinnett's rookie draft day board (Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct",
 * item 6: "Rookie draft day. A live board that updates as picks are made and suggests trading up or down";
 * docs/BASEBALL-DRAFT-DAY.md). The AAA league's FYPD takes the 2026 Rule 4 class (docs/BASEBALL-DRAFT.md): six rounds,
 * each team's pool "based on draft slot", each player's **real signing bonus** taken from it, and "Any draft selection
 * that puts your bonus pool allotment in the negative will be reversed with the loss of the draft pick in question" (the
 * CBA). The board is built from FODS's draft room as the worker reads it (`/baseball/draft-room`, read as the desk reads
 * its offseason pages: words and tables), the class file (`fixtures/models/mlb-fypd-<year>.json`, `fa-mlb fypd`: each
 * player's bonus and his value in the league's dollars) and the rules file (`leagues/baseball/draft.json`).
 *
 * What it says: who is gone and who is on the clock, Gwinnett's picks and pool, and **the best pick**: each candidate
 * weighed as his value plus the best Gwinnett can still do with its later picks and the pool he leaves, over seeded
 * simulations of the other 29 teams (each takes the best player left by a noisy reading of where the real draft took
 * him: σ in log(pick), learned from the room's own picks once there are enough). Never a player whose bonus the pool
 * cannot pay, never one that leaves too little for the picks still to come.
 *
 * Trading up or down: the CBA says "Regular draft picks CANNOT be traded" and "Competitive Balance Round A or B draft
 * picks CAN be traded only by the original team holding the draft pick rights". So the only trade the board can suggest
 * is for another team's competitive-balance pick, and only when both sides gain: Gwinnett's farm prospects worth more to
 * the holder than the pick is, and less to Gwinnett than the pick adds to its draft. Such an offer goes to the trade agent
 * like any other, a DM from Kyle only after his Approve (`withDraftPitches`). Nothing here makes a pick or a trade.
 */
import { seedFromString, seededRandom } from "@fa/core";
import { z } from "zod";
import type { BaseballPageState, BaseballRosterPage, BaseballTableRow } from "./desk";
import { type MlbValuesFile, playerNameKey } from "./strength";
import type { TradeSheet, TradeSheetOffer } from "./trade-agent";
import { pacificDay } from "@fa/core";

export const BASEBALL_DRAFT_KIND = "baseball-draft";
/** The draft room's page kept whole when the board cannot read its picks (to fit the reader to the real page). */
export const BASEBALL_DRAFT_ROOM_HTML_KIND = "baseball-draft-room-html";
export const MLB_FYPD_FILE = (year: number) => `fixtures/models/mlb-fypd-${year}.json`;

/* ------------------------------------------------------------ the class file ------------------------------------------------------------ */

const classPlayer = z.object({
  mlbamId: z.number().int(),
  name: z.string().min(1),
  pos: z.string(),
  kind: z.enum(["HS", "college"]),
  school: z.string().optional(),
  schoolClass: z.string().nullable().optional(),
  age: z.number().nullable().optional(),
  club: z.string().nullable().optional(),
  pick: z.number().int().positive(),
  round: z.string(),
  rank: z.number().int().nullable().optional(),
  slot: z.number().nullable().optional(),
  bonus: z.number().positive(),
  bonusPick: z.number().int().positive(),
  valueM: z.number().nonnegative(),
  valuePickM: z.number(),
  valueBonusM: z.number(),
  hit: z.number().nullable().optional(),
});
const classFile = z.object({
  version: z.literal(1),
  draftYear: z.number().int(),
  builtAt: z.string(),
  reading: z.enum(["pick", "bonus"]),
  model: z.string(),
  note: z.string().optional(),
  inputs: z.record(z.string(), z.unknown()),
  curve: z.record(z.string(), z.array(z.tuple([z.number(), z.number()]))),
  slots: z.record(z.string(), z.number()),
  players: z.array(classPlayer).min(1),
});
export type ClassPlayer = z.infer<typeof classPlayer>;
export type ClassFile = z.infer<typeof classFile>;

export function parseClassFile(raw: unknown): ClassFile {
  const r = classFile.safeParse(raw);
  if (!r.success) throw new Error(`mlb-fypd file: ${r.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return r.data;
}

/* ------------------------------------------------------------ the rules file ------------------------------------------------------------ */

const configSchema = z.object({
  note: z.string().optional(),
  draftYear: z.number().int(),
  rounds: z.number().int().positive(),
  teams: z.number().int().positive(),
  order: z.object({
    /** The CBA names no snake: the same slot every round until FODS shows the order. */
    straight: z.boolean(),
    /** Gwinnett's slot when known by hand (Justin's word); null until then. */
    slot: z.number().int().positive().nullable(),
    /** The slots it can be, from what is known (a 2026 division winner out before the final: 19-28). */
    slotRange: z.tuple([z.number().int().positive(), z.number().int().positive()]),
    evidence: z.string().optional(),
  }),
  pool: z.object({
    /** Gwinnett's pool by hand (Justin's word, or FODS's page) in dollars; null: FODS's room, else the slot table. */
    amount: z.number().positive().nullable(),
    evidence: z.string().optional(),
  }),
  cbPicks: z.object({
    /** Whether a competitive-balance pick brings its slot's money into the pool (as in MLB): a question for Justin. */
    addPool: z.boolean(),
    /**
     * The team each competitive-balance pick was given to (Justin's list, when he gives one), by overall pick or round:
     * the CBA lets only that team trade it (audit BUG-055). The room's own "from" or "via" wins over it.
     */
    awards: z.array(z.object({ overall: z.number().int().positive().optional(), round: z.string().optional(), team: z.string() })).optional(),
    evidence: z.string().optional(),
  }),
  availability: z.object({
    /** The other teams' noise around the real draft's order, in log(pick). */
    sigma: z.number().positive(),
    /** Picks' worth of weight the prior σ keeps once the room's own picks are read. */
    priorPicks: z.number().nonnegative(),
  }),
  sims: z.number().int().positive(),
  candidates: z.number().int().positive(),
  /** The pool's dollars per unit in the knapsack ($25,000: a bonus is rounded up to it). */
  unit: z.number().positive(),
  reads: z.object({
    everyMinutes: z.number().positive(),
    onDeckMinutes: z.number().positive(),
    onDeckPicks: z.number().int().nonnegative(),
    fromHourPT: z.number().int().min(0).max(23),
    toHourPT: z.number().int().min(1).max(24),
    maxPerDay: z.number().int().positive(),
    /** While the room is closed: one read of it at this hour each day (the desk reads it each morning too); null: none. */
    closedCheckHourPT: z.number().int().min(0).max(23).nullable(),
    /** A commissioner's Slack post about the draft since the last read starts one (at most this often). */
    slackMinutes: z.number().positive(),
  }),
  /** A push when Gwinnett is this many picks away (0: on the clock). */
  pushPicksAway: z.array(z.number().int().nonnegative()),
  trade: z.object({ minGainM: z.number().nonnegative(), maxGive: z.number().int().positive(), holderMarginM: z.number().nonnegative() }),
  questions: z.array(z.string()).optional(),
});
export type DraftConfig = z.infer<typeof configSchema> & {
  myTeam: { id: string; name: string };
  /** The league's teams by FODS id (desk.json `teams`): the holder of a pick the board would trade for. */
  franchises: Array<{ id: string; name: string }>;
};

export function parseDraftConfig(raw: unknown, desk: unknown): DraftConfig {
  const r = configSchema.safeParse(raw);
  if (!r.success) throw new Error(`draft.json: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const d = (desk ?? {}) as { myTeam?: { id: string; name: string }; teams?: Array<{ id: string; name: string }> };
  if (!d.myTeam?.id || !d.myTeam.name) throw new Error("desk.json needs myTeam");
  const [lo, hi] = r.data.order.slotRange;
  if (lo > hi || hi > r.data.teams) throw new Error("draft.json: order.slotRange must be low to high within the league");
  return { ...r.data, myTeam: d.myTeam, franchises: d.teams ?? [] };
}

/* ------------------------------------------------------------ the draft room ------------------------------------------------------------ */

export type RoomStatus = "closed" | "open" | "done";

/** One pick as the room shows it (made when it has a player). */
export interface RoomPick {
  overall?: number;
  round?: string;
  roundPick?: number;
  team?: string;
  player?: string;
  playerId?: string;
  bonus?: number;
  /** "CB-A", "Comp B"…: a competitive-balance pick (the only kind the CBA lets a team trade). */
  cb?: boolean;
  /** The team the pick came from, when the room says ("From" / "Via" column, or "(from X)" / "via X" by the team). */
  from?: string;
}

export interface DraftRoom {
  status: RoomStatus;
  title: string;
  /** The room's words when it is closed or done (what the commissioner's page says). */
  words?: string;
  /** The picks, made and to come, in order, when the room shows them. */
  picks: RoomPick[];
  onTheClock?: { overall?: number; team?: string };
  /** Gwinnett's pool as the room shows it (total and left), when it does. */
  pool?: { total?: number; left?: number };
  /** False when the room is open but the board found no pick table: the page is kept for a session to fit the reader. */
  layoutKnown: boolean;
}

const words = (s: string) => s.replace(/\s+/g, " ").trim();
const CLOSED = /draft room is closed|has not opened the draft room|room (?:is )?not open|not opened yet|opens? when the draft is ready/i;
const DONE = /draft (?:is |has )?(?:complete|completed|finished|over|ended)|all picks (?:are )?made/i;

function dollars(s: string | undefined): number | undefined {
  const m = words(s ?? "").match(/\$\s*(-?[\d,]+(?:\.\d+)?)\s*([MK])?/i);
  if (!m) return undefined;
  const n = Number(m[1]!.replace(/,/g, ""));
  if (!Number.isFinite(n)) return undefined;
  const mult = m[2]?.toUpperCase() === "M" ? 1e6 : m[2]?.toUpperCase() === "K" ? 1e3 : 1;
  return Math.round(n * mult);
}

/** "1.05" → round 1, pick 5; "R2 P3", "Rd 2, Pick 3" too; a bare number is the overall pick. */
export function pickNumber(s: string | undefined, teams: number): { overall?: number; round?: string; roundPick?: number } {
  const t = words(s ?? "");
  let m = t.match(/^(\d{1,2})\.(\d{1,2})$/);
  if (m) return { round: m[1], roundPick: Number(m[2]), overall: (Number(m[1]) - 1) * teams + Number(m[2]) };
  m = t.match(/^(?:r|rd|round)\s*(\d{1,2})\s*[,\-–]?\s*(?:p|pk|pick)\s*(\d{1,2})$/i);
  if (m) return { round: m[1], roundPick: Number(m[2]), overall: (Number(m[1]) - 1) * teams + Number(m[2]) };
  m = t.match(/^(?:#|no\.?\s*|pick\s*)?(\d{1,3})$/i);
  if (m) return { overall: Number(m[1]) };
  return {};
}

type Role = "overall" | "round" | "roundPick" | "team" | "player" | "bonus" | "pool" | "left" | "from";
function roleOf(h: string): Role | undefined {
  const x = words(h).toLowerCase();
  if (/^(from|via|orig\.?|original|original team|original owner|originally|acquired from|traded from)$/.test(x)) return "from";
  if (/^(overall|ovr|overall pick|pick ?#|#|no\.?|pick no\.?|pick|selection #)$/.test(x)) return "overall";
  if (/^(round|rd|rnd)$/.test(x)) return "round";
  if (/^(round pick|pick in round|rd pick)$/.test(x)) return "roundPick";
  if (/^(team|owner|franchise|drafting team|fantasy team)$/.test(x)) return "team";
  if (/^(player|selection|selected|drafted|prospect|name|pick made)$/.test(x)) return "player";
  if (/^(pool|bonus pool|total pool|pool total|allotment|bonus pool allotment)$/.test(x)) return "pool";
  if (/bonus|signing|cost/.test(x)) return "bonus";
  if (/remaining|left|available pool/.test(x)) return "left";
  return undefined;
}

function cellsByRole(headers: string[], row: BaseballTableRow): Partial<Record<Role, string>> {
  const out: Partial<Record<Role, string>> = {};
  for (const h of headers) {
    const r = roleOf(h);
    if (r && out[r] === undefined) out[r] = row.cells[h] ?? "";
  }
  return out;
}

/**
 * The draft room as its page state shows it. Written before the room ever opened (Dec 2026: "Draft Room is Closed"), so
 * it reads by words, not by a known layout: a table with a player column and a pick or round column is the picks; a
 * table with a team and a pool column is the pools; "on the clock" / "now picking" in its words names the pick being
 * made. An open room with none of these is `layoutKnown: false`, and the worker keeps the page for a session to fit this.
 */
export function readDraftRoom(state: BaseballPageState, o: { teams: number; rounds: number; myTeam: string }): DraftRoom {
  const all = words(`${state.title} ${state.text}`);
  const title = words(state.title);
  if (CLOSED.test(all)) return { status: "closed", title, words: words(state.text).slice(0, 400), picks: [], layoutKnown: true };
  const picks: RoomPick[] = [];
  let pool: DraftRoom["pool"];
  for (const t of state.tables) {
    const roles = new Set(t.headers.map(roleOf).filter(Boolean));
    if (roles.has("player") && (roles.has("overall") || roles.has("round"))) {
      for (const row of t.rows) {
        const c = cellsByRole(t.headers, row);
        const n = pickNumber(c.overall, o.teams);
        const round = n.round ?? (c.round ? words(c.round) : undefined);
        const roundPick = n.roundPick ?? (c.roundPick ? Number(words(c.roundPick)) || undefined : undefined);
        const overall = n.overall ?? (round && /^\d+$/.test(round) && roundPick ? (Number(round) - 1) * o.teams + roundPick : undefined);
        const player = words(c.player ?? "");
        const cb = /\b(cb|comp|competitive)\b|^c[ab]$|-[ab]$/i.test(round ?? "") || /competitive balance|comp(?:\.|etitive)? (?:round )?[ab]\b/i.test(Object.values(row.cells).join(" "));
        // A traded pick's original team (audit BUG-055): its own column, else "(from X)" / "via X" beside the holder.
        const teamCell = c.team ? words(c.team) : undefined;
        const fromInTeam = teamCell?.match(/^(.*?)\s*(?:\(\s*(?:from|via)\s+([^)]+)\)|\b(?:from|via)\s+(.+))$/i);
        const team = fromInTeam?.[1] ? words(fromInTeam[1]) : teamCell;
        const from = (c.from ? words(c.from) : "") || (fromInTeam ? words(fromInTeam[2] ?? fromInTeam[3] ?? "") : "");
        picks.push({
          ...(overall ? { overall } : {}),
          ...(round ? { round } : {}),
          ...(roundPick ? { roundPick } : {}),
          ...(team ? { team } : {}),
          ...(from && !/^(--|—|-)$/.test(from) ? { from } : {}),
          ...(player && !/^(--|—|-|tbd|on the clock|—\s*)$/i.test(player) ? { player } : {}),
          ...(row.playerId && player ? { playerId: row.playerId } : {}),
          ...(dollars(c.bonus) !== undefined ? { bonus: dollars(c.bonus)! } : {}),
          ...(cb ? { cb: true } : {}),
        });
      }
    } else if (roles.has("team") && (roles.has("pool") || roles.has("left"))) {
      for (const row of t.rows) {
        const c = cellsByRole(t.headers, row);
        if (playerNameKey(c.team ?? "") !== playerNameKey(o.myTeam)) continue;
        pool = { ...(dollars(c.pool) !== undefined ? { total: dollars(c.pool)! } : {}), ...(dollars(c.left) !== undefined ? { left: dollars(c.left)! } : {}) };
      }
    }
  }
  const lines = state.lines?.length ? state.lines : [state.text];
  let onTheClock: DraftRoom["onTheClock"];
  for (const l of lines) {
    const m = words(l).match(/(?:on the clock|now picking|current pick|up now)\s*[:\-–—]?\s*(.*)$/i);
    if (!m) continue;
    const rest = m[1] ?? "";
    const num = rest.match(/(?:pick\s*)?(\d{1,2}\.\d{1,2}|#\s*\d{1,3}|\b\d{1,3}\b)/i)?.[1];
    const n = num ? pickNumber(num.replace(/\s+/g, ""), o.teams) : {};
    const team = rest.replace(/\(?\s*(?:pick\s*)?(?:\d{1,2}\.\d{1,2}|#\s*\d{1,3}|\b\d{1,3}\b)\s*\)?/i, "").replace(/^[\s:\-–—,]+|[\s:\-–—,]+$/g, "");
    onTheClock = { ...(n.overall ? { overall: n.overall } : {}), ...(team ? { team } : {}) };
    break;
  }
  if (!pool) {
    for (const l of lines) {
      const w = words(l);
      if (/bonus pool|your pool|pool remaining|remaining pool/i.test(w)) {
        const d = dollars(w);
        if (d === undefined) continue;
        pool = /remaining|left/i.test(w) ? { ...(pool ?? {}), left: d } : { ...(pool ?? {}), total: d };
      }
    }
  }
  picks.sort((a, b) => (a.overall ?? 1e9) - (b.overall ?? 1e9));
  // Done when the room says so, or when it lists the whole draft with every pick made (a list of only the picks made so
  // far is an open room).
  const status: RoomStatus = DONE.test(all) || (picks.length >= o.teams * o.rounds && picks.every((p) => p.player)) ? "done" : "open";
  const layoutKnown = picks.length > 0;
  return { status, title, ...(status === "done" ? { words: words(state.text).slice(0, 400) } : {}), picks, ...(onTheClock ? { onTheClock } : {}), ...(pool ? { pool } : {}), layoutKnown };
}

/* ------------------------------------------------------------ the arithmetic ------------------------------------------------------------ */

/** Gwinnett's overall picks for a slot: the same slot every round (the CBA names no snake), or snaking when told. */
export function slotPicks(slot: number, rounds: number, teams: number, straight = true): number[] {
  return Array.from({ length: rounds }, (_, r) => (straight || r % 2 === 0 ? r * teams + slot : r * teams + (teams + 1 - slot)));
}

/** The pool read as the real draft's slot values at the same overall numbers (the CBA: "based on draft slot"). */
export function poolFromSlots(picks: readonly number[], slots: Readonly<Record<string, number>>): number {
  return picks.reduce((s, n) => s + (slots[String(n)] ?? 0), 0);
}

/** A standard normal draw (Box-Muller) from a seeded uniform. */
function normal(rnd: () => number): number {
  const u = Math.max(rnd(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}

/** One simulation's order the other teams take the players left in: by log(real pick) plus σ of noise. */
export function simQueue(pool: readonly { pick: number }[], sigma: number, rnd: () => number): number[] {
  const score = pool.map((p) => Math.log(p.pick) + (sigma > 0 ? sigma * normal(rnd) : 0));
  return pool.map((_, i) => i).sort((a, b) => score[a]! - score[b]! || pool[a]!.pick - pool[b]!.pick);
}

/**
 * The most value Gwinnett can take with its picks still to come, given one simulation's queue (the order the others take
 * players in) and the pool. `othersBefore[j]`: the other teams' picks between now and Gwinnett's j-th pick still to come.
 * A player at queue place q is still there for that pick when q − j ≥ othersBefore[j] (the j picks Gwinnett made before
 * it all sit ahead of him: taking them in queue order loses nothing). A knapsack over the pool in `unit`s; picks the
 * pool cannot pay are left unmade (the CBA reverses a pick that puts the pool under zero).
 */
export function bestFuture(
  queue: readonly number[],
  value: readonly number[],
  cost: readonly number[],
  othersBefore: readonly number[],
  pool: number,
  unit: number,
): { value: number; first?: number; made: number } {
  const k = othersBefore.length;
  if (!k || pool < 0) return { value: 0, made: 0 };
  const cap = Math.floor(pool / unit + 1e-9);
  const W = cap + 1;
  const NEG = -1e18;
  const dp = new Float64Array((k + 1) * W).fill(NEG);
  // The first pick behind each state (its player), to name the plan's next player.
  const firstOf = new Int32Array((k + 1) * W).fill(-1);
  dp[0] = 0;
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]!;
    const c = Math.ceil(cost[i]! / unit - 1e-9);
    if (c > cap) continue;
    const v = value[i]!;
    for (let j = Math.min(k - 1, q); j >= 0; j--) {
      if (q - j < othersBefore[j]!) continue;
      const from = j * W;
      const to = (j + 1) * W;
      for (let b = cap - c; b >= 0; b--) {
        const cur = dp[from + b]!;
        if (cur <= NEG / 2) continue;
        const nv = cur + v;
        if (nv > dp[to + b + c]!) {
          dp[to + b + c] = nv;
          firstOf[to + b + c] = j === 0 ? i : firstOf[from + b]!;
        }
      }
    }
  }
  // The most value over every number of picks made (a pick left unmade is worth nothing; more picks are not better
  // in themselves), the fewer picks on a tie.
  let best = 0;
  let bj = 0;
  let bb = 0;
  for (let j = 1; j <= k; j++)
    for (let b = 0; b < W; b++)
      if (dp[j * W + b]! > best + 1e-12) {
        best = dp[j * W + b]!;
        bj = j;
        bb = b;
      }
  return { value: best, made: bj, ...(bj > 0 && firstOf[bj * W + bb]! >= 0 ? { first: firstOf[bj * W + bb]! } : {}) };
}

/* ------------------------------------------------------------ the board ------------------------------------------------------------ */

export interface BoardPlayer {
  mlbamId: number;
  name: string;
  pos: string;
  kind: "HS" | "college";
  club?: string;
  /** Where the real draft took him. */
  pick: number;
  bonus: number;
  valueM: number;
  hit?: number;
  /** The chance he is still there at Gwinnett's next pick (the simulations). */
  there?: number;
  /** His value plus the most Gwinnett's later picks are expected to add with the pool he leaves, $M. */
  totalM?: number;
  /** False when the pool cannot pay his bonus and still make the picks to come. */
  fits: boolean;
}

export interface MadePick {
  overall?: number;
  round?: string;
  team?: string;
  player: string;
  mlbamId?: number;
  bonus?: number;
  valueM?: number;
  mine: boolean;
  /** The room's player is not in the class file (not a signed 2026 pick by name). */
  unmatched?: boolean;
}

export interface DraftTradeIdea {
  key: string;
  team: string;
  /** The holder's FODS team id (desk.json's teams by name): the trade agent finds its owner by it. */
  teamId?: string;
  overall: number;
  round?: string;
  give: Array<{ name: string; fodsId: string; valueM: number }>;
  /** What the pick adds to Gwinnett's draft (value and, when it brings money, the pool), $M. */
  gwinnettGainM: number;
  /** What the holder gives up: the player it would take there, $M. */
  holderValueM: number;
  /** What the holder gains: the prospects less the pick, $M. */
  partnerGainM: number;
  text: string;
}

export interface DraftBoard {
  builtAt: string;
  draftYear: number;
  status: RoomStatus | "unread";
  /** Where the room's state came from: a live read of the room, the desk's morning read, or none yet. */
  source: "room" | "desk" | "none";
  roomReadAt?: string;
  roomWords?: string;
  layoutKnown: boolean;
  classBuiltAt: string;
  reading: "pick" | "bonus";
  order: { known: boolean; slot?: number; assumed: boolean; myPicks: number[]; note: string };
  pool: { total: number; spent: number; left: number; source: "room" | "config" | "slots"; reserve: number };
  /** The overall pick being made now. */
  current?: number;
  next?: { overall: number; picksAway: number; round: number };
  made: MadePick[];
  mine: Array<{ overall: number; player?: string; bonus?: number; valueM?: number }>;
  recommend?: { overall: number; player: BoardPlayer; alternatives: BoardPlayer[]; why: string };
  available: BoardPlayer[];
  /** Before the order is known: the six picks inside the pool for each slot Gwinnett can have. */
  plans: Array<{ slot: number; poolM: number; valueM: number; spentM: number; picks: Array<{ overall: number; name: string; pick: number; kind: string; bonusM: number; valueM: number }> }>;
  sigma: { used: number; observed?: number; picks: number };
  trades: { note: string; cbPicks: Array<{ overall: number; round?: string; team: string; gainM: number }>; ideas: DraftTradeIdea[] };
  notes: string[];
  questions: string[];
  push?: { title: string; body: string; keys: string[] };
  /** Push keys already sent (so each event is told once). */
  told: string[];
}

export interface DraftInput {
  now: Date;
  config: DraftConfig;
  file: ClassFile;
  /** The room as last read, with when and from where. */
  room?: { state: DraftRoom; readAt: string; source: "room" | "desk" };
  previous?: DraftBoard;
  /** Gwinnett's roster (the desk's newest read) and the model's values: the prospects a trade could offer. */
  gwinnett?: BaseballRosterPage;
  values?: MlbValuesFile;
}

const M = (x: number) => Math.round(x / 1e4) / 100;
const money = (x: number) => (Math.abs(x) >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : `$${Math.round(x / 1e3).toLocaleString("en-US")}K`);

/** The class by name key, a name two players share told apart by their real club when the room shows one. */
function classIndex(file: ClassFile): Map<string, ClassPlayer[]> {
  const out = new Map<string, ClassPlayer[]>();
  for (const p of file.players) out.set(playerNameKey(p.name), [...(out.get(playerNameKey(p.name)) ?? []), p]);
  return out;
}

/** σ from the room's own picks: each made pick's log place among the players left (by real pick), matched by simulation. */
export function observedSigma(steps: ReadonlyArray<{ chosen: number; left: readonly number[] }>, seed: number): number | undefined {
  if (steps.length < 5) return undefined;
  const logRank = (chosen: number, left: readonly number[]) => Math.log(1 + left.filter((p) => p < chosen).length);
  const obs = steps.reduce((s, x) => s + logRank(x.chosen, x.left), 0) / steps.length;
  const grid = [0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.65, 0.8, 1.0, 1.25, 1.5];
  let best = grid[0]!;
  let gap = Infinity;
  for (const s of grid) {
    const rnd = seededRandom(seed ^ Math.round(s * 1000));
    let tot = 0;
    let n = 0;
    for (let rep = 0; rep < 12; rep++)
      for (const x of steps) {
        let bi = 0;
        let bs = Infinity;
        for (let i = 0; i < x.left.length; i++) {
          const sc = Math.log(x.left[i]!) + s * normal(rnd);
          if (sc < bs) {
            bs = sc;
            bi = i;
          }
        }
        tot += logRank(x.left[bi]!, x.left);
        n++;
      }
    const g = Math.abs(tot / n - obs);
    if (g < gap) {
      gap = g;
      best = s;
    }
  }
  return best;
}

interface Pool {
  players: ClassPlayer[];
  value: number[];
  cost: number[];
}

function poolOf(players: readonly ClassPlayer[]): Pool {
  return { players: [...players], value: players.map((p) => p.valueM), cost: players.map((p) => p.bonus) };
}

/** Each pick's others-before count for Gwinnett's picks to come, the pick being made now `current`. */
function othersBefore(myPicks: readonly number[], current: number): number[] {
  return myPicks.map((g, j) => g - current - j);
}

/** The deterministic plan (σ = 0: the league takes players in the real draft's order) for a set of picks and a pool. */
export function planFor(players: readonly ClassPlayer[], myPicks: readonly number[], pool: number, unit: number, current = 1) {
  const P = poolOf(players);
  const queue = simQueue(P.players, 0, () => 0.5);
  const ob = othersBefore(myPicks, current);
  // Name each pick: rerun the knapsack keeping the choices (small: one run per slot).
  const k = myPicks.length;
  const cap = Math.floor(pool / unit + 1e-9);
  const W = cap + 1;
  const NEG = -1e18;
  const dp = new Float64Array((k + 1) * W).fill(NEG);
  const took = new Map<number, Uint8Array>();
  dp[0] = 0;
  queue.forEach((i, q) => {
    const c = Math.ceil(P.cost[i]! / unit - 1e-9);
    if (c > cap) return;
    const mark = new Uint8Array((k + 1) * W);
    let any = false;
    for (let j = Math.min(k - 1, q); j >= 0; j--) {
      if (q - j < ob[j]!) continue;
      for (let b = cap - c; b >= 0; b--) {
        const cur = dp[j * W + b]!;
        if (cur <= NEG / 2) continue;
        if (cur + P.value[i]! > dp[(j + 1) * W + b + c]!) {
          dp[(j + 1) * W + b + c] = cur + P.value[i]!;
          mark[(j + 1) * W + b + c] = 1;
          any = true;
        }
      }
    }
    if (any) took.set(q, mark);
  });
  // The most value over every number of picks made (as `bestFuture`).
  let j = 0;
  let b = 0;
  let best = 0;
  for (let jj = 1; jj <= k; jj++)
    for (let x = 0; x < W; x++)
      if (dp[jj * W + x]! > best + 1e-12) {
        best = dp[jj * W + x]!;
        j = jj;
        b = x;
      }
  const chosen: ClassPlayer[] = [];
  const made = j;
  for (let q = queue.length - 1; q >= 0 && j > 0; q--) {
    const mark = took.get(q);
    if (mark?.[j * W + b]) {
      const i = queue[q]!;
      chosen.push(P.players[i]!);
      b -= Math.ceil(P.cost[i]! / unit - 1e-9);
      j--;
    }
  }
  chosen.reverse();
  const value = chosen.reduce((s, p) => s + p.valueM, 0);
  return { picks: chosen.map((p, n) => ({ overall: myPicks[n]!, player: p })), valueM: value, spent: chosen.reduce((s, p) => s + p.bonus, 0), made };
}

/** Below this chance of lasting to Gwinnett's pick a player is a long shot: never the one the board says to take. */
export const LONG_SHOT = 0.15;

/**
 * The expected value of taking each candidate at Gwinnett's next pick (his value plus the best of its later picks with
 * the pool he leaves, averaged over the simulations) and every player's chance of still being there. Candidates are the
 * most valuable players the pool can pay (with the later picks still made) who have a real chance of lasting
 * (`LONG_SHOT`), and the best value per dollar among them; ranked, they are the order to take them in: the first still
 * there when Gwinnett picks.
 */
export function weighCandidates(o: {
  players: readonly ClassPlayer[];
  myPicks: readonly number[];
  current: number;
  poolLeft: number;
  sigma: number;
  sims: number;
  candidates: number;
  unit: number;
  seed: number;
}): { ranked: BoardPlayer[]; there: Map<number, number> } {
  const { players, myPicks, current, poolLeft, unit } = o;
  const there = new Map<number, number>();
  if (!myPicks.length || !players.length) return { ranked: [], there };
  const next = myPicks[0]!;
  const later = myPicks.slice(1);
  const before = next - current;
  // The cheapest bonuses that could fill the later picks: a candidate must leave at least that much.
  const cheapest = [...players.map((p) => p.bonus)].sort((a, b) => a - b);
  const reserve = cheapest.slice(0, later.length).reduce((s, x) => s + x, 0);
  const fits = (p: ClassPlayer) => p.bonus <= poolLeft - reserve + 1e-6;
  // The knapsack's players: the best 160 by value and the 25 cheapest (filler for the last picks). Players past these
  // are worth less than every one of them and cost more than the filler: never in a best plan.
  const keep = new Set<ClassPlayer>([...players].sort((a, b) => b.valueM - a.valueM || a.pick - b.pick).slice(0, 160));
  for (const p of [...players].sort((a, b) => a.bonus - b.bonus || a.pick - b.pick).slice(0, 25)) keep.add(p);
  const P = poolOf([...keep]);
  const rnd = seededRandom(o.seed);
  const sims = Math.max(1, o.sims);
  const queues: number[][] = [];
  const lasts = new Float64Array(P.players.length);
  for (let s = 0; s < sims; s++) {
    const queue = simQueue(P.players, o.sigma, rnd);
    queues.push(queue);
    queue.forEach((i, q) => {
      if (q >= before) lasts[i]! += 1;
    });
  }
  P.players.forEach((p, i) => there.set(p.mlbamId, Math.round((lasts[i]! / sims) * 100) / 100));
  const chance = (i: number) => lasts[i]! / sims;
  // Candidates: the best by value with a real chance of lasting, then the best value per dollar among those.
  const real = P.players.map((p, i) => ({ p, i })).filter((x) => fits(x.p) && chance(x.i) >= LONG_SHOT);
  const cands = [...real].sort((a, b) => b.p.valueM - a.p.valueM || a.p.pick - b.p.pick).slice(0, o.candidates);
  for (const x of [...real].sort((a, b) => b.p.valueM / b.p.bonus - a.p.valueM / a.p.bonus).slice(0, Math.ceil(o.candidates / 3))) if (!cands.includes(x)) cands.push(x);
  const totals = new Float64Array(cands.length);
  // With the candidate taken at the next pick, the others' picks before each later pick: from now, less Gwinnett's.
  const ob = later.map((g, j) => g - current - (j + 1));
  for (const queue of queues)
    cands.forEach((c, ci) => {
      const f = bestFuture(
        queue.filter((x) => x !== c.i),
        P.value,
        P.cost,
        ob,
        poolLeft - c.p.bonus,
        unit,
      );
      totals[ci]! += c.p.valueM + f.value;
    });
  const ranked = cands
    .map((c, ci) => ({ ...boardPlayer(c.p, true), there: Math.round(chance(c.i) * 100) / 100, totalM: Math.round((totals[ci]! / sims) * 10) / 10 }))
    .sort((a, b) => b.totalM - a.totalM || b.valueM - a.valueM);
  return { ranked, there };
}

function boardPlayer(p: ClassPlayer, fits: boolean): BoardPlayer {
  return { mlbamId: p.mlbamId, name: p.name, pos: p.pos, kind: p.kind, ...(p.club ? { club: p.club } : {}), pick: p.pick, bonus: p.bonus, valueM: p.valueM, ...(p.hit != null ? { hit: p.hit } : {}), fits };
}

const pacificNow = (d: Date) => d.toLocaleString("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Build the board (see the module's header). Pure: the worker reads, this decides, the worker saves and pushes. */
export function buildDraftBoard(input: DraftInput): DraftBoard {
  const { config: c, file, now } = input;
  const me = playerNameKey(c.myTeam.name);
  const room = input.room?.state;
  const status: DraftBoard["status"] = room ? room.status : "unread";
  const notes: string[] = [];
  const index = classIndex(file);

  // Who is gone.
  const made: MadePick[] = [];
  const taken = new Set<number>();
  for (const p of room?.picks ?? []) {
    if (!p.player) continue;
    const mine = !!p.team && playerNameKey(p.team) === me;
    const hits = index.get(playerNameKey(p.player)) ?? [];
    const hit = hits.length === 1 ? hits[0] : undefined;
    if (hit) taken.add(hit.mlbamId);
    for (const h of hits) taken.add(h.mlbamId); // two of a name: both treated as gone (the board never pushes a gone player)
    made.push({
      ...(p.overall ? { overall: p.overall } : {}),
      ...(p.round ? { round: p.round } : {}),
      ...(p.team ? { team: p.team } : {}),
      player: p.player,
      ...(hit ? { mlbamId: hit.mlbamId, valueM: hit.valueM } : {}),
      ...(p.bonus !== undefined ? { bonus: p.bonus } : hit ? { bonus: hit.bonus } : {}),
      mine,
      ...(hits.length ? {} : { unmatched: true }),
    });
  }
  const unmatched = made.filter((m) => m.unmatched);
  if (unmatched.length) notes.push(`${unmatched.length} pick${unmatched.length === 1 ? "" : "s"} the class file does not know by name (${unmatched.slice(0, 3).map((m) => m.player).join(", ")}${unmatched.length > 3 ? "…" : ""}): left out of the board's math, so check those names on FODS.`);

  // The order and Gwinnett's picks.
  const roomMine = (room?.picks ?? []).filter((p) => p.team && playerNameKey(p.team) === me && p.overall);
  const orderKnown = roomMine.length > 0;
  const slot = c.order.slot ?? undefined;
  const assumedSlot = slot ?? Math.round((c.order.slotRange[0] + c.order.slotRange[1]) / 2);
  const myAll = orderKnown ? roomMine.map((p) => p.overall!).sort((a, b) => a - b) : slotPicks(assumedSlot, c.rounds, c.teams, c.order.straight);
  const orderNote = orderKnown
    ? `From FODS's draft room: Gwinnett picks ${myAll.join(", ")}.`
    : slot
      ? `Gwinnett's slot ${slot} (by hand, draft.json): picks ${myAll.join(", ")}${c.order.straight ? "" : " (snake)"}.`
      : `Gwinnett's slot is not known yet (${c.order.slotRange[0]}-${c.order.slotRange[1]}: a 2026 division winner out before the final). The board assumes ${assumedSlot} (picks ${myAll.join(", ")}) until FODS shows the order.`;

  // The pick being made.
  const madeCount = (room?.picks ?? []).filter((p) => p.player).length;
  const current = room?.onTheClock?.overall ?? (status === "open" ? madeCount + 1 : 1);
  const myMade = made.filter((m) => m.mine);
  const myLeft = myAll.filter((g) => g >= current && !(room?.picks ?? []).some((p) => p.overall === g && p.player));

  // The pool.
  const slotsPool = poolFromSlots(myAll, file.slots);
  const pool = room?.pool?.total ?? c.pool.amount ?? slotsPool;
  const poolSource: DraftBoard["pool"]["source"] = room?.pool?.total !== undefined ? "room" : c.pool.amount ? "config" : "slots";
  const spent = myMade.reduce((s, m) => s + (m.bonus ?? 0), 0);
  const left = room?.pool?.left ?? pool - spent;
  if (poolSource === "slots") notes.push(`Pool assumed: the real 2026 draft's slot values at Gwinnett's ${myAll.length} picks (${money(slotsPool)}); the CBA says only "based on draft slot".`);
  if (left < 0) notes.push(`The pool is ${money(-left)} under zero: the CBA reverses the pick that put it there ("with the loss of the draft pick in question").`);

  // The players left.
  const remaining = file.players.filter((p) => !taken.has(p.mlbamId));
  const cheapest = [...remaining.map((p) => p.bonus)].sort((a, b) => a - b);
  const reserve = cheapest.slice(0, Math.max(0, myLeft.length - 1)).reduce((s, x) => s + x, 0);

  // σ: the room's own picks, once there are enough, weighed against the prior.
  const steps: Array<{ chosen: number; left: number[] }> = [];
  {
    const gone = new Set<number>();
    for (const m of made) {
      if (m.mlbamId === undefined) continue;
      const chosen = file.players.find((p) => p.mlbamId === m.mlbamId)!;
      if (!m.mine) steps.push({ chosen: chosen.pick, left: file.players.filter((p) => !gone.has(p.mlbamId)).map((p) => p.pick) });
      gone.add(m.mlbamId);
    }
  }
  const seed = seedFromString(`fypd-${file.draftYear}|${made.length}|${current}|${Math.round(left)}`);
  const observed = observedSigma(steps, seed);
  const n = steps.length;
  const sigma = observed === undefined ? c.availability.sigma : (n * observed + c.availability.priorPicks * c.availability.sigma) / (n + c.availability.priorPicks);

  // The best pick (while picks remain) and the list.
  let recommend: DraftBoard["recommend"];
  const live = status === "open" && !!room?.layoutKnown;
  const weighed = myLeft.length && live ? weighCandidates({ players: remaining, myPicks: myLeft, current, poolLeft: left, sigma, sims: c.sims, candidates: c.candidates, unit: c.unit, seed }) : { ranked: [], there: new Map<number, number>() };
  if (weighed.ranked.length) {
    const [top, ...alts] = weighed.ranked;
    const plain = [...weighed.ranked].sort((a, b) => b.valueM - a.valueM)[0]!;
    const later = myLeft.length - 1;
    const why =
      top!.mlbamId === plain.mlbamId
        ? `the most value likely left that the pool can pay with ${later} pick${later === 1 ? "" : "s"} still to make`
        : `${plain.name} is worth more alone ($${plain.valueM.toFixed(1)}M) but costs ${money(plain.bonus)}; ${top!.name} (${money(top!.bonus)}) leaves the pool for more over the rest of the draft`;
    recommend = { overall: myLeft[0]!, player: top!, alternatives: alts.slice(0, 4), why };
  }
  const weighedIds = new Map(weighed.ranked.map((w) => [w.mlbamId, w] as const));
  const available = [...remaining]
    .sort((a, b) => b.valueM - a.valueM || a.pick - b.pick)
    .slice(0, 40)
    .map((p) => {
      const w = weighedIds.get(p.mlbamId);
      if (w) return w;
      const t = weighed.there.get(p.mlbamId);
      return { ...boardPlayer(p, p.bonus <= left - reserve + 1e-6), ...(t !== undefined ? { there: t } : {}) };
    });

  // Before the order is known: the plan for each slot it can be.
  const plans: DraftBoard["plans"] = [];
  if (!orderKnown && status !== "done") {
    const [lo, hi] = c.order.slotRange;
    for (let s = lo; s <= hi; s++) {
      const picks = slotPicks(s, c.rounds, c.teams, c.order.straight);
      const pl = c.pool.amount ?? poolFromSlots(picks, file.slots);
      const plan = planFor(remaining, picks, pl, c.unit, Math.max(1, current));
      plans.push({ slot: s, poolM: M(pl), valueM: Math.round(plan.valueM * 10) / 10, spentM: M(plan.spent), picks: plan.picks.map((x) => ({ overall: x.overall, name: x.player.name, pick: x.player.pick, kind: x.player.kind, bonusM: M(x.player.bonus), valueM: x.player.valueM })) });
    }
  }

  // Trades: competitive-balance picks only (the CBA), and only when both sides gain.
  const trades = draftTrades({ input, room, me, remaining, myLeft, current, left, sigma, seed });

  if (!orderKnown && status === "open") notes.push("The room shows no Gwinnett pick yet: the board uses the assumed slot.");
  if (status === "open" && !room?.layoutKnown) notes.push("The room is open but the board could not find its pick table: its page is saved for a session to fit the reader. Use the list below and check who is gone on FODS.");
  notes.push(`Other teams are read as taking the best player left by where the real draft took him, give or take σ = ${sigma.toFixed(2)} in log(pick)${observed !== undefined ? ` (the room's own ${n} picks say ${observed.toFixed(2)})` : " (the prior: no picks read yet)"}.`);
  notes.push(`Values: the 2008-2016 draft curve at each player's own pick (studies/PREREG-fypd-v1.md: his bonus did not rank better), in the league's dollars (the next nine MLB seasons above the minimum, 0.9 a year).`);

  const nextPick = myLeft[0];
  const board: DraftBoard = {
    builtAt: now.toISOString(),
    draftYear: file.draftYear,
    status,
    source: input.room?.source ?? "none",
    ...(input.room ? { roomReadAt: input.room.readAt } : {}),
    ...(room?.words ? { roomWords: room.words } : {}),
    layoutKnown: room?.layoutKnown ?? true,
    classBuiltAt: file.builtAt,
    reading: file.reading,
    order: { known: orderKnown, ...(orderKnown ? {} : { slot: assumedSlot }), assumed: !orderKnown && !slot, myPicks: myAll, note: orderNote },
    pool: { total: pool, spent, left, source: poolSource, reserve },
    ...(live ? { current } : {}),
    ...(nextPick && live ? { next: { overall: nextPick, picksAway: nextPick - current, round: Math.floor((nextPick - 1) / c.teams) + 1 } } : {}),
    made,
    mine: myAll.map((g) => {
      const m = made.find((x) => x.mine && x.overall === g);
      return { overall: g, ...(m ? { player: m.player, ...(m.bonus !== undefined ? { bonus: m.bonus } : {}), ...(m.valueM !== undefined ? { valueM: m.valueM } : {}) } : {}) };
    }),
    ...(recommend ? { recommend } : {}),
    available,
    plans,
    sigma: { used: Math.round(sigma * 100) / 100, ...(observed !== undefined ? { observed } : {}), picks: n },
    trades,
    notes,
    questions: c.questions ?? [],
    told: [...(input.previous?.told ?? [])],
  };
  const p = draftPush(board, input.previous, c);
  if (p) board.push = p;
  return board;
}

/* ------------------------------------------------------------ trades ------------------------------------------------------------ */

function draftTrades(o: { input: DraftInput; room?: DraftRoom; me: string; remaining: ClassPlayer[]; myLeft: number[]; current: number; left: number; sigma: number; seed: number }): DraftBoard["trades"] {
  const c = o.input.config;
  const base = "Gwinnett's own picks cannot move: the CBA says \"Regular draft picks CANNOT be traded\". Only a competitive-balance pick can, and only by the team it was given to.";
  const open = (o.room?.picks ?? []).filter((p) => p.cb && !p.player && p.overall && p.overall >= o.current && p.team && playerNameKey(p.team) !== o.me);
  // Only the team a pick was given to may trade it (audit BUG-055): the room's "from", else Justin's list in draft.json.
  const award = (p: RoomPick) => c.cbPicks.awards?.find((a) => (a.overall !== undefined && a.overall === p.overall) || (a.overall === undefined && a.round !== undefined && p.round !== undefined && playerNameKey(a.round) === playerNameKey(p.round)))?.team;
  const original = (p: RoomPick) => p.from ?? award(p);
  const traded = open.filter((p) => original(p) !== undefined && playerNameKey(original(p)!) !== playerNameKey(p.team!));
  const cbs = open.filter((p) => !traded.includes(p));
  const unknown = cbs.filter((p) => original(p) === undefined).length;
  const tradedNote = traded.length ? ` ${traded.length} competitive-balance pick${traded.length === 1 ? " was" : "s were"} traded once already (${traded.map((p) => `No. ${p.overall}, ${p.team} from ${original(p)}`).join("; ")}): no longer tradeable, so not offered.` : "";
  const unknownNote = unknown ? ` The room does not show where ${unknown === 1 ? "one of these picks" : `${unknown} of these picks`} came from: the CBA lets only the team a pick was given to trade it, so check that before you approve an offer for ${unknown === 1 ? "it" : "one"}.` : "";
  if (!cbs.length) return { note: `${base}${tradedNote} ${o.room?.status === "open" ? "The room shows no competitive-balance pick still to be made by another team that it may trade." : "The room has not shown the order yet."}`, cbPicks: [], ideas: [] };
  // The gain of each pick to Gwinnett: the plan's expected value with it (and its money when the CBA's pool takes it) less without.
  const sims = Math.max(20, Math.floor(c.sims / 3));
  const expected = (picks: number[], pool: number) => {
    const P = poolOf([...o.remaining].sort((a, b) => b.valueM - a.valueM).slice(0, 160).concat([...o.remaining].sort((a, b) => a.bonus - b.bonus).slice(0, 25)));
    const rnd = seededRandom(o.seed ^ 0x5bd1e995);
    let tot = 0;
    for (let s = 0; s < sims; s++) tot += bestFuture(simQueue(P.players, o.sigma, rnd), P.value, P.cost, othersBefore(picks, o.current), pool, c.unit).value;
    return tot / sims;
  };
  const without = expected(o.myLeft, o.left);
  const cbPicks: DraftBoard["trades"]["cbPicks"] = [];
  const ideas: DraftTradeIdea[] = [];
  const prospects = gwinnettProspects(o.input);
  for (const p of cbs) {
    const picks = [...o.myLeft, p.overall!].sort((a, b) => a - b);
    const extra = c.cbPicks.addPool ? (o.input.file.slots[String(p.overall)] ?? 0) : 0;
    const gain = expected(picks, o.left + extra) - without;
    // What the holder gives up: the best value still there at that pick, on the same simulations' average (σ = 0 reading).
    const there = [...o.remaining].sort((a, b) => a.pick - b.pick).slice(Math.max(0, p.overall! - o.current));
    const holder = Math.max(0, ...there.map((x) => x.valueM));
    cbPicks.push({ overall: p.overall!, ...(p.round ? { round: p.round } : {}), team: p.team!, gainM: Math.round(gain * 10) / 10 });
    // The cheapest package of Gwinnett prospects (one or two) worth more to the holder than the pick, less to Gwinnett than the gain.
    const need = holder + c.trade.holderMarginM;
    const cap = gain - c.trade.minGainM;
    if (cap < need) continue;
    let pick: typeof prospects = [];
    let best = Infinity;
    for (let i = 0; i < prospects.length; i++) {
      const a = prospects[i]!;
      if (a.valueM >= need && a.valueM <= cap && a.valueM < best) {
        best = a.valueM;
        pick = [a];
      }
      if (c.trade.maxGive < 2) continue;
      for (let j = i + 1; j < prospects.length; j++) {
        const b = prospects[j]!;
        const v = a.valueM + b.valueM;
        if (v >= need && v <= cap && v < best) {
          best = v;
          pick = [a, b];
        }
      }
    }
    if (!pick.length) continue;
    const label = `your ${p.round ? `${p.round} ` : "competitive-balance "}pick (No. ${p.overall})`;
    ideas.push({
      key: `draft-${o.input.file.draftYear}-cb-${p.overall}-${pick.map((x) => x.fodsId.slice(0, 8)).join("-")}`,
      team: p.team!,
      ...(teamIdOf(c, p.team!) ? { teamId: teamIdOf(c, p.team!)! } : {}),
      overall: p.overall!,
      ...(p.round ? { round: p.round } : {}),
      give: pick,
      gwinnettGainM: Math.round((gain - best) * 10) / 10,
      holderValueM: Math.round(holder * 10) / 10,
      partnerGainM: Math.round((best - holder) * 10) / 10,
      text: `Would you do ${pick.map((x) => x.name).join(" + ")} for ${label}?`,
    });
  }
  const note = ideas.length
    ? `${base}${tradedNote} ${ideas.length} offer${ideas.length === 1 ? "" : "s"} for another team's competitive-balance pick would help both sides: each goes to the trade agent and waits for your Approve.${unknownNote}`
    : `${base}${tradedNote} ${cbPicks.length} competitive-balance pick${cbPicks.length === 1 ? "" : "s"} still to come; none is worth a package of Gwinnett's prospects that its team should also take.`;
  return { note, cbPicks, ideas };
}

/** The FODS id of a team the room names (desk.json's teams, by name; a room's short name matches its last word too). */
function teamIdOf(c: Pick<DraftConfig, "franchises">, team: string): string | undefined {
  const k = playerNameKey(team);
  const exact = c.franchises.find((t) => playerNameKey(t.name) === k);
  if (exact) return exact.id;
  const byWord = c.franchises.filter((t) => playerNameKey(t.name).endsWith(` ${k}`) || playerNameKey(t.name).startsWith(`${k} `));
  return byWord.length === 1 ? byWord[0]!.id : undefined;
}

/** Gwinnett's prospects (the desk's roster read, the model's prospect values), most valuable last-resort first: cheapest first. */
function gwinnettProspects(input: DraftInput): Array<{ name: string; fodsId: string; valueM: number }> {
  const roster = input.gwinnett;
  const values = input.values;
  if (!roster || !values) return [];
  return roster.players
    .map((p) => ({ p, v: values.players[p.id] }))
    .filter((x) => x.v?.prospect && x.v.prospect.valueM > 0 && !(x.v.valueM && x.v.valueM > x.v.prospect.valueM))
    .map((x) => ({ name: x.p.name, fodsId: x.p.id, valueM: x.v!.prospect!.valueM }))
    .sort((a, b) => a.valueM - b.valueM);
}

/** The draft's trade ideas in the trade agent's sheet shape (`source: "draft"`), ahead of the finder's own offers. */
export function draftSheetOffers(ideas: readonly DraftTradeIdea[]): TradeSheetOffer[] {
  return ideas.map((d, i) => ({
    key: d.key,
    source: "draft",
    kind: "get",
    team: d.team,
    ...(d.teamId ? { teamId: d.teamId } : {}),
    give: d.give.map((g) => ({ name: g.name, fodsId: g.fodsId })),
    get: [{ name: `your ${d.round ? `${d.round} ` : "competitive-balance "}pick (No. ${d.overall})`, pick: { overall: d.overall, ...(d.round ? { round: d.round } : {}) } }],
    gwinnettGainM: d.gwinnettGainM,
    partnerGainM: d.partnerGainM,
    neutralBalanceM: Math.round((d.holderValueM - d.give.reduce((s, g) => s + g.valueM, 0)) * 10) / 10,
    mayLookLopsided: false,
    salary2027M: 0,
    givesCore: [],
    priority: i + 1,
  }));
}

/** The trade agent's sheet with the draft's offers first (only while the room is open and the board is today's). */
export function withDraftPitches(sheet: TradeSheet, ideas: readonly DraftTradeIdea[] | undefined, today: string): TradeSheet {
  if (!ideas?.length) return sheet;
  const mine = draftSheetOffers(ideas);
  const keys = new Set(mine.map((o) => o.key));
  return { ...sheet, asOf: sheet.offers.length ? sheet.asOf : today, offers: [...mine, ...sheet.offers.filter((o) => !keys.has(o.key)).map((o) => ({ ...o, priority: o.priority + mine.length }))] };
}

/* ------------------------------------------------------------ the push ------------------------------------------------------------ */

function playerLine(p: BoardPlayer): string {
  return `${p.name} (${p.pos}, ${p.kind === "HS" ? "high school" : "college"}, ${p.club ?? "?"} #${p.pick}): ${money(p.bonus)}, worth $${p.valueM.toFixed(1)}M${p.there !== undefined && p.there < 0.995 ? `, ${Math.round(p.there * 100)}% he lasts` : ""}`;
}

/** At most one push a build: the most important event not told yet (the room opening, Gwinnett near the clock, its pick made, the draft over). */
export function draftPush(b: DraftBoard, _previous: DraftBoard | undefined, c: Pick<DraftConfig, "pushPicksAway">): DraftBoard["push"] {
  const told = new Set(b.told);
  const lines: string[] = [];
  const keys: string[] = [];
  let title = "";
  const pool = `Pool: ${money(b.pool.left)} left of ${money(b.pool.total)}${b.pool.source === "slots" ? " (assumed)" : ""}.`;
  // Gwinnett's picks made since last told.
  for (const m of b.made.filter((x) => x.mine && x.overall)) {
    const key = `made-${m.overall}`;
    if (told.has(key)) continue;
    keys.push(key);
    title ||= b.pool.left < 0 ? "Gwinnett's pick puts the pool under $0" : `Gwinnett took ${m.player}`;
    lines.push(`No. ${m.overall}: ${m.player}${m.bonus !== undefined ? ` (${money(m.bonus)})` : ""}.`);
  }
  // Told once by its key (carried from the last board), not by the last board's status: an opening whose push failed
  // is told at the next read.
  if (b.status === "open" && !told.has("open")) {
    keys.push("open");
    title ||= "The draft room is open";
    lines.push(b.order.note);
  }
  if (b.status === "open" && b.next && b.recommend) {
    const away = b.next.picksAway;
    const step = [...c.pushPicksAway].sort((x, y) => x - y).find((s) => away <= s);
    const key = step === undefined ? undefined : `next-${b.next.overall}-${step}`;
    if (key && !told.has(key)) {
      keys.push(key);
      // A smaller step told makes the bigger ones moot.
      for (const s of c.pushPicksAway) if (s > step!) keys.push(`next-${b.next.overall}-${s}`);
      title ||= away === 0 ? `Gwinnett is on the clock (No. ${b.next.overall})` : `Gwinnett picks in ${away} (No. ${b.next.overall})`;
      lines.push(`Take ${playerLine(b.recommend.player)}.`);
      const alts = b.recommend.alternatives.slice(0, 2);
      // Before Gwinnett is on the clock, the list ends with one who will very likely still be there.
      const safe = (p: BoardPlayer) => (p.there ?? 1) >= 0.8;
      if (away > 0 && ![b.recommend.player, ...alts].some(safe)) {
        const s = b.recommend.alternatives.slice(2).find(safe);
        if (s) alts.push(s);
      }
      if (alts.length) lines.push(`If he's gone: ${alts.map(playerLine).join("; ")}.`);
      lines.push(`Why: ${b.recommend.why}.`);
    }
  }
  if (b.status === "done" && !told.has("done")) {
    keys.push("done");
    title ||= "The draft is over";
    const mine = b.mine.filter((m) => m.player);
    lines.push(`Gwinnett's picks: ${mine.map((m) => `${m.player}${m.bonus !== undefined ? ` (${money(m.bonus)})` : ""}`).join(", ") || "none read"}.`);
  }
  if (b.status === "open" && !b.layoutKnown && !told.has("layout")) {
    keys.push("layout");
    title ||= "The draft room is open: the board can't read its picks yet";
    lines.push("Its page is saved for a session to fit the reader; until then the list on the site still ranks the class, but who is gone must be checked on FODS.");
  }
  if (!keys.length) return undefined;
  for (const k of keys) b.told.push(k);
  lines.push(pool);
  if (b.trades.ideas.length && keys.some((k) => k === "open" || k.startsWith("next-"))) lines.push(`Trade: ${b.trades.ideas.length} offer${b.trades.ideas.length === 1 ? "" : "s"} for a competitive-balance pick wait${b.trades.ideas.length === 1 ? "s" : ""} for your Approve.`);
  return { title, body: lines.join("\n"), keys };
}

/* ------------------------------------------------------------ when to read the room ------------------------------------------------------------ */

export interface ReadDueInput {
  now: Date;
  config: Pick<DraftConfig, "reads">;
  /** The newest board (what the room looked like last). */
  board?: Pick<DraftBoard, "status" | "next" | "draftYear">;
  draftYear: number;
  /** When the room itself was last read (a live read, not the desk's). */
  lastLiveAt?: Date;
  /** Live reads so far this Pacific day. */
  liveToday: number;
  /** The newest commissioner Slack post that talks about the draft. */
  slackAt?: Date;
}

const pacificHourOf = (d: Date) => Number(d.toLocaleString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }));
const pacificDayOf = pacificDay;

/**
 * Whether a live read of the room (one Browserless session) is due now, and why: while the room is open, every
 * `everyMinutes`, every `onDeckMinutes` once Gwinnett is `onDeckPicks` or fewer away; while it is closed, once a day at
 * `closedCheckHourPT` and after a commissioner's Slack post about the draft; never outside `fromHourPT`-`toHourPT`
 * Pacific, past `maxPerDay`, or once the draft is over.
 */
export function draftReadDue(i: ReadDueInput): string | undefined {
  const r = i.config.reads;
  const h = pacificHourOf(i.now);
  if (h < r.fromHourPT || h >= r.toHourPT) return undefined;
  if (i.liveToday >= r.maxPerDay) return undefined;
  if (i.board?.status === "done" && i.board.draftYear === i.draftYear) return undefined;
  const since = i.lastLiveAt ? (i.now.getTime() - i.lastLiveAt.getTime()) / 60_000 : Infinity;
  if (i.board?.status === "open") {
    const onDeck = i.board.next !== undefined && i.board.next.picksAway <= r.onDeckPicks;
    const every = onDeck ? r.onDeckMinutes : r.everyMinutes;
    // A few minutes' slack: the dispatcher passes every 15 minutes, a little after the quarter hour.
    return since >= every - 3 ? (onDeck ? `Gwinnett is ${i.board.next!.picksAway} pick${i.board.next!.picksAway === 1 ? "" : "s"} away` : "the room is open") : undefined;
  }
  if (i.slackAt && (!i.lastLiveAt || i.slackAt > i.lastLiveAt) && since >= r.slackMinutes) return "the commissioner posted about the draft";
  const readToday = i.lastLiveAt && pacificDayOf(i.lastLiveAt) === pacificDayOf(i.now);
  if (r.closedCheckHourPT !== null && h >= r.closedCheckHourPT && !readToday) return "the day's check of the closed room";
  return undefined;
}

/** One line for the site's header and the logs. */
export function draftSummary(b: DraftBoard): string {
  const picks = `${b.order.myPicks.join(", ")}${b.order.assumed ? ` (if slot ${b.order.slot})` : ""}`;
  if (b.status === "unread") return `The draft room has not been read yet; Gwinnett's picks ${picks}.`;
  if (b.status === "closed") return `The draft room is closed${b.roomReadAt ? ` (read ${pacificNow(new Date(b.roomReadAt))})` : ""}; Gwinnett's picks ${picks}.`;
  if (b.status === "done") return `The draft is over; Gwinnett made ${b.mine.filter((m) => m.player).length} of its ${b.mine.length} picks.`;
  if (!b.current) return `The draft room is open; the board cannot read its picks yet. Gwinnett's picks ${picks}.`;
  return `Pick ${b.current} on the clock${b.next ? `; Gwinnett's next is No. ${b.next.overall} (${b.next.picksAway === 0 ? "now" : `${b.next.picksAway} away`})` : ""}${b.recommend ? `: take ${b.recommend.player.name}` : ""}. Pool ${money(b.pool.left)} left.`;
}
