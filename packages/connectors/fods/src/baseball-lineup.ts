/**
 * Gwinnett's daily lineup on FODS's baseball side (Kyle, Dec 11 2026: "all of them if you can", the coordinator's list
 * with "in-season lineups and pickups on autopilot"; docs/BASEBALL-LINEUPS.md).
 *
 * The page (`/baseball/lineup`, or `?team_id=<uuid>&date=YYYY-MM-DD`) is a plain HTML form: hidden `team_id` and `date`,
 * one `<select name="slot[<player uuid>]">` per rostered player whose options are FODS's own eligibility (C, 1B, 2B, 3B,
 * SS, OF, UT, SP, RP, BENCH, and MINORS for a player in the minors), posted urlencoded to `/baseball/lineup/submit`.
 * A row turns `locked` at its player's first pitch ("Players locked at first pitch cannot be moved until the next day").
 * Players in the minors or on the IL are shown "for context but can't be moved here": the writer never touches them
 * (an option, a call-up or the IL is a roster move, `baseball-roster-moves.ts`). The page's footnote names the active
 * lineup ("1 C, 1 1B, 1 2B, 1 3B, 1 SS, 3 OF, 1 UT, 1 SP, 4 RP" on Dec 11 2026, where the CBA says SP (2)): the writer
 * keeps every slot within both the page's count and the ruleset's.
 *
 * Verified against Kyle's real page of Fri Dec 11 2026 (fixtures/baseball/fods/lineup-2026-12-11.html), read in his
 * signed-in browser pane; nothing was posted. That page was an off day: it had no locked row, no injured row and no
 * disabled select, and its legend marks a lock with a dot (`<span class="dot locked">`) and names "MINORS / IR". How a
 * game day's page marks either is not known yet (audit X-04), so the reader fails closed: any lock sign in a row (a
 * `locked` class on the row or anything in it, a lock icon, a disabled select, a slot sent from a hidden input, a
 * `data-locked` mark) makes it locked; an injury sign (an IL or IR tag or class, the IL or IR slot) makes it injured; a
 * selected slot the reader does not know makes it held. None of those rows is ever moved.
 */
import { type HTMLElement, parse } from "node-html-parser";
import { FODS_ORIGIN, type FodsBrowser, ForbiddenWriteError, guarded } from "./browser";
import { ReadOnlyFodsBrowserError } from "./remote-browser";

export const BASEBALL_LINEUP_SUBMIT_URL = `${FODS_ORIGIN}/baseball/lineup/submit`;

export function baseballLineupUrl(ref: { teamId?: string; date?: string } = {}): string {
  const u = new URL("/baseball/lineup", FODS_ORIGIN);
  if (ref.teamId) u.searchParams.set("team_id", ref.teamId);
  if (ref.date) u.searchParams.set("date", ref.date);
  return u.toString();
}

/** The lineup's starting slots, in FODS's spelling. */
export const BASEBALL_STARTING_SLOTS = ["C", "1B", "2B", "3B", "SS", "OF", "UT", "SP", "RP"] as const;
export type BaseballStartingSlot = (typeof BASEBALL_STARTING_SLOTS)[number];
/** Slots that are not in the day's lineup ("IR": the page's legend says "MINORS / IR", audit X-04). */
export const BASEBALL_RESERVE_SLOTS = ["BENCH", "MINORS", "IL", "IR"] as const;
/** The injured slots: a row selected at one is never moved. */
const INJURED_SLOTS = new Set(["IL", "IR"]);
const KNOWN_SLOTS = new Set<string>([...BASEBALL_STARTING_SLOTS, ...BASEBALL_RESERVE_SLOTS]);

