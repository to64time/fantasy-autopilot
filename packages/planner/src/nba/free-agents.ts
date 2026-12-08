/**
 * Hawks free-agent suggestions (Kyle, Oct 28 2026; docs/FREE-AGENTS.md). Pure: the nightly league sweep hands it the
 * free agents with their values (this season's rest of season, the dynasty curve's later seasons) and the Hawks'
 * roster and cap state; it returns the two lists Kyle chose, 10 each:
 * - **Help now**: the best adds to an open main-roster spot by this season's lineup points (the lineup weighting of
 *   the trade grades: the best six in full, the rest × 0.3), per remaining team game; "would start" when he would be
 *   among the best six.
 * - **Stash for 2029-30**: the best young free agents (25 or under) by their projected value in the compete season,
 *   against its starter line when one is known.
 * Each pick carries the routes the CBA allows and whether each is open: a two-way (fewer than 82 NBA games, not drafted
 * in this league, three slots, announced by Jan 1, off the payroll; Pg. 3-4), a G-League claim (the same eligibility,
 * $1k bids from the $100k budget, open in season by Kyle's word; Pg. 4), a standard contract through his agent (a
 * main-roster spot; over the cap: the minimum exception, the BAE, what is left of the MLE; the league fee per $1M at
 * the Hawks' payroll; Pg. 7-8). Nothing here signs anyone: Kyle makes every signing and posts it on WordPress.
 */
import { type Cap, taxBill } from "@fa/rules";
import { NBA_TRADE_WEIGHTS, type NbaTradeWeights, teamValue } from "./trade";

/** The stash list's age limit (age on June 30 of this season's end year). */
export const STASH_MAX_AGE = 25;
/** NBA games under which a player is two-way and G-League eligible (CBA Pg. 4 (C)). */
export const TWO_WAY_GAMES = 82;

export interface FreeAgentInput {
  /** Fantrax scorer id; "espn:<athleteId>" when the list came from ESPN's rosters. */
  id: string;
  name: string;
  positions: string[];
  nbaTeam?: string;
  age?: number;
  /** Rest-of-season points (no lineup) and expected points a game. */
  ros: number;
  perGame: number;
  /** Expected points by season on the 82-game scale: index 0 this season's pace, then the later seasons. */
  seasons: number[];
  flags?: string[];
  /** Injury tag as Fantrax or ESPN show it ("GTD", "OUT"). */
  tag?: string;
  /** NBA regular-season games we can count, and whether that is his whole career. */
  nbaGames?: { games: number; complete: boolean };
}

export interface HawksRosterState {
  /** Every player's values over the window: index 0 = this season's rest of season (0 for the G-League unit). */
  /** `ir`: on injured reserve, outside the 15 (CBA Pg. 3): his value counts, but he is never the one a pickup replaces. */
  assets: ReadonlyArray<{ id: string; name: string; values: readonly number[]; main: boolean; ir?: boolean }>;
  /** Main-roster players (two-ways on it included) and the CBA's limit (15, Pg. 3). */
  main: { used: number; max: number };
  twoWay?: { used: number; max: number };
  gLeague?: { used: number; max: number; budget?: number };
  /** FODS's cap figures, when read. */
  cap?: { payroll: number; bae?: { remaining?: number; status?: string }; mle?: { remaining?: number } };
}

export type FaRoute = "two-way" | "g-league" | "standard";

export interface RouteCheck {
  route: FaRoute;
  /** Open, closed, or open only if something we cannot see holds (he was not drafted in this league...). */
  open: "yes" | "no" | "check";
  text: string;
  cite: string;
}

export interface FreeAgentPick {
  id: string;
  name: string;
  positions: string[];
  nbaTeam?: string;
  age?: number;
  tag?: string;
  perGame: number;
  ros: number;
  /** Lineup points a team game for the rest of this season, added to an open spot (or for the weakest when full). */
  nowGain: number;
  /** He would be among the best six by rest-of-season value. */
  wouldStart: boolean;
  /** For a full main roster: who he would replace. */
  replaces?: string;
  competeValue?: number;
  aboveLine?: boolean;
  /**
   * Lineup points a game across Kyle's window, as the trade ideas count his side: his trade weights per season when given
   * (Kyle, Nov 5 2026: 0.5 / 0.7 / 0.9 / 1.0 / 1.0, as every Hawks trade grade), else × decay a season.
   */
  windowGain: number;
  routes: RouteCheck[];
  /** The route the list suggests: the cheapest open one for the list's purpose. */
  best?: FaRoute;
  flags: string[];
}

