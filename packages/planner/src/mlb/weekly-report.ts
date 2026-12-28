/**
 * The weekly Gwinnett report (Kyle, Dec 11 2026: "all of them if you can", on the project chat's list of Gwinnett
 * builds: a Sunday report on the NL East race, money against the 2027 tax line, the farm and the open moves;
 * docs/BASEBALL-REPORT.md). Modelled on the Hawks' weekly GM report (`../weekly-report.ts`): pure, built from what the
 * jobs already stored (the GM desk's reads of FODS and the league's Slack, the ledger) and the model's player values,
 * and it returns the page's sections and one short push, a line a section.
 *
 * Gwinnett competes for the NL East in 2027 (Kyle's card, Dec 10 2026) and may go up to $20M over the tax line to win
 * it (his card the same night), so the race leads, then the money against that ceiling. In the offseason the race is
 * the model's projected lineup strength on the current rosters (`strength.ts`); the season's standings join it once
 * the desk reads them.
 */
import { type BaseballActivity, type BaseballDeskRead, type BaseballDeskSlackPost, type BaseballPageState, type BaseballRosterPage, type BaseballTableRow, calendarDay, gist, money } from "./desk";
import { type Farm, HIT_SLOTS, type MlbValuesFile, type TeamStrength, bestPar, leagueFarms, leagueStrength, onTeamIn, valueOf } from "./strength";
import type { ReportMove } from "../weekly-report";
import { pacificDay } from "@fa/core";

export const GWINNETT_REPORT_KIND = "baseball-weekly-report";

export interface GwinnettReportConfig {
  myTeam: { id: string; name: string };
  /** The league's short name ("AAA"). */
  league: string;
  divisions: Record<string, string[]>;
  /** Each division team's FODS team id, by its name in `divisions`, so a team FODS renames stays in its division. */
  teamIds?: Record<string, string>;
  playoffs: { perLeague: number; divisionWinners: number };
  /** Kyle's direction, as he picked it. */
  goal?: string;
  money: {
    /** How far over the tax line Kyle allows (his card, Dec 10 2026: $20M). */
    overMax: number;
    buyInPerMillion: number;
    taxRates: Array<{ overUpTo: number | null; first: number; second: number; third: number }>;
    /** Straight seasons over before a season (2027: 1, Gwinnett paid tax in 2026). */
    seasonsOverBefore: Record<string, number>;
    penalties: string;
  };
  /** Dates this many days ahead are listed. */
  deadlineDays: number;
  /** A starting slot under this PAR is called thin. */
  lineupThinPar: number;
}

export interface RostersRead {
  readAt: string;
  teams: BaseballRosterPage[];
}

export interface GwinnettReportInput {
  now: Date;
  config: GwinnettReportConfig;
  /** The model's player values (`fixtures/models/mlb-values-<season>.json`); undefined when the file is missing. */
  values?: MlbValuesFile;
  /** All 30 rosters, newest, and the read about a week before it (for the week's change). */
  rosters?: RostersRead;
  rostersBefore?: RostersRead;
  /** The GM desk's newest morning read, and the one about a week before. */
  desk?: BaseballDeskRead;
  deskBefore?: BaseballDeskRead;
  /** The league Slack's tagged posts (the digest), newest first. */
  slack?: BaseballDeskSlackPost[];
  /** The baseball league's ledger: what waits on Kyle, and what settled in the week. */
  waiting: readonly ReportMove[];
  settled: readonly ReportMove[];
}

export interface GwinnettReportSection {
  id: "race" | "money" | "farm" | "moves" | "league";
  title: string;
  /** The push's one line for it. */
  headline: string;
  lines: string[];
}

export interface GwinnettReport {
  generatedAt: string;
  /** The Sunday it covers, Pacific ("YYYY-MM-DD"). */
  weekOf: string;
  season: number;
  sections: GwinnettReportSection[];
  push: { title: string; body: string };
  /** Numbers for the next report and the site. */
  numbers: {
    strength?: Array<Pick<TeamStrength, "team" | "total" | "rank">>;
    farm?: Array<Pick<Farm, "team" | "totalM" | "rank">>;
    payroll?: number;
    taxLine?: number;
  };
}

