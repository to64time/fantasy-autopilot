/**
 * Gwinnett's trade agent (Kyle, Dec 11 2026: "all of them if you can" to the coordinator's list, item 2: "Trade agent.
 * Sends fair offers from the trade finder to the right GMs and tracks their replies."; docs/BASEBALL-TRADE-AGENT.md).
 * Fixed rules, no model: the deals and both teams' readings come from the trade finder (`mlb/`, Python), written as
 * the offer sheet `leagues/baseball/trade-offers.json` by `fa-mlb offers`. This module only picks from the sheet, words
 * the message, reads the replies and says what they mean. Nothing here sends anything: a pitch is a ledger row that
 * waits for Kyle's Approve (the worker's `lib/baseball-trades.ts`), sent as him in the AAA Slack once he taps it.
 *
 * Realistic asks (Kyle, Dec 6 and Dec 8 2026, of the Hawks' pitches: "way too much"): every offer on the sheet already
 * helps the other team by its own reading (the finder's realism rules); the picker adds its own floor (both sides gain
 * at least `minGainM`), refuses a deal that looks one-sided in Gwinnett's favour (the commissioner reverses a trade
 * "deemed lopsided"), never sends a core player unless the sheet says so, and pitches each deal once.
 *
 * One talk at a time: a team with an open talk gets no new offer, a Gwinnett player in an open talk is in no other
 * offer (two GMs must never be able to say yes to the same player), a team that passed waits `afterPassDays` for the
 * next offer and gets none after `passesToStop` passes, and at most `pitchesPerDay` new pitches wait on Kyle a day.
 */
import { protectedAmong } from "@fa/core";
import { z } from "zod";

/* ------------------------------------------------------------ the offer sheet ------------------------------------------------------------ */

const sheetPlayer = z.object({
  name: z.string().min(1),
  fodsId: z.string().min(1).optional(),
  /** The share of his salary Gwinnett keeps paying (the CBA: "teams can elect to cover a player's salary up to 50%"). */
  cover: z.number().gt(0).max(0.5).optional(),
  /**
   * A draft pick, not a player (the draft day board's offer for another team's competitive-balance pick; the CBA trades
   * no regular pick): checked against the draft room by the board that made it, never against a roster.
   */
  pick: z.object({ overall: z.number().int().positive(), round: z.string().optional() }).optional(),
});
const m = z.number().nullable();
const sheetOffer = z.object({
  key: z.string().min(3),
  source: z.enum(["package", "idea", "alternative", "move", "deadline", "draft"]),
  kind: z.enum(["get", "move"]),
  team: z.string().min(1),
  teamId: z.string().optional(),
  teamDirection: z.string().optional(),
  give: z.array(sheetPlayer).min(1),
  get: z.array(sheetPlayer),
  gwinnettGainM: m,
  partnerGainM: m,
  neutralBalanceM: m,
  mayLookLopsided: z.boolean(),
  salary2027M: m,
  lineupPar2027: m.optional(),
  /** The 2027 lineup slots the incoming players take (round 2, Dec 16 2026: "OF", "SP"). */
  fills2027: z.string().nullable().optional(),
  /** What the other team gets as players over what it gives, salary aside, by its own direction (round 2's floor). */
  partnerTalentRatio: m.optional(),
  givesCore: z.array(z.string()),
  onTradeBlock: z.boolean().optional(),
  partnerSaid: z.string().optional(),
  priority: z.number().int().positive(),
  /** A core player may go in this deal (set by hand on Kyle's word only). */
  allowCore: z.boolean().optional(),
  /** The finder's 2027 budget flag (audit B-64): false = the deal adds more 2027 salary than the plan leaves. */
  fits2027Budget: z.boolean().nullable().optional(),
});
const sheet = z.object({
  version: z.literal(1),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  maxAgeDays: z.number().int().positive(),
  source: z.string().optional(),
  plan: z.unknown().optional(),
  /** Which Gwinnett the readings start from (round 2: today's roster on FODS, or the offseason plan's). */
  base: z.string().optional(),
  note: z.string().optional(),
  /** The names Kyle holds, as the finder read them when it wrote the sheet (audit B-62): refused here by name too. */
  keep: z.array(z.string()).optional(),
  offers: z.array(sheetOffer),
});
export type TradeSheetPlayer = z.infer<typeof sheetPlayer>;
export type TradeSheetOffer = z.infer<typeof sheetOffer>;
export type TradeSheet = z.infer<typeof sheet>;

