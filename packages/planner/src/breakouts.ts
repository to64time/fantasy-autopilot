/**
 * Breakout and vacated-volume alerts (docs/MODEL.md → "D. Breakout and vacated-volume alerts").
 * A usage-spike alert fires when a player's share of his team's targets, carries, snaps or expected
 * touchdowns jumps against his own prior games; a vacated-volume alert when a team's lead back is Out
 * or on reserve and the #2 back by prior carry share is mine or unrostered. The thresholds are data in
 * the fit (`breakouts` block, versioned); every alert carries the rule, the jump and the forecast at
 * alert time so the Tuesday grader can score it. Alerts never drive a move: they are notes on the plan,
 * a block in the Tuesday message and a "Role changes" section on the site. Pure and deterministic.
 */
import { injuriesByPlayer } from "@fa/ingest";
import { type PlayerWeekFact, attachSnaps } from "@fa/models";
import type { FantasyPosition } from "@fa/players";
import type { Ruleset } from "@fa/rules";
import { type Forecaster, type PlanInput, makeForecaster, restOfSeason } from "./index";
import type { PlayoffOdds } from "./playoffs";

/** Thresholds for the alert rules; a null threshold disables that rule. Shares are fractions (0.10 = 10 pp). */
export interface BreakoutThresholds {
  /** How many of the player's prior games form his baseline. */
  priorWeeks: number;
  /** Fewest prior games a baseline needs. */
  minPriorGames: number;
  /** Target-share jump (WR/TE) over the baseline mean, or null. */
  target: number | null;
  /** Carry-share jump (RB), or null. */
  carry: number | null;
  /** Snap-share jump (RB/WR/TE, when snap counts are known), or null. */
  snap: number | null;
  /** Expected-touchdown share jump (share of the team's expected rush + receiving TDs, ffopportunity), or null. */
  expectedTd: number | null;
  /** Fewest looks (targets + carries) in the latest game for the target, carry and snap rules. */
  minLooks: number;
  /** Fewest expected touchdowns in the latest game for the expected-TD rule. */
  minExpectedTd: number;
  /** A usage spike with a known snap share below this is noise and is suppressed (null: no floor). */
  minSnapShare: number | null;
  /** Games in a row the jump must hold (1 = the latest game; 2 = the "breakout" label of D7). */
  persistenceWeeks: number;
  /** Vacated volume: the lead back's prior carry share must be at least this for his absence to matter (null disables the rule). */
  transfer: number | null;
}

export interface BreakoutsFit extends BreakoutThresholds {
  version: string;
}

/** ATMFL's constants, untested: what the pre-registered study evaluates (breakouts-v0). */
export const ATMFL_BREAKOUTS: BreakoutsFit = {
  version: "breakouts-v0",
  priorWeeks: 3, minPriorGames: 2, target: 0.10, carry: 0.20, snap: 0.20, expectedTd: 0.20,
  minLooks: 3, minExpectedTd: 0.4, minSnapShare: 0.35, persistenceWeeks: 1, transfer: 0.30,
};

/**
 * What ships (breakouts-v1): the walk-forward study (docs/MODEL.md → D, Results; `pnpm backtest:breakouts`,
 * `docs/backtest/breakouts.json`) found no rule that met its gate, so every rule threshold is null and no
 * alert fires; the structural numbers stay for the next study. `pnpm model:fit` writes this block into the fit.
 */
export const SHIPPED_BREAKOUTS: BreakoutsFit = {
  version: "breakouts-v1",
  priorWeeks: 3, minPriorGames: 2, target: null, carry: null, snap: null, expectedTd: null,
  minLooks: 3, minExpectedTd: 0.4, minSnapShare: 0.35, persistenceWeeks: 1, transfer: null,
};

