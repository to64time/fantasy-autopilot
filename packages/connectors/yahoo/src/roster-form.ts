/**
 * The roster edit form on a Yahoo team page (`#roster-edit-form`, posting to .../editroster).
 *
 * What is known from ATMFL's README (verified on live pages in Sept 2026): changing a slot <select>
 * does not save by itself; the whole form must be POSTed with `jsubmit=Save Changes`, then the team
 * page re-fetched to verify. The field names are whatever the form carries: this parser keeps every
 * hidden input and finds each row's slot <select> by the player link in the same row, so it does
 * not depend on how Yahoo names the controls. Option values are matched by value first, then by
 * label, against our ruleset's slot names (QB, RB, WR, TE, W/T, W/R, K, DEF, BN, IR).
 *
 * UNVERIFIED against a saved real page: see docs/YAHOO-CONNECTOR.md for how to record one.
 */
import { HTMLElement, parse } from "node-html-parser";
import { text } from "./team-page";

export interface FormField {
  name: string;
  value: string;
}

export interface SlotControl {
  /** "30977" for a player, "DEF:Eagles" for a defense. */
  key: string;
  name: string;
  /** The option currently selected (Yahoo's current slot for this row). */
  current: string;
  options: Array<{ value: string; label: string }>;
}

export interface RosterForm {
  action?: string;
  method: string;
  /** Hidden and text inputs, in document order, with their current values. */
  fields: FormField[];
  controls: SlotControl[];
  /** The submit control's name and value when the form has one ("jsubmit" / "Save Changes"). */
  submit: FormField;
}

export const SAVE_CHANGES: FormField = { name: "jsubmit", value: "Save Changes" };

function rowKey(row: HTMLElement): string | undefined {
  const pl = row.querySelector('a[href*="/nfl/players/"]');
  const m = pl?.getAttribute("href")?.match(/players\/(\d+)/);
  if (m) return m[1]!;
  const tm = row.querySelector('a[href*="/nfl/teams/"]');
  if (tm) return `DEF:${text(tm)}`;
  return undefined;
}

export function parseRosterForm(html: string): RosterForm | undefined {
  const root = parse(html);
  const form = root.querySelector("#roster-edit-form") ?? root.querySelector('form[action*="editroster"]');
  if (!form) return undefined;
  const fields: FormField[] = [];
  let submit: FormField = SAVE_CHANGES;
  for (const input of form.querySelectorAll("input")) {
    const type = (input.getAttribute("type") ?? "text").toLowerCase();
    const name = input.getAttribute("name");
    if (!name) continue;
    if (type === "submit") {
      if (name === SAVE_CHANGES.name) submit = { name, value: input.getAttribute("value") ?? SAVE_CHANGES.value };
      continue;
    }
    if (type === "hidden" || type === "text") fields.push({ name, value: input.getAttribute("value") ?? "" });
  }
  const controls: SlotControl[] = [];
  for (const select of form.querySelectorAll("select")) {
    const name = select.getAttribute("name");
    if (!name) continue;
    const row = select.closest("tr");
    const key = row ? rowKey(row) : undefined;
    if (!key) continue;
    const options = select.querySelectorAll("option").map((o) => ({ value: o.getAttribute("value") ?? text(o), label: text(o) }));
    const selected = select.querySelector("option[selected]");
    const current = selected ? (selected.getAttribute("value") ?? text(selected)) : (options[0]?.value ?? "");
    controls.push({ key, name, current, options });
  }
  return { action: form.getAttribute("action") ?? undefined, method: (form.getAttribute("method") ?? "post").toLowerCase(), fields, controls, submit };
}

/** The slot a control shows, normalized to our ruleset's name. */
export function controlSlot(c: SlotControl): string {
  const opt = c.options.find((o) => o.value === c.current);
  return normalizeSlot(opt?.label ?? c.current);
}

export function normalizeSlot(label: string): string {
  const s = label.trim().toUpperCase();
  if (s === "IR+" || s === "IL") return "IR";
  if (s === "FLEX") return "W/R/T";
  return s;
}

export interface LineupBodyResult {
  ok: boolean;
  body: URLSearchParams;
  /** Rows that already sit in the wanted slot. */
  unchanged: string[];
  /** Rows the post will move: key -> slot. */
  moves: Array<{ key: string; from: string; to: string }>;
  problems: string[];
}

/**
 * Build the POST body that sets every listed row to its wanted slot, leaving other rows as they are.
 * Refuses (ok=false, nothing to post) when a wanted row has no control (locked or not on the roster)
 * or its control has no option for the wanted slot.
 */
export function buildLineupBody(form: RosterForm, wanted: ReadonlyMap<string, string>): LineupBodyResult {
  const body = new URLSearchParams();
  const problems: string[] = [];
  const unchanged: string[] = [];
  const moves: LineupBodyResult["moves"] = [];
  for (const f of form.fields) body.append(f.name, f.value);
  const seen = new Set<string>();
  for (const c of form.controls) {
    seen.add(c.key);
    const want = wanted.get(c.key);
    const current = controlSlot(c);
    if (want === undefined || normalizeSlot(want) === current) {
      body.append(c.name, c.current);
      if (want !== undefined) unchanged.push(c.key);
      continue;
    }
    const target = normalizeSlot(want);
    const opt = c.options.find((o) => normalizeSlot(o.value) === target) ?? c.options.find((o) => normalizeSlot(o.label) === target);
    if (!opt) {
      problems.push(`${c.key}: no option for slot ${want} (has ${c.options.map((o) => o.label).join(", ")})`);
      body.append(c.name, c.current);
      continue;
    }
    body.append(c.name, opt.value);
    moves.push({ key: c.key, from: current, to: target });
  }
  for (const key of wanted.keys()) if (!seen.has(key)) problems.push(`${key}: no slot control on the page (locked, or not on this roster)`);
  body.append(form.submit.name, form.submit.value);
  return { ok: problems.length === 0, body, unchanged, moves, problems };
}
