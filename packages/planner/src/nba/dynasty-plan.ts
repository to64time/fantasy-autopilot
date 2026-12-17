/**
 * The living dynasty plan (Kyle, Dec 7 2026: "Living dynasty plan: a multi-year roadmap to 2029-30 covering picks, cap,
 * Bird rights and when to flip from tanking to contending, updated as moves happen"; docs/DYNASTY-PLAN.md).
 *
 * No new model: every number comes from what the nightly sweep already builds.
 * - **Strength by season:** each team's lineup-weighted value (`teamValue`, the map's weights) of its players' values by
 *   season (this season's pace, then the dynasty curve, nba-dynasty-v1.6) plus its picks' values once they are rookies
 *   (`pickWindowValues`; the 2027 picks from the draft board's landing odds). The Hawks count a player in a season only
 *   while he is under contract (options included) or the plan keeps his Bird rights (a keeper re-signed, an RFA keeper
 *   qualified); every other team counts its roster as it stands, as the league map does (their re-signings are theirs).
 * - **The contender line:** the 10th-best strength that season (the map's contender cut, `TIMELINE_CUTS`).
 * - **Cap room:** the Hawks' committed salary each season (guaranteed and options; holds and QOs out; a kept hold at his
 *   worth at the going rate; the picks at their rookie salaries) against the soft cap, flat and grown 7% a season (next
 *   seasons' lines are not announced). Room is turned into points at the going rate (what it buys, at best).
 * - **The flip:** Kyle's compete season (front-office.json `competeSeason`, 2029-30) is the plan; the numbers say whether
 *   the team reaches the line by then (on track), sooner (ahead) or not (behind, by how much).
 * Nothing here is a move: every pick, renouncement, re-signing and trade stays Kyle's to make.
 */
import { isProtectedPlayer } from "@fa/core";
import { NBA_TRADE_WEIGHTS, teamValue } from "./trade";

export const DYNASTY_PLAN_VERSION = "dynasty-plan-v1";
export const DYNASTY_PLAN_KIND = "hawks-dynasty-plan";
/** The map's contender cut: the 10 strongest teams (`TIMELINE_CUTS.contenders` in ./league). */
export const CONTENDER_CUT = 10;
/** Next seasons' lines grown this much a season (an assumption, as the offseason plan's +7%). */
export const PLAN_GROWTH = 0.07;
/** A starter's value when the contracts board has no starter line. */
export const DEFAULT_STARTER = 750;
/** Changes kept on the plan's log. */
export const PLAN_LOG = 12;

export type PlanPhase = "tank" | "build" | "consolidate" | "compete";

export const PHASE_LABEL: Record<PlanPhase, string> = { tank: "Tank", build: "Build", consolidate: "Consolidate", compete: "Compete" };

export interface PlanPlayer {
  /** The Fantrax id. */
  id: string;
  name: string;
  age?: number;
  /** Expected points by season of the window (index 0 = this season). */
  values: number[];
}

export interface PlanPickInput {
  year: number;
  round: 1 | 2;
  from: string;
  /** Expected points by season of the window (0 before his rookie season). */
  values: number[];
  /** First-year salary (the Hawks' picks only): the draft board's for 2027, the scale's middle for later firsts. */
  salary?: number;
}

export interface PlanTeamInput {
  teamId: string;
  name: string;
  players: PlanPlayer[];
  picks: PlanPickInput[];
}

/** A Hawks contract as the contracts board carries it (`ContractCard`, structurally). */
export interface PlanContract {
  name: string;
  fantraxId?: string;
  unit: string;
  kind: string;
  age?: number;
  keeper?: boolean;
  call: string;
  years: ReadonlyArray<{ season: string; salary: number | null; kind?: string }>;
  values?: number[];
  after?: { season: string; status: "UFA" | "RFA"; hold?: number; qo?: number };
}

export interface PlanRate {
  intercept: number;
  perPoint: number;
  min: number;
  max: number;
}