export interface BaseballLineupRow {
  /** FODS player uuid (the select's `slot[<uuid>]`). */
  id: string;
  /** "Hunter Bigge" (the page shows "Bigge, Hunter"). */
  name: string;
  /** As the page shows it ("Bigge, Hunter"). */
  listedName: string;
  /** FODS's position string split: "1B,2B,3B" → ["1B", "2B", "3B"]. */
  positions: string[];
  /** The real club as FODS shows it ("TB", "(N/A)"). */
  mlbTeam?: string;
  /** The slot the page has selected. */
  slot: string;
  /** The slots the page offers him: FODS's own eligibility. */
  options: string[];
  /** Past his first pitch: the page will not move him until tomorrow. Any lock sign in the row (audit X-04). */
  locked: boolean;
  /** On an injured list: an IL or IR tag or class in the row, or the IL or IR slot (audit X-04). */
  il: boolean;
  /** In the minors (the MINORS slot). */
  minors: boolean;
  /** Whether the page's form sends this row (a select that is not disabled, or a hidden slot input). */
  sent: boolean;
  /** Why the row is left as it is although no lock or injury sign was read: a selected slot the reader does not know. */
  held?: string;
}

export interface BaseballLineupPage {
  teamId: string;
  /** YYYY-MM-DD, the day the page shows. */
  date: string;
  /** "Gwinnett Stripers". */
  teamName?: string;
  /** "AAA". */
  league?: string;
  rows: BaseballLineupRow[];
  /** The footnote's active lineup by slot ("3 OF" → OF: 3); empty when the page has no footnote. */
  caps: Record<string, number>;
  /** The form's own action (`/baseball/lineup/submit`). */
  action?: string;
}

export class BaseballLineupPageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaseballLineupPageError";
  }
}

const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** "Bigge, Hunter" → "Hunter Bigge"; "Gipson-Long, Sawyer" → "Sawyer Gipson-Long"; a name without a comma is kept. */
export function displayName(listed: string): string {
  const t = clean(listed);
  const i = t.indexOf(",");
  if (i < 0) return t;
  const last = t.slice(0, i).trim();
  const first = t.slice(i + 1).trim();
  return first ? `${first} ${last}` : last;
}

/** "Active lineup: 1 C, 1 1B, ..., 3 OF, 1 UT, 1 SP, 4 RP." → { C: 1, ..., OF: 3, UT: 1, SP: 1, RP: 4 }. */
export function footnoteCaps(text: string): Record<string, number> {
  const m = clean(text).match(/Active lineup:\s*([^.]+)/i);
  const out: Record<string, number> = {};
  if (!m) return out;
  for (const part of m[1]!.split(",")) {
    const p = part.trim().match(/^(\d+)\s+([A-Z0-9]+)$/i);
    if (p) out[p[2]!.toUpperCase()] = Number(p[1]);
  }
  return out;
}

function selectedOf(select: HTMLElement): string | undefined {
  const opts = select.querySelectorAll("option");
  const sel = opts.find((o) => o.getAttribute("selected") !== undefined) ?? opts[0];
  return sel ? (sel.getAttribute("value") ?? clean(sel.text)) : undefined;
}

/** Whether the row, or anything in it, carries a class token matching `token`. */
function rowHasClass(tr: HTMLElement, token: RegExp): boolean {
  const has = (el: HTMLElement) => (el.getAttribute("class") ?? "").split(/\s+/).some((c) => token.test(c.toLowerCase()));
  return has(tr) || tr.querySelectorAll("*").some(has);
}

