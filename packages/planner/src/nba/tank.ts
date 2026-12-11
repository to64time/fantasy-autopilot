/**
 * The Hawks' tank tracker (Kyle, Dec 10 2026: "ok lets start with 1", picking "Tank tracker. Shows live standings
 * against the bottom 3, your lottery odds, and which of your moves would win you games. It warns you before a lineup or
 * trade hurts the tank."; docs/TANK-TRACKER.md). The Hawks tank 2026-27 and Kyle wants a bottom-3 finish (Dec 6 2026:
 * the 3 worst records draw 2 balls and pick no lower than 12th, CBA Pg. 10; he values that floor over the 4th-10th
 * odds). In this league the 3 worst are equal: each draws 2 balls with the same floor, so the only line that matters
 * is the one between the 3rd- and the 4th-worst record, and the tracker is built around it.
 *
 * Pure. From the nightly finish odds (`nba-finish-v1`, docs/NBA-FINISH-ODDS.md) and the runs before it:
 * - the line: where the Hawks stand by record against the team to stay below (the 3rd-worst of the other 29), the
 *   cushion in games and in projected wins, and the magic number;
 * - the race: the teams with a real chance at the 3 worst, their strength tonight against a week ago and their results;
 * - what would cost the tank: each G-League player called up (`inputs.stash`), and tonight's trade ideas, each played
 *   out on the same draws as the season without it (`finishReplayer`), so every difference is the move's;
 * - the alerts worth a push: the chance falling, the Hawks leaving the 3 worst by record, the Hawks' own strength rising
 *   (a call-up, a player back, a trade), a rival getting weaker (selling or resting: tanking harder);
 * - a move's tank cost (`tankCost`) for the trade agent, the counter replies, the pickups and the autopilot's guard,
 *   and the day's game (`tankGame`) for the lineup run.
 *
 * Nothing here changes a lineup: Kyle's Dec 6 call ("Keep best lineups on auto") stands, and the tracker only says
 * what a game or a move is worth to the tank.
 */
import type { Ruleset } from "@fa/rules";
import { type FinishOdds, type FinishPlayer, type FinishSnapshot, type FinishTeam, type TradeLotteryView, RELEGATED_FLOOR, chance, finishReplayer, moved, simulateFinish } from "./finish-odds";

export const TANK_KIND = "hawks-tank";
export const TANK_MODEL = "tank-v1";

/** When a move counts as hurting the tank: it costs this much bottom-3 chance, or adds this many expected wins. */
export interface TankGuard {
  /** 0.02 = 2 points of bottom-3 chance. */
  bottomThreeDrop: number;
  winsAdded: number;
}
export const DEFAULT_TANK_GUARD: TankGuard = { bottomThreeDrop: 0.02, winsAdded: 1 };

/** What the nightly build pushes (front-office.json `tank.alerts`). */
export interface TankAlertRules {
  /** A fall in the bottom-3 chance since the last build that is pushed (0.05 = 5 points). */
  drop: number;
  /** Bottom-3 chances pushed when the chance falls through them. */
  floors: number[];
  /** A rise in the Hawks' own strength since the last build that is pushed (0.08 = 8%): a call-up, a player back, a trade. */
  strengthRise: number;
  /** A fall in a rival's strength since the last build that is pushed (0.1 = 10%): selling or resting, tanking harder. */
  rivalStrengthDrop: number;
  /** A rival: another team with at least this bottom-3 chance. */
  rivalMin: number;
}
export const DEFAULT_TANK_ALERTS: TankAlertRules = { drop: 0.05, floors: [0.9, 0.75, 0.5, 0.25], strengthRise: 0.08, rivalStrengthDrop: 0.1, rivalMin: 0.03 };

type TankPoint = Pick<FinishOdds, "expectedWins" | "pBottomThree" | "pFirstPick">;

