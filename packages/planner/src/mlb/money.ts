/**
 * Gwinnett's money beyond 2027 (Kyle, Wed Dec 16 2026: "lets do all of them. take your time and build them correct", on
 * the coordinator's list whose item 4 is "Plan money beyond 2027. Map the payroll for 2028 to 2031, with extensions,
 * when to dump salary and how much tax room is left"; docs/BASEBALL-MONEY.md). Pure: built each morning in the NL East
 * rival tracker's run from the GM desk's newest read of Gwinnett's FODS roster and the model's plan
 * (`fixtures/models/mlb-money-<season>.json`, written by `fa-mlb money`, mlb/src/fa_mlb/payroll.py). It moves nothing:
 * a release, an extension or a restructure is Kyle's to make on FODS.
 *
 * Each morning:
 * 1. Each season 2027-2031: FODS's Total Payroll as read, plus the bid list's signings not on the roster yet and the
 *    team-control and arbitration years the plan keeps that FODS does not show a salary for; then the plan's moves
 *    (releases not made yet, extensions, restructures). Against FODS's $244M line, Kyle's 2027 ceiling, and the two MLB
 *    proposals' lines (AAA's line runs a year behind MLB's, whose 2027-31 deal is not made).
 * 2. The moves, each with its date: a release by the day before FODS rolls into the next league year (done once he is
 *    off the roster), an extension in its offseason, the restructure a winter.
 * 3. What changed: a release coming due (30 and 7 days), one made, a signing landing, a season crossing the line, 2027
 *    past Kyle's ceiling, FODS's later payroll moving. One push at most; the first build sends a summary.
 */
import { z } from "zod";
import { type BaseballDeskRead, type BaseballRosterPage, money } from "./desk";
import { playerNameKey } from "./strength";
import { pacificDay } from "@fa/core";

export const BASEBALL_MONEY_KIND = "baseball-money";
export const MLB_MONEY_FILE = (season: number) => `fixtures/models/mlb-money-${season}.json`;

const DAY = 86_400_000;
const M = 1_000_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);
const longDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const int = (x: number) => Math.round(x).toLocaleString("en-US");
const ord = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
const roomText = (room: number, what: string) => (room >= 0 ? `${money(room)} under ${what}` : `${money(-room)} over ${what}`);
/** A release this many days or fewer before its date is pushed (each threshold once). */
const RELEASE_WARN_DAYS = [30, 7];
/** FODS's later payroll moving by this much (not a signing, a release or a control call the plan knows) is pushed. */
const MOVE_PUSH = 1 * M;

/* ------------------------------------------------------------ the model's plan ------------------------------------------------------------ */

const num = z.number();
const byYear = z.record(z.string(), num.nullable());
const dealSchema = z.object({
  name: z.string(),
  kind: z.enum(["guaranteed", "signing", "control"]),
  fodsId: z.string().optional(),
  value: byYear,
  salary: byYear.optional(),
  control: z.record(z.string(), z.string()).optional(),
  cost: byYear.optional(),
  kept: z.record(z.string(), z.boolean()).optional(),
});
const fileSchema = z.object({
  season: num,
  years: z.array(num).min(1),
  modelDate: z.string(),
  model: z.string(),
  source: z.string(),
  baseline: z.string(),
  readings: z.record(z.string(), z.object({ label: z.string(), line: z.record(z.string(), num), minimum: z.record(z.string(), num) })),
  priorOver: z.array(num),
  ceiling: z.record(z.string(), num),
  /** Per reading, $M its own minimum salary adds to each season's planned payroll over the baseline's. */
  readingAdjust: z.record(z.string(), z.record(z.string(), num)).optional(),
  pricePerPar: num,
  marketPerPar: num,
  deals: z.array(dealSchema),
  moves: z.object({
    releases: z.array(z.object({ player: z.string(), year: num, release_by: z.string(), saves_m: num, gives_up_m: num, net_m: num })),
    extensions: z.array(
      z.object({
        player: z.string(),
        window: num,
        from: num,
        to: num,
        aavM: num,
        surplusM: num,
        basis: z.string(),
        /** The most 3-year WAR at which the extension still clears the plan's $1M rule on FODS's calculator. */
        fodsBreakevenWar: num,
        /** The 3-year WAR the price was reached at (FODS's calculator). */
        war3: num.nullable().optional(),
        /** A team-control or arbitration player: whether FODS lets him be extended is open (question 17). */
        unconfirmed: z.boolean().optional(),
      }),
    ),
    restructures: z.array(z.object({ player: z.string(), leagueYear: num, from: num, to: num, amountM: num })),
  }),
  strength: z.array(z.object({ season: num, gwinnett_par: num, gwinnett_par_without_bids: num, league_rank: num, division_rank: num, best_rival: z.string(), best_rival_par: num, holes: z.array(z.string()) })),
  calendar: z.array(z.object({ league_year: num, opens: z.string(), what: z.string(), text: z.string() })),
});
export type MoneyFile = z.infer<typeof fileSchema>;
export type MoneyDeal = z.infer<typeof dealSchema>;