export function parseBaseballLineupPage(html: string): BaseballLineupPage {
  const root = parse(html);
  const main = root.querySelector("main") ?? root;
  const form = main.querySelectorAll("form").find((f) => /\/lineup\/submit$/.test(f.getAttribute("action") ?? ""));
  if (!form) throw new BaseballLineupPageError("no lineup form on the page (not FODS's baseball Lineup page, or FODS changed it)");
  const hidden = (name: string) => form.querySelectorAll("input").find((i) => i.getAttribute("name") === name)?.getAttribute("value");
  const teamId = hidden("team_id") ?? "";
  const date = hidden("date") ?? "";
  if (!UUID.test(teamId)) throw new BaseballLineupPageError(`the form's team_id "${teamId}" is not a FODS uuid`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BaseballLineupPageError(`the form's date "${date}" is not YYYY-MM-DD`);

  const rows: BaseballLineupRow[] = [];
  for (const tr of form.querySelectorAll("tbody tr")) {
    const select = tr.querySelectorAll("select").find((s) => /^slot\[/.test(s.getAttribute("name") ?? ""));
    const hiddenSlot = tr.querySelectorAll("input").find((i) => /^slot\[/.test(i.getAttribute("name") ?? ""));
    const field = select ?? hiddenSlot;
    if (!field) continue;
    const id = (field.getAttribute("name") ?? "").match(UUID)?.[0]?.toLowerCase();
    if (!id) throw new BaseballLineupPageError(`a lineup row's field "${field.getAttribute("name")}" carries no player uuid`);
    const nameCell = tr.querySelector(".player-name") ?? tr.querySelector("td");
    const ilTag = nameCell?.querySelector(".il-tag");
    const lockIcon = nameCell?.querySelector(".lock-icon");
    // The name cell's own words, without the IL tag or the lock icon beside the name.
    const tagText = [ilTag, lockIcon].map((el) => clean(el?.text)).filter(Boolean);
    let listedName = clean(nameCell?.text);
    for (const t of tagText) listedName = clean(listedName.replace(t, " "));
    const posText = clean(tr.querySelector(".pos")?.text);
    const mlbTeam = clean(tr.querySelector(".mlb")?.text) || undefined;
    const options = select ? select.querySelectorAll("option").map((o) => o.getAttribute("value") ?? clean(o.text)) : [];
    // What the form sends: a hidden slot input (a locked row), else the select's chosen option.
    const slot = hiddenSlot?.getAttribute("value") ?? (select ? selectedOf(select) : undefined) ?? "BENCH";
    const disabled = select ? select.getAttribute("disabled") !== undefined : true;
    // Fail closed (audit X-04): every sign of a lock the page could use, not only the row's class.
    const locked = !!lockIcon || !!hiddenSlot || (!!select && disabled) || rowHasClass(tr, /^(locked|lock|lock-icon)$/) || /^(1|true|yes|locked)$/i.test(tr.getAttribute("data-locked") ?? "");
    const injured = !!ilTag || INJURED_SLOTS.has(slot) || rowHasClass(tr, /^(il|ir|il-tag|ir-tag|injured|injury)$/);
    const held = KNOWN_SLOTS.has(slot) ? undefined : `FODS shows him at "${slot}", a slot the reader does not know: left as he is`;
    rows.push({
      id,
      name: displayName(listedName),
      listedName,
      positions: posText.split(/[,/\s]+/).filter(Boolean).map((p) => p.toUpperCase()),
      ...(mlbTeam ? { mlbTeam } : {}),
      slot,
      options,
      locked,
      il: injured,
      minors: slot === "MINORS",
      sent: !!hiddenSlot || !disabled,
      ...(held ? { held } : {}),
    });
  }
  if (!rows.length) throw new BaseballLineupPageError("the lineup form has no player rows");
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.id)) throw new BaseballLineupPageError(`player ${r.name} (${r.id}) is on the page twice`);
    seen.add(r.id);
  }
  const meta = clean(main.querySelector(".lineup-head .meta")?.text);
  const [teamName, league] = meta.split("·").map((s) => s.trim());
  const footnote = main.querySelectorAll("p").map((p) => clean(p.text)).find((t) => /Active lineup:/i.test(t)) ?? "";
  return { teamId: teamId.toLowerCase(), date, ...(teamName ? { teamName } : {}), ...(league ? { league } : {}), rows, caps: footnoteCaps(footnote), action: form.getAttribute("action") };
}

