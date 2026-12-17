/**
 * The daily GM session's last step before it submits (docs/GM-SESSION.md → Submit): check the output file with the
 * worker's own schema and print the one SQL statement that hands it over (Supabase `execute_sql`). Nothing is written
 * here; the worker's intake checks every reply again against the stored talk and grades every trade.
 *   pnpm gm:check <output.json> [--day YYYY-MM-DD] [--sql <file>]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { boundGmTimes, gmSubmitSql, parseGmSession } from "@fa/planner/nba-gm-session";
import { pacificDay } from "@fa/planner";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const file = process.argv[2];
if (!file || file.startsWith("--")) {
  console.error("usage: pnpm gm:check <output.json> [--day YYYY-MM-DD] [--sql <file>]");
  process.exit(2);
}
let raw: unknown;
try {
  raw = JSON.parse(readFileSync(file, "utf8"));
} catch (e) {
  console.error(`not JSON: ${(e as Error).message}`);
  process.exit(1);
}
const { session, errors } = parseGmSession(raw);
if (!session) {
  console.error("REFUSED, fix these and run it again:");
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
// The worker's own bounds on the two times (it has the stored talk too): a future time is fixed here, not there.
const times = boundGmTimes(session, new Date());
if (times.refuse.length || times.notes.length) {
  console.error("REFUSED, fix these and run it again:");
  for (const e of [...times.refuse, ...times.notes]) console.error(`  - ${e}`);
  process.exit(1);
}
const replies = session.conversations.filter((c) => c.reply);
console.error(`OK: ${session.conversations.length} conversation(s), ${replies.length} repl${replies.length === 1 ? "y" : "ies"}, ${session.rulings.length} ruling(s), read through ${session.readThrough}.`);
for (const c of replies) console.error(`  ${c.team ?? c.conv} [${c.reply!.kind}] "${c.reply!.text}"${c.reply!.give.length ? ` (give ${c.reply!.give.join(" + ")}; get ${c.reply!.get.join(" + ")})` : ""}`);
const sql = gmSubmitSql(session, arg("day") ?? pacificDay(new Date()));
const out = arg("sql");
if (out) {
  writeFileSync(out, sql);
  console.error(`SQL written to ${out}: pass it whole to execute_sql.`);
} else console.log(sql);
