/**
 * Gwinnett's 2027 trade deadline plan on files (docs/BASEBALL-DEADLINE.md): the same `buildDeadlinePlan` the morning
 * run uses, on a roster read saved to disk, so a session can read the plan without the database, on any day.
 *
 *   pnpm baseball:deadline --rosters <file> [--desk <desk-read.json>] [--standings <standings.json>]
 *                          [--payroll <dollars>] [--as-of YYYY-MM-DD] [--json <out.json>]
 *
 * `--rosters`: a `baseball-league-rosters` payload or the project file `aaa-rosters-<date>.json` (as for
 * `pnpm baseball:rivals`). `--desk`: a `baseball-desk-read` payload (Gwinnett's newest roster, FODS's calendar).
 * `--standings`: FODS's standings as the desk stores them (`{ season, settled, rows }`), to read a posture in season.
 * `--payroll`: Gwinnett's FODS payroll for 2027 when the roster file is older than a change (the Woodruff restructure:
 * $202,873,067 on Dec 16 2026). `--as-of`: the day to read the plan on (the phase, the share of the season left).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { type DeadlineOffer, type MlbDynastyFile, MLB_DYNASTY_FILE, buildDeadlinePlan, parseDeadlineConfig } from "../packages/planner/src/mlb/deadline";
import type { BaseballDeskRead, BaseballStandings } from "../packages/planner/src/mlb/desk";
import type { RostersSnapshot } from "../packages/planner/src/mlb/rivals";
import { GWINNETT_MONEY_SOURCE, gwinnettMoney } from "../packages/rules/src/baseball-money";
import { MLB_VALUES_FILE, type MlbValuesFile } from "../packages/planner/src/mlb/strength";
import { fromProjectFile } from "./lib/baseball-roster-file";

const root = resolve(import.meta.dirname, "..");
const json = (p: string) => JSON.parse(readFileSync(resolve(root, p), "utf8")) as unknown;
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

const rostersPath = arg("rosters");
if (!rostersPath) {
  console.error("usage: pnpm baseball:deadline --rosters <file> [--desk <file>] [--standings <file>] [--payroll <$>] [--as-of YYYY-MM-DD] [--json <out>]");
  process.exit(2);
}
const rawRosters = JSON.parse(readFileSync(rostersPath, "utf8")) as Record<string, unknown>;
const rosters: RostersSnapshot = "meta" in rawRosters ? fromProjectFile(rawRosters as never) : (rawRosters as unknown as RostersSnapshot);
const deskPath = arg("desk");
let desk: BaseballDeskRead | undefined = deskPath ? (JSON.parse(readFileSync(deskPath, "utf8")) as BaseballDeskRead) : undefined;
const standingsPath = arg("standings");
if (standingsPath) desk = { ...(desk ?? { readAt: rosters.readAt, missed: [] }), standings: JSON.parse(readFileSync(standingsPath, "utf8")) as BaseballStandings };
const deskJson = json("leagues/baseball/desk.json") as { myTeam: { name: string } };
const payroll = arg("payroll");
if (payroll) {
  const me = rosters.teams.find((t) => t.team === deskJson.myTeam.name);
  if (me) me.financials = { ...me.financials, "Total Payroll": { ...(me.financials["Total Payroll"] ?? {}), "2027": Number(payroll) } };
  if (desk?.myTeam) desk.myTeam.financials = { ...desk.myTeam.financials, "Total Payroll": { ...(desk.myTeam.financials["Total Payroll"] ?? {}), "2027": Number(payroll) } };
}
// The offseason plan rides in as in the job: Kyle's `keep` list and the league's pitcher roles.
const parsed = parseDeadlineConfig(json("leagues/baseball/deadline-2027.json"), deskJson, json("leagues/baseball/offseason-2027.json"));
// The tax line and Kyle's allowance come from the offseason plan file, the one place they are written (audit H-14).
const inForce = gwinnettMoney(json(GWINNETT_MONEY_SOURCE), parsed.season);
const config = { ...parsed, money: { ...parsed.money, taxLine: inForce.taxLine, overMax: inForce.overMax } };
const values = json(MLB_VALUES_FILE(2027)) as MlbValuesFile;
const dynasty = json(MLB_DYNASTY_FILE(2027)) as MlbDynastyFile;
const moves = json("leagues/baseball/offseason-moves.json") as { bids?: Array<{ player: string; fodsId?: string; role?: string; years?: number; aav?: number }>; tenders?: { tender?: Array<{ expected?: number }> } };
const planTenders = (moves.tenders?.tender ?? []).reduce((s, t) => s + (t.expected ?? 0), 0);
const rivals = json("leagues/baseball/rivals.json") as { directions?: Record<string, { direction?: string }> };
const directions: Record<string, string> = {};
for (const o of (json("leagues/baseball/trade-offers.json") as { offers?: Array<{ team: string; teamDirection?: string }> }).offers ?? []) if (o.teamDirection) directions[o.team] = o.teamDirection;
for (const [team, d] of Object.entries(rivals.directions ?? {})) if (d.direction) directions[team] = d.direction;
const asOf = arg("as-of");
const now = asOf ? new Date(`${asOf}T17:00:00Z`) : new Date();

const t0 = Date.now();
const plan = buildDeadlinePlan({ now, config, values, dynasty, rosters, ...(desk ? { desk } : {}), directions, plan: moves.bids ?? [], planTenders });
for (const s of plan.sections) {
  console.log(`\n## ${s.title}`);
  for (const l of s.lines) console.log(`- ${l}`);
}
if (plan.push) console.log(`\n# push: ${plan.push.title}\n${plan.push.body}`);
const brief = (o: DeadlineOffer) => `${o.kind} ${o.team}: ${o.give.map((g) => g.name).join(" + ")} for ${o.get.map((g) => g.name).join(" + ")} (Gwinnett ${o.gwinnettGainM}, ${o.team} ${o.partnerGainM}, rest PAR ${Math.round(o.restPar)})`;
console.log(`\n# ${plan.buy.length} buy, ${plan.sell.length} sell, ${plan.pitch.length} pitched today; built in ${Date.now() - t0} ms`);
if (plan.turnedDown) console.log(`# turned down: ${JSON.stringify(plan.turnedDown)}`);
for (const o of plan.pitch) console.log(`  pitch: ${brief(o)}`);
const out = arg("json");
if (out) writeFileSync(out, JSON.stringify(plan, null, 2));