/** Parse the offer sheet; throws with every problem named (a bad sheet pitches nothing rather than half of it). */
export function parseTradeSheet(raw: unknown): TradeSheet {
  const r = sheet.safeParse(raw);
  if (!r.success) throw new Error(`trade-offers.json: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const keys = new Set<string>();
  for (const o of r.data.offers) {
    if (keys.has(o.key)) throw new Error(`trade-offers.json: offer ${o.key} is listed twice`);
    keys.add(o.key);
  }
  return r.data;
}

/* ------------------------------------------------------------ the agent's settings ------------------------------------------------------------ */

const owner = z.object({
  team: z.string().min(1),
  teamId: z.string().optional(),
  /** The owner's Slack user id in the AAA workspace. */
  slackUser: z.string().regex(/^[UW][A-Z0-9]{6,12}$/),
  slackName: z.string().optional(),
  /** Kyle's DM with him, when one is known (D…): used instead of opening one. */
  dm: z.string().regex(/^D[A-Z0-9]{6,12}$/).optional(),
  fodsOwner: z.string().optional(),
  evidence: z.string().optional(),
});
const agentConfig = z.object({
  note: z.string().optional(),
  /**
   * The kinds of offer pitched (default both): "get" brings a player back, "move" sends salary away for nothing. Round 2
   * (Dec 16 2026) pitches gets only: none of the ten pitches of Dec 12-16 was tapped and every salary move lowers
   * Gwinnett's 2027 lineup, against the NL East plan (Kyle's card, Dec 10 2026).
   */
  kinds: z.array(z.enum(["get", "move"])).min(1).optional(),
  kindsNote: z.string().optional(),
  /**
   * The only players a salary move (nothing back) may send, by name, on Kyle's word (audit B-63: the finder's moves
   * pick the best contracts, Logan Webb among them, because a large salary reads as negative surplus). Empty or
   * absent: no salary move is ever pitched, whatever `kinds` says.
   */
  moveNames: z.array(z.string().min(1)).optional(),
  pitchesPerDay: z.number().int().nonnegative(),
  minGainM: z.number().nonnegative(),
  lopsidedM: z.number().positive(),
  quietAfterDays: z.number().positive(),
  afterPassDays: z.number().nonnegative(),
  passesToStop: z.number().int().positive(),
  repitchExpiredDays: z.number().nonnegative(),
  rejectedDays: z.number().nonnegative(),
  /** Days a roster read may be old and still say who is on a team. */
  rosterMaxAgeDays: z.number().positive(),
  owners: z.array(owner),
  ownersNote: z.string().optional(),
  noOwner: z.array(z.object({ team: z.string(), why: z.string() })).optional(),
});
export type TradeAgentOwner = z.infer<typeof owner>;
export type TradeAgentConfig = z.infer<typeof agentConfig>;

export function parseTradeAgentConfig(raw: unknown): TradeAgentConfig {
  const r = agentConfig.safeParse(raw);
  if (!r.success) throw new Error(`trade-agent.json: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const users = new Map<string, string>();
  for (const o of r.data.owners) {
    const other = users.get(o.slackUser);
    if (other && other !== o.team) throw new Error(`trade-agent.json: ${o.slackUser} is listed for ${other} and ${o.team}`);
    users.set(o.slackUser, o.team);
  }
  return r.data;
}

/* ------------------------------------------------------------ who is never offered, and the ceiling ------------------------------------------------------------ */

/**
 * What the picker must hold to whatever the sheet says (audit B-14, B-62, B-64): the names Kyle keeps (never offered
 * until he says), the core he named, and the 2027 payroll ceiling. Read from the same files the Python finder and the
 * deadline plan read, so one edit by Kyle's word reaches every side.
 */
export interface TradeProtections {
  /** `offseason-2027.json` `trades.realism.keep` (DL Hall, Kyle's card of Dec 16 2026: "Hold for now"). */
  keep: string[];
  /** `deadline-2027.json` `core.named`. */
  core: string[];
  /** The 2027 tax line plus what Kyle allows over it (`money.taxLine`, `budget.overMax`): $274M since Dec 16 2026 (it was $264M before his card that evening). */
  ceiling: number;
  season: number;
}

const names = z.array(z.string().min(1));
const offseasonFile = z.object({
  season: z.number().int(),
  money: z.object({ taxLine: z.record(z.string(), z.number().positive()) }),
  budget: z.object({ overMax: z.number().nonnegative() }),
  trades: z.object({ realism: z.object({ keep: names.optional() }) }),
});
const deadlineFile = z.object({ core: z.object({ named: names }) });

/** Parse the two files; throws with every problem named (an unreadable list pitches nothing, never everything). */
export function parseTradeProtections(offseasonRaw: unknown, deadlineRaw: unknown): TradeProtections {
  const o = offseasonFile.safeParse(offseasonRaw);
  if (!o.success) throw new Error(`offseason plan: ${o.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const d = deadlineFile.safeParse(deadlineRaw);
  if (!d.success) throw new Error(`deadline plan: ${d.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const line = o.data.money.taxLine[String(o.data.season)] ?? o.data.money.taxLine.later;
  if (line === undefined) throw new Error(`offseason plan: money.taxLine has no ${o.data.season} line`);
  return { keep: o.data.trades.realism.keep ?? [], core: d.data.core.named, ceiling: line + o.data.budget.overMax, season: o.data.season };
}

/* ------------------------------------------------------------ the message ------------------------------------------------------------ */

const joinNames = (ps: readonly Pick<TradeSheetPlayer, "name">[]) => ps.map((p) => p.name).join(" + ");

/** "with me covering 50% of Jake Cronenworth's salary" (and "…'s and …'s" for two). */
function coverClause(give: readonly TradeSheetPlayer[]): string {
  const covered = give.filter((p) => p.cover);
  if (!covered.length) return "";
  const pct = new Set(covered.map((p) => Math.round(p.cover! * 100)));
  if (pct.size === 1) return `, with me covering ${[...pct][0]}% of ${covered.map((p) => `${p.name}'s`).join(" and ")} salary`;
  return `, with me covering ${covered.map((p) => `${Math.round(p.cover! * 100)}% of ${p.name}'s salary`).join(" and ")}`;
}

/**
 * The DM a pitch sends: one question, the deal and nothing else (Kyle, Dec 6 2026, of the Hawks' pitches: "short and to
 * the point"). A salary move asks for nothing back and says so.
 */
export function pitchText(o: Pick<TradeSheetOffer, "give" | "get">): string {
  const cover = coverClause(o.give);
  if (!o.get.length) return `Would you take ${joinNames(o.give)} for nothing back${cover}?`;
  return `Would you do ${joinNames(o.give)} for ${joinNames(o.get)}${cover}?`;
}

const money = (v: number) => (Math.abs(v) < 0.05 ? "$0.0M" : `${v < 0 ? "-" : "+"}$${Math.abs(v).toFixed(1)}M`);

/**
 * Why the agent picked it, for Kyle's push (round 2, Dec 16 2026: the pushes said only the deal): what it does to
 * Gwinnett's 2027 lineup and salary, and why the other GM should say yes, by the finder's readings.
 */
export function pitchWhy(
  o: Pick<TradeSheetOffer, "kind" | "team" | "get" | "partnerGainM" | "salary2027M" | "lineupPar2027" | "fills2027" | "partnerTalentRatio" | "onTradeBlock">,
): string {
  const ours: string[] = [];
  const par = o.lineupPar2027;
  if (o.kind === "get" && o.fills2027) ours.push(`${joinNames(o.get)} start${o.get.length === 1 ? "s" : ""} at ${o.fills2027} in 2027`);
  if (par != null) ours.push(`${par >= 0 ? "+" : ""}${Math.round(par)} lineup points in 2027`);
  if (o.salary2027M != null) ours.push(`2027 salary ${money(o.salary2027M)}`);
  const theirs: string[] = [];
  if (o.partnerGainM != null) theirs.push(`${money(o.partnerGainM)} of value by their own reading`);
  if (o.partnerTalentRatio != null) theirs.push(`${o.partnerTalentRatio.toFixed(2)}x the talent they send, salary aside`);
  if (o.onTradeBlock && o.get.length) theirs.push(`${o.get.length === 1 ? "he is" : "they are"} on their trade block`);
  return [ours.length ? `Gwinnett: ${ours.join(", ")}.` : "", theirs.length ? `${o.team}: ${theirs.join(", ")}.` : ""].filter(Boolean).join(" ");
}

/** "Durham Bulls: Jake Cronenworth (50% covered) + Joe Musgrove for Drew Rasmussen". */
export function offerLine(o: Pick<TradeSheetOffer, "team" | "give" | "get">): string {
  const give = o.give.map((p) => (p.cover ? `${p.name} (${Math.round(p.cover * 100)}% covered)` : p.name)).join(" + ");
  return `${o.team}: ${give} for ${o.get.length ? joinNames(o.get) : "nothing back"}`;
}

/* ------------------------------------------------------------ what the picker reads ------------------------------------------------------------ */

/** A pitch row the ledger holds (a Gwinnett `trade_propose` row with an offer key). */
export interface PitchRow {
  actionId: string;
  key: string;
  team: string;
  give: string[];
  status: string;
  createdAt: string;
  /** The Pacific day the row was made (the daily count). */
  day: string;
}

/** A team's roster as the newest read shows it (Gwinnett's from the desk, the others from the 30-roster read). */
export interface RosterView {
  team: string;
  teamId?: string;
  readAt: string;
  ids: ReadonlySet<string>;
  names: ReadonlySet<string>;
}

export const nameKey = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export interface PickInput {
  sheet: TradeSheet;
  config: TradeAgentConfig;
  now: Date;
  /** Today's Pacific day (YYYY-MM-DD). */
  today: string;
  rows: readonly PitchRow[];
  talks: readonly Talk[];
  gwinnett?: RosterView;
  rosters: readonly RosterView[];
  /** Slack users who left the workspace (no pitch goes to them). */
  goneUsers?: ReadonlySet<string>;
  /** Kyle's kept and named-core players and the ceiling (`parseTradeProtections`): held to whatever the sheet says. */
  protect?: Pick<TradeProtections, "keep" | "core"> & { ceiling?: number };
  /**
   * Gwinnett's 2027 money for the ceiling test (audit B-64): FODS's payroll from the desk's read, what the open bids
   * hold, and the plan's tenders FODS does not carry as dollars yet (audit BUG-071: the bids' copy of the ceiling counts
   * them, `tendersNotOnPayroll`). With `protect.ceiling` set, an offer that adds 2027 salary is pitched only when the
   * payroll is known and stays under the ceiling with all three. `payrollNote` says why the payroll is left out (a desk
   * read older than the bids allow).
   */
  money?: { payroll2027?: number; heldBids?: number; tenders?: number; payrollNote?: string };
}

export interface PitchPick {
  offer: TradeSheetOffer;
  owner: TradeAgentOwner;
  text: string;
  line: string;
  /** Why, for Kyle's push (`pitchWhy`). */
  why: string;
}

export interface Skip {
  key: string;
  team: string;
  line: string;
  why: string;
}

export interface PickResult {
  picks: PitchPick[];
  skipped: Skip[];
  /** Set when nothing could be pitched at all (a stale sheet, no roster read). */
  stop?: string;
}

const DAY = 86_400_000;
const PENDING = new Set(["proposed", "awaiting_approval", "alerted", "submitted"]);

function onRoster(p: TradeSheetPlayer, r: RosterView | undefined): boolean {
  if (p.pick) return true; // a draft pick: the draft day board checked it against the room the same day
  if (!r) return false;
  if (p.fodsId) return r.ids.has(p.fodsId);
  return r.names.has(nameKey(p.name));
}

/** The teams' state from the talks and the pending rows: open talks, passes, the last pass, players tied up. */
export function teamStates(rows: readonly PitchRow[], talks: readonly Talk[]) {
  const openTeams = new Set<string>();
  const busyPlayers = new Set<string>();
  const passes = new Map<string, number>();
  const lastPass = new Map<string, number>();
  for (const r of rows) {
    if (!PENDING.has(r.status)) continue;
    openTeams.add(r.team);
    for (const g of r.give) busyPlayers.add(nameKey(g));
  }
  for (const t of talks) {
    if (t.open) {
      openTeams.add(t.team);
      for (const g of t.give) busyPlayers.add(nameKey(g));
    }
    if (t.status === "pass") {
      passes.set(t.team, (passes.get(t.team) ?? 0) + 1);
      const at = Date.parse(t.lastAt);
      if (at > (lastPass.get(t.team) ?? 0)) lastPass.set(t.team, at);
    }
  }
  return { openTeams, busyPlayers, passes, lastPass };
}

/**
 * Today's pitches: the sheet in its order, each checked (see the module's header), at most `pitchesPerDay` a day with
 * the rows already made today. Every offer not picked says why (the site's list).
 */
export function pickPitches(input: PickInput): PickResult {
  const { sheet: s, config: c, now } = input;
  const skipped: Skip[] = [];
  const age = (now.getTime() - Date.parse(`${s.asOf}T12:00:00Z`)) / DAY;
  if (age > s.maxAgeDays) return { picks: [], skipped, stop: `the offer sheet is ${Math.floor(age)} days old (from ${s.asOf}; ${s.maxAgeDays} at most): run the trade finder again (fa-mlb trades --offers)` };
  const fresh = (r: RosterView | undefined) => !!r && (now.getTime() - Date.parse(r.readAt)) / DAY <= c.rosterMaxAgeDays;
  if (!fresh(input.gwinnett)) return { picks: [], skipped, stop: "no Gwinnett roster read in the last days: the desk's morning read comes first" };
  const rosterOf = (o: TradeSheetOffer) => input.rosters.find((r) => (o.teamId && r.teamId === o.teamId) || r.team === o.team);

  const state = teamStates(input.rows, input.talks);
  const byKey = new Map<string, PitchRow[]>();
  for (const r of input.rows) byKey.set(r.key, [...(byKey.get(r.key) ?? []), r]);
  const madeToday = input.rows.filter((r) => r.day === input.today).length;
  let room = Math.max(0, c.pitchesPerDay - madeToday);
  const picks: PitchPick[] = [];
  const teamsNow = new Set<string>();
  const playersNow = new Set<string>();

  for (const o of [...s.offers].sort((a, b) => a.priority - b.priority)) {
    const line = offerLine(o);
    const skip = (why: string) => skipped.push({ key: o.key, team: o.team, line, why });
    // The deal itself.
    if (c.kinds && !c.kinds.includes(o.kind)) { skip(o.kind === "move" ? "salary moves are not pitched (trade-agent.json kinds)" : "gets are not pitched (trade-agent.json kinds)"); continue; }
    // In code, whatever the sheet or `kinds` says (audit B-14, B-62, B-63): never a player Kyle keeps or named core,
    // and a salary move (nothing back) only for a player he named.
    const giveNames = o.give.map((p) => p.name);
    const kept = protectedAmong(giveNames, [...(input.protect?.keep ?? []), ...(s.keep ?? [])]);
    if (kept) { skip(`${kept} is kept: never offered until Kyle says (offseason-2027.json trades.realism.keep)`); continue; }
    const named = protectedAmong(giveNames, input.protect?.core ?? []);
    if (named) { skip(`${named} is core by Kyle's word (deadline-2027.json core.named)`); continue; }
    if (o.kind === "move" || !o.get.length) {
      const unnamed = giveNames.find((n) => !protectedAmong([n], c.moveNames ?? []));
      if (unnamed) { skip(`a salary move (nothing back) is pitched only for a player Kyle named, and ${unnamed} is not one (trade-agent.json moveNames)`); continue; }
    }
    // The 2027 budget (audit B-64): the finder's own flag, then the ceiling on FODS's payroll with the open bids.
    if (o.fits2027Budget === false) { skip("adds more 2027 salary than the plan leaves (the trade finder's budget)"); continue; }
    const adds = (o.salary2027M ?? 0) * 1e6;
    if (input.protect?.ceiling !== undefined && adds > 0) {
      const pay = input.money?.payroll2027;
      if (pay === undefined) { skip(`adds 2027 salary, and Gwinnett's 2027 payroll is not known (${input.money?.payrollNote ?? "the desk's read"}): not pitched until it is`); continue; }
      const tenders = input.money?.tenders ?? 0;
      const after = pay + (input.money?.heldBids ?? 0) + tenders + adds;
      if (after > input.protect.ceiling) { skip(`would take 2027 payroll to $${(after / 1e6).toFixed(1)}M with the open bids${tenders > 0 ? ` and $${(tenders / 1e6).toFixed(1)}M of tenders not on FODS's payroll yet` : ""}, over the $${(input.protect.ceiling / 1e6).toFixed(1)}M ceiling`); continue; }
    }
    if (!((o.gwinnettGainM ?? 0) >= c.minGainM)) { skip(`Gwinnett gains under $${c.minGainM}M`); continue; }
    if (!((o.partnerGainM ?? 0) >= c.minGainM)) { skip(`${o.team} gains under $${c.minGainM}M: not an offer they should take`); continue; }
    if ((o.neutralBalanceM ?? 0) > c.lopsidedM) { skip(`looks one-sided for Gwinnett on a neutral reading ($${o.neutralBalanceM}M): the commissioner could reverse it`); continue; }
    if (o.givesCore.length && !o.allowCore) { skip(`sends ${o.givesCore.join(", ")}, a core player`); continue; }
    // Who gets it.
    const own = c.owners.find((x) => (o.teamId && x.teamId === o.teamId) || x.team === o.team);
    if (!own) { skip(`no Slack owner on record for ${o.team} (leagues/baseball/trade-agent.json owners)`); continue; }
    if (input.goneUsers?.has(own.slackUser)) { skip(`${own.slackName ?? own.slackUser} has left the AAA Slack`); continue; }
    // Its history.
    const past = byKey.get(o.key) ?? [];
    const latest = [...past].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (latest) {
      const ago = (now.getTime() - Date.parse(latest.createdAt)) / DAY;
      if (PENDING.has(latest.status)) { skip("already waiting for your Approve or for the send"); continue; }
      if (latest.status === "confirmed") { skip("already sent"); continue; }
      if (latest.status === "failed") { skip("its send failed: check the DM before anything else goes to them"); continue; }
      if (latest.status === "cancelled" && ago < c.rejectedDays) { skip("you rejected it"); continue; }
      if (latest.status === "expired" && ago < c.repitchExpiredDays) { skip("not approved last time: asked again later"); continue; }
    }
    // One talk at a time.
    if (state.openTeams.has(o.team) || teamsNow.has(o.team)) { skip(`a talk with ${o.team} is open`); continue; }
    if ((state.passes.get(o.team) ?? 0) >= c.passesToStop) { skip(`${o.team} passed ${state.passes.get(o.team)} times: no more offers`); continue; }
    const lp = state.lastPass.get(o.team);
    if (lp && now.getTime() - lp < c.afterPassDays * DAY) { skip(`${o.team} passed less than ${c.afterPassDays} days ago`); continue; }
    const busy = o.give.find((p) => state.busyPlayers.has(nameKey(p.name)) || playersNow.has(nameKey(p.name)));
    if (busy) { skip(`${busy.name} is in another open offer`); continue; }
    // Still true on FODS.
    const gone = o.give.find((p) => !onRoster(p, input.gwinnett));
    if (gone) { skip(`${gone.name} is no longer on Gwinnett's roster`); continue; }
    if (o.get.some((p) => !p.pick)) {
      const theirs = rosterOf(o);
      if (!fresh(theirs)) { skip(`no recent read of ${o.team}'s roster`); continue; }
      const left = o.get.find((p) => !onRoster(p, theirs));
      if (left) { skip(`${left.name} is no longer on ${o.team}'s roster`); continue; }
    }
    if (room <= 0) { skip(madeToday >= c.pitchesPerDay ? `${c.pitchesPerDay} pitches already today` : "today's pitches are picked"); continue; }
    room--;
    teamsNow.add(o.team);
    for (const p of o.give) playersNow.add(nameKey(p.name));
    picks.push({ offer: o, owner: own, text: pitchText(o), line, why: pitchWhy(o) });
  }
  return { picks, skipped };
}

/* ------------------------------------------------------------ the replies ------------------------------------------------------------ */

export type ReplyKind = "yes" | "pass" | "counter" | "question" | "other";

const lower = (t: string) => t.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
const COUNTER = /\b(how about|what about|would you (?:do|take|consider|be open)|if you (?:add|throw|include|swap|take)|(?:can|could) you (?:add|throw|include|do|take)|throw in|instead|counter|i'?d (?:rather|want|need)|i would (?:rather|want|need)|you'?d have to|need (?:more|a bit more)|for (?:him|them|that) i'?d want)\b/;
/** A "no" that is an acceptance or says nothing either way: taken out before the refusals are read. */
const NO_AS_YES = /\bno[- ]brainer\b|\bno way i(?:'?d| would) (?:turn|pass)(?: (?:that|this|it))?(?: down| up)?\b/g;
const NO_AS_NOTHING = /\bno (?:problem|worries|rush|doubt|question|complaints)\b/g;
/**
 * A refusal: read before any acceptance word, so "I can't accept that", "I don't think that works for me", "not a
 * great deal for me" and "I'm done trading for the winter" are passes, never a yes on "accept", "works for me", "deal"
 * or "done". The bare word "pass" is not one ("he's my best pass rusher").
 */
const REFUSE = new RegExp(
  [
    "^(?:no|nah|nope)\\b",
    "\\b(?:no thanks|no thank you|no deal|not interested|not for me|not a fit|not looking|not really|not enough|not happening|not gonna|not going to|hard pass|decline|declining|meh)\\b",
    "\\b(?:i'?ll|i will|i'?m gonna|im gonna|gonna|going to|have to|gotta|i'?d|i would|i) pass\\b",
    "\\bpass(?:ing)? on\\b",
    "\\bpassing\\b",
    "\\b(?:i'?m|im) good\\b",
    "\\b(?:i'?ll|i will|gonna|going to) keep\\b",
    "\\b(?:don'?t|do not|doesn'?t|does not|didn'?t) (?:think|like|love|work|want)\\b",
    "\\b(?:can'?t|cannot|can not|won'?t|will not|wouldn'?t|would not) (?:accept|do|make|take|swing)\\b",
    "\\bnot (?:a|an|the) (?:[a-z]+ )?(?:deal|offer|trade|match|fit)\\b",
    "\\bnot (?:good|great|fair|close|enough)\\b",
    "\\b(?:done|finished) (?:trading|dealing|making (?:deals|trades)|with)\\b",
    "\\btoo (?:much|rich|steep|little|light)\\b",
  ].join("|"),
);
/** Words that put a decision off or leave it open: never a yes, whatever else the message says. */
const HEDGE = /\b(?:not sure|unsure|let me (?:think|look|check|see|sleep|get back|run)|i'?ll (?:think|look|check|get back|let you know)|i will (?:think|look|check|get back|let you know)|think (?:about|on) it|thinking (?:about|on) it|maybe|might|possibly|perhaps|get back to you|give me (?:a|some|til|till|until)|need (?:some |more )?time|sleep on it|(?:a |pretty )?big deal|already (?:made|have|did|got) a (?:deal|trade)|made a deal with|we'?ll see|depends|on the fence|tempting|interesting)\b/;
/** A clear acceptance: an acceptance word that opens or ends the message, or a phrase that says it outright. */
const YES_OPENS = /^(?:yes|yep|yup|yeah|yea|sure|deal|done|absolutely|definitely|agreed)\b/;
const YES_SAYS = /\b(?:i accept|i'?ll accept|accepted|i'?d do (?:that|it|this)|i would do (?:that|it|this)|i'?ll do (?:that|it|this)|sounds good|let'?s do (?:it|that|this)|lets do (?:it|that|this)|works for me|i'?m in|im in|send it|propose it|happy to|it'?s a deal|its a deal|we have a deal|you(?:'ve| have)? got a deal|you have a deal)\b|\b(?:deal|done)[.! ]*$/;
/** Any negation left once the refusals and the hedges are out: a yes beside one is not a clear yes. */
const NEGATED = /\b(?:not|never|no|nor|cannot|without)\b|n't\b|\b(?:dont|cant|wont|doesnt|isnt|wouldnt)\b/;

/**
 * What a GM's reply says, by fixed words (the push always quotes him, so Kyle reads it himself). In order (audit
 * B-13): a counter (another deal named: "how about", "if you add"); a refusal, negations first ("yeah no thanks", "I
 * can't accept that"); a hedge ("not sure", "let me think") is never a yes: a question when it asks one, else "other";
 * a clear acceptance ("Deal", "no brainer, done", "send it") with no negation beside it; then a question. Anything
 * unclear is "other", which keeps the talk open and counts no pass: Kyle reads the quote.
 */
export function readReply(text: string): ReplyKind {
  const raw = lower(text);
  if (!raw) return "other";
  if (COUNTER.test(raw)) return "counter";
  const accepts = raw.search(NO_AS_YES) >= 0;
  const t = raw.replace(NO_AS_YES, " ").replace(NO_AS_NOTHING, " ").replace(/\s+/g, " ").replace(/^[\s,.!-]+/, "").trim();
  if (REFUSE.test(t)) return "pass";
  const asks = t.includes("?");
  if (HEDGE.test(t)) return asks ? "question" : "other";
  if ((accepts || YES_OPENS.test(t) || YES_SAYS.test(t)) && !NEGATED.test(t)) return "yes";
  if (asks) return "question";
  return "other";
}

/** A pitch as sent (a confirmed row: its DM and the message's ts). */
export interface SentPitch {
  actionId: string;
  key: string;
  team: string;
  teamId?: string;
  /** The owner's Slack user id, when the pitch went to one. */
  to?: string;
  channel: string;
  ts: string;
  sentAt: string;
  give: string[];
  get: string[];
  text: string;
}

/** A stored AAA Slack message (the connector's `SlackMessage`, structurally). */
export interface TalkMessage {
  id: string;
  channelId: string;
  userId?: string;
  ts: string;
  at: string;
  text: string;
  permalink?: string;
}

/** A FODS transaction-log row (the desk's read), to close a talk once the trade is made. */
export interface TalkActivity {
  at: string;
  type: string;
  team: string;
  details: string;
}

export type TalkStatus = "waiting" | ReplyKind | "quiet" | "traded";

export interface TalkReply {
  id: string;
  at: string;
  text: string;
  kind: ReplyKind;
  mine: boolean;
  permalink?: string;
}

export interface Talk extends Omit<SentPitch, "ts"> {
  ts: string;
  status: TalkStatus;
  /** Still a talk: a team with an open talk gets no new offer, and its players are in no other offer. */
  open: boolean;
  lastAt: string;
  replies: TalkReply[];
  /** One line for the site and the weekly report. */
  read: string;
  traded?: { at: string; details: string };
}

const STATUS_WORDS: Record<TalkStatus, string> = {
  waiting: "no answer yet",
  yes: "says yes",
  pass: "passed",
  counter: "countered",
  question: "asked a question",
  other: "answered",
  quiet: "no answer: closed",
  traded: "traded",
};
export const talkStatusWords = (s: TalkStatus) => STATUS_WORDS[s];

const tsAfter = (a: string, b: string) => Number(a) > Number(b);

/**
 * Each sent pitch's talk: the DM's messages after it and before the next pitch sent there, theirs read by `readReply`. The newest reply that says something
 * (not "other") sets the status; a pass closes the talk at once, a trade on FODS naming its players closes it as
 * traded, and any talk whose last message is `quietAfterDays` old closes (`quiet` when they never answered).
 */
export function trackTalks(pitches: readonly SentPitch[], messages: readonly TalkMessage[], o: { now: Date; me?: string; quietAfterDays: number; activity?: readonly TalkActivity[] }): Talk[] {
  return pitches.map((p) => {
    // A reply answers the newest pitch before it (audit B-12): this talk's messages stop at the next pitch sent in
    // the same DM, so one "no thanks" is never read as the answer to every earlier pitch there.
    const next = pitches.filter((q) => q.channel === p.channel && tsAfter(q.ts, p.ts)).sort((a, b) => Number(a.ts) - Number(b.ts))[0];
    const after = messages.filter((x) => x.channelId === p.channel && tsAfter(x.ts, p.ts) && (!next || tsAfter(next.ts, x.ts))).sort((a, b) => Number(a.ts) - Number(b.ts));
    const seen = new Set<string>();
    const replies: TalkReply[] = [];
    for (const x of after) {
      if (seen.has(x.id)) continue;
      seen.add(x.id);
      const mine = p.to ? x.userId !== p.to : !!o.me && x.userId === o.me;
      replies.push({ id: x.id, at: x.at, text: x.text, kind: mine ? "other" : readReply(x.text), mine, ...(x.permalink ? { permalink: x.permalink } : {}) });
    }
    const theirs = replies.filter((r) => !r.mine);
    const said = [...theirs].reverse().find((r) => r.kind !== "other");
    let status: TalkStatus = said?.kind ?? (theirs.length ? "other" : "waiting");
    const lastAt = replies.length ? replies[replies.length - 1]!.at : p.sentAt;
    const names = [...p.give, ...p.get].map(nameKey);
    const trade = (o.activity ?? []).find((a) => /trade/i.test(a.type) && Date.parse(a.at) >= Date.parse(p.sentAt) && names.some((n) => nameKey(a.details).includes(n)));
    let open = status !== "pass";
    if (trade) {
      status = "traded";
      open = false;
    } else if (open && o.now.getTime() - Date.parse(lastAt) > o.quietAfterDays * DAY) {
      open = false;
      if (status === "waiting") status = "quiet";
    }
    const last = said ?? theirs[theirs.length - 1];
    const read = `${p.team} ${STATUS_WORDS[status]}${last ? `: "${shorten(last.text, 90)}"` : ""}`;
    return { ...p, status, open, lastAt, replies, read, ...(trade ? { traded: { at: trade.at, details: trade.details } } : {}) };
  });
}

function shorten(t: string, n: number): string {
  const s = t.replace(/\s+/g, " ").trim();
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const at = cut.lastIndexOf(" ");
  return `${(at > n / 2 ? cut.slice(0, at) : cut).replace(/[\s,.;:]+$/, "")}…`;
}

/* ------------------------------------------------------------ the pushes ------------------------------------------------------------ */

export interface TalkPush {
  actionId: string;
  title: string;
  body: string;
  /** The reply posts it tells of (never pushed again, and not pushed by the Slack read's own DM push). */
  postIds: string[];
}

const NEXT: Record<ReplyKind, string> = {
  yes: "Next: make it on FODS yourself (their team page, Propose Trade). Nothing is done for you.",
  pass: "Counted as a pass: those players are free for the next offer, and a second pass from them ends the offers to that team.",
  counter: "Not graded here: answer them yourself, or ask a chat to run their deal through the trade finder.",
  question: "Answer them yourself in the AAA Slack.",
  other: "Answer them yourself in the AAA Slack if it needs one.",
};
const TITLE: Record<ReplyKind, string> = { yes: "says yes", pass: "passes", counter: "counters", question: "has a question", other: "answered" };

/** One push per talk with replies of theirs not told yet: the newest that says something sets the title. */
export function talkPushes(talks: readonly Talk[], told: ReadonlySet<string>): TalkPush[] {
  const out: TalkPush[] = [];
  for (const t of talks) {
    const fresh = t.replies.filter((r) => !r.mine && !told.has(r.id));
    if (!fresh.length) continue;
    const top = [...fresh].reverse().find((r) => r.kind !== "other") ?? fresh[fresh.length - 1]!;
    const words = fresh.map((r) => `"${shorten(r.text, 300)}"`).join("\n");
    out.push({
      actionId: t.actionId,
      title: `${t.team} ${TITLE[top.kind]} on your trade pitch`,
      body: `${words}\n\nYour pitch: ${t.text}\n\n${NEXT[top.kind]}`,
      postIds: fresh.map((r) => r.id),
    });
  }
  return out;
}

/** Every post a talk covers (theirs and Kyle's, after the pitch): the Slack read's generic DM push leaves them alone. */
export function talkPostIds(talks: readonly Talk[]): Set<string> {
  return new Set(talks.flatMap((t) => t.replies.map((r) => r.id)));
}

/* ------------------------------------------------------------ the snapshots ------------------------------------------------------------ */

/** Each pick run's result (picks, and why every other offer waits), for the site. */
export const BASEBALL_TRADE_AGENT_KIND = "baseball-trade-agent";
/** The talks (each sent pitch and its replies), for the site, the weekly report and the next picks. */
export const BASEBALL_TRADE_TALKS_KIND = "baseball-trade-talks";

export interface TalksSnapshot {
  at: string;
  talks: Talk[];
  /** Reply posts already pushed to Kyle. */
  told: string[];
}

export interface AgentSnapshot {
  at: string;
  sheetAsOf: string;
  stop?: string;
  /** Today's picks and what the autopilot said of each (`ask` = recorded and pushed for Kyle's Approve). */
  picks: Array<{ key: string; team: string; line: string; text: string; to: string; outcome: string }>;
  skipped: Skip[];
}
