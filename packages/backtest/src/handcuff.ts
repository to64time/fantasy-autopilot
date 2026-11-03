/**
 * The handcuff study (docs/MODEL.md → A-i, A4): when a lead running back sits, how much of his
 * usual production does his backup pick up? Pairs are built from the PREVIOUS week's consensus page
 * (the two best-ranked RBs of an NFL team, the lead in the startable tier and active in W-1), so the
 * pair is fixed before the lead sits; the observation in W is lead out (did not appear while the
 * team played) or in, with both players' points under the league's scoring. The fit (`@fa/models`
 * `fitHandcuff`) pools pairs with a prior; this module reports it per season beside ATMFL's numbers.
 */
import { HANDCUFF_PRIOR, type HandcuffPair, type HandcuffPosition, type HandcuffPositionShare, type HandcuffShare, eligiblePair, fitHandcuff, fitHandcuffPosition, pairShare, tierOf } from "@fa/models";
import type { Ruleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";
import { playerTeamAt } from "./availability";
import { type Loaded, type SeasonData, targetLastWeek } from "./load";

interface PairAcc {
  season: number;
  team: string;
  lead: string;
  backup: string;
  leadIn: number[];
  backupIn: number[];
  backupOut: number[];
}

/**
 * One pair per (season, team, lead, backup) accumulated over the weeks W where the W-1 page ranks
 * both: lead = the team's best-ranked player at the position on the W-1 page, in the startable tier
 * and in the W-1 box score; backup = the team's second-best. Week W counts when the team plays; the
 * lead is "out" when he does not appear. Points are the league's scoring of the box score (0 when
 * absent). The same lead with a different backup is a different pair.
 */
export function handcuffPairs(s: SeasonData, ruleset: Ruleset, position: HandcuffPosition = "RB"): HandcuffPair[] {
  const acc = new Map<string, PairAcc>();
  const points = (id: string, week: number): number => {
    const f = s.byWeek.get(week)?.get(id);
    return f?.played ? scoreStatLine(ruleset, f.position, f.stats).total : 0;
  };
  // No week past the fantasy season's last (audit BUG-036: a lead resting in week 18 is no fantasy-week absence).
  const last = targetLastWeek(s);
  for (const w of s.weeks) {
    if (w < 2 || w > last) continue;
    const page = s.ecr.get(w - 1);
    if (!page) continue;
    const byTeam = new Map<string, { id: string; ecr: number }[]>();
    for (const [id, r] of page) {
      if (r.position !== position) continue;
      const team = s.byWeek.get(w - 1)?.get(id)?.team ?? playerTeamAt(s, id, w - 1);
      if (!team) continue;
      if (!byTeam.has(team)) byTeam.set(team, []);
      byTeam.get(team)!.push({ id, ecr: r.ecr });
    }
    for (const [team, list] of byTeam) {
      if (list.length < 2) continue;
      list.sort((a, b) => a.ecr - b.ecr);
      const [lead, backup] = [list[0]!, list[1]!];
      if (tierOf(position, lead.ecr) !== "start") continue;
      if (!s.byWeek.get(w - 1)?.get(lead.id)?.played) continue;
      if (!s.teamGames.has(`${s.season}|${w}|${team}`)) continue;
      // The pair's team in week W must still be this one for both (a trade breaks the pair).
      const leadTeamNow = s.byWeek.get(w)?.get(lead.id)?.team;
      const backupTeamNow = s.byWeek.get(w)?.get(backup.id)?.team;
      if ((leadTeamNow && leadTeamNow !== team) || (backupTeamNow && backupTeamNow !== team)) continue;
      const key = `${s.season}|${team}|${lead.id}|${backup.id}`;
      if (!acc.has(key)) acc.set(key, { season: s.season, team, lead: lead.id, backup: backup.id, leadIn: [], backupIn: [], backupOut: [] });
      const p = acc.get(key)!;
      const leadPlayed = !!s.byWeek.get(w)?.get(lead.id)?.played;
      if (leadPlayed) {
        p.leadIn.push(points(lead.id, w));
        p.backupIn.push(points(backup.id, w));
      } else {
        p.backupOut.push(points(backup.id, w));
      }
    }
  }
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : NaN);
  return [...acc.values()].map((p) => ({
    season: p.season,
    team: p.team,
    lead: p.lead,
    backup: p.backup,
    leadInWeeks: p.leadIn.length,
    leadOutWeeks: p.backupOut.length,
    leadMean: mean(p.leadIn),
    backupInMean: mean(p.backupIn),
    backupOut: p.backupOut,
  }));
}

export interface HandcuffReport {
  trainSeasons: number[];
  testSeasons: number[];
  prior: number;
  shrink: number;
  /** The fit on the training seasons (what would ship for RB; QB reported only). */
  fitted: HandcuffShare;
  /** The same estimate on the test seasons alone, beside the fit's prediction (the check). */
  test: Record<HandcuffPosition, HandcuffPositionShare>;
  /** Per-pair rows on the training and the test seasons (eligible pairs only), with each pair's own share. */
  pairs: Record<HandcuffPosition, { train: (HandcuffPair & { share: number })[]; test: (HandcuffPair & { share: number })[]; candidates: { train: number; test: number } }>;
  /** ATMFL's 2025 numbers (its own construct: projection-based pairs). */
  atmfl: Record<HandcuffPosition, { mean: number; median: number; nPairs: number }>;
  /** A4, as pre-registered: pooled RB share in [0.15, 0.45] with the same sign in every training season; QB below 0.15. */
  checks: { rbInBand: boolean; sameSignEverySeason: boolean; qbBelow: boolean; pass: boolean };
  notes: string[];
}

