/**
 * The AAA roster file the baseball threads saved to the project's files (`aaa-rosters-<date>.json`: `meta`, `teams`,
 * `players`) in the desk's shape (`BaseballRosterPage`), for the session tools (`pnpm baseball:rivals`,
 * `pnpm baseball:deadline`) that read a roster read from disk.
 */
import type { BaseballDeskRead, BaseballRosterPage, BaseballRosterPlayer, ContractCell } from "../../packages/planner/src/mlb/desk";
import type { RostersSnapshot } from "../../packages/planner/src/mlb/rivals";
import { onTeamIn } from "../../packages/planner/src/mlb/strength";

interface ProjectFilePlayer {
  team: string;
  team_id: string;
  fods_player_id: string;
  name: string;
  milb_badge?: boolean;
  positions: string[];
  mlb_team?: string;
  fpts_2026?: number | null;
  roster_status: string;
  options?: string;
  contract: Record<string, ContractCell>;
}
interface ProjectFileTeam {
  team: string;
  team_id: string;
  owner?: string;
  roster_40?: string;
  roster_26?: string;
  payroll?: Record<string, Record<string, number>>;
}

const STATUS: Record<string, string> = { active_26: "active", "40man_minors": "forty-minors", minors_non40: "minors" };
const count = (s: string | undefined) => {
  const m = s?.match(/(\d+)\s*\/\s*(\d+)/);
  return m ? { n: Number(m[1]), max: Number(m[2]) } : undefined;
};

/** The project file's shape → the desk's (`BaseballRosterPage`), enough for the tracker. */
export function fromProjectFile(raw: { meta: { read_at_utc: string }; teams: ProjectFileTeam[]; players: ProjectFilePlayer[] }): RostersSnapshot {
  const teams: BaseballRosterPage[] = raw.teams.map((t) => {
    const players: BaseballRosterPlayer[] = raw.players
      .filter((p) => p.team_id === t.team_id)
      .map((p) => ({ id: p.fods_player_id, name: p.name, milb: !!p.milb_badge, positions: p.positions, ...(p.mlb_team ? { mlbTeam: p.mlb_team } : {}), ...(typeof p.fpts_2026 === "number" ? { fpts: p.fpts_2026 } : {}), status: STATUS[p.roster_status] ?? "other", statusText: p.roster_status, section: p.roster_status, ...(p.options ? { options: p.options } : {}), contract: p.contract }));
    const counts: BaseballRosterPage["counts"] = {};
    const c40 = count(t.roster_40);
    const c26 = count(t.roster_26);
    if (c40) counts["40-Man"] = c40;
    if (c26) counts["26-Man"] = c26;
    return { team: t.team, teamId: t.team_id, ...(t.owner ? { owner: t.owner } : {}), counts, financials: t.payroll ?? {}, years: Object.keys(t.payroll?.["Total Payroll"] ?? {}), players, deadCap: [], sections: [] };
  });
  return { readAt: raw.meta.read_at_utc, teams };
}

/**
 * Without a desk read, a project file's contracts stand in for the rollover's lines in the log: every player whose
 * contract ends before 2027 is "released to free agency at the 2027 season rollover" by his team, as FODS logged it on
 * Dec 12 2026 (the tracker's rollover losses and each free agent's former team).
 */
export function rolloverLog(r: RostersSnapshot): BaseballDeskRead {
  const at = new Date(new Date(r.readAt).getTime() + 1000).toISOString();
  const activity = r.teams.flatMap((t) =>
    t.players
      .filter((p) => Object.keys(p.contract).length > 0 && !onTeamIn(p, 2027))
      .map((p) => ({ at, type: "Dropped Player", league: "AAA", team: t.team, details: `${p.name} released to free agency at the 2027 season rollover (contract expired for 2027)` })),
  );
  return { readAt: r.readAt, activity, missed: [] };
}
