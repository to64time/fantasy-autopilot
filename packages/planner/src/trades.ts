/**
 * Trade grading on top of the weekly forecaster. v1 carries this week's forecast forward: a player
 * is worth his expected points in every remaining week he has a game (0 on a bye), with this week's
 * availability for this week and the healthy play rate afterwards. Weeks the schedule does not cover
 * are treated as game weeks. Values run through the last regular-season week by default.
 */
import { gradeTrade, proposeTrades, type TradeGrade, type TradeIdea, type TradeOffer, type TradePlayer } from "@fa/decisions";
import { playProbability } from "@fa/models";
import { type PlanInput, makeForecaster } from "./index";

export interface TradeContext {
  /** The weeks valued, first = the current week. */
  weeks: number[];
  players: Map<number, TradePlayer[]>;
  notes: string[];
}

export function tradeContext(input: PlanInput, opts: { throughWeek?: number } = {}): TradeContext {
  const fc = makeForecaster(input);
  const { ruleset, fit, period } = input;
  const first = period.week!;
  const playoffStart = ruleset.playoffs?.weeks.length ? Math.min(...ruleset.playoffs.weeks) : 18;
  const last = opts.throughWeek ?? playoffStart - 1;
  const weeks: number[] = [];
  for (let w = first; w <= last; w++) weeks.push(w);
  const scheduled = new Set<number>();
  for (const key of input.teamGames.keys()) {
    const [s, w] = key.split("|");
    if (Number(s) === period.season) scheduled.add(Number(w));
  }
  const notes = [...fc.notes, `Trade values: this week's forecast carried forward over weeks ${first}-${last} (byes from the schedule, healthy play rate after this week).`];
  const players = new Map<number, TradePlayer[]>();
  for (const [team, roster] of input.rosters) {
    players.set(
      team,
      roster.map((p) => {
        const f = fc.forecastOne(p);
        const healthy = f.position === "DEF" ? 1 : playProbability(fit.playRates, f.position, f.rank, "");
        const weekly = weeks.map((w) => {
          if (w === first) return f.expected;
          if (f.team && scheduled.has(w) && !input.teamGames.has(`${period.season}|${w}|${f.team}`)) return 0;
          return f.baseMean * healthy;
        });
        return { id: p.id, name: p.name, positions: p.positions, status: p.status, weekly };
      }),
    );
  }
  return { weeks, players, notes };
}

export interface OfferInput {
  /** The other team's number. */
  team: number;
  give: readonly string[];
  get: readonly string[];
}

export interface GradedOffer {
  offer: OfferInput;
  giveNames: string[];
  getNames: string[];
  grade: TradeGrade;
  weeks: number[];
  notes: string[];
}

function names(ids: readonly string[], roster: readonly TradePlayer[] | undefined): string[] {
  return ids.map((id) => roster?.find((p) => p.id === id)?.name ?? id);
}

export function gradeOffer(input: PlanInput, offer: OfferInput, opts: { throughWeek?: number } = {}): GradedOffer {
  const ctx = tradeContext(input, opts);
  const mine = ctx.players.get(input.myTeam) ?? [];
  const theirs = ctx.players.get(offer.team) ?? [];
  const grade = gradeTrade(input.ruleset, mine, theirs, { give: offer.give, get: offer.get } satisfies TradeOffer, { protectedIds: input.preferences?.protectedPlayerIds });
  if (!theirs.length) grade.issues.push(`team ${offer.team} has no imported roster`);
  return { offer, giveNames: names(offer.give, mine), getNames: names(offer.get, theirs), grade, weeks: ctx.weeks, notes: ctx.notes };
}

export function tradeIdeas(input: PlanInput, opts: { throughWeek?: number; limit?: number } = {}): { ideas: TradeIdea[]; weeks: number[]; notes: string[] } {
  const ctx = tradeContext(input, opts);
  const mine = ctx.players.get(input.myTeam) ?? [];
  const others = new Map([...ctx.players].filter(([t]) => t !== input.myTeam));
  const ideas = proposeTrades(input.ruleset, mine, others, { protectedIds: input.preferences?.protectedPlayerIds, limit: opts.limit });
  return { ideas, weeks: ctx.weeks, notes: ctx.notes };
}

export function describeOffer(g: GradedOffer): string {
  const f = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
  const lines = [
    `Trade with team ${g.offer.team}: give ${g.giveNames.join(", ") || "nobody"}; get ${g.getNames.join(", ") || "nobody"}`,
    `Verdict: ${g.grade.verdict.toUpperCase()} — ${g.grade.reason}`,
    `Me: ${f(g.grade.mine.delta)} over weeks ${g.weeks[0]}-${g.weeks[g.weeks.length - 1]} (${f(g.grade.mine.perWeek)}/week), roster ${g.grade.mine.rosterAfter}`,
    `Them: ${f(g.grade.theirs.delta)} (${f(g.grade.theirs.perWeek)}/week), roster ${g.grade.theirs.rosterAfter}`,
  ];
  for (const i of g.grade.issues) lines.push(`Note: ${i}`);
  return lines.join("\n");
}
