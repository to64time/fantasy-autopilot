/**
 * The confirmation form Yahoo shows before an add, a drop or an add/drop (the page behind
 * `.../addplayer?apid=...` and `.../dropplayer`). Checked against real pages saved Dec 6 2026 (week 13:
 * `fixtures/hypeseason/yahoo/add-w13.html`, `drop-w13.html`): the parser keeps every hidden input as it is and finds
 * the "player to drop" choice by the player link in the same table row. On the real pages each choice is
 * `<input type="checkbox" name="dpid" value="<id>">` inside a `<div>` of its own, next to a "Click to drop this
 * player" button, so the row is the nearest ancestor that holds a player link (up to the `<tr>`), not the nearest
 * block. The submit (`submit_drop_player`) sits after the roster tables; the HTML parser closes the form before it
 * (the page's markup nests the form oddly), so it is read from the page's own text between the form's tag and its
 * `</form>`.
 */
import { HTMLElement, parse } from "node-html-parser";
import type { FormField } from "./roster-form";
import { text } from "./team-page";

export interface DropChoice {
  key: string;
  name: string;
  value: string;
  checked: boolean;
}

export interface TransactionForm {
  action?: string;
  method: string;
  fields: FormField[];
  /** Players the form offers to drop, when it offers any. */
  dropChoices: DropChoice[];
  submit?: FormField;
}

/** The key of the row an input sits in: the nearest ancestor holding a player or team link, at most up to its `<tr>`. */
function choiceKey(input: HTMLElement, form: HTMLElement): string | undefined {
  for (let el = input.parentNode as HTMLElement | null; el && el !== form && el.tagName; el = el.parentNode as HTMLElement | null) {
    const key = rowKey(el);
    if (key) return key;
    if (el.tagName === "TR" || el.tagName === "LI" || el.tagName === "LABEL") return undefined;
  }
  return undefined;
}

/** The first submit input written between the form's own tag and its `</form>` in the page's text (see above). */
function submitInPageText(html: string, form: HTMLElement): FormField | undefined {
  const id = form.getAttribute("id");
  const action = form.getAttribute("action");
  const tags = [...html.matchAll(/<form\b[^>]*>/gi)];
  const open = tags.find((m) => (id && new RegExp(`\\sid=["']?${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\\s>]`, "i").test(m[0])) || (!id && action && m[0].includes(action)));
  if (!open) return undefined;
  const start = open.index! + open[0].length;
  const end = html.indexOf("</form>", start);
  const body = html.slice(start, end < 0 ? undefined : end);
  for (const m of body.matchAll(/<input\b[^>]*>/gi)) {
    const tag = parse(m[0]).querySelector("input");
    if ((tag?.getAttribute("type") ?? "").toLowerCase() !== "submit") continue;
    const name = tag!.getAttribute("name");
    if (name) return { name, value: tag!.getAttribute("value") ?? "" };
  }
  return undefined;
}

function rowKey(row: HTMLElement): string | undefined {
  const pl = row.querySelector('a[href*="/nfl/players/"]');
  const m = pl?.getAttribute("href")?.match(/players\/(\d+)/);
  if (m) return m[1]!;
  const tm = row.querySelector('a[href*="/nfl/teams/"]');
  if (tm) return `DEF:${text(tm)}`;
  return undefined;
}

export function parseTransactionForm(html: string): TransactionForm | undefined {
  const root = parse(html);
  const form =
    root.querySelector('form[action*="addplayer"], form[action*="dropplayer"], form[action*="transaction"]') ??
    root.querySelectorAll("form").find((f) => f.getAttribute("id") !== "roster-edit-form" && !!f.querySelector('input[name*="apid"], input[name*="dpid"], input[name*="crumb"]') && !!f.querySelector('input[type=submit], button[type=submit], button'));
  if (!form) return undefined;
  const fields: FormField[] = [];
  let submit: FormField | undefined;
  const dropChoices: DropChoice[] = [];
  for (const input of form.querySelectorAll("input")) {
    const type = (input.getAttribute("type") ?? "text").toLowerCase();
    const name = input.getAttribute("name");
    if (!name) continue;
    if (type === "submit") {
      submit ??= { name, value: input.getAttribute("value") ?? "" };
      continue;
    }
    if (type === "hidden" || type === "text") {
      fields.push({ name, value: input.getAttribute("value") ?? "" });
      continue;
    }
    if (type === "radio" || type === "checkbox") {
      const key = choiceKey(input, form);
      if (!key) continue;
      dropChoices.push({ key, name, value: input.getAttribute("value") ?? "", checked: input.hasAttribute("checked") });
    }
  }
  if (!submit) {
    const button = form.querySelector('button[type=submit], button');
    if (button?.getAttribute("name")) submit = { name: button.getAttribute("name")!, value: button.getAttribute("value") ?? "" };
  }
  submit ??= submitInPageText(html, form);
  for (const select of form.querySelectorAll("select")) {
    const name = select.getAttribute("name");
    if (!name || !/dpid|drop/i.test(name)) continue;
    for (const o of select.querySelectorAll("option")) {
      const value = o.getAttribute("value") ?? "";
      if (!/^\d+$/.test(value)) continue;
      dropChoices.push({ key: value, name, value, checked: o.hasAttribute("selected") });
    }
  }
  return { action: form.getAttribute("action") ?? undefined, method: (form.getAttribute("method") ?? "post").toLowerCase(), fields, dropChoices, submit };
}

export interface TransactionBodyResult {
  ok: boolean;
  body: URLSearchParams;
  problems: string[];
}

/**
 * The POST body for the confirmation form, choosing `drop` (Yahoo's numeric id) when the form offers players to drop.
 * `dropKey` is the team page's key for the same row: a defense's choice reads "DEF:<name>" off its team link, while its
 * numeric id is the choice's value (audit BUG-015).
 */
export function buildTransactionBody(form: TransactionForm, wanted: { drop?: string; dropKey?: string } = {}): TransactionBodyResult {
  const body = new URLSearchParams();
  const problems: string[] = [];
  for (const f of form.fields) body.append(f.name, f.value);
  if (wanted.drop !== undefined) {
    const choice = form.dropChoices.find((c) => c.key === wanted.drop) ?? form.dropChoices.find((c) => c.value === wanted.drop || (wanted.dropKey !== undefined && c.key === wanted.dropKey));
    if (choice) body.append(choice.name, choice.value);
    else if (form.dropChoices.length) problems.push(`${wanted.drop}: the form does not offer this player to drop (offers ${form.dropChoices.map((c) => c.key).join(", ")})`);
    else if (!form.fields.some((f) => /dpid/i.test(f.name) && f.value === wanted.drop)) problems.push(`${wanted.drop}: the form has no drop choice and no dpid field for this player`);
  } else {
    const preset = form.dropChoices.find((c) => c.checked);
    if (preset) problems.push(`the form pre-selects ${preset.key} to drop, but no drop was wanted`);
    const dpid = form.fields.find((f) => /dpid/i.test(f.name) && f.value);
    if (dpid) problems.push(`the form carries dpid=${dpid.value}, but no drop was wanted`);
  }
  // No submit control found: nothing is posted (audit B-38). Yahoo reads the submit's name to know which button was
  // pressed, so a body without it would most likely be ignored and end as a save the re-read cannot confirm.
  if (form.submit) body.append(form.submit.name, form.submit.value);
  else problems.push("no submit control on the confirmation form");
  return { ok: problems.length === 0, body, problems };
}
