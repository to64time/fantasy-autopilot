/**
 * The NFL custom scans' rules (Kyle, Oct 29 2026; docs/DASHBOARD.md step 6): when a scan is due, and what each kind finds
 * in a fresh plan. Pure: the worker's `scans-dispatch` builds the plan from the latest roster read and the free feeds
 * (no Yahoo visit; Kyle's choice) and stores what this returns; the site shows the schedules with the same helpers.
 *   - starter in trouble: a starter in the lineup saved on Yahoo is Out, Doubtful, on bye or not expected to play, and
 *     his game has not started; with what the plan would start instead.
 *   - waiver gem: the best free agent at a position beats my weakest player there by `margin` points a week over the
 *     rest of the season (offense), or this week's kicker / defense by `margin` (streaming); never at a position Kyle
 *     hid from pickup suggestions.
 *   - trade watch: an offer waiting on Yahoo (always), and Tuesday's trade ideas worth `minGain` a week or more to me.
 *   - matchup check: this week's win chance below `below`, and/or a preview each time it runs; once a starter's game has
 *     started the plan's win chance is the pre-game one (no live scores), so the `below` alert stays quiet and the
 *     preview says so (audit BUG-065).
 * Each finding carries a key (the week and what it is about), so the same finding is pushed once.
 */
import type { ScanKind, ScanParams, ScanSchedule } from "@fa/db";
import type { Plan } from "./index";
import { type TradeIdeasSnapshot, tradeDeadlinePassed } from "./trades";
import { localInstant, localParts } from "./waivers";

export const SCAN_LABELS: Record<ScanKind, string> = {
  "starter-trouble": "Starter in trouble",
  "waiver-gem": "Waiver gem",
  "trade-watch": "Trade watch",
  "matchup-check": "Matchup check",
};

/** What a new scan of each kind starts with on the site. */
export const SCAN_DEFAULT_PARAMS: Record<ScanKind, ScanParams> = {
  "starter-trouble": {},
  "waiver-gem": { margin: 2 },
  "trade-watch": { minGain: 2 },
  "matchup-check": { below: 0.4 },
};

const DAY_MS = 86_400_000;
const LOOK_BACK_DAYS = 8;
const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** A schedule's clock times in a day ("every 3 hours from 08:00 to 22:00" → 08:00, 11:00, ..., 20:00). */
export function slotTimes(schedule: ScanSchedule): string[] {
  if ("times" in schedule) return [...schedule.times].sort();
  const out: string[] = [];
  for (let m = toMinutes(schedule.from); m <= toMinutes(schedule.to); m += schedule.everyHours * 60) out.push(hhmm(m));
  return out;
}

/** Every slot of the schedule in (after, upTo], oldest first; never more than eight days back. */
export function scanSlots(schedule: ScanSchedule, after: Date, upTo: Date, tz: string): Date[] {
  const from = Math.max(after.getTime(), upTo.getTime() - LOOK_BACK_DAYS * DAY_MS);
  const last = localParts(upTo, tz).date;
  const times = slotTimes(schedule);
  const out: Date[] = [];
  let day = localParts(new Date(from), tz).date;
  for (let i = 0; i <= LOOK_BACK_DAYS + 1 && day <= last; i++) {
    const noon = localInstant(day, "12:00", tz);
    if ((schedule.days as string[]).includes(localParts(noon, tz).weekday)) {
      for (const t of times) {
        const at = localInstant(day, t, tz);
        if (at.getTime() > from && at.getTime() > after.getTime() && at.getTime() <= upTo.getTime()) out.push(at);
      }
    }
    day = localParts(new Date(noon.getTime() + DAY_MS), tz).date;
  }
  return out.sort((a, b) => a.getTime() - b.getTime());
}

/** The slot a scan is due for: the newest one since its last run (or since it was made); undefined when none passed. */
export function dueSlot(scan: { schedule: ScanSchedule; lastRunAt: Date | null; createdAt: Date }, now: Date, tz: string): Date | undefined {
  return scanSlots(scan.schedule, scan.lastRunAt ?? scan.createdAt, now, tz).at(-1);
}