/** A move's effect on the tank: the Hawks' expected wins, bottom-3 and #1-pick chances before → after. */
export interface TankCost {
  wins: [number, number];
  bottomThree: [number, number];
  firstPick: [number, number];
  /** Over the guard: it costs the bottom-3 chance or adds the wins the guard allows. */
  hurts: boolean;
  /** "Hurts the tank: +1.2 wins, bottom 3 97% → 90%." */
  line: string;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const signedWins = (d: number) => `${d >= 0 ? "+" : "-"}${Math.abs(d).toFixed(1)}`;

/** The words for a cost: hurts (over the guard), helps (fewer wins or a higher chance), or about the same. */
export function tankCostLine(c: Pick<TankCost, "wins" | "bottomThree" | "hurts">): string {
  const dw = c.wins[1] - c.wins[0];
  const b3 = moved(c.bottomThree);
  if (c.hurts) return `Hurts the tank: ${signedWins(dw)} wins, bottom 3 ${b3}.`;
  if (c.bottomThree[1] - c.bottomThree[0] > 0.005 || dw < -0.25) return `Helps the tank: ${signedWins(dw)} wins, bottom 3 ${b3}.`;
  return `Tank: about the same (${signedWins(dw)} wins, bottom 3 ${b3}).`;
}

export function tankCost(before: TankPoint, after: TankPoint, guard: TankGuard = DEFAULT_TANK_GUARD): TankCost {
  const wins: [number, number] = [r3(before.expectedWins), r3(after.expectedWins)];
  const bottomThree: [number, number] = [r3(before.pBottomThree), r3(after.pBottomThree)];
  const firstPick: [number, number] = [r3(before.pFirstPick), r3(after.pFirstPick)];
  const hurts = bottomThree[0] - bottomThree[1] >= guard.bottomThreeDrop - 1e-9 || wins[1] - wins[0] >= guard.winsAdded - 1e-9;
  return { wins, bottomThree, firstPick, hurts, line: tankCostLine({ wins, bottomThree, hurts }) };
}

/** A trade's tank cost from its lottery view (the trade ideas' and the Trades page's `tradeLotteryView`). */
export function tankCostOfView(view: TradeLotteryView | undefined, guard: TankGuard = DEFAULT_TANK_GUARD): TankCost | undefined {
  const me = view?.teams.find((t) => t.me);
  if (!me) return undefined;
  return tankCost({ expectedWins: me.wins[0], pBottomThree: me.bottomThree[0], pFirstPick: me.firstPick[0] }, { expectedWins: me.wins[1], pBottomThree: me.bottomThree[1], pFirstPick: me.firstPick[1] }, guard);
}

/** What the autopilot's tank guard reads from a cost (`@fa/autopilot` Move.tank). */
export function tankGuardFacts(c: TankCost): { winsAdded: number; bottomThreeDrop: number; line: string } {
  return { winsAdded: r3(c.wins[1] - c.wins[0]), bottomThreeDrop: r3(c.bottomThree[0] - c.bottomThree[1]), line: c.line };
}

/**
 * The tank cost of adding players to a team (a call-up, a pickup) on tonight's season: both seasons on the same draws
 * (`finishReplayer`), every other team as tonight. `add` lands on the bench as "reserve", as a traded player does.
 */
export function rosterAddCost(input: { finish: FinishSnapshot; ruleset: Ruleset; add: readonly FinishPlayer[]; guard?: TankGuard; sims?: number; seed?: number }): TankCost | undefined {
  const f = input.finish;
  if (!f.inputs || !input.add.length) return undefined;
  const replay = finishReplayer({ inputs: f.inputs, ruleset: input.ruleset, c: f.c, tau: f.tau, sims: input.sims ?? 2000, ...(input.seed !== undefined ? { seed: input.seed } : {}) });
  const mine = f.inputs.rosters[f.myTeamId] ?? [];
  const after = replay.withRosters({ [f.myTeamId]: [...mine, ...input.add.map((p) => ({ ...p, status: "reserve" }))] });
  const b = replay.before.teams.find((t) => t.teamId === f.myTeamId);
  const a = after.teams.find((t) => t.teamId === f.myTeamId);
  return b && a ? tankCost(b, a, input.guard) : undefined;
}

const pctOf = (o: { wins: number; losses: number }) => (o.wins + o.losses > 0 ? o.wins / (o.wins + o.losses) : 0.5);
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/** Where a team stands from the bottom by record: its rank, or the span its tie covers. */
export function rankFromBottom(teams: ReadonlyArray<{ teamId: string; wins: number; losses: number }>, teamId: string): { from: number; to: number; text: string } | undefined {
  const me = teams.find((t) => t.teamId === teamId);
  if (!me) return undefined;
  const p = pctOf(me);
  const worse = teams.filter((t) => pctOf(t) < p - 1e-9).length;
  const same = teams.filter((t) => Math.abs(pctOf(t) - p) <= 1e-9).length;
  const from = worse + 1;
  const to = worse + same;
  return { from, to, text: from === to ? `${ordinal(from)}-worst` : `tied ${ordinal(from)}-${ordinal(to)} worst` };
}

/** Standings' games back: + when `me` is worse than `other` (for a tanking team, that many games of cushion). */
export function gamesWorse(me: { wins: number; losses: number }, other: { wins: number; losses: number }): number {
  return (other.wins - me.wins + (me.losses - other.losses)) / 2;
}

export interface TankLine {
  rank: { from: number; to: number; text: string };
  /** By record tonight: inside the 3 worst, tied across the line, or outside. */
  status: "in" | "tied" | "out";
  /** The team to stay below: the 3rd-worst record of the other teams (on equal records, the one projected to win fewer). */
  line: { teamId: string; name: string; wins: number; losses: number; expectedWins: number };
  /** Games the Hawks are worse than it (standings' games back): + is cushion, - is how far outside. */
  cushion: number;
  /** The same in projected final wins: its expected wins less the Hawks'. */
  projectedCushion: number;
  /**
   * Hawks losses plus wins by the team(s) at that record still needed to be sure of the 3 worst (the standings' magic
   * number, strict: a tie across the line is split at random, the CBA being silent). 0 = clinched.
   */
  magic: number;
  /** The Hawks' games left. */
  gamesLeft: number;
}

/** The line between the 3rd- and the 4th-worst record, from the Hawks' side. */
export function tankLine(odds: readonly FinishOdds[], myTeamId: string, periodsLeft: number): TankLine | undefined {
  const me = odds.find((o) => o.teamId === myTeamId);
  const rank = rankFromBottom(odds, myTeamId);
  if (!me || !rank) return undefined;
  // Equal records: the one projected to win fewer first (the likelier to stay down there, so the one to watch).
  const others = odds.filter((o) => o.teamId !== myTeamId).sort((a, b) => pctOf(a) - pctOf(b) || a.expectedWins - b.expectedWins || a.name.localeCompare(b.name));
  const third = others[2];
  if (!third) return undefined;
  const cushion = gamesWorse(me, third);
  // One game a period since period 22 (docs/NBA-FINISH-ODDS.md): the Hawks' season is their games played plus the periods left.
  const total = me.wins + me.losses + periodsLeft;
  const magic = Math.max(0, total + 1 - me.losses - third.wins);
  return {
    rank,
    status: cushion > 1e-9 ? "in" : cushion < -1e-9 ? "out" : "tied",
    line: { teamId: third.teamId, name: third.name, wins: third.wins, losses: third.losses, expectedWins: r3(third.expectedWins) },
    cushion,
    projectedCushion: r3(third.expectedWins - me.expectedWins),
    magic,
    gamesLeft: periodsLeft,
  };
}

/** A team in the race for the 3 worst. */
export interface TankRow {
  teamId: string;
  name: string;
  me: boolean;
  wins: number;
  losses: number;
  rank: { from: number; to: number };
  expectedWins: number;
  pBottomThree: number;
  pThreeBalls: number;
  pPlayIn: number;
  /** Tonight's strength against the league's average team over the periods left (1 = average, 0.7 = 30% weaker). */
  strength?: number;
  /** Its change since the run about a week ago, as a share (-0.12 = 12% weaker than then). */
  strengthChange?: number;
  /** Results since that run. */
  recent?: { wins: number; losses: number; since: string };
}

/** Each team's strength: its average μ over the periods left against the league's average team (calendar cancels out). */
export function strengthIndex(mu: Readonly<Record<string, readonly number[]>> | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!mu) return out;
  const avg = Object.fromEntries(Object.entries(mu).map(([id, xs]) => [id, xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0]));
  const vals = Object.values(avg).filter((x) => x > 0);
  const league = vals.length ? vals.reduce((s, x) => s + x, 0) / vals.length : 0;
  if (league <= 0) return out;
  for (const [id, x] of Object.entries(avg)) out.set(id, r3(x / league));
  return out;
}