const TZ = "America/Los_Angeles";
const WEEK_MS = 7 * 86_400_000;
const shortDate = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: iso.length === 10 ? "UTC" : TZ });
const shortWhen = (iso: string) => new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: TZ });
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
const int = (x: number) => Math.round(x).toLocaleString("en-US");
const signed = (x: number, unit = "") => {
  const r = Math.round(x);
  return r === 0 ? "no change" : `${r > 0 ? "+" : "−"}${Math.abs(r).toLocaleString("en-US")}${unit}`;
};
const usd = (x: number) => `$${x.toFixed(2)}`;
const mOf = (x: number) => `$${x >= 10 ? Math.round(x) : x.toFixed(1)}M`;
const short = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const plural = (n: number, w: string, ws = `${w}s`) => `${n} ${n === 1 ? w : ws}`;

/** The season the report looks at: from November on, the next one (the offseason's moves are for it). */
export function reportSeason(now: Date): number {
  const [y, m] = pacificDay(now).split("-").map(Number);
  return y! + (m! >= 11 ? 1 : 0);
}

/** The real dollars a payroll costs (FODS's buy-in up to the line, the CBA's luxury tax over it). */
export function realCost(payroll: number, line: number, cfg: GwinnettReportConfig["money"], offense: number): { buyIn: number; tax: number; total: number } {
  const buyIn = Math.round((Math.min(Math.max(payroll, 0), line) / 1e6) * cfg.buyInPerMillion * 100) / 100;
  const over = payroll - line;
  let tax = 0;
  let lower = 0;
  const key = offense <= 1 ? "first" : offense === 2 ? "second" : "third";
  for (const b of cfg.taxRates) {
    if (over <= 0) break;
    const upper = b.overUpTo ?? Infinity;
    const part = Math.min(over, upper) - lower;
    if (part > 0) tax += (part / 1e6) * b[key];
    if (over <= upper) break;
    lower = upper;
  }
  tax = Math.round(tax * 100) / 100;
  return { buyIn, tax, total: Math.round((buyIn + tax) * 100) / 100 };
}

/** The NL's playoff picture by projected strength: division leaders first (by strength), then the wild cards. */
export function projectedSeeds(strength: readonly TeamStrength[], divisions: Record<string, string[]>, leaguePrefix: string, playoffs: GwinnettReportConfig["playoffs"]): { seeds: TeamStrength[]; lastIn?: TeamStrength } {
  const mine = Object.entries(divisions).filter(([d]) => d.startsWith(leaguePrefix));
  const by = new Map(strength.map((t) => [t.team, t]));
  const leaders = mine.map(([, teams]) => teams.map((t) => by.get(t)).filter((t): t is TeamStrength => !!t).sort((a, b) => b.total - a.total)[0]).filter((t): t is TeamStrength => !!t).sort((a, b) => b.total - a.total).slice(0, playoffs.divisionWinners);
  const rest = mine.flatMap(([, teams]) => teams).map((t) => by.get(t)).filter((t): t is TeamStrength => !!t && !leaders.includes(t)).sort((a, b) => b.total - a.total);
  const seeds = [...leaders, ...rest.slice(0, playoffs.perLeague - leaders.length)];
  return { seeds, ...(seeds.length ? { lastIn: seeds[seeds.length - 1] } : {}) };
}

/** Players who joined or left a team between two reads, with what each is worth at his best slot: only players
 * signed for the season (PAR > 0), so a contract that ended at FODS's rollover does not read as a loss. */
function rosterMoves(now: BaseballRosterPage | undefined, before: BaseballRosterPage | undefined, values: MlbValuesFile, season: number): { added: string[]; lost: string[] } {
  if (!now || !before) return { added: [], lost: [] };
  const onNow = new Set(now.players.map((p) => p.id));
  const onBefore = new Set(before.players.map((p) => p.id));
  const known = new Set(values.known ?? []);
  const worth = (p: BaseballRosterPage["players"][number]) => {
    const v = valueOf(values, p, known);
    return v ? bestPar(v, values.replacement) : 0;
  };
  const fmt = (p: BaseballRosterPage["players"][number]) => `${p.name} (${int(worth(p))})`;
  const counts = (p: BaseballRosterPage["players"][number]) => worth(p) >= 1 && onTeamIn(p, season);
  return {
    added: now.players.filter((p) => !onBefore.has(p.id) && counts(p)).sort((a, b) => worth(b) - worth(a)).map(fmt),
    lost: before.players.filter((p) => !onNow.has(p.id) && counts(p)).sort((a, b) => worth(b) - worth(a)).map(fmt),
  };
}