export const ATMFL_HANDCUFF_2025: HandcuffReport["atmfl"] = { RB: { mean: 0.3746084035534453, median: 0.216848673946958, nPairs: 33 }, QB: { mean: 0.11978446492160265, median: 0, nPairs: 43 } };

export function evaluateHandcuff(data: Loaded, trainSeasons: number[], testSeasons: number[], opts: { prior?: number; shrink?: number; seed?: number } = {}): HandcuffReport {
  const all = (seasons: number[], pos: HandcuffPosition) => seasons.flatMap((s) => handcuffPairs(data.seasons.get(s)!, data.ruleset, pos));
  const train = { RB: all(trainSeasons, "RB"), QB: all(trainSeasons, "QB") };
  const test = { RB: all(testSeasons, "RB"), QB: all(testSeasons, "QB") };
  const fitted = fitHandcuff({ RB: train.RB, QB: train.QB }, opts);
  const testFit = { RB: fitHandcuffPosition(test.RB, { ...opts, prior: fitted.prior, shrink: fitted.shrink }), QB: fitHandcuffPosition(test.QB, { ...opts, prior: fitted.prior, shrink: fitted.shrink }) };
  const withShare = (pairs: HandcuffPair[]) => pairs.filter(eligiblePair).map((p) => ({ ...p, share: pairShare(p) }));
  const rb = fitted.RB;
  const seasons = Object.values(rb.perSeason);
  const sign = Math.sign(rb.raw);
  const checks = {
    rbInBand: rb.share >= 0.15 && rb.share <= 0.45,
    sameSignEverySeason: seasons.length > 0 && seasons.every((s) => Math.sign(s.raw) === sign && s.n > 0),
    qbBelow: (fitted.QB?.share ?? 0) < 0.15,
    pass: false,
  };
  checks.pass = checks.rbInBand && checks.sameSignEverySeason;
  const notes = [
    "Pairs: the two best-ranked players at the position of an NFL team on the previous week's consensus page, the lead in the startable tier and in the previous week's box score; week W counts when the team plays; lead out = did not appear.",
    `Share = Σ over lead-out weeks of (backup points − backup lead-in mean) / Σ over lead-out weeks of the lead's lead-in mean; pairs with ≥ 2 lead-in and ≥ 1 lead-out weeks and lead mean > 5; pooled with a ${opts.prior ?? HANDCUFF_PRIOR} prior and ${fitted.shrink} pseudo-pairs; ci90 = bootstrap over pairs.`,
    "ATMFL's row is its own 2025 construct (pairs by projection, in-sample), a reference only.",
  ];
  return {
    trainSeasons,
    testSeasons,
    prior: fitted.prior,
    shrink: fitted.shrink,
    fitted,
    test: testFit,
    pairs: { RB: { train: withShare(train.RB), test: withShare(test.RB), candidates: { train: train.RB.length, test: test.RB.length } }, QB: { train: withShare(train.QB), test: withShare(test.QB), candidates: { train: train.QB.length, test: test.QB.length } } },
    atmfl: ATMFL_HANDCUFF_2025,
    checks,
    notes,
  };
}

export function describeHandcuff(r: HandcuffReport): string {
  const lines: string[] = [];
  const f = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : "  -  ");
  const row = (label: string, s: HandcuffPositionShare) => `  ${label.padEnd(16)} share ${f(s.share)} (raw ${f(s.raw)}, n ${s.nPairs}, ci90 ${f(s.ci90[0])}..${f(s.ci90[1])}; per pair mean ${f(s.perPair.mean)} median ${f(s.perPair.median)})`;
  lines.push(`Handcuff share: fit on ${r.trainSeasons.join(",")}, checked on ${r.testSeasons.join(",")}; prior ${r.prior}, ${r.shrink} pseudo-pairs`);
  for (const pos of ["RB", "QB"] as const) {
    const s = pos === "RB" ? r.fitted.RB : r.fitted.QB;
    if (!s) continue;
    lines.push(`${pos}:`);
    lines.push(row("fit", s));
    for (const [season, x] of Object.entries(s.perSeason)) lines.push(`    ${season}            share ${f(x.share)} (raw ${f(x.raw)}, n ${x.n})`);
    lines.push(row(`test ${r.testSeasons.join(",")}`, r.test[pos]));
    lines.push(`  ATMFL 2025       mean ${f(r.atmfl[pos].mean)} median ${f(r.atmfl[pos].median)} (n ${r.atmfl[pos].nPairs})`);
  }
  lines.push(`A4: RB share in [0.15, 0.45] ${r.checks.rbInBand}, same sign every training season ${r.checks.sameSignEverySeason}, QB below 0.15 ${r.checks.qbBelow} -> ${r.checks.pass ? "PASS" : "FAIL"}`);
  return lines.join("\n");
}
