/**
 * The finish odds and lottery chances on the site (Kyle, Nov 30 2026: "Every finish zone", "also build it out for
 * lottery chances"; docs/NBA-FINISH-ODDS.md). Pure shaping of the nightly `hawks-finish-odds` snapshot; the Odds tab and
 * the Hawks' team page draw from it.
 */
import { type FinishOdds, type FinishPick, type FinishSnapshot, chance } from "@fa/planner/nba-finish-odds";

// Shared with the worker's offer alerts (Kyle, Nov 30 2026: "build the lottery effect into offer alerts").
export { type PickSwing, type TeamSwing, type TradeLotteryView, chance, moved, tradeLotteryView } from "@fa/planner/nba-finish-odds";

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

/**
 * A pick chart's bars in words, for the list a tap opens under it (audit U-02: each bar's chance was a hover title,
 * which a phone cannot reach). Slots with no chance at all are left out; `base` is the slot before the first bar.
 */
export function slotChances(dist: readonly number[], base = 0): string {
  const parts = dist.map((x, i) => (x > 0 ? `#${base + i + 1} ${chance(x)}` : "")).filter(Boolean);
  return parts.length ? parts.join(", ") : "no chance at any of these picks";
}