/** The next slot after `now` (the Settings page shows it). */
export function nextSlot(schedule: ScanSchedule, now: Date, tz: string): Date | undefined {
  return scanSlots(schedule, now, new Date(now.getTime() + LOOK_BACK_DAYS * DAY_MS), tz)[0];
}

/** "Sun, Thu at 09:30, 13:00" / "Mon-Fri every 3 h, 08:00-22:00" (local times; the caller says the zone). */
export function describeSchedule(schedule: ScanSchedule): string {
  const all = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const d = schedule.days as string[];
  const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri"];
  const days = d.length === 7 ? "Every day" : d.length === 5 && weekdays.every((x) => d.includes(x)) ? "Mon-Fri" : all.filter((x) => d.includes(x)).join(", ");
  if ("times" in schedule) return `${days} at ${schedule.times.join(", ")}`;
  return `${days} every ${schedule.everyHours} h, ${schedule.from}-${schedule.to}`;
}

const pct = (p: number) => `${Math.round(100 * p)}%`;

/** The threshold in words, for the Settings page and the push. */
export function describeParams(kind: ScanKind, p: ScanParams): string {
  switch (kind) {
    case "starter-trouble":
      return "Out, Doubtful, on bye or not playing, before kickoff";
    case "waiver-gem":
      return `a free agent ${p.margin ?? 0} or more points a week better`;
    case "trade-watch":
      return `offers waiting, and ideas worth ${p.minGain ?? 0}+ a week`;
    case "matchup-check":
      return [p.below !== undefined ? `win chance under ${pct(p.below)}` : "", p.preview ? "a preview each run" : ""].filter(Boolean).join("; ");
  }
}

export interface ScanFinding {
  key: string;
  title: string;
  body: string;
  /** The site page that shows it. */
  path: string;
  details?: Record<string, unknown>;
}

export interface ScanInputs {
  leagueId: string;
  /** A plan built for this run (from the latest roster read; nothing recorded in the ledger). */
  plan?: Plan;
  /** The newest `trade-ideas` snapshot (Tuesday's grade-week). */
  tradeIdeas?: TradeIdeasSnapshot;
  /** Team names by team number, for the trade lines. */
  teamNames?: Record<string, string>;
  /** The schedule slot this run is for (a preview is keyed on it: one per run, never twice for a retried run). */
  slot?: Date;
  now: Date;
  tz: string;
}

const signed = (x: number, digits = 1) => `${x >= 0 ? "+" : ""}${x.toFixed(digits)}`;
const isStarterSlot = (slot: string) => slot !== "BN" && slot !== "IR";

function kickoffText(at: Date | undefined, tz: string): string {
  if (!at) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", minute: "2-digit" }).format(at);
}

function starterTrouble(plan: Plan, i: ScanInputs): ScanFinding[] {
  const before = plan.previousLineup.filter((a) => isStarterSlot(a.slot));
  const after = plan.lineup.filter((a) => isStarterSlot(a.slot));
  const beforeIds = new Set(before.map((a) => a.playerId));
  const afterIds = new Set(after.map((a) => a.playerId));
  const total = (rows: typeof before) => rows.reduce((s, a) => s + (plan.forecasts[a.playerId]?.expected ?? 0), 0);
  const gain = total(after) - total(before);
  const incoming = after.filter((a) => !beforeIds.has(a.playerId)).map((a) => `${plan.forecasts[a.playerId]?.name ?? a.playerId} (${a.slot})`);
  const out: ScanFinding[] = [];
  for (const a of before) {
    const f = plan.forecasts[a.playerId];
    if (!f || f.locked) continue;
    const why = f.onBye ? "on bye" : f.status === "O" ? "Out" : f.status === "D" ? "Doubtful" : f.pPlay <= 0 ? "not expected to play" : undefined;
    if (!why) continue;
    const kick = f.onBye ? "" : kickoffText(f.kickoff, i.tz);
    const swap = !afterIds.has(a.playerId) && incoming.length ? `The plan would start ${incoming.join(", ")} instead (${signed(gain)} pts projected).` : "The plan has nobody better to start.";
    out.push({
      key: `${plan.periodKey}|${a.playerId}|${why}`,
      title: `${f.name} is ${why}`,
      body: `${f.name} (${f.position}${f.team ? `, ${f.team}` : ""}), starting at ${a.slot}, is ${why}${kick ? `; kickoff ${kick} PT` : ""}. ${swap}`,
      path: `/l/${i.leagueId}/lineup`,
      details: { playerId: a.playerId, slot: a.slot, why, pPlay: f.pPlay, gain, incoming },
    });
  }
  return out;
}

