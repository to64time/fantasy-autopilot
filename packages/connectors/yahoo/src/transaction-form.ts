/**
 * The confirmation form Yahoo shows before an add, a drop or an add/drop (the page behind
 * `.../addplayer?apid=...` and `.../dropplayer`). UNVERIFIED against a saved real page; the parser
 * keeps every hidden input as it is and finds the "player to drop" choice by the player link in the
 * same row (a radio, checkbox or select), so it does not depend on how Yahoo names the controls.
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
      const row = input.closest("tr, li, label, div");
      const key = row ? rowKey(row) : undefined;
      if (!key) continue;
      dropChoices.push({ key, name, value: input.getAttribute("value") ?? "", checked: input.hasAttribute("checked") });
    }
  }
  if (!submit) {
    const button = form.querySelector('button[type=submit], button');
    if (button?.getAttribute("name")) submit = { name: button.getAttribute("name")!, value: button.getAttribute("value") ?? "" };
  }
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
  if (form.submit) body.append(form.submit.name, form.submit.value);
  return { ok: problems.length === 0, body, problems };
}