export interface FreeAgentLists {
  helpNow: FreeAgentPick[];
  stash: FreeAgentPick[];
  /** Free agents valued. */
  considered: number;
  /**
   * Every free agent's projected compete-season value, not only the lists' top: the G-League plan ranks its
   * own signings by it once they leave the lists (a signing stays in Fantrax's pool, which knows nothing of FODS).
   */
  values?: Array<{ name: string; age?: number; competeValue: number }>;
  /** League fee for each $1M added at the Hawks' payroll, and the room under the luxury tax line. */
  feePerMillion?: number;
  taxRoom?: number;
  notes: string[];
}

export interface FreeAgentOptions {
  /** This season's end year (2027 = 2026-27) and the compete season's (Kyle: 2030). */
  currentSeason: number;
  competeSeason: number;
  /** The compete season's starter line, when the league map gives one. */
  starterLine?: number;
  /** Team games left this season (the window's first season). */
  gamesLeft: number;
  /** Kyle's window. */
  seasons: number;
  decay: number;
  /** Kyle's trade weights per season (`front-office.json` trades.weights): the window gain uses them when given. */
  weights?: readonly number[];
  /** Pacific day ("YYYY-MM-DD"): the Jan 1 two-way deadline. */
  date: string;
  perList?: number;
  cap?: Cap;
  /** Kyle, Oct 28 2026: G-League claims are open in season. */
  gLeagueClaimsInSeason: boolean;
  lineup?: NbaTradeWeights;
}

const M = (d: number) => `$${(d / 1e6).toFixed(d >= 1e7 ? 1 : 2)}M`;

function eligibility(fa: FreeAgentInput): { open: RouteCheck["open"]; why: string } {
  const g = fa.nbaGames;
  if (!g) return { open: "check", why: "his NBA games are not known here" };
  if (g.games >= TWO_WAY_GAMES) return { open: "no", why: `${g.games} NBA games (${TWO_WAY_GAMES} or more)` };
  if (!g.complete) return { open: "check", why: `${g.games} NBA games in the seasons read here; check his career total is under ${TWO_WAY_GAMES}` };
  return { open: "yes", why: `${g.games} NBA games` };
}

function routesFor(fa: FreeAgentInput, state: HawksRosterState, opts: FreeAgentOptions, fee: { perMillion?: number; taxRoom?: number }): RouteCheck[] {
  const el = eligibility(fa);
  const notDrafted = "if he was not drafted in this league";
  const twoWayDeadline = `${opts.currentSeason}-01-01`;
  const out: RouteCheck[] = [];
  // Two-way: off the payroll; three slots; announced by Jan 1 (Pg. 3-4). Jan 1 itself is still open: closed only after
  // it (audit BUG-060; calendar.json's two-way-declarations is Jan 1).
  const twoWayClosed = opts.date > twoWayDeadline;
  {
    const slot = state.twoWay ? (state.twoWay.used < state.twoWay.max ? `${state.twoWay.max - state.twoWay.used} of ${state.twoWay.max} two-way slots open` : "no two-way slot open") : "two-way slots not read (FODS)";
    // Never "yes": whether he was drafted in this league is not known here.
    const open: RouteCheck["open"] = twoWayClosed || el.open === "no" || (state.twoWay && state.twoWay.used >= state.twoWay.max) ? "no" : "check";
    out.push({ route: "two-way", open, text: twoWayClosed ? "two-way: closed after Jan 1" : `two-way ($1.50M placeholder, off the payroll): ${el.why}; ${slot}; ${notDrafted}; announce by Jan 1`, cite: "CBA Pg. 3-4" });
  }
  // G-League claim: the same eligibility, a G-League spot, $1k bids from the budget; open in season (Kyle).
  {
    const room = state.gLeague ? (state.gLeague.used < state.gLeague.max ? `${state.gLeague.max - state.gLeague.used} G-League spots open` : "the G-League unit is full") : "G-League spots not read";
    const budget = state.gLeague?.budget !== undefined ? `; budget ${M(state.gLeague.budget)}` : "";
    const closed = !opts.gLeagueClaimsInSeason || el.open === "no" || (state.gLeague && state.gLeague.used >= state.gLeague.max) || state.gLeague?.budget === 0;
    out.push({ route: "g-league", open: closed ? "no" : "check", text: !opts.gLeagueClaimsInSeason ? "G-League claim: not open in season" : `G-League claim (bids from $1k, 24 hours on WordPress): ${el.why}; ${room}${budget}; ${notDrafted}`, cite: "CBA Pg. 4; Kyle Oct 28 2026: open in season" });
  }
  // Standard contract through his agent: a main-roster spot and a salary method.
  {
    const spot = state.main.used < state.main.max ? `${state.main.max - state.main.used} main-roster spots open` : "the main roster is full: someone must go";
    const methods: string[] = [];
    if (state.cap) {
      methods.push("the minimum exception (salary by tenure, the league office sheet)");
      if (state.cap.bae?.remaining && !/used|not/i.test(state.cap.bae.status ?? "")) methods.push(`the BAE up to ${M(state.cap.bae.remaining)} (2 years)`);
      if (state.cap.mle?.remaining) methods.push(`the MLE's ${M(state.cap.mle.remaining)} left`);
    }
    const money = state.cap
      ? `${methods.join(", or ")}${fee.perMillion !== undefined ? `; about $${fee.perMillion.toFixed(2)} in league fees per $1M at your payroll` : ""}${fee.taxRoom !== undefined && fee.taxRoom > 0 ? `; over ${M(fee.taxRoom)} crosses the luxury tax line` : ""}`
      : "salary method: FODS's cap figures not read yet";
    out.push({ route: "standard", open: state.main.used < state.main.max ? "yes" : "check", text: `standard contract through his agent: ${spot}; ${money}`, cite: "CBA Pg. 7-8, 11-12" });
  }
  return out;
}

