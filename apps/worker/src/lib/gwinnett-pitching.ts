/**
 * Gwinnett's pitching plan in the worker (docs/BASEBALL-PITCHING.md; Kyle, Dec 16 2026: "lets do all of them. take your
 * time and build them correct", item 3). It rides the lineup run's MLB connection: two more public reads in the same
 * `fetchJsonsInBrowser` call (the schedule from three weeks back to a week ahead, with probables and venues; the 30
 * clubs' batting against each hand), so no Browserless unit more. Each morning: the week's starts and slots
 * (`gwinnett-pitching` snapshot, the site's Lineup tab); the lineup's starts valued with the matchup term when the study
 * adopted one; on the pickups weekday one push with the week, and the pickups value pitchers slot-aware. Nothing here
 * moves a player: the lineup saves itself (tier auto) and a pickup is still an `fa_bid` row for Kyle's Approve.
 */
import { readFileSync } from "node:fs";
import { MLB_TEAMS, type MlbWhere, type TeamDay, mlbStartsScheduleUrl, mlbTeamId, mlbTeamSplitsUrl, parseMlbGames, parseMlbTeamSplits } from "@fa/ingest";
import type { DayRate, DayRates, LineupPage, StartAdjust } from "@fa/planner/mlb-lineup";
import { nameKey } from "@fa/planner/mlb-lineup";
import {
  type MatchupContext,
  type MatchupFile,
  type PitchingWeek,
  type PlanPitcher,
  type StreamerCandidate,
  type StreamerIdea,
  addDays,
  clubGames,
  contextTerm,
  matchupContext,
  matchupNote,
  parseMatchupFile,
  pitchingWeekPushText,
  planPitchingWeek,
  projectStarts,
  slotAwareGain,
  streamerIdeas,
} from "@fa/planner/mlb-pitching";
import type { GwinnettPlayer, PickupCandidate } from "@fa/planner/mlb-pickups";
import { repoFile } from "./env";

export const GWINNETT_PITCHING_KIND = "gwinnett-pitching";

export interface PitchingConfig {
  /** The matchup file (`fa-mlb matchups`): the adopted context term, last season's batting, parks, hands, rotation rates. */
  matchupsPath: string;
  /** Days of games read before today (the rotation's record) and planned from today. */
  lookbackDays: number;
  horizonDays: number;
  /** The first day a free agent bid on today could pitch for Gwinnett (a bid wins after 48 hours, added by the next first pitch). */
  firstDayOffset: number;
  /** Free-agent starters kept on the plan. */
  streamers: number;
}

let fileCache: { path: string; file: MatchupFile } | undefined;
export function matchupFile(path: string, read: (p: string) => string = (p) => readFileSync(repoFile(p), "utf8")): MatchupFile {
  if (fileCache?.path !== path) fileCache = { path, file: parseMatchupFile(JSON.parse(read(path)), path) };
  return fileCache.file;
}

/** The two reads the plan adds to the lineup run's MLB connection. */
export function pitchingUrls(date: string, season: number, cfg: PitchingConfig): { range: string; splits: string } {
  return { range: mlbStartsScheduleUrl(addDays(date, -cfg.lookbackDays), addDays(date, cfg.horizonDays)), splits: mlbTeamSplitsUrl(season) };
}

/** The matchup context from the splits read (or last season's alone, before the first game or when the read failed). */
export function contextFrom(file: MatchupFile, splitsJson: unknown, warn?: (m: string, d?: Record<string, unknown>) => void): MatchupContext {
  try {
    return matchupContext(file, splitsJson ? parseMlbTeamSplits(splitsJson) : undefined);
  } catch (e) {
    warn?.("gwinnett pitching: the clubs' batting was not read; last season's alone", { error: (e as Error).message });
    return matchupContext(file);
  }
}

/** The lineup's start values: points per start plus today's context term (nothing when the study adopted none). */
export function startAdjustFor(ctx: MatchupContext): StartAdjust | undefined {
  if (ctx.file.model.arm === "none") return undefined;
  return (mlbam: number, day: TeamDay) => {
    const s = day.starts?.find((x) => x.pitcher === mlbam);
    if (!s) return undefined;
    const term = contextTerm(ctx, { pitcher: mlbam, opponent: s.opponent, home: s.home, ...(s.venueId ? { venueId: s.venueId } : {}) });
    return { adj: term.adj, note: matchupNote(term, abbr(s.opponent), s.home) };
  };
}

