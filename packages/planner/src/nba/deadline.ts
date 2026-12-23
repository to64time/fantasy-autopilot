/**
 * The Hawks' sell plan to the Jan 15 trade deadline (Kyle, Dec 6 2026: "a week-by-week sell plan for Kuzma, Achiuwa,
 * Grant Williams and the rest, with targets for each"; docs/DEADLINE-PLAN.md). The plan is data
 * (`leagues/hawks/deadline-plan.json`): the weeks, the price phases (ask, then floor), and for each player his targets in
 * order, each with the date it opens. `deadlineBoard` turns it into tonight's board: each player sold, in talks, or with
 * his next target (its price by the phase, its salary verdict, why it waits), and the pitches due tonight, at most one
 * per player and one per team. The worker checks salaries and journals the pitches through the trade agent, where each
 * still waits for Kyle's Approve; nothing here sends anything.
 */
import { PASSES_TO_STOP, passKey } from "./market";
import { nbaNameKey } from "./league";

export type DeadlinePrice = "ask" | "floor";

export interface DeadlineTarget {
  teamId: string;
  team: string;
  /** The day (PT, YYYY-MM-DD) it may first be pitched. */
  from: string;
  /** Our side when it is more than the player himself. */
  give?: string[];
  /** Their side at the ask, then at the floor (the floor defaults to the ask). Players by FODS name, picks as "2031 1st (MIN)". */
  ask: string[];
  floor?: string[];
  /** Already sent by Kyle himself, that day: counted as the ask's pitch. */
  sent?: string;
  /**
   * Year-1 salary of the player sold that the Hawks keep (CBA Pg. 5, up to half; only the part that moves counts for
   * the matching: the commissioner, Dec 7 2026). Never more than his sell entry's `keepUpTo`, which is Kyle's word.
   */
  keep?: number;
  why: string;
}

export interface DeadlineSell {
  name: string;
  goal: string;
  /** No pitch for him before this day (Kyle's word). */
  start?: string;
  startWhy?: string;
  /** His deal in a few words ("$35M expiring"), said in each pitch about him (Kyle, Dec 21 2026, on Kuzma). */
  deal?: string;
  /** The most of his year-1 salary Kyle will keep in a trade (his word; a target's `keep` is never more). */
  keepUpTo?: number;
  keepWhy?: string;
  targets: DeadlineTarget[];
}

export interface DeadlinePhase {
  from: string;
  price: DeadlinePrice;
  label: string;
  text: string;
}

export interface DeadlineWeek {
  from: string;
  to: string;
  label: string;
  focus: string[];
}

