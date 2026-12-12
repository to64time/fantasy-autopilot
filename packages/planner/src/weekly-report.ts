/**
 * The weekly GM report (Kyle, Dec 6 2026: "Weekly GM report: a Sunday summary of the tank standings, trade talks, G
 * League, and upcoming deadlines"; plan Phase 3, https://claude.ai/artifact/1FfiTC67CH219TpozDf6WS). Pure: the worker
 * (`apps/worker/src/lib/weekly-report.ts`) hands it what the nightly and hourly jobs already stored (no site is read for
 * it), and it returns the page's sections and one short push. Kyle wants short, to-the-point messages: the push is one
 * line a section; the page carries the detail.
 *
 * The Hawks are tanking 2026-27 and Kyle wants a bottom-3 finish (Dec 6 2026: "being bottom 3 is good"; CBA Pg. 10: the
 * three worst draw 2 balls but pick no lower than 12th), so the tank section leads with that chance and its move over
 * the week, never with playoff odds.
 */
import { type TankSnapshot, cushionText } from "./nba/tank";
import { chance, type FinishOdds, type FinishPick } from "./nba/finish-odds";
import { type HawksCalendar, upcomingDeadlines, whenText } from "./nba/calendar";
import type { GleaguePlan } from "./nba/gleague";
import type { OfferRow } from "./nba/open-offers";
import type { GmWeek } from "./nba/gm-session";

export const WEEKLY_REPORT_KIND = "weekly-gm-report";
/** Deadlines this far ahead are listed (the trade deadline five weeks out is in from Dec 11). */
export const REPORT_DEADLINE_DAYS = 45;
const WEEK_MS = 7 * 86_400_000;

export interface ReportFinish {
  date: string;
  myTeamId: string;
  odds: readonly FinishOdds[];
  picks?: readonly FinishPick[];
}

export interface ReportMove {
  leagueId: string;
  type: string;
  status: string;
  summary?: string;
  updatedAt: Date;
}

export interface ReportDecision {
  leagueId: string | null;
  kind: string;
  subject: string;
  outcome: string;
  createdAt: Date;
}

export interface ReportNflPlan {
  week?: number;
  winProbability?: number;
  opponent?: string;
  playoffs?: {
    spots: number;
    playoffWeeks?: number[];
    mine: { playoff: number; champion?: number };
    teams: ReadonlyArray<{ team: number; record: { wins: number; losses: number; ties: number; pointsFor?: number } }>;
  };
}

export interface WeeklyReportInput {
  now: Date;
  tz?: string;
  hawks?: {
    name?: string;
    /** Tonight's finish odds and the run closest to a week before. */
    finish?: ReportFinish;
    finishWeekAgo?: ReportFinish;
    /** The open offers list's rows (every status; only open ones and the week's closes are shown). */
    offers?: readonly OfferRow[];
    gleague?: GleaguePlan;
    twoWay?: { used: number; max: number };
    /** The two-way switch's last day (`twoWayDeadline`). */
    twoWayBy?: string;
    calendar?: HawksCalendar;
    /** The tank tracker's newest build (docs/TANK-TRACKER.md): the line and the call-ups' costs. */
    tank?: Pick<TankSnapshot, "date" | "line" | "callUps">;
  };
  nfl?: { leagueId: string; name: string; myTeam: number; teamNames?: Record<string, string>; plan?: ReportNflPlan; planAt?: Date };
  /** What waits on Kyle across the leagues (alerted, or awaiting approval and not expired). */
  waiting: readonly ReportMove[];
  /** The ledger's moves settled in the last 7 days. */
  settled: readonly ReportMove[];
  /** The autopilot's journal of the last 7 days. */
  decisions: readonly ReportDecision[];
  stopped?: boolean;
  leagueNames?: Record<string, string>;
  /** The daily GM session's week (Dec 8 2026, docs/GM-SESSION.md; `gmWeek`). Undefined before its first run. */
  gm?: GmWeek;
}

export interface ReportSection {
  id: "hawks" | "trades" | "gleague" | "deadlines" | "hypeseason" | "gm" | "autopilot";
  title: string;
  /** The push's one line for it. */
  headline: string;
  lines: string[];
}

export interface WeeklyReport {
  generatedAt: string;
  /** The Sunday it covers, Pacific ("YYYY-MM-DD"). */
  weekOf: string;
  sections: ReportSection[];
  push: { title: string; body: string };
}

