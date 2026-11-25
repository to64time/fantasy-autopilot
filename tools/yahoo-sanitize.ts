/**
 * Turn a saved Yahoo page into a fixture and report what the parsers make of it.
 *   pnpm yahoo:sanitize path/to/saved.html [--kind team|players|add|drop|trades|review|propose] [--week 5] [--out <file>] [--keep-scripts]
 * `--kind` is guessed from the page when omitted: a page with #roster-edit-form is a team page, one with an
 * addplayer / dropplayer form is a confirmation page, one listing players with FA / W availability is the
 * available-players list, one with a propose-trade form is `propose`, one with accept / reject buttons is
 * `review`; `trades` is a team page saved while an offer is pending (pass --kind trades to report the offers).
 * Output defaults: team-6-wNN.html, players-wNN.html, add-wNN.html, drop-wNN.html, trades-wNN.html,
 * review-wNN.html, propose-wNN.html.
 * Blanks the crumb and other token-like values (see packages/connectors/yahoo/src/sanitize.ts), writes
 * the result only when no token-like value survived (else nothing is written and it exits 1), then runs
 * parseTeamPage / parseRosterForm / rosterFromTeamPage on it and prints the rows, the form's field and
 * control names, and anything the parsers could not read. Exits 1 if a token-like value survived or the
 * parsers found no roster. Review the output file before committing it: it still shows the team and
 * owner names.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { buildLineupBody, buildProposeBody, buildTransactionBody, decisionControl, parsePendingClaims, parsePlayersPage, parseProposeForm, parseRosterForm, parseTeamPage, parseTradeOffers, parseTradeReviewPage, parseTransactionForm, residualTokens, rosterFromTeamPage, sanitizeYahooPage, signedInIdentity } from "@fa/connector-yahoo";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    kind: { type: "string" },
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
const weekGuess = values.week ?? raw.match(/roster for week (\d{1,2})/)?.[1] ?? raw.match(/stat1=S_PW_(\d{1,2})/)?.[1] ?? "unknown";
const kind = values.kind ?? guessKind(raw);
if (!["team", "players", "add", "drop", "trades", "review", "propose"].includes(kind)) throw new Error(`--kind must be team, players, add, drop, trades, review or propose (got ${kind})`);
const wk = String(weekGuess).padStart(2, "0");
values.out ??= kind === "team" ? `fixtures/hypeseason/yahoo/team-6-w${wk}.html` : `fixtures/hypeseason/yahoo/${kind}-w${wk}.html`;
console.log(`page kind: ${kind}${values.kind ? "" : " (guessed; pass --kind to override)"}`);

function guessKind(html: string): string {
  if (/id="roster-edit-form"|action="[^"]*editroster/.test(html)) return "team";
  if (/<form[^>]*action="[^"]*addplayer/.test(html)) return "add";
  if (/<form[^>]*action="[^"]*dropplayer/.test(html)) return "drop";
  if (/<form[^>]*action="[^"]*proposetrade/.test(html)) return "propose";
  if (/<form[^>]*action="[^"]*trade/.test(html) && /value="[^"]*(Accept|Reject)/i.test(html)) return "review";
  if (/addplayer\?apid=|>\s*FA\s*<|>\s*W\s*\(/.test(html)) return "players";
  return "team";
}
const identity = [...signedInIdentity(raw), ...(values.blank ?? [])];
console.log(`blanking the signed-in identity: ${identity.map((s) => `${s.length} chars`).join(", ") || "none found"} (add --blank "<text>" for more)`);
const { html, removed } = sanitizeYahooPage(raw, { keepScripts: values["keep-scripts"], blankEmails: true, blankStrings: identity });
for (const r of removed) console.log(`  blanked ${r.kind}: ${r.count}`);
// The token check comes before the fixture exists (audit BUG-076): the page goes to a temporary file next to --out and
// is moved into place only when no token-like value survived; otherwise nothing is written (the report below still runs
// on the page in memory). With the saved page as the source, the page's own crumb anywhere in the output also stops it,
// whatever the markup around it (audit BUG-183).
const residual = residualTokens(html, raw);
if (residual.length) {
  console.error(`token-like values still present: ${residual.join(", ")}`);
  console.error(`NOT written: ${values.out} would carry them (blank them with --blank "<text>" or extend sanitize.ts)`);
} else {
  mkdirSync(dirname(values.out!), { recursive: true });
  const partial = `${values.out}.partial-${process.pid}`;
  try {
    writeFileSync(partial, html);
    renameSync(partial, values.out!);
  } finally {
    rmSync(partial, { force: true });
  }
  console.log(`wrote ${values.out} (${html.length} bytes, from ${raw.length})`);
}

if (kind === "players") {
  const list = parsePlayersPage(html);
  console.log(`\nparsePlayersPage: ${list.rows.length} rows, ${list.skipped.length} skipped, login ${list.loginRequired}`);
  for (const r of list.rows) console.log(`  ${r.key.padEnd(12)} ${r.name.padEnd(24)} ${(r.teamLabel ?? "").padEnd(4)} ${(r.position ?? "").padEnd(6)} ${(r.status || "-").padEnd(4)} avail=${r.availability}${r.waiverNote ? ` (${r.waiverNote})` : ""}${r.owner ? ` owner=${r.owner}` : ""} add=${r.addUrl ? r.addUrl.replace(/^https?:\/\/[^/]+/, "") : "-"} apid=${r.addId ?? "-"} proj=${r.projected ?? "-"}`);
  for (const sk of list.skipped) console.log(`  skipped: ${sk.slice(0, 120)}`);
  const unknown = list.rows.filter((r) => r.availability === "unknown");
  if (unknown.length) console.log(`  rows whose availability could not be read: ${unknown.map((r) => r.name).join(", ")}`);
  const noAdd = list.rows.filter((r) => r.availability !== "owned" && !r.addId);
  if (noAdd.length) console.log(`  available rows without an addplayer link (the connector would fall back to addPlayerUrl): ${noAdd.length}`);
  if (residual.length || !list.rows.length) process.exit(1);
  process.exit(0);
}
if (kind === "add" || kind === "drop") {
  const form = parseTransactionForm(html);
  if (!form) {
    console.log(`\nparseTransactionForm: no ${kind} form found (addplayer / dropplayer action, or a form with apid / dpid / crumb inputs)`);
    process.exit(1);
  }
  console.log(`\nparseTransactionForm: action=${form.action ?? "?"} method=${form.method} submit=${form.submit ? `${form.submit.name}=${JSON.stringify(form.submit.value)}` : "none"}`);
  for (const f of form.fields) console.log(`  field ${f.name} = ${f.value === "" ? '""' : f.name.toLowerCase().includes("crumb") ? "<non-empty!>" : JSON.stringify(f.value)}`);
  console.log(`  ${form.dropChoices.length} drop choices`);
  for (const c of form.dropChoices) console.log(`  choice ${c.name}=${c.value} key=${c.key}${c.checked ? " (checked)" : ""}`);
  const none = buildTransactionBody(form, {});
  console.log(`  body with no drop: ok=${none.ok}${none.problems.length ? ` problems=${JSON.stringify(none.problems)}` : ""}`);
  const claims = parsePendingClaims(html);
  if (claims.length) console.log(`  pending claims on this page: ${claims.join(", ")}`);
  if (residual.length) process.exit(1);
  process.exit(0);
}

if (kind === "review") {
  const review = parseTradeReviewPage(html, { leagueId: values.league === "hypeseason" ? "751011" : values.league!, myTeam: 6 });
  if (!review) {
    console.log("\nparseTradeReviewPage: no trade form with accept / reject buttons found");
    process.exit(1);
  }
  console.log(`\nparseTradeReviewPage: action=${review.action ?? "?"} method=${review.method}`);
  for (const f of review.fields) console.log(`  field ${f.name} = ${f.value === "" ? '""' : f.name.toLowerCase().includes("crumb") ? "<non-empty!>" : JSON.stringify(f.value)}`);
  console.log(`  players: ${review.players.map((k) => `${k} (${review.names[k] ?? "?"})`).join(", ") || "none"}`);
  console.log(`  other teams linked: ${review.otherTeams.map((t) => `${t.team} ${t.name}`).join(", ") || "none"}`);
  for (const b of review.submits) console.log(`  button ${b.name}=${JSON.stringify(b.value)} label=${JSON.stringify(b.label)}`);
  console.log(`  accept control: ${JSON.stringify(decisionControl(review, "accept")?.label ?? "NOT FOUND")}, reject control: ${JSON.stringify(decisionControl(review, "reject")?.label ?? "NOT FOUND")}`);
  if (residual.length) process.exit(1);
  process.exit(0);
}
if (kind === "propose") {
  const form = parseProposeForm(html);
  if (!form) {
    console.log("\nparseProposeForm: no propose-trade form found");
    process.exit(1);
  }
  console.log(`\nparseProposeForm: action=${form.action ?? "?"} method=${form.method} note field=${form.noteField ?? "none"}`);
  for (const f of form.fields) console.log(`  field ${f.name} = ${f.value === "" ? '""' : f.name.toLowerCase().includes("crumb") ? "<non-empty!>" : JSON.stringify(f.value)}`);
  console.log(`  ${form.choices.length} player choices`);
  for (const c of form.choices) console.log(`  choice ${c.control.name}=${c.control.value} key=${c.key} ${c.name}${c.checked ? " (checked)" : ""}`);
  for (const b of form.submits) console.log(`  button ${b.name}=${JSON.stringify(b.value)} label=${JSON.stringify(b.label)}`);
  const none = buildProposeBody(form, { players: [] });
  console.log(`  empty body: ok=${none.ok}${none.problems.length ? ` problems=${JSON.stringify(none.problems)}` : ""}`);
  if (residual.length || !form.choices.length) process.exit(1);
  process.exit(0);
}

const page = parseTeamPage(html);
console.log(`\nparseTeamPage: ${page.rows.length} rows, ${page.skipped.length} skipped, week ${page.week ?? "?"}, title ${JSON.stringify(page.teamName ?? "")}, login ${page.loginRequired}`);
for (const r of page.rows) console.log(`  ${r.slot.padEnd(4)} ${r.key.padEnd(12)} ${r.name.padEnd(24)} ${(r.teamLabel ?? "").padEnd(4)} ${(r.position ?? "").padEnd(6)} ${(r.status || "-").padEnd(4)} opp=${r.opponent ?? "?"} pts=${r.points ?? "-"} proj=${r.projected ?? "-"}${r.bye ? " bye" : ""}${r.locked ? " LOCKED" : ""}`);
for (const s of page.skipped) console.log(`  skipped: ${s.slice(0, 120)}`);

const claims = parsePendingClaims(html);
console.log(`parsePendingClaims: ${claims.length ? claims.join(", ") : "none"}`);
const offers = parseTradeOffers(html, { leagueId: values.league === "hypeseason" ? "751011" : values.league!, myTeam: 6, myKeys: page.rows.map((r) => r.key) });
console.log(`parseTradeOffers: ${offers.offers.length} offer(s), ${offers.skipped.length} block(s) without players`);
for (const o of offers.offers) console.log(`  offer key=${o.key ?? "-"} team=${o.otherTeam ?? "?"} ${o.otherTeamName ?? ""} give=${o.give.join(",") || "-"} get=${o.get.join(",") || "-"} review=${o.reviewUrl ? o.reviewUrl.replace(/^https?:\/\/[^/]+/, "") : "NONE"}\n    ${o.text.slice(0, 160)}`);
if (kind === "trades" && !offers.offers.length) console.error("  no trade offer found on this page: is one pending? (the block's markup may differ; see parseTradeOffers)");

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

if (residual.length || !page.rows.length || (kind === "trades" && !offers.offers.length)) process.exit(1);
