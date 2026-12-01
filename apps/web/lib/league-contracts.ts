/**
 * The League contracts page (Kyle, Nov 30 2026: "League contracts page"): the nightly `hawks-league-contracts`
 * snapshot, filtered and sorted from the address's query (a plain GET form, no script), with each team's timeline and
 * record from the league map.
 */
import type { ContractGrade, LeagueContractRow } from "@fa/planner/nba-league-contracts";

export const CONTRACT_SORTS = ["surplus-deal", "surplus-now", "salary", "owed", "years", "now", "compete", "name"] as const;
export type ContractSort = (typeof CONTRACT_SORTS)[number];
export const SORT_LABEL: Record<ContractSort, string> = {
  "surplus-deal": "Surplus over the deal",
  "surplus-now": "Surplus this season",
  salary: "Salary this season",
  owed: "Money owed",
  years: "Seasons left",
  now: "Points now",
  compete: "Points in the compete season",
  name: "Name",
};
export const UNITS = { main: "Main roster", "g-league": "G-League", "two-way": "Two-way" } as const;
export const ENDS = ["this", "next", "two", "three", "longer"] as const;
export type EndsFilter = (typeof ENDS)[number];
export const ENDS_LABEL: Record<EndsFilter, string> = { this: "Ends this season", next: "Through next season", two: "Two more seasons", three: "Three more seasons", longer: "Four or more" };

export interface ContractFilters {
  q?: string;
  team?: string;
  unit?: keyof typeof UNITS;
  kind?: string;
  grade?: ContractGrade;
  ends?: EndsFilter;
  sort: ContractSort;
  /** Ascending when set ("worst first" for a surplus sort). */
  asc?: boolean;
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

export function parseContractFilters(q: Record<string, string | string[] | undefined>): ContractFilters {
  const f: ContractFilters = { sort: "surplus-deal" };
  const s = one(q.sort);
  if ((CONTRACT_SORTS as readonly string[]).includes(s ?? "")) f.sort = s as ContractSort;
  const text = one(q.q);
  if (text) f.q = text.slice(0, 60);
  const team = one(q.team);
  if (team) f.team = team;
  const unit = one(q.unit);
  if (unit && unit in UNITS) f.unit = unit as ContractFilters["unit"];
  const kind = one(q.kind);
  if (kind && ["standard", "rookie-scale", "second-round", "two-way"].includes(kind)) f.kind = kind;
  const grade = one(q.grade);
  if (grade && ["A", "B", "C", "D", "F"].includes(grade)) f.grade = grade as ContractGrade;
  const ends = one(q.ends);
  if ((ENDS as readonly string[]).includes(ends ?? "")) f.ends = ends as EndsFilter;
  if (one(q.asc) === "1") f.asc = true;
  return f;
}

const unitOf = (r: LeagueContractRow): keyof typeof UNITS => (r.unit === "g-league" ? "g-league" : r.unit === "two-way" ? "two-way" : "main");
/** The team a row belongs to now (moved since the cap tables were read) or on the cap table. */
export const rowTeam = (r: LeagueContractRow) => r.teamNow ?? r.team;

/** Seasons after this one the deal runs (0 = ends this season). */
const extra = (r: LeagueContractRow) => Math.max(0, r.seasonsLeft - (r.salary > 0 ? 1 : 0));

export function filterContracts(rows: readonly LeagueContractRow[], f: ContractFilters, competeIndex: number): LeagueContractRow[] {
  const q = f.q?.toLowerCase();
  const out = rows.filter((r) => {
    if (q && !r.name.toLowerCase().includes(q)) return false;
    if (f.team && rowTeam(r) !== f.team) return false;
    if (f.unit && unitOf(r) !== f.unit) return false;
    if (f.kind && r.kind !== f.kind) return false;
    if (f.grade && r.grade !== f.grade) return false;
    if (f.ends) {
      const e = extra(r);
      const want = { this: 0, next: 1, two: 2, three: 3 }[f.ends as Exclude<EndsFilter, "longer">];
      if (f.ends === "longer" ? e < 4 : e !== want) return false;
    }
    return true;
  });
  const key = (r: LeagueContractRow): number | string | undefined => {
    switch (f.sort) {
      case "surplus-deal": return r.surplusDeal;
      case "surplus-now": return r.surplusNow;
      case "salary": return r.salary;
      case "owed": return r.owed;
      case "years": return r.seasonsLeft;
      case "now": return r.values?.[0];
      case "compete": return r.values?.[competeIndex];
      case "name": return r.name;
    }
  };
  // Name sorts A to Z by default, numbers high to low; `asc` turns it round. A row without the figure goes last either way.
  const dir = (f.sort === "name" ? 1 : -1) * (f.asc ? -1 : 1);
  return out.sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x === undefined && y === undefined) return a.name.localeCompare(b.name);
    if (x === undefined) return 1;
    if (y === undefined) return -1;
    const c = typeof x === "string" ? x.localeCompare(String(y)) : x - (y as number);
    return c * dir || a.name.localeCompare(b.name);
  });
}

/** The query for a filter set with one field changed (links that keep the rest). */
export function contractQuery(f: ContractFilters, change: Partial<ContractFilters> = {}): string {
  const g = { ...f, ...change };
  const parts = [g.q ? `q=${encodeURIComponent(g.q)}` : "", g.team ? `team=${encodeURIComponent(g.team)}` : "", g.unit ? `unit=${g.unit}` : "", g.kind ? `kind=${g.kind}` : "", g.grade ? `grade=${g.grade}` : "", g.ends ? `ends=${g.ends}` : "", g.sort !== "surplus-deal" ? `sort=${g.sort}` : "", g.asc ? "asc=1" : ""].filter(Boolean);
  return parts.length ? `?${parts.join("&")}` : "";
}
