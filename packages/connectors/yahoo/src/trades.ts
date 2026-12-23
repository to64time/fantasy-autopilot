/**
 * Write part, trades: read the offers pending on my team page, answer one (accept / reject) through
 * its review page, or send a proposal through the propose form, and verify by re-reading the team
 * page. An answer is `confirmed` only when the offer is no longer listed as pending afterwards; a
 * proposal only when the re-read lists a pending offer with the same team and players. Yahoo may
 * still put an accepted trade through a league vote or review period: that is why "confirmed" here
 * means "Yahoo recorded the answer", and the roster change shows up in the next import.
 *
 * The pages behind this are UNVERIFIED until Kyle saves them (docs/YAHOO-CONNECTOR.md). Every step
 * refuses rather than guesses, and a protected player is never offered.
 */
import type { Period } from "@fa/core";
import type { ImportedPlayer } from "@fa/connector-manual";
import type { PlayerIndex } from "@fa/players";
import { defenseTeam } from "@fa/players";
import type { Ruleset } from "@fa/rules";
import type { YahooBrowser } from "./browser";
import { LoginRequiredError, NotPostedError, PageUnavailableError, isSignInPage, isTransientStatus, leavesMoveApproved } from "./browser";
import { rowKeyFor } from "./lineup";
import { fetchTeamPage, fetchTeamPageAfterSave, rosterFromTeamPage } from "./roster";
import { parseTeamPage, type YahooRosterRow } from "./team-page";
import {
  type TradeDecision, buildProposeBody, confirmationStep, decisionControl, parseProposeForm, parseTradeOffers, parseTradeReviewPage,
} from "./trade-page";
import { proposeTradeUrl, resolveUrl, teamPageUrl, type YahooLeagueRef } from "./urls";

export interface TradeReadInput {
  ref: YahooLeagueRef;
  leagueId: string;
  period: Period;
  ruleset: Ruleset;
  index: PlayerIndex;
  /**
   * Called right before the save is sent, outside the save's own error handling: a throw here means nothing was sent
   * (the executor renews its lease and re-checks the move is still approved).
   */
  beforePost?: () => Promise<void>;
  /** The proof read after the save: tries and wait (roster.ts `fetchTeamPageAfterSave`; the tests pass no wait). */
  reread?: { tries?: number; waitMs?: number; sleep?: (ms: number) => Promise<void> };
  /**
   * An earlier send of this same move may have reached Yahoo: the executor marks a trade row right before each send,
   * and a run that never recorded how it ended (the PC slept or was killed between the post and the ledger write)
   * leaves that mark behind. The first read is then judged the way the re-read after a send is, so an answer or a
   * proposal that went through is confirmed from it and never sent twice (audit BUG-043).
   */
  earlierSend?: boolean;
}

/** An offer pending on Yahoo, in canonical ids. */
export interface IncomingOffer {
  /** Yahoo's key for the offer when the page gives one, else a stable key from its contents. */
  id: string;
  otherTeam?: number;
  otherTeamName?: string;
  /** Canonical ids leaving my roster. */
  give: string[];
  /** Canonical ids joining it. */
  get: string[];
  reviewUrl?: string;
  /** Page keys that did not resolve to a canonical id. */
  unresolved: string[];
  names: Record<string, string>;
}

export interface TradeOffersRead {
  url: string;
  fetchedAt: Date;
  offers: IncomingOffer[];
  skipped: string[];
}

/** Page key -> canonical id: my own roster as the import resolved it first, then the index by Yahoo id. */
function canonicalOf(key: string, index: PlayerIndex, mine: readonly ImportedPlayer[]): string | undefined {
  const own = mine.find((p) => p.yahooId === key || p.id === key);
  if (own) return own.id;
  if (key.startsWith("DEF:")) {
    const team = defenseTeam(key.slice(4));
    return team ? `DEF:${team}` : undefined;
  }
  return index.byId("yahoo", key)?.id;
}

function stableId(o: { otherTeam?: number; give: readonly string[]; get: readonly string[] }): string {
  return `t${o.otherTeam ?? "?"}:${[...o.give].sort().join("+")}>${[...o.get].sort().join("+")}`;
}