const TZ = "America/Los_Angeles";
const day = (now: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(now);
const shortDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const clock = (t: Date | string, tz: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: tz }).format(typeof t === "string" ? new Date(t) : t).replace(",", "");
const money = (x: number) => (x >= 1000 && x % 1000 === 0 ? `$${x / 1000}k` : `$${x.toLocaleString("en-US")}`);
const record = (r: { wins: number; losses: number; ties?: number }) => `${r.wins}-${r.losses}${r.ties ? `-${r.ties}` : ""}`;
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
const short = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const points = (now: number, then: number) => {
  const d = Math.round((now - then) * 100);
  return d === 0 ? "no change" : `${d > 0 ? "+" : ""}${d} pts`;
};
const winPct = (o: { wins: number; losses: number }) => (o.wins + o.losses ? o.wins / (o.wins + o.losses) : 0.5);

/** Where a team stands from the bottom: its rank, or the ranks its tie spans ("3rd-7th"). */
export function worstRank(odds: readonly FinishOdds[], teamId: string): { from: number; to: number; text: string } | undefined {
  const me = odds.find((o) => o.teamId === teamId);
  if (!me) return undefined;
  const p = winPct(me);
  const worse = odds.filter((o) => winPct(o) < p - 1e-9).length;
  const same = odds.filter((o) => Math.abs(winPct(o) - p) <= 1e-9).length;
  const from = worse + 1;
  const to = worse + same;
  return { from, to, text: from === to ? `${ordinal(from)}-worst` : `tied ${ordinal(from)}-${ordinal(to)} worst` };
}

