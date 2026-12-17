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
const PASS = /(^(?:no|nah|nope)\b)|\b(no thanks|no thank you|no deal|pass|passing|not interested|not for me|i'?m good|im good|hard pass|not really|not a fit|not looking|i'?ll keep|i will keep|gonna keep|going to keep|decline|not gonna|not going to|don'?t think so|meh)\b/;
const YES = /\b(deal|done|accept(?:ed)?|i'?d do (?:that|it|this)|i would do (?:that|it|this)|i'?ll do (?:that|it|this)|yes|yep|yup|yeah|yea|sure|sounds good|let'?s do (?:it|that|this)|lets do (?:it|that|this)|works for me|i'?m in|im in|send it|propose it|happy to|absolutely)\b/;

/**
 * What a GM's reply says, by fixed words (the push always quotes him, so Kyle reads it himself): a counter (another
 * deal named: "how about", "if you add") beats a pass, a pass beats a yes ("yeah no thanks"), a yes beats a question.
 */
export function readReply(text: string): ReplyKind {
  const t = lower(text);
  if (!t) return "other";
  if (COUNTER.test(t)) return "counter";
  if (PASS.test(t)) return "pass";
  if (YES.test(t)) return "yes";
  if (t.includes("?")) return "question";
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
 * Each sent pitch's talk: the DM's messages after it, theirs read by `readReply`. The newest reply that says something
 * (not "other") sets the status; a pass closes the talk at once, a trade on FODS naming its players closes it as
 * traded, and any talk whose last message is `quietAfterDays` old closes (`quiet` when they never answered).
 */
export function trackTalks(pitches: readonly SentPitch[], messages: readonly TalkMessage[], o: { now: Date; me?: string; quietAfterDays: number; activity?: readonly TalkActivity[] }): Talk[] {
  return pitches.map((p) => {
    const after = messages.filter((x) => x.channelId === p.channel && tsAfter(x.ts, p.ts)).sort((a, b) => Number(a.ts) - Number(b.ts));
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