/** A G-League player called up: what he would add (as he is projected tonight, on the bench of the best lineup each day). */
export interface TankCallUp {
  id: string;
  name: string;
  nbaTeam?: string;
  perGame: number;
  pPlay: number;
  cost: TankCost;
}

/** A trade idea tonight that would cost the tank. */
export interface TankIdea {
  key: string;
  team: string;
  /** "Kuzma for Grant + 2028 2nd". */
  trade: string;
  source: "brainstorm" | "league";
  cost: TankCost;
}

export interface TankTrendPoint {
  date: string;
  wins: number;
  losses: number;
  expectedWins: number;
  pBottomThree: number;
}

export type TankAlertKind = "start" | "drop" | "floor" | "record" | "strength" | "rival";

export interface TankAlert {
  kind: TankAlertKind;
  /** Pushed once: the keys pushed are carried from build to build. */
  key: string;
  title: string;
  body: string;
}

/** One player's line on the Hawks' main roster, kept to tell what moved their strength. */
export interface TankRosterLine {
  id: string;
  name: string;
  status?: string;
  /** perGame × pPlay: what he is worth a game he could play, tonight. */
  worth: number;
}

export interface TankSnapshot {
  date: string;
  generatedAt: string;
  model: string;
  finishModel: string;
  myTeamId: string;
  /** Kyle's target (Dec 6 2026): the 3 worst records. */
  target: "bottom3";
  me: {
    name: string;
    wins: number;
    losses: number;
    expectedWins: number;
    expectedLosses: number;
    pBottomThree: number;
    pThreeBalls: number;
    pPlayIn: number;
    pPlayoffs: number;
    pFirstPick: number;
    /** P(a top-4 pick) and the average pick, over the whole first round. */
    pTop4?: number;
    avgPick?: number;
    /** The first round by tier: in the runs it finished bottom 3, and in those it had 3 balls. */
    ifBottomThree?: { avgPick: number; pTop4: number; worst: number };
    ifThreeBalls?: { avgPick: number; pTop4: number; worst: number };
    strength?: number;
  };
  line?: TankLine;
  race: TankRow[];
  trend: TankTrendPoint[];
  callUps: TankCallUp[];
  ideas: TankIdea[];
  /** How many of tonight's ideas with a lottery effect help, hurt, or leave the tank about the same. */
  ideaCounts?: { helps: number; hurts: number; same: number };
  guard: TankGuard;
  roster: TankRosterLine[];
  alerts: TankAlert[];
  /** Alert keys already pushed (the last 21 days), so a rebuild never pushes the same alert twice. */
  pushed: string[];
  sims: number;
  periodsLeft: number;
  seasonEnds?: string;
  notes: string[];
}

/** One earlier finish run, as the trend and the week-ago columns read it (the worker pulls only these fields). */
export interface TankHistoryPoint {
  date: string;
  odds: ReadonlyArray<Pick<FinishOdds, "teamId" | "wins" | "losses" | "expectedWins" | "pBottomThree">>;
  /** Each team's μ per period left that night (for the strength a week ago), when the run kept it. */
  mu?: Record<string, number[]>;
}