export interface DynastyPlanInput {
  date: string;
  /** 2027 = 2026-27. */
  currentSeason: number;
  competeSeason: number;
  myTeamId: string;
  teams: PlanTeamInput[];
  contracts: PlanContract[];
  cap: { softCap: number; luxuryTax: number; apron1: number; apron2: number };
  rate?: PlanRate;
  /** A starter's value in the compete season (the contracts board's starter line, rank 180): what the room is spent on. */
  starterValue?: number;
  untouchable?: string[];
  /** This season's tank, from the finish odds. */
  tank?: { pBottomThree: number; pThreeBalls: number; record?: string };
  /** Room after summer 2027's plan (the offseason plan's "plan" scenario, flat lines), when built. */
  summerRoom?: number;
  previous?: DynastyPlan;
}

export interface PlanSeason {
  /** "2027-28". */
  season: string;
  endYear: number;
  phase: PlanPhase;
  goal: string;
  /** The Hawks' strength: players under contract or kept, plus picks once rookies. */
  strength: number;
  /** Of which the picks. */
  fromPicks: number;
  /** 1 = strongest of the teams read. */
  rank: number;
  teams: number;
  /** The 10th-best strength that season. */
  line: number;
  /** Line minus strength (negative: above the line). */
  gap: number;
  /** Committed salary that season (main roster; G-League unit and two-ways out). Undefined for this season. */
  payroll?: number;
  /** Room under the soft cap on this season's lines and on lines grown 7% a season. */
  room?: { flat: number; grown: number };
  /** What the flat room buys at the going rate, in points: starter-sized signings (0 without room or a rate). Best case. */
  roomPoints: number;
  /** Strength plus what the room buys: the plan's best case that season. */
  reach: number;
  /** Players leaving the books after this season (deal over), by name. */
  leaving: string[];
}

export type BirdCall = "re-sign" | "qualify" | "renounce" | "sell";

export interface PlanBirdRow {
  name: string;
  age?: number;
  /** The summer it is decided: the season after his deal ("2027-28" = summer 2027). */
  season: string;
  status: "UFA" | "RFA";
  /** His hold (UFA) or QO (RFA). */
  amount?: number;
  keeper: boolean;
  call: BirdCall;
  /** His value in the compete season. */
  competeValue?: number;
  text: string;
}

export interface PlanPickYear {
  year: number;
  firsts: string[];
  seconds: string[];
  role: "draft" | "draft-or-trade" | "currency";
  text: string;
}

export interface PlanCore {
  name: string;
  age?: number;
  /** The deal's last season ("2029-30"), options included. */
  through?: string;
  competeValue: number;
  untouchable: boolean;
}

export interface PlanFlip {
  /** Kyle's compete season ("2029-30"). */
  plan: string;
  /** The first season the data reaches the line (strength plus room), if any in the window. */
  reached?: string;
  status: "ahead" | "on-track" | "behind";
  /** Points short of the line in the compete season (0 when reached). */
  short: number;
  /** About how many average firsts close it (their value in the compete season); undefined when reached. */
  firstsToClose?: number;
  text: string;
}

export interface PlanChange {
  at: string;
  lines: string[];
}

export interface DynastyPlan {
  version: string;
  date: string;
  currentSeason: string;
  competeSeason: string;
  headline: string;
  flip: PlanFlip;
  tank?: { pBottomThree: number; pThreeBalls: number; record?: string; text: string };
  seasons: PlanSeason[];
  core: PlanCore[];
  bird: PlanBirdRow[];
  picks: PlanPickYear[];
  /** The newest first: what moved the plan, kept for `PLAN_LOG` changes. */
  log: PlanChange[];
  notes: string[];
}

// ---- Helpers ----

export const seasonOf = (endYear: number) => `${endYear - 1}-${String(endYear % 100).padStart(2, "0")}`;
const endOf = (label: string) => Number(label.slice(0, 4)) + 1;
const M = (x: number) => `$${(x / 1e6).toFixed(1)}M`;
const round = (x: number) => Math.round(x);

