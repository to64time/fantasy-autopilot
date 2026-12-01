/**
 * The Hawks' conference race (Kyle, Nov 21 2026: "East race" on the standings, instead of Fantrax's "% Playoffs", which
 * is the chance of winning the division). Plain counting from Fantrax's standings, no model:
 * - the league's playoffs are the NBA's: per conference six seeds and a 7-10 play-in (CBA Pg. 4 Playoffs; the
 *   ruleset's `playoffs`);
 * - seeding ties go to the division winner, then head-to-head, then fantasy points scored, then a coin flip (CBA Pg. 4,
 *   Tiebreakers). Head-to-head is not read, so a tie it would settle is ordered by points scored and marked
 *   provisional, never guessed;
 * - the lottery (CBA Pg. 10): the 3 worst records get 2 balls and pick no lower than 12th, the other 7 teams outside the
 *   play-in 3 balls, the 9th and 10th play-in seeds 2, the two 7-vs-8 losers 1. The CBA does not say how a tie for the
 *   3rd-worst record is broken: such a tie is reported as on the line, never settled.
 * The conferences and divisions come from `leagues/hawks/alignment.json` (sourced: the CBA, FODS's Rosters page).
 */
import alignmentFile from "../../../../leagues/hawks/alignment.json" with { type: "json" };

export interface Alignment {
  conferences: Array<{ name: string; divisions: Array<{ name: string; teams: Array<{ id: string; name: string }> }> }>;
}

/** The alignment file, checked: 2 conferences of 3 divisions of 5 teams, every Fantrax id once. */
export function parseAlignment(x: unknown): Alignment {
  const a = x as Alignment;
  if (!Array.isArray(a?.conferences) || a.conferences.length !== 2) throw new Error("alignment: two conferences expected");
  const seen = new Set<string>();
  for (const c of a.conferences) {
    if (!c.name || !Array.isArray(c.divisions) || c.divisions.length !== 3) throw new Error(`alignment: ${c.name ?? "a conference"} needs 3 divisions`);
    for (const d of c.divisions) {
      if (!d.name || !Array.isArray(d.teams) || d.teams.length !== 5) throw new Error(`alignment: ${d.name ?? "a division"} needs 5 teams`);
      for (const t of d.teams) {
        if (!t.id || !t.name) throw new Error(`alignment: a team in ${d.name} without an id or a name`);
        if (seen.has(t.id)) throw new Error(`alignment: ${t.name} (${t.id}) appears twice`);
        seen.add(t.id);
      }
    }
  }
  return a;
}

export const HAWKS_ALIGNMENT: Alignment = parseAlignment(alignmentFile);

export interface RaceTeam {
  teamId: string;
  name: string;
  wins: number;
  losses: number;
  ties: number;
  pointsFor: number;
}

export type RaceZone = "playoff" | "play-in" | "lottery";

export interface RaceRow extends RaceTeam {
  /** 1-15 inside the conference. */
  seed: number;
  conference: string;
  division: string;
  /** (W + T/2) / games; 0 before any game. */
  pct: number;
  /** The best record in its division outright (a tie at the top leads nobody). */
  divisionLeader: boolean;
  /** Level on record with a neighbour and not split by the division-leader step: head-to-head decides, not read, so the order between them is provisional (points scored meanwhile). */
  provisional: boolean;
  zone: RaceZone;
  /** Games behind the conference's first seed. */
  gamesBack: number;
}

export interface LotteryView {
  /** Place among the 10 teams outside the play-in by record, worst first (1 = worst); tied teams share it. */
  place: number;
  /** The other teams on the same record among those 10. */
  tiedWith: string[];
  tier: "relegated" | "three-balls" | "on-the-line";
  /** Plain words for the page, from CBA Pg. 10. */
  words: string;
}

export interface ConferenceRace {
  conference: string;
  rows: RaceRow[];
  mine?: RaceRow;
  /** Games my team trails the 6th seed / the 10th seed by (0 = level, negative = ahead of it); undefined when it is that seed or above. */
  behindSixth?: number;
  behindTenth?: number;
  /** Games my team leads the 7th / the 11th seed by, when it is in the top 6 / the top 10. */
  aheadOfSeventh?: number;
  aheadOfEleventh?: number;
  /** Where the lottery stands for my team when it is outside the play-in (seeds 11-15). */
  lottery?: LotteryView;
  /** Alignment teams with no standings row (a read that missed a team). */
  missing: string[];
}

const pctOf = (t: RaceTeam): number => {
  const g = t.wins + t.losses + t.ties;
  return g ? (t.wins + t.ties / 2) / g : 0;
};
/** Games `b` trails `a` by (negative: `b` leads). */
export const gamesBehind = (a: RaceTeam, b: RaceTeam): number => (a.wins - b.wins + (b.losses - a.losses)) / 2;
const same = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;

