/**
 * Summer 2027 in order (Kyle's build F, Dec 5 2026: "Switch per player", "Graded by window", "Cap tab + pushes";
 * docs/OFFSEASON-PLANNER.md → Summer 2027). From the offseason plan (`offseasonPlan`), tonight's graded uses of the room
 * (`summerUses`) and Kyle's Keep / Renounce switches, the summer's steps in the order the CBA makes best, each with the
 * payroll and the cap room after it, against this season's lines and the plan's grown ones:
 *
 * 1. Options and qualifying offers, as the plan calls them (by the date announced on Slack, CBA Pg. 8).
 * 2. Re-sign first each kept hold whose new deal is below his hold: signing replaces the hold, so it frees room.
 * 3. Renounce on WordPress each hold switched to Renounce: the hold comes off the books, his Bird rights end (Pg. 8).
 *    Each hold switched to Sign-and-trade (Kyle, Dec 5 2026: "Checker + summer plan"; Pg. 5-6) goes to tonight's best
 *    partner for its picks: his hold comes off once he signs and goes; with no partner tonight it stays.
 * 4. Use the room, best first: the nightly free-agency plan's order (`SummerUses.fill`: each use re-graded with the
 *    ones before it signed), then the rest of the contracts taken for picks and free agents by their grade, each while
 *    it fits the room left under the soft cap (one contract per team; a use that does not gain is not taken; an RFA is
 *    not counted on, Dec 22 2026: at his worth his team matches).
 * 5. Re-sign last each kept hold whose new deal is above his hold: Bird rights go over the cap (Pg. 9), and his hold held
 *    only that much room while the room was used.
 * 6. Sign the draft picks: draftees may be signed over the cap (Pg. 7); whether an unsigned pick holds room is not
 *    written, so they come after the room.
 * 7. What is left: the exceptions by band, minimums, and the floor.
 *
 * Pure (the Cap tab runs it on each view with the switches in force; the worker with the nightly plan). Nothing here is
 * a move: every renouncement, signing and trade is Kyle's to make and post on WordPress.
 */
import { type Cap, type CapBand, CAP_BAND_LABEL, capBand } from "@fa/rules";
import { nbaNameKey } from "./league";
import { type OffseasonPlan, type OffseasonRow, grownCap } from "./offseason";
import type { HoldChoice, SummerUse, SummerUses } from "./summer";

export type HoldSource = "switch" | "your-call" | "board";

export interface SummerHoldRow {
  id: string;
  name: string;
  /** His cap hold next season. */
  hold: number;
  choice: HoldChoice;
  /** What the choice would be without Kyle's switch, and what set it. */
  defaultChoice: HoldChoice;
  source: HoldSource;
  keeper?: boolean;
  /** A kept hold's new salary next season and how it was set; his grade re-signed (my gain a game after salary). */
  price?: number;
  priced?: "quote" | "rate" | "plan";
  me?: number;
  why: string;
  /** Renounce: the WordPress post for Kyle to post. */
  draft?: string;
  /** Tonight's best sign-and-trade for him (whatever the switch): the partner, its picks, my gain a game, his new salary. */
  signAndTrade?: { key: string; teamName: string; picks: string[]; me: number; newSalary: number; partners: number };
}

export interface SummerStepItem {
  text: string;
  /** The change to next season's payroll. */
  change: number;
  /** A use of the room taken (step 4), by its key. */
  use?: string;
  /** A WordPress post for Kyle (a renouncement). */
  draft?: string;
}

export interface SummerStep {
  id: "options" | "resign-first" | "renounce" | "sign-and-trade" | "room" | "resign-last" | "picks" | "rest";
  title: string;
  when: string;
  items: SummerStepItem[];
  /** Payroll and room under the soft cap after the step, one per growth case (the plan's `growth`). */
  payroll: number[];
  room: number[];
  note?: string;
}

export interface SummerPlan {
  season: string;
  growth: number[];
  holds: SummerHoldRow[];
  /** FODS's books for next season as listed, before any step. */
  start: number;
  steps: SummerStep[];
  /** The uses of the room taken, and the best of those passed over with why. */
  taken: SummerUse[];
  passed: Array<{ use: SummerUse; why: string }>;
  /** After every step, per growth case. */
  final: Array<{ growth: number; payroll: number; band: CapBand; bandLabel: string; floorGap: number }>;
  summary: string;
  notes: string[];
}

