/**
 * Playoff odds: simulate the rest of the regular season from the league schedule, the standings so
 * far and every team's rest-of-season forecasts. Each team-week is Normal(mean, sd) from its best
 * lineup's forecasts (a mixture over "plays / does not play" per starter, summed); seasons are drawn
 * with a fixed seed so the same inputs give the same odds. Seeding: wins, then points for (the
 * ruleset does not state Yahoo's tiebreaker; this is the default and is noted). The bracket is then
 * played out in the playoff weeks (single elimination, reseeded each round, the top seeds sitting out
 * round 1 when the field is not a power of two: the usual Yahoo format, an assumption noted in the
 * output), so every team gets P(playing) per playoff week and P(champion). Those per-week chances
 * are the weights the rest-of-season values put on the playoff weeks (`playoffWeights`).
 */
import { optimizeLineup } from "@fa/decisions";
import { seededRandom, seedFromString } from "@fa/models";
import type { PlanInput } from "./index";
import { makeForecaster } from "./index";

export interface StandingRow {
  wins: number;
  losses: number;
  ties: number;
  pointsFor?: number;
}

export interface PlayoffInput {
  /** week -> matchups [[a, b], ...] for the regular season (leagues.json). */
  schedule: Record<string, Array<[number, number]>>;
  /** Records before the current week; a team not listed starts 0-0-0. */
  standings?: Record<string, StandingRow>;
  draws?: number;
  /** Last regular-season week (default: the week before the playoffs, or 14). */
  throughWeek?: number;
  /**
   * In a playoff week: the teams still alive in the bracket (from the league's playoff page, when an import reads it).
   * The bracket then starts at this week's round with only them, seeded by the final standings. Absent = unknown: every
   * seeded team's chances are conditional on being alive this week (audit BUG-031).
   */
  alive?: readonly number[];
}

export interface TeamOdds {
  team: number;
  playoff: number;
  /** Probability of each seed, index 0 = first seed. */
  seeds: number[];
  expectedWins: number;
  /** Mean projected score per remaining week. */
  weeklyMean: number;
  record: StandingRow;
  /**
   * P(has a game) in each playoff week still ahead (`PlayoffOdds.playoffWeeks`), index 0 = the first of them; empty when
   * the ruleset has no playoff weeks. In a playoff week without `PlayoffInput.alive` these are conditional on the team
   * being alive this week (this week's entry is then 1 for a team that can be), and `champion` too.
   */
  playing: number[];
  champion: number;
}

export interface PlayoffOdds {
  weeks: number[];
  spots: number;
  draws: number;
  teams: TeamOdds[];
  /**
   * The playoff weeks still ahead (from the ruleset): every playoff week during the regular season, and from a playoff
   * week on only that week and the later ones (audit BUG-031: the rounds already played are behind us).
   */
  playoffWeeks: number[];
  mine: { team: number; playoff: number; ifWinThisWeek?: number; ifLoseThisWeek?: number; expectedWins: number; playing: number[]; champion: number };
  /**
   * True in a playoff week after round 1 when nothing says who is still alive (`PlayoffInput.alive` absent): `playing`
   * and `champion` are then conditional on being alive, and the plan buys nothing for the later weeks (audit BUG-087).
   */
  aliveUnknown?: boolean;
  notes: string[];
}

/**
 * Week -> weight for the rest-of-season values: 1 for every remaining regular-season week, and for
 * each playoff week my chance of having a game in it. A trade or a pickup is then worth what it adds
 * in the weeks I will actually play.
 */
export function playoffWeights(o: PlayoffOdds): Record<number, number> {
  return weightsFrom(o, o.mine.playing);
}

/**
 * The same weights for any team, from its own chance of a game in each playoff week (audit BUG-032: the other side of
 * a trade is valued in the weeks it will play, not in mine); undefined for a team the odds do not cover.
 */
export function teamPlayoffWeights(o: PlayoffOdds, team: number): Record<number, number> | undefined {
  const t = o.teams.find((x) => x.team === team);
  return t ? weightsFrom(o, t.playing) : undefined;
}

function weightsFrom(o: PlayoffOdds, playing: readonly number[]): Record<number, number> {
  const out: Record<number, number> = {};
  for (const w of o.weeks) out[w] = 1;
  o.playoffWeeks.forEach((w, i) => { out[w] = playing[i] ?? 0; });
  return out;
}

