/**
 * Dynasty values for the Hawks' trades (docs/NBA-DYNASTY.md): each player's expected Fantrax points in the later
 * seasons of Kyle's window (the current season is the rest-of-season value, `ros.ts`), from the shipped fit
 * `fixtures/models/nba-dynasty-v1.json`: the aging curve for a player with a completed NBA season in the last two, his
 * NBA draft slot for this season's rookie, slot 60 for an undrafted one. Draft picks: the mean of their round's slots.
 */
import { type NbaDraftPick, type NbaPlayerGame, type NbaRosterPlayer, normalizeNbaName } from "@fa/ingest";
import { type DynastyFit, type DynastySeason, type SeasonStart, type StartFeatures, ageInSeason, draftSlotValue, dynastyFeatures, projectSeasonAhead, projectSeasonAheadStart, roundPickValue, startFeaturesAt } from "@fa/models";
import { type PickRankRatios, rankedPickValues } from "./pick-ranks";
import { type PickSlotModel, rankPersistence } from "./pick-terms";
import { type NameGuard, namesakeReason } from "./ids";

export interface DynastyContext {
  fit: DynastyFit;
  /** The season being played (2027 = 2026-27): the window is it and the next `fit.window.seasons − 1`. */
  currentSeason: number;
  /** Completed seasons' lines: `currentSeason − 3` … `currentSeason − 1`. */
  seasons: ReadonlyMap<number, DynastySeason>;
  /** The NBA drafts before this season (the last two Junes): rookies and stashed draftees without an NBA season. */
  draft?: readonly NbaDraftPick[];
  /**
   * The current season's start (study C, Oct 28 2026): each team's games played so far (capped at the largest
   * checkpoint) and each player's games and points over each checkpoint's games (`seasonStartAtCheckpoints`, audit
   * BUG-120). Absent: the curve alone.
   */
  start?: SeasonStart;
}

export interface DynastyPlayerInput {
  id: string;
  name: string;
  athleteId?: string;
  dateOfBirth?: string;
  /** He has played this season (the lost-season flag needs it). */
  playsNow?: boolean;
  /** His NBA team on ESPN's roster (the start's team games are his team's). */
  team?: string;
  /** The name guard refused his only name match (a namesake in the free-agent pool): why. */
  namesake?: string;
  /** His name on ESPN when the aliases spell it differently from Fantrax: the draft lookup goes by it (audit BUG-126). */
  alias?: string;
}

export interface NbaDynastyValue {
  id: string;
  name: string;
  /** Age on June 30 of the current season's end year. */
  age?: number;
  /** Expected points (82-game scale) in each later season of the window: `currentSeason + 1` … */
  later: number[];
  basis: "curve" | "draft" | "undrafted" | "none";
  note: string;
  /** What the number cannot see (a lost season, an unknown age). */
  flags: string[];
  /** The current season's start that moved the later seasons (study C): his games and rate so far, at which checkpoint. */
  start?: StartFeatures & { checkpoint: number };
  /** The name guard refused his name match: why (`DynastyPlayerInput.namesake`). */
  namesake?: string;
}

/** The dynasty inputs a job or `pnpm hawks:trade` loads (three past seasons, two drafts, last season's birthdates). */
export interface DynastySources {
  /** The season being played (2027 = 2026-27). */
  currentSeason: number;
  /** Lines of `currentSeason − 3` … `currentSeason − 1`. */
  seasons: Map<number, DynastySeason>;
  /** The last two June drafts (this season's rookies and last year's draftees without an NBA season). */
  draft: NbaDraftPick[];
  /** Dates of birth from last season's ESPN rosters (a player off this season's rosters keeps his age). */
  birthDates: Map<string, string>;
}

/**
 * A roster's dynasty inputs from its resolved ESPN ids: a player off this season's ESPN rosters is found by name in the
 * past seasons' lines (unique matches only, `aliases` first), his date of birth from this or last season's rosters,
 * and whether he has played this season (from the box scores). With `guard` (the free-agent pool) a name match onto a
 * player someone holds is refused (`namesake`).
 */
