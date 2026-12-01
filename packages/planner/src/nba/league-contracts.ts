/**
 * Every contract in the league, graded (Kyle, Nov 30 2026: "review every single contract of every single player in the
 * league"; then "League contracts page"). Pure: the worker hands it each team's cap-table contracts and dead money (the
 * monthly `fods-cap-tables` read), every team's values (the nightly league map: this season's pace, then the dynasty
 * curve), the going rate and the starter line from the contracts board; it returns one row per contract, a summary per
 * team and next summer's free-agent class.
 *
 * - **Worth** is the going rate's price for a season's value (`rateWorth`); **surplus** is worth less salary, for this
 *   season and summed over the deal's own seasons (guaranteed and options; cap holds and qualifying offers are not the
 *   deal) as far as the values reach (five seasons).
 * - **Grade** (a display rule, not a model): the deal's average surplus a season, A at `GRADE_LINES.A` or more down to
 *   F; main-roster contracts only (a G-League or two-way deal is off the cap). No value or no rate → no grade.
 * - **Names**: a contract takes the value of its team's player of that name; a player traded since the cap tables were
 *   read takes the league's one player of that name; a name two players share, or none, gets no value. Never guessed.
 */
import type { BoardValue, ContractKind, GoingRate } from "./contracts";
import { contractKind, rateWorth } from "./contracts";
import { nbaNameKey } from "./league";

/** The average surplus a season at or above which a deal gets each grade (dollars). */
export const GRADE_LINES = { A: 8_000_000, B: 2_500_000, C: -2_500_000, D: -10_000_000 } as const;
export type ContractGrade = "A" | "B" | "C" | "D" | "F";
/** Players listed in next summer's free-agent class. */
export const FREE_AGENT_CLASS_SIZE = 25;

export interface LeagueContractIn {
  name: string;
  /** FODS's unit: "active", "g-league", "two-way", "ir"… */
  unit: string;
  position?: string;
  acquired?: string;
  years: ReadonlyArray<{ season: string; salary: number | null; kind?: string }>;
}

export interface LeagueContractsInput {
  /** "2026-27". */
  currentSeason: string;
  teams: ReadonlyArray<{ name: string; payroll?: number; contracts: readonly LeagueContractIn[]; dead?: ReadonlyArray<{ name: string; years: ReadonlyArray<{ season: string; salary: number | null }> }> }>;
  /** Every team's values (index 0 = this season's pace on the 82-game scale), by team name. */
  values: ReadonlyArray<{ team: string; values: readonly BoardValue[] }>;
  rate?: GoingRate;
  /** The starter line in the compete season, and that season's index in the values. */
  starterLine?: { season: string; value: number; k: number };
  /** The player's team now when he has moved since the cap tables were read (FODS's nightly Rosters page). */
  teamNow?: (name: string) => string | undefined;
}

export interface LeagueContractRow {
  name: string;
  /** His team on the cap table, and now (when he has moved since). */
  team: string;
  teamNow?: string;
  unit: string;
  position?: string;
  acquired?: string;
  kind: ContractKind;
  age?: number;
  /** This season's salary (0 when the contract starts later). */
  salary: number;
  /** Every season FODS shows, from this one: salary and FODS's kind ("team-option", "cap-hold"…). */
  years: Array<{ season: string; salary: number; kind?: string }>;
  /** The deal's last season (options included), and what follows it. */
  through?: string;
  after: "RFA" | "UFA, Bird rights" | "UFA";
  /** The deal's seasons from this one, options included, and their salary. */
  seasonsLeft: number;
  owed: number;
  values?: number[];
  worthNow?: number;
  surplusNow?: number;
  surplusDeal?: number;
  grade?: ContractGrade;
  /** At or above the starter line in the compete season. */
  starter?: boolean;
}

export interface LeagueContractsTeam {
  name: string;
  payroll: number;
  contracts: number;
  deadThisSeason: number;
  deadLater: number;
  expiring: { count: number; salary: number };
  surplusNow: number;
  surplusDeal: number;
  graded: number;
  best?: string;
  worst?: string;
  grades: Record<ContractGrade, number>;
}

