/**
 * The Disabled Player Exception (CBA Pg. 10; Kyle, Dec 5 2026: "Flag + use once approved"): when one of Kyle's players
 * is out for the season by ESPN (its out-for-season status, or an expected return after the league's regular season),
 * one push and a Cap tab line with the DPE he would bring (half his salary). Kyle applies to the commissioner himself;
 * once he marks it Approved on the Cap tab, the trade checks use it until the trade deadline or until he marks it Used.
 * Nothing is posted or applied for here.
 */
import { readFileSync } from "node:fs";
import type { FodsCapPage } from "@fa/connector-fods";
import { type Db, type DpeRecord, dpeInForce, leagues, recordDpe, snapshots } from "@fa/db";
import type { NbaInjuryRow } from "@fa/ingest";
import { type HawksCalendar, nbaNameKey, parseHawksCalendar } from "@fa/planner";
import { type Ruleset, money } from "@fa/rules";
import { and, desc, eq } from "drizzle-orm";
import { repoFile } from "./env";

const HAWKS = "hawks";
export const DPE_PATH = "/l/hawks/cap#dpe";

export interface DpeCandidate {
  name: string;
  /** "out for the season (ESPN)" or "ESPN expects him back Oct 1, 2027". */
  why: string;
}

const LONG_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const longDay = (iso: string) => LONG_DAY.format(new Date(`${iso}T00:00:00Z`));

/**
 * Kyle's players out for the season: ESPN's out-for-season status, or an expected return after `seasonEnds` (the
 * league's last regular-season day, the calendar's). A G-League player is left out: his salary is off the payroll.
 */
export function outForSeason(players: ReadonlyArray<{ name: string; minors?: boolean; injury?: Pick<NbaInjuryRow, "fantasyStatus" | "returnDate"> }>, seasonEnds: string): DpeCandidate[] {
  return players.flatMap((p) => {
    if (p.minors || !p.injury) return [];
    if (p.injury.fantasyStatus === "OFS") return [{ name: p.name, why: "out for the season (ESPN)" }];
    const back = p.injury.returnDate;
    return back && back > seasonEnds ? [{ name: p.name, why: `ESPN expects him back ${longDay(back)}, after the regular season (${longDay(seasonEnds)})` }] : [];
  });
}

/** His salary this season from FODS's My Team (active or IR), by name; undefined when not found once. */
export function fodsSalaryOf(page: Pick<FodsCapPage, "units"> | undefined, name: string): number | undefined {
  const key = nbaNameKey(name);
  const hits = (page?.units ?? []).filter((u) => u.unit !== "g-league" && u.unit !== "two-way").flatMap((u) => u.contracts).filter((c) => nbaNameKey(c.name) === key && c.salary !== null);
  return hits.length === 1 ? hits[0]!.salary! : undefined;
}

/** The flag's push: who, why, the DPE's amount, the deadline, and that Kyle applies himself. */
export function dpeFlagPush(c: { name: string; why: string; amount?: number; salary?: number; deadline?: string }): { title: string; body: string; path: string } {
  const worth = c.amount !== undefined && c.salary !== undefined ? `a DPE of ${money(c.amount)} (half his ${money(c.salary)} salary)` : "a DPE of half his salary (his salary is not read from FODS yet)";
  return {
    title: `Hawks: ${c.name} could bring a Disabled Player Exception`,
    body: [
      `${c.name}: ${c.why}. If the commissioner approves, he brings ${worth} (CBA Pg. 10).`,
      `It covers one player: a trade for one expiring contract below it, or a 1-year signing below it, and it cannot be combined with any other tool.${c.deadline ? ` It expires at the trade deadline, ${longDay(c.deadline)}.` : ""}`,
      "Apply to Memphis yourself; nothing is posted or sent. Once it is approved, press Approved on the Cap tab and the trade checks use it.",
    ].join("\n"),
    path: DPE_PATH,
  };
}

/** The calendar's trade deadline and the regular season's last day ("2027-01-15", "2027-02-10"). */
export function dpeDates(calendar: HawksCalendar): { deadline?: string; seasonEnds?: string } {
  const at = (id: string) => calendar.dates.find((d) => d.id === id)?.date;
  const deadline = at("trade-deadline");
  const seasonEnds = at("regular-season-ends");
  return { ...(deadline ? { deadline } : {}), ...(seasonEnds ? { seasonEnds } : {}) };
}