/** Offers on an already-fetched team page: `rows` are the page's roster rows, `mine` the roster as the import resolved them. */
export function offersFromTeamPage(html: string, input: { ref: YahooLeagueRef; index: PlayerIndex; rows: YahooRosterRow[]; mine: readonly ImportedPlayer[] }): { offers: IncomingOffer[]; skipped: string[] } {
  const page = parseTradeOffers(html, { leagueId: input.ref.leagueId, myTeam: input.ref.team, myKeys: input.rows.map((r) => r.key) });
  const offers: IncomingOffer[] = [];
  for (const o of page.offers) {
    const unresolved: string[] = [];
    const resolve = (keys: string[]) => keys.map((k) => {
      const id = canonicalOf(k, input.index, input.mine);
      if (!id) unresolved.push(k);
      return id;
    }).filter((x): x is string => !!x);
    const give = resolve(o.give);
    const get = resolve(o.get);
    const names: Record<string, string> = {};
    for (const [k, n] of Object.entries(o.names)) {
      const id = canonicalOf(k, input.index, input.mine);
      names[id ?? k] = n;
    }
    for (const k of o.unsided) unresolved.push(`${k} (side unknown)`);
    offers.push({ id: o.key ?? stableId({ otherTeam: o.otherTeam, give, get }), otherTeam: o.otherTeam, otherTeamName: o.otherTeamName, give, get, reviewUrl: o.reviewUrl, unresolved, names });
  }
  return { offers, skipped: page.skipped };
}

/** Read my team page and return the trade offers pending on it. */
export async function readTradeOffers(browser: YahooBrowser, input: TradeReadInput): Promise<TradeOffersRead> {
  const url = teamPageUrl(input.ref, input.ref.team, input.period.week);
  const page = await fetchTeamPage(browser, url);
  const parsed = parseTeamPage(page.html);
  const mine = rosterFromTeamPage({ leagueId: input.leagueId, period: input.period, rows: parsed.rows, ruleset: input.ruleset, index: input.index });
  const { offers, skipped } = offersFromTeamPage(page.html, { ref: input.ref, index: input.index, rows: parsed.rows, mine: mine.players });
  return { url, fetchedAt: page.fetchedAt, offers, skipped };
}

export interface TradeSides {
  /** The other team's number. */
  team: number;
  /** Canonical ids leaving my roster. */
  give: readonly string[];
  /** Canonical ids joining it. */
  get: readonly string[];
}

export interface RespondInput extends TradeReadInput, TradeSides {
  decision: TradeDecision;
  /** Canonical ids that must never leave the roster through the system. */
  protectedPlayerIds?: readonly string[];
}

export type TradeResult =
  | { outcome: "confirmed"; posted: boolean; url: string; verifiedAt: Date; what: "accepted" | "rejected" | "proposed"; rosterChanged: boolean; note?: string }
  | { outcome: "failed"; posted: boolean; url: string; reason: string; detail?: unknown };

function fail(url: string, posted: boolean, reason: string, detail?: unknown): TradeResult {
  return detail === undefined ? { outcome: "failed", posted, url, reason } : { outcome: "failed", posted, url, reason, detail };
}

const sameSet = (a: readonly string[], b: readonly string[]) => {
  if (a.length !== b.length) return false;
  const sb = [...b].sort();
  return [...a].sort().every((x, i) => x === sb[i]);
};

function matchOffer(offers: IncomingOffer[], sides: TradeSides): IncomingOffer | undefined {
  return offers.find((o) => (o.otherTeam === undefined || o.otherTeam === sides.team) && sameSet(o.give, sides.give) && sameSet(o.get, sides.get));
}

/** The trade has gone through on my roster: every player I get is on it and every player I give is gone. */
function tradeOnRoster(sides: TradeSides, onRoster: (id: string) => boolean): boolean {
  return sides.get.length > 0 && sides.get.every(onRoster) && !sides.give.some(onRoster);
}

/** The note of a move Yahoo already showed before any send; "nothing posted" is what the outcome push reads. */
const ALREADY_BY_HAND = "an earlier send of it cut off before its ledger write, or made by hand";
const ALREADY_SENT = "an earlier send of it, whose run ended before its ledger write";

