/**
 * The NL East rival tracker (Kyle, Dec 16 2026: "lets start all of these", on the project chat's card of four baseball
 * builds; this one tracks the Gwinnett Stripers' division rivals, their rosters, payroll and moves, and plans the
 * counters; docs/BASEBALL-RIVALS.md). Pure: built from what the jobs already stored (the GM desk's morning read of
 * FODS, the 30 rosters it reads on Sundays) and the model's player values, plus two of the repo's own files (the
 * offseason autopilot's bid plan and the trade agent's offer sheet). It reads no site and decides nothing: every move
 * stays Kyle's, on FODS, through the autopilots' own Approve.
 *
 * Gwinnett competes for the NL East in 2027 (Kyle's card, Dec 10 2026) and may go up to $20M over the tax line to win
 * it (his card the same night). So the tracker answers four questions each morning:
 * 1. Where each rival stands: its projected lineup strength (`strength.ts`, the offseason planner's measure), its thin
 *    spots, its money (FODS's 2027 payroll, the tenders still to come at the values model's arbitration shares, the
 *    room under the line), its 40-man, its farm, who it lost at the rollover, what it is shopping and bidding on.
 * 2. How far each rival could get: its best response in free agency with the room it has (the free agents on no
 *    roster, priced at what 2026's winning bids paid of the model's value), with Gwinnett's own planned signings
 *    taken out of the pool. Against it, Gwinnett after its bid plan (`leagues/baseball/offseason-moves.json`).
 * 3. The counters: the free agents worth the most to Gwinnett and the leading rival together (each one Gwinnett signs
 *    is one the rival cannot), the rival's own likely targets, and the trade agent's offers to division teams checked
 *    for whether they would make a rival a threat.
 * 4. What changed since yesterday: a rival's signing, release or trade (the transaction log, with each named player's
 *    value), a rival leading a free-agent bid, a rival's strength moving on Sunday's rosters, a new rival on the trade
 *    block. One push when something matters; the first run sends one summary.
 */
import { type BaseballActivity, type BaseballDeskRead, type BaseballRosterPage, type BaseballTableRow, money } from "./desk";
import { HIT_SLOTS, type LineupSpot, type MlbValue, type MlbValuesFile, RP_SLOTS, SP_SLOTS, bestLineup, bestPar, leagueFarms, onTeamIn, playerNameKey, valueOf } from "./strength";
import type { TradeSheetOffer } from "./trade-agent";

export const BASEBALL_RIVALS_KIND = "baseball-rivals";

export interface RivalsConfig {
  myTeam: { id: string; name: string };
  /** The league's short name as the transaction log shows it ("AAA"). */
  league: string;
  division: { name: string; teams: string[] };
  /** The line when a roster page shows none (FODS's Luxury Tax Limit; the CBA's 2027 line is $244M). */
  taxLine: number;
  /** What a free agent costs a team a season, as a share of the model's value (2026's winning bids: about 0.62). */
  marketFactor: number;
  /** The season's minimum salary: the floor of any price and the team-control tender. */
  minSalary: number;
  /** An arbitration salary as a share of the player's value, by year (the values model's ARB_SHARE). */
  arbShare: Record<string, number>;
  /** The most signings a rival's best response makes. */
  reachSignings: number;
  /** How far over the line a rival is assumed to spend (0: up to the line). */
  rivalOverLine: number;
  /** A starting slot under this PAR is thin (the weekly report's 15). */
  thinPar: number;
  /** How many contested free agents to list. */
  contestedTop: number;
  /** Free agents under this PAR at their best slot are left out of the pool. */
  minFreeAgentPar: number;
  /** A player this good, or a team moving this much, is worth a push. */
  push: { teamPar: number; playerPar: number };
  /** Players lost at the rollover are listed from this PAR up. */
  lostPar: number;
  /** Each rival's direction as known (a Slack post, the trade finder's reading); a rebuilding rival's free-agent reach is shown but never counted as the threat. */
  directions: Record<string, { direction: RivalDirection; source?: string }>;
  /** How far over the line Gwinnett may go (Kyle's card, Dec 10 2026: $20M). */
  myOverMax: number;
  /** FODS's bid multipliers by years (bid points = years × AAV × multiplier / 1M). */
  multipliers: Record<string, number>;
}

export type RivalDirection = "compete" | "retool" | "rebuild" | "unknown";

export interface RostersSnapshot {
  readAt: string;
  teams: BaseballRosterPage[];
  /** Teams whose roster is older than `readAt` (a page that failed that morning), with when each was really read. */
  carried?: Array<{ team: string; readAt: string }>;
}

/** One of Gwinnett's planned bids (`offseason-moves.json` bids). */
export interface PlannedBid {
  player: string;
  role?: string;
  years?: number;
  aav?: number;
}

export type RivalOffer = Pick<TradeSheetOffer, "key" | "team" | "give" | "get"> & { lineupPar2027?: number | null; teamDirection?: string };

export interface RivalsInput {
  now: Date;
  config: RivalsConfig;
  /** The model's player values; undefined when the file is missing (the tracker then says so). */
  values?: MlbValuesFile;
  /** The newest read of all 30 rosters (Sundays), with any team carried from an older read. */
  rosters?: RostersSnapshot;
  /** The GM desk's newest morning read: Gwinnett's own roster, the transaction log, the bids, the trade block. */
  desk?: BaseballDeskRead;
  /** Yesterday's tracker, for what changed. */
  previous?: RivalTracker;
  /** Gwinnett's bid plan (the offseason autopilot's list). */
  plan?: readonly PlannedBid[];
  /** The trade agent's offer sheet (an offer's `teamDirection` stands in for a rival the settings do not name). */
  offers?: readonly RivalOffer[];
  /** What Gwinnett's planned tenders cost (`offseason-moves.json` tenders), when known. */
  planTenders?: number;
}

export interface FreeAgent {
  /** Match key: the FODS id where the values file has one, else `name:<key>`. */
  key: string;
  name: string;
  value: MlbValue;
  /** PAR at his best slot. */
  par: number;
  valueM?: number;
  /** What he costs a season at the market's going rate. */
  price: number;
  /** The team he left at the rollover, when the log says so. */
  former?: string;
}

export interface Signing {
  name: string;
  gain: number;
  price: number;
}

export interface Reach {
  /** The money the response could spend (room after tenders plus any over-the-line allowance). */
  budget: number;
  spent: number;
  start: number;
  total: number;
  signings: Signing[];
}