const TEAM_ABBR = new Map(MLB_TEAMS.map((t) => [t.id, t.abbr]));
const abbr = (teamId: number) => TEAM_ABBR.get(teamId) ?? String(teamId);

/** Gwinnett's pitchers on the Lineup page (not in the minors or on the IL) as the plan sees them. */
export function planPitchers(page: LineupPage, rates: DayRates, mlbamByFods?: ReadonlyMap<string, number>): PlanPitcher[] {
  const out: PlanPitcher[] = [];
  for (const r of page.rows) {
    if (r.minors || r.il) continue;
    const sp = r.options.includes("SP");
    const rp = r.options.includes("RP");
    if (!sp && !rp) continue;
    const known = mlbamByFods?.get(r.id);
    const rate = rates.byFods.get(r.id) ?? (known !== undefined ? rates.byMlbam.get(known) : undefined) ?? rates.byName.get(nameKey(r.name));
    const mlbam = known ?? rate?.mlbam;
    const club = mlbTeamId(r.mlbTeam);
    out.push({
      id: r.id,
      name: r.name,
      ...(mlbam !== undefined ? { mlbam } : {}),
      ...(club !== undefined ? { club } : {}),
      sp,
      rp,
      ...(rate ? { rate } : {}),
      // FODS counts a pitcher against the six starters when it lists him at SP alone (spring-2027.json, Dec 16 2026).
      countsAsSp: r.positions.includes("SP") && !r.positions.includes("RP"),
    });
  }
  return out;
}

export interface PitchingPlanSnapshot {
  date: string;
  readAt: string;
  week: PitchingWeek;
  streamers: StreamerIdea[];
  /** Where the numbers came from. */
  source: { matchups: string; arm: string; rates: string; splits: boolean; games: number };
  notes: string[];
}

export interface PitchingPlanInput {
  date: string;
  now: Date;
  page: LineupPage;
  rates: DayRates;
  ctx: MatchupContext;
  rangeJson: unknown;
  cfg: PitchingConfig;
  spCap: number;
  rpCap: number;
  /** Gwinnett's players MLB has off an active roster (its injured list, the minors): no start projected for them. */
  levels?: ReadonlyMap<number, MlbWhere>;
  /** FODS ids on an AAA roster (the desk's read of all 30): the rest of the rates file's starters are free agents. */
  owned?: ReadonlySet<string>;
  /** Days of the regular season left (the free agents' season gain). */
  daysLeft: number;
  spMax: number;
  splitsRead: boolean;
}

/** The week's plan and the free-agent starters, from the reads the lineup run already made. */
export function planGwinnettPitching(input: PitchingPlanInput): PitchingPlanSnapshot {
  const { date, cfg, ctx, rates } = input;
  const games = parseMlbGames(input.rangeJson);
  const byClub = clubGames(games);
  const pitchers = planPitchers(input.page, rates);
  const out = new Set<number>();
  for (const [id, w] of input.levels ?? []) if (w.level !== "mlb") out.add(id);
  const starts = projectStarts(byClub, date, { horizonDays: cfg.horizonDays, rotation: ctx.file.rotation, out });
  const week = { today: date, horizonDays: cfg.horizonDays, pitchers, starts, byClub, ctx, spCap: input.spCap, rpCap: input.rpCap };
  const plan = planPitchingWeek(week);
  const mine = new Set(pitchers.map((p) => p.mlbam).filter((x): x is number => x !== undefined));
  const firstDay = addDays(date, cfg.firstDayOffset);
  const candidates: StreamerCandidate[] = [];
  const seen = new Set<number>();
  for (const s of starts) {
    if (s.date < firstDay || mine.has(s.pitcher) || seen.has(s.pitcher)) continue;
    const rate = rates.byMlbam.get(s.pitcher);
    if (!rate?.sp || (rate.fodsId && input.owned?.has(rate.fodsId)) || (!input.owned && rate.fodsId)) continue;
    seen.add(s.pitcher);
    const elig = rate.eligible ?? [rate.role ?? "SP"];
    candidates.push({ name: rate.name, ...(rate.fodsId ? { fodsId: rate.fodsId } : {}), mlbam: s.pitcher, rate, sp: elig.includes("SP"), rp: elig.includes("RP") });
  }
  const active = input.page.rows.filter((r) => !r.minors && !r.il).length;
  const streamers = streamerIdeas({ week, candidates, firstDay, daysLeft: input.daysLeft, spMax: input.spMax, activeFull: active >= 26, max: cfg.streamers });
  const notes = [...plan.notes];
  if (!input.splitsRead) notes.push("This season's batting was not read: the opponents are last season's.");
  if (!input.owned) notes.push("No read of the 30 rosters yet: a free agent here is one the values file has no AAA team for.");
  return {
    date,
    readAt: input.now.toISOString(),
    week: plan,
    streamers,
    source: { matchups: ctx.file.version, arm: ctx.file.model.arm, rates: rates.version, splits: input.splitsRead, games: games.length },
    notes,
  };
}