/** The rosters with Gwinnett's own replaced by the desk's read when that is newer (it is read every morning). */
function withMine(rosters: RostersRead | undefined, desk: BaseballDeskRead | undefined, myName: string, myId: string): BaseballRosterPage[] | undefined {
  if (!rosters) return undefined;
  const mine = desk?.myTeam && desk.readAt > rosters.readAt ? desk.myTeam : undefined;
  return rosters.teams.map((t) => (mine && (t.team === myName || t.teamId === myId) ? { ...mine, team: t.team, ...(t.teamId ? { teamId: t.teamId } : {}) } : t));
}

/** A team carried in a roster read from an earlier one (the desk marks it `carriedFrom`, the time it was really read). */
export interface CarriedTeam {
  team: string;
  readAt: string;
}

/**
 * A team the newest read missed (FODS answered an error for its page) keeps its roster from the read before, so the
 * league, the division and the farms stay whole. `carried` names those teams with when each roster was really read
 * (also a team the desk itself carried, `carriedFrom`); `unread` the division teams in neither read.
 */
export function fillMissedTeams(teams: BaseballRosterPage[] | undefined, before: BaseballRosterPage[] | undefined, divisions: Record<string, string[]>, beforeReadAt?: string): { teams: BaseballRosterPage[] | undefined; carried: CarriedTeam[]; unread: string[] } {
  if (!teams) return { teams, carried: [], unread: [] };
  const has = (list: BaseballRosterPage[], t: BaseballRosterPage) => list.some((x) => x.team === t.team || (!!t.teamId && x.teamId === t.teamId));
  const from = (t: BaseballRosterPage) => (t as BaseballRosterPage & { carriedFrom?: string }).carriedFrom;
  const filled = (before ?? []).filter((t) => !has(teams, t));
  const carried: CarriedTeam[] = [
    ...teams.filter((t) => from(t)).map((t) => ({ team: t.team, readAt: from(t)! })),
    ...filled.map((t) => ({ team: t.team, readAt: from(t) ?? beforeReadAt ?? "" })),
  ];
  const all = [...teams, ...filled];
  const names = new Set(all.map((t) => t.team));
  const unread = Object.values(divisions).flat().filter((t) => !names.has(t));
  return { teams: all, carried, unread };
}