export interface RivalDossier {
  team: string;
  teamId?: string;
  owner?: string;
  me: boolean;
  direction: RivalDirection;
  directionSource?: string;
  /** When this roster was read (a carried team's own read). */
  rosterReadAt: string;
  strength: { total: number; hit: number; pitch: number; rank: number; of: number };
  /** The lineup's best five. */
  top: Array<{ name: string; slot: string; par: number }>;
  /** Starting slots under the thin line (PAR 0: nobody above replacement). */
  thin: Array<{ slot: string; par: number }>;
  money: {
    payroll?: number;
    line: number;
    room?: number;
    tenders: { tc: number; arb: number; cost: number };
    roomAfterTenders?: number;
    committedNext?: number;
    /** Gwinnett only: the line plus Kyle's allowance, and what is left under it after the planned tenders. */
    ceiling?: number;
    toCeiling?: number;
  };
  forty?: { n: number; max?: number };
  farm?: { totalM: number; rank: number; of: number };
  /** Players whose contracts ended at the rollover, best first. */
  lost: Array<{ name: string; par: number }>;
  /** On the trade block. */
  shopping: Array<{ name: string; positions: string[]; par: number; notes?: string }>;
  /** Free-agent bids it leads. */
  bids: Array<{ player: string; points?: number; years?: number; aav?: string; gain: number }>;
  /** Moves since the roster read, applied to its lineup (signings in, releases out). */
  applied: string[];
  /** The best response in free agency (rivals only). */
  reach?: Reach;
  /** The most it can bid on one player while staying under the line: its room after tenders as the AAV, by length. */
  bidCeiling?: Array<{ years: number; points: number }>;
}

export interface ContestedFreeAgent {
  name: string;
  par: number;
  price: number;
  gainMe: number;
  gainRival: number;
  swing: number;
  rival: string;
  inPlan: boolean;
  former?: string;
  rivalLeads?: boolean;
}

export interface GuardedOffer {
  key: string;
  team: string;
  give: string[];
  get: string[];
  myGain?: number;
  rivalGain: number;
  rivalAfter: number;
  threat: boolean;
}

export interface RivalMove {
  at: string;
  team: string;
  type: string;
  details: string;
  /** The best named player's PAR (his value at his best slot). */
  par?: number;
  player?: string;
}

export interface RivalTracker {
  builtAt: string;
  season: number;
  rostersReadAt?: string;
  deskReadAt?: string;
  valuesDate?: string;
  teams: RivalDossier[];
  race?: {
    leader: string;
    myPos: number;
    /** Leader minus Gwinnett (negative: Gwinnett leads by that much). */
    gap: number;
    plan?: { total: number; adds: Signing[]; gone: string[] };
    /** The rival with the best reach, rebuilding rivals counted as they stand. */
    threat?: { team: string; reach: number; direction: RivalDirection };
    margin?: number;
    /** The threat's first target taken away (Gwinnett signs him): its best response without him. */
    without?: { player: string; reach: number; signings: Signing[] };
  };
  contested: ContestedFreeAgent[];
  guard: GuardedOffer[];
  moves: RivalMove[];
  /** The newest transaction-log time seen, for tomorrow's "since". */
  lastActivityAt?: string;
  sections: Array<{ id: string; title: string; lines: string[] }>;
  matters: string[];
  push?: { title: string; body: string };
}

/* --------------------------------------------------------------- helpers --------------------------------------------------------------- */

const TZ = "America/Los_Angeles";
const int = (x: number) => Math.round(x).toLocaleString("en-US");
const signedInt = (x: number) => `${x >= 0 ? "+" : "−"}${int(Math.abs(x))}`;
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
const shortWhen = (iso: string) => new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: TZ });
const shortDate = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: iso.length === 10 ? "UTC" : TZ });
const list = (xs: string[], none = "none") => (xs.length ? xs.join(", ") : none);
const plural = (n: number, w: string, ws = `${w}s`) => `${n} ${n === 1 ? w : ws}`;
const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

type Entry = { id: string; value: MlbValue };

/** A team's players who count in `season` with their values (`strength.ts`'s rule). */
export function teamEntries(roster: Pick<BaseballRosterPage, "players">, values: MlbValuesFile, season: number): Entry[] {
  const known = new Set(values.known ?? []);
  return roster.players.flatMap((p) => {
    const value = onTeamIn(p, season) ? valueOf(values, p, known) : undefined;
    return value ? [{ id: p.id, value }] : [];
  });
}

const total = (entries: readonly Entry[], repl: Record<string, number>) => bestLineup(entries, repl).total;

/** What a free agent adds to a team's best lineup (PAR). */
export function gainOf(entries: readonly Entry[], base: number, fa: Pick<FreeAgent, "key" | "value">, repl: Record<string, number>): number {
  return bestLineup([...entries, { id: fa.key, value: fa.value }], repl).total - base;
}

/** The player named at the start of a rollover line ("X released to free agency at the 2027 season rollover …"). */
export function rolloverName(a: Pick<BaseballActivity, "details">): string | undefined {
  const m = a.details.match(/^(.+?) released to free agency at the \d{4} season rollover/i);
  return m?.[1]?.trim();
}

/** Every player name the values file knows, by name key, for reading the transaction log. */
function nameIndex(values: MlbValuesFile): Map<string, MlbValue> {
  const out = new Map<string, MlbValue>();
  for (const v of Object.values(values.players)) if (v.name) out.set(playerNameKey(v.name), v);
  for (const [k, v] of Object.entries(values.freeAgents ?? {})) if (!out.has(k)) out.set(k, v);
  return out;
}

/** The known players a log line names, longest name first (so "Luis Garcia Jr." is not read as "Luis Garcia"). */
export function namedIn(details: string, index: ReadonlyMap<string, MlbValue>): MlbValue[] {
  const text = ` ${playerNameKey(details)} `;
  const found: Array<[string, MlbValue]> = [];
  for (const [k, v] of index) if (k.includes(" ") && text.includes(` ${k} `)) found.push([k, v]);
  found.sort((a, b) => b[0].length - a[0].length);
  const kept: Array<[string, MlbValue]> = [];
  for (const f of found) if (!kept.some((k) => k[0].includes(f[0]))) kept.push(f);
  return kept.map((k) => k[1]);
}