export interface SummerPlanInput {
  plan: Pick<OffseasonPlan, "season" | "growth" | "rows" | "picks" | "scenarios">;
  uses?: Pick<SummerUses, "uses" | "endBy"> & Partial<Pick<SummerUses, "fill">>;
  /** This season's lines (the plan's growth is applied to them). */
  cap: Cap;
  /** Kyle's switches by player name (`leagues.settings.holdChoices`). */
  choices?: Readonly<Record<string, HoldChoice>>;
  /** Exceptions as the plan reads them (FODS's MLE and BAE this season). */
  exceptions?: { mle?: number; bae?: number; baeUsed?: boolean };
}

const M = (d: number) => `${d < 0 ? "-" : ""}$${(Math.abs(d) / 1e6).toFixed(Math.abs(d) >= 1e7 ? 1 : 2)}M`;

/** The WordPress post for a renouncement (Kyle posts it; CBA Pg. 8: "formally announces the renouncement ... on WordPress"). */
export function renounceDraft(team: string, name: string, season: string, hold: number): string {
  return `${team} renounce ${name}. His ${season} cap hold (${M(hold)}) comes off our books, and with it his Bird rights (CBA Pg. 8).`;
}

/** A cap-hold row: a UFA's hold on the main roster (a two-way's third-year hold counts too, CBA Pg. 3). */
const isHoldRow = (r: OffseasonRow) => r.status === "cap-hold" && r.listed > 0 && r.unit !== "g-league";

/** The default for a hold: Kyle's earlier call (front-office.json `offseason.decided`), else the board's keeper re-signs. */
function defaultOf(r: OffseasonRow): { choice: HoldChoice; source: HoldSource } {
  if (r.decided) return { choice: r.action === "re-sign" ? "keep" : "renounce", source: "your-call" };
  return { choice: r.action === "re-sign" ? "keep" : "renounce", source: "board" };
}

