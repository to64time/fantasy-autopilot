/**
 * Parsers for Yahoo's trade pages: the pending offers shown on a team page, the review page of an
 * incoming offer (accept / reject), and the propose-trade form.
 *
 * ALL UNVERIFIED against a saved real page (docs/YAHOO-CONNECTOR.md → "What is still needed" says
 * which three pages to capture). The parsers do not depend on how Yahoo names things: a player is
 * recognised by its /nfl/players/<id> or /nfl/teams/ link, which side of an offer he is on comes
 * from the caller's own roster (keys on my roster are given, the rest are received), the other team
 * from a /f1/<league>/<n> link, and the decision from the submit control's own label. Anything that
 * cannot be read is reported, never guessed.
 */
import { HTMLElement, parse } from "node-html-parser";
import type { FormField } from "./roster-form";
import { text } from "./team-page";

/** Player keys as the team page uses them: "30977" or "DEF:Eagles". */
export function playerKeysIn(el: HTMLElement): string[] {
  const keys: string[] = [];
  for (const a of el.querySelectorAll('a[href*="/nfl/players/"], a[href*="/nfl/teams/"]')) {
    const href = a.getAttribute("href") ?? "";
    const m = href.match(/players\/(\d+)/);
    const key = m ? m[1]! : /\/nfl\/teams\//.test(href) ? `DEF:${text(a)}` : undefined;
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

function playerNamesIn(el: HTMLElement): Map<string, string> {
  const names = new Map<string, string>();
  for (const a of el.querySelectorAll('a[href*="/nfl/players/"], a[href*="/nfl/teams/"]')) {
    const href = a.getAttribute("href") ?? "";
    const m = href.match(/players\/(\d+)/);
    const key = m ? m[1]! : /\/nfl\/teams\//.test(href) ? `DEF:${text(a)}` : undefined;
    if (key && !names.has(key)) names.set(key, text(a));
  }
  return names;
}

const TRADE_LINK_RE = /trade|transaction_key|tid=/i;

function isAncestor(a: HTMLElement, b: HTMLElement): boolean {
  let el: HTMLElement | null = b.parentNode;
  while (el) {
    if (el === a) return true;
    el = el.parentNode;
  }
  return false;
}

/** A team link on the page: `/f1/<league>/<n>` with nothing trade-like after the team number. */
function teamLinksIn(el: HTMLElement, leagueId: string): Array<{ team: number; name: string }> {
  const out: Array<{ team: number; name: string }> = [];
  const re = new RegExp(`/f1/${leagueId}/(\\d+)(?:[/?#]|$)`);
  for (const a of el.querySelectorAll('a[href*="/f1/"]')) {
    const href = a.getAttribute("href") ?? "";
    const m = href.match(re);
    if (!m || TRADE_LINK_RE.test(href.slice(m.index! + m[0].length)) || /trade/i.test(href)) continue;
    const team = Number(m[1]);
    if (!out.some((t) => t.team === team)) out.push({ team, name: text(a) });
  }
  return out;
}

export interface TradeOfferOnPage {
  /** What the review link identifies the offer by (its `transaction_key` / `tid` query), when it has one. */
  key?: string;
  /** The link that opens the offer's review page, when the page carries one. */
  reviewUrl?: string;
  otherTeam?: number;
  otherTeamName?: string;
  /** Page keys of the players on my roster named in the offer. */
  give: string[];
  /** Page keys of the players not on my roster named in the offer. */
  get: string[];
  names: Record<string, string>;
  /** Players named in the offer whose side could not be told (no roster given). */
  unsided: string[];
  /** The block's text, for the report. */
  text: string;
}

export interface TradeOffersPage {
  offers: TradeOfferOnPage[];
  /** Blocks that looked like trade offers but named no player. */
  skipped: string[];
}

function offerKeyOf(href: string | undefined): string | undefined {
  if (!href) return undefined;
  const m = href.match(/[?&](?:transaction_key|tkey|trade_id|tid)=([^&#]+)/i);
  return m ? decodeURIComponent(m[1]!) : undefined;
}

function isNavLink(a: HTMLElement): boolean {
  return !!a.closest("nav, header, #nav, .nav, .Nav, [role=navigation], [class*=nav i], [id*=nav i], [class*=menu i], [id*=menu i]");
}

/**
 * Pending trade offers on a page (the team page, or a trades page). Two ways to find them, both
 * used: every trade-like link (review / respond / evaluate) outside the navigation anchors one offer,
 * scoped to the nearest row or list item that also names players; and every row or item inside a
 * block whose id, class or heading says "trade" or "pending" and that names players. The same
 * element found both ways is one offer.
 */
export function parseTradeOffers(html: string, opts: { leagueId: string; myTeam: number; myKeys?: Iterable<string> }): TradeOffersPage {
  const root = parse(html);
  const mine = new Set(opts.myKeys ?? []);
  const page: TradeOffersPage = { offers: [], skipped: [] };
  const scopes = new Set<HTMLElement>();

  const anchors = root.querySelectorAll("a[href]").filter((a) => {
    const href = a.getAttribute("href") ?? "";
    if (!TRADE_LINK_RE.test(href) || /proposetrade/i.test(href) || isNavLink(a)) return false;
    return /review|respond|evaluate|view|trade|accept|reject|decline/i.test(`${text(a)} ${a.getAttribute("title") ?? ""} ${href}`);
  });
  // Climb from the link to the nearest element naming players; an element holding the roster tables is the page, not an offer.
  const scopeOf = (a: HTMLElement): HTMLElement | undefined => {
    let el: HTMLElement | null = a.parentNode;
    while (el && el !== root) {
      if (el.querySelector("table[id^=statTable], #roster-edit-form, form[action*=editroster]")) return undefined;
      if (playerKeysIn(el).length) return el;
      el = el.parentNode;
    }
    return undefined;
  };
  for (const a of anchors) {
    const scope = scopeOf(a);
    if (scope) scopes.add(scope);
  }
  {
    const blocks = [...root.querySelectorAll("[id*=trade i], [class*=trade i], [id*=pending i], [class*=pending i]")].filter((b) => !b.querySelector("table[id^=statTable], #roster-edit-form") && !isNavLink(b));
    for (const h of root.querySelectorAll("h1, h2, h3, h4, caption, th, legend")) {
      if (!/trade/i.test(text(h))) continue;
      const b = h.closest("section, div, table, ul, ol") ?? h.parentNode;
      if (b instanceof HTMLElement) blocks.push(b);
    }
    for (const b of blocks) {
      const units = b.querySelectorAll("li, tr, .offer, [class*=offer i]").filter((u) => playerKeysIn(u).length && !u.querySelector("li, tr"));
      if (units.length) for (const u of units) scopes.add(u);
      else if (playerKeysIn(b).length) scopes.add(b);
      else page.skipped.push(text(b).slice(0, 200));
    }
  }
  // Keep only the innermost scopes: a block that contains another offer scope is the list, not an offer.
  const list = [...scopes].filter((s) => ![...scopes].some((o) => o !== s && isAncestor(s, o)));
  for (const scope of list) {
    const keys = playerKeysIn(scope);
    const names = playerNamesIn(scope);
    const link = scope.querySelectorAll("a[href]").find((a) => anchors.includes(a));
    const href = link?.getAttribute("href") ?? undefined;
    const others = teamLinksIn(scope, opts.leagueId).filter((t) => t.team !== opts.myTeam);
    const offer: TradeOfferOnPage = {
      key: offerKeyOf(href),
      reviewUrl: href,
      otherTeam: others[0]?.team,
      otherTeamName: others[0]?.name || undefined,
      give: mine.size ? keys.filter((k) => mine.has(k)) : [],
      get: mine.size ? keys.filter((k) => !mine.has(k)) : [],
      names: Object.fromEntries(names),
      unsided: mine.size ? [] : keys,
      text: text(scope).slice(0, 300),
    };
    page.offers.push(offer);
  }
  return page;
}

export interface SubmitControl {
  name: string;
  value: string;
  /** What Kyle would read on the button. */
  label: string;
}

export interface TradeReviewPage {
  action?: string;
  method: string;
  fields: FormField[];
  submits: SubmitControl[];
  /** Every player the page names inside the form (or, with no form, on the page). */
  players: string[];
  names: Record<string, string>;
  otherTeams: Array<{ team: number; name: string }>;
}

function submitsIn(form: HTMLElement): SubmitControl[] {
  const out: SubmitControl[] = [];
  for (const el of form.querySelectorAll('input[type=submit], button')) {
    const type = (el.getAttribute("type") ?? (el.rawTagName === "button" ? "submit" : "")).toLowerCase();
    if (type !== "submit") continue;
    const name = el.getAttribute("name") ?? "";
    const value = el.getAttribute("value") ?? "";
    const label = el.rawTagName === "button" ? text(el) || value : value;
    out.push({ name, value, label });
  }
  return out;
}

function hiddenFields(form: HTMLElement): FormField[] {
  const fields: FormField[] = [];
  for (const input of form.querySelectorAll("input")) {
    const type = (input.getAttribute("type") ?? "text").toLowerCase();
    const name = input.getAttribute("name");
    if (!name || (type !== "hidden" && type !== "text")) continue;
    fields.push({ name, value: input.getAttribute("value") ?? "" });
  }
  return fields;
}

/** The page where an incoming offer is accepted or rejected: its form, its buttons, the players it names. */
export function parseTradeReviewPage(html: string, opts: { leagueId: string; myTeam: number }): TradeReviewPage | undefined {
  const root = parse(html);
  const forms = root.querySelectorAll("form").filter((f) => f.getAttribute("id") !== "roster-edit-form");
  const form =
    forms.find((f) => /trade/i.test(f.getAttribute("action") ?? "") && submitsIn(f).length) ??
    forms.find((f) => submitsIn(f).some((s) => /accept|reject|decline/i.test(`${s.label} ${s.name} ${s.value}`)));
  if (!form) return undefined;
  const scope = playerKeysIn(form).length ? form : root;
  return {
    action: form.getAttribute("action") ?? undefined,
    method: (form.getAttribute("method") ?? "post").toLowerCase(),
    fields: hiddenFields(form),
    submits: submitsIn(form),
    players: playerKeysIn(scope),
    names: Object.fromEntries(playerNamesIn(scope)),
    otherTeams: teamLinksIn(scope, opts.leagueId).filter((t) => t.team !== opts.myTeam),
  };
}

export type TradeDecision = "accept" | "reject";

/** The one submit control that carries the decision; undefined when none or several match. */
export function decisionControl(page: Pick<TradeReviewPage, "submits">, decision: TradeDecision): SubmitControl | undefined {
  const re = decision === "accept" ? /accept/i : /reject|decline/i;
  const matches = page.submits.filter((s) => re.test(`${s.label} ${s.name} ${s.value}`));
  return matches.length === 1 ? matches[0] : undefined;
}

export interface PlayerChoice {
  key: string;
  name: string;
  /** The control's name and value, posted as they are when the player is chosen. */
  control: FormField;
  checked: boolean;
}

export interface ProposeForm {
  action?: string;
  method: string;
  fields: FormField[];
  /** Every player the form offers, as a checkbox or radio next to his link. */
  choices: PlayerChoice[];
  /** The note textarea's name, when the form has one. */
  noteField?: string;
  submits: SubmitControl[];
}

/** The propose-trade form: hidden fields kept, one choice per player found by the link next to each box. */
export function parseProposeForm(html: string): ProposeForm | undefined {
  const root = parse(html);
  const forms = root.querySelectorAll("form").filter((f) => f.getAttribute("id") !== "roster-edit-form");
  const form =
    forms.find((f) => /trade/i.test(f.getAttribute("action") ?? "")) ??
    forms.find((f) => f.querySelectorAll("input[type=checkbox], input[type=radio]").some((i) => !!i.closest("tr, li, label, div")?.querySelector('a[href*="/nfl/players/"], a[href*="/nfl/teams/"]')));
  if (!form) return undefined;
  const choices: PlayerChoice[] = [];
  for (const input of form.querySelectorAll("input[type=checkbox], input[type=radio]")) {
    const name = input.getAttribute("name");
    if (!name) continue;
    const row = input.closest("tr, li, label, div");
    const keys = row ? playerKeysIn(row) : [];
    if (keys.length !== 1) continue;
    const key = keys[0]!;
    choices.push({ key, name: playerNamesIn(row!).get(key) ?? key, control: { name, value: input.getAttribute("value") ?? "on" }, checked: input.hasAttribute("checked") });
  }
  const note = form.querySelector("textarea")?.getAttribute("name") ?? undefined;
  return { action: form.getAttribute("action") ?? undefined, method: (form.getAttribute("method") ?? "post").toLowerCase(), fields: hiddenFields(form), choices, noteField: note, submits: submitsIn(form) };
}

export interface ProposeBodyResult {
  ok: boolean;
  body: URLSearchParams;
  problems: string[];
}

/** The POST body for a proposal: hidden fields, exactly the wanted players ticked, the note, the send button. */
export function buildProposeBody(form: ProposeForm, wanted: { players: readonly string[]; note?: string }): ProposeBodyResult {
  const body = new URLSearchParams();
  const problems: string[] = [];
  for (const f of form.fields) body.append(f.name, f.value);
  for (const key of wanted.players) {
    const c = form.choices.find((x) => x.key === key);
    if (!c) problems.push(`${key}: the form does not offer this player (offers ${form.choices.map((x) => x.key).join(", ") || "nobody"})`);
    else body.append(c.control.name, c.control.value);
  }
  for (const c of form.choices) if (c.checked && !wanted.players.includes(c.key)) problems.push(`the form pre-selects ${c.name}, who is not part of the offer`);
  if (wanted.note) {
    if (form.noteField) body.append(form.noteField, wanted.note);
    else problems.push("the form has no note field; send the offer without a note or capture the page");
  }
  const send = form.submits.filter((s) => /send|propose|submit|continue|review|offer/i.test(`${s.label} ${s.name} ${s.value}`) && !/cancel|back/i.test(s.label));
  if (send.length === 1) {
    if (send[0]!.name) body.append(send[0]!.name, send[0]!.value);
  } else if (form.submits.length === 1) {
    if (form.submits[0]!.name) body.append(form.submits[0]!.name, form.submits[0]!.value);
  } else problems.push(`cannot tell which button sends the offer (${form.submits.map((s) => s.label || s.name).join(", ") || "no submit control"})`);
  return { ok: problems.length === 0, body, problems };
}

/**
 * A second confirmation step after the first post ("Review and send"): a trade form with no player
 * choices and one button that sends. Returns its action and body, or undefined when the response is
 * not such a page.
 */
export function confirmationStep(html: string): { action?: string; method: string; body: URLSearchParams } | undefined {
  const form = parseProposeForm(html);
  if (!form || form.choices.length) return undefined;
  const send = form.submits.filter((s) => /send|confirm|propose|submit/i.test(`${s.label} ${s.name} ${s.value}`) && !/cancel|back|edit/i.test(s.label));
  if (send.length !== 1) return undefined;
  const body = new URLSearchParams();
  for (const f of form.fields) body.append(f.name, f.value);
  if (send[0]!.name) body.append(send[0]!.name, send[0]!.value);
  return { action: form.action, method: form.method, body };
}