function raceSection(input: GwinnettReportInput, season: number, teams: BaseballRosterPage[] | undefined, before: BaseballRosterPage[] | undefined, missed: { carried: CarriedTeam[]; unread: string[] } = { carried: [], unread: [] }): { section: GwinnettReportSection; strength?: TeamStrength[] } {
  const { config, values } = input;
  const me = config.myTeam.name;
  const divName = Object.entries(config.divisions).find(([, ts]) => ts.includes(me))?.[0] ?? "the division";
  const title = `${divName} race`;
  if (!values || !teams?.length) {
    const why = !values ? "the model's player values are not in the repo yet" : "no roster read on record yet (the GM desk reads all 30 on Sundays)";
    return { section: { id: "race", title, headline: `${divName}: no projection this week (${why}).`, lines: [`No projection this week: ${why}.`] } };
  }
  const strength = leagueStrength(teams, values, season);
  const was = before?.length ? new Map(leagueStrength(before, values, season).map((t) => [t.team, t])) : undefined;
  const by = new Map(strength.map((t) => [t.team, t]));
  const mine = by.get(me);
  const division = (config.divisions[divName] ?? []).map((t) => by.get(t)).filter((t): t is TeamStrength => !!t).sort((a, b) => b.total - a.total);
  const lines: string[] = [`Projected ${season} lineup strength: points above replacement of the best daily lineup on FODS's rosters of ${shortWhen(input.rosters!.readAt)}, with the model's values of ${shortDate(values.modelDate)}.`];
  if (missed.carried.length) lines.push(`Not in this read (FODS's page failed): ${missed.carried.map((c) => (c.readAt ? `${c.team} (its roster of ${shortWhen(c.readAt)} is used)` : c.team)).join(", ")}.`);
  if (missed.unread.length) lines.push(`No roster on record for ${missed.unread.join(", ")}: left out of the ranks.`);
  division.forEach((t, i) => {
    const w = was?.get(t.team);
    const carried = missed.carried.find((c) => c.team === t.team);
    const week = carried ? (carried.readAt ? `, roster of ${shortDate(carried.readAt)}` : "") : w ? `, ${signed(t.total - w.total)} this week` : "";
    lines.push(`${i + 1}. ${t.team === me ? `${t.team} (you)` : t.team}: ${int(t.total)}, ${ordinal(t.rank)} of ${strength.length}${week}.`);
  });
  let headline = `${divName}: no projection for ${me}.`;
  if (mine) {
    const pos = division.indexOf(mine) + 1;
    const leader = division[0]!;
    const second = division[1];
    const gap = pos === 1 ? (second ? `${int(mine.total - second.total)} ahead of ${second.team}` : "alone") : `${int(leader.total - mine.total)} behind ${leader.team} (${int(mine.total)} vs ${int(leader.total)})`;
    lines.push(pos === 1 ? `You lead the ${divName} by ${gap.replace(/ ahead of /, " over ")}.` : `You are ${ordinal(pos)} in the ${divName}, ${gap}.`);
    const prefix = divName.split(" ")[0]!;
    const { seeds, lastIn } = projectedSeeds(strength, config.divisions, prefix, config.playoffs);
    const leagueTeams = Object.entries(config.divisions).filter(([d]) => d.startsWith(prefix)).flatMap(([, ts]) => ts);
    const leagueRank = strength.filter((t) => leagueTeams.includes(t.team)).findIndex((t) => t.team === me) + 1;
    const seed = seeds.findIndex((t) => t.team === me) + 1;
    const playoff = seed ? `in as the ${ordinal(seed)} seed by projection` : lastIn ? `${int(lastIn.total - mine.total)} short of the last playoff spot (${lastIn.team}, ${int(lastIn.total)})` : "";
    lines.push(`${prefix}: ${ordinal(leagueRank)} of ${leagueTeams.length}${playoff ? `; ${playoff}` : ""} (${config.playoffs.perLeague} make it: ${config.playoffs.divisionWinners} division winners and ${config.playoffs.perLeague - config.playoffs.divisionWinners} wild cards).`);
    const w = was?.get(me);
    headline = `${divName}: ${ordinal(pos)}, ${gap}${w ? `; ${signed(mine.total - w.total)} this week` : ""}.`;
    // The lineup's thin spots: empty or under the line, where a signing or trade adds the most.
    const filled = new Map<string, number[]>();
    for (const s of mine.starters) filled.set(s.slot, [...(filled.get(s.slot) ?? []), s.par]);
    const thin: string[] = [];
    for (const slot of new Set<string>([...HIT_SLOTS, "SP", "RP"])) {
      const need = slot === "OF" ? 3 : slot === "SP" ? 6 : slot === "RP" ? 4 : 1;
      const have = (filled.get(slot) ?? []).sort((a, b) => b - a);
      const weak = [...have.filter((p) => p < config.lineupThinPar), ...new Array<number>(Math.max(0, need - have.length)).fill(0)];
      if (weak.length) thin.push(`${slot} ${weak.map((p) => (p > 0 ? int(p) : "none")).join(", ")}`);
    }
    if (thin.length) lines.push(`Your thin spots (PAR under ${config.lineupThinPar}, "none" = no starter above replacement): ${thin.join("; ")}.`);
  }
  // Who moved the division this week.
  if (before?.length) {
    const prev = new Map(before.map((t) => [t.team, t]));
    for (const t of config.divisions[divName] ?? []) {
      const m = rosterMoves(teams.find((x) => x.team === t), prev.get(t), values, season);
      if (m.added.length || m.lost.length) lines.push(`${t === me ? "You" : t}: ${[m.added.length ? `added ${m.added.slice(0, 4).join(", ")}` : "", m.lost.length ? `lost ${m.lost.slice(0, 4).join(", ")}` : ""].filter(Boolean).join("; ")}.`);
    }
  } else lines.push("The week's change starts with next Sunday's report (no earlier roster read to compare).");
  return { section: { id: "race", title, headline, lines }, strength };
}