export type BreakoutRule = "target" | "carry" | "snap" | "expectedTd" | "vacated";
const USAGE_RULES: Array<Exclude<BreakoutRule, "vacated">> = ["target", "carry", "snap", "expectedTd"];
const RULE_POSITIONS: Record<Exclude<BreakoutRule, "vacated">, readonly FantasyPosition[]> = {
  target: ["WR", "TE"], carry: ["RB"], snap: ["RB", "WR", "TE"], expectedTd: ["RB", "WR", "TE"],
};
const SKILL: readonly FantasyPosition[] = ["RB", "WR", "TE"];

/** One player-game's shares of his team's volume that week. */
export interface UsageShare {
  week: number;
  id: string;
  name: string;
  position: FantasyPosition;
  team: string;
  /** Share of the team's targets. */
  target: number;
  /** Share of the team's carries. */
  carry: number;
  /** Share of the team's offensive snaps, when snap counts were attached. */
  snap?: number;
  /** Share of the team's expected rush + receiving touchdowns (ffopportunity), when expected facts were given. */
  expectedTd?: number;
  /** Targets + carries. */
  looks: number;
  /** The player's own expected touchdowns (0 when unknown). */
  expectedTdCount: number;
}

/**
 * Per player, his share of the team's targets, carries, snaps and expected touchdowns in every game he
 * played, with the team's denominators taken from the team's rows that week. RB/WR/TE only.
 */
export function usageShares(facts: readonly PlayerWeekFact[], expectedFacts: readonly PlayerWeekFact[] = []): Map<string, UsageShare[]> {
  const teamTargets = new Map<string, number>();
  const teamCarries = new Map<string, number>();
  const teamSnaps = new Map<string, number>();
  const teamExpTd = new Map<string, number>();
  const expById = new Map<string, number>();
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);
  for (const f of facts) {
    if (f.position === "DEF") continue;
    const k = `${f.season}|${f.week}|${f.team}`;
    add(teamTargets, k, f.stats.targets ?? 0);
    add(teamCarries, k, f.stats.rush_att ?? 0);
    if (f.offenseSnaps !== undefined && f.snapShare !== undefined && f.snapShare > 0 && !teamSnaps.has(k)) teamSnaps.set(k, Math.round(f.offenseSnaps / f.snapShare));
  }
  for (const f of expectedFacts) {
    if (f.position === "DEF" || f.position === "K") continue;
    const td = (f.stats.rush_td ?? 0) + (f.stats.rec_td ?? 0);
    add(teamExpTd, `${f.season}|${f.week}|${f.team}`, td);
    expById.set(`${f.season}|${f.week}|${f.id}`, td);
  }
  const out = new Map<string, UsageShare[]>();
  for (const f of facts) {
    if (!SKILL.includes(f.position) || !f.played) continue;
    const k = `${f.season}|${f.week}|${f.team}`;
    const targets = f.stats.targets ?? 0;
    const carries = f.stats.rush_att ?? 0;
    const tt = teamTargets.get(k) ?? 0;
    const tc = teamCarries.get(k) ?? 0;
    const te = teamExpTd.get(k);
    const exp = expById.get(`${f.season}|${f.week}|${f.id}`);
    const row: UsageShare = {
      week: f.week, id: f.id, name: f.name, position: f.position, team: f.team,
      target: tt > 0 ? targets / tt : 0, carry: tc > 0 ? carries / tc : 0, looks: targets + carries, expectedTdCount: exp ?? 0,
    };
    if (f.snapShare !== undefined) row.snap = f.snapShare;
    if (te !== undefined && exp !== undefined) row.expectedTd = te > 0 ? exp / te : 0;
    if (!out.has(f.id)) out.set(f.id, []);
    out.get(f.id)!.push(row);
  }
  for (const list of out.values()) list.sort((a, b) => a.week - b.week);
  return out;
}

