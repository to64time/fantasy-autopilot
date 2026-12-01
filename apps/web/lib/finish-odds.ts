/**
 * The finish odds and lottery chances on the site (Kyle, Dec 1 2026: "Every finish zone", "also build it out for
 * lottery chances"; docs/NBA-FINISH-ODDS.md). Pure shaping of the nightly `hawks-finish-odds` snapshot; the Odds tab and
 * the Hawks' team page draw from it.
 */
import type { FinishOdds, FinishPick, FinishResult, FinishSnapshot } from "@fa/planner/nba-finish-odds";

/** A chance for a person: "<1%" and ">99%" at the ends, never "0%" or "100%" unless it never or always happened. */
export function chance(x: number | undefined): string {
  if (x === undefined || Number.isNaN(x)) return "—";
  if (x <= 0) return "0%";
  if (x >= 1) return "100%";
  if (x < 0.005) return "<1%";
  if (x > 0.995) return ">99%";
  return `${(100 * x).toFixed(0)}%`;
}

export interface OddsRow extends FinishOdds {
  me: boolean;
}

/** Each conference's teams, most expected wins first; the conference with my team first. */
export function oddsByConference(s: Pick<FinishSnapshot, "odds" | "myTeamId">): Array<{ conference: string; rows: OddsRow[] }> {
  const confs = [...new Set(s.odds.map((o) => o.conference))];
  const mine = s.odds.find((o) => o.teamId === s.myTeamId)?.conference;
  confs.sort((a, b) => Number(b === mine) - Number(a === mine) || a.localeCompare(b));
  return confs.map((conference) => ({
    conference,
    rows: s.odds
      .filter((o) => o.conference === conference)
      .map((o) => ({ ...o, me: o.teamId === s.myTeamId }))
      .sort((a, b) => b.expectedWins - a.expectedWins || a.name.localeCompare(b.name)),
  }));
}

/** A pick's lottery chances in plain numbers: #1, top 4, the likeliest picks, the floor, and the chance it is a lottery pick at all. */
export function pickSummary(p: FinishPick): { inLottery: string; first: string; topFour: string; expected?: string; likeliest?: string; text: string } {
  const dist = p.pickDist ?? [];
  const inLot = p.pLottery ?? 0;
  const topFour = dist.slice(0, 4).reduce((s, x) => s + x, 0);
  const mass = dist.reduce((s, x) => s + x, 0);
  const expected = mass > 0 ? dist.reduce((s, x, i) => s + x * (i + 1), 0) / mass : undefined;
  const best = dist.map((x, i) => ({ x, pick: i + 1 })).sort((a, b) => b.x - a.x)[0];
  const name = p.fromName ?? p.from;
  const whose = /s$/i.test(name) ? `${name}'` : `${name}'s`;
  const text =
    inLot <= 0
      ? `${whose} first: a playoff team in every run, so a pick after the lottery (17th-30th, by record).`
      : `${whose} first: in the lottery ${chance(inLot)}; #1 ${chance(p.pFirstPick)}, top 4 ${chance(topFour)}${expected !== undefined ? `, about ${expected.toFixed(1)} on average when in the lottery` : ""}.`;
  return {
    inLottery: chance(inLot),
    first: chance(p.pFirstPick),
    topFour: chance(topFour),
    ...(expected !== undefined ? { expected: expected.toFixed(1) } : {}),
    ...(best && best.x > 0 ? { likeliest: `#${best.pick} (${chance(best.x)})` } : {}),
    text,
  };
}

/** The one line for the team page: the zone most likely, then the others worth knowing. */
export function finishLine(o: FinishOdds): string {
  const zones = [
    { p: o.pTop6, t: "a top-6 seed" },
    { p: o.pPlayIn, t: "the play-in" },
    { p: o.pThreeBalls, t: "3 lottery balls" },
    { p: o.pBottomThree, t: "a bottom-3 record (2 balls)" },
  ]
    .filter((z) => z.p >= 0.005)
    .sort((a, b) => b.p - a.p);
  return zones.length ? zones.map((z) => `${z.t} ${chance(z.p)}`).join(" · ") : "no zone has a chance yet";
}

/** What the page must say about how the odds were made (the model's limits, from the snapshot). */
export function oddsNotes(s: Pick<FinishSnapshot, "sims" | "periodsLeft" | "schedule" | "tau" | "seasonEnds" | "notes" | "habit">): string[] {
  return [
    `${s.sims.toLocaleString("en-US")} seasons played out over the ${s.periodsLeft} periods left to ${s.seasonEnds ? new Date(`${s.seasonEnds}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "the regular season's end"} (Fantrax's settings; the calendar plans for Feb 10 until Joey confirms).`,
    "Each team's score each period: its best lineup each day on tonight's projection, times that manager's own habit (how his scores have run against that, since Oct 28), with the spread the backtest measured (study FO-1b).",
    s.schedule === "random-pairings" ? "Who plays whom is not read from Fantrax yet: each period pairs the teams at random." : "Who plays whom: Fantrax's schedule.",
    ...(s.tau === 0 ? ["A team's strength holds all season in these runs (the backtest found no lasting error beyond the period-to-period spread); a long injury to a star would make them too sure."] : []),
    "The lottery's balls are the CBA's (Pg. 10). The #1 pick chance needs nothing more; where a pick lands after that assumes every pick is drawn by the balls, until the league's odds chart says otherwise. A tie for the 3rd-worst record is split at random (the CBA is silent).",
    ...s.notes,
  ];
}