/** The day's lineup as the page shows it: starters by slot. */
export function baseballStarters(page: BaseballLineupPage): Array<{ playerId: string; slot: string }> {
  return page.rows.filter((r) => (BASEBALL_STARTING_SLOTS as readonly string[]).includes(r.slot)).map((r) => ({ playerId: r.id, slot: r.slot }));
}

/**
 * The slot counts a lineup may use: the smaller of the page's footnote and the ruleset's starters, per slot. A slot the
 * page names and the ruleset does not (or the other way round) is left at the one that names it.
 */
export function baseballSlotCaps(page: BaseballLineupPage, ruleset?: { roster: { starters: ReadonlyArray<{ slot: string; count: number }> } }): Record<string, number> {
  const out: Record<string, number> = { ...page.caps };
  for (const s of ruleset?.roster.starters ?? []) out[s.slot] = out[s.slot] === undefined ? s.count : Math.min(out[s.slot]!, s.count);
  return out;
}

/** Where the page's footnote and the ruleset disagree on a slot's count (Dec 11 2026: SP 1 on FODS, 2 in the CBA). */
export function slotCapDisagreements(page: BaseballLineupPage, ruleset: { roster: { starters: ReadonlyArray<{ slot: string; count: number }> } }): Array<{ slot: string; page?: number; ruleset?: number }> {
  if (!Object.keys(page.caps).length) return [];
  const out: Array<{ slot: string; page?: number; ruleset?: number }> = [];
  const slots = new Set([...Object.keys(page.caps), ...ruleset.roster.starters.map((s) => s.slot)]);
  for (const slot of slots) {
    const p = page.caps[slot];
    const r = ruleset.roster.starters.find((s) => s.slot === slot)?.count;
    if (p !== r) out.push({ slot, ...(p !== undefined ? { page: p } : {}), ...(r !== undefined ? { ruleset: r } : {}) });
  }
  return out;
}

export interface WantedSlot {
  playerId: string;
  /** A FODS slot: C, 1B, 2B, 3B, SS, OF, UT, SP, RP or BENCH. */
  slot: string;
}

/** Why a wanted lineup cannot be saved on this page, or undefined when it can. */
export function baseballLineupProblems(page: BaseballLineupPage, wanted: readonly WantedSlot[], caps: Record<string, number>): string[] {
  const problems: string[] = [];
  const byId = new Map(page.rows.map((r) => [r.id, r]));
  const after = new Map(page.rows.map((r) => [r.id, r.slot]));
  // One slot a player (audit B-29): the form keeps the last slot given, the move list both, and the save would read as
  // failed after it went through. A list naming a player twice is refused whole.
  const named = new Map<string, number>();
  for (const w of wanted) named.set(w.playerId, (named.get(w.playerId) ?? 0) + 1);
  for (const [id, n] of named) if (n > 1) problems.push(`${byId.get(id)?.name ?? `player ${id}`} is named ${n} times in the wanted lineup: one slot a player`);
  if (problems.length) return problems;
  for (const w of wanted) {
    const r = byId.get(w.playerId);
    if (!r) {
      problems.push(`player ${w.playerId} is not on the page`);
      continue;
    }
    if (w.slot === r.slot) continue;
    if (r.minors || w.slot === "MINORS") problems.push(`${r.name}: the minors are a roster move, never a lineup change`);
    else if (r.il || INJURED_SLOTS.has(w.slot)) problems.push(`${r.name}: the injured list is a roster move, never a lineup change`);
    else if (r.locked) problems.push(`${r.name} is locked (his game has started)`);
    else if (r.held) problems.push(`${r.name}: ${r.held}`);
    else if (!r.options.includes(w.slot)) problems.push(`${r.name} cannot play ${w.slot} (FODS offers ${r.options.join(", ") || "nothing"})`);
    else if (!r.sent) problems.push(`${r.name}'s row is not part of the page's form`);
    else after.set(r.id, w.slot);
  }
  const counts = new Map<string, number>();
  for (const slot of after.values()) counts.set(slot, (counts.get(slot) ?? 0) + 1);
  for (const [slot, n] of counts) {
    if (!(BASEBALL_STARTING_SLOTS as readonly string[]).includes(slot)) continue;
    const cap = caps[slot];
    if (cap !== undefined && n > cap) problems.push(`${n} players at ${slot}, where the lineup holds ${cap}`);
  }
  return problems;
}