function moneySection(input: GwinnettReportInput, season: number, teams: BaseballRosterPage[] | undefined): { section: GwinnettReportSection; payroll?: number; taxLine?: number } {
  const { config } = input;
  const y = String(season);
  const fin = input.desk?.myTeam?.financials;
  const payroll = fin?.["Total Payroll"]?.[y];
  const line = fin?.["Luxury Tax Limit"]?.[y];
  const title = `Money: ${season} against the tax line`;
  if (payroll === undefined || line === undefined) return { section: { id: "money", title, headline: `Money: no ${season} payroll on record (the GM desk reads it each morning).`, lines: [`No ${season} payroll on record: the GM desk reads Gwinnett's roster page each morning.`] } };
  const ceiling = line + config.money.overMax;
  const room = line - payroll;
  const toCeiling = ceiling - payroll;
  const prev = input.deskBefore?.myTeam?.financials?.["Total Payroll"]?.[y];
  const change = prev !== undefined ? payroll - prev : undefined;
  const changeText = change === undefined ? "" : change === 0 ? "no change this week" : `${change > 0 ? "+" : "−"}${money(Math.abs(change))} this week`;
  const offense = (config.money.seasonsOverBefore[y] ?? 0) + 1;
  const cost = realCost(payroll, line, config.money, offense);
  const lines = [
    `${season} payroll ${money(payroll)} on FODS${changeText ? ` (${changeText})` : ""}: ${room >= 0 ? `${money(room)} under` : `${money(-room)} over`} the ${money(line)} tax line.`,
    `Your ceiling, up to ${money(config.money.overMax)} over (your card): ${money(ceiling)}, ${toCeiling >= 0 ? `${money(toCeiling)} of room left` : `${money(-toCeiling)} past it`}.`,
    `What it costs at this payroll: ${usd(cost.total)} (buy-in ${usd(cost.buyIn)}${cost.tax ? `, luxury tax ${usd(cost.tax)} at the ${offense === 2 ? "repeat-offender" : offense >= 3 ? "third-season" : "first-season"} rate` : ""}).`,
  ];
  if (room > 0) {
    const atCeiling = realCost(ceiling, line, config.money, offense);
    lines.push(`At the ceiling it would be ${usd(atCeiling.total)} (tax ${usd(atCeiling.tax)}${offense === 2 ? ": 2026 was over, so a 2027 over is a second straight season" : ""}). ${config.money.penalties}`);
  } else lines.push(config.money.penalties);
  const nextY = String(season + 1);
  const next = fin?.["Total Payroll"]?.[nextY];
  const nextLine = fin?.["Luxury Tax Limit"]?.[nextY];
  if (next !== undefined && nextLine !== undefined) lines.push(`${nextY} already committed: ${money(next)} (${nextLine - next >= 0 ? `${money(nextLine - next)} under` : `${money(next - nextLine)} over`} its line).`);
  // The division's money: how much room each rival has to add.
  const divName = Object.entries(config.divisions).find(([, ts]) => ts.includes(config.myTeam.name))?.[0];
  if (divName && teams?.length) {
    const rivals = (config.divisions[divName] ?? []).filter((t) => t !== config.myTeam.name).flatMap((t) => {
      const r = teams.find((x) => x.team === t);
      const p = r?.financials["Total Payroll"]?.[y];
      const l = r?.financials["Luxury Tax Limit"]?.[y];
      return p !== undefined && l !== undefined ? [{ team: t, payroll: p, room: l - p }] : [];
    });
    if (rivals.length) lines.push(`${divName} rivals' ${season} room: ${rivals.sort((a, b) => b.room - a.room).map((r) => `${r.team} ${r.room >= 0 ? money(r.room) : `${money(-r.room)} over`} (payroll ${money(r.payroll)})`).join("; ")}.`);
  }
  const headline = `Money: ${season} ${money(payroll)}, ${room >= 0 ? `${money(room)} under the line` : `${money(-room)} over the line`}, ${toCeiling >= 0 ? `${money(toCeiling)} to your ceiling` : `${money(-toCeiling)} past your ceiling`}${changeText ? ` (${changeText})` : ""}.`;
  return { section: { id: "money", title, headline, lines }, payroll, taxLine: line };
}