export interface DeadlinePlan {
  deadline: string;
  goal: string;
  phases: DeadlinePhase[];
  weeks: DeadlineWeek[];
  sell: DeadlineSell[];
  hold: Array<{ name: string; why: string }>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PICK = /^(\d{4}) (1st|2nd) \(([A-Z]{2,4})\)$/;

/** "2031 1st (MIN)" as a pick, else undefined (a player). */
export function parsePickName(s: string): { year: number; round: 1 | 2; from: string } | undefined {
  const m = PICK.exec(s.trim());
  return m ? { year: Number(m[1]), round: m[2] === "1st" ? 1 : 2, from: m[3]! } : undefined;
}

/** The plan file, checked: every date a day, phases and weeks in order, every target with a team and an ask. Throws on a bad file. */
export function parseDeadlinePlan(raw: unknown): DeadlinePlan {
  const r = raw as Partial<DeadlinePlan> | null;
  const bad = (m: string): never => {
    throw new Error(`deadline-plan.json: ${m}`);
  };
  if (!r || typeof r !== "object") return bad("not an object");
  if (!r.deadline || !DAY.test(r.deadline)) bad("deadline is not a day");
  if (!Array.isArray(r.phases) || !r.phases.length) bad("no phases");
  if (!Array.isArray(r.sell)) bad("no sell list");
  const days = (xs: Array<{ from: string }>, what: string) => {
    xs.forEach((x, i) => {
      if (!DAY.test(x.from)) bad(`${what} ${i}: from is not a day`);
      if (i && x.from < xs[i - 1]!.from) bad(`${what} out of order at ${x.from}`);
    });
  };
  days(r.phases!, "phase");
  days(r.weeks ?? [], "week");
  for (const p of r.phases!) if (p.price !== "ask" && p.price !== "floor") bad(`phase ${p.from}: price ${String(p.price)}`);
  const names = new Set<string>();
  for (const s of r.sell!) {
    if (!s.name || !Array.isArray(s.targets)) bad("a sell entry without a name or targets");
    if (names.has(nbaNameKey(s.name))) bad(`${s.name} listed twice`);
    names.add(nbaNameKey(s.name));
    if (s.start && !DAY.test(s.start)) bad(`${s.name}: start is not a day`);
    if (s.keepUpTo !== undefined && !(s.keepUpTo > 0)) bad(`${s.name}: keepUpTo is not a positive amount`);
    for (const t of s.targets) {
      if (!t.teamId || !t.team) bad(`${s.name}: a target without a team`);
      if (!DAY.test(t.from)) bad(`${s.name} → ${t.team}: from is not a day`);
      if (!t.ask?.length) bad(`${s.name} → ${t.team}: no ask`);
      if (t.sent && !DAY.test(t.sent)) bad(`${s.name} → ${t.team}: sent is not a day`);
      if (t.give && !t.give.some((g) => nbaNameKey(g) === nbaNameKey(s.name))) bad(`${s.name} → ${t.team}: give leaves him out`);
      if (t.keep !== undefined && !(t.keep > 0 && s.keepUpTo !== undefined && t.keep <= s.keepUpTo)) bad(`${s.name} → ${t.team}: keep ${t.keep} is more than Kyle's keepUpTo (${s.keepUpTo ?? "none"})`);
    }
  }
  for (const h of r.hold ?? []) if (names.has(nbaNameKey(h.name))) bad(`${h.name} is on both the sell and hold lists`);
  return { deadline: r.deadline!, goal: r.goal ?? "", phases: r.phases!, weeks: r.weeks ?? [], sell: r.sell!, hold: r.hold ?? [] };
}

/** Days from `a` to `b` (YYYY-MM-DD), whole days. */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

/** The phase in force on a day (the first one before the plan starts). */
export function phaseOn(plan: Pick<DeadlinePlan, "phases">, day: string): DeadlinePhase {
  return [...plan.phases].reverse().find((p) => p.from <= day) ?? plan.phases[0]!;
}

export function weekOn(plan: Pick<DeadlinePlan, "weeks">, day: string): DeadlineWeek | undefined {
  return plan.weeks.find((w) => w.from <= day && day <= w.to);
}

/** A journaled pitch's key: one per player, team and price, so a team that never answered the ask may hear the floor once. */
export const deadlineKey = (player: string, teamId: string, price: DeadlinePrice, get?: readonly string[], keep?: number) =>
  `deadline|${nbaNameKey(player)}|${teamId}|${price}${get ? `|${get.map(nbaNameKey).join("+")}` : ""}${keep ? `|keep${keep}` : ""}`;

/** Days a player waits after a pitch before his next target hears from us (an answer usually comes within three). */
export const ANSWER_DAYS = 3;
/** Days before the same team hears the floor after it heard the ask. */
export const FLOOR_AFTER_DAYS = 7;
/** No new pitch this many days before the deadline (Jan 14 for Jan 15): an answer needs a day. */
export const LAST_PITCH_DAYS_BEFORE = 1;

/** The salary check of one version, as the worker runs it on that night's FODS payrolls. */
export interface DeadlineCheck {
  verdict: "legal" | "illegal" | "unclear" | "unknown" | "unchecked";
  note?: string;
  /** A legal that rests on the other team's unread mid-level (`SalaryVerdict.condition`, audit D-16). */
  condition?: string;
}

export type DeadlineTargetState =
  /** Pitched tonight. */
  | "due"
  /** Its day has not come, or the player waits for an answer elsewhere. */
  | "later"
  /** Already pitched at this price (or sent by Kyle). */
  | "pitched"
  /** An open conversation with that team: Kyle's to answer, or theirs. */
  | "busy"
  /** That team's conversation about him was closed as dead. */
  | "dead"
  /** The CBA check fails or rests on an open point; never pitched. */
  | "blocked"
  /** A piece is gone: one of their players or picks is no longer theirs. */
  | "stale"
  /** The night's limit (one per team, one per player) took the slot. */
  | "queued";

export interface DeadlineBoardTarget {
  teamId: string;
  team: string;
  price: DeadlinePrice;
  give: string[];
  get: string[];
  key: string;
  state: DeadlineTargetState;
  /** Why it is not due, in a few words. */
  reason?: string;
  check?: DeadlineCheck;
  /** Year-1 salary of the player sold that the Hawks keep (the target's `keep`). */
  keep?: { name: string; amount: number };
  /** His deal in a few words, said in the pitch (the sell entry's `deal`). */
  deal?: string;
  why: string;
  from: string;
  pitchedAt?: string;
}

export type DeadlinePlayerStatus = "sold" | "in-talks" | "open" | "waiting" | "out-of-targets" | "not-yet" | "closed";

export interface DeadlineBoardPlayer {
  name: string;
  goal: string;
  status: DeadlinePlayerStatus;
  /** One line for the page and the push. */
  line: string;
  targets: DeadlineBoardTarget[];
}

export interface DeadlineBoard {
  today: string;
  deadline: string;
  daysLeft: number;
  phase: DeadlinePhase;
  week?: DeadlineWeek;
  players: DeadlineBoardPlayer[];
  hold: DeadlinePlan["hold"];
  /** Tonight's pitches, in the plan's order (the trade agent takes them before the brainstorm's). */
  due: DeadlineBoardTarget[];
  notes: string[];
}

export interface DeadlineBoardInput {
  plan: DeadlinePlan;
  /** Today in PT, YYYY-MM-DD. */
  today: string;
  /**
   * The Hawks' players tonight (FODS's My Team by name); undefined when not read, and then nobody counts as sold.
   */
  roster?: readonly string[];
  /** Deadline pitches journaled, by key, with the day (PT) each was journaled. */
  pitched: ReadonlyMap<string, string>;
  /** Teams with an open trade conversation (the open offers list). */
  busyTeams: ReadonlySet<string>;
  /** Hawks players in an open conversation, by name key: they wait for its answer. */
  inTalks: ReadonlySet<string>;
  /** "teamId|nameKey" of conversations closed as dead. */
  dead?: ReadonlySet<string>;
  /** Whether each of their pieces is still theirs (a player on their FODS book, a pick in their list, not Stepien-locked). Undefined = not known, taken as theirs. */
  theirs?: (teamId: string, piece: string) => boolean | undefined;
  /** The salary check of a version; undefined = not checked tonight (never pitched). */
  check?: (t: { teamId: string; give: readonly string[]; get: readonly string[]; keep?: { name: string; amount: number } }) => DeadlineCheck | undefined;
  /** Pitches tonight at most (the trade agent's nightly limit). */
  max?: number;
  /**
   * Passes per `passKey(teamId, player)` (Kyle, Dec 8 2026, fix 4: an owner's "pass", a dead conversation, Kyle's
   * Reject): one and that target goes to its floor at once (none: dead); `PASSES_TO_STOP` and it is dead.
   */
  passes?: Readonly<Record<string, number>>;
}

/**
 * Tonight's board. Per player, the targets in order: one already pitched at this price is done; a team in an open
 * conversation waits; a dead conversation is skipped; a stale or blocked version is skipped; the first one left whose
 * day has come is due, unless the player was pitched less than `ANSWER_DAYS` days ago or is in talks. At most one due
 * per player and per team, and `max` in all, in the plan's order.
 */
export function deadlineBoard(input: DeadlineBoardInput): DeadlineBoard {
  const { plan, today } = input;
  const phase = phaseOn(plan, today);
  const daysLeft = daysBetween(today, plan.deadline);
  const closed = daysLeft < LAST_PITCH_DAYS_BEFORE;
  const onRoster = input.roster ? new Set(input.roster.map(nbaNameKey)) : undefined;
  const due: DeadlineBoardTarget[] = [];
  const teamsTonight = new Set<string>();
  const max = input.max ?? Number.POSITIVE_INFINITY;
  const notes: string[] = [];
  const players: DeadlineBoardPlayer[] = plan.sell.map((s) => {
    const me = nbaNameKey(s.name);
    const sold = onRoster ? !onRoster.has(me) : false;
    const lastPitch = [...input.pitched].filter(([k]) => k.startsWith(`deadline|${me}|`)).map(([, d]) => d).concat(s.targets.filter((t) => t.sent).map((t) => t.sent!)).sort().at(-1);
    const waitingOnAnswer = lastPitch !== undefined && daysBetween(lastPitch, today) < ANSWER_DAYS;
    const talks = input.inTalks.has(me);
    let picked = false;
    const targets: DeadlineBoardTarget[] = s.targets.map((t) => {
      const passed = input.passes?.[passKey(t.teamId, s.name)] ?? 0;
      const price: DeadlinePrice = (phase.price === "floor" || passed > 0) && t.floor ? "floor" : "ask";
      const get = price === "floor" ? t.floor! : t.ask;
      const give = t.give ?? [s.name];
      // The key names the version (Dec 8 2026): a price the plan changes is a new pitch, never the one already heard.
      const key = deadlineKey(s.name, t.teamId, price, get, t.keep);
      const askKey = deadlineKey(s.name, t.teamId, "ask", t.ask, t.keep);
      const keep = t.keep ? { name: s.name, amount: t.keep } : undefined;
      const base = { teamId: t.teamId, team: t.team, price, give, get, key, why: t.why, from: t.from, ...(keep ? { keep } : {}), ...(s.deal ? { deal: s.deal } : {}) };
      if (passed >= PASSES_TO_STOP) return { ...base, state: "dead" as const, reason: `${t.team} passed ${passed} times` };
      const pitchedAt = input.pitched.get(key) ?? (price === "ask" ? t.sent : undefined);
      if (passed > 0 && !t.floor && pitchedAt) return { ...base, state: "dead" as const, reason: `${t.team} passed, and the plan has no lower price` };
      if (pitchedAt) return { ...base, state: "pitched" as const, pitchedAt };
      const askAt = input.pitched.get(askKey) ?? t.sent;
      if (price === "floor" && !passed && askAt && daysBetween(askAt, today) < FLOOR_AFTER_DAYS) return { ...base, state: "later" as const, reason: `heard the ask ${askAt}; the floor after ${FLOOR_AFTER_DAYS} days` };
      if (sold || closed) return { ...base, state: "later" as const };
      if (input.dead?.has(`${t.teamId}|${me}`)) return { ...base, state: "dead" as const, reason: "that conversation was closed as dead" };
      const gone = [...get.filter((p) => input.theirs?.(t.teamId, p) === false), ...give.filter((g) => nbaNameKey(g) !== me && onRoster !== undefined && !onRoster.has(nbaNameKey(g)))];
      if (gone.length) return { ...base, state: "stale" as const, reason: `${gone.join(", ")} no longer ${gone.length === 1 ? "theirs" : "available"}` };
      const check = input.check?.({ teamId: t.teamId, give, get, ...(keep ? { keep } : {}) });
      const withCheck = check ? { ...base, check } : base;
      if (check && check.verdict !== "legal") return { ...withCheck, state: "blocked" as const, reason: check.verdict === "illegal" ? "fails the CBA check" : check.verdict === "unclear" ? "rests on a rule to ask Memphis about" : "salaries not read" };
      if (input.busyTeams.has(t.teamId)) return { ...withCheck, state: "busy" as const, reason: "an open conversation with them" };
      if (t.from > today || (s.start && s.start > today)) return { ...withCheck, state: "later" as const, reason: `opens ${s.start && s.start > t.from ? s.start : t.from}` };
      if (picked) return { ...withCheck, state: "later" as const };
      picked = true; // the first open target is his next, whatever tonight's limits do with it
      if (talks) return { ...withCheck, state: "later" as const, reason: "he is in an open conversation" };
      if (waitingOnAnswer && !passed) return { ...withCheck, state: "later" as const, reason: `waits for the answer to ${lastPitch}'s pitch` };
      if (!check) return { ...withCheck, state: "later" as const, reason: "salaries not checked tonight" };
      if (teamsTonight.has(t.teamId) || due.length >= max) return { ...withCheck, state: "queued" as const, reason: "tonight's limit" };
      teamsTonight.add(t.teamId);
      const row = { ...withCheck, state: "due" as const };
      due.push(row);
      return row;
    });
    const next = targets.find((t) => t.state === "due") ?? targets.find((t) => t.state === "later" || t.state === "queued" || t.state === "busy");
    const status: DeadlinePlayerStatus = sold ? "sold" : closed ? "closed" : talks ? "in-talks" : s.start && s.start > today ? "not-yet" : targets.some((t) => t.state === "due") ? "open" : next ? "waiting" : "out-of-targets";
    const list = (xs: readonly string[]) => xs.join(" + ");
    const line =
      status === "sold"
        ? `${s.name}: no longer a Hawk.`
        : status === "closed"
          ? `${s.name}: the deadline is past; he plays out his deal.`
          : status === "in-talks"
            ? `${s.name}: in an open conversation; nothing new until it is answered.`
            : status === "not-yet"
              ? `${s.name}: first pitch ${s.start}${s.startWhy ? ` (${s.startWhy})` : ""}.`
              : status === "out-of-targets"
                ? `${s.name}: every target tried or blocked; add one, or let him ride out the season.`
                : next
                  ? `${s.name}: ${next.state === "due" ? "tonight" : "next"}, ${next.team}: ${list(next.give)} for ${list(next.get)}${next.keep ? `, keeping $${(next.keep.amount / 1e6).toFixed(1)}M of his salary` : ""} (${next.price}${next.reason ? `; ${next.reason}` : ""}).`
                  : `${s.name}: nothing open.`;
    return { name: s.name, goal: s.goal, status, line, targets };
  });
  if (closed) notes.push(daysLeft < 0 ? "The trade deadline has passed." : "The last day: no new pitches.");
  return { today, deadline: plan.deadline, daysLeft, phase, ...(weekOn(plan, today) ? { week: weekOn(plan, today)! } : {}), players, hold: plan.hold, due, notes };
}