/** Answer an offer pending on my team page. */
export async function respondTrade(browser: YahooBrowser, input: RespondInput): Promise<TradeResult> {
  const url = teamPageUrl(input.ref, input.ref.team, input.period.week);
  if (!input.give.length && !input.get.length) return fail(url, false, "the offer names nobody");
  const protectedGive = input.give.filter((id) => input.protectedPlayerIds?.includes(id));
  if (input.decision === "accept" && protectedGive.length) return fail(url, false, `${protectedGive.join(", ")} is a protected player and is never traded away by the system`);

  let page;
  try {
    page = await fetchTeamPage(browser, url);
  } catch (e) {
    if (leavesMoveApproved(e)) throw e;
    return fail(url, false, (e as Error).message);
  }
  const parsed = parseTeamPage(page.html);
  if (!parsed.rows.length) return fail(url, false, "no roster rows on the page");
  const before = rosterFromTeamPage({ leagueId: input.leagueId, period: input.period, rows: parsed.rows, ruleset: input.ruleset, index: input.index });
  const { offers } = offersFromTeamPage(page.html, { ref: input.ref, index: input.index, rows: parsed.rows, mine: before.players });
  const already = answeredBefore(input, offers, (id) => before.players.some((p) => p.id === id), !before.unresolved.length);
  if (already && "unverified" in already) return fail(url, true, already.unverified);
  if (already) return { outcome: "confirmed", posted: false, url, verifiedAt: page.fetchedAt, ...already };
  for (const id of input.give) if (!before.players.some((p) => p.id === id)) return fail(url, false, `player ${id} is not on the roster Yahoo shows`);
  if (!offers.length) return fail(url, false, "no pending trade offer on the team page (capture it so the parser can be checked)");
  const offer = matchOffer(offers, input);
  if (!offer) return fail(url, false, "no pending offer matches these players and team", { pending: offers.map((o) => ({ team: o.otherTeam, give: o.give, get: o.get, unresolved: o.unresolved })) });
  if (offer.unresolved.length) return fail(url, false, "the offer names players that did not resolve", offer.unresolved);
  if (!offer.reviewUrl) return fail(url, false, "the offer has no review link on the page; answer it on Yahoo (capture the page so the connector can learn the address)");

  const reviewUrl = resolveUrl(url, offer.reviewUrl);
  let review;
  try {
    review = await browser.get(reviewUrl);
  } catch (e) {
    if (leavesMoveApproved(e)) throw e;
    return fail(reviewUrl, false, `could not open the review page: ${(e as Error).message}`);
  }
  if (isSignInPage(review)) throw new LoginRequiredError(reviewUrl);
  if (isTransientStatus(review.status)) throw new PageUnavailableError(`Yahoo returned ${review.status} for ${reviewUrl}`);
  if (review.status >= 400 || !review.html) return fail(reviewUrl, false, `Yahoo returned ${review.status} for the review page`);
  const form = parseTradeReviewPage(review.html, { leagueId: input.ref.leagueId, myTeam: input.ref.team });
  if (!form) return fail(reviewUrl, false, "no trade form with accept / reject buttons on the review page (capture it so the parser can be checked)");
  if (form.method !== "post") return fail(reviewUrl, false, `the review page's form method is ${form.method}, not post; nothing sent`);
  const expectedKeys = [...input.give.map((id) => keyFor(id, parsed.rows, before.players)), ...input.get.map((id) => keyForOther(id, form.players, input.index) ?? id)];
  const missing = expectedKeys.filter((k) => !form.players.includes(k));
  if (!form.players.length) return fail(reviewUrl, false, "the review page names no players; refusing to answer an offer that cannot be checked");
  if (missing.length) return fail(reviewUrl, false, "the review page does not name every player of the offer", { missing, named: form.players });
  const extra = form.players.filter((k) => !expectedKeys.includes(k));
  if (extra.length) return fail(reviewUrl, false, "the review page names players that are not part of the offer in the ledger", { extra });
  const control = decisionControl(form, input.decision);
  if (!control) return fail(reviewUrl, false, `cannot find exactly one ${input.decision} button on the review page`, { buttons: form.submits.map((s) => s.label || s.name) });

  const body = new URLSearchParams();
  for (const f of form.fields) body.append(f.name, f.value);
  if (control.name) body.append(control.name, control.value);
  const postUrl = resolveUrl(reviewUrl, form.action);
  await input.beforePost?.();
  try {
    const resp = await browser.post(postUrl, body);
    if (resp.status >= 400) return fail(postUrl, true, `Yahoo answered ${resp.status} to the ${input.decision}`);
  } catch (e) {
    if (e instanceof NotPostedError) throw e;
    return fail(postUrl, true, `${input.decision} request failed: ${(e as Error).message}`);
  }

  let check;
  try {
    check = await fetchTeamPageAfterSave(browser, url, input.reread);
  } catch (e) {
    return fail(url, true, `posted, but the re-read failed: ${(e as Error).message}`);
  }
  const afterRows = parseTeamPage(check.html).rows;
  // A re-read that is not a whole roster proves nothing: a 200 error or maintenance page, or one read before the tables
  // render, sides no offer (so none could match) and would read as "answered".
  if (!afterRows.length) return fail(url, true, "posted, but the re-read shows no roster rows; check the trade on Yahoo");
  const afterRoster = rosterFromTeamPage({ leagueId: input.leagueId, period: input.period, rows: afterRows, ruleset: input.ruleset, index: input.index });
  const onRoster = (id: string) => afterRoster.players.some((p) => p.id === id);
  // My side after the post: a reject leaves every player I would give; an accept leaves them (until Yahoo processes the
  // trade) or shows every player I get. Anything else is a partial or foreign roster.
  const sideIntact = input.give.every(onRoster) || (input.decision === "accept" && input.get.length > 0 && input.get.every(onRoster));
  if (!sideIntact) return fail(url, true, "posted, but the re-read roster shows neither side of the trade whole; check the trade on Yahoo", { give: input.give.filter((id) => !onRoster(id)) });
  const after = offersFromTeamPage(check.html, { ref: input.ref, index: input.index, rows: afterRows, mine: afterRoster.players });
  // Still pending = the same offer is listed with a review link, as it was before the post (the post was refused
  // without one). After an accept, a matching block with no review link is the answered trade: Yahoo lists an accepted
  // trade under league review / approval with the same players until it processes. A rejected trade is never
  // reviewed, so after a reject any matching block means the reject did not take.
  const still = matchOffer(after.offers, input);
  if (still?.reviewUrl) return fail(url, true, "the offer is still pending after the post", { pending: after.offers.length });
  if (still && input.decision === "reject") return fail(url, true, "the offer is still listed after the reject", { pending: after.offers.length });
  const rosterChanged = input.get.length > 0 && input.get.every(onRoster);
  const what = input.decision === "accept" ? "accepted" : "rejected";
  return still
    ? { outcome: "confirmed", posted: true, url, verifiedAt: check.fetchedAt, what, rosterChanged, note: `the trade is still listed without a review link (${what}, awaiting Yahoo's league review or processing); the roster change shows in the next import` }
    : { outcome: "confirmed", posted: true, url, verifiedAt: check.fetchedAt, what, rosterChanged };
}