function farmSection(input: GwinnettReportInput, teams: BaseballRosterPage[] | undefined, before: BaseballRosterPage[] | undefined): { section: GwinnettReportSection; farms?: Farm[] } {
  const { config, values } = input;
  const me = config.myTeam.name;
  const title = "Farm and prospects";
  if (!values || !teams?.length) return { section: { id: "farm", title, headline: "Farm: no read this week.", lines: ["No farm this week: it needs the roster read and the model's prospect values."] } };
  const farms = leagueFarms(teams, values);
  const mine = farms.find((f) => f.team === me);
  if (!mine) return { section: { id: "farm", title, headline: "Farm: Gwinnett not on the roster read.", lines: ["Gwinnett was not on the roster read."] }, farms };
  const was = before?.length ? leagueFarms(before, values).find((f) => f.team === me) : undefined;
  const lines = [`${mOf(mine.totalM)} in ${plural(mine.prospects.length, "prospect")}, ${ordinal(mine.rank)} of ${farms.length} (the prospect board's values of ${shortDate(values.modelDate)}; the top farm: ${farms[0]!.team} ${mOf(farms[0]!.totalM)}).`];
  if (mine.prospects.length) lines.push(`Top: ${mine.prospects.slice(0, 5).map((p) => `${p.name} (${[p.org, p.level, p.age !== undefined ? `${p.age}` : ""].filter(Boolean).join(", ")}) ${mOf(p.valueM)}`).join("; ")}.`);
  if (was) {
    const had = new Set(was.prospects.map((p) => p.id));
    const has = new Set(mine.prospects.map((p) => p.id));
    const added = mine.prospects.filter((p) => !had.has(p.id));
    const lost = was.prospects.filter((p) => !has.has(p.id));
    lines.push(added.length || lost.length ? `This week: ${[added.length ? `added ${added.map((p) => `${p.name} ${mOf(p.valueM)}`).join(", ")}` : "", lost.length ? `lost ${lost.map((p) => `${p.name} ${mOf(p.valueM)}`).join(", ")}` : ""].filter(Boolean).join("; ")} (${signed(mine.totalM - was.totalM, "M")}).` : "No prospect in or out this week.");
  }
  const divName = Object.entries(config.divisions).find(([, ts]) => ts.includes(me))?.[0];
  if (divName) {
    const rivals = farms.filter((f) => f.team !== me && (config.divisions[divName] ?? []).includes(f.team));
    if (rivals.length) lines.push(`${divName} farms: ${rivals.map((f) => `${f.team} ${ordinal(f.rank)} (${mOf(f.totalM)})`).join(", ")}.`);
  }
  const top = mine.prospects[0];
  return { section: { id: "farm", title, headline: `Farm: ${mOf(mine.totalM)}, ${ordinal(mine.rank)} of ${farms.length}${top ? `; top ${top.name} ${mOf(top.valueM)}` : ""}${was && Math.round(mine.totalM - was.totalM) ? ` (${signed(mine.totalM - was.totalM, "M")} this week)` : ""}.`, lines }, farms };
}

const isMine = (cells: Record<string, string>, me: string) => Object.values(cells).some((v) => v.includes(me));
/** A page state's identity, its cells in name order (a stored read comes back from jsonb with its keys reordered). */
const stateKey = (s: BaseballPageState) => JSON.stringify([s.text, s.tables.map((t) => t.rows.map((r) => Object.entries(r.cells).sort(([a], [b]) => a.localeCompare(b))))]);