/** The form exactly as the page sends it, with the wanted slots in place: `team_id`, `date` and `slot[<uuid>]` per sent row. */
export function buildBaseballLineupForm(page: BaseballLineupPage, wanted: readonly WantedSlot[]): Record<string, string> {
  const want = new Map(wanted.map((w) => [w.playerId, w.slot]));
  const fields: Record<string, string> = { team_id: page.teamId, date: page.date };
  for (const r of page.rows) if (r.sent) fields[`slot[${r.id}]`] = want.get(r.id) ?? r.slot;
  return fields;
}

/** The page's own words about a save: FODS's flash ("flash-err" is a refusal). */
export function lineupFlash(html: string): { ok?: string; error?: string } {
  const root = parse(html);
  const err = clean(root.querySelector(".flash-err")?.text);
  const ok = clean(root.querySelector(".flash-ok")?.text);
  return { ...(ok ? { ok } : {}), ...(err ? { error: err } : {}) };
}

export interface SetBaseballLineupInput {
  /** Gwinnett's own FODS team uuid: the page read before the save must show it, or nothing is posted. */
  ownTeamId: string;
  /** The day to set (YYYY-MM-DD); the page's "today" when left out. */
  date?: string;
  /** The wanted slots. Players not listed keep theirs. */
  lineup: WantedSlot[];
  /** The ruleset's starters, so a slot is never filled past the smaller of the page's count and the CBA's. */
  ruleset?: { roster: { starters: ReadonlyArray<{ slot: string; count: number }> } };
  /**
   * When the wanted lineup cannot be saved on the page as read (audit D-20: a player in an approved lineup has locked
   * since it was planned), the lineup to save instead, on that same read; it is checked exactly as the wanted one, and
   * undefined means nothing is posted.
   */
  instead?: (page: BaseballLineupPage, problems: string[]) => { lineup: WantedSlot[]; note: string } | undefined;
}

export interface BaseballLineupMove {
  playerId: string;
  name: string;
  from: string;
  to: string;
}

export type SetBaseballLineupResult =
  | { outcome: "confirmed"; posted: boolean; url: string; moves: BaseballLineupMove[]; verifiedAt: Date; page: BaseballLineupPage; instead?: { note: string; problems: string[] } }
  | { outcome: "failed"; posted: boolean; postedUnknown?: boolean; url: string; reason: string; detail?: unknown };

/**
 * Save Gwinnett's lineup for one day and confirm it from a re-read of the page. Nothing is posted when the page is not
 * Gwinnett's own, shows another day, or the wanted lineup touches a locked, minors or IL player, a slot FODS does not
 * offer him, or a count past the page's or the ruleset's. A save FODS took but did not apply is a failure, never a
 * success.
 */