/** The last week the weights cover: the final playoff week, or the last regular-season week without playoffs. */
export function playoffHorizon(o: PlayoffOdds): number {
  return o.playoffWeeks.length ? Math.max(...o.playoffWeeks) : o.weeks[o.weeks.length - 1]!;
}

export function playoffOdds(input: PlanInput, p: PlayoffInput): PlayoffOdds {
  const fc = makeForecaster(input);
  const { ruleset, period } = input;
  const first = period.week!;
  const playoffStart = ruleset.playoffs?.weeks.length ? Math.min(...ruleset.playoffs.weeks) : 15;
  const last = p.throughWeek ?? playoffStart - 1;
  const spots = ruleset.playoffs?.teams ?? 6;
  const draws = p.draws ?? 5000;
  const notes: string[] = [...fc.notes];
  const weeks: number[] = [];
  for (let w = first; w <= last; w++) weeks.push(w);
  // Every playoff week of the bracket, and the ones still ahead: from a playoff week on, the rounds before it are played
  // (audit BUG-031). During the regular season the two are the same list, so weeks 1-14 are unchanged.
  const bracketWeeks = (ruleset.playoffs?.weeks ?? []).filter((w) => w > last).sort((a, b) => a - b);
  const playoffWeeks = bracketWeeks.filter((w) => w >= first);
  // The round this week is (0 = the first playoff week, or the regular season); later rounds are counted from it.
  const round0 = bracketWeeks.length - playoffWeeks.length;
  const inBracket = round0 > 0 && playoffWeeks.length > 0;
  const aliveGiven = inBracket && p.alive !== undefined;
  // Without the live bracket, each team's playoff chances are conditional on being alive in this week's round.
  const conditional = inBracket && !aliveGiven;
  const allWeeks = [...weeks, ...bracketWeeks];

  const teams = [...new Set(Object.values(p.schedule).flat().flat())].sort((a, b) => a - b);
  const rosterOf = (t: number) => input.rosters.get(t) ?? [];
  // Per team per week: the best lineup's total as a Normal(mean, sd).
  const dist = new Map<string, { mean: number; sd: number }>();
  const means: number[] = [];
  for (const t of teams) {
    const roster = rosterOf(t);
    for (const w of allWeeks) {
      if (!roster.length) continue;
      const fcs = roster.map((pl) => fc.forecastFor(pl, w));
      const valued = roster.map((pl, i) => ({ id: pl.id, positions: pl.positions, status: pl.status, value: fcs[i]!.expected }));
      const opt = optimizeLineup(ruleset, valued);
      let mean = 0, variance = 0;
      for (const a of opt.starters) {
        const f = fcs[roster.findIndex((pl) => pl.id === a.playerId)]!;
        const e = f.meanIfPlays * f.pPlay;
        mean += e;
        variance += f.pPlay * (f.sdIfPlays ** 2 + f.meanIfPlays ** 2) - e ** 2;
      }
      dist.set(`${t}|${w}`, { mean, sd: Math.sqrt(Math.max(variance, 0)) });
      means.push(mean);
    }
  }
  const leagueMean = means.length ? means.reduce((a, b) => a + b, 0) / means.length : 100;
  const leagueSd = 18;
  const missing = teams.filter((t) => !rosterOf(t).length);
  if (missing.length) notes.push(`No imported roster for team(s) ${missing.join(", ")}: scored as a league-average team (${leagueMean.toFixed(1)} ± ${leagueSd}).`);
  const gameDist = (t: number, w: number) => dist.get(`${t}|${w}`) ?? { mean: leagueMean, sd: leagueSd };

  const base = new Map<number, StandingRow>(teams.map((t) => [t, { wins: 0, losses: 0, ties: 0, pointsFor: 0, ...(p.standings?.[String(t)] ?? {}) }]));
  // The weeks already played: each team's record should cover exactly these (the regular season's, in a playoff week).
  const played = Math.max(0, Math.min(first - 1, last));
  if (!p.standings || !Object.keys(p.standings).length) {
    notes.push(played > 0
      ? `No records read from the league's team pages: every team starts 0-0-0, so the ${played} week(s) already played count for nothing in these odds.`
      : "No standings yet: every team starts 0-0-0.");
  } else {
    const unread = teams.filter((t) => !p.standings![String(t)]);
    if (unread.length) notes.push(`No record read for team(s) ${unread.join(", ")}: they start 0-0-0.`);
    const off = teams.filter((t) => {
      const r = p.standings![String(t)];
      return r !== undefined && r.wins + r.losses + r.ties !== played;
    });
    if (off.length) notes.push(`The records of team(s) ${off.join(", ")} do not cover the ${played} week(s) played (a roster read from before a week's games were final?): the odds use them as read.`);
  }
  const rand = seededRandom(seedFromString(`${input.leagueId}|playoffs|${first}|${input.fit.version}`));
  const normal = () => {
    let u = 0, v = 0;
    while (u === 0) u = rand();
    while (v === 0) v = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const idx = new Map(teams.map((t, i) => [t, i]));
  const madeIt = new Float64Array(teams.length);
  const seedCount = teams.map(() => new Float64Array(spots));
  const winsSum = new Float64Array(teams.length);
  const playing = teams.map(() => new Float64Array(playoffWeeks.length));
  const champion = new Float64Array(teams.length);
  // Draws in which each team is alive at this week's round (the conditioning, in a playoff week without `alive`).
  const aliveAt = new Float64Array(teams.length);
  const aliveSet = new Set(p.alive ?? []);
  const bracket = spots > 1 ? 2 ** Math.ceil(Math.log2(spots)) : 0;
  const byes = bracket - spots;
  // Conditional odds for my team on this week's result.
  let mineWinN = 0, mineWinMade = 0, mineLoseN = 0, mineLoseMade = 0;
  const me = idx.get(input.myTeam);
  for (let d = 0; d < draws; d++) {
    const wins = teams.map((t) => base.get(t)!.wins + 0.5 * base.get(t)!.ties);
    const pf = teams.map((t) => base.get(t)!.pointsFor ?? 0);
    let wonThisWeek: boolean | undefined;
    for (const w of weeks) {
      for (const [a, b] of p.schedule[String(w)] ?? []) {
        const da = gameDist(a, w), db = gameDist(b, w);
        const sa = da.mean + da.sd * normal(), sb = db.mean + db.sd * normal();
        const ia = idx.get(a)!, ib = idx.get(b)!;
        pf[ia]! += sa;
        pf[ib]! += sb;
        if (sa > sb) wins[ia]! += 1;
        else if (sb > sa) wins[ib]! += 1;
        else {
          wins[ia]! += 0.5;
          wins[ib]! += 0.5;
        }
        if (w === first && me !== undefined && (ia === me || ib === me)) wonThisWeek = ia === me ? sa > sb : sb > sa;
      }
    }
    const order = teams.map((_, i) => i).sort((x, y) => wins[y]! - wins[x]! || pf[y]! - pf[x]!);
    for (let s = 0; s < spots && s < order.length; s++) {
      madeIt[order[s]!]! += 1;
      seedCount[order[s]!]![s]! += 1;
    }
    for (let i = 0; i < teams.length; i++) winsSum[i]! += wins[i]!;
    // The bracket: reseeded single elimination; the top `byes` seeds skip round 1. In a playoff week it starts at this
    // week's round with the teams alive when the inputs say who they are; otherwise the earlier rounds are drawn from the
    // known seeds and each team's later chances are read given it is alive this week (audit BUG-031).
    if (playoffWeeks.length && spots > 1) {
      const seeds = order.slice(0, spots);
      const seedOf = new Map(seeds.map((t, i) => [t, i]));
      let alive = aliveGiven ? seeds.filter((t) => aliveSet.has(teams[t]!)) : seeds;
      for (let r = aliveGiven ? round0 : 0; r < bracketWeeks.length && alive.length > 1; r++) {
        if (conditional && r === round0) for (const t of alive) aliveAt[t]! += 1;
        const w = bracketWeeks[r]!;
        const resting = r === 0 ? alive.slice(0, byes) : [];
        const field = r === 0 ? alive.slice(byes) : alive;
        const winners = [...resting];
        for (let i = 0; i < Math.floor(field.length / 2); i++) {
          const a = field[i]!, b = field[field.length - 1 - i]!;
          if (r >= round0) {
            playing[a]![r - round0]! += 1;
            playing[b]![r - round0]! += 1;
          }
          const da = gameDist(teams[a]!, w), db = gameDist(teams[b]!, w);
          const sa = da.mean + da.sd * normal(), sb = db.mean + db.sd * normal();
          winners.push(sa >= sb ? a : b);
        }
        if (field.length % 2) winners.push(field[Math.floor(field.length / 2)]!);
        alive = winners.sort((x, y) => seedOf.get(x)! - seedOf.get(y)!);
      }
      if (alive.length === 1) champion[alive[0]!]! += 1;
    }
    if (me !== undefined && wonThisWeek !== undefined) {
      const made = order.indexOf(me) < spots;
      if (wonThisWeek) {
        mineWinN++;
        if (made) mineWinMade++;
      } else {
        mineLoseN++;
        if (made) mineLoseMade++;
      }
    }
  }
  // Conditional on being alive this week: per team, over the draws where it is (0 for a team that never is).
  const per = (i: number, c: number) => (conditional ? (aliveAt[i]! > 0 ? c / aliveAt[i]! : 0) : c / draws);
  const out: TeamOdds[] = teams.map((t, i) => ({
    team: t,
    playoff: madeIt[i]! / draws,
    seeds: [...seedCount[i]!].map((c) => c / draws),
    expectedWins: winsSum[i]! / draws,
    weeklyMean: weeks.length ? weeks.reduce((a, w) => a + gameDist(t, w).mean, 0) / weeks.length : 0,
    record: base.get(t)!,
    playing: [...playing[i]!].map((c) => per(i, c)),
    champion: per(i, champion[i]!),
  }));
  out.sort((a, b) => b.playoff - a.playoff || b.expectedWins - a.expectedWins);
  const mineOdds = out.find((o) => o.team === input.myTeam);
  notes.push(`Seeding by wins then points for (Yahoo's tiebreaker is not in the ruleset; confirm on the settings page). ${spots} playoff spots, ${draws} simulated seasons.`);
  if (playoffWeeks.length) notes.push(`Playoff bracket weeks ${bracketWeeks.join(", ")}: single elimination, reseeded each round${byes ? `, the top ${byes} seed${byes > 1 ? "s" : ""} off in week ${bracketWeeks[0]}` : ""} (the usual Yahoo format; the ruleset does not state it). My chance of a game each playoff week weights those weeks in the rest-of-season values.`);
  if (aliveGiven) notes.push(`Week ${first} is round ${round0 + 1} of the playoffs: the bracket starts here with the teams still alive (${[...aliveSet].join(", ") || "none"}), seeded by the final standings.`);
  else if (conditional) notes.push(`Week ${first} is round ${round0 + 1} of the playoffs and the inputs do not say who is still alive: the earlier rounds are drawn from the final standings' seeds, and each team's chances from this week on (this week weighted 1) and its title odds are conditional on being alive now.`);
  return {
    weeks, spots, draws, teams: out, playoffWeeks, ...(conditional ? { aliveUnknown: true } : {}),
    mine: {
      team: input.myTeam, playoff: mineOdds?.playoff ?? 0, expectedWins: mineOdds?.expectedWins ?? 0,
      ifWinThisWeek: mineWinN ? mineWinMade / mineWinN : undefined, ifLoseThisWeek: mineLoseN ? mineLoseMade / mineLoseN : undefined,
      playing: mineOdds?.playing ?? playoffWeeks.map(() => 0), champion: mineOdds?.champion ?? 0,
    },
    notes,
  };
}

export function describePlayoffs(o: PlayoffOdds): string {
  const pct = (x: number | undefined) => (x === undefined ? "n/a" : `${(100 * x).toFixed(0)}%`);
  const span = o.weeks.length ? `weeks ${o.weeks[0]}-${o.weeks[o.weeks.length - 1]}` : "final standings";
  const lines = [`Playoff odds (${span}, ${o.spots} spots): me ${pct(o.mine.playoff)}, ${o.mine.expectedWins.toFixed(1)} expected wins; win this week → ${pct(o.mine.ifWinThisWeek)}, lose → ${pct(o.mine.ifLoseThisWeek)}${o.playoffWeeks.length ? `; playing in ${o.playoffWeeks.map((w, i) => `wk${w} ${pct(o.mine.playing[i])}`).join(", ")}; title ${pct(o.mine.champion)}` : ""}`];
  for (const t of o.teams) lines.push(`  team ${String(t.team).padStart(2)}: ${pct(t.playoff).padStart(4)} (${t.record.wins}-${t.record.losses}-${t.record.ties}, ${t.expectedWins.toFixed(1)} exp wins, ${t.weeklyMean.toFixed(0)} ppg${o.playoffWeeks.length ? `, title ${pct(t.champion)}` : ""})`);
  return lines.join("\n");
}