function waiverGem(plan: Plan, margin: number, i: ScanInputs): ScanFinding[] {
  const out: ScanFinding[] = [];
  const weeks = plan.rosWeeksEquivalent;
  const mine = plan.rosterValues;
  if (weeks && weeks > 0 && mine) {
    for (const pos of ["QB", "RB", "WR", "TE"] as const) {
      if (plan.hiddenPickupPositions?.includes(pos)) continue;
      const best = (plan.freeAgents ?? []).filter((f) => f.position === pos).sort((a, b) => b.ros - a.ros)[0];
      const weakest = mine.filter((p) => p.position === pos && !p.protected).sort((a, b) => a.value - b.value)[0];
      if (!best || !weakest) continue;
      const gain = (best.ros - weakest.value) / weeks;
      if (gain < margin) continue;
      out.push({
        key: `${plan.periodKey}|${best.id}`,
        title: `Waiver gem: ${best.name} (${pos})`,
        body: `${best.name} (${pos}${best.team ? `, ${best.team}` : ""}) is worth ${(best.ros / weeks).toFixed(1)} a week over the rest of the season, ${gain.toFixed(1)} more than ${weakest.name}, your weakest ${pos}${weakest.starter ? " (a starter)" : ""}. Add / drop is on the Lineup page.`,
        path: `/l/${i.leagueId}/lineup`,
        details: { add: best.id, drop: weakest.id, gainPerWeek: gain },
      });
    }
  }
  for (const s of plan.streaming) {
    if (!s.best || s.gain < margin) continue;
    // The plan itself skips a stream whose current K / DEF is protected (owner preference): so does the scan (audit BUG-134).
    if (s.current && mine?.find((p) => p.id === s.current!.id)?.protected) continue;
    out.push({
      key: `${plan.periodKey}|${s.best.id}`,
      title: `Waiver gem: ${s.best.name} (${s.position}, this week)`,
      body: `${s.best.name} is worth ${s.best.expected.toFixed(1)} this week, ${s.gain.toFixed(1)} more than ${s.current ? s.current.name : "an empty slot"}. Add / drop is on the Lineup page.`,
      path: `/l/${i.leagueId}/lineup`,
      details: { add: s.best.id, drop: s.current?.id ?? null, gainThisWeek: s.gain },
    });
  }
  return out;
}

const IDEAS_PER_RUN = 3;

function tradeWatch(plan: Plan | undefined, minGain: number, i: ScanInputs): ScanFinding[] {
  const out: ScanFinding[] = [];
  const teamName = (n: number | undefined, fallback?: string) => fallback ?? (n !== undefined ? i.teamNames?.[String(n)] ?? `Team ${n}` : "another team");
  for (const o of plan?.tradeOffers ?? []) {
    const name = (id: string) => o.offer.names?.[id] ?? id;
    const give = o.graded?.giveNames ?? o.offer.give.map(name);
    const get = o.graded?.getNames ?? o.offer.get.map(name);
    const perWeek = o.graded?.grade.mine.perWeek;
    out.push({
      key: `offer|${o.offer.id}`,
      title: `Trade offer from ${teamName(o.offer.otherTeam, o.offer.otherTeamName)}`,
      body: `You give ${give.join(" + ")}, you get ${get.join(" + ")}${perWeek !== undefined ? `: ${signed(perWeek)} a week for you` : ""}${o.decision ? `; the plan says ${o.decision}` : o.hold ? `; ${o.hold}` : ""}. Answer it on the Trades page.`,
      path: `/l/${i.leagueId}/trades`,
      details: { offerId: o.offer.id, perWeek, decision: o.decision ?? null },
    });
  }
  const snap = i.tradeIdeas;
  // A snapshot built before the trade deadline still lists ideas: none are raised once it has passed.
  if (snap && !(snap.ruleset && tradeDeadlinePassed(snap.ruleset, i.now))) {
    const ideas = snap.ideas.filter((x) => x.grade.mine.perWeek >= minGain).sort((a, b) => b.grade.mine.perWeek - a.grade.mine.perWeek).slice(0, IDEAS_PER_RUN);
    for (const x of ideas) {
      out.push({
        key: `idea|${snap.periodKey}|${x.team}|${x.giveNames.join("+")}|${x.getNames.join("+")}`,
        title: `Trade idea with ${teamName(x.team)}`,
        body: `Give ${x.giveNames.join(" + ")}, get ${x.getNames.join(" + ")}: ${signed(x.grade.mine.perWeek)} a week for you, ${signed(x.grade.theirs.perWeek)} for them. 👍 or 👎 it on the Trades page.`,
        path: `/l/${i.leagueId}/trades`,
        details: { team: x.team, give: x.giveNames, get: x.getNames, perWeek: x.grade.mine.perWeek },
      });
    }
  }
  return out;
}