/** One team's finish before and after a trade. */
export interface TeamSwing {
  teamId: string;
  name: string;
  me: boolean;
  wins: [number, number];
  playoffs: [number, number];
  playIn: [number, number];
  threeBalls: [number, number];
  bottomThree: [number, number];
  firstPick: [number, number];
}

/** A 2027 first in the trade or in my hands after it, before and after. */
export interface PickSwing {
  label: string;
  side: "yours" | "you give" | "you get";
  fromName: string;
  inLottery: [number, number];
  firstPick: [number, number];
  /** The average pick when it is in the lottery (the every-pick-drawn reading); undefined when it never is. */
  avgSlot: [number | undefined, number | undefined];
}

export interface TradeLotteryView {
  teams: TeamSwing[];
  picks: PickSwing[];
  sims: number;
}

const avgSlot = (dist: readonly number[]): number | undefined => {
  const mass = dist.reduce((s, x) => s + x, 0);
  return mass > 0 ? dist.reduce((s, x, i) => s + x * (i + 1), 0) / mass : undefined;
};

/**
 * The trade's lottery effect for the Trades page (Kyle, Dec 1 2026: "build the lottery effect into trade grades"): both
 * teams' finish before and after, and every 2027 first that is mine now, that I give or that I get, by its original team's
 * finish before and after. Facts beside the grade.
 */
export function tradeLotteryView(input: {
  before: Pick<FinishResult, "teams" | "sims">;
  after: Pick<FinishResult, "teams">;
  myTeamId: string;
  theirTeamId: string;
  /** My firsts in the draft tonight (the snapshot's `picks`). */
  myFirsts: ReadonlyArray<{ from: string; fromTeamId?: string; fromName?: string }>;
  /** The codes of my firsts I send. */
  giveCodes: readonly string[];
  /** Their firsts in the draft I get. */
  getFirsts: ReadonlyArray<{ from: string; fromTeamId?: string; fromName?: string }>;
  year: number;
}): TradeLotteryView {
  const b = new Map(input.before.teams.map((t) => [t.teamId, t]));
  const a = new Map(input.after.teams.map((t) => [t.teamId, t]));
  const swing = (id: string): TeamSwing | undefined => {
    const x = b.get(id);
    const y = a.get(id);
    if (!x || !y) return undefined;
    return { teamId: id, name: x.name, me: id === input.myTeamId, wins: [x.expectedWins, y.expectedWins], playoffs: [x.pPlayoffs, y.pPlayoffs], playIn: [x.pPlayIn, y.pPlayIn], threeBalls: [x.pThreeBalls, y.pThreeBalls], bottomThree: [x.pBottomThree, y.pBottomThree], firstPick: [x.pFirstPick, y.pFirstPick] };
  };
  const teams = [swing(input.myTeamId), swing(input.theirTeamId)].filter((t): t is TeamSwing => t !== undefined);
  const pickRow = (p: { from: string; fromTeamId?: string; fromName?: string }, side: PickSwing["side"]): PickSwing | undefined => {
    const x = p.fromTeamId ? b.get(p.fromTeamId) : undefined;
    const y = p.fromTeamId ? a.get(p.fromTeamId) : undefined;
    if (!x || !y) return undefined;
    return { label: `${input.year} 1st (${p.from})`, side, fromName: p.fromName ?? x.name, inLottery: [x.pLottery, y.pLottery], firstPick: [x.pFirstPick, y.pFirstPick], avgSlot: [avgSlot(x.pickDist), avgSlot(y.pickDist)] };
  };
  const give = new Set(input.giveCodes);
  const picks = [
    ...input.myFirsts.map((p) => pickRow(p, give.has(p.from) ? "you give" : "yours")),
    ...input.getFirsts.map((p) => pickRow(p, "you get")),
  ].filter((p): p is PickSwing => p !== undefined);
  return { teams, picks, sims: input.before.sims };
}

/** "13% → 3%", or the one figure when it does not move. */
export function moved(pair: readonly [number, number], fmt: (x: number) => string = chance): string {
  const [x, y] = pair;
  return fmt(x) === fmt(y) ? fmt(x) : `${fmt(x)} → ${fmt(y)}`;
}