/**
 * The daily run's flag: Kyle's players out for the season against the calendar, their salaries from the latest FODS
 * My Team read, each flagged and pushed once (`flagDpes`).
 */
export async function hawksDpeFlags(
  db: Db,
  deps: { now: Date; today: string; ruleset: Pick<Ruleset, "cap">; players: Parameters<typeof outForSeason>[0]; notify: (p: { title: string; body: string; path: string }) => Promise<void>; calendar?: HawksCalendar },
): Promise<{ flagged: string[] }> {
  const season = deps.ruleset.cap?.season;
  if (!season) return { flagged: [] };
  const calendar = deps.calendar ?? parseHawksCalendar(JSON.parse(readFileSync(repoFile("leagues/hawks/calendar.json"), "utf8")));
  const { deadline, seasonEnds } = dpeDates(calendar);
  if (!seasonEnds) return { flagged: [] };
  const candidates = outForSeason(deps.players, seasonEnds);
  if (!candidates.length) return { flagged: [] };
  const [read] = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, "fods-my-team"))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const page = (read?.payload as { page?: FodsCapPage } | undefined)?.page;
  return flagDpes(db, { leagueId: HAWKS, now: deps.now, today: deps.today, season, ...(deadline ? { deadline } : {}), candidates, ...(page ? { page } : {}), ruleset: deps.ruleset, notify: deps.notify });
}

/** The approved, unused DPE the trade checks use today (until the trade deadline), from the league's settings. */
export async function hawksDpeInForce(db: Db, o: { today: string; season?: string; calendar?: HawksCalendar }): Promise<{ player: string; amount: number } | undefined> {
  if (!o.season) return undefined;
  const [row] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, HAWKS));
  if (!row?.settings?.dpes?.length) return undefined;
  const calendar = o.calendar ?? parseHawksCalendar(JSON.parse(readFileSync(repoFile("leagues/hawks/calendar.json"), "utf8")));
  const { deadline } = dpeDates(calendar);
  return dpeInForce(row.settings, { season: o.season, today: o.today, ...(deadline ? { deadline } : {}) });
}

/**
 * Each candidate not yet on record for this season is pushed, then flagged (`settings.dpes`), once. Before the trade
 * deadline only: the DPE expires at it. A failed push throws after the other candidates are done, with no flag stored
 * for that player, so the next run tells him again.
 */
export async function flagDpes(
  db: Db,
  deps: { leagueId: string; now: Date; today: string; season: string; deadline?: string; candidates: readonly DpeCandidate[]; page?: Pick<FodsCapPage, "units">; ruleset: Pick<Ruleset, "cap">; notify: (p: { title: string; body: string; path: string }) => Promise<void> },
): Promise<{ flagged: string[] }> {
  const share = deps.ruleset.cap?.dpe?.value.share;
  if (share === undefined || !deps.candidates.length) return { flagged: [] };
  if (deps.deadline && deps.today > deps.deadline) return { flagged: [] };
  const [row] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, deps.leagueId));
  const known = new Set((row?.settings?.dpes ?? []).filter((x: DpeRecord) => x.season === deps.season).map((x: DpeRecord) => nbaNameKey(x.player)));
  const flagged: string[] = [];
  let pushError: unknown;
  for (const c of deps.candidates) {
    if (known.has(nbaNameKey(c.name))) continue;
    const salary = fodsSalaryOf(deps.page, c.name);
    const amount = salary !== undefined ? Math.floor(share * salary) : undefined;
    // The push first, the record after it (audit R-16): the flag used to be stored first, so a push that threw was
    // never sent (the next run found the flag on record). A crash between the two sends the push twice, the better
    // failure for a flag with a deadline. A push that fails leaves this player for the next run; the others go on.
    try {
      await deps.notify(dpeFlagPush({ ...c, ...(amount ? { amount } : {}), ...(salary !== undefined ? { salary } : {}), ...(deps.deadline ? { deadline: deps.deadline } : {}) }));
    } catch (e) {
      pushError ??= e;
      continue;
    }
    const r = await recordDpe(db, deps.leagueId, { player: c.name, season: deps.season, status: "flagged", ...(amount ? { amount } : {}), why: c.why.slice(0, 80), ...(deps.deadline ? { until: deps.deadline } : {}) }, "system:hawks-daily", deps.now);
    if (r.changed) flagged.push(c.name);
  }
  if (pushError) throw pushError;
  return { flagged };
}