export function parseMoneyFile(x: unknown): MoneyFile {
  return fileSchema.parse(x);
}

export interface MoneyQuestion {
  id: string;
  question: string;
  why: string;
}

export interface MoneyInput {
  now: Date;
  file: MoneyFile;
  /** The GM desk's newest read (Gwinnett's roster page: its contracts and FODS's Total Payroll row). */
  desk?: BaseballDeskRead;
  /** The questions for the commissioner (leagues/baseball/money-plan.json questions). */
  questions?: MoneyQuestion[];
  /** Yesterday's plan, for what changed. */
  previous?: MoneyPlan;
}

/* ------------------------------------------------------------ the plan ------------------------------------------------------------ */

export interface MoneySeason {
  season: number;
  /** FODS's Total Payroll as read (or the plan's guaranteed money with no read). */
  fods: number;
  /** The bid list's signings not on Gwinnett's roster yet. */
  pending: number;
  /** Team-control and arbitration years the plan keeps that FODS shows no salary for yet. */
  control: number;
  projected: number;
  /** With the plan's moves not made yet: releases, extensions, restructures. */
  planned: number;
  line: number;
  room: number;
  plannedRoom: number;
  /** Kyle's ceiling that season, if he set one. */
  ceiling?: number;
  /** The offense the season would be if over (1 = first, 2 = second straight, 3+). */
  offenseIfOver: number;
  byReading: Record<string, { label: string; line: number; plannedRoom: number }>;
}

export interface MoneyRelease {
  player: string;
  leagueYear: number;
  releaseBy: string;
  daysLeft: number;
  status: "due" | "done" | "missed";
  saves: number;
  givesUp: number;
  /** What the release takes off each season. */
  bySeason: Record<string, number>;
}

export interface MoneyPlan {
  builtAt: string;
  season: number;
  modelDate: string;
  model: string;
  source: string;
  /** Where each season's payroll starts: FODS's read, or the plan's own sums with no read. */
  payrollFrom: "fods" | "plan";
  readAt?: string;
  seasons: MoneySeason[];
  signings: Array<{ name: string; signed: boolean; aav: number; years: number }>;
  releases: MoneyRelease[];
  extensions: MoneyFile["moves"]["extensions"];
  restructures: MoneyFile["moves"]["restructures"];
  sections: Array<{ id: string; title: string; lines: string[] }>;
  matters: string[];
  push?: { title: string; body: string };
}

const yearsOf = (d: MoneyDeal, rec: "salary" | "cost") => Object.entries(d[rec] ?? {}).filter(([, v]) => typeof v === "number") as Array<[string, number]>;
const salaryAt = (d: MoneyDeal, y: number) => (d.salary?.[String(y)] ?? 0) * M;

interface Roster {
  ids: Set<string>;
  names: Set<string>;
  cell: (d: MoneyDeal, y: number) => number | string | null | undefined;
  deadCap: Set<string>;
}

