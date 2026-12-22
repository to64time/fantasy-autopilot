/**
 * MV (docs/NBA-MARKET-VALUES.md → MV, pre-registered Dec 22 2026): market values fit on the league's own trades.
 *   pnpm backtest:nba:market [--trades fixtures/hawks/market/league-trades-2026-12-22.json]
 *                            [--fit fixtures/models/nba-dynasty-v1.json] [--out docs/backtest/nba-market.json] [--record]
 *                            [--write-fit fixtures/models/nba-market-v1.json --version nba-market-v1]
 * Without `--record`: the data checks only (the counts, today's values on each trade, which were seen before the
 * pre-registration). `--record` is the one scored run: the fit, each trade held out, the variants, the gates, written to
 * `--out`. `--write-fit` writes the chosen fit only when both gates passed (never over a live fit of the same version).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { type MarketFile, MV_STUDY, b0SideValue, runMv } from "@fa/backtest";
import type { DynastyFit } from "@fa/models";
import { versionRefusal } from "./lib/fit-guard";

const { values } = parseArgs({
  options: {
    trades: { type: "string", default: "fixtures/hawks/market/league-trades-2026-12-22.json" },
    fit: { type: "string", default: "fixtures/models/nba-dynasty-v1.json" },
    out: { type: "string", default: "docs/backtest/nba-market.json" },
    record: { type: "boolean", default: false },
    "write-fit": { type: "string" },
    version: { type: "string", default: "nba-market-v1" },
  },
});
const t0 = Date.now();
const inputs: Record<string, string> = {};
const read = (file: string) => {
  const buf = readFileSync(file);
  inputs[file] = createHash("sha256").update(buf).digest("hex");
  return JSON.parse(buf.toString("utf8"));
};
const file = read(values.trades!) as MarketFile;
const dynasty = read(values.fit!) as DynastyFit;
console.log(`MV: ${file.trades.length} trades, ${file.offers.length} DM answers (${values.trades}); dynasty fit ${dynasty.version}, season ${file.currentSeason}`);

if (!values.record) {
  // The data check: today's values on each trade (seen before the pre-registration), no fit.
  let s = 0;
  for (const t of file.trades) {
    const a = b0SideValue(t.sides[0], dynasty, file.currentSeason);
    const b = b0SideValue(t.sides[1], dynasty, file.currentSeason);
    const e = Math.log(a + MV_STUDY.eps) - Math.log(b + MV_STUDY.eps);
    s += Math.abs(e);
    console.log(`  ${t.id.padEnd(3)} B0 ${a.toFixed(2)} vs ${b.toFixed(2)} 1sts (ratio ${Math.exp(e).toFixed(2)})`);
  }
  console.log(`B0 mean |ln ratio| ${(s / file.trades.length).toFixed(3)}. Pass --record for the scored run.`);
  process.exit(0);
}

const r = runMv(file, dynasty, values.version!);
const f = (x: number, d = 3) => x.toFixed(d);
console.log(`B0 (today's values): mean |ln ratio| ${f(r.b0.meanAbs)}`);
for (const [name, m] of Object.entries(r.models))
  console.log(`${name.padEnd(10)} held out ${f(m.meanAbs)}; on all 18: k ${m.all.k.toExponential(3)}, R ${m.all.replacement}, α ${m.all.alpha}, P2 ${m.all.second}, c ${m.all.now}, λ ${m.all.salary} (loss ${f(m.all.loss)})`);
console.log(`variants: now ${f(r.selection.now.mean)} ± ${f(r.selection.now.se)} (${r.selection.now.beats ? "kept" : "not kept"}), salary ${f(r.selection.salary.mean)} ± ${f(r.selection.salary.se)} (${r.selection.salary.beats ? "kept" : "not kept"})${r.selection.both ? `, both ${f(r.selection.both.mean)} ± ${f(r.selection.both.se)}` : ""} → ${r.selection.chosen}`);
console.log(`G1 (trades held out): B0 − M ${f(r.g1.meanD)} vs SE ${f(r.g1.se)} → ${r.g1.pass ? "PASS" : "FAIL"}`);
console.log(`G2 (DM answers): M agrees with ${r.g2.agreeM} of ${r.offers}, B0 with ${r.g2.agreeB0} → ${r.g2.pass ? "PASS" : "FAIL"}`);
for (const o of r.g2.offers) console.log(`  ${o.id} ${o.kind.padEnd(5)} B0 gets ${f(o.b0.gets, 2)} gives ${f(o.b0.gives, 2)} ${o.b0.agrees ? "✓" : "✗"} | M gets ${f(o.m.gets, 2)} gives ${f(o.m.gives, 2)} ${o.m.agrees ? "✓" : "✗"}`);
console.log(`σ ${f(r.sigma)} → ask ×${r.range.ask.toFixed(2)}, walk-away ×${r.range.walkAway.toFixed(2)}; a 1st = ${f(r.firstPrice, 1)} points a game`);
for (const t of r.perTrade) console.log(`  ${t.id.padEnd(3)} B0 ${f(t.b0, 2)}  M ${f(t.m, 2)}  M held out ${f(t.mLoo, 2)}  ${t.line ?? ""}`);
console.log(`MV ${r.pass ? "PASSES" : "FAILS"} (${Date.now() - t0} ms)`);

mkdirSync(dirname(values.out!), { recursive: true });
writeFileSync(values.out!, `${JSON.stringify({ ...r, ranAt: new Date().toISOString(), inputs }, null, 2)}\n`);
console.log(`report -> ${values.out}`);

if (values["write-fit"]) {
  if (!r.pass) {
    console.error("not writing the fit: MV failed its gates");
    process.exit(1);
  }
  const target = values["write-fit"]!;
  const live = existsSync(target) ? (JSON.parse(readFileSync(target, "utf8")) as { version?: string }).version : undefined;
  const refusal = versionRefusal(values.version!, live);
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  const out = { ...r.fit, study: "MV", fitOn: { trades: values.trades, sha256: inputs[values.trades!], at: file.builtAt }, sigma: r.sigma, range: r.range, firstPrice: r.firstPrice };
  writeFileSync(target, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`fit -> ${target} (${values.version})`);
}