/** The nightly `hawks-league-contracts` snapshot: the worker's run of `leagueContracts`, with its inputs' dates. */
export interface LeagueContractsSnapshot extends LeagueContracts {
  generatedAt: string;
  /** The rate and starter line used (the contracts board's of the same run). */
  rate?: GoingRate;
  starterLine?: { season: string; value: number };
  sources: { capTablesAt: string; valuesAt: string; rostersAt?: string; teams: number; of: number };
}

export interface LeagueContracts {
  season: string;
  rows: LeagueContractRow[];
  teams: LeagueContractsTeam[];
  /** Expiring standard main-roster deals with a value, by next season's value. */
  freeAgentClass: Array<{ name: string; team: string; age?: number; salary: number; next: number; compete?: number }>;
  totals: { contracts: number; main: number; gLeague: number; twoWay: number; payroll: number; dead: number; expiring: { count: number; salary: number }; graded: number };
  notes: string[];
}

const NOT_DEAL = new Set(["cap-hold", "ufa-year", "qualifying-offer", "qo-extended"]);
const isMain = (unit: string) => unit === "active" || unit === "ir";

export function contractGrade(avgSurplus: number): ContractGrade {
  if (avgSurplus >= GRADE_LINES.A) return "A";
  if (avgSurplus >= GRADE_LINES.B) return "B";
  if (avgSurplus > GRADE_LINES.C) return "C";
  if (avgSurplus > GRADE_LINES.D) return "D";
  return "F";
}