function rosterOf(page: BaseballRosterPage | undefined): Roster | undefined {
  if (!page) return undefined;
  const byId = new Map(page.players.map((p) => [p.id, p]));
  const byName = new Map(page.players.map((p) => [playerNameKey(p.name), p]));
  const find = (d: MoneyDeal) => (d.fodsId ? byId.get(d.fodsId) : undefined) ?? byName.get(playerNameKey(d.name));
  return {
    ids: new Set(page.players.map((p) => p.id)),
    names: new Set(page.players.map((p) => playerNameKey(p.name))),
    cell: (d, y) => find(d)?.contract[String(y)],
    deadCap: new Set(page.deadCap.map((x) => playerNameKey(x.player))),
  };
}

const onRoster = (r: Roster, d: MoneyDeal) => (d.fodsId && r.ids.has(d.fodsId)) || r.names.has(playerNameKey(d.name));

export function buildMoneyPlan(input: MoneyInput): MoneyPlan {
  const f = input.file;
  const today = pacificDay(input.now);
  const page = input.desk?.myTeam;
  const roster = rosterOf(page);
  const total = page?.financials["Total Payroll"];
  const years = f.years;
  const reading = (k: string) => f.readings[k] ?? f.readings[f.baseline]!;
  const lineAt = (k: string, y: number) => reading(k).line[String(y)] ?? Object.values(reading(k).line).at(-1)!;

  // 1. Each season's payroll as it stands.
  const guaranteedSum = (y: number) => f.deals.filter((d) => d.kind === "guaranteed").reduce((s, d) => s + salaryAt(d, y), 0);
  const signings = f.deals
    .filter((d) => d.kind === "signing")
    .map((d) => ({ d, signed: roster ? onRoster(roster, d) : false, aav: Math.max(0, ...yearsOf(d, "salary").map(([, v]) => v * M)), years: yearsOf(d, "salary").length }));
  const controlAt = (y: number) =>
    f.deals
      .filter((d) => d.kind === "control" && d.kept?.[String(y)])
      .filter((d) => !roster || onRoster(roster, d))
      .reduce((s, d) => {
        const c = roster?.cell(d, y);
        return typeof c === "number" ? s : s + (d.cost?.[String(y)] ?? 0) * M; // a salary FODS shows is in its total
      }, 0);

  // 2. The plan's moves.
  const dealOf = (name: string) => f.deals.find((d) => playerNameKey(d.name) === playerNameKey(name));
  const releases: MoneyRelease[] = f.moves.releases.map((r) => {
    const d = dealOf(r.player);
    const bySeason: Record<string, number> = {};
    for (const y of years) if (d && y >= r.year && salaryAt(d, y) > 0) bySeason[y] = (y === r.year ? 0.25 : 0.5) * salaryAt(d, y);
    const gone = roster && d ? !onRoster(roster, d) : false;
    const daysLeft = daysBetween(today, r.release_by);
    return { player: r.player, leagueYear: r.year, releaseBy: r.release_by, daysLeft, status: gone ? "done" : daysLeft < 0 ? "missed" : "due", saves: r.saves_m * M, givesUp: r.gives_up_m * M, bySeason };
  });
  const moveAt = (y: number) => {
    let x = 0;
    for (const r of releases) if (r.status === "due") x -= r.bySeason[y] ?? 0;
    for (const e of f.moves.extensions) if (y >= e.from && y <= e.to) x += e.aavM * M;
    for (const r of f.moves.restructures) x += (r.to === y ? r.amountM : 0) * M - (r.from === y ? r.amountM : 0) * M;
    return x;
  };

  let streak = f.priorOver.filter((y) => y === years[0]! - 1).length;
  const seasons: MoneySeason[] = years.map((y) => {
    const fods = total?.[String(y)] ?? guaranteedSum(y);
    const pending = signings.filter((s) => !s.signed).reduce((s, x) => s + salaryAt(x.d, y), 0);
    const control = controlAt(y);
    const projected = fods + pending + control;
    const planned = projected + moveAt(y);
    const line = lineAt(f.baseline, y);
    const offenseIfOver = streak + 1;
    streak = planned > line ? streak + 1 : 0;
    const ceiling = f.ceiling[String(y)];
    const byReading: MoneySeason["byReading"] = {};
    for (const [k, r] of Object.entries(f.readings)) byReading[k] = { label: r.label, line: lineAt(k, y), plannedRoom: lineAt(k, y) - planned - (f.readingAdjust?.[k]?.[String(y)] ?? 0) * M };
    return { season: y, fods, pending, control, projected, planned, line, room: line - projected, plannedRoom: line - planned, ...(ceiling !== undefined ? { ceiling } : {}), offenseIfOver, byReading };
  });

  const plan: Omit<MoneyPlan, "sections" | "matters"> = {
    builtAt: input.now.toISOString(),
    season: f.season,
    modelDate: f.modelDate,
    model: f.model,
    source: f.source,
    payrollFrom: total ? "fods" : "plan",
    ...(input.desk?.readAt ? { readAt: input.desk.readAt } : {}),
    seasons,
    signings: signings.map((s) => ({ name: s.d.name, signed: s.signed, aav: s.aav, years: s.years })),
    releases,
    extensions: f.moves.extensions,
    restructures: f.moves.restructures,
  };
  const sections = sectionsOf(plan, input);
  const matters = mattersOf(plan, input);
  const first = !input.previous;
  const push = matters.length ? { title: first ? "Gwinnett money plan is on" : `Gwinnett money: ${matters[0]!.split(":")[0]}`, body: matters.slice(0, 5).map((m) => `• ${m}`).join("\n") } : undefined;
  return { ...plan, sections, matters, ...(push ? { push } : {}) };
}

