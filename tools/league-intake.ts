/**
 * The league intake check (docs/LEAGUE-INTAKE.md).
 *   pnpm league:intake [leagues/baseball/intake.json] [--promote leagues/baseball/ruleset.v1.json]
 *   pnpm league:intake --ruleset leagues/hawks/ruleset.v1.json --text cba-2026-27=leagues/hawks/cba/<file>.txt
 * Prints how far the intake is (answered, in doubt, for the commissioner, unknown, by section), what still blocks a
 * ruleset, the questions for the commissioner, and every problem: a source not listed, an answer of the wrong shape, a
 * quote not found word for word in its source's text (sources with a `textPath`, .txt or .md, are read). Exit 1 on an
 * error. `--promote` writes the draft ruleset once every required field is answered (Kyle accepts it by setting
 * status "accepted"). `--ruleset` checks an existing ruleset's quotes instead, with `--text id=path` for each source's
 * text.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { type IntakeReport, LeagueIntake, checkIntake, promoteIntake, quoteMatch, requireRuleset, type SourceRef } from "@fa/rules";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    promote: { type: "string" },
    ruleset: { type: "string" },
    text: { type: "string", multiple: true, default: [] },
    json: { type: "boolean", default: false },
  },
});

const readText = (path: string): string | undefined => {
  if (!/\.(txt|md)$/i.test(path) || !existsSync(path)) return undefined;
  return readFileSync(path, "utf8");
};
const extraTexts = new Map<string, string>();
for (const t of values.text ?? []) {
  const [id, path] = t.split("=");
  if (!id || !path) throw new Error(`--text ${t}: write it as <source id>=<path>`);
  const text = readText(path);
  if (text === undefined) throw new Error(`--text ${t}: no .txt or .md file there`);
  extraTexts.set(id, text);
}

if (values.ruleset) {
  // An existing ruleset: every quote of a source with a text, matched.
  const rs = requireRuleset(JSON.parse(readFileSync(values.ruleset, "utf8")));
  const refs: Array<[string, SourceRef]> = [];
  const walk = (x: unknown, path: string) => {
    if (Array.isArray(x)) x.forEach((v, i) => walk(v, `${path}[${i}]`));
    else if (x && typeof x === "object") {
      const o = x as Record<string, unknown>;
      if (typeof o.source === "string" && typeof o.quote === "string") refs.push([path, o as unknown as SourceRef]);
      for (const [k, v] of Object.entries(o)) walk(v, path ? `${path}.${k}` : k);
    }
  };
  walk(rs, "");
  let checked = 0;
  let missing = 0;
  for (const [path, ref] of refs) {
    const text = extraTexts.get(ref.source);
    if (text === undefined) continue;
    checked++;
    const m = quoteMatch(ref.quote!, text);
    if (m === "missing") {
      missing++;
      console.log(`NOT FOUND  ${path} (${ref.source}${ref.locator ? `, ${ref.locator}` : ""}): "${ref.quote!.slice(0, 140)}"`);
    }
  }
  console.log(`${values.ruleset}: ${refs.length} quotes, ${checked} with a text, ${checked - missing} found word for word, ${missing} not.`);
  process.exit(missing ? 1 : 0);
}

const file = positionals[0] ?? "leagues/baseball/intake.json";
const intake = LeagueIntake.parse(JSON.parse(readFileSync(file, "utf8")));
const texts = new Map(extraTexts);
for (const s of intake.sources) {
  if (!s.textPath || texts.has(s.id)) continue;
  const t = readText(s.textPath);
  if (t !== undefined) texts.set(s.id, t);
}
const report: IntakeReport = checkIntake(intake, texts);

if (values.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const total = intake.fields.length;
  console.log(`${file} (${intake.leagueId}, ${intake.sport}${intake.template ? ", template" : ""}): ${report.counts.answered} answered, ${report.counts.doubt} in doubt, ${report.counts["ask-commissioner"]} for the commissioner, ${report.counts.unknown} unknown, of ${total}.`);
  const sections = [...new Set(intake.fields.map((f) => f.section))];
  for (const sec of sections) {
    const fs = intake.fields.filter((f) => f.section === sec);
    console.log(`  ${sec}: ${fs.filter((f) => f.status !== "unknown").length}/${fs.length}`);
  }
  if (report.blocking.length) {
    console.log(`\nStill blocking a ruleset (${report.blocking.length} required, unknown):`);
    for (const b of report.blocking) console.log(`  - ${b.id}: ${b.question}`);
  }
  if (report.forCommissioner.length) {
    console.log(`\nFor the commissioner (${report.forCommissioner.length}):`);
    for (const q of report.forCommissioner) console.log(`  - ${q.id} (${q.status}): ${q.question}`);
  }
  console.log(`\nQuotes: ${report.quotes.found} of ${report.quotes.checked} found word for word; ${report.quotes.unchecked} without a text to check.`);
  for (const i of report.issues) console.log(`${i.severity === "error" ? "ERROR" : "warn "}  ${i.code}${i.field ? ` (${i.field})` : ""}: ${i.message}`);
}

if (values.promote) {
  const res = promoteIntake(intake, texts);
  if (!res.ruleset) {
    console.log(`\nNot promoted: ${res.missing.length ? `still unknown: ${res.missing.join(", ")}` : "fix the errors above first"}.`);
    process.exit(1);
  }
  writeFileSync(values.promote, `${JSON.stringify(res.ruleset, null, 2)}\n`);
  console.log(`\nWrote the draft ruleset to ${values.promote} (status draft; ${res.ruleset.provisions.length} provisions). Kyle accepts it by setting status "accepted".`);
}
process.exit(report.ok ? 0 : 1);