export function freeAgentLists(free: readonly FreeAgentInput[], state: HawksRosterState, opts: FreeAgentOptions): FreeAgentLists {
  const lineup = opts.lineup ?? NBA_TRADE_WEIGHTS;
  const perList = opts.perList ?? 10;
  const S = opts.seasons;
  const k = Math.max(0, opts.competeSeason - opts.currentSeason);
  const games = Array.from({ length: S }, (_, s) => (s === 0 ? opts.gamesLeft : 82));
  if (opts.weights && opts.weights.length !== S) throw new Error(`free agents: ${opts.weights.length} trade weights for a ${S}-season window`);
  const w = opts.weights ? [...opts.weights] : Array.from({ length: S }, (_, s) => opts.decay ** s);
  const den = w.reduce((t, x, s) => t + x * games[s]!, 0);
  const mainRos = state.assets.filter((a) => a.main).map((a) => ({ name: a.name, v: a.values[0] ?? 0, ir: !!a.ir }));
  const nowBefore = teamValue(mainRos, lineup, (p) => p.v);
  const full = state.main.used >= state.main.max;
  // The one a pickup replaces on a full roster counts against the 15: never a player on IR (audit BUG-096).
  const weakest = [...mainRos].filter((p) => !p.ir).sort((a, b) => a.v - b.v)[0];
  const sixth = [...mainRos].sort((a, b) => b.v - a.v)[lineup.starters - 1]?.v ?? Number.NEGATIVE_INFINITY;
  const byBefore = Array.from({ length: S }, (_, s) => teamValue(state.assets, lineup, (a) => a.values[s] ?? 0));
  const fee: { perMillion?: number; taxRoom?: number } = {};
  if (state.cap && opts.cap) {
    fee.perMillion = Math.round((taxBill(opts.cap, state.cap.payroll + 1e6).fee - taxBill(opts.cap, state.cap.payroll).fee) * 100) / 100;
    fee.taxRoom = opts.cap.bands.luxuryTax - state.cap.payroll;
  }
  const picks: FreeAgentPick[] = free.map((fa) => {
    const after = full && weakest ? [...mainRos.filter((p) => p !== weakest), { name: fa.name, v: fa.ros }] : [...mainRos, { name: fa.name, v: fa.ros }];
    const nowGain = opts.gamesLeft > 0 ? (teamValue(after, lineup, (p) => p.v) - nowBefore) / opts.gamesLeft : 0;
    const values = [fa.ros, ...fa.seasons.slice(1)];
    let windowGain = 0;
    for (let s = 0; s < S; s++) windowGain += w[s]! * (teamValue([...state.assets.map((a) => a.values[s] ?? 0), values[s] ?? 0], lineup, (v) => v) - byBefore[s]!);
    windowGain = den > 0 ? windowGain / den : 0;
    const competeValue = fa.seasons[Math.min(k, fa.seasons.length - 1)];
    const routes = routesFor(fa, state, opts, fee);
    return {
      id: fa.id,
      name: fa.name,
      positions: fa.positions,
      ...(fa.nbaTeam ? { nbaTeam: fa.nbaTeam } : {}),
      ...(fa.age !== undefined ? { age: fa.age } : {}),
      ...(fa.tag ? { tag: fa.tag } : {}),
      perGame: Math.round(fa.perGame * 10) / 10,
      ros: Math.round(fa.ros),
      nowGain: Math.round(nowGain * 100) / 100 || 0,
      wouldStart: fa.ros > sixth || mainRos.length < lineup.starters,
      ...(full && weakest ? { replaces: weakest.name } : {}),
      ...(competeValue !== undefined ? { competeValue: Math.round(competeValue) } : {}),
      ...(competeValue !== undefined && opts.starterLine !== undefined ? { aboveLine: competeValue >= opts.starterLine } : {}),
      windowGain: Math.round(windowGain * 100) / 100 || 0,
      routes,
      flags: fa.flags ?? [],
    };
  });
  const openRoute = (p: FreeAgentPick, order: FaRoute[]) => order.find((r) => p.routes.find((x) => x.route === r)?.open !== "no");
  const helpNow = picks
    .filter((p) => p.nowGain > 0)
    .sort((a, b) => b.nowGain - a.nowGain || b.ros - a.ros)
    .slice(0, perList)
    .map((p) => ({ ...p, ...(openRoute(p, ["two-way", "standard"]) ? { best: openRoute(p, ["two-way", "standard"]) } : {}) }));
  const stash = picks
    .filter((p) => p.age !== undefined && p.age <= STASH_MAX_AGE && p.competeValue !== undefined && p.competeValue > 0)
    .sort((a, b) => (b.competeValue ?? 0) - (a.competeValue ?? 0) || b.windowGain - a.windowGain)
    .slice(0, perList)
    .map((p) => ({ ...p, ...(openRoute(p, ["g-league", "two-way", "standard"]) ? { best: openRoute(p, ["g-league", "two-way", "standard"]) } : {}) }));
  const notes: string[] = [];
  if (full) notes.push(`The main roster is full (${state.main.used} of ${state.main.max}): "Help now" counts each add in place of ${weakest?.name ?? "the weakest player"}.`);
  if (!state.cap) notes.push("FODS's cap figures are not read yet: the salary method and the league fee are not shown.");
  if (opts.starterLine === undefined) notes.push(`No ${opts.competeSeason - 1}-${String(opts.competeSeason).slice(2)} starter line yet: the stash list is by projected value alone.`);
  const values = picks.filter((p) => p.competeValue !== undefined).map((p) => ({ name: p.name, ...(p.age !== undefined ? { age: p.age } : {}), competeValue: p.competeValue! }));
  return { helpNow, stash, considered: free.length, values, ...(fee.perMillion !== undefined ? { feePerMillion: fee.perMillion } : {}), ...(fee.taxRoom !== undefined ? { taxRoom: fee.taxRoom } : {}), notes };
}