export function summerPlan(input: SummerPlanInput, team = "Atlanta Hawks"): SummerPlan {
  const { plan } = input;
  const growth = plan.growth.length ? [...plan.growth] : [0];
  const caps = growth.map((g) => grownCap(input.cap, g));
  const soft = caps.map((c) => c.bands.softCap);
  const resignUse = new Map((input.uses?.uses ?? []).filter((u) => u.kind === "re-sign").map((u) => [nbaNameKey(u.name), u]));
  const stUse = new Map<string, SummerUse>();
  for (const u of (input.uses?.uses ?? []).filter((x) => x.kind === "sign-and-trade")) {
    const k = nbaNameKey(u.name);
    if (!stUse.has(k) || u.me > stUse.get(k)!.me) stUse.set(k, u);
  }
  // The holds with Kyle's switch, else his earlier call, else the board's.
  const holds: SummerHoldRow[] = plan.rows.filter(isHoldRow).map((r) => {
    const d = defaultOf(r);
    const switched = input.choices?.[r.name];
    const choice = switched ?? d.choice;
    const u = resignUse.get(nbaNameKey(r.name));
    const st = stUse.get(nbaNameKey(r.name));
    const price = u ? u.next : r.worth !== undefined ? Math.round(r.worth) : undefined;
    const why = choice === "keep"
      ? `kept: re-signed with Bird rights${price !== undefined ? ` at about ${M(price)}${u?.priced === "quote" ? " (his agent's quote)" : " (the going rate; his agent sets the price)"}` : ""}`
      : choice === "sign-and-trade"
        ? st
          ? `sign-and-trade: signed at about ${M(st.newSalary ?? 0)} and sent to ${st.teamName}${st.picks.length ? ` for ${st.picks.map((p) => p.name).join(" and ")}` : ""}; his ${M(r.listed)} hold comes off the books (CBA Pg. 5-6)`
          : `sign-and-trade: no team takes him into its room and ends below apron #1 tonight, so his ${M(r.listed)} hold stays until he is traded or renounced (CBA Pg. 5-6)`
        : `renounced: his ${M(r.listed)} hold comes off the books and his Bird rights end (CBA Pg. 8)`;
    return {
      id: r.id,
      name: r.name,
      hold: r.listed,
      choice,
      defaultChoice: d.choice,
      source: switched ? "switch" : d.source,
      ...(r.keeper !== undefined ? { keeper: r.keeper } : {}),
      ...(price !== undefined ? { price, priced: u?.priced ?? "plan" } : {}),
      ...(u ? { me: u.me } : {}),
      why,
      ...(choice === "renounce" ? { draft: renounceDraft(team, r.name, plan.season, r.listed) } : {}),
      ...(st && st.teamName ? { signAndTrade: { key: st.key, teamName: st.teamName, picks: st.picks.map((p) => p.name), me: st.me, newSalary: st.newSalary ?? 0, partners: st.partners ?? 0 } } : {}),
    };
  });
  const books = plan.scenarios.find((s) => s.id === "books");
  const start = books?.beforePicks ?? plan.rows.reduce((t, r) => t + (r.unit === "g-league" || (r.unit === "two-way" && r.status !== "cap-hold") ? 0 : r.listed), 0);
  let payroll = start;
  const steps: SummerStep[] = [];
  const close = (s: Omit<SummerStep, "payroll" | "room">): void => {
    if (!s.items.length) return;
    payroll += s.items.reduce((t, i) => t + i.change, 0);
    steps.push({ ...s, payroll: growth.map(() => payroll), room: soft.map((c) => c - payroll) });
  };
  // 1. Options and QOs as the plan calls them.
  const optionRows = plan.rows.filter((r) => r.status === "team-option" || r.status === "player-option" || r.status === "qualifying-offer");
  close({
    id: "options",
    title: "Options and qualifying offers",
    when: "team options as the league sets them (rookie options were due Nov 30 for 2027-28); QOs by the date announced on Slack (CBA Pg. 8)",
    items: optionRows.map((r) => {
      const off = r.action === "decline" || r.action === "no-qo";
      const verb = r.action === "exercise" ? "exercise his option" : r.action === "decline" ? "decline his option" : r.action === "qualify" ? "make the QO" : r.action === "no-qo" ? "no QO: he becomes a UFA" : "his option: his call";
      return { text: `${r.name}: ${verb} (${M(r.listed)})${r.pastDue ? ", accepted when left undecided" : ""}`, change: off ? -r.listed : 0 };
    }),
  });
  const kept = holds.filter((h) => h.choice === "keep");
  // 2. Kept holds whose new deal is below the hold: re-sign first, it frees room.
  close({
    id: "resign-first",
    title: "Re-sign first: new deals below their holds",
    when: "as soon as the offseason opens, through the agent (CBA Pg. 9, 11)",
    items: kept.filter((h) => h.price !== undefined && h.price < h.hold).map((h) => ({ text: `${h.name}: re-sign at about ${M(h.price!)} against his ${M(h.hold)} hold`, change: h.price! - h.hold })),
  });
  // 3. Renounce on WordPress.
  close({
    id: "renounce",
    title: "Renounce on WordPress",
    when: "before the room is used: a hold stays on the books until it is renounced (CBA Pg. 8)",
    items: holds.filter((h) => h.choice === "renounce").map((h) => ({ text: `${h.name}: renounce his ${M(h.hold)} hold`, change: -h.hold, ...(h.draft ? { draft: h.draft } : {}) })),
  });
  // 3b. Sign-and-trades: the hold comes off once he signs and goes; nothing comes back but picks.
  close({
    id: "sign-and-trade",
    title: "Sign-and-trade",
    when: "in the offseason, through his agent, the partner and a commissioner (CBA Pg. 5-6); before the room is used",
    items: holds.filter((h) => h.choice === "sign-and-trade").map((h) => (h.signAndTrade
      ? { text: `${h.name}: sign at about ${M(h.signAndTrade.newSalary)} and trade to ${h.signAndTrade.teamName}${h.signAndTrade.picks.length ? ` for ${h.signAndTrade.picks.join(" and ")}` : ""}: ${h.signAndTrade.me >= 0 ? "+" : ""}${h.signAndTrade.me.toFixed(2)} a game against him walking; his ${M(h.hold)} hold comes off`, change: -h.hold, use: h.signAndTrade.key }
      : { text: `${h.name}: no partner tonight (a team taking him into its room and ending below apron #1); his ${M(h.hold)} hold stays until he is traded or renounced`, change: 0 })),
    note: "The partner must end below apron #1 (CBA Pg. 5-6), judged on its committed books next season against this season's lines; one sending salary back is checked on the Trades page.",
  });
  // 4. The room, best first.
  // The nightly plan's order first (each graded with the ones before it signed), then the rest by their own grade.
  const fillMe = new Map((input.uses?.fill?.steps ?? []).map((f) => [f.key, f.me]));
  const byKey = new Map((input.uses?.uses ?? []).map((u) => [u.key, u]));
  const ordered = (input.uses?.fill?.steps ?? []).map((f) => byKey.get(f.key)).filter((u): u is SummerUse => !!u);
  const byGrade = (input.uses?.uses ?? []).filter((u) => (u.kind === "absorb" || u.kind === "free-agent") && u.me > 0 && !fillMe.has(u.key)).sort((a, b) => b.me - a.me);
  const candidates = [...ordered, ...byGrade];
  const taken: SummerUse[] = [];
  const passed: Array<{ use: SummerUse; why: string }> = [];
  const teamsUsed = new Set<string>();
  const playersUsed = new Set<string>();
  let roomPayroll = payroll;
  const roomItems: SummerStepItem[] = [];
  for (const u of candidates) {
    const room = soft[0]! - roomPayroll;
    if (playersUsed.has(u.playerId)) continue;
    // An RFA is never counted on (Dec 22 2026): at the price the plan pays, his team matches (CBA Pg. 9).
    if (u.restricted) {
      passed.push({ use: u, why: `an RFA: ${u.teamName ?? "his team"} may match an offer sheet within 48 hours, and at his worth it would (CBA Pg. 9); an offer sheet above it is yours to weigh` });
      continue;
    }
    if (u.kind === "absorb" && u.teamId && teamsUsed.has(u.teamId)) {
      passed.push({ use: u, why: `one contract from ${u.teamName} is already taken` });
      continue;
    }
    if (u.next > room) {
      passed.push({ use: u, why: `${M(u.next)} does not fit the ${M(Math.max(0, room))} left` });
      continue;
    }
    taken.push(u);
    playersUsed.add(u.playerId);
    if (u.kind === "absorb" && u.teamId) teamsUsed.add(u.teamId);
    roomPayroll += u.next;
    const what =
      u.kind === "absorb"
        ? `take ${u.name} (${M(u.next)}, through ${u.through}) from ${u.teamName}${u.picks.length ? ` with ${u.picks.map((p) => p.name).join(" and ")}` : ""}`
        : `sign ${u.name} (${u.contract ? `${u.contract.seasons} seasons from ${M(u.next)}` : `${M(u.next)} next season`}${u.most !== undefined ? `, up to ${M(u.most)} still gains` : ""}${u.teamName ? `, from ${u.teamName}` : ""})`;
    const me = fillMe.get(u.key) ?? u.me;
    roomItems.push({ text: `${what}: ${me >= 0 ? "+" : ""}${me.toFixed(2)} a game after salary${fillMe.has(u.key) && taken.length > 1 ? " with the ones above signed" : ""}`, change: u.next, use: u.key });
  }
  close({
    id: "room",
    title: "Use the room, best first",
    when: "once the holds are off: trades as the league's offseason allows, free agents when free agency opens (dates announced on Slack)",
    items: roomItems,
    note: candidates.length
      ? `${ordered.length ? "In tonight's free-agency plan's order (each graded with the ones before it signed), then by grade" : "By grade"}, while each fits the room left on this season's lines (the grown lines leave ${M(soft[soft.length - 1]! - soft[0]!)} more).`
      : "No use of the room gains tonight.",
  });
  // 5. Kept holds above their holds: Bird rights go over the cap, last.
  close({
    id: "resign-last",
    title: "Re-sign last: Bird rights over the cap",
    when: "after the room is used: his hold held only its own amount meanwhile (CBA Pg. 8-9)",
    items: kept.filter((h) => h.price === undefined || h.price >= h.hold).map((h) => ({ text: `${h.name}: re-sign ${h.price !== undefined ? `at about ${M(h.price)} (his hold ${M(h.hold)})` : `(no price: his ${M(h.hold)} hold stays until he signs)`}`, change: h.price !== undefined ? h.price - h.hold : 0 })),
  });
  // 6. The draft picks.
  const pickItems = plan.picks.map((p) => ({ text: `${p.year} ${p.round === 1 ? "1st" : "2nd"} (${p.from})${p.slot ? `, slot ${p.slot}` : ""}: ${p.salary[0] ? M(p.salary[0]) : "salary unknown"}`, change: p.salary[0] ?? 0 }));
  if (pickItems.length) {
    const before = payroll;
    payroll += pickItems.reduce((t, i) => t + i.change, 0);
    steps.push({
      id: "picks",
      title: "Sign the draft picks",
      when: "the rookie draft (date announced each offseason, CBA Pg. 10-11)",
      items: pickItems,
      payroll: growth.map((_, i) => before + plan.picks.reduce((t, p) => t + (p.salary[i] ?? p.salary[0] ?? 0), 0)),
      room: soft.map((c, i) => c - (before + plan.picks.reduce((t, p) => t + (p.salary[i] ?? p.salary[0] ?? 0), 0))),
      note: "Draftees may be signed over the cap (CBA Pg. 7); whether an unsigned pick holds room is not written, so they come after the room.",
    });
  }
  const last = steps.at(-1);
  const finalPayroll = last ? last.payroll : growth.map(() => payroll);
  const final = caps.map((c, i) => {
    const p = finalPayroll[i]!;
    const band = capBand(c, p);
    return { growth: growth[i]!, payroll: p, band, bandLabel: CAP_BAND_LABEL[band], floorGap: c.bands.floor - p };
  });
  // 7. What is left.
  const rest: SummerStepItem[] = [];
  const f0 = final[0]!;
  const mle = input.exceptions?.mle;
  if (f0.band === "apron2") rest.push({ text: "no MLE within apron #2 (CBA Pg. 8)", change: 0 });
  else if (f0.band === "tax" || f0.band === "apron1") rest.push({ text: "the taxpayer MLE (its amount is not on FODS)", change: 0 });
  else rest.push({ text: `the full MLE${mle ? `, about ${M(mle)}` : ""} (or as a trade exception, Pg. 9)`, change: 0 });
  if (input.exceptions?.baeUsed) rest.push({ text: "no BAE (used this season: every other season)", change: 0 });
  else if (f0.band !== "apron1" && f0.band !== "apron2") rest.push({ text: `the BAE${input.exceptions?.bae ? `, about ${M(input.exceptions.bae)}` : ""}`, change: 0 });
  rest.push({ text: "minimum contracts to fill the roster (CBA Pg. 10)", change: 0 });
  if (f0.floorGap > 0) rest.push({ text: `${M(f0.floorGap)} below the floor (${M(f0.payroll)} against ${M(caps[0]!.bands.floor)}): the CBA writes no penalty for it (a question for the commissioner)`, change: 0 });
  steps.push({ id: "rest", title: "What is left", when: "the rest of the offseason", items: rest, payroll: finalPayroll, room: soft.map((c, i) => c - finalPayroll[i]!) });
  const keptN = kept.length;
  const traded = holds.filter((h) => h.choice === "sign-and-trade").length;
  const renounced = holds.length - keptN - traded;
  const summary = `${plan.season}: ${holds.length} holds (${keptN} kept, ${renounced} renounced${traded ? `, ${traded} sign-and-trade` : ""}); ${taken.length ? `${taken.length} use${taken.length > 1 ? "s" : ""} of the room (${taken.map((u) => u.name).join(", ")})` : "no use of the room taken"}; ${M(f0.payroll)} after the picks, ${f0.bandLabel}`;
  const notes = [
    `Room is under the soft cap: ${caps.map((c, i) => `${M(c.bands.softCap)}${growth[i] ? ` (+${Math.round(growth[i]! * 100)}%)` : " (this season's)"}`).join(", ")}; next season's lines are not announced.`,
    "Uses are tonight's grades, on the roster your switches made at the last nightly run; a switch changes the room here at once and the grades at the next run.",
    "Absorbing salary up to the soft cap costs no league fee (the buy-in covers payroll up to the cap, CBA Pg. 1).",
  ];
  return { season: plan.season, growth, holds, start, steps, taken, passed: passed.slice(0, 5), final, summary, notes };
}