/** An idea with its lottery effect, as the brainstorm and the League tab save it. */
export interface TankIdeaInput {
  key: string;
  team: string;
  give: readonly string[];
  get: readonly string[];
  source: TankIdea["source"];
  lottery?: TradeLotteryView;
}

export interface TankInput {
  finish: FinishSnapshot;
  ruleset: Ruleset;
  now: Date;
  history?: readonly TankHistoryPoint[];
  previous?: Pick<TankSnapshot, "date" | "me" | "line" | "race" | "roster" | "pushed">;
  ideas?: readonly TankIdeaInput[];
  guard?: TankGuard;
  alerts?: TankAlertRules;
  /** Runs per call-up (2,000 by default, on one seed, as the ideas). */
  sims?: number;
  seed?: number;
}

const DAY = 86_400_000;
const dayDiff = (a: string, b: string) => (Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY;
const pts = (x: number) => `${Math.round(100 * x)} points`;

/** The first round's average pick, its top-4 chance and the worst pick with any mass, from a distribution over 30. */
function roundSummary(dist: readonly number[] | undefined): { avgPick: number; pTop4: number; worst: number } | undefined {
  if (!dist?.length) return undefined;
  const mass = dist.reduce((s, x) => s + x, 0);
  if (mass <= 0) return undefined;
  const avgPick = dist.reduce((s, x, i) => s + x * (i + 1), 0) / mass;
  const pTop4 = dist.slice(0, 4).reduce((s, x) => s + x, 0) / mass;
  let worst = 0;
  dist.forEach((x, i) => {
    if (x > 0.0005) worst = i + 1;
  });
  return { avgPick: Math.round(avgPick * 10) / 10, pTop4: r3(pTop4), worst };
}

/** The Hawks' main roster as tonight's forecast reads it (not the G-League unit), each player's worth a game. */
export function tankRoster(players: readonly FinishPlayer[] | undefined): TankRosterLine[] {
  return (players ?? [])
    .filter((p) => p.status !== "minors")
    .map((p) => ({ id: p.id, name: p.name ?? p.id, ...(p.status ? { status: p.status } : {}), worth: Math.round(p.perGame * p.pPlay * 10) / 10 }))
    .sort((a, b) => b.worth - a.worth);
}

/**
 * What changed on the Hawks' main roster since the last build, by what it is worth a game (most first): a player new to
 * it (a call-up, a trade, a pickup), one back from IR, one whose worth rose. Up to `max` lines.
 */
export function rosterChanges(before: readonly TankRosterLine[], after: readonly TankRosterLine[], max = 3): string[] {
  const was = new Map(before.map((p) => [p.id, p]));
  const out: Array<{ d: number; text: string }> = [];
  for (const p of after) {
    const b = was.get(p.id);
    if (!b) {
      if (p.worth > 0.5) out.push({ d: p.worth, text: `${p.name} is on the main roster now (${p.worth.toFixed(1)} a game)` });
      continue;
    }
    const d = p.worth - b.worth;
    if (b.status === "ir" && p.status !== "ir" && d > 0.5) out.push({ d, text: `${p.name} is off IR (${p.worth.toFixed(1)} a game)` });
    else if (d >= 2) out.push({ d, text: `${p.name} is worth more tonight (${b.worth.toFixed(1)} → ${p.worth.toFixed(1)} a game)` });
  }
  const now = new Set(after.map((p) => p.id));
  for (const b of before) if (!now.has(b.id) && b.worth > 0.5) out.push({ d: -b.worth, text: `${b.name} left the main roster (${b.worth.toFixed(1)} a game)` });
  return out
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d))
    .slice(0, max)
    .map((x) => x.text);
}