export function phaseOf(endYear: number, currentSeason: number, competeSeason: number): PlanPhase {
  if (endYear >= competeSeason) return "compete";
  if (endYear === competeSeason - 1) return "consolidate";
  if (endYear === competeSeason - 2 && endYear > currentSeason) return "build";
  return "tank";
}

function goalOf(phase: PlanPhase, endYear: number, input: DynastyPlanInput): string {
  switch (phase) {
    case "tank":
      return endYear === input.currentSeason
        ? "Finish bottom 3 (Kyle, Dec 6: the top-12 floor). Sell the expiring vets for picks and young players by Jan 15; Peterson stays in the G League."
        : "Keep building through the draft: sell vets, add picks and young players.";
    case "build":
      return `Summer ${endYear - 1}: draft the ${endYear - 1} picks, renounce the vets' holds${input.summerRoom !== undefined ? ` (about ${M(input.summerRoom)} of room in the plan)` : ""}, spend the room on young players and on contracts for picks that end by ${seasonOf(input.competeSeason - 1)}.`;
    case "consolidate":
      return `Turn surplus picks and young players into ${seasonOf(input.competeSeason)} starters; keep ${seasonOf(input.competeSeason)} room clear.`;
    case "compete":
      return endYear === input.competeSeason
        ? "Compete (Kyle, Oct 28: 2029-30): re-sign keepers with Bird rights over the cap, trade the far picks for help."
        : "Stay in the race: re-sign the core, keep a 1st every other year (Stepien).";
  }
}

/** The contract's salary and kind in `season`, if listed. */
const yearOf = (c: PlanContract, season: string) => c.years.find((y) => y.season === season);
const counted = (y: { salary: number | null; kind?: string } | undefined) => !!y && y.salary !== null && y.salary > 0 && y.kind !== "cap-hold" && y.kind !== "qualifying-offer";
const onPayroll = (c: PlanContract) => c.unit !== "g-league" && c.kind !== "two-way";

/** The deal's last counted season ("2028-29"), options included. */
export function dealEnd(c: PlanContract): string | undefined {
  return [...c.years].filter((y) => counted(y)).map((y) => y.season).sort().at(-1);
}

function worthAt(rate: PlanRate | undefined, value: number): number | undefined {
  return rate ? Math.min(rate.max, Math.max(rate.min, rate.intercept + rate.perPoint * value)) : undefined;
}

/**
 * Whether the plan keeps his rights past his deal: a keeper always (re-signed with Bird rights, or qualified); anyone
 * else when his first season after the deal is worth at least his hold or QO at the going rate (the offseason plan's
 * option rule); never a two-way (its own path) or a player the board sells by the deadline this season.
 */
export function keepsRights(c: PlanContract, rate: PlanRate | undefined, currentSeason: number): boolean {
  if (!c.after || c.kind === "two-way") return false;
  if (c.keeper) return true;
  const i = endOf(c.after.season) - currentSeason;
  if (i <= 1 && /sell/.test(c.call)) return false;
  const amount = c.after.status === "RFA" ? c.after.qo : c.after.hold;
  const worth = worthAt(rate, c.values?.[i] ?? 0);
  return amount !== undefined && worth !== undefined && worth >= amount && (c.values?.[i] ?? 0) > 0;
}

// ---- The plan ----