export function dynastyPlayerInputs(players: ReadonlyArray<{ id: string; name: string; athleteId?: string }>, src: { dynasty: DynastySources; espnRosters: readonly NbaRosterPlayer[]; history: ReadonlyMap<string, readonly NbaPlayerGame[]> }, aliases: Record<string, string> = {}, guard?: NameGuard): DynastyPlayerInput[] {
  const d = src.dynasty;
  const byName = new Map<string, Set<string>>();
  for (const season of d.seasons.values())
    for (const l of season.lines.values()) {
      const k = normalizeNbaName(l.name);
      byName.set(k, (byName.get(k) ?? new Set()).add(l.athleteId));
    }
  return players.map((p) => {
    const named = byName.get(normalizeNbaName(aliases[p.name] ?? p.name));
    const only = !p.athleteId && named?.size === 1 ? [...named][0]! : undefined;
    const namesake = only ? namesakeReason(guard, p, only, src.espnRosters) : undefined;
    const athleteId = p.athleteId ?? (namesake ? undefined : only);
    const espn = athleteId ? src.espnRosters.find((r) => r.athleteId === athleteId) : undefined;
    const playsNow = !!athleteId && (src.history.get(athleteId) ?? []).some((g) => g.season === d.currentSeason && g.seasonType === 2 && (g.stats.min ?? 0) > 0);
    const dateOfBirth = espn?.dateOfBirth ?? (athleteId ? d.birthDates.get(athleteId) : undefined);
    return { id: p.id, name: p.name, ...(athleteId ? { athleteId } : {}), ...(dateOfBirth ? { dateOfBirth } : {}), playsNow, ...(espn?.team ? { team: espn.team } : {}), ...(namesake ? { namesake } : {}), ...(aliases[p.name] ? { alias: aliases[p.name] } : {}) };
  });
}

/** "2026-27" for 2027. */
export const seasonLabel = (s: number) => `${s - 1}-${String(s % 100).padStart(2, "0")}`;

/** A player's start features: his team's games so far (the median team's when his team is unknown), his games among them. */
function startOf(ctx: DynastyContext, p: DynastyPlayerInput): StartFeatures | undefined {
  if (!ctx.start || !p.athleteId) return undefined;
  const counts = [...ctx.start.teamGames.values()].sort((a, b) => a - b);
  const median = counts.length ? counts[Math.floor(counts.length / 2)]! : 0;
  const n = (p.team ? ctx.start.teamGames.get(p.team) : undefined) ?? median;
  return startFeaturesAt(ctx.fit, ctx.start, p.athleteId, n);
}

export function nbaDynastyValues(ctx: DynastyContext, players: readonly DynastyPlayerInput[]): NbaDynastyValue[] {
  const t = ctx.currentSeason - 1;
  const later = ctx.fit.window.seasons - 1;
  const draftByName = new Map<string, NbaDraftPick[]>();
  for (const d of ctx.draft ?? []) draftByName.set(normalizeNbaName(d.name), [...(draftByName.get(normalizeNbaName(d.name)) ?? []), d]);
  const r0 = (x: number) => Math.round(x);
  return players.map((p) => {
    const flags: string[] = [];
    const ageNow = p.dateOfBirth ? ageInSeason(p.dateOfBirth, ctx.currentSeason) : undefined;
    const base = { id: p.id, name: p.name, ...(ageNow !== undefined ? { age: ageNow } : {}) };
    if (!p.athleteId) return { ...base, later: new Array<number>(later).fill(0), basis: "none" as const, note: p.namesake ? `namesake, not valued: ${p.namesake}` : "no ESPN match: no history to value", flags, ...(p.namesake ? { namesake: p.namesake } : {}) };
    let ageT = ageNow !== undefined ? ageNow - 1 : undefined;
    if (ageT === undefined) {
      flags.push("age unknown (no date of birth on ESPN's roster): valued as a 27-year-old");
      ageT = ctx.fit.aging.ageCenter;
    }
    const f = dynastyFeatures(p.athleteId, ctx.seasons, t, ageT);
    if (f.p0 > 0 || f.p1 > 0 || f.p2 > 0) {
      if (f.p0 === 0 && f.p1 === 0) flags.push(`no game in ${seasonLabel(t - 1)} or ${seasonLabel(t)}: valued from ${seasonLabel(t - 2)}`);
      // The current season's start (study C): the team's games so far, his games and rate among them.
      const st = startOf(ctx, p);
      const projected = Array.from({ length: later }, (_, i) => projectSeasonAheadStart(ctx.fit, f, st, i + 2));
      const used = projected.find((x) => x.used);
      if (f.p0 === 0 && f.p1 > 0 && p.playsNow && !used) flags.push(`missed all of ${seasonLabel(t)} and plays now: the curve cannot tell an injury from leaving the league, so his later seasons are likely understated`);
      if (!used && st && st.g === 0 && ctx.fit.aging.start && st.n >= Math.min(...ctx.fit.aging.start.checkpoints.map((c) => c.n))) flags.push(`no game yet this season (${st.n} team games): his start is not counted until he plays`);
      const values = projected.map((x) => r0(x.value));
      const startNote = used && st ? `; this season ${st.g} of ${st.n} games at ${(st.rate / 82).toFixed(1)}/g (start rule ${ctx.fit.aging.start!.rule} at ${used.checkpoint} games)` : "";
      return { ...base, later: values, basis: "curve" as const, note: `${seasonLabel(t)} ${r0(f.p0)}, ${seasonLabel(t - 1)} ${r0(f.p1)}, ${seasonLabel(t - 2)} ${r0(f.p2)} pts (82-game scale)${ageNow !== undefined ? `, age ${ageNow}` : ""}${startNote}`, flags, ...(used && st ? { start: { ...st, checkpoint: used.checkpoint! } } : {}) };
    }
    const picks = (p.alias ? draftByName.get(normalizeNbaName(p.alias)) : undefined) ?? draftByName.get(normalizeNbaName(p.name)) ?? [];
    if (picks.length === 1) {
      const { overall: n, draft } = picks[0]!;
      // Season currentSeason + 1 + i is career year currentSeason + 1 + i − draft.
      return { ...base, later: Array.from({ length: later }, (_, i) => r0(draftSlotValue(ctx.fit, n, ctx.currentSeason + 1 + i - draft))), basis: "draft" as const, note: `no completed NBA season: NBA pick ${n} in ${draft} (slot curve)`, flags };
    }
    if (p.playsNow || (ageNow !== undefined && ageNow <= 23)) {
      flags.push("undrafted (or not found in the last two drafts): valued as pick 60");
      return { ...base, later: Array.from({ length: later }, (_, i) => r0(draftSlotValue(ctx.fit, 60, i + 2))), basis: "undrafted" as const, note: "no completed NBA season; not in the last two drafts", flags };
    }
    return { ...base, later: new Array<number>(later).fill(0), basis: "none" as const, note: `no NBA game since ${seasonLabel(t - 2)} on record`, flags };
  });
}