/**
 * An answer Yahoo already shows before any send (audit BUG-043), judged from the first read of the team page:
 * - an accept whose trade is on my roster (every player I get on it, every one I give gone, every row resolved): it
 *   went through, whoever answered;
 * - after an earlier send of this answer (`earlierSend`), the read is judged as the re-read after that send would have
 *   been: no matching offer pending with a review link, and my side of the trade whole, is the answer recorded; an
 *   accept still listed without a review link waits for Yahoo's league review. An offer still pending with a review
 *   link means the earlier send never took, and the answer is sent now.
 * Undefined when the read shows nothing of the sort: the answer is then sent as usual.
 */
function answeredBefore(
  input: RespondInput,
  offers: IncomingOffer[],
  onRoster: (id: string) => boolean,
  resolved: boolean,
): { what: "accepted" | "rejected"; rosterChanged: boolean; note: string } | { unverified: string } | undefined {
  const what = input.decision === "accept" ? "accepted" : "rejected";
  const listed = matchOffer(offers, input);
  if (listed?.reviewUrl) return undefined;
  // A read with unresolved rows cannot show a player gone (audit BUG-051), so it never shows the trade through.
  if (input.decision === "accept" && resolved && tradeOnRoster(input, onRoster)) {
    return { what, rosterChanged: true, note: `the roster already shows the trade before any send (${ALREADY_BY_HAND}); nothing posted` };
  }
  if (!input.earlierSend) return undefined;
  const sideIntact = (input.give.length > 0 && input.give.every(onRoster)) || (input.decision === "accept" && input.get.length > 0 && input.get.every(onRoster));
  if (!sideIntact) return undefined;
  if (listed && input.decision === "reject") return undefined;
  if (listed) return { what, rosterChanged: false, note: `listed without a review link before any send (${ALREADY_SENT}): accepted, awaiting Yahoo's league review or processing; nothing posted` };
  // Gone, roster unchanged: a reject's end is the same either way, but an accept is proven only by the roster (audit
  // BUG-088: a send that never left, then the offer withdrawn or expired, was confirmed as "accepted").
  if (input.decision === "accept") {
    return { unverified: `an earlier send of this accept may have reached Yahoo, but the offer is gone and the roster does not show the trade: it was withdrawn, expired or is in the league's review. Nothing was sent again; check the trade on Yahoo` };
  }
  return { what, rosterChanged: false, note: `no longer pending on Yahoo before any send (${ALREADY_SENT}); nothing posted` };
}

