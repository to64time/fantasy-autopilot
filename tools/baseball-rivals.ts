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
import type { BaseballDeskRead } from "../packages/planner/src/mlb/desk";
import { type PlannedBid, type RivalOffer, type RostersSnapshot, buildRivalTracker, parseRivalsConfig } from "../packages/planner/src/mlb/rivals";
import { GWINNETT_MONEY_SOURCE, gwinnettMoney } from "../packages/rules/src/baseball-money";
import { MLB_VALUES_FILE, type MlbValuesFile, parsePitcherRoles, withPitcherRoles } from "../packages/planner/src/mlb/strength";
import { fromProjectFile, rolloverLog } from "./lib/baseball-roster-file";
import { numberArg } from "./lib/cli-args";

const root = resolve(import.meta.dirname, "..");
const json = (p: string) => JSON.parse(readFileSync(resolve(root, p), "utf8")) as unknown;
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

const rostersPath = arg("rosters");
if (!rostersPath) {
  console.error("usage: pnpm baseball:rivals --rosters <file> [--desk <file>] [--json <out>]");
  process.exit(2);
}
const rawRosters = JSON.parse(readFileSync(rostersPath, "utf8")) as Record<string, unknown>;
const rosters: RostersSnapshot = "meta" in rawRosters ? fromProjectFile(rawRosters as never) : (rawRosters as unknown as RostersSnapshot);
const deskPath = arg("desk");
const desk = deskPath ? (JSON.parse(readFileSync(deskPath, "utf8")) as BaseballDeskRead) : "meta" in rawRosters ? rolloverLog(rosters) : undefined;
// The tax line and Kyle's allowance come from the offseason plan file, the one place they are written (audit H-14).
const config = parseRivalsConfig(json("leagues/baseball/rivals.json"), json("leagues/baseball/desk.json"), gwinnettMoney(json(GWINNETT_MONEY_SOURCE), 2027));
// A pitcher the league counts in one role fills only that role's slots, as in the job (Justin's answer 4, Dec 29 2026).
const values = withPitcherRoles(json(MLB_VALUES_FILE(2027)) as MlbValuesFile, parsePitcherRoles(json("leagues/baseball/offseason-2027.json")));
const moves = json("leagues/baseball/offseason-moves.json") as { bids?: PlannedBid[]; tenders?: { tender?: Array<{ expected?: number }> } };
const plan = moves.bids ?? [];
const planTenders = (moves.tenders?.tender ?? []).reduce((s, t) => s + (t.expected ?? 0), 0);
const market = arg("market");
// A share of the market above 0 (audit H-27): "abc" was NaN in every rival's free-agent reach.
if (market !== undefined) config.marketFactor = numberArg("market", market, { min: 0.01, max: 10 });
const offers = ((json("leagues/baseball/trade-offers.json") as { offers?: RivalOffer[] }).offers ?? []) as RivalOffer[];

const t = buildRivalTracker({ now: new Date(), config, values, rosters, ...(desk ? { desk } : {}), plan, offers, planTenders });
for (const s of t.sections) {
  console.log(`\n## ${s.title}`);
  for (const l of s.lines) console.log(`- ${l}`);
}
if (t.push) console.log(`\n# push: ${t.push.title}\n${t.push.body}`);
const out = arg("json");
if (out) writeFileSync(out, JSON.stringify(t, null, 2));