const OUT_RE = /\b(released|dropped|waived|designated for assignment|dfa'?d)\b/i;
const IN_RE = /\b(signed|signs|added|claimed|won|acquired|selected)\b/i;
const isTrade = (a: Pick<BaseballActivity, "type" | "details">) => /trade/i.test(a.type) || /\btraded\b/i.test(a.details);

/**
 * The free agents worth a look: every player the values file has who is on no roster for `season` (a contract that
 * ended at the rollover, or nobody's), at his best slot, priced at the market's share of his value. A player signed in
 * the log since the roster read (`signedSince`, name keys) is out.
 */
export function freeAgentPool(values: MlbValuesFile, teams: readonly Pick<BaseballRosterPage, "players">[], o: { season: number; minPar: number; marketFactor: number; minSalary: number; signedSince?: ReadonlySet<string>; former?: ReadonlyMap<string, string> }): FreeAgent[] {
  const known = new Set(values.known ?? []);
  const rosteredIds = new Set<string>();
  const rosteredNames = new Set<string>();
  for (const t of teams)
    for (const p of t.players) {
      if (!onTeamIn(p, o.season)) continue;
      rosteredIds.add(p.id);
      if (!values.players[p.id] && !known.has(p.id.slice(0, 8))) rosteredNames.add(playerNameKey(p.name));
    }
  const out: FreeAgent[] = [];
  const seen = new Set<string>();
  const add = (key: string, v: MlbValue) => {
    const nk = playerNameKey(v.name);
    if (seen.has(nk) || o.signedSince?.has(nk)) return;
    const par = bestPar(v, values.replacement);
    if (par < o.minPar) return;
    seen.add(nk);
    const former = o.former?.get(nk);
    out.push({ key, name: v.name, value: v, par, ...(v.valueM !== undefined ? { valueM: v.valueM } : {}), price: Math.max(o.minSalary, o.marketFactor * (v.valueM ?? 0) * 1e6), ...(former ? { former } : {}) });
  };
  for (const [id, v] of Object.entries(values.players)) if (!rosteredIds.has(id)) add(id, v);
  for (const [k, v] of Object.entries(values.freeAgents ?? {})) if (!rosteredNames.has(k)) add(`name:${k}`, v);
  return out.sort((a, b) => b.par - a.par);
}

/**
 * A team's best response in free agency: up to `n` signings inside `budget`, each re-priced against the lineup after
 * the ones before (a second shortstop adds little once the first starts). Two greedy passes, the biggest gain first and
 * the most gain per dollar first; the better total stands.
 */
export function bestResponse(entries: readonly Entry[], pool: readonly FreeAgent[], budget: number, n: number, repl: Record<string, number>): Reach {
  const start = total(entries, repl);
  const run = (score: (gain: number, price: number) => number): Reach => {
    let team = [...entries];
    let cur = start;
    let left = budget;
    const taken = new Set<string>();
    const signings: Signing[] = [];
    for (let i = 0; i < n; i++) {
      let best: { fa: FreeAgent; gain: number; s: number } | undefined;
      for (const fa of pool) {
        if (taken.has(fa.key) || fa.price > left) continue;
        const gain = gainOf(team, cur, fa, repl);
        if (gain < 1) continue;
        const s = score(gain, fa.price);
        if (!best || s > best.s) best = { fa, gain, s };
      }
      if (!best) break;
      taken.add(best.fa.key);
      team = [...team, { id: best.fa.key, value: best.fa.value }];
      cur += best.gain;
      left -= best.fa.price;
      signings.push({ name: best.fa.name, gain: best.gain, price: best.fa.price });
    }
    return { budget, spent: budget - left, start, total: cur, signings };
  };
  const byGain = run((g) => g);
  const byRate = run((g, p) => g / p);
  return byRate.total > byGain.total ? byRate : byGain;
}

/** The tenders still ahead for `season`: team control at the minimum, arbitration at the values model's share, each kept only when the player is worth it. */
export function tenderEstimate(roster: Pick<BaseballRosterPage, "players">, values: MlbValuesFile, season: number, cfg: Pick<RivalsConfig, "minSalary" | "arbShare">): { tc: number; arb: number; cost: number } {
  const known = new Set(values.known ?? []);
  let tc = 0;
  let arb = 0;
  let cost = 0;
  for (const p of roster.players) {
    const c = p.contract[String(season)];
    if (typeof c !== "string") continue;
    const token = c.replace(/\s+/g, "").toUpperCase();
    if (token !== "TC" && !token.startsWith("ARB")) continue;
    const valueUsd = (valueOf(values, p, known)?.valueM ?? 0) * 1e6;
    if (token === "TC") {
      // A team-control player costs the league's TC salary (the minimum until the commissioner sets it): kept when he
      // counts for anything or holds a 40-man spot.
      if (valueUsd > 0 || p.status === "active" || p.status === "forty-minors") {
        tc++;
        cost += cfg.minSalary;
      }
      continue;
    }
    const salary = Math.max(cfg.minSalary, (cfg.arbShare[token] ?? cfg.arbShare.ARB ?? 0.45) * valueUsd);
    if (valueUsd >= salary) {
      arb++;
      cost += salary;
    }
  }
  return { tc, arb, cost };
}

const cell = (r: BaseballTableRow, ...names: string[]) => {
  for (const n of names) {
    const v = r.cells[n];
    if (v !== undefined && v !== "") return v;
  }
  return undefined;
};

/* --------------------------------------------------------------- the tracker --------------------------------------------------------------- */

export function buildRivalTracker(input: RivalsInput): RivalTracker {
  const { config, values, desk, previous } = input;
  const me = config.myTeam.name;
  const division = config.division.teams;
  const divName = config.division.name;
  const builtAt = input.now.toISOString();
  const season = values?.season ?? Number(input.now.toLocaleDateString("en-CA", { timeZone: TZ }).slice(0, 4)) + 1;
  const base: Omit<RivalTracker, "sections" | "matters"> = {
    builtAt,
    season,
    ...(input.rosters ? { rostersReadAt: input.rosters.readAt } : {}),
    ...(desk ? { deskReadAt: desk.readAt } : {}),
    ...(values ? { valuesDate: values.modelDate } : {}),
    teams: [],
    contested: [],
    guard: [],
    moves: [],
  };
  if (!values || !input.rosters?.teams.length) {
    const why = !values ? "the model's player values are not in the repo" : "no roster read on record yet (the GM desk reads all 30 on Sundays)";
    return { ...base, sections: [{ id: "race", title: `${divName} race`, lines: [`No rival read today: ${why}.`] }], matters: [] };
  }
  const repl = values.replacement;
  const index = nameIndex(values);
  const parOf = (v: MlbValue | undefined) => (v ? bestPar(v, repl) : 0);

  // Gwinnett's own roster from this morning's read when it is newer than the Sunday rosters (the report's rule).
  const mine = desk?.myTeam && desk.readAt > input.rosters.readAt ? desk.myTeam : undefined;
  const teams = input.rosters.teams.map((t) => (mine && (t.team === me || t.teamId === config.myTeam.id) ? { ...mine, team: t.team, ...(t.teamId ? { teamId: t.teamId } : {}) } : t));
  const readAtOf = (team: string) => (team === me && mine ? desk!.readAt : (input.rosters!.carried?.find((c) => c.team === team)?.readAt ?? input.rosters!.readAt));

  // The transaction log: the league's rows, oldest first.
  const log = (desk?.activity ?? []).filter((a) => !a.league || a.league === config.league).slice().sort((a, b) => a.at.localeCompare(b.at));
  const since = (team: string) => log.filter((a) => a.at > readAtOf(team));
  const former = new Map<string, string>();
  for (const a of log) {
    const n = rolloverName(a);
    if (n) former.set(playerNameKey(n), a.team);
  }

  // Moves since each team's roster read, applied to its lineup: a signing in, a release out (a trade waits for the next
  // roster read, since the log line does not say which way each player went).
  const applied = new Map<string, string[]>();
  const signedSince = new Set<string>();
  const entriesOf = new Map<string, Entry[]>();
  for (const t of teams) {
    let entries = teamEntries(t, values, season);
    const notes: string[] = [];
    for (const a of since(t.team)) {
      if (a.team !== t.team || isTrade(a) || rolloverName(a)) continue;
      const named = namedIn(a.details, index);
      if (!named.length) continue;
      const v = named[0]!;
      const key = playerNameKey(v.name);
      if (OUT_RE.test(a.details) || /drop|release|waive/i.test(a.type)) {
        const before = entries.length;
        entries = entries.filter((e) => playerNameKey(e.value.name) !== key);
        if (entries.length < before) notes.push(`${v.name} out (${shortDate(a.at)})`);
      } else if (IN_RE.test(a.details) || /sign|add|claim/i.test(a.type)) {
        if (!entries.some((e) => playerNameKey(e.value.name) === key)) {
          entries = [...entries, { id: `log:${key}`, value: v }];
          notes.push(`${v.name} in (${shortDate(a.at)})`);
        }
        signedSince.add(key);
      }
    }
    entriesOf.set(t.team, entries);
    applied.set(t.team, notes);
  }

  // Every team's lineup on the applied entries, best first, for the ranks.
  const totals = teams.map((t) => {
    const lu = bestLineup(entriesOf.get(t.team) ?? [], repl);
    return { team: t.team, lu };
  });
  totals.sort((a, b) => b.lu.total - a.lu.total || a.team.localeCompare(b.team));
  const rankOf = new Map(totals.map((t, i) => [t.team, i + 1]));
  const luOf = new Map(totals.map((t) => [t.team, t.lu]));
  const farms = leagueFarms(teams, values);
  const farmOf = new Map(farms.map((f) => [f.team, f]));

  const pool = freeAgentPool(values, teams, { season, minPar: config.minFreeAgentPar, marketFactor: config.marketFactor, minSalary: config.minSalary, signedSince, former });
  const poolByName = new Map(pool.map((f) => [playerNameKey(f.name), f]));

  // Gwinnett's plan: its planned bids on players still in the pool, in order.
  const planRows = (input.plan ?? []).filter((b) => (b.role ?? "primary") === "primary");
  const planFas = planRows.map((b) => poolByName.get(playerNameKey(b.player))).filter((f): f is FreeAgent => !!f);
  const planGone = planRows.filter((b) => !poolByName.has(playerNameKey(b.player))).map((b) => b.player);
  const planKeys = new Set(planFas.map((f) => f.key));

  // Bids each team leads.
  const bids = (desk?.bids ?? []).map((r) => ({ r, player: cell(r, "Player") ?? "", leader: cell(r, "High Bidder", "Team") ?? "" })).filter((b) => b.player);

  const dossiers: RivalDossier[] = [];
  for (const name of division) {
    const t = teams.find((x) => x.team === name);
    if (!t) continue;
    const entries = entriesOf.get(name) ?? [];
    const lu = luOf.get(name)!;
    const isMe = name === me;
    const line = t.financials?.["Luxury Tax Limit"]?.[String(season)] ?? config.taxLine;
    const payroll = t.financials?.["Total Payroll"]?.[String(season)] ?? t.financials?.["Active Payroll"]?.[String(season)];
    const committedNext = t.financials?.["Total Payroll"]?.[String(season + 1)];
    const tenders = tenderEstimate(t, values, season, config);
    const room = payroll !== undefined ? line - payroll : undefined;
    const roomAfterTenders = room !== undefined ? room - tenders.cost : undefined;
    const thin = thinSpots(lu.starters, config.thinPar);
    const farm = farmOf.get(name);
    const lost = log
      .filter((a) => a.team === name && rolloverName(a))
      .map((a) => {
        const n = rolloverName(a)!;
        const v = index.get(playerNameKey(n));
        return { name: n, par: parOf(v) };
      })
      .filter((x) => x.par >= config.lostPar)
      .sort((a, b) => b.par - a.par);
    const shopping = (desk?.tradeBlock ?? [])
      .filter((e) => e.team === name)
      .map((e) => ({ name: e.name, positions: e.positions, par: parOf(index.get(playerNameKey(e.name))), ...(e.notes ? { notes: e.notes } : {}) }));
    const leads = bids
      .filter((b) => b.leader === name || (t.owner && b.leader === t.owner))
      .map((b) => {
        const fa = poolByName.get(playerNameKey(b.player));
        const v = fa?.value ?? index.get(playerNameKey(b.player));
        const gain = v ? gainOf(entries, lu.total, { key: `bid:${b.player}`, value: v }, repl) : 0;
        const points = Number(cell(b.r, "Bid Points", "Points"));
        const years = Number(cell(b.r, "Years"));
        const aav = cell(b.r, "AAV");
        return { player: b.player, ...(Number.isFinite(points) ? { points } : {}), ...(Number.isFinite(years) ? { years } : {}), ...(aav ? { aav } : {}), gain };
      });
    const forty = t.counts?.["40-Man"];
    const dir = directionOf(name, isMe, config, input.offers);
    const ceiling = isMe ? line + config.myOverMax : undefined;
    const toCeiling = ceiling !== undefined && payroll !== undefined ? ceiling - payroll - (input.planTenders ?? tenders.cost) : undefined;
    dossiers.push({
      team: name,
      ...(t.teamId ? { teamId: t.teamId } : {}),
      ...(t.owner ? { owner: t.owner } : {}),
      me: isMe,
      direction: dir.direction,
      ...(dir.source ? { directionSource: dir.source } : {}),
      rosterReadAt: readAtOf(name),
      strength: { total: lu.total, hit: lu.hit, pitch: lu.pitch, rank: rankOf.get(name)!, of: teams.length },
      top: [...lu.starters].sort((a, b) => b.par - a.par).slice(0, 5).map((s) => ({ name: s.name, slot: s.slot, par: s.par })),
      thin,
      money: {
        ...(payroll !== undefined ? { payroll } : {}),
        line,
        ...(room !== undefined ? { room } : {}),
        tenders,
        ...(roomAfterTenders !== undefined ? { roomAfterTenders } : {}),
        ...(committedNext !== undefined ? { committedNext } : {}),
        ...(ceiling !== undefined ? { ceiling } : {}),
        ...(toCeiling !== undefined ? { toCeiling } : {}),
      },
      ...(forty ? { forty: { n: forty.n, ...(forty.max !== undefined ? { max: forty.max } : {}) } } : {}),
      ...(farm ? { farm: { totalM: farm.totalM, rank: farm.rank, of: farms.length } } : {}),
      lost,
      shopping,
      bids: leads,
      applied: applied.get(name) ?? [],
    });
  }

  const meD = dossiers.find((d) => d.me);
  const rivals = dossiers.filter((d) => !d.me);
  const order = [...dossiers].sort((a, b) => b.strength.total - a.strength.total);

  // Gwinnett after its plan, and each rival's best response from the pool without the plan's players.
  let plan: NonNullable<RivalTracker["race"]>["plan"];
  if (meD) {
    let team = entriesOf.get(me) ?? [];
    let cur = meD.strength.total;
    const adds: Signing[] = [];
    for (const fa of planFas) {
      const g = gainOf(team, cur, fa, repl);
      team = [...team, { id: fa.key, value: fa.value }];
      cur += g;
      adds.push({ name: fa.name, gain: g, price: planRows.find((b) => playerNameKey(b.player) === playerNameKey(fa.name))?.aav ?? fa.price });
    }
    if (planRows.length) plan = { total: cur, adds, gone: planGone };
  }
  const restPool = pool.filter((f) => !planKeys.has(f.key));
  for (const d of rivals) {
    const budget = Math.max(0, (d.money.roomAfterTenders ?? 0) + config.rivalOverLine);
    d.reach = bestResponse(entriesOf.get(d.team) ?? [], restPool, budget, config.reachSignings, repl);
    if (budget > 0)
      d.bidCeiling = Object.entries(config.multipliers)
        .map(([y, mult]) => ({ years: Number(y), points: Math.floor((Number(y) * budget * mult) / 1e5) / 10 }))
        .sort((a, b) => a.years - b.years);
  }
  // How far each rival could get: a competing (or unknown) one by its best response, a rebuilding one as it stands.
  const reachOf = (d: RivalDossier) => (d.direction === "rebuild" ? d.strength.total : (d.reach?.total ?? d.strength.total));
  const threat = [...rivals].sort((a, b) => reachOf(b) - reachOf(a))[0];

  // Contested free agents: worth the most to Gwinnett and the leading rival together (by now, or by reach when
  // Gwinnett leads).
  const target = threat;
  // The counter that matters most: the threat's first target signed by Gwinnett, and what the threat can do without him.
  let without: NonNullable<RivalTracker["race"]>["without"];
  if (threat && threat.direction !== "rebuild" && threat.reach?.signings.length) {
    const first = threat.reach.signings[0]!;
    const rest = restPool.filter((f) => f.name !== first.name);
    const r = bestResponse(entriesOf.get(threat.team) ?? [], rest, threat.reach.budget, config.reachSignings, repl);
    without = { player: first.name, reach: r.total, signings: r.signings };
  }
  const contested: ContestedFreeAgent[] = [];
  if (meD && target) {
    const meEntries = entriesOf.get(me) ?? [];
    const rEntries = entriesOf.get(target.team) ?? [];
    const leads = new Set(target.bids.map((b) => playerNameKey(b.player)));
    for (const fa of pool) {
      const gainMe = gainOf(meEntries, meD.strength.total, fa, repl);
      const gainRival = gainOf(rEntries, target.strength.total, fa, repl);
      if (gainMe < 1 || gainRival < 1) continue;
      contested.push({ name: fa.name, par: fa.par, price: fa.price, gainMe, gainRival, swing: gainMe + gainRival, rival: target.team, inPlan: planKeys.has(fa.key), ...(fa.former ? { former: fa.former } : {}), ...(leads.has(playerNameKey(fa.name)) ? { rivalLeads: true } : {}) });
    }
    contested.sort((a, b) => b.swing - a.swing);
    contested.splice(config.contestedTop);
  }

  // The trade agent's offers to division teams: what each would add to that rival.
  const guard: GuardedOffer[] = [];
  const myTeamRoster = teams.find((t) => t.team === me);
  const myBar = plan?.total ?? meD?.strength.total ?? 0;
  for (const o of input.offers ?? []) {
    const d = rivals.find((r) => r.team === o.team);
    if (!d || !myTeamRoster) continue;
    const giveIds = new Set(o.give.map((g) => g.fodsId).filter(Boolean) as string[]);
    const giveNames = new Set(o.give.map((g) => playerNameKey(g.name)));
    const getIds = new Set(o.get.map((g) => g.fodsId).filter(Boolean) as string[]);
    const getNames = new Set(o.get.map((g) => playerNameKey(g.name)));
    const incoming = teamEntries({ players: myTeamRoster.players.filter((p) => giveIds.has(p.id) || giveNames.has(playerNameKey(p.name))) }, values, season);
    const kept = (entriesOf.get(d.team) ?? []).filter((e) => !getIds.has(e.id) && !getNames.has(playerNameKey(e.value.name)));
    const after = total([...kept, ...incoming], repl);
    const rivalGain = after - d.strength.total;
    const reachAfter = reachOf(d) + rivalGain;
    guard.push({ key: o.key, team: o.team, give: o.give.map((g) => g.name), get: o.get.map((g) => g.name), ...(typeof o.lineupPar2027 === "number" ? { myGain: o.lineupPar2027 } : {}), rivalGain, rivalAfter: after, threat: rivalGain > 0 && reachAfter >= myBar });
  }

  // Rival moves since yesterday's tracker (or the last week on the first run).
  const sinceAt = previous?.lastActivityAt ?? new Date(input.now.getTime() - 7 * 86_400_000).toISOString();
  const moves: RivalMove[] = log
    .filter((a) => a.at > sinceAt && !rolloverName(a))
    .filter((a) => (division.includes(a.team) && a.team !== me) || (isTrade(a) && division.some((d) => d !== me && a.details.includes(d))))
    .map((a) => {
      const named = namedIn(a.details, index);
      const best = named.map((v) => ({ v, par: parOf(v) })).sort((x, y) => y.par - x.par)[0];
      return { at: a.at, team: a.team, type: a.type, details: a.details, ...(best ? { par: best.par, player: best.v.name } : {}) };
    });
  const lastActivityAt = log.length ? log[log.length - 1]!.at : previous?.lastActivityAt;

  const race: RivalTracker["race"] = meD && order.length
    ? {
        leader: order[0]!.team,
        myPos: order.indexOf(meD) + 1,
        gap: order[0] === meD ? (order[1]?.strength.total ?? meD.strength.total) - meD.strength.total : order[0]!.strength.total - meD.strength.total,
        ...(plan ? { plan } : {}),
        ...(threat ? { threat: { team: threat.team, reach: reachOf(threat), direction: threat.direction } } : {}),
        ...(threat ? { margin: (plan?.total ?? meD.strength.total) - reachOf(threat) } : {}),
        ...(without ? { without } : {}),
      }
    : undefined;

  const tracker: Omit<RivalTracker, "sections" | "matters"> = { ...base, teams: order, ...(race ? { race } : {}), contested, guard, moves, ...(lastActivityAt ? { lastActivityAt } : {}) };
  const sections = trackerSections(tracker, input);
  const matters = whatMatters(tracker, input);
  const push = matters.length ? { title: previous ? `${divName} rivals: ${matters.length === 1 ? "1 change" : `${matters.length} changes`}` : `${divName} rival tracker is on`, body: pushBody(tracker, matters, input) } : undefined;
  return { ...tracker, sections, matters, ...(push ? { push } : {}) };
}

/** A team's direction: the settings first, then the trade finder's reading on the offer sheet; Gwinnett competes (Kyle's card, Dec 10 2026). */
function directionOf(team: string, me: boolean, config: RivalsConfig, offers: RivalsInput["offers"]): { direction: RivalDirection; source?: string } {
  if (me) return { direction: "compete", source: "Kyle's card, Dec 10 2026: \"Compete for the NL East\"" };
  const set = config.directions[team];
  if (set) return set;
  const read = offers?.find((o) => o.team === team && o.teamDirection)?.teamDirection;
  if (read === "compete" || read === "retool" || read === "rebuild") return { direction: read, source: "the trade finder's reading (trade-offers.json)" };
  return { direction: "unknown" };
}

/** Starting slots under the thin line, and the slots nobody above replacement fills. */
function thinSpots(starters: readonly LineupSpot[], thinPar: number): Array<{ slot: string; par: number }> {
  const want = [...HIT_SLOTS, ...new Array<string>(SP_SLOTS).fill("SP"), ...new Array<string>(RP_SLOTS).fill("RP")];
  const have = [...starters];
  const out: Array<{ slot: string; par: number }> = [];
  for (const slot of want) {
    const i = have.findIndex((s) => s.slot === slot);
    if (i < 0) {
      out.push({ slot, par: 0 });
      continue;
    }
    const s = have.splice(i, 1)[0]!;
    if (s.par < thinPar) out.push({ slot, par: s.par });
  }
  return out;
}

/* --------------------------------------------------------------- words --------------------------------------------------------------- */

const thinWords = (thin: RivalDossier["thin"]) => (thin.length ? thin.map((t) => `${t.slot} ${t.par > 0 ? int(t.par) : "none"}`).join(", ") : "none");

function moneyLine(d: RivalDossier, season: number): string {
  const m = d.money;
  if (m.payroll === undefined) return `Money: no ${season} payroll on its roster page.`;
  if (d.me && m.ceiling !== undefined) {
    const next = m.committedNext !== undefined ? ` ${season + 1} committed: ${money(m.committedNext)}.` : "";
    return `Money: ${season} payroll ${money(m.payroll)}, ${m.room! >= 0 ? `${money(m.room!)} under` : `${money(-m.room!)} over`} the ${money(m.line)} line; your ceiling ${money(m.ceiling)} leaves ${money(m.toCeiling ?? 0)} after the planned tenders.${next}`;
  }
  const t = m.tenders;
  const tenders = t.tc + t.arb ? `; ${plural(t.tc + t.arb, "tender")} to come (${t.tc} team control, ${t.arb} arbitration), about ${money(t.cost)} by the model` : "";
  const after = m.roomAfterTenders !== undefined && t.tc + t.arb ? `, so about ${money(m.roomAfterTenders)} to spend` : "";
  const next = m.committedNext !== undefined ? ` ${season + 1} committed: ${money(m.committedNext)}.` : "";
  return `Money: ${season} payroll ${money(m.payroll)}, ${m.room! >= 0 ? `${money(m.room!)} under` : `${money(-m.room!)} over`} the ${money(m.line)} line${tenders}${after}.${next}`;
}

function dossierLines(d: RivalDossier, t: Omit<RivalTracker, "sections" | "matters">, cfg: RivalsConfig): string[] {
  const me = t.teams.find((x) => x.me);
  const vs = me && !d.me ? `; ${d.strength.total >= me.strength.total ? `${int(d.strength.total - me.strength.total)} ahead of you` : `${int(me.strength.total - d.strength.total)} behind you`}` : "";
  const lines = [
    `${int(d.strength.total)} PAR, ${ordinal(d.strength.rank)} of ${d.strength.of} (hitting ${int(d.strength.hit)}, pitching ${int(d.strength.pitch)})${vs}.${d.rosterReadAt !== t.rostersReadAt && !d.me ? ` Roster of ${shortWhen(d.rosterReadAt)}.` : ""}`,
    `Best: ${list(d.top.map((s) => `${s.name} (${s.slot}, ${int(s.par)})`))}.`,
    `Thin (under ${cfg.thinPar} PAR): ${thinWords(d.thin)}.`,
    moneyLine(d, t.season),
  ];
  if (!d.me) lines.unshift(`Direction: ${d.direction === "unknown" ? "not known" : d.direction}${d.directionSource ? ` (${d.directionSource})` : ""}.`);
  if (d.forty) {
    const open = d.forty.max !== undefined ? d.forty.max - d.forty.n : undefined;
    lines.push(`40-man: ${d.forty.n}${d.forty.max ? `/${d.forty.max}` : ""}${open !== undefined && open <= 1 ? (open < 0 ? ` (${-open} over: cuts come before any signing)` : ` (${open} open: each signing past that needs a cut or an outright)`) : ""}.`);
  }
  if (d.farm) lines.push(`Farm: $${int(d.farm.totalM)}M, ${ordinal(d.farm.rank)} of ${d.farm.of}.`);
  if (d.lost.length) lines.push(`Lost at the rollover: ${d.lost.map((x) => `${x.name} (${int(x.par)})`).join(", ")}.`);
  if (d.applied.length) lines.push(`Since the roster read: ${d.applied.join("; ")}.`);
  if (d.shopping.length) lines.push(`Shopping: ${d.shopping.map((s) => `${s.name}${s.par ? ` (${int(s.par)})` : ""}${s.notes ? `: "${short(s.notes, 60)}"` : ""}`).join("; ")}.`);
  if (d.bids.length) lines.push(`Leads the bidding on: ${d.bids.map((b) => `${b.player}${b.points !== undefined ? ` (${b.points} points${b.years ? `, ${b.years}y` : ""}${b.aav ? ` at ${b.aav}` : ""})` : ""}, worth ${int(b.gain)} to its lineup`).join("; ")}.`);
  if (d.reach) {
    const lead = d.direction === "rebuild" ? `If it bought instead of rebuilding, about ${money(d.reach.budget)} would get` : `Its best response with about ${money(d.reach.budget)}:`;
    lines.push(
      d.reach.signings.length
        ? `${lead} ${d.reach.signings.map((s) => `${s.name} (${signedInt(s.gain)}, ${money(s.price)})`).join(", ")}: ${int(d.reach.start)} → ${int(d.reach.total)}.`
        : `Its best response: nothing that fits ${money(d.reach.budget)} adds to its lineup.`,
    );
  }
  return lines;
}

function trackerSections(t: Omit<RivalTracker, "sections" | "matters">, input: RivalsInput): RivalTracker["sections"] {
  const { config } = input;
  const div = config.division.name;
  const me = config.myTeam.name;
  const out: RivalTracker["sections"] = [];
  const race: string[] = [];
  const asOf = [t.rostersReadAt ? `FODS's rosters of ${shortWhen(t.rostersReadAt)}` : "", t.deskReadAt && t.deskReadAt !== t.rostersReadAt ? `the log and your roster of ${shortWhen(t.deskReadAt)}` : "", t.valuesDate ? `the model's values of ${shortDate(t.valuesDate)}` : ""].filter(Boolean);
  race.push(`Projected ${t.season} lineup strength (points above replacement of each team's best daily lineup) on ${asOf.join(", ")}.`);
  const carried = input.rosters?.carried?.filter((c) => config.division.teams.includes(c.team)) ?? [];
  if (carried.length) race.push(`Kept from an older read (FODS's page failed): ${carried.map((c) => `${c.team} (${shortWhen(c.readAt)})`).join(", ")}.`);
  t.teams.forEach((d, i) => race.push(`${i + 1}. ${d.me ? `${d.team} (you)` : d.team}: ${int(d.strength.total)}, ${ordinal(d.strength.rank)} of ${d.strength.of}${d.direction === "rebuild" && !d.me ? "; rebuilding" : d.reach?.signings.length ? `; best response ${int(d.reach.total)}` : ""}.`));
  const r = t.race;
  if (r) {
    race.push(r.myPos === 1 ? `You lead the ${div} by ${int(-r.gap)}.` : `You are ${ordinal(r.myPos)}, ${int(r.gap)} behind ${r.leader}.`);
    if (r.plan) {
      race.push(`Your bid plan (${r.plan.adds.length ? r.plan.adds.map((a) => `${a.name} ${signedInt(a.gain)}`).join(", ") : "none still on the market"}) takes you to ${int(r.plan.total)}.${r.plan.gone.length ? ` No longer on the market: ${r.plan.gone.join(", ")}.` : ""}`);
    }
    if (r.threat && r.margin !== undefined) {
      race.push(
        r.margin >= 0
          ? `Even if ${r.threat.team} spends its room well (${int(r.threat.reach)}), ${r.plan ? "the plan" : "you"} would lead by ${int(r.margin)}.`
          : `If ${r.threat.team} spends its room well (${int(r.threat.reach)}), it would still lead ${r.plan ? "the plan" : "you"} by ${int(-r.margin)}: see the counters.`,
      );
    }
  }
  out.push({ id: "race", title: `${div} race`, lines: race });

  const counters: string[] = [];
  const threat = t.teams.find((d) => d.team === t.race?.threat?.team);
  const w = t.race?.without;
  if (threat?.reach?.signings.length && threat.direction !== "rebuild") {
    const first = threat.reach.signings[0]!;
    const planTotal = t.race?.plan?.total ?? t.teams.find((d) => d.me)?.strength.total ?? 0;
    counters.push(`${threat.team}'s room (about ${money(threat.reach.budget)} after its tenders) buys ${threat.reach.signings.length === 1 ? "one difference-maker" : `${threat.reach.signings.length} signings`}: ${threat.reach.signings.map((x) => `${x.name} ${signedInt(x.gain)}`).join(", ")}.${w ? ` Without ${first.name} its best is ${w.signings.length ? w.signings.map((x) => `${x.name} ${signedInt(x.gain)}`).join(", ") : "nothing that fits"} (${int(w.reach)}), ${w.reach <= planTotal ? `under your plan's ${int(planTotal)}` : `still ${int(w.reach - planTotal)} over your plan`}.` : ""}`);
  }
  if (threat?.bidCeiling?.length && threat.direction !== "rebuild") counters.push(`The most ${threat.team} can bid on one player without going over the line: ${threat.bidCeiling.map((b) => `${b.points} points for ${plural(b.years, "year")}`).join(", ")}. A bid past that means it pays tax or clears money first.`);
  if (t.contested.length) {
    const rival = t.contested[0]!.rival;
    counters.push(`Free agents worth the most to you and ${rival} together (each one you sign is one they cannot): ${t.contested.map((c) => `${c.name} (you ${signedInt(c.gainMe)}, them ${signedInt(c.gainRival)}, about ${money(c.price)}${c.inPlan ? ", in your plan" : ""}${c.former ? `, left ${c.former === rival ? "them" : c.former}` : ""}${c.rivalLeads ? `, ${rival} leads the bidding` : ""})`).join("; ")}.`);
  }
  for (const d of t.teams) {
    if (d.me || d.direction === "rebuild" || d.forty?.max === undefined) continue;
    const open = d.forty.max - d.forty.n;
    if (open <= 1) counters.push(open < 0 ? `${d.team} is ${-open} over 40 on the 40-man: it has to cut before it signs anyone.` : `${d.team} has ${open} open 40-man spot${open === 1 ? "" : "s"}: every signing past that needs a cut or an outright first.`);
  }
  const held = t.guard.filter((g) => g.threat);
  for (const g of held) counters.push(`Hold this trade pitch: ${g.team}: ${g.give.join(" + ")} for ${g.get.length ? g.get.join(" + ") : "nothing"} adds ${signedInt(g.rivalGain)} to them${g.myGain !== undefined ? ` (${signedInt(g.myGain)} to you)` : ""}, enough to put them past your plan.`);
  const safe = t.guard.filter((g) => !g.threat);
  if (safe.length) {
    const most = [...safe].sort((a, b) => b.rivalGain - a.rivalGain)[0]!;
    counters.push(`The trade agent's ${plural(safe.length, "offer")} to division teams ${safe.length === 1 ? "is" : "are all"} safe for the race (rebuilding teams, far behind): the most any adds is ${signedInt(most.rivalGain)} to ${most.team} (${int(most.rivalAfter)} after it).`);
  }
  if (!counters.length) counters.push("Nothing to counter today.");
  out.push({ id: "counters", title: "Counters", lines: counters });

  for (const d of t.teams) if (!d.me) out.push({ id: `team:${d.team}`, title: `${d.team}${d.owner ? ` (${d.owner})` : ""}`, lines: dossierLines(d, t, config) });
  const mine = t.teams.find((d) => d.me);
  if (mine) out.push({ id: "me", title: `${me} (you)`, lines: dossierLines(mine, t, config) });

  const movesLines = t.moves.length ? t.moves.map((m) => `${shortDate(m.at)}, ${m.team}: ${short(m.details)}${m.par !== undefined && m.par > 0 ? ` (${m.player}: ${int(m.par)} PAR)` : ""}`) : ["No rival move in the log since the last read (contracts ending at the rollover aside)."];
  out.push({ id: "moves", title: "Rival moves", lines: movesLines });
  return out;
}

function whatMatters(t: Omit<RivalTracker, "sections" | "matters">, input: RivalsInput): string[] {
  const { config, previous } = input;
  const out: string[] = [];
  if (!previous) {
    const r = t.race;
    if (r) out.push(r.myPos === 1 ? `You lead the ${config.division.name} by ${int(-r.gap)}.` : `${ordinal(r.myPos)} in the ${config.division.name}, ${int(r.gap)} behind ${r.leader}.`);
    return out;
  }
  const was = new Map(previous.teams.map((d) => [d.team, d]));
  for (const d of t.teams) {
    if (d.me) continue;
    const w = was.get(d.team);
    if (w && Math.abs(d.strength.total - w.strength.total) >= config.push.teamPar) out.push(`${d.team}: ${signedInt(d.strength.total - w.strength.total)} (${int(w.strength.total)} → ${int(d.strength.total)})${d.applied.length ? `: ${d.applied.join("; ")}` : ""}.`);
  }
  if (previous.race && t.race && previous.race.leader !== t.race.leader) out.push(`New ${config.division.name} leader by projection: ${t.race.leader}.`);
  const planNames = new Set((t.race?.plan?.adds ?? []).map((a) => playerNameKey(a.name)));
  const contestedNames = new Set(t.contested.map((c) => playerNameKey(c.name)));
  const oldBids = new Set(previous.teams.flatMap((d) => d.bids.map((b) => `${d.team}|${playerNameKey(b.player)}`)));
  for (const d of t.teams) {
    if (d.me) continue;
    for (const b of d.bids) {
      const k = playerNameKey(b.player);
      if (oldBids.has(`${d.team}|${k}`)) continue;
      if (b.gain >= config.push.playerPar || planNames.has(k) || contestedNames.has(k)) out.push(`${d.team} leads the bidding on ${b.player}${planNames.has(k) ? " (in your plan)" : ""} (worth ${int(b.gain)} to its lineup${b.points !== undefined ? `; ${b.points} points` : ""}).`);
    }
  }
  for (const m of t.moves) if (isTrade(m) || (m.par ?? 0) >= config.push.playerPar) out.push(`${m.team}: ${short(m.details, 120)}${m.par ? ` (${m.player}, ${int(m.par)} PAR)` : ""}.`);
  const oldBlock = new Set(previous.teams.flatMap((d) => d.shopping.map((s) => `${d.team}|${playerNameKey(s.name)}`)));
  for (const d of t.teams) {
    if (d.me) continue;
    for (const s of d.shopping) if (!oldBlock.has(`${d.team}|${playerNameKey(s.name)}`) && s.par >= config.push.playerPar) out.push(`${d.team} put ${s.name} (${int(s.par)} PAR) on the trade block.`);
  }
  const oldThreats = new Set(previous.guard.filter((g) => g.threat).map((g) => g.key));
  for (const g of t.guard) if (g.threat && !oldThreats.has(g.key)) out.push(`A trade pitch would put ${g.team} past your plan: ${g.give.join(" + ")} (${signedInt(g.rivalGain)} to them).`);
  return out;
}

function pushBody(t: Omit<RivalTracker, "sections" | "matters">, matters: string[], input: RivalsInput): string {
  const lines = matters.slice(0, 6).map((m) => `• ${m}`);
  if (matters.length > 6) lines.push(`• and ${matters.length - 6} more`);
  const r = t.race;
  if (r?.threat && r.margin !== undefined) lines.push(`• ${r.plan ? "Your plan" : "You"} ${int(r.plan?.total ?? t.teams.find((d) => d.me)!.strength.total)} vs ${r.threat.team}${r.threat.direction === "rebuild" ? "" : "'s best response"} ${int(r.threat.reach)}: ${r.margin >= 0 ? `ahead by ${int(r.margin)}` : `behind by ${int(-r.margin)}`}.`);
  if (!input.previous && t.contested.length) lines.push(`• Deny ${t.contested[0]!.rival}: ${t.contested.slice(0, 3).map((c) => c.name).join(", ")}.`);
  return lines.join("\n");
}

/* --------------------------------------------------------------- settings --------------------------------------------------------------- */

// No tax line and no allowance here (audit H-14): Kyle's ceiling is written in one file and never defaulted.
const DEFAULTS: Omit<RivalsConfig, "myTeam" | "league" | "division" | "taxLine" | "myOverMax"> = {
  marketFactor: 0.62,
  minSalary: 780_000,
  arbShare: { ARB1: 0.3, ARB2: 0.45, ARB3: 0.6, ARB4: 0.7, ARB: 0.45 },
  reachSignings: 6,
  rivalOverLine: 0,
  thinPar: 15,
  contestedTop: 8,
  minFreeAgentPar: 3,
  push: { teamPar: 20, playerPar: 20 },
  lostPar: 10,
  directions: {},
  multipliers: { "1": 2.0, "2": 1.8, "3": 1.6, "4": 1.4, "5": 1.2 },
};

/**
 * The tracker's settings: `leagues/baseball/rivals.json` over the defaults, the team, league and division from
 * `desk.json`. The tax line and Kyle's allowance over it come from `money` (`@fa/rules` `gwinnettMoney`, the one file
 * that holds them) when given, else from the rivals file's own copy; with neither it throws (audit H-14).
 */
export function parseRivalsConfig(rivals: unknown, desk: unknown, money?: { taxLine: number; overMax: number }): RivalsConfig {
  const r = (rivals ?? {}) as Partial<RivalsConfig>;
  const d = (desk ?? {}) as { myTeam?: { id: string; name: string }; league?: string; division?: { name: string; teams: string[] } };
  if (!d.myTeam?.id || !d.myTeam.name || !d.division?.teams?.length) throw new Error("desk.json needs myTeam and division");
  const num = (x: unknown, fallback: number) => (typeof x === "number" && Number.isFinite(x) ? x : fallback);
  const taxLine = money?.taxLine ?? r.taxLine;
  const myOverMax = money?.overMax ?? r.myOverMax;
  if (typeof taxLine !== "number" || !Number.isFinite(taxLine) || taxLine <= 0) throw new Error("the rival tracker needs the tax line: from the offseason plan file or rivals.json, never a default");
  if (typeof myOverMax !== "number" || !Number.isFinite(myOverMax) || myOverMax < 0) throw new Error("the rival tracker needs Kyle's allowance over the tax line: from the offseason plan file or rivals.json, never a default");
  return {
    myTeam: d.myTeam,
    league: d.league ?? "AAA",
    division: d.division,
    taxLine,
    marketFactor: num(r.marketFactor, DEFAULTS.marketFactor),
    minSalary: num(r.minSalary, DEFAULTS.minSalary),
    arbShare: { ...DEFAULTS.arbShare, ...(r.arbShare ?? {}) },
    reachSignings: num(r.reachSignings, DEFAULTS.reachSignings),
    rivalOverLine: num(r.rivalOverLine, DEFAULTS.rivalOverLine),
    thinPar: num(r.thinPar, DEFAULTS.thinPar),
    contestedTop: num(r.contestedTop, DEFAULTS.contestedTop),
    minFreeAgentPar: num(r.minFreeAgentPar, DEFAULTS.minFreeAgentPar),
    push: { teamPar: num(r.push?.teamPar, DEFAULTS.push.teamPar), playerPar: num(r.push?.playerPar, DEFAULTS.push.playerPar) },
    lostPar: num(r.lostPar, DEFAULTS.lostPar),
    directions: Object.fromEntries(Object.entries(r.directions ?? {}).filter(([, v]) => v && ["compete", "retool", "rebuild", "unknown"].includes((v as { direction?: string }).direction ?? ""))),
    myOverMax,
    multipliers: r.multipliers && Object.keys(r.multipliers).length ? r.multipliers : DEFAULTS.multipliers,
  };
}