/* ------------------------------------------------------------ the page ------------------------------------------------------------ */

const offenseWord = (n: number) => (n === 1 ? "a first season over" : n === 2 ? "a second straight season over (repeat-offender rates)" : `a ${ord(n)} straight season over (the top rates)`);

function sectionsOf(p: Omit<MoneyPlan, "sections" | "matters">, input: MoneyInput): MoneyPlan["sections"] {
  const f = input.file;
  const out: MoneyPlan["sections"] = [];
  const base = f.readings[f.baseline]!;
  const pending = p.signings.filter((s) => !s.signed);

  out.push({
    id: "seasons",
    title: "Payroll by season",
    lines: [
      ...p.seasons.map((s) => {
        const parts = [`${money(s.fods)} ${p.payrollFrom === "fods" ? "on FODS" : "guaranteed (no FODS read)"}`];
        if (s.pending) parts.push(`${money(s.pending)} in bids not signed yet`);
        if (s.control) parts.push(`${money(s.control)} in team-control and arbitration years`);
        const head = `${s.season}: ${money(s.projected)} (${parts.join(", ")}), ${roomText(s.room, `the ${money(s.line)} line`)}`;
        const ceil = s.ceiling !== undefined ? `; ${roomText(s.ceiling - s.projected, `your ${money(s.ceiling)} ceiling`)}` : "";
        const planned = Math.abs(s.planned - s.projected) >= 0.005 * M ? `. With the plan's moves: ${money(s.planned)}, ${roomText(s.plannedRoom, "the line")}` : "";
        return `${head}${ceil}${planned}.`;
      }),
      pending.length
        ? `Bids counted, not signed yet: ${pending.map((s) => `${s.name} ${money(s.aav)} x ${s.years}`).join(", ")} (each at the bid list's AAV; each waits for your Approve and for no rival to outbid it).`
        : "Every bid the plan counts is on the roster.",
    ],
  });

  const later = p.seasons.filter((s) => s.season > f.season);
  out.push({
    id: "line",
    title: "Tax room ahead",
    lines: [
      `AAA's line runs a year behind MLB's, and MLB's 2027-31 deal is not made (the lockout), so the line after ${f.season} is not set. Room with the plan's moves under each reading:`,
      ...Object.entries(f.readings).map(([k, r]) => `${r.label}: ${later.map((s) => `${s.season} ${money(s.byReading[k]!.plannedRoom)}`).join(", ")}${k === f.baseline ? " (the plan's baseline)" : ""}.`),
      ...p.seasons.filter((s) => s.planned > s.line).map((s) => `${s.season} is over: ${offenseWord(s.offenseIfOver)}; $1M off that season's international pool${s.planned - s.line > 40 * M ? ", and the first draft pick back 10 slots" : ""}.`),
      ...(() => {
        const next = later.find((s) => s.planned <= s.line);
        const over = p.seasons.find((s) => s.season === f.season && s.planned > s.line);
        return over && next ? [`A full season under the line resets the repeat-offender count: in the plan that is ${next.season}, so a later season over is a first offense again.`] : [];
      })(),
    ],
  });

  const rel = p.releases;
  out.push({
    id: "releases",
    title: "When to dump salary",
    lines: rel.length
      ? [
          ...rel.map((r) => {
            const yrs = Object.entries(r.bySeason).map(([y, v]) => `${y} ${money(v)}`).join(", ");
            const st = r.status === "done" ? "done: he is off the roster" : r.status === "missed" ? `missed (${longDay(r.releaseBy)} passed): a release now saves less` : `${r.daysLeft} day${r.daysLeft === 1 ? "" : "s"} left`;
            return `Release ${r.player} by ${longDay(r.releaseBy)} (${st}): saves ${money(r.saves)} through his contract (${yrs}), gives up ${money(r.givesUp)} of production on the model. The ${r.leagueYear} part counts only before ${r.leagueYear}'s next bill (the league bills after free agency, trades and the draft, and never refunds a payroll that drops).`;
          }),
          "Rule (the plan's pick): a release goes on the plan when its best league year saves $2M more than the production it gives up, and gives up at most a quarter of what it saves. The date is the day before FODS rolls into the next league year: after it, the next season is charged 75%, not 50%. Waivers run 48 hours; a team that claims him takes the whole contract.",
        ]
      : ["No release on the plan: every contract still gives more than a quarter of what a release would save."],
  });

  out.push({
    id: "extensions",
    title: "Extensions",
    lines: p.extensions.length
      ? [
          ...p.extensions.map((e) => `${e.player}${e.unconfirmed ? " (unconfirmed: Justin has not said whether a team-control or arbitration player can be extended)" : ""}: in the ${e.window} offseason (FODS's rollover, about Dec 12 ${e.window - 1}, to Opening Day ${e.window}), ${e.from === e.to ? e.from : `${e.from}-${e.to}`} at ${money(e.aavM * M)} a year, ${e.basis}. On the model the added seasons are worth ${money(e.surplusM * M)} more than they cost; it still pays while his 3-year WAR is at most ${e.fodsBreakevenWar}.`),
          "Two a winter (the CBA). The price is FODS's calculator (Justin, Dec 29 2026), not the CBA's 150%: his last three seasons' WAR times a rate, less for longer deals, so each winter's price moves with his WAR. A winter whose WAR is not in yet is not priced.",
        ]
      : ["No extension on the plan."],
  });

  out.push({
    id: "restructures",
    title: "Restructures",
    lines: p.restructures.length
      ? p.restructures.map((r) => `${r.leagueYear} offseason: ${r.player}, ${money(r.amountM * M)} of ${r.from} moved to ${r.to}.`)
      : ["None needed: no season after 2027 is over the line in the plan. One a winter, once per contract (Woodruff's and Cole's are used); the spare one stays for a season that goes over."],
  });

  if (f.strength.length) {
    out.push({
      id: "strength",
      title: "Strength by season",
      lines: [
        ...f.strength.map((s) => `${s.season}: ${int(s.gwinnett_par)} PAR with the bids (${int(s.gwinnett_par_without_bids)} without), ${ord(s.league_rank)} of 30, ${ord(s.division_rank)} in the NL East (best rival ${s.best_rival} ${int(s.best_rival_par)})${s.holes.length ? `; open: ${s.holes.join(", ")}` : ""}.`),
        `From the model's ${f.modelDate} run: each team's best daily lineup from the players it has under contract that season. Later seasons fall for every team as contracts end: what matters is the gap and the room.`,
      ],
    });
  }

  // The releases, the room and the moves have their own sections: the calendar keeps what ends and the winter's calls.
  const upcoming = f.calendar.filter((c) => c.league_year >= f.season && (c.what === "contracts end" || c.what === "control calls" || c.what === "extend" || c.what === "restructure"));
  if (upcoming.length) {
    out.push({
      id: "calendar",
      title: "The calendar",
      lines: upcoming.map((c) => `${c.league_year} (opens about ${longDay(c.opens)}), ${c.what}: ${c.text}.`),
    });
  }

  if (input.questions?.length) out.push({ id: "questions", title: "Questions for Justin", lines: input.questions.map((q) => `${q.question} (${q.why})`) });
  out.push({ id: "source", title: "Where this comes from", lines: [`${f.source}; the model's run of ${f.modelDate}. Payroll: ${p.payrollFrom === "fods" ? `FODS's Total Payroll row as the desk read it${p.readAt ? ` (${p.readAt})` : ""}` : "the plan's guaranteed money (no FODS read stored)"}. The baseline line is ${base.label}'s.`] });
  return out;
}

/* ------------------------------------------------------------ what changed ------------------------------------------------------------ */

function mattersOf(p: Omit<MoneyPlan, "sections" | "matters">, input: MoneyInput): string[] {
  const prev = input.previous;
  const f = input.file;
  const out: string[] = [];
  const y1 = p.seasons[0]!;
  const later = p.seasons.slice(1);
  if (!prev) {
    out.push(`${y1.season}: ${money(y1.projected)}${y1.ceiling !== undefined ? `, ${roomText(y1.ceiling - y1.projected, "your ceiling")}` : ""}; with the plan's releases ${money(y1.planned)}.`);
    const s2 = later[0];
    if (s2) out.push(`${s2.season}: ${money(s2.planned)} with the plan, ${roomText(s2.plannedRoom, "the line")}.`);
    const wide = later.slice(1).reduce((a, s) => Math.min(a, s.plannedRoom), Infinity);
    if (Number.isFinite(wide)) out.push(`${later[1]!.season} on: at least ${money(wide)} of room a season (the reload).`);
    const due = p.releases.filter((r) => r.status === "due");
    if (due.length) out.push(`Release by ${longDay(due[0]!.releaseBy)}: ${due.map((r) => r.player).join(", ")} (saves ${money(due.reduce((s, r) => s + r.saves, 0))}).`);
    if (p.extensions.length) out.push(`Extend: ${p.extensions.map((e) => `${e.player} in the ${e.window} offseason${e.unconfirmed ? " (unconfirmed)" : ""}`).join(", ")}.`);
    return out;
  }
  for (const r of p.releases) {
    const was = prev.releases.find((x) => x.player === r.player);
    if (r.status === "done" && was?.status !== "done") out.push(`Release made: ${r.player} is off the roster; FODS now carries his dead money.`);
    if (r.status === "due") for (const t of RELEASE_WARN_DAYS) if (r.daysLeft <= t && (was?.daysLeft ?? Infinity) > t) out.push(`Release due: ${r.player} by ${longDay(r.releaseBy)} (${r.daysLeft} days), saves ${money(r.saves)}.`);
  }
  for (const s of p.signings) if (s.signed && prev.signings.find((x) => x.name === s.name && !x.signed)) out.push(`Signed: ${s.name} at ${money(s.aav)}; ${y1.season} now ${money(y1.projected)}.`);
  for (const s of p.seasons) {
    const was = prev.seasons.find((x) => x.season === s.season);
    if (!was) continue;
    if ((was.planned > was.line) !== (s.planned > s.line)) out.push(`${s.season} ${s.planned > s.line ? "goes over" : "is back under"}: ${money(s.planned)} with the plan, ${roomText(s.plannedRoom, `the ${money(s.line)} line`)}.`);
    if (s.ceiling !== undefined && s.projected > s.ceiling && !(was.projected > (was.ceiling ?? Infinity))) out.push(`${s.season} past your ceiling: ${money(s.projected)} against ${money(s.ceiling)}.`);
    if (s.season > f.season && Math.abs(s.fods - was.fods) >= MOVE_PUSH && !out.some((m) => m.startsWith(`${s.season} `))) {
      out.push(`${s.season} payroll moved on FODS: ${money(s.fods)} (${s.fods > was.fods ? "+" : "−"}${money(Math.abs(s.fods - was.fods))}).`);
    }
  }
  return out;
}