export interface ProposeInput extends TradeReadInput, TradeSides {
  note?: string;
  protectedPlayerIds?: readonly string[];
}

/** Send a proposal through the propose form; confirmed only when the re-read lists it as pending. */
export async function proposeTrade(browser: YahooBrowser, input: ProposeInput): Promise<TradeResult> {
  const url = teamPageUrl(input.ref, input.ref.team, input.period.week);
  if (!input.give.length || !input.get.length) return fail(url, false, "a proposal needs at least one player on each side");
  if (input.team === input.ref.team) return fail(url, false, "cannot propose a trade to my own team");
  const protectedGive = input.give.filter((id) => input.protectedPlayerIds?.includes(id));
  if (protectedGive.length) return fail(url, false, `${protectedGive.join(", ")} is a protected player and is never offered by the system`);

  let page;
  try {
    page = await fetchTeamPage(browser, url);
  } catch (e) {
    if (leavesMoveApproved(e)) throw e;
    return fail(url, false, (e as Error).message);
  }
  const parsed = parseTeamPage(page.html);
  if (!parsed.rows.length) return fail(url, false, "no roster rows on the page");
  const before = rosterFromTeamPage({ leagueId: input.leagueId, period: input.period, rows: parsed.rows, ruleset: input.ruleset, index: input.index });
  if (before.unresolved.length) return fail(url, false, "roster rows did not resolve", before.unresolved);
  // Already on Yahoo before any send (audit BUG-043): the trade on my roster went through, whoever proposed it; an
  // identical offer pending after an earlier send of this proposal is that send (without one, it may be the same trade
  // offered to me, which is not a proposal of mine).
  const confirmedBefore = (note: string, rosterChanged = false): TradeResult => ({ outcome: "confirmed", posted: false, url, verifiedAt: page.fetchedAt, what: "proposed", rosterChanged, note });
  const onRoster = (id: string) => before.players.some((p) => p.id === id);
  if (tradeOnRoster(input, onRoster)) return confirmedBefore(`the roster already shows the trade before any send (${ALREADY_BY_HAND}); nothing posted`, true);
  for (const id of input.give) if (!onRoster(id)) return fail(url, false, `player ${id} is not on the roster Yahoo shows`);
  for (const id of input.get) if (onRoster(id)) return fail(url, false, `player ${id} is already on my roster`);
  const pendingBefore = offersFromTeamPage(page.html, { ref: input.ref, index: input.index, rows: parsed.rows, mine: before.players }).offers;
  if (matchOffer(pendingBefore, input)) {
    if (input.earlierSend) return confirmedBefore(`listed as pending before any send (${ALREADY_SENT}); nothing posted`);
    return fail(url, false, "an identical offer is already pending on Yahoo (proposed by hand, or the same trade offered to you): nothing was sent; check it on Yahoo");
  }
  // An earlier send that may have left, with no proof either way (audit BUG-089): the other manager may already have
  // answered it, so sending again could put the same proposal to him twice on one approval. Nothing is sent.
  if (input.earlierSend) {
    return fail(url, true, "an earlier send of this proposal may have reached Yahoo and been answered since (it is not pending and the roster is unchanged): nothing was sent again; check your sent proposals on Yahoo");
  }

  const formUrl = proposeTradeUrl(input.ref, input.team);
  let proposePage;
  try {
    proposePage = await browser.get(formUrl);
  } catch (e) {
    if (leavesMoveApproved(e)) throw e;
    return fail(formUrl, false, `could not open the propose page: ${(e as Error).message}`);
  }
  if (isSignInPage(proposePage)) throw new LoginRequiredError(formUrl);
  if (isTransientStatus(proposePage.status)) throw new PageUnavailableError(`Yahoo returned ${proposePage.status} for ${formUrl}`);
  if (proposePage.status >= 400 || !proposePage.html) return fail(formUrl, false, `Yahoo returned ${proposePage.status} for the propose page`);
  const form = parseProposeForm(proposePage.html);
  if (!form) return fail(formUrl, false, "no propose form on the page (capture it so the parser can be checked)");
  if (form.method !== "post") return fail(formUrl, false, `the propose form's method is ${form.method}, not post; nothing sent`);
  const giveKeys = input.give.map((id) => keyFor(id, parsed.rows, before.players));
  const getKeys = input.get.map((id) => keyForOther(id, form.choices.map((c) => c.key), input.index));
  const unknownGet = getKeys.filter((k) => k === undefined);
  if (unknownGet.length) return fail(formUrl, false, "a wanted player has no Yahoo id in the index", { get: input.get });
  const built = buildProposeBody(form, { players: [...giveKeys, ...(getKeys as string[])], note: input.note });
  if (!built.ok) return fail(formUrl, false, "could not build the proposal", built.problems);

  const postUrl = resolveUrl(formUrl, form.action);
  await input.beforePost?.();
  let resp;
  try {
    resp = await browser.post(postUrl, built.body);
    if (resp.status >= 400) return fail(postUrl, true, `Yahoo answered ${resp.status} to the proposal`);
  } catch (e) {
    // Only the first post: once the proposal has gone out, a later step that never left still counts as posted.
    if (e instanceof NotPostedError) throw e;
    return fail(postUrl, true, `proposal request failed: ${(e as Error).message}`);
  }
  // A "review and send" step: one more post, only when the response is a trade form with no player choices left.
  const step = resp.html ? confirmationStep(resp.html) : undefined;
  if (step) {
    const stepUrl = resolveUrl(postUrl, step.action);
    // Never posted as a form it is not (the proposal itself has gone out: posted, unconfirmed).
    if (step.method !== "post") return fail(stepUrl, true, `the confirmation step's form method is ${step.method}, not post; the step was not sent`);
    try {
      const r2 = await browser.post(stepUrl, step.body);
      if (r2.status >= 400) return fail(stepUrl, true, `Yahoo answered ${r2.status} to the confirmation step`);
    } catch (e) {
      return fail(stepUrl, true, `confirmation step failed: ${(e as Error).message}`);
    }
  }

  let check;
  try {
    check = await fetchTeamPageAfterSave(browser, url, input.reread);
  } catch (e) {
    return fail(url, true, `posted, but the re-read failed: ${(e as Error).message}`);
  }
  const afterRows = parseTeamPage(check.html).rows;
  const afterRoster = rosterFromTeamPage({ leagueId: input.leagueId, period: input.period, rows: afterRows, ruleset: input.ruleset, index: input.index });
  const after = offersFromTeamPage(check.html, { ref: input.ref, index: input.index, rows: afterRows, mine: afterRoster.players });
  if (!matchOffer(after.offers, input)) return fail(url, true, "the re-read does not list the proposal as pending", { pending: after.offers.map((o) => ({ team: o.otherTeam, give: o.give, get: o.get })) });
  return { outcome: "confirmed", posted: true, url, verifiedAt: check.fetchedAt, what: "proposed", rosterChanged: false };
}

/** The page key of a player on my roster, as the import resolved him. */
function keyFor(id: string, rows: YahooRosterRow[], mine: readonly ImportedPlayer[]): string {
  const p = mine.find((x) => x.id === id);
  return p ? rowKeyFor(p, rows) : id;
}

/** The page key of a player on the other roster, as the propose form lists him. */
function keyForOther(id: string, offered: string[], index: PlayerIndex): string | undefined {
  if (id.startsWith("DEF:")) return offered.find((k) => k.startsWith("DEF:") && defenseTeam(k.slice(4)) === id.slice(4));
  return index.get(id)?.yahooId;
}