export interface BreakoutAlert {
  kind: "usage-spike" | "vacated-volume";
  /** The primary rule (first in target, carry, snap, expectedTd order) or "vacated". */
  rule: BreakoutRule;
  /** Every rule that fired for this player this week. */
  rules: BreakoutRule[];
  week: number;
  id: string;
  name: string;
  position: FantasyPosition;
  team: string;
  /** On my roster (else a free agent, or another team's player when those are included). */
  mine: boolean;
  /** The primary rule's share before (baseline mean) and in the latest game. */
  from: number;
  to: number;
  /** Plain text of the jump, e.g. "targets 12% → 28% (3 prior games, 9 looks)". */
  jump: string;
  /** Vacated volume: the lead back whose absence opens the role. */
  lead?: { id: string; name: string; share: number; status: string };
  /** This week's forecast at alert time (expected points), for grading. */
  expected?: number;
  /** Rest-of-season value at alert time (the ordering key). */
  value?: number;
  summary: string;
}

export interface BreakoutInput {
  week: number;
  /** From `usageShares`; only games before `week` are read. */
  shares: ReadonlyMap<string, readonly UsageShare[]>;
  /** Every team's roster; players on another team's roster are excluded unless `includeOtherTeams`. */
  rosters: ReadonlyMap<number, ReadonlyArray<{ id: string }>>;
  mine: number;
  /** Injury status at `week` by player id ("O" = Out). */
  injuries: ReadonlyMap<string, { status: string }>;
  /** Players on injured reserve (or PUP/NFI) at `week`. */
  reserve: ReadonlySet<string>;
  thresholds: BreakoutThresholds;
  valueFor?: (p: { id: string; name: string; position: FantasyPosition; team: string }) => number | undefined;
  expectedFor?: (p: { id: string; name: string; position: FantasyPosition; team: string }) => number | undefined;
  /** At most this many alerts, mine first then by value (undefined: all). */
  limit?: number;
  includeOtherTeams?: boolean;
}

const pct = (x: number) => `${Math.round(100 * x)}%`;
const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const LABEL: Record<BreakoutRule, string> = { target: "targets", carry: "carries", snap: "snaps", expectedTd: "expected TDs", vacated: "vacated volume" };

/**
 * Alerts for `week` from the games before it. Usage spike: for each rule enabled, the player's share in
 * each of the last `persistenceWeeks` games exceeds the mean of the `priorWeeks` games before them (at
 * least `minPriorGames`) by the threshold, with `minLooks` looks (or `minExpectedTd` expected TDs) in
 * the latest game, which must be within two weeks of `week` (one bye allowed); a known snap share under
 * `minSnapShare` suppresses it. Vacated volume: the team's lead back by prior carry share (at least
 * `transfer`) is Out or on reserve at `week`; the #2 back gets the alert. One alert per player and kind,
 * listing every rule that fired. Players who are Out, on reserve or on another manager's roster are
 * skipped (the last unless `includeOtherTeams`). Raising any threshold never adds an alert.
 */