function movesSection(input: GwinnettReportInput, today: string): GwinnettReportSection {
  const { config, desk } = input;
  const me = config.myTeam.name;
  const lines: string[] = [];
  const head: string[] = [];
  // The ledger (once the autopilot acts for the league): what waits on Kyle, and what settled this week.
  for (const m of input.waiting) lines.push(`Waiting for your Approve: ${m.summary ?? m.type}.`);
  if (input.waiting.length) head.push(`${input.waiting.length} to approve`);
  const done = input.settled.filter((m) => m.status === "confirmed" || m.status === "reported_done");
  const failed = input.settled.filter((m) => m.status === "failed");
  if (done.length) lines.push(`Done this week: ${done.map((m) => m.summary ?? m.type).join("; ")}.`);
  if (failed.length) lines.push(`Failed this week: ${failed.map((m) => m.summary ?? m.type).join("; ")}.`);
  // FODS's market: Gwinnett's bids and the whole board.
  const bids = desk?.bids ?? [];
  const myBids = bids.filter((b: BaseballTableRow) => isMine(b.cells, me));
  for (const b of myBids) lines.push(`Your bid leads: ${b.cells.Player ?? "?"} (${b.cells.Position ?? "?"}), ${b.cells.Years ?? "?"} yr at ${b.cells.AAV ?? "?"}${b.cells["Time Remaining"] ? `, ${b.cells["Time Remaining"]} left` : ""}.`);
  if (myBids.length) head.push(`${plural(myBids.length, "bid")} leading`);
  if (desk) lines.push(bids.length ? `${plural(bids.length, "pending free-agent bid")} in ${config.league}${myBids.length ? "" : ", none of them yours"}.` : `No pending free-agent bids in ${config.league}.`);
  // The offseason windows: where Gwinnett's players are listed, or what changed this week.
  for (const [key, s] of Object.entries(desk?.windows ?? {}) as Array<[string, BaseballPageState]>) {
    const rows = s.tables.flatMap((t) => t.rows).filter((r) => isMine(r.cells, me));
    const before = input.deskBefore?.windows?.[key];
    const changed = before && stateKey(before) !== stateKey(s);
    if (!rows.length && !changed) continue;
    const said = [gist(s, 140), rows.length ? `Yours: ${rows.map((r) => r.cells.Player ?? Object.values(r.cells)[0]).join(", ")}.` : ""].filter(Boolean).join(" ");
    lines.push(`${s.title || key}${changed ? " (changed this week)" : ""}${said ? `: ${said}` : "."}`);
    if (rows.length) head.push(`${s.title || key} (${rows.length} yours)`);
  }
  // Dates ahead.
  const soon: Array<{ day: string; text: string }> = [];
  for (const c of desk?.calendars ?? []) {
    for (const d of c.dates) {
      const day = calendarDay(d.date, c.year);
      if (!day) continue;
      const away = Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
      if (away >= 0 && away <= config.deadlineDays) soon.push({ day, text: `${d.event}: ${d.date} (${away === 0 ? "today" : away === 1 ? "tomorrow" : `in ${away} days`})` });
    }
  }
  soon.sort((a, b) => a.day.localeCompare(b.day));
  for (const s of soon) lines.push(s.text);
  if (soon.length) head.push(`next date ${soon[0]!.text.replace(/ \(.*$/, "")}`);
  else if (desk?.calendars?.length) {
    const blank = desk.calendars.find((c) => !c.dates.length && c.empty);
    lines.push(`No league date in the next ${config.deadlineDays} days${blank ? ` (FODS's ${blank.year ?? ""} calendar: "${blank.empty}")` : ""}.`);
  }
  // The league's Slack: DMs to Kyle and posts about him this week.
  const weekAgo = new Date(input.now.getTime() - WEEK_MS).toISOString();
  const posts = (input.slack ?? []).filter((p) => !p.mine && !p.bot && p.at >= weekAgo);
  const dms = posts.filter((p) => p.conversation === "dm" || p.tags.includes("dm"));
  const about = posts.filter((p) => !dms.includes(p) && p.tags.includes("about-me"));
  if (dms.length) {
    const who = [...new Set(dms.map((p) => p.author))];
    lines.push(`DMs this week: ${who.map((a) => `${a} (last: "${short(dms.find((p) => p.author === a)!.text, 80)}")`).join("; ")}.`);
    head.push(`${plural(dms.length, "DM")} from ${who.join(", ")}`);
  }
  for (const p of about.slice(0, 3)) lines.push(`About you in #${p.channel ?? "?"}: ${p.author}, "${short(p.text, 100)}".`);
  if (!lines.length) lines.push("Nothing open.");
  return { id: "moves", title: "Open moves", headline: head.length ? `Open: ${head.join("; ")}.` : "Open: nothing waiting on you.", lines };
}

function leagueSection(input: GwinnettReportInput): GwinnettReportSection {
  const { config, desk } = input;
  const me = config.myTeam.name;
  const weekAgo = new Date(input.now.getTime() - WEEK_MS).toISOString();
  const week = (desk?.activity ?? []).filter((a) => a.at >= weekAgo);
  const divName = Object.entries(config.divisions).find(([, ts]) => ts.includes(me))?.[0] ?? "";
  const rivals = (config.divisions[divName] ?? []).filter((t) => t !== me);
  const named = (a: BaseballActivity, team: string) => a.team === team || a.details.includes(team);
  const trades = week.filter((a) => /trade/i.test(a.type));
  const mine = week.filter((a) => named(a, me));
  const div = week.filter((a) => !named(a, me) && rivals.some((t) => named(a, t)));
  const lines: string[] = [];
  if (!desk) lines.push("No desk read on record this week.");
  else if (!week.length) lines.push(`No ${config.league} moves on FODS's log this week.`);
  else {
    lines.push(`${plural(week.length, `${config.league} move`)} this week${trades.length ? `, ${plural(trades.length, "trade")}` : ""}.`);
    for (const a of trades.slice(0, 5)) lines.push(`Trade (${shortDate(a.at)}): ${short(a.details, 160)}`);
    for (const a of mine.filter((x) => !trades.includes(x)).slice(0, 5)) lines.push(`You (${shortDate(a.at)}): ${a.type}: ${short(a.details, 140)}`);
    for (const a of div.filter((x) => !trades.includes(x)).slice(0, 6)) lines.push(`${divName} (${shortDate(a.at)}): ${a.type}: ${short(a.details, 140)}`);
  }
  const block = desk?.tradeBlock ?? [];
  if (block.length) {
    const shopping = block.filter((e) => rivals.includes(e.team));
    lines.push(`Trade block: ${plural(block.length, "player")} from ${plural(new Set(block.map((e) => e.team)).size, "team")}${shopping.length ? `; ${divName} rivals shopping ${shopping.slice(0, 5).map((e) => `${e.name} (${e.team})`).join(", ")}` : ""}.`);
  }
  const head = !desk ? `${config.league} this week: no desk read.` : `${config.league} this week: ${week.length ? plural(week.length, "move") : "no moves"}${trades.length ? `, ${plural(trades.length, "trade")}` : ""}${div.length ? `; ${divName} ${plural(div.length, "move")}` : ""}${mine.length ? `; ${plural(mine.length, "of yours", "of yours")}` : ""}.`;
  return { id: "league", title: `${config.league} this week`, headline: head, lines };
}

/**
 * The divisions under the names FODS uses in the newest read: a team whose FODS id (`teamIds`) shows under another name
 * (FODS renamed Scranton's RailRiders the Highlanders by Dec 27 2026) keeps its place in its division.
 */
export function resolveDivisions(divisions: Record<string, string[]>, teamIds: Record<string, string> | undefined, teams: BaseballRosterPage[] | undefined): Record<string, string[]> {
  if (!teamIds || !teams?.length) return divisions;
  const byId = new Map(teams.filter((t) => t.teamId).map((t) => [t.teamId!, t.team]));
  return Object.fromEntries(Object.entries(divisions).map(([d, ts]) => [d, ts.map((t) => (teamIds[t] && byId.get(teamIds[t]!)) || t)]));
}

/** An earlier read's teams under the newest read's names (matched by FODS team id), so the week's change follows a renamed team. */
function underNewNames(read: RostersRead | undefined, now: RostersRead | undefined): RostersRead | undefined {
  if (!read || !now) return read;
  const byId = new Map(now.teams.filter((t) => t.teamId).map((t) => [t.teamId!, t.team]));
  return { ...read, teams: read.teams.map((t) => (t.teamId && byId.has(t.teamId) && byId.get(t.teamId) !== t.team ? { ...t, team: byId.get(t.teamId)! } : t)) };
}

export function buildGwinnettReport(raw: GwinnettReportInput): GwinnettReport {
  const rostersBefore = underNewNames(raw.rostersBefore, raw.rosters);
  const input: GwinnettReportInput = { ...raw, ...(rostersBefore ? { rostersBefore } : {}), config: { ...raw.config, divisions: resolveDivisions(raw.config.divisions, raw.config.teamIds, raw.rosters?.teams) } };
  const today = pacificDay(input.now);
  const season = input.values?.season ?? reportSeason(input.now);
  const { config } = input;
  const before = withMine(input.rostersBefore, input.deskBefore, config.myTeam.name, config.myTeam.id);
  const { teams, ...missed } = fillMissedTeams(withMine(input.rosters, input.desk, config.myTeam.name, config.myTeam.id), before, config.divisions, input.rostersBefore?.readAt);
  const race = raceSection(input, season, teams, before, missed);
  const money_ = moneySection(input, season, teams);
  const farm = farmSection(input, teams, before);
  const sections = [race.section, money_.section, farm.section, movesSection(input, today), leagueSection(input)];
  return {
    generatedAt: input.now.toISOString(),
    weekOf: today,
    season,
    sections,
    push: { title: `${config.myTeam.name} weekly report, ${shortDate(today)}`, body: sections.map((s) => `• ${s.headline}`).join("\n") },
    numbers: {
      ...(race.strength ? { strength: race.strength.map((t) => ({ team: t.team, total: Math.round(t.total * 10) / 10, rank: t.rank })) } : {}),
      ...(farm.farms ? { farm: farm.farms.map((f) => ({ team: f.team, totalM: Math.round(f.totalM * 100) / 100, rank: f.rank })) } : {}),
      ...(money_.payroll !== undefined ? { payroll: money_.payroll } : {}),
      ...(money_.taxLine !== undefined ? { taxLine: money_.taxLine } : {}),
    },
  };
}