export function leagueContracts(input: LeagueContractsInput): LeagueContracts {
  const cur = input.currentSeason;
  const teamValues = new Map<string, Map<string, BoardValue[]>>();
  const anyTeam = new Map<string, BoardValue[]>();
  for (const t of input.values) {
    const m = new Map<string, BoardValue[]>();
    for (const v of t.values) {
      const k = nbaNameKey(v.name);
      m.set(k, [...(m.get(k) ?? []), v]);
      anyTeam.set(k, [...(anyTeam.get(k) ?? []), v]);
    }
    teamValues.set(nbaNameKey(t.team), m);
  }
  const valueOf = (team: string, name: string): BoardValue | undefined => {
    const k = nbaNameKey(name);
    const own = teamValues.get(nbaNameKey(team))?.get(k);
    if (own?.length === 1) return own[0];
    if (own && own.length > 1) return undefined;
    const all = anyTeam.get(k);
    return all?.length === 1 ? all[0] : undefined;
  };

  const rows: LeagueContractRow[] = [];
  for (const t of input.teams) {
    for (const c of t.contracts) {
      const years = c.years.filter((y) => y.season >= cur && y.salary !== null).map((y) => ({ season: y.season, salary: y.salary!, ...(y.kind ? { kind: y.kind } : {}) }));
      const deal = years.filter((y) => !(y.kind && NOT_DEAL.has(y.kind)));
      const kinds = new Set(years.map((y) => y.kind));
      const v = valueOf(t.name, c.name);
      const values = v ? v.seasons.map((x) => Math.round(x)) : undefined;
      const moved = input.teamNow?.(c.name);
      const row: LeagueContractRow = {
        name: c.name,
        team: t.name,
        ...(moved && nbaNameKey(moved) !== nbaNameKey(t.name) ? { teamNow: moved } : {}),
        unit: c.unit,
        ...(c.position ? { position: c.position } : {}),
        ...(c.acquired ? { acquired: c.acquired } : {}),
        kind: contractKind({ unit: c.unit, years: [...c.years] }).kind,
        ...(v?.age !== undefined ? { age: v.age } : {}),
        salary: years.find((y) => y.season === cur)?.salary ?? 0,
        years,
        ...(deal.length ? { through: deal[deal.length - 1]!.season } : {}),
        after: kinds.has("qualifying-offer") || kinds.has("qo-extended") ? "RFA" : kinds.has("cap-hold") || kinds.has("ufa-year") ? "UFA, Bird rights" : "UFA",
        seasonsLeft: deal.length,
        owed: deal.reduce((s, y) => s + y.salary, 0),
        ...(values ? { values } : {}),
      };
      if (v && input.rate) {
        const rate = input.rate;
        const offset = (season: string) => Number(season.slice(0, 4)) - Number(cur.slice(0, 4));
        row.worthNow = Math.round(rateWorth(rate, v.seasons[0] ?? 0));
        row.surplusNow = row.salary > 0 ? row.worthNow - row.salary : undefined;
        const valued = deal.filter((y) => v.seasons[offset(y.season)] !== undefined);
        if (valued.length) {
          row.surplusDeal = Math.round(valued.reduce((s, y) => s + rateWorth(rate, v.seasons[offset(y.season)]!) - y.salary, 0));
          if (isMain(c.unit)) row.grade = contractGrade(row.surplusDeal / valued.length);
        }
      }
      if (v && input.starterLine) {
        const at = v.seasons[input.starterLine.k];
        if (at !== undefined) row.starter = at >= input.starterLine.value;
      }
      if (row.surplusNow === undefined) delete row.surplusNow;
      rows.push(row);
    }
  }

  const teams: LeagueContractsTeam[] = input.teams.map((t) => {
    const main = rows.filter((r) => r.team === t.name && isMain(r.unit));
    const graded = main.filter((r) => r.surplusDeal !== undefined && r.grade);
    const dead = t.dead ?? [];
    const deadThisSeason = dead.reduce((s, d) => s + (d.years.find((y) => y.season === cur)?.salary ?? 0), 0);
    const deadLater = dead.reduce((s, d) => s + d.years.filter((y) => y.season > cur).reduce((x, y) => x + (y.salary ?? 0), 0), 0);
    const expiring = main.filter((r) => r.through === cur && r.salary > 0);
    const by = (f: (r: LeagueContractRow) => number) => [...graded].sort((a, b) => f(b) - f(a));
    const grades: Record<ContractGrade, number> = { A: 0, B: 0, C: 0, D: 0, F: 0 };
    for (const r of graded) grades[r.grade!]++;
    return {
      name: t.name,
      payroll: t.payroll ?? main.reduce((s, r) => s + r.salary, 0) + deadThisSeason,
      contracts: main.length,
      deadThisSeason,
      deadLater,
      expiring: { count: expiring.length, salary: expiring.reduce((s, r) => s + r.salary, 0) },
      surplusNow: graded.reduce((s, r) => s + (r.surplusNow ?? 0), 0),
      surplusDeal: graded.reduce((s, r) => s + r.surplusDeal!, 0),
      graded: graded.length,
      ...(graded.length ? { best: by((r) => r.surplusDeal!)[0]!.name, worst: by((r) => -r.surplusDeal!)[0]!.name } : {}),
      grades,
    };
  });

  const freeAgentClass = rows
    .filter((r) => isMain(r.unit) && r.kind === "standard" && r.through === cur && r.salary > 0 && r.values?.[1] !== undefined)
    .sort((a, b) => b.values![1]! - a.values![1]!)
    .slice(0, FREE_AGENT_CLASS_SIZE)
    .map((r) => ({ name: r.name, team: r.teamNow ?? r.team, ...(r.age !== undefined ? { age: r.age } : {}), salary: r.salary, next: r.values![1]!, ...(input.starterLine && r.values![input.starterLine.k] !== undefined ? { compete: r.values![input.starterLine.k]! } : {}) }));

  const main = rows.filter((r) => isMain(r.unit));
  const notes: string[] = [];
  if (!input.rate) notes.push("No going rate tonight, so no worth, surplus or grade: the contracts board's rate comes from the cap tables and the league map.");
  const unvalued = rows.filter((r) => !r.values).length;
  if (unvalued) notes.push(`${unvalued} contracts have no value: no NBA history in the data, or a name that matched two players or none.`);
  return {
    season: cur,
    rows,
    teams,
    freeAgentClass,
    totals: {
      contracts: rows.length,
      main: main.length,
      gLeague: rows.filter((r) => r.unit === "g-league").length,
      twoWay: rows.filter((r) => r.unit === "two-way").length,
      payroll: teams.reduce((s, t) => s + t.payroll, 0),
      dead: teams.reduce((s, t) => s + t.deadThisSeason + t.deadLater, 0),
      expiring: { count: teams.reduce((s, t) => s + t.expiring.count, 0), salary: teams.reduce((s, t) => s + t.expiring.salary, 0) },
      graded: rows.filter((r) => r.grade).length,
    },
    notes,
  };
}