export function breakoutAlerts(input: BreakoutInput): BreakoutAlert[] {
  const { week, thresholds: t } = input;
  const rostered = new Map<string, number>();
  for (const [team, list] of input.rosters) for (const p of list) rostered.set(p.id, team);
  const out = (id: string) => input.injuries.get(id)?.status === "O" || input.reserve.has(id);
  const eligible = (id: string) => !out(id) && (input.includeOtherTeams || !rostered.has(id) || rostered.get(id) === input.mine);
  const alerts: BreakoutAlert[] = [];
  const ids = [...input.shares.keys()].sort();
  const persist = Math.max(1, Math.floor(t.persistenceWeeks));

  // Usage spikes.
  for (const id of ids) {
    const games = (input.shares.get(id) ?? []).filter((r) => r.week < week);
    if (games.length < persist + t.minPriorGames) continue;
    const recent = games.slice(games.length - persist);
    const latest = recent[recent.length - 1]!;
    if (latest.week < week - 2) continue;
    if (!eligible(id)) continue;
    if (t.minSnapShare !== null && latest.snap !== undefined && latest.snap < t.minSnapShare) continue;
    const prior = games.slice(Math.max(0, games.length - persist - t.priorWeeks), games.length - persist);
    const fired: Array<{ rule: Exclude<BreakoutRule, "vacated">; from: number; to: number; priorN: number }> = [];
    for (const rule of USAGE_RULES) {
      const thr = t[rule];
      if (thr === null || !RULE_POSITIONS[rule].includes(latest.position)) continue;
      const have = (r: UsageShare) => r[rule] !== undefined;
      const priorRows = prior.filter(have);
      if (priorRows.length < t.minPriorGames || !recent.every(have)) continue;
      if (rule === "expectedTd" ? latest.expectedTdCount < t.minExpectedTd : latest.looks < t.minLooks) continue;
      const base = mean(priorRows.map((r) => r[rule]!));
      if (!recent.every((r) => r[rule]! - base >= thr)) continue;
      fired.push({ rule, from: base, to: latest[rule]!, priorN: priorRows.length });
    }
    if (!fired.length) continue;
    const primary = fired[0]!;
    const p = { id, name: latest.name, position: latest.position, team: latest.team };
    const jump = `${LABEL[primary.rule]} ${pct(primary.from)} → ${pct(primary.to)} (${primary.priorN} prior games, ${latest.looks} looks${persist > 1 ? `, ${persist} games running` : ""})`;
    const extra = fired.slice(1).map((f) => `${LABEL[f.rule]} ${pct(f.from)} → ${pct(f.to)}`);
    alerts.push({
      kind: "usage-spike", rule: primary.rule, rules: fired.map((f) => f.rule), week, ...p, mine: rostered.get(id) === input.mine,
      from: primary.from, to: primary.to, jump,
      expected: input.expectedFor?.(p), value: input.valueFor?.(p),
      summary: `${latest.name} (${latest.position}, ${latest.team}): ${jump}${extra.length ? `; also ${extra.join(", ")}` : ""}`,
    });
  }

  // Vacated volume.
  if (t.transfer !== null) {
    const byTeam = new Map<string, Array<{ id: string; name: string; share: number; team: string }>>();
    for (const id of ids) {
      const games = (input.shares.get(id) ?? []).filter((r) => r.week < week && r.week >= week - t.priorWeeks && r.position === "RB");
      if (!games.length) continue;
      const last = games[games.length - 1]!;
      const share = mean(games.map((r) => r.carry));
      if (!byTeam.has(last.team)) byTeam.set(last.team, []);
      byTeam.get(last.team)!.push({ id, name: last.name, share, team: last.team });
    }
    for (const team of [...byTeam.keys()].sort()) {
      const backs = byTeam.get(team)!.sort((a, b) => b.share - a.share || a.id.localeCompare(b.id));
      const lead = backs[0];
      if (!lead || lead.share < t.transfer || !out(lead.id)) continue;
      const backup = backs.slice(1).find((b) => b.share > 0 && !out(b.id));
      if (!backup || !eligible(backup.id)) continue;
      const status = input.reserve.has(lead.id) ? "on reserve" : "Out";
      const p = { id: backup.id, name: backup.name, position: "RB" as FantasyPosition, team };
      const jump = `lead ${lead.name} (${pct(lead.share)} of carries, prior ${t.priorWeeks} weeks) is ${status}; ${backup.name} was next at ${pct(backup.share)}`;
      alerts.push({
        kind: "vacated-volume", rule: "vacated", rules: ["vacated"], week, ...p, mine: rostered.get(backup.id) === input.mine,
        from: backup.share, to: lead.share, jump, lead: { id: lead.id, name: lead.name, share: lead.share, status },
        expected: input.expectedFor?.(p), value: input.valueFor?.(p),
        summary: `${backup.name} (RB, ${team}): ${jump}`,
      });
    }
  }

  alerts.sort((a, b) => Number(b.mine) - Number(a.mine) || (b.value ?? -Infinity) - (a.value ?? -Infinity) || a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));
  return input.limit === undefined ? alerts : alerts.slice(0, input.limit);
}

