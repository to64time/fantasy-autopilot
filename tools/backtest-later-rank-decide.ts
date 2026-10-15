/**
 * The later-week rank study's decision (docs/MODEL.md → "The later-week rank — deep dive (round 2 item 10)"): P1 from the
 * per-player report, P2 from the merged roster report (drop-ordering ρ) and its rescore (G1s, G2q), then the selection
 * rule, exactly as pre-registered. The roster tool's own printed gate and `selected` are not the decision; this is.
 *   pnpm backtest:later-rank:decide [--p1 docs/backtest/later-rank.json] [--roster docs/backtest/later-rank-roster.json]
 *     [--rescore docs/backtest/later-rank-roster-rescore.json] [--out docs/backtest/later-rank-decision.json]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { type LaterRankReport, type RescoreReport, type RosterStudyReport, decideLaterRank } from "@fa/backtest";

const { values } = parseArgs({
  options: {
    p1: { type: "string", default: "docs/backtest/later-rank.json" },
    roster: { type: "string", default: "docs/backtest/later-rank-roster.json" },
    rescore: { type: "string", default: "docs/backtest/later-rank-roster-rescore.json" },
    out: { type: "string", default: "docs/backtest/later-rank-decision.json" },
  },
});
const p1 = JSON.parse(readFileSync(values.p1!, "utf8")) as LaterRankReport;
const roster = JSON.parse(readFileSync(values.roster!, "utf8")) as RosterStudyReport;
const rescore = JSON.parse(readFileSync(values.rescore!, "utf8")) as RescoreReport;
const rho = Object.fromEntries(Object.entries(roster.pooled.valuations).map(([v, m]) => [v, m!.M4.spearman]));
const g1s = Object.fromEntries(Object.entries(rescore.pooled).map(([v, x]) => [v, x.G1s]));
const g2q = Object.fromEntries(Object.entries(rescore.pooled).map(([v, x]) => [v, x.G2q]));
const decision = decideLaterRank(p1, { rho, g1s, g2q });
// Reported beside the decision: the level-broken flag (|M1 bias| > 0.15 in any season) and R-e's guardrail flag.
const levelBroken = Object.fromEntries(Object.keys(roster.pooled.valuations).map((v) => [v, Object.entries(roster.perSeason).filter(([, m]) => Math.abs(m.valuations[v as keyof typeof m.valuations]?.M1.bias ?? 0) > 0.15).map(([s]) => s)]));
const out = { ...decision, levelBroken, guardrailFlag: p1.guardrailFlag };
writeFileSync(values.out!, `${JSON.stringify(out, null, 1)}\n`);
console.log(`level-broken seasons (|M1 bias| > 0.15): ${Object.entries(levelBroken).map(([v, s]) => `${v} ${s.join(",") || "none"}`).join(" · ")}`);
console.log(`guardrail flag (R-e): ${Object.entries(p1.guardrailFlag ?? {}).map(([a, g]) => `${a} ${g.flagged ? `FLAGGED (${g.worseSeasons.join(",")})` : "ok"}`).join(" · ")}`);
for (const [arm, a] of Object.entries(decision.arms)) {
  console.log(`${arm}: P1 ${a.p1 ? "pass" : "FAIL"}${a.lagP1 !== undefined ? ` (lagged ${a.lagP1 ? "pass" : "FAIL"})` : ""}, P2 ${a.p2 ? "pass" : "FAIL"}`);
  for (const [k, c] of Object.entries(a.p2Clauses)) console.log(`   ${k} ${c.pass ? "ok  " : "FAIL"} ${c.detail}`);
}
for (const r of decision.reasons) console.log(r);
console.log(decision.selected ? `selected: ${decision.selected}` : "selected: none (L0 stays)");
console.log(`\nwrote ${values.out}`);
