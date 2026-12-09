/**
 * Loading a ruleset means: check its shape, then check its meaning.
 * Contradictions and unclear provisions are reported, never silently resolved.
 */
import type { Period } from "@fa/core";
import { z } from "zod";
import { ANY_POSITION, Ruleset, type SourceRef } from "./schema";

export type IssueSeverity = "error" | "warning";

export interface RulesetIssue {
  severity: IssueSeverity;
  code: string;
  message: string;
  ids?: string[];
}

export interface LoadResult {
  ok: boolean;
  ruleset?: Ruleset;
  issues: RulesetIssue[];
}

export function loadRuleset(input: unknown): LoadResult {
  const parsed = Ruleset.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: [{ severity: "error", code: "shape", message: z.prettifyError(parsed.error) }],
    };
  }
  const issues = checkRuleset(parsed.data);
  return { ok: !issues.some((i) => i.severity === "error"), ruleset: parsed.data, issues };
}

/** Like loadRuleset, but throws when the ruleset has any error. */
export function requireRuleset(input: unknown): Ruleset {
  const res = loadRuleset(input);
  if (!res.ok || !res.ruleset) {
    const msgs = res.issues.filter((i) => i.severity === "error").map((i) => `${i.code}: ${i.message}`);
    throw new Error(`Invalid ruleset:\n${msgs.join("\n")}`);
  }
  return res.ruleset;
}

function overlaps(a: readonly string[], b: readonly string[]): boolean {
  return a.includes(ANY_POSITION) || b.includes(ANY_POSITION) || a.some((x) => b.includes(x));
}

export function checkRuleset(rs: Ruleset): RulesetIssue[] {
  const issues: RulesetIssue[] = [];
  const sourceIds = new Set(rs.sources.map((s) => s.id));
  const refs: Array<[string, SourceRef]> = [];

  if (rs.status !== "accepted") {
    issues.push({
      severity: "warning",
      code: "not-accepted",
      message: `Ruleset ${rs.leagueId} v${rs.version} is a draft; it cannot drive automatic moves until accepted.`,
    });
  }

  const ids: string[] = [];
  if (rs.scoring.kind === "points") {
    const { rules, brackets, bonuses } = rs.scoring;
    for (const r of rules) refs.push([r.id, r.source]);
    for (const b of brackets) refs.push([b.id, b.source]);
    for (const b of bonuses) refs.push([b.id, b.source]);
    ids.push(...rules.map((r) => r.id), ...brackets.map((b) => b.id), ...bonuses.map((b) => b.id));

    for (let i = 0; i < rules.length; i++) {
      for (let j = i + 1; j < rules.length; j++) {
        const a = rules[i]!;
        const b = rules[j]!;
        if (a.stat === b.stat && overlaps(a.appliesTo, b.appliesTo)) {
          issues.push({
            severity: "error",
            code: "conflicting-rules",
            message: `Rules ${a.id} and ${b.id} both score "${a.stat}" for the same positions.`,
            ids: [a.id, b.id],
          });
        }
      }
    }
    for (let i = 0; i < brackets.length; i++) {
      const br = brackets[i]!;
      for (let j = i + 1; j < brackets.length; j++) {
        const other = brackets[j]!;
        if (br.stat === other.stat && overlaps(br.appliesTo, other.appliesTo)) {
          issues.push({
            severity: "error",
            code: "conflicting-rules",
            message: `Brackets ${br.id} and ${other.id} both score "${br.stat}" for the same positions.`,
            ids: [br.id, other.id],
          });
        }
      }
      const maxes = br.bands.map((b) => b.max);
      const last = maxes[maxes.length - 1];
      const bounded = maxes.slice(0, -1);
      const ascending = bounded.every((m, k) => m !== null && (k === 0 || m > (bounded[k - 1] as number)));
      if (last !== null || !ascending) {
        issues.push({
          severity: "error",
          code: "bad-bracket",
          message: `Bracket ${br.id} must list bands with rising upper limits and end with an open-ended band.`,
          ids: [br.id],
        });
      }
    }
  } else {
    for (const c of rs.scoring.categories) {
      refs.push([c.id, c.source]);
      if (c.ratioOf && c.sumOf) {
        issues.push({ severity: "error", code: "category-kind", message: `Category ${c.id} is both a ratio and a sum; it is one or the other.`, ids: [c.id] });
      }
    }
    ids.push(...rs.scoring.categories.map((c) => c.id));
  }
  if (rs.roster.minors) refs.push(["roster.minors", rs.roster.minors.source]);
  for (const l of rs.limits) {
    refs.push([l.id, l.source]);
    ids.push(l.id);
    if (l.max === undefined && l.min === undefined) issues.push({ severity: "error", code: "limit-empty", message: `Limit ${l.id} sets neither a maximum nor a minimum.`, ids: [l.id] });
    if (l.scope === "slots" && !l.slots?.length) issues.push({ severity: "error", code: "limit-slots", message: `Limit ${l.id} applies to slots but names none.`, ids: [l.id] });
  }

  for (const p of rs.provisions) {
    refs.push([p.id, p.source]);
    ids.push(p.id);
    if (p.status === "disputed" || p.status === "ask-commissioner") {
      issues.push({
        severity: "warning",
        code: "unresolved-provision",
        message: `Provision ${p.id} is ${p.status}: "${p.summary}". Moves that depend on it need your approval.`,
        ids: [p.id],
      });
    }
  }

  refs.push(["roster", rs.roster.source], ["lineup", rs.lineup.source], ["waivers", rs.waivers.source], ["trades", rs.trades.source]);
  const disputed = rs.trades.disputedEarlierDeadline;
  if (disputed) {
    // The earlier deadline cites its source and names the provision that keeps it open (audit BUG-217).
    refs.push(["trades.disputedEarlierDeadline", disputed.source]);
    if (!rs.provisions.some((p) => p.id === disputed.provision)) {
      issues.push({ severity: "error", code: "unknown-provision", message: `trades.disputedEarlierDeadline names provision "${disputed.provision}", which is not in this ruleset's provisions.`, ids: [disputed.provision] });
    }
  }
  if (rs.playoffs) refs.push(["playoffs", rs.playoffs.source]);
  if (rs.cap) {
    const c = rs.cap;
    refs.push(["cap.bands", c.bands.source], ["cap.tax", c.tax.source], ["cap.picks", c.picks.source]);
    for (const k of ["match", "apron1Share", "apron2NoAggregation", "underCapRoom", "bandAfterTrade", "twoWaysInMatching", "withholdMaxShare", "offseasonSignedTradeableFrom", "apron2FrozenPickYearsOut"] as const) refs.push([`cap.${k}`, c[k].source]);
    if (c.rookieOptionsDue) refs.push(["cap.rookieOptionsDue", c.rookieOptionsDue.source]);
    if (c.withheldMatching) refs.push(["cap.withheldMatching", c.withheldMatching.source]);
    const b = c.bands;
    const lines = [b.floor, b.softCap, b.luxuryTax, b.apron1, b.apron2];
    if (lines.some((v, i) => i > 0 && v <= lines[i - 1]!)) {
      issues.push({ severity: "error", code: "cap-bands", message: "Cap bands must rise: floor < soft cap < luxury tax < apron #1 < apron #2." });
    }
    const starts = c.tax.tiers.map((t) => t.above);
    if (starts.some((v, i) => i > 0 && v <= starts[i - 1]!)) {
      issues.push({ severity: "error", code: "cap-tax-tiers", message: "Tax tiers must be listed lowest first, each starting above the last." });
    }
    if (starts[0] !== b.softCap) {
      issues.push({ severity: "warning", code: "cap-tax-start", message: `The first tax tier starts at ${starts[0]}, not at the soft cap (${b.softCap}).` });
    }
  }
  for (const [id, ref] of refs) {
    if (!sourceIds.has(ref.source)) {
      issues.push({
        severity: "error",
        code: "unknown-source",
        message: `${id} cites source "${ref.source}", which is not in this ruleset's sources.`,
        ids: [id],
      });
    }
  }

  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) issues.push({ severity: "error", code: "duplicate-id", message: `Id "${id}" is used twice.`, ids: [id] });
    seen.add(id);
  }

  const slotNames = rs.roster.starters.map((s) => s.slot);
  for (const reserved of ["BN", "IR", "MIN"]) {
    if (slotNames.includes(reserved)) {
      issues.push({ severity: "error", code: "reserved-slot", message: `"${reserved}" is reserved; set bench and IR counts instead.` });
    }
  }
  if (new Set(slotNames).size !== slotNames.length) {
    issues.push({ severity: "error", code: "duplicate-slot", message: "Starter slot names must be unique; use count for repeats." });
  }

  const w = rs.waivers;
  if (w.type === "faab" && !w.faab) {
    issues.push({ severity: "error", code: "faab-missing", message: "FAAB waivers need a budget and minimum bid." });
  }
  if (w.type !== "faab" && w.faab) {
    issues.push({ severity: "error", code: "faab-unexpected", message: `Waiver type is ${w.type}, but a FAAB budget is set.` });
  }

  if (rs.sport === "nfl" && rs.effective.fromDate !== undefined) {
    issues.push({ severity: "error", code: "effective-kind", message: "NFL rulesets take effect by week, not date." });
  }
  if (rs.sport !== "nfl" && rs.effective.fromWeek !== undefined) {
    issues.push({ severity: "error", code: "effective-kind", message: `${rs.sport.toUpperCase()} rulesets take effect by date, not week.` });
  }
  return issues;
}