export function describeBreakouts(alerts: readonly BreakoutAlert[], opts: { week?: number } = {}): string {
  const head = `Role changes${opts.week ? ` for week ${opts.week}` : ""}`;
  if (!alerts.length) return `${head}: none flagged.`;
  const f = (x: number | undefined) => (x === undefined ? "" : ` · ${x.toFixed(1)} proj`);
  return [`${head}:`, ...alerts.map((a) => `  ${a.mine ? "mine " : "FA   "}${a.summary}${f(a.expected)}`)].join("\n");
}

/** Yahoo roster statuses that mean injured reserve. */
// The same reserve tags as the plan's (index.ts), PUP-P and NFI-A included (audit BUG-064).
const IR_STATUS = /^(IR|IR-R|PUP|PUP-R|PUP-P|NFI|NFI-R|NFI-A)$/i;

/**
 * The alerts for a plan: this season's facts with snap counts attached, the expected facts, the
 * injury report and the Yahoo statuses at the plan's week, the fit's thresholds and the owner's limit.
 * Undefined when the fit carries no `breakouts` block.
 */
export function planBreakouts(
  input: PlanInput,
  fc: Pick<Forecaster, "forecastOne" | "season" | "week">,
  valueFor: BreakoutInput["valueFor"],
): BreakoutAlert[] | undefined {
  const thresholds = input.fit.breakouts;
  if (!thresholds) return undefined;
  const facts = input.snapRows?.length ? attachSnaps(input.factsThisSeason, input.snapRows) : input.factsThisSeason;
  const shares = usageShares(facts, input.expectedFacts ?? []);
  const injuries = new Map<string, { status: string }>();
  for (const [id, r] of injuriesByPlayer(input.injuries, fc.season, fc.week)) injuries.set(id, { status: r.status });
  const reserve = new Set<string>();
  for (const list of input.rosters.values()) for (const p of list) {
    const s = (p.status ?? "").trim();
    if (IR_STATUS.test(s)) reserve.add(p.id);
    else if (/^(O|OUT|SUSP|NA)$/i.test(s) && !injuries.has(p.id)) injuries.set(p.id, { status: "O" });
  }
  const prefs = input.preferences?.breakouts;
  return breakoutAlerts({
    week: fc.week, shares, rosters: input.rosters, mine: input.myTeam, injuries, reserve, thresholds,
    valueFor, expectedFor: (p) => fc.forecastOne(p).expected,
    limit: prefs?.limit ?? 6, includeOtherTeams: prefs?.includeOtherTeams ?? false,
  });
}

/** What the Tuesday job stores as a `breakouts` snapshot for the coming week (the site reads it; the grader scores it). */
export interface BreakoutsSnapshot {
  leagueId: string;
  periodKey: string;
  generatedAt: string;
  season: number;
  week: number;
  version: string;
  alerts: BreakoutAlert[];
  ruleset: Ruleset;
  notes: string[];
}

export function breakoutsSnapshot(input: PlanInput, opts: { now?: Date; playoffs?: PlayoffOdds } = {}): BreakoutsSnapshot | undefined {
  if (!input.fit.breakouts) return undefined;
  const fc = makeForecaster(input);
  const ros = restOfSeason(input, { playoffs: opts.playoffs });
  const valueFor: BreakoutInput["valueFor"] = (p) => (ros.players.get(p.id) ?? restOfSeason(input, { playoffs: opts.playoffs, extra: [p] }).players.get(p.id))?.total;
  const alerts = planBreakouts(input, fc, valueFor) ?? [];
  return {
    leagueId: input.leagueId, periodKey: `${input.period.season}-w${String(input.period.week).padStart(2, "0")}`,
    generatedAt: (opts.now ?? new Date()).toISOString(), season: fc.season, week: fc.week, version: input.fit.breakouts.version,
    alerts, ruleset: input.ruleset, notes: [...fc.notes],
  };
}