function hawksSection(h: NonNullable<WeeklyReportInput["hawks"]>): ReportSection | undefined {
  const f = h.finish;
  const me = f?.odds.find((o) => o.teamId === f.myTeamId);
  if (!f || !me) return { id: "hawks", title: "Hawks: the tank", headline: "Hawks: no finish odds on record yet (the nightly sweep makes them).", lines: ["No finish odds on record yet: the nightly league sweep makes them."] };
  const rank = worstRank(f.odds, f.myTeamId)!;
  const before = h.finishWeekAgo?.odds.find((o) => o.teamId === h.finishWeekAgo!.myTeamId);
  const move = before ? ` (${points(me.pBottomThree, before.pBottomThree)} this week)` : "";
  const projected = [...f.odds].sort((a, b) => a.expectedWins - b.expectedWins).findIndex((o) => o.teamId === me.teamId) + 1;
  const bottom = [...f.odds].sort((a, b) => winPct(a) - winPct(b) || a.name.localeCompare(b.name));
  const third = bottom[2]!;
  const lines = [
    `${record(me)}, ${rank.text} of ${f.odds.length} (standings of ${shortDate(f.date)}).`,
    `Bottom 3 (your target): ${chance(me.pBottomThree)}${move}; 3 balls (4th-10th worst) ${chance(me.pThreeBalls)}; play-in ${chance(me.pPlayIn)}.`,
    `Projected ${ordinal(projected)}-worst at about ${Math.round(me.expectedWins)}-${Math.round(me.expectedLosses)}; #1 pick ${chance(me.pFirstPick)}.`,
    `The 3 worst now: ${bottom.slice(0, 3).map((o) => `${o.teamId === me.teamId ? "you" : o.name} ${record(o)}`).join(", ")}${rank.from > 3 ? `; you are ${gamesBehind(me, third)} the 3rd-worst line` : ""}.`,
  ];
  // The tank tracker's line and the call-ups (Kyle, Dec 10 2026), when built from the same night or later.
  const t = h.tank && h.tank.date >= f.date ? h.tank : undefined;
  if (t?.line) lines.push(`The line: ${cushionText(t.line.cushion, "games")} against ${t.line.line.name} (${record(t.line.line)}), ${cushionText(t.line.projectedCushion, "projected wins")}; magic number ${t.line.magic}.`);
  const hurting = (t?.callUps ?? []).filter((c) => c.cost.hurts);
  if (hurting.length) lines.push(`A call-up would cost the tank: ${hurting.slice(0, 2).map((c) => `${c.name} (${c.cost.line.replace(/^Hurts the tank: /, "").replace(/\.$/, "")})`).join("; ")}.`);
  const others = (f.picks ?? []).filter((p) => (p.fromName ?? p.from) !== me.name && (p.pLottery ?? 0) > 0);
  if (others.length) lines.push(`Your other 2027 firsts: ${others.map((p) => `${p.fromName ?? p.from} (#1 ${chance(p.pFirstPick)})`).join(", ")}.`);
  return { id: "hawks", title: "Hawks: the tank", headline: `Hawks ${record(me)}, ${rank.text}; bottom 3 ${chance(me.pBottomThree)}${move}.`, lines };
}

/** "2 games better than" / "1.5 games worse than": wins over the line, as standings count games back. */
function gamesBehind(me: { wins: number; losses: number }, line: { wins: number; losses: number }): string {
  const gb = (me.wins - line.wins + (line.losses - me.losses)) / 2;
  const n = Math.abs(gb);
  return `${n % 1 ? n.toFixed(1) : n} game${n === 1 ? "" : "s"} ${gb > 0 ? "better than" : "worse than"}`;
}

function tradesSection(h: NonNullable<WeeklyReportInput["hawks"]>, waiting: readonly ReportMove[], now: Date, tz: string): ReportSection {
  const rows = h.offers ?? [];
  const open = rows.filter((r) => r.status === "open");
  const mine = open.filter((r) => r.move === "me");
  const closed = rows.filter((r) => r.closed && now.getTime() - Date.parse(r.closed.at) <= WEEK_MS);
  const pitches = waiting.filter((m) => m.leagueId === "hawks" && m.type === "trade_propose");
  const lines = open.map((r) => `${r.thread.teamName}: ${r.move === "me" ? "your move" : "their move"}, last ${clock(r.thread.last.at, tz)}: "${short(r.thread.last.text, 80)}"`);
  if (!open.length) lines.push("No open trade talks.");
  for (const r of closed) lines.push(`Closed this week: ${r.thread.teamName}, ${r.closed!.how === "done" ? "done" : "dead"}${r.closed!.note ? ` (${short(r.closed!.note, 80)})` : ""}.`);
  for (const p of pitches) lines.push(`Pitch waiting for your Approve: ${p.summary ?? "a trade pitch"}.`);
  const parts = [`${open.length} open`];
  if (mine.length) parts.push(`your move: ${mine.map((r) => r.thread.teamName).join(", ")}`);
  if (pitches.length) parts.push(`${pitches.length} pitch${pitches.length > 1 ? "es" : ""} to approve`);
  return { id: "trades", title: "Hawks: trade talks", headline: `Trades: ${parts.join("; ")}.`, lines };
}

function gleagueSection(h: NonNullable<WeeklyReportInput["hawks"]>, waiting: readonly ReportMove[], tz: string): ReportSection {
  const g = h.gleague;
  if (!g) return { id: "gleague", title: "Hawks: G League", headline: "G League: no plan on record yet.", lines: ["No G-League plan on record yet: the hourly Slack read makes one once FODS's My Team is read."] };
  const leading = g.standing.filter((s) => s.status === "leading");
  const outbid = g.standing.filter((s) => s.status === "outbid");
  const won = g.standing.filter((s) => s.status === "won");
  const lost = g.standing.filter((s) => s.status === "lost");
  const closes = leading.map((s) => s.closesAt).sort()[0];
  const lines = [
    `G League ${g.spots.used}/${g.spots.max}${leading.length ? `, ${leading.length} more if the leading bids win` : ""}; two-way ${h.twoWay ? `${h.twoWay.used}/${h.twoWay.max}` : "not read"}.`,
    `Budget ${money(g.money.budget)} on FODS; ${money(g.money.leading)} in leading bids, ${money(g.money.spendable)} free for new bids.`,
  ];
  if (leading.length) lines.push(`Leading: ${leading.map((s) => `${s.player} ${money(s.high)}`).join(", ")}${closes ? `; first closes ${clock(closes, tz)}` : ""}.`);
  if (outbid.length) lines.push(`Outbid: ${outbid.map((s) => `${s.player} (${money(s.high)}${s.note ? `, ${s.note}` : ""})`).join(", ")}.`);
  if (won.length) lines.push(`Won: ${won.map((s) => `${s.player} ${money(s.high)}`).join(", ")}.`);
  if (lost.length) lines.push(`Lost: ${lost.map((s) => s.player).join(", ")}.`);
  const asks = waiting.filter((m) => m.leagueId === "hawks" && (m.type === "gleague_bid" || m.type === "two_way"));
  for (const a of asks) lines.push(`Waiting for your Approve: ${a.summary ?? a.type}.`);
  if (h.twoWayBy && h.twoWay && h.twoWay.used < h.twoWay.max) lines.push(`Two-way switches by ${shortDate(h.twoWayBy)} (the league's Jan 1, a day early); never a call-up.`);
  const head = [`${g.spots.used}/${g.spots.max}`, leading.length ? `${leading.length} bid${leading.length === 1 ? "" : "s"} leading (${money(g.money.leading)})` : "", won.length ? `won ${won.length}` : "", outbid.length ? `${outbid.length} outbid` : "", h.twoWay ? `two-way ${h.twoWay.used}/${h.twoWay.max}` : "", asks.length ? `${asks.length} to approve` : ""].filter(Boolean);
  return { id: "gleague", title: "Hawks: G League", headline: `G League: ${head.join(", ")}.`, lines };
}

function deadlinesSection(cal: HawksCalendar | undefined, today: string): ReportSection {
  const soon = cal ? upcomingDeadlines(cal, today, REPORT_DEADLINE_DAYS) : [];
  const lines = soon.map((d) => `${whenText(d)}: ${d.title}`);
  if (!lines.length) lines.push(`Nothing dated in the next ${REPORT_DEADLINE_DAYS} days.`);
  const head = soon.slice(0, 3).map((d) => `${shortDate(d.date)} ${deadlineLabel(d.id, d.title)} (${d.daysLeft} d)`);
  return { id: "deadlines", title: "Deadlines", headline: head.length ? `Next: ${head.join(", ")}.` : `Deadlines: none in ${REPORT_DEADLINE_DAYS} days.`, lines };
}

/** A deadline's short name for the push. */
function deadlineLabel(id: string, title: string): string {
  const known: Record<string, string> = { "trade-deadline": "trade deadline", "final-year-extensions": "extensions", "two-way-declarations": "two-ways" };
  return known[id] ?? short(title.split(/[(:;,]/)[0]!.trim(), 32).toLowerCase();
}

function nflSection(n: NonNullable<WeeklyReportInput["nfl"]>, waiting: readonly ReportMove[]): ReportSection {
  const leagueId = n.leagueId;
  const p = n.plan;
  const lineups = waiting.filter((m) => m.leagueId === leagueId && m.type === "set_lineup").length;
  const others = waiting.filter((m) => m.leagueId === leagueId && m.type !== "set_lineup").length;
  const mine = p?.playoffs?.teams.find((t) => t.team === n.myTeam);
  const lines: string[] = [];
  let head = `${n.name}: no plan on record yet.`;
  if (p?.playoffs && mine) {
    const sorted = [...p.playoffs.teams].sort((a, b) => winPct(b.record) - winPct(a.record) || (b.record.pointsFor ?? 0) - (a.record.pointsFor ?? 0));
    const seat = sorted.findIndex((t) => t.team === n.myTeam) + 1;
    const odds = p.playoffs.mine.playoff >= 0.995 ? "playoffs locked" : `playoffs ${chance(p.playoffs.mine.playoff)}`;
    const title = p.playoffs.mine.champion !== undefined ? `, title ${chance(p.playoffs.mine.champion)}` : "";
    lines.push(`${record(mine.record)}, ${ordinal(seat)} of ${sorted.length}; ${odds}${title} (${p.playoffs.spots} make it${p.playoffs.playoffWeeks?.length ? `, weeks ${p.playoffs.playoffWeeks.join("-").replace(/^(\d+)-.*-(\d+)$/, "$1-$2")}` : ""}).`);
    head = `${n.name} ${record(mine.record)}, ${odds}${title}`;
  } else if (p) {
    head = `${n.name}: no standings in the last plan`;
  }
  if (p?.week !== undefined && p.winProbability !== undefined) lines.push(`Week ${p.week}${p.opponent ? ` vs ${p.opponent}` : ""}: ${chance(p.winProbability)} to win on the last plan.`);
  lines.push(lineups ? `${lineups} lineup${lineups > 1 ? "s" : ""} waiting for your Approve (every HypeSeason lineup does this season).` : "No lineup waiting on you; every lineup still waits for your Approve this season.");
  if (others) lines.push(`${others} other move${others > 1 ? "s" : ""} waiting on you.`);
  return { id: "hypeseason", title: n.name, headline: `${head}${lineups ? `; ${lineups} lineup${lineups > 1 ? "s" : ""} to approve` : ""}.`.replace(/\.\.$/, "."), lines };
}

/** The GM desk's week: how many mornings it ran, what its replies became, the rulings it found, its newest summary. */
export function gmSection(g: GmWeek): ReportSection {
  const ran = g.days.length;
  const lines = [`Ran ${ran} of the last 7 mornings.`];
  if (g.drafted || g.refused) {
    const became = [g.sent ? `${g.sent} sent` : "", g.rejected ? `${g.rejected} rejected` : "", g.expired ? `${g.expired} expired` : "", g.waiting ? `${g.waiting} still waiting` : ""].filter(Boolean);
    lines.push(`Replies: ${g.drafted} drafted for your tap${became.length ? ` (${became.join(", ")})` : ""}${g.refused ? `; ${g.refused} stopped by the checks` : ""}.`);
  } else lines.push("No reply drafted this week.");
  if (g.rulings) lines.push(`${g.rulings} possible ruling${g.rulings === 1 ? "" : "s"} sent to the Admin tab.`);
  if (g.latest) lines.push(`Latest (${shortDate(g.latest.day)}): ${short(g.latest.summary, 240)}`);
  for (const n of g.notes) lines.push(n);
  return { id: "gm", title: "GM desk", headline: `GM desk: ${ran} run${ran === 1 ? "" : "s"}, ${g.drafted} repl${g.drafted === 1 ? "y" : "ies"} drafted${g.sent ? ` (${g.sent} sent)` : ""}.`, lines };
}

function autopilotSection(input: WeeklyReportInput): ReportSection {
  const name = (id: string | null) => (id ? (input.leagueNames?.[id] ?? id) : "all");
  const confirmed = input.settled.filter((m) => m.status === "confirmed" || m.status === "reported_done");
  const failed = input.settled.filter((m) => m.status === "failed");
  const byLeague = new Map<string, number>();
  for (const m of confirmed) byLeague.set(m.leagueId, (byLeague.get(m.leagueId) ?? 0) + 1);
  const outcomes = new Map<string, number>();
  for (const d of input.decisions) outcomes.set(d.outcome, (outcomes.get(d.outcome) ?? 0) + 1);
  const OUTCOME: Record<string, string> = { act: "done by itself", veto: "on a veto window", ask: "asked you", kyle: "left to you", refuse: "refused", log: "logged only (shadow)", wait: "waited" };
  const lines = [
    input.stopped ? "Stop is ON: the autopilot is paused everywhere." : "Running (Stop is off).",
    confirmed.length ? `Moves done this week: ${[...byLeague].map(([l, n]) => `${name(l)} ${n}`).join(", ")} (checked on the site, or you said so).` : "No moves done this week.",
  ];
  if (failed.length) lines.push(`Failed: ${failed.map((m) => m.summary ?? m.type).join("; ")}.`);
  lines.push(input.decisions.length ? `Journal: ${[...outcomes].map(([o, n]) => `${n} ${OUTCOME[o] ?? o}`).join(", ")}.` : "Journal: no autopilot decisions this week.");
  const waiting = input.waiting.length;
  if (waiting) lines.push(`Waiting on you now: ${input.waiting.map((m) => `${name(m.leagueId)}: ${m.summary ?? m.type}`).join("; ")}.`);
  const head = [input.stopped ? "STOPPED" : "", `${confirmed.length} move${confirmed.length === 1 ? "" : "s"} done`, failed.length ? `${failed.length} failed` : "", `${waiting} waiting on you`].filter(Boolean);
  return { id: "autopilot", title: "Autopilot and moves", headline: `Autopilot: ${head.join(", ")}.`, lines };
}

export function buildWeeklyReport(input: WeeklyReportInput): WeeklyReport {
  const tz = input.tz ?? TZ;
  const today = day(input.now, tz);
  const sections: ReportSection[] = [];
  if (input.hawks) {
    const h = hawksSection(input.hawks);
    if (h) sections.push(h);
    sections.push(tradesSection(input.hawks, input.waiting, input.now, tz));
    sections.push(gleagueSection(input.hawks, input.waiting, tz));
    sections.push(deadlinesSection(input.hawks.calendar, today));
  }
  if (input.nfl) sections.push(nflSection(input.nfl, input.waiting));
  if (input.gm) sections.push(gmSection(input.gm));
  sections.push(autopilotSection(input));
  return {
    generatedAt: input.now.toISOString(),
    weekOf: today,
    sections,
    push: { title: `Weekly GM report, ${shortDate(today)}`, body: sections.map((s) => `• ${s.headline}`).join("\n") },
  };
}
