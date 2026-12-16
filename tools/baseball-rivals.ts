/**
 * The NL East rival tracker on files (docs/BASEBALL-RIVALS.md): the same `buildRivalTracker` the morning run uses,
 * on a roster read saved to disk, so a session can read the rivals without the database.
 *
 *   pnpm baseball:rivals --rosters <file> [--desk <desk-read.json>] [--json <out.json>] [--market <share>]
 *
 * `--rosters`: a `baseball-league-rosters` snapshot's payload (`{ readAt, teams }`), or the AAA roster file the
 * baseball threads saved to the project's files (`aaa-rosters-<date>.json`: `meta`, `teams`, `players`). `--desk`: a
 * `baseball-desk-read` payload (the transaction log, the bids, the trade block, Gwinnett's newest roster). The values,
 * the settings, the bid plan and the offer sheet are the repo's own files.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { BaseballDeskRead, BaseballRosterPage, BaseballRosterPlayer, ContractCell } from "../packages/planner/src/mlb/desk";
import { type PlannedBid, type RivalOffer, type RostersSnapshot, buildRivalTracker, parseRivalsConfig } from "../packages/planner/src/mlb/rivals";
import { MLB_VALUES_FILE, type MlbValuesFile, onTeamIn } from "../packages/planner/src/mlb/strength";

const root = resolve(import.meta.dirname, "..");
const json = (p: string) => JSON.parse(readFileSync(resolve(root, p), "utf8")) as unknown;
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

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
function fromProjectFile(raw: { meta: { read_at_utc: string }; teams: ProjectFileTeam[]; players: ProjectFilePlayer[] }): RostersSnapshot {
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

const rostersPath = arg("rosters");
if (!rostersPath) {
  console.error("usage: pnpm baseball:rivals --rosters <file> [--desk <file>] [--json <out>]");
  process.exit(2);
}
const rawRosters = JSON.parse(readFileSync(rostersPath, "utf8")) as Record<string, unknown>;
const rosters: RostersSnapshot = "meta" in rawRosters ? fromProjectFile(rawRosters as never) : (rawRosters as unknown as RostersSnapshot);
const deskPath = arg("desk");
/**
 * Without a desk read, a project file's contracts stand in for the rollover's lines in the log: every player whose
 * contract ends before 2027 is "released to free agency at the 2027 season rollover" by his team, as FODS logged it on
 * Dec 12 2026 (the tracker's rollover losses and each free agent's former team).
 */
function rolloverLog(r: RostersSnapshot): BaseballDeskRead {
  const at = new Date(new Date(r.readAt).getTime() + 1000).toISOString();
  const activity = r.teams.flatMap((t) =>
    t.players
      .filter((p) => Object.keys(p.contract).length > 0 && !onTeamIn(p, 2027))
      .map((p) => ({ at, type: "Dropped Player", league: "AAA", team: t.team, details: `${p.name} released to free agency at the 2027 season rollover (contract expired for 2027)` })),
  );
  return { readAt: r.readAt, activity, missed: [] };
}
const desk = deskPath ? (JSON.parse(readFileSync(deskPath, "utf8")) as BaseballDeskRead) : "meta" in rawRosters ? rolloverLog(rosters) : undefined;
const config = parseRivalsConfig(json("leagues/baseball/rivals.json"), json("leagues/baseball/desk.json"));
const values = json(MLB_VALUES_FILE(2027)) as MlbValuesFile;
const moves = json("leagues/baseball/offseason-moves.json") as { bids?: PlannedBid[]; tenders?: { tender?: Array<{ expected?: number }> } };
const plan = moves.bids ?? [];
const planTenders = (moves.tenders?.tender ?? []).reduce((s, t) => s + (t.expected ?? 0), 0);
const market = arg("market");
if (market) config.marketFactor = Number(market);
const offers = ((json("leagues/baseball/trade-offers.json") as { offers?: RivalOffer[] }).offers ?? []) as RivalOffer[];

const t = buildRivalTracker({ now: new Date(), config, values, rosters, ...(desk ? { desk } : {}), plan, offers, planTenders });
for (const s of t.sections) {
  console.log(`\n## ${s.title}`);
  for (const l of s.lines) console.log(`- ${l}`);
}
if (t.push) console.log(`\n# push: ${t.push.title}\n${t.push.body}`);
const out = arg("json");
if (out) writeFileSync(out, JSON.stringify(t, null, 2));