export function dynastyPlan(input: DynastyPlanInput): DynastyPlan {
  const { currentSeason, competeSeason } = input;
  const mine = input.teams.find((t) => t.teamId === input.myTeamId);
  const window = Math.max(0, ...input.teams.flatMap((t) => t.players.map((p) => p.values.length)));
  const n = Math.max(1, window);
  // By the system's one matcher (`@fa/core`; audit H-17): Fantrax's spelling of a name need not be the config's.
  const isUntouchable = (name: string) => isProtectedPlayer(name, input.untouchable ?? []);
  const byId = new Map(input.contracts.filter((c) => c.fantraxId).map((c) => [c.fantraxId!, c]));
  const notes: string[] = [];
  const keptAfter = (c: PlanContract) => keepsRights(c, input.rate, currentSeason);

  // Whether a Hawks player counts in season index i: on his deal, or kept past it; a player FODS's read does not match
  // counts as the map counts him (every season), and the notes name him.
  const mineCounts = (p: PlanPlayer, i: number): boolean => {
    const c = byId.get(p.id);
    if (!c) return true;
    if (i === 0) return true;
    const season = seasonOf(currentSeason + i);
    if (counted(yearOf(c, season))) return true;
    const end = dealEnd(c);
    return keptAfter(c) && (!end || endOf(end) < currentSeason + i);
  };
  const strengthOf = (t: PlanTeamInput, i: number) => {
    const isMine = t.teamId === input.myTeamId;
    const players = t.players.filter((p) => !isMine || mineCounts(p, i)).map((p) => p.values[i] ?? 0);
    const picks = t.picks.map((p) => p.values[i] ?? 0);
    return { total: teamValue([...players, ...picks], NBA_TRADE_WEIGHTS, (x) => x), picks: teamValue([...players, ...picks], NBA_TRADE_WEIGHTS, (x) => x) - teamValue(players, NBA_TRADE_WEIGHTS, (x) => x) };
  };

  // The Hawks' committed salary by season: deals, kept holds at their worth, the picks at rookie salaries.
  const payrollOf = (i: number): number => {
    const season = seasonOf(currentSeason + i);
    let sum = 0;
    for (const c of input.contracts.filter(onPayroll)) {
      const y = yearOf(c, season);
      if (counted(y)) sum += y!.salary!;
      else if (keptAfter(c)) {
        const end = dealEnd(c);
        if (end && endOf(end) < currentSeason + i) {
          const v = c.values?.[i] ?? 0;
          sum += worthAt(input.rate, v) ?? (c.after!.status === "RFA" ? (c.after!.qo ?? 0) : (c.after!.hold ?? 0));
        }
      }
    }
    // A pick drafted in June `year` is on the books from season `year + 1` for its rookie deal's four seasons.
    for (const p of mine?.picks ?? []) {
      const first = p.year + 1;
      const end = currentSeason + i;
      if (p.salary !== undefined && end >= first && end < first + 4) sum += p.salary;
    }
    return sum;
  };

  const seasons: PlanSeason[] = [];
  for (let i = 0; i < n; i++) {
    const endYear = currentSeason + i;
    const all = input.teams.map((t) => ({ t, s: strengthOf(t, i) }));
    const sorted = [...all].sort((a, b) => b.s.total - a.s.total);
    const me = all.find((x) => x.t.teamId === input.myTeamId);
    const others = sorted.filter((x) => x.t.teamId !== input.myTeamId);
    const line = others[Math.min(CONTENDER_CUT, others.length) - 1]?.s.total ?? 0;
    const strength = me?.s.total ?? 0;
    const payroll = i === 0 ? undefined : payrollOf(i);
    const room = payroll === undefined ? undefined : { flat: input.cap.softCap - payroll, grown: input.cap.softCap * (1 + PLAN_GROWTH) ** i - payroll };
    // The room spent on starter-sized players at the going rate: room / (a starter's price) starters of that value.
    const starter = input.starterValue ?? DEFAULT_STARTER;
    const price = worthAt(input.rate, starter);
    const roomPoints = room && price && room.flat > 0 ? (room.flat / price) * starter : 0;
    const phase = phaseOf(endYear, currentSeason, competeSeason);
    const season = seasonOf(endYear);
    seasons.push({
      season,
      endYear,
      phase,
      goal: goalOf(phase, endYear, input),
      strength: round(strength),
      fromPicks: round(me?.s.picks ?? 0),
      rank: me ? sorted.indexOf(me) + 1 : input.teams.length,
      teams: input.teams.length,
      line: round(line),
      gap: round(line - strength),
      ...(payroll !== undefined ? { payroll } : {}),
      ...(room ? { room: { flat: round(room.flat), grown: round(room.grown) } } : {}),
      roomPoints: round(roomPoints),
      reach: round(strength + roomPoints),
      leaving: input.contracts.filter((c) => dealEnd(c) === season && !keptAfter(c)).map((c) => c.name),
    });
  }

  // The flip: Kyle's compete season, checked against the line.
  const compete = seasons.find((s) => s.endYear === competeSeason);
  const reached = seasons.find((s) => s.endYear > currentSeason && s.reach >= s.line);
  const short = compete ? Math.max(0, compete.line - compete.reach) : 0;
  const avgFirst = averageFirstValue(input.teams, competeSeason - currentSeason);
  const status: PlanFlip["status"] = reached && reached.endYear < competeSeason ? "ahead" : compete && compete.reach >= compete.line ? "on-track" : "behind";
  const flipText =
    status === "ahead"
      ? `Ahead: with the room spent, the team reaches the contender line in ${reached!.season}, a season before ${seasonOf(competeSeason)}. Kyle's plan stands; flipping a summer early is an option, not the plan.`
      : status === "on-track"
        ? `On track: the team reaches the contender line in ${seasonOf(competeSeason)} once the room is spent. Flip in summer ${competeSeason - 1}: stop selling, trade the far picks for starters.`
        : compete
          ? `Behind: ${short.toLocaleString("en-US")} points short of the contender line in ${seasonOf(competeSeason)}${avgFirst > 0 ? `, about ${(short / avgFirst).toFixed(1)} average firsts' worth` : ""}, after spending the room. Keep tanking this season; the summer ${currentSeason} draft and room decide whether ${seasonOf(competeSeason)} holds.`
          : `${seasonOf(competeSeason)} is past the window the values reach.`;
  const flip: PlanFlip = {
    plan: seasonOf(competeSeason),
    ...(reached ? { reached: reached.season } : {}),
    status,
    short: round(short),
    ...(status === "behind" && avgFirst > 0 ? { firstsToClose: Math.round((short / avgFirst) * 10) / 10 } : {}),
    text: flipText,
  };

  // Bird rights: every Hawks deal ending inside the window, decided the summer after it.
  const ci = competeSeason - currentSeason;
  const bird: PlanBirdRow[] = input.contracts
    .filter((c) => c.after && c.kind !== "two-way" && endOf(c.after.season) <= currentSeason + n)
    .map((c) => {
      const a = c.after!;
      const competeValue = c.values?.[ci];
      const keeper = !!c.keeper;
      const kept = keptAfter(c);
      const sellNow = !kept && endOf(a.season) === currentSeason + 1 && /sell/.test(c.call);
      const call: BirdCall = kept ? (a.status === "RFA" ? "qualify" : "re-sign") : sellNow ? "sell" : "renounce";
      const amount = a.status === "RFA" ? a.qo : a.hold;
      const worth = kept ? worthAt(input.rate, c.values?.[endOf(a.season) - currentSeason] ?? 0) : undefined;
      const text =
        call === "re-sign"
          ? `${keeper ? "" : "Worth his hold at the going rate: "}Keep his Bird rights and re-sign him over the cap${worth !== undefined ? ` (about ${M(worth)} at the going rate)` : ""}.`
          : call === "qualify"
            ? `Make the qualifying offer${amount ? ` (${M(amount)})` : ""} and match any offer (48 hours).`
            : call === "sell"
              ? `Sell by Jan 15; if unsold, renounce his ${amount ? `${M(amount)} ` : ""}hold in the summer for room.`
              : `Renounce his ${amount ? `${M(amount)} ` : ""}${a.status === "RFA" ? "QO" : "hold"} for room (ends his Bird rights).`;
      return { name: c.name, ...(c.age !== undefined ? { age: c.age } : {}), season: a.season, status: a.status, ...(amount ? { amount } : {}), keeper, call, ...(competeValue !== undefined ? { competeValue: round(competeValue) } : {}), text };
    })
    .sort((x, y) => x.season.localeCompare(y.season) || Number(y.keeper) - Number(x.keeper) || (y.amount ?? 0) - (x.amount ?? 0));
  for (const c of input.contracts.filter((c) => c.kind === "two-way")) {
    bird.push({ name: c.name, ...(c.age !== undefined ? { age: c.age } : {}), season: c.after?.season ?? dealEnd(c) ?? "", status: c.after?.status ?? "RFA", keeper: !!c.keeper, call: c.keeper ? "qualify" : "renounce", text: "Two-way: Bird rights accrue while he is held through it (CBA Pg. 3); his year-3 hold counts against the cap." });
  }

  // The core: keepers and anyone projected at the line's starter level in the compete season.
  const core: PlanCore[] = input.contracts
    .filter((c) => c.keeper || isUntouchable(c.name))
    .map((c) => ({ name: c.name, ...(c.age !== undefined ? { age: c.age } : {}), ...(dealEnd(c) ? { through: dealEnd(c)! } : {}), competeValue: round(c.values?.[ci] ?? 0), untouchable: isUntouchable(c.name) }))
    .sort((a, b) => Number(b.untouchable) - Number(a.untouchable) || b.competeValue - a.competeValue);

  // The picks by draft, each with its role on the road to the compete season.
  const years = [...new Set((mine?.picks ?? []).map((p) => p.year))].sort((a, b) => a - b);
  const picks: PlanPickYear[] = years.map((year) => {
    const ps = (mine?.picks ?? []).filter((p) => p.year === year);
    const rookieYears = competeSeason - year; // seasons of NBA experience by the compete season
    const role: PlanPickYear["role"] = rookieYears >= 2 ? "draft" : rookieYears === 1 ? "draft-or-trade" : "currency";
    const text =
      role === "draft"
        ? `Draft and develop: year ${rookieYears} of his rookie deal in ${seasonOf(competeSeason)}, cheap control.`
        : role === "draft-or-trade"
          ? `A rookie in ${seasonOf(competeSeason)}: draft if the board is strong, else trade at the flip.`
          : `Trade currency at the flip for ${seasonOf(competeSeason)} help (keep your own 1st every other year: Stepien).`;
    return { year, firsts: ps.filter((p) => p.round === 1).map((p) => p.from), seconds: ps.filter((p) => p.round === 2).map((p) => p.from), role, text };
  });

  const tank = input.tank
    ? { ...input.tank, text: `Bottom 3 ${pct(input.tank.pBottomThree)}, 4th-10th worst ${pct(input.tank.pThreeBalls)}${input.tank.record ? ` (${input.tank.record})` : ""}. Kyle's target: bottom 3.` }
    : undefined;
  const unmatched = (mine?.players ?? []).filter((p) => !byId.has(p.id) && p.values.some((v) => v > 0)).map((p) => p.name);
  if (unmatched.length) notes.push(`No FODS contract matched for ${unmatched.join(", ")}: counted every season, as the league map counts him.`);
  if (!input.rate) notes.push("No going rate tonight: the room is not turned into points, so the flip check counts the roster and picks only.");
  notes.push("Other teams are counted as their rosters stand (their re-signings are theirs); the Hawks only while under contract or kept by this plan.");
  notes.push(`Next seasons' cap lines are not announced: room is shown on this season's lines and on lines grown ${Math.round(PLAN_GROWTH * 100)}% a season.`);

  const firsts = (mine?.picks ?? []).filter((p) => p.round === 1).length;
  const headline = `${PHASE_LABEL[seasons[0]?.phase ?? "tank"]} now, compete in ${seasonOf(competeSeason)}: ${flip.status === "behind" ? `${flip.short.toLocaleString("en-US")} pts short of the contender line` : flip.status === "ahead" ? `ahead (line reached ${flip.reached})` : "on track"}; ${firsts} firsts in hand.`;

  const plan: Omit<DynastyPlan, "log"> = {
    version: DYNASTY_PLAN_VERSION,
    date: input.date,
    currentSeason: seasonOf(currentSeason),
    competeSeason: seasonOf(competeSeason),
    headline,
    flip,
    ...(tank ? { tank } : {}),
    seasons,
    core,
    bird,
    picks,
    notes,
  };
  const changed = input.previous ? planChanges(input.previous, plan) : [];
  const log = [...(changed.length ? [{ at: input.date, lines: changed }] : []), ...(input.previous?.log ?? [])].slice(0, PLAN_LOG);
  return { ...plan, log };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** The mean value of a first in the compete season across every team's firsts (what one first is worth then). */
function averageFirstValue(teams: readonly PlanTeamInput[], i: number): number {
  const v = teams.flatMap((t) => t.picks.filter((p) => p.round === 1).map((p) => p.values[i] ?? 0)).filter((x) => x > 0);
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : 0;
}

const pickKeys = (p: Pick<DynastyPlan, "picks">) => new Set(p.picks.flatMap((y) => [...y.firsts.map((f) => `${y.year} ${f} 1st`), ...y.seconds.map((s) => `${y.year} ${s} 2nd`)]));

/** What moved between two plans, in plain lines (picks, the core, the Bird-rights calls, the flip, the compete season). */
export function planChanges(prev: Pick<DynastyPlan, "picks" | "core" | "bird" | "flip" | "seasons" | "competeSeason">, next: Pick<DynastyPlan, "picks" | "core" | "bird" | "flip" | "seasons" | "competeSeason">): string[] {
  const out: string[] = [];
  const a = pickKeys(prev);
  const b = pickKeys(next);
  const added = [...b].filter((k) => !a.has(k));
  const gone = [...a].filter((k) => !b.has(k));
  if (added.length) out.push(`Picks in: ${added.join(", ")}.`);
  if (gone.length) out.push(`Picks out: ${gone.join(", ")}.`);
  const ca = new Set(prev.core.map((c) => c.name));
  const cb = new Set(next.core.map((c) => c.name));
  const coreIn = [...cb].filter((x) => !ca.has(x));
  const coreOut = [...ca].filter((x) => !cb.has(x));
  if (coreIn.length) out.push(`Core in: ${coreIn.join(", ")}.`);
  if (coreOut.length) out.push(`Core out: ${coreOut.join(", ")}.`);
  const callA = new Map(prev.bird.map((r) => [r.name, r.call]));
  for (const r of next.bird) {
    const was = callA.get(r.name);
    if (was && was !== r.call) out.push(`${r.name}: ${was} → ${r.call}.`);
  }
  if (prev.flip.status !== next.flip.status) out.push(`The flip: ${prev.flip.status} → ${next.flip.status}.`);
  const sa = prev.seasons.find((s) => s.season === next.competeSeason);
  const sb = next.seasons.find((s) => s.season === next.competeSeason);
  if (sa && sb) {
    if (sa.rank !== sb.rank) out.push(`${next.competeSeason} rank: ${sa.rank} → ${sb.rank}.`);
    if (sa.payroll !== undefined && sb.payroll !== undefined && Math.abs(sa.payroll - sb.payroll) >= 1_000_000) out.push(`${next.competeSeason} payroll: ${M(sa.payroll)} → ${M(sb.payroll)}.`);
    if (Math.abs(sa.gap - sb.gap) >= 100) out.push(`${next.competeSeason} gap to the line: ${sa.gap.toLocaleString("en-US")} → ${sb.gap.toLocaleString("en-US")} pts.`);
  }
  return out;
}