function effectiveKey(rs: Ruleset): string {
  const e = rs.effective;
  return rs.sport === "nfl"
    ? `${e.season}-${String(e.fromWeek ?? 0).padStart(2, "0")}`
    : `${e.season}-${e.fromDate ?? "0000-00-00"}`;
}

function periodSortKey(sport: Ruleset["sport"], p: Period): string {
  return sport === "nfl"
    ? `${p.season}-${String(p.week ?? 0).padStart(2, "0")}`
    : `${p.season}-${p.date ?? "0000-00-00"}`;
}

/**
 * Pick the accepted ruleset version in force for a period: the latest version whose
 * effective start is at or before the period. Two versions starting at the same time is an error.
 */
export function selectRuleset(versions: readonly Ruleset[], period: Period): Ruleset {
  const accepted = versions.filter((v) => v.status === "accepted");
  if (accepted.length === 0) throw new Error("No accepted ruleset versions.");
  const league = accepted[0]!.leagueId;
  if (accepted.some((v) => v.leagueId !== league)) throw new Error("Ruleset versions belong to different leagues.");
  const starts = accepted.map(effectiveKey);
  if (new Set(starts).size !== starts.length) {
    throw new Error(`Two ruleset versions for ${league} take effect at the same time; resolve before use.`);
  }
  const target = periodSortKey(accepted[0]!.sport, period);
  const eligible = accepted
    .filter((v) => effectiveKey(v) <= target)
    .sort((a, b) => (effectiveKey(a) < effectiveKey(b) ? -1 : 1));
  const chosen = eligible[eligible.length - 1];
  if (!chosen) throw new Error(`No ruleset for ${league} is in force for ${target}.`);
  return chosen;
}