/** Tonight's tank tracker. Pure but for the call-ups' replays (seeded). */
export function buildTank(input: TankInput): TankSnapshot {
  const f = input.finish;
  const guard = input.guard ?? DEFAULT_TANK_GUARD;
  const rules = input.alerts ?? DEFAULT_TANK_ALERTS;
  const notes: string[] = [];
  const meOdds = f.odds.find((o) => o.teamId === f.myTeamId);
  if (!meOdds) throw new Error(`tank: the finish odds of ${f.date} have no row for ${f.myTeamId}`);
  const strength = strengthIndex(f.inputs?.mu);
  // The run closest to a week back (6 to 9 days), for the strength and the results since.
  const history = [...(input.history ?? [])].filter((h) => h.date < f.date).sort((a, b) => a.date.localeCompare(b.date));
  const weekAgo = [...history].reverse().find((h) => dayDiff(f.date, h.date) >= 6 && dayDiff(f.date, h.date) <= 9);
  const strengthThen = strengthIndex(weekAgo?.mu);
  const thenOdds = new Map((weekAgo?.odds ?? []).map((o) => [o.teamId, o]));

  const sorted = [...f.odds].sort((a, b) => a.expectedWins - b.expectedWins || a.name.localeCompare(b.name));
  const inRace = sorted.filter((o, i) => o.teamId === f.myTeamId || o.pBottomThree >= 0.005 || i < 6).slice(0, 10);
  if (!inRace.some((o) => o.teamId === f.myTeamId)) inRace.push(meOdds);
  const race: TankRow[] = inRace.map((o) => {
    const rank = rankFromBottom(f.odds, o.teamId)!;
    const s = strength.get(o.teamId);
    const s0 = strengthThen.get(o.teamId);
    const t = thenOdds.get(o.teamId);
    return {
      teamId: o.teamId,
      name: o.name,
      me: o.teamId === f.myTeamId,
      wins: o.wins,
      losses: o.losses,
      rank: { from: rank.from, to: rank.to },
      expectedWins: r3(o.expectedWins),
      pBottomThree: r3(o.pBottomThree),
      pThreeBalls: r3(o.pThreeBalls),
      pPlayIn: r3(o.pPlayIn),
      ...(s !== undefined ? { strength: s } : {}),
      ...(s !== undefined && s0 ? { strengthChange: r3(s / s0 - 1) } : {}),
      ...(t && weekAgo && o.wins + o.losses >= t.wins + t.losses ? { recent: { wins: o.wins - t.wins, losses: o.losses - t.losses, since: weekAgo.date } } : {}),
    };
  });

  const line = tankLine(f.odds, f.myTeamId, f.periodsLeft);
  const trend: TankTrendPoint[] = [];
  const byDate = new Map<string, TankHistoryPoint>();
  for (const h of history) byDate.set(h.date, h);
  for (const h of byDate.values()) {
    const o = h.odds.find((x) => x.teamId === f.myTeamId);
    if (o) trend.push({ date: h.date, wins: o.wins, losses: o.losses, expectedWins: r3(o.expectedWins), pBottomThree: r3(o.pBottomThree) });
  }
  trend.push({ date: f.date, wins: meOdds.wins, losses: meOdds.losses, expectedWins: r3(meOdds.expectedWins), pBottomThree: r3(meOdds.pBottomThree) });
  trend.sort((a, b) => a.date.localeCompare(b.date));

  // The call-ups: each G-League player with a projection, alone, against the season without him (same draws).
  const callUps: TankCallUp[] = [];
  const stash = (f.inputs?.stash?.[f.myTeamId] ?? []).filter((p) => p.perGame > 0 && p.pPlay > 0 && p.nbaTeam);
  if (stash.length && f.inputs) {
    const replay = finishReplayer({ inputs: f.inputs, ruleset: input.ruleset, c: f.c, tau: f.tau, sims: input.sims ?? 2000, ...(input.seed !== undefined ? { seed: input.seed } : {}) });
    const before = replay.before.teams.find((t) => t.teamId === f.myTeamId)!;
    const mine = f.inputs.rosters[f.myTeamId] ?? [];
    for (const p of stash) {
      const after = replay.withRosters({ [f.myTeamId]: [...mine, { ...p, status: "reserve" }] }).teams.find((t) => t.teamId === f.myTeamId)!;
      callUps.push({ id: p.id, name: p.name ?? p.id, ...(p.nbaTeam ? { nbaTeam: p.nbaTeam } : {}), perGame: p.perGame, pPlay: p.pPlay, cost: tankCost(before, after, guard) });
    }
    callUps.sort((a, b) => a.cost.bottomThree[1] - b.cost.bottomThree[1] || b.cost.wins[1] - a.cost.wins[1]);
  } else if (!f.inputs?.stash) notes.push("No G-League projections in tonight's finish odds: the call-up costs start with the next sweep.");

  // Tonight's ideas with a lottery effect: the ones that would cost the tank, worst first.
  const ideas: TankIdea[] = [];
  const counts = { helps: 0, hurts: 0, same: 0 };
  const seen = new Set<string>();
  for (const i of input.ideas ?? []) {
    const cost = tankCostOfView(i.lottery, guard);
    if (!cost) continue;
    const sig = `${i.team}|${[...i.give].sort().join(",")}|${[...i.get].sort().join(",")}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    if (cost.hurts) counts.hurts += 1;
    else if (cost.line.startsWith("Helps")) counts.helps += 1;
    else counts.same += 1;
    if (cost.hurts) ideas.push({ key: i.key, team: i.team, trade: `${i.give.join(" + ") || "nothing"} for ${i.get.join(" + ") || "nothing"}`, source: i.source, cost });
  }
  ideas.sort((a, b) => b.cost.bottomThree[0] - b.cost.bottomThree[1] - (a.cost.bottomThree[0] - a.cost.bottomThree[1]) || b.cost.wins[1] - b.cost.wins[0] - (a.cost.wins[1] - a.cost.wins[0]));

  const roster = tankRoster(f.inputs?.rosters[f.myTeamId]);
  const whole = roundSummary(meOdds.firstDist);
  const ifB3 = roundSummary(meOdds.firstDistIfBottomThree);
  const if3 = roundSummary(meOdds.firstDistIfThreeBalls);
  const me: TankSnapshot["me"] = {
    name: meOdds.name,
    wins: meOdds.wins,
    losses: meOdds.losses,
    expectedWins: r3(meOdds.expectedWins),
    expectedLosses: r3(meOdds.expectedLosses),
    pBottomThree: r3(meOdds.pBottomThree),
    pThreeBalls: r3(meOdds.pThreeBalls),
    pPlayIn: r3(meOdds.pPlayIn),
    pPlayoffs: r3(meOdds.pPlayoffs),
    pFirstPick: r3(meOdds.pFirstPick),
    ...(whole ? { pTop4: whole.pTop4, avgPick: whole.avgPick } : {}),
    ...(ifB3 && meOdds.pBottomThree > 0 ? { ifBottomThree: ifB3 } : {}),
    ...(if3 && meOdds.pThreeBalls > 0 ? { ifThreeBalls: if3 } : {}),
    ...(strength.get(f.myTeamId) !== undefined ? { strength: strength.get(f.myTeamId)! } : {}),
  };

  const snap: TankSnapshot = {
    date: f.date,
    generatedAt: input.now.toISOString(),
    model: TANK_MODEL,
    finishModel: f.model,
    myTeamId: f.myTeamId,
    target: "bottom3",
    me,
    ...(line ? { line } : {}),
    race,
    trend: trend.slice(-60),
    callUps,
    ideas: ideas.slice(0, 5),
    ...(input.ideas?.length ? { ideaCounts: counts } : {}),
    guard,
    roster,
    alerts: [],
    pushed: (input.previous?.pushed ?? []).filter((k) => {
      const d = /(\d{4}-\d{2}-\d{2})$/.exec(k)?.[1];
      return !d || dayDiff(f.date, d) <= 21;
    }),
    sims: input.sims ?? 2000,
    periodsLeft: f.periodsLeft,
    ...(f.seasonEnds ? { seasonEnds: f.seasonEnds } : {}),
    notes,
  };
  snap.alerts = tankAlerts(snap, input.previous, rules).filter((a) => !snap.pushed.includes(a.key));
  return snap;
}

/** "Bottom 3 97% · 13-33, tied 3rd-5th worst · 2.6 games of projected cushion over Oklahoma City". */
export function tankSummary(s: Pick<TankSnapshot, "me" | "line">): string {
  const parts = [`bottom 3 ${chance(s.me.pBottomThree)}`, `${s.me.wins}-${s.me.losses}${s.line ? `, ${s.line.rank.text}` : ""}`];
  if (s.line) parts.push(`${cushionText(s.line.projectedCushion, "projected wins")} against ${s.line.line.name}`);
  return parts.join(" · ");
}

/** "6.1 projected wins of cushion" / "1.5 projected wins short". */
export function cushionText(x: number, unit: "games" | "projected wins"): string {
  const n = Math.abs(x);
  const v = n % 1 ? n.toFixed(1) : String(n);
  if (n < 0.05) return `level (0 ${unit})`;
  return x > 0 ? `${v} ${unit} of cushion` : `${v} ${unit} short`;
}

/**
 * What tonight's build pushes, compared with the last build: the first build says the tracker is on; then the chance
 * falling (by `drop`, or through a floor), the Hawks out of the 3 worst by record, their own strength rising (with the
 * roster's changes), a rival getting weaker. Each alert's key ends with the date, so it goes once.
 */
export function tankAlerts(now: TankSnapshot, prev: TankInput["previous"], rules: TankAlertRules = DEFAULT_TANK_ALERTS): TankAlert[] {
  const out: TankAlert[] = [];
  const d = now.date;
  const head = `${now.me.wins}-${now.me.losses}, bottom 3 ${chance(now.me.pBottomThree)}`;
  const lineText = now.line ? `By record: ${now.line.rank.text}; ${cushionText(now.line.cushion, "games")} against ${now.line.line.name} (${now.line.line.wins}-${now.line.line.losses}), ${cushionText(now.line.projectedCushion, "projected wins")}.` : "";
  if (!prev) {
    out.push({ kind: "start", key: `start:${d}`, title: `Tank tracker on: bottom 3 ${chance(now.me.pBottomThree)}`, body: [`Hawks ${head}; about ${Math.round(now.me.expectedWins)}-${Math.round(now.me.expectedLosses)} at the end.`, lineText, now.callUps.length ? `Call-ups: ${now.callUps.slice(0, 3).map((c) => `${c.name} ${c.cost.line.replace(/\.$/, "")}`).join("; ")}.` : "", "The Tank tab has the race, the trend and what each move would cost. Pushes from here only when something moves the tank."].filter(Boolean).join("\n") });
    return out;
  }
  const was = prev.me.pBottomThree;
  const is = now.me.pBottomThree;
  const why: string[] = [];
  const myRow = now.race.find((r) => r.me);
  const myPrev = prev.race.find((r) => r.teamId === now.myTeamId);
  const rise = myRow?.strength && myPrev?.strength ? myRow.strength / myPrev.strength - 1 : 0;
  const changes = rosterChanges(prev.roster ?? [], now.roster);
  if (rise >= 0.02 && changes.length) why.push(`Your strength rose ${Math.round(100 * rise)}%: ${changes.join("; ")}.`);
  for (const r of now.race) {
    if (r.me) continue;
    const p = prev.race.find((x) => x.teamId === r.teamId);
    if (!p) continue;
    const won = r.wins - p.wins;
    if (r.strength && p.strength && r.strength / p.strength - 1 <= -0.05 && r.pBottomThree >= rules.rivalMin) why.push(`${r.name} got weaker (${Math.round(100 * (1 - r.strength / p.strength))}%).`);
    else if (won > 0 && r.pBottomThree >= rules.rivalMin) why.push(`${r.name} won.`);
  }
  if (myPrev && now.me.wins > prev.me.wins) why.push(`You won ${now.me.wins - prev.me.wins === 1 ? "a game" : `${now.me.wins - prev.me.wins} games`}.`);
  if (was - is >= rules.drop - 1e-9) out.push({ kind: "drop", key: `drop:${d}`, title: `Tank alert: bottom 3 ${chance(was)} → ${chance(is)}`, body: [`Hawks ${head} (down ${pts(was - is)} since ${prev.date}).`, ...why, lineText].filter(Boolean).join("\n") });
  else {
    const floor = [...rules.floors].sort((a, b) => b - a).find((x) => was >= x && is < x);
    if (floor !== undefined) out.push({ kind: "floor", key: `floor:${floor}:${d}`, title: `Tank alert: bottom 3 under ${Math.round(100 * floor)}% (${chance(is)})`, body: [`Hawks ${head} (was ${chance(was)} on ${prev.date}).`, ...why, lineText].filter(Boolean).join("\n") });
  }
  if (prev.line && prev.line.status !== "out" && now.line?.status === "out") out.push({ kind: "record", key: `record:${d}`, title: `Tank alert: out of the 3 worst by record`, body: [`Hawks ${now.me.wins}-${now.me.losses}, ${now.line.rank.text}; ${now.line.line.name} is ${now.line.line.wins}-${now.line.line.losses}.`, `Projected: ${cushionText(now.line.projectedCushion, "projected wins")}; bottom 3 ${chance(is)}.`].join("\n") });
  if (rise >= rules.strengthRise - 1e-9) out.push({ kind: "strength", key: `strength:${d}`, title: `Tank alert: your strength rose ${Math.round(100 * rise)}%`, body: [changes.length ? `${changes.join("; ")}.` : "No single player explains it (the projections moved).", `Bottom 3 ${chance(was)} → ${chance(is)}; about ${now.me.expectedWins.toFixed(1)} wins at the end.`].join("\n") });
  for (const r of now.race) {
    if (r.me || r.pBottomThree < rules.rivalMin) continue;
    const p = prev.race.find((x) => x.teamId === r.teamId);
    if (!r.strength || !p?.strength) continue;
    const fall = 1 - r.strength / p.strength;
    if (fall >= rules.rivalStrengthDrop - 1e-9) out.push({ kind: "rival", key: `rival:${r.teamId}:${d}`, title: `Tank alert: ${r.name} got ${Math.round(100 * fall)}% weaker`, body: [`${r.name} (${r.wins}-${r.losses}, bottom 3 ${chance(r.pBottomThree)}) lost strength since ${prev.date}: selling or resting, they are tanking harder.`, `Your bottom 3: ${moved([was, is])}.`].join("\n") });
  }
  return out;
}

/** The night's alerts as one push: the first alert's title, every body under it. */
export function tankPush(alerts: readonly TankAlert[]): { title: string; body: string } | undefined {
  if (!alerts.length) return undefined;
  const order: TankAlertKind[] = ["record", "drop", "floor", "strength", "rival", "start"];
  const sorted = [...alerts].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return { title: sorted[0]!.title, body: sorted.map((a, i) => (i === 0 ? a.body : `${a.title.replace(/^Tank alert: /, "")}\n${a.body}`)).join("\n\n") };
}

/** The day's game for the tank: the Hawks' finish if they win it and if they lose it (the lineup run's line). */
export interface TankGame {
  date: string;
  period?: number;
  opponentId: string;
  opponent: string;
  /** A rival for the 3 worst: its bottom-3 chance is at least the rival line. */
  rival: boolean;
  /** The opponent's bottom-3 chance tonight. */
  opponentBottomThree: number;
  /** The lineup run's win chance (its matchup read), when given; else the simulation's. */
  pWin: number;
  ifWin: { pBottomThree: number; expectedWins: number; opponentBottomThree: number };
  ifLoss: { pBottomThree: number; expectedWins: number; opponentBottomThree: number };
  /** Points of bottom-3 chance a win costs (loss's chance less win's). */
  swing: number;
  line: string;
  sims: number;
}

/**
 * The day's game split on its result, on tonight's finish inputs (the stored μ: the run's own season), `sims` runs
 * seeded. Undefined when the inputs or the period are missing, or the opponent is not in the season.
 */
export function tankGame(input: { finish: FinishSnapshot; date: string; opponentId: string; opponentName: string; period?: number; pWin?: number; rivalMin?: number; sims?: number; seed?: number }): TankGame | undefined {
  const f = input.finish;
  const inputs = f.inputs;
  if (!inputs || input.opponentId === f.myTeamId) return undefined;
  let at = input.period !== undefined ? inputs.periods.findIndex((p) => p.period === input.period) : -1;
  if (at < 0) at = inputs.periods.findIndex((p) => p.dates.includes(input.date));
  if (at < 0) return undefined;
  const teams: FinishTeam[] = inputs.standings.map((s) => ({ ...s, mu: inputs.mu[s.teamId] ?? inputs.periods.map(() => 0) }));
  if (!teams.some((t) => t.teamId === input.opponentId)) return undefined;
  const sims = input.sims ?? 4000;
  const r = simulateFinish({ teams, c: f.c, tau: f.tau, sims, seed: input.seed ?? 20261210, watch: { teamId: f.myTeamId, opponentId: input.opponentId, period: at } });
  const w = r.watch;
  if (!w || !w.ifWin.runs || !w.ifLoss.runs) return undefined;
  const opp = f.odds.find((o) => o.teamId === input.opponentId);
  const rival = (opp?.pBottomThree ?? 0) >= (input.rivalMin ?? DEFAULT_TANK_ALERTS.rivalMin);
  const swing = r3(w.ifLoss.pBottomThree - w.ifWin.pBottomThree);
  const pWin = input.pWin ?? w.pWin;
  const g: TankGame = {
    date: input.date,
    ...(input.period !== undefined ? { period: input.period } : {}),
    opponentId: input.opponentId,
    opponent: input.opponentName,
    rival,
    opponentBottomThree: r3(opp?.pBottomThree ?? 0),
    pWin: r3(pWin),
    ifWin: { pBottomThree: r3(w.ifWin.pBottomThree), expectedWins: r3(w.ifWin.expectedWins), opponentBottomThree: r3(w.ifWin.opponentBottomThree) },
    ifLoss: { pBottomThree: r3(w.ifLoss.pBottomThree), expectedWins: r3(w.ifLoss.expectedWins), opponentBottomThree: r3(w.ifLoss.opponentBottomThree) },
    swing,
    line: "",
    sims,
  };
  g.line = tankGameLine(g);
  return g;
}

/** "Tank game vs Cleveland (a rival: bottom 3 92%): a loss keeps your bottom 3 at 98%, a win 95%; P(win) 31%." */
export function tankGameLine(g: Pick<TankGame, "opponent" | "rival" | "opponentBottomThree" | "pWin" | "ifWin" | "ifLoss" | "swing">): string {
  const tag = g.rival ? `Tank game vs ${g.opponent} (a rival for the 3 worst: bottom 3 ${chance(g.opponentBottomThree)})` : `Tank: vs ${g.opponent}`;
  if (Math.abs(g.swing) < 0.005) return `${tag}: the result barely moves your bottom 3 (${chance(g.ifLoss.pBottomThree)}); P(win) ${chance(g.pWin)}.`;
  return `${tag}: a loss puts your bottom 3 at ${chance(g.ifLoss.pBottomThree)}, a win at ${chance(g.ifWin.pBottomThree)}${g.rival ? ` (theirs ${chance(g.ifWin.opponentBottomThree)} if you win, ${chance(g.ifLoss.opponentBottomThree)} if you lose)` : ""}; P(win) ${chance(g.pWin)}.`;
}

/** Whether the day's game is worth a line in the lineup push: a rival, or a swing of at least a point. */
export function tankGameMatters(g: Pick<TankGame, "rival" | "swing">): boolean {
  return g.rival || g.swing >= 0.01;
}

/** The pick floor of the 3 worst (CBA Pg. 10). */
export const TANK_FLOOR = RELEGATED_FLOOR;

/** The page's and the report's short lines about the call-ups: who would cost the tank most. */
export function callUpLines(callUps: readonly TankCallUp[], max = 3): string[] {
  return callUps.slice(0, max).map((c) => `${c.name}${c.nbaTeam ? ` (${c.nbaTeam})` : ""}: ${c.cost.line}`);
}

/** front-office.json `tank` (Kyle, Dec 10 2026): the target and the push thresholds. */
export interface TankConfig {
  target: "bottom3";
  alerts: TankAlertRules;
}

/** `tank` from front-office.json: the defaults for what it leaves out; a value out of range fails loudly. */
export function parseTankConfig(raw: unknown): TankConfig {
  const o = (raw ?? {}) as { target?: unknown; alerts?: Partial<Record<keyof TankAlertRules, unknown>> };
  if (o.target !== undefined && o.target !== "bottom3") throw new Error(`leagues/hawks/front-office.json tank.target: "bottom3" (Kyle's target, Dec 6 2026), not ${JSON.stringify(o.target)}`);
  const alerts: TankAlertRules = { ...DEFAULT_TANK_ALERTS };
  const share = (k: Exclude<keyof TankAlertRules, "floors">) => {
    const v = o.alerts?.[k];
    if (v === undefined) return;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) throw new Error(`leagues/hawks/front-office.json tank.alerts.${k}: a share from 0 to 1, not ${JSON.stringify(v)}`);
    alerts[k] = v;
  };
  for (const k of ["drop", "strengthRise", "rivalStrengthDrop", "rivalMin"] as const) share(k);
  const floors = o.alerts?.floors;
  if (floors !== undefined) {
    if (!Array.isArray(floors) || floors.some((x) => typeof x !== "number" || !(x > 0 && x < 1))) throw new Error("leagues/hawks/front-office.json tank.alerts.floors: a list of chances between 0 and 1");
    alerts.floors = [...(floors as number[])].sort((a, b) => b - a);
  }
  return { target: "bottom3", alerts };
}