function matchupCheck(plan: Plan, p: ScanParams, i: ScanInputs): ScanFinding[] {
  const wp = plan.winProbability;
  if (wp === undefined || !plan.opponentTotal) return [];
  const week = plan.period.week !== undefined ? `Week ${plan.period.week}` : "This week";
  const line = `${pct(wp)} to win (${plan.myTotal.mean.toFixed(1)} vs ${plan.opponentTotal.mean.toFixed(1)} expected; your range ${plan.myTotal.p10.toFixed(0)}-${plan.myTotal.p90.toFixed(0)})`;
  // Games under way: the number ignores the points already scored, so it is labeled and never alerts (audit BUG-065).
  const live = plan.matchupInProgress;
  const started = live ? live.mine + live.theirs : 0;
  const preGame = started ? `; pre-game projection: ${started} starter${started === 1 ? "'s game has" : "s' games have"} started and the points scored so far are not counted` : "";
  const out: ScanFinding[] = [];
  if (p.below !== undefined && wp < p.below && !started) {
    out.push({ key: `${plan.periodKey}|below`, title: `Matchup check: ${pct(wp)} to win`, body: `${week}: ${line}, under your ${pct(p.below)} line.`, path: `/l/${i.leagueId}/matchup`, details: { winProbability: wp, below: p.below } });
  }
  if (p.preview) {
    out.push({ key: `${plan.periodKey}|preview|${i.slot ? i.slot.toISOString() : localParts(i.now, i.tz).date}`, title: `Matchup preview: ${pct(wp)} to win${started ? " (pre-game)" : ""}`, body: `${week}: ${line}${preGame}.`, path: `/l/${i.leagueId}/matchup`, details: { winProbability: wp, ...(started ? { preGame: true, startersStarted: started } : {}) } });
  }
  return out;
}

/** What a scan finds in this run's inputs; nothing when the input it reads is missing. */
export function evaluateScan(kind: ScanKind, params: ScanParams, i: ScanInputs): ScanFinding[] {
  switch (kind) {
    case "starter-trouble":
      return i.plan ? starterTrouble(i.plan, i) : [];
    case "waiver-gem":
      return i.plan ? waiverGem(i.plan, params.margin ?? 0, i) : [];
    case "trade-watch":
      return tradeWatch(i.plan, params.minGain ?? 0, i);
    case "matchup-check":
      return i.plan ? matchupCheck(i.plan, params, i) : [];
  }
}

/** One push for a scan run's new findings: "HypeSeason: starter in trouble" and up to four lines. */
export function scanPush(leagueName: string, kind: ScanKind, findings: readonly ScanFinding[]): { title: string; body: string; path: string } {
  const lines = findings.slice(0, 4).map((f) => f.body);
  if (findings.length > 4) lines.push(`and ${findings.length - 4} more on the to-do`);
  return { title: `${leagueName}: ${SCAN_LABELS[kind].toLowerCase()}${findings.length > 1 ? ` (${findings.length})` : ""}`, body: lines.join("\n"), path: findings[0]?.path ?? "/" };
}