export async function setBaseballLineup(rawBrowser: FodsBrowser, input: SetBaseballLineupInput): Promise<SetBaseballLineupResult> {
  const browser = guarded(rawBrowser, ["baseball-lineup"]);
  const url = BASEBALL_LINEUP_SUBMIT_URL;
  if (!input.ownTeamId) return { outcome: "failed", posted: false, url, reason: "no own team uuid given: a lineup is only ever saved on Gwinnett's own page" };
  let before: BaseballLineupPage;
  try {
    const got = await browser.get(baseballLineupUrl({ teamId: input.ownTeamId, date: input.date }));
    if (got.status >= 400) throw new BaseballLineupPageError(`FODS answered ${got.status} for the Lineup page`);
    before = parseBaseballLineupPage(got.html);
  } catch (e) {
    return { outcome: "failed", posted: false, url, reason: (e as Error).message };
  }
  if (before.teamId !== input.ownTeamId.toLowerCase()) return { outcome: "failed", posted: false, url, reason: `the Lineup page shows team ${before.teamId}, not Gwinnett (${input.ownTeamId}); nothing was posted` };
  if (input.date && before.date !== input.date) return { outcome: "failed", posted: false, url, reason: `the page shows ${before.date}, not the wanted ${input.date}` };

  const caps = baseballSlotCaps(before, input.ruleset);
  let lineup = input.lineup;
  let instead: { note: string; problems: string[] } | undefined;
  const problems = baseballLineupProblems(before, lineup, caps);
  if (problems.length) {
    const alt = input.instead?.(before, problems);
    const altProblems = alt ? baseballLineupProblems(before, alt.lineup, caps) : [];
    if (!alt || altProblems.length) return { outcome: "failed", posted: false, url, reason: "the wanted lineup cannot be saved on this page", detail: alt ? { problems, instead: altProblems } : problems };
    lineup = alt.lineup;
    instead = { note: alt.note, problems };
  }

  const byId = new Map(before.rows.map((r) => [r.id, r]));
  const moves: BaseballLineupMove[] = [];
  for (const w of lineup) {
    const r = byId.get(w.playerId)!;
    if (r.slot !== w.slot) moves.push({ playerId: r.id, name: r.name, from: r.slot, to: w.slot });
  }
  if (!moves.length) return { outcome: "confirmed", posted: false, url, moves, verifiedAt: new Date(), page: before, ...(instead ? { instead } : {}) };
  if (!browser.postForm) return { outcome: "failed", posted: false, url, reason: "this browser cannot send FODS's form (no postForm)" };

  let reply;
  try {
    reply = await browser.postForm(url, buildBaseballLineupForm(before, lineup), "urlencoded");
  } catch (e) {
    if (e instanceof ForbiddenWriteError || e instanceof ReadOnlyFodsBrowserError) return { outcome: "failed", posted: false, url, reason: `not sent: ${(e as Error).message}` };
    return { outcome: "failed", posted: true, postedUnknown: true, url, reason: `the save may have reached FODS, but no answer came back: ${(e as Error).message}. Check the Lineup page.` };
  }
  const flash = lineupFlash(reply.html);
  if (reply.status >= 400 || flash.error) return { outcome: "failed", posted: true, url, reason: `FODS refused the lineup: ${flash.error ?? `status ${reply.status}`}` };

  let after: BaseballLineupPage;
  // The cloud browser does not follow the form's redirect (audit R-18), so FODS's flash message shows on this read.
  let said: { ok?: string; error?: string } = {};
  try {
    const got = await browser.get(baseballLineupUrl({ teamId: before.teamId, date: before.date }));
    said = lineupFlash(got.html);
    after = parseBaseballLineupPage(got.html);
  } catch (e) {
    return { outcome: "failed", posted: true, url, reason: `posted, but the re-read failed: ${(e as Error).message}` };
  }
  if (after.teamId !== before.teamId || after.date !== before.date) return { outcome: "failed", posted: true, url, reason: `posted, but the re-read shows ${after.teamId} on ${after.date}` };
  const now = new Map(after.rows.map((r) => [r.id, r.slot]));
  const missing = moves.filter((m) => now.get(m.playerId) !== m.to);
  if (missing.length) return { outcome: "failed", posted: true, url, reason: said.error ? `FODS refused the lineup: ${said.error}` : "posted, but the re-read does not show every wanted slot", detail: missing.map((m) => ({ ...m, shows: now.get(m.playerId) ?? "(gone)" })) };
  return { outcome: "confirmed", posted: true, url, moves, verifiedAt: new Date(), page: after, ...(instead ? { instead } : {}) };
}