/** One conference seeded by the CBA's order (record, division winner, points scored); also the finish odds' seeding. */
export function seededConference(conference: Alignment["conferences"][number], byId: ReadonlyMap<string, RaceTeam>): { rows: RaceRow[]; missing: string[] } {
  const missing: string[] = [];
  const teams: Array<RaceTeam & { division: string; pct: number }> = [];
  for (const d of conference.divisions) {
    for (const t of d.teams) {
      const s = byId.get(t.id);
      if (!s) missing.push(t.name);
      else teams.push({ ...s, division: d.name, pct: pctOf(s) });
    }
  }
  const leaders = new Set<string>();
  for (const d of conference.divisions) {
    const inDiv = teams.filter((t) => t.division === d.name).sort((a, b) => b.pct - a.pct);
    if (inDiv.length && (inDiv.length === 1 || !same(inDiv[0]!.pct, inDiv[1]!.pct))) leaders.add(inDiv[0]!.teamId);
  }
  teams.sort((a, b) => b.pct - a.pct || Number(leaders.has(b.teamId)) - Number(leaders.has(a.teamId)) || b.pointsFor - a.pointsFor);
  const top = teams[0];
  const rows: RaceRow[] = teams.map((t, i) => {
    const level = teams.filter((u) => u.teamId !== t.teamId && same(u.pct, t.pct));
    // Split by the division-leader step only when t's leader status differs from every team level with it.
    const provisional = level.some((u) => leaders.has(u.teamId) === leaders.has(t.teamId));
    const seed = i + 1;
    return {
      teamId: t.teamId,
      name: t.name,
      wins: t.wins,
      losses: t.losses,
      ties: t.ties,
      pointsFor: t.pointsFor,
      seed,
      conference: conference.name,
      division: t.division,
      pct: t.pct,
      divisionLeader: leaders.has(t.teamId),
      provisional,
      zone: seed <= 6 ? "playoff" : seed <= 10 ? "play-in" : "lottery",
      gamesBack: top ? gamesBehind(top, t) : 0,
    };
  });
  return { rows, missing };
}

/** The lottery tier of a team outside the play-in, among the 10 such teams of both conferences (CBA Pg. 10). */
function lotteryView(me: RaceRow, outside: readonly RaceRow[]): LotteryView {
  const worse = outside.filter((t) => t.pct < me.pct - 1e-9).length;
  const level = outside.filter((t) => t.teamId !== me.teamId && same(t.pct, me.pct));
  const place = worse + 1;
  const last = place + level.length; // the worst-first places this record spans
  const tiedWith = level.map((t) => t.name);
  if (last <= 3) {
    return { place, tiedWith, tier: "relegated", words: "one of the 3 worst records: 2 lottery balls and no pick lower than 12th" };
  }
  if (place > 3) {
    return { place, tiedWith, tier: "three-balls", words: "outside the play-in but not among the 3 worst: 3 lottery balls (the most) and no pick lower than 16th" };
  }
  return {
    place,
    tiedWith,
    tier: "on-the-line",
    words: "level on record across the line between the 3 worst (2 balls, no pick lower than 12th) and the next 7 (3 balls): the CBA does not say how that tie is broken",
  };
}

/** The race in my team's conference (and the other's rows for the lottery), from Fantrax's standings. */
export function conferenceRace(standings: readonly RaceTeam[], myTeamId: string | undefined, alignment: Alignment = HAWKS_ALIGNMENT): ConferenceRace | undefined {
  const byId = new Map(standings.map((s) => [s.teamId, s]));
  const conf = alignment.conferences.find((c) => c.divisions.some((d) => d.teams.some((t) => t.id === myTeamId))) ?? alignment.conferences[0];
  if (!conf) return undefined;
  const all = alignment.conferences.map((c) => ({ name: c.name, ...seededConference(c, byId) }));
  const here = all.find((c) => c.name === conf.name)!;
  const rows = here.rows;
  const mine = rows.find((r) => r.teamId === myTeamId);
  const at = (seed: number) => rows[seed - 1];
  const out: ConferenceRace = { conference: conf.name, rows, missing: all.flatMap((c) => c.missing) };
  if (!mine) return out;
  out.mine = mine;
  const sixth = at(6);
  const seventh = at(7);
  const tenth = at(10);
  const eleventh = at(11);
  if (mine.seed > 6 && sixth) out.behindSixth = gamesBehind(sixth, mine);
  if (mine.seed > 10 && tenth) out.behindTenth = gamesBehind(tenth, mine);
  if (mine.seed <= 6 && seventh) out.aheadOfSeventh = gamesBehind(mine, seventh);
  if (mine.seed <= 10 && eleventh) out.aheadOfEleventh = gamesBehind(mine, eleventh);
  if (mine.zone === "lottery") out.lottery = lotteryView(mine, all.flatMap((c) => c.rows.filter((r) => r.zone === "lottery")));
  return out;
}

/** The rows worth showing on a phone: the 1st, 6th, 7th and 10th seeds (the lines) and my team with its neighbours. */
export function raceWindow(race: ConferenceRace, around = 1): RaceRow[] {
  const keep = new Set<number>([1, 6, 7, 10]);
  if (race.mine) for (let s = race.mine.seed - around; s <= race.mine.seed + around; s++) keep.add(s);
  return race.rows.filter((r) => keep.has(r.seed));
}