/** A free-agent starter is priced slot-aware only with at least this share of the weakest active starter's season points (audit P-11). */
export const STARTER_PRICE_MARGIN = 0.75;

type PitcherGainResult = { gain: number; replaces?: { name: string; fodsId: string; pts: number }; why: string } | undefined;

/**
 * The pickups' pitcher worth (`pickupIdeas` `pitcherGain`): slot-aware, for the season left.
 *
 * Only a starter the plan could use is priced this way (audit P-11: every unowned pitcher of the rates file used to be,
 * 2^n start combinations each, with the FODS browser open): a free agent FODS lists at SP, with a start rate, whose
 * season points reach `STARTER_PRICE_MARGIN` of the weakest active starter's. A starter below that adds nothing to
 * the slots and is answered at once (gain 0); a reliever goes by the fourth-reliever rule (undefined here). Each
 * answer is kept, so the prices can be made before the browser is opened and read again after: `signature` names what
 * they were made on (the page's pitchers, the slots, the days left), and a run uses them only on the same signature.
 */
export function pitcherGainFor(input: { page: LineupPage; rates: DayRates; roster?: readonly GwinnettPlayer[]; spCap: number; rpCap: number; daysLeft: number; spMax: number }): ((c: PickupCandidate) => PitcherGainResult) & { signature: string; priced: () => number } {
  const pitchers = planPitchers(input.page, input.rates);
  const activeFull = input.page.rows.filter((r) => !r.minors && !r.il).length >= 26;
  const starters = pitchers.filter((p) => p.sp && p.rate?.sp && p.rate.pts !== undefined).map((p) => p.rate!.pts!);
  const floor = starters.length ? Math.min(...starters) * STARTER_PRICE_MARGIN : 0;
  const memo = new Map<string, PitcherGainResult>();
  let priced = 0;
  const gain = (c: PickupCandidate): PitcherGainResult => {
    const r: DayRate = c.rate;
    const elig = r.eligible ?? [r.role ?? ""];
    const sp = elig.includes("SP");
    const rp = elig.includes("RP");
    // Not a starter the slots could use as one: the pickups' own reliever rule values him.
    if (!sp || !r.sp) return undefined;
    const id = c.fodsId ?? `mlbam:${c.mlbam ?? c.name}`;
    if (memo.has(id)) return memo.get(id);
    let out: PitcherGainResult;
    if ((r.pts ?? 0) < floor) out = { gain: 0, why: `SP: his ${Math.round(r.pts ?? 0)} projected points are well under Gwinnett's weakest active starter's` };
    else {
      priced++;
      const cand: PlanPitcher = { id, name: c.name, ...(c.mlbam !== undefined ? { mlbam: c.mlbam } : {}), sp, rp, rate: r, countsAsSp: sp && !rp };
      const g = slotAwareGain(pitchers, cand, { spCap: input.spCap, rpCap: input.rpCap, daysLeft: input.daysLeft, spMax: input.spMax, activeFull });
      out = { gain: g.gain, why: g.why, ...(g.replaces ? { replaces: { name: g.replaces.name, fodsId: g.replaces.id, pts: g.replaces.pts ?? 0 } } : {}) };
    }
    memo.set(id, out);
    return out;
  };
  const signature = JSON.stringify([pitchers.map((p) => [p.id, p.sp, p.rp, p.countsAsSp, p.rate?.pts ?? null]).sort(), input.spCap, input.rpCap, input.daysLeft, input.spMax, activeFull, input.rates.version ?? ""]);
  return Object.assign(gain, { signature, priced: () => priced });
}

export { pitchingWeekPushText };