/** The drafted WordPress post for a free agent (Operations; Kyle edits it, makes the offer or the bid, and posts it). */
export function draftSigningPost(p: FreeAgentPick, myName: string, route: FaRoute): string {
  const head =
    route === "g-league"
      ? `G-League claim: ${myName} bid $1,000 on ${p.name}`
      : route === "two-way"
        ? `Two-way contract: ${myName} sign ${p.name} to a two-way contract ($1.50M year 1, $2.00M year 2, $2.00M cap hold year 3)`
        : `Signing: ${myName} offer ${p.name} a standard contract (method: minimum exception / BAE; years and salary as agreed with his agent)`;
  return [
    head,
    `${p.name}${p.nbaTeam ? ` (${p.nbaTeam})` : ""}${p.age !== undefined ? `, age ${p.age}` : ""}: ${p.perGame.toFixed(1)} fantasy points a game expected${p.competeValue !== undefined ? `, about ${p.competeValue.toLocaleString("en-US")} points projected in 2029-30` : ""}.`,
    route === "standard" ? "Signing method declared as the CBA asks (Pg. 7); the agent sets the figures." : "Eligible as a player with fewer than 82 NBA games who was not drafted in this league (CBA Pg. 4).",
    "",
    "(Draft by the Hawks' front office: check eligibility and the figures, then post on WordPress; for a contract, agree it with his agent first.)",
  ].join("\n");
}
