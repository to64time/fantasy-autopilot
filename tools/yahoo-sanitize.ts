/**
 * Turn a saved Yahoo team page into a fixture and report what the parsers make of it.
 *   pnpm yahoo:sanitize path/to/saved.html [--week 5] [--out fixtures/hypeseason/yahoo/team-6-w05.html] [--keep-scripts]
 * Blanks the crumb and other token-like values (see packages/connectors/yahoo/src/sanitize.ts), writes
 * the result, then runs parseTeamPage / parseRosterForm / rosterFromTeamPage on it and prints the rows,
 * the form's field and control names, and anything the parsers could not read. Exits 1 if a token-like
 * value survived or the parsers found no roster. Review the output file before committing it: it
 * still shows the team and owner names.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { buildLineupBody, parseRosterForm, parseTeamPage, residualTokens, rosterFromTeamPage, sanitizeYahooPage, signedInIdentity } from "@fa/connector-yahoo";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    week: { type: "string" },
    season: { type: "string", default: "2026" },
    league: { type: "string", default: "hypeseason" },
    "keep-scripts": { type: "boolean", default: false },
    blank: { type: "string", multiple: true, default: [] },
  },
});
const input = positionals[0];
if (!input || !existsSync(input)) throw new Error("usage: pnpm yahoo:sanitize <saved.html> [--out file] [--week N]");

const raw = readFileSync(input, "utf8");
const weekGuess = values.week ?? raw.match(/roster for week (\d{1,2})/)?.[1] ?? "unknown";
values.out ??= `fixtures/hypeseason/yahoo/team-6-w${String(weekGuess).padStart(2, "0")}.html`;
const identity = [...signedInIdentity(raw), ...(values.blank ?? [])];
console.log(`blanking the signed-in identity: ${identity.map((s) => `${s.length} chars`).join(", ") || "none found"} (add --blank "<text>" for more)`);
const { html, removed } = sanitizeYahooPage(raw, { keepScripts: values["keep-scripts"], blankEmails: true, blankStrings: identity });
mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, html);
console.log(`wrote ${values.out} (${html.length} bytes, from ${raw.length})`);
for (const r of removed) console.log(`  blanked ${r.kind}: ${r.count}`);
const residual = residualTokens(html);
if (residual.length) console.error(`token-like values still present: ${residual.join(", ")}`);

const page = parseTeamPage(html);
console.log(`\nparseTeamPage: ${page.rows.length} rows, ${page.skipped.length} skipped, week ${page.week ?? "?"}, title ${JSON.stringify(page.teamName ?? "")}, login ${page.loginRequired}`);
for (const r of page.rows) console.log(`  ${r.slot.padEnd(4)} ${r.key.padEnd(12)} ${r.name.padEnd(24)} ${(r.teamLabel ?? "").padEnd(4)} ${(r.position ?? "").padEnd(6)} ${(r.status || "-").padEnd(4)} opp=${r.opponent ?? "?"} pts=${r.points ?? "-"} proj=${r.projected ?? "-"}${r.bye ? " bye" : ""}${r.locked ? " LOCKED" : ""}`);
for (const s of page.skipped) console.log(`  skipped: ${s.slice(0, 120)}`);

const form = parseRosterForm(html);
if (!form) console.log("\nparseRosterForm: no #roster-edit-form / editroster form found");
else {
  console.log(`\nparseRosterForm: action=${form.action ?? "?"} method=${form.method} submit=${form.submit.name}=${JSON.stringify(form.submit.value)}`);
  for (const f of form.fields) console.log(`  field ${f.name} = ${f.value === "" ? '""' : f.name.toLowerCase().includes("crumb") ? "<non-empty!>" : JSON.stringify(f.value)}`);
  console.log(`  ${form.controls.length} slot controls`);
  for (const c of form.controls) console.log(`  control ${c.name.padEnd(18)} key=${c.key.padEnd(12)} current=${c.current.padEnd(5)} options=${c.options.map((o) => (o.value === o.label ? o.value : `${o.value}(${o.label})`)).join(",")}`);
  const unchanged = buildLineupBody(form, new Map(page.rows.filter((r) => !r.locked).map((r) => [r.key, r.slot])));
  console.log(`  identity body: ok=${unchanged.ok} moves=${unchanged.moves.length} problems=${unchanged.problems.length}`);
  for (const p of unchanged.problems) console.log(`    ${p}`);
  const keyed = new Set(form.controls.map((c) => c.key));
  const missing = page.rows.filter((r) => !r.locked && !keyed.has(r.key)).map((r) => r.name);
  if (missing.length) console.log(`  rows without a control although not locked: ${missing.join(", ")}`);
}

const week = values.week ? Number(values.week) : page.week;
if (week) {
  const season = Number(values.season);
  const ruleset = requireRuleset(JSON.parse(readFileSync(`leagues/${values.league}/ruleset.v1.json`, "utf8")));
  const index = indexFromCrosswalkFile(fixtureCrosswalkPath(season));
  const snap = rosterFromTeamPage({ leagueId: values.league!, period: { season, week }, rows: page.rows, ruleset, index });
  console.log(`\nrosterFromTeamPage: ok=${snap.ok} players=${snap.players.length} unresolved=${snap.unresolved.length}`);
  for (const u of snap.unresolved) console.log(`  unresolved: ${JSON.stringify(u)}`);
  for (const v of snap.violations) console.log(`  ${v.severity}: ${JSON.stringify(v)}`);
} else console.log("\nweek unknown: pass --week N to validate the roster against the ruleset");

if (residual.length || !page.rows.length) process.exit(1);