/**
 * A league rookie-draft pick's value in each season of the window (index 0 = the current season): its round's value
 * (`roundPickValue`: the round's outcome spread on nba-dynasty-v1.2, Kyle Nov 5 2026; the round's mean slot before,
 * Oct 27 2026), from its rookie season (`year + 1`) on. A pick in draft `year` is the league's June draft.
 */
export function pickWindowValues(fit: DynastyFit, pick: { year: number; round: 1 | 2 }, currentSeason: number, ownerRank?: number): number[] {
  const values = Array.from({ length: fit.window.seasons }, (_, i) => {
    const y = currentSeason + i - pick.year;
    return y >= 1 ? Math.round(roundPickValue(fit, pick.round, y)) : 0;
  });
  // A pick this season or next, by its original team's rank on the map (B2: firsts v1.3, seconds v1.4); else the round's value.
  return rankedPickValues(values, fit.draft.byRank, pick, currentSeason, ownerRank);
}

/**
 * The slot model the protected picks and swaps are valued on (`pick-terms.ts`): the fit's slot curve and round values,
 * its window, the rank persistence its own B2 ratios imply, and tonight's odds and the lottery's limits when given.
 */
export function pickSlotModelOf(fit: DynastyFit, currentSeason: number, extra: Pick<PickSlotModel, "odds" | "limits"> = {}): PickSlotModel {
  return {
    currentSeason,
    seasons: fit.window.seasons,
    slotValue: (n, y) => draftSlotValue(fit, n, y),
    roundValue: (round, y) => roundPickValue(fit, round, y),
    persistence: rankPersistence(fit.draft.byRank as PickRankRatios | undefined),
    ...extra,
  };
}

/** Every pick year the window can reach (this season's draft on), both rounds: what the site needs without the fit. */
export function dynastyPickTable(fit: DynastyFit, currentSeason: number): Array<{ year: number; round: 1 | 2; values: number[] }> {
  const out: Array<{ year: number; round: 1 | 2; values: number[] }> = [];
  for (let year = currentSeason; year < currentSeason + fit.window.seasons + 2; year++) for (const round of [1, 2] as const) out.push({ year, round, values: pickWindowValues(fit, { year, round }, currentSeason) });
  return out;
}
