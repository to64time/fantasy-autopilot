/**
 * Write part, transactions: add a free agent, drop a player, add+drop, or claim a player on
 * waivers, and verify by re-reading the team page. `confirmed` only when the re-read shows the
 * added player on the roster and the dropped one gone; a waiver claim is `confirmed` as a claim
 * only when a pending-claims block names the player and that block is trusted (the claim itself resolves when Yahoo runs
 * waivers; the next roster import shows the outcome). An approved add or add_drop whose player
 * the list shows on waivers is filed as that claim when the caller says so (`claimIfOnWaivers`: a
 * rest-of-season pickup, as the waiver alert says); a move for
 * this week only is refused instead. The planner cannot see waiver status, only this page can. A
 * claim already pending for the player is never filed again. A post Yahoo
 * accepted but the re-read does not show is a failure with the difference, never a success.
 * A move the first read already shows done (an earlier save of it whose ledger write was cut off,
 * or Kyle's own) is confirmed from that read with nothing posted (audit BUG-043).
 *
 * The pages behind this are checked on real pages (the available-players list, the add and drop
 * confirmation forms: `test/real-page.test.ts`), except two: a later page of the list, and the
 * pending-claims block, which is why a claim is not read `confirmed` unless `trustPendingClaims` is
 * set (`verified.ts`, audit R-07). Every step refuses rather than guesses.
 */
import type { Period } from "@fa/core";
import type { PlayerIndex } from "@fa/players";
import { defenseTeam } from "@fa/players";
import { type Ruleset, rosterCapacity } from "@fa/rules";
import type { YahooBrowser } from "./browser";
import { LoginRequiredError, NotPostedError, PageUnavailableError, isSignInPage, isTransientStatus, leavesMoveApproved } from "./browser";
import { rowKeyFor } from "./lineup";
import { parsePendingClaims, parsePlayersPage, type YahooPlayerListRow } from "./players-page";
import { fetchTeamPage, fetchTeamPageAfterSave, rosterFromTeamPage } from "./roster";
import { parseTeamPage, type YahooRosterRow } from "./team-page";
import { buildTransactionBody, parseTransactionForm } from "./transaction-form";
import { addPlayerUrl, dropPlayerUrl, playersUrl, resolveUrl, teamPageUrl, type YahooLeagueRef, yahooPostRefusal } from "./urls";
import { NOT_VERIFIED_REASON } from "./verified";

export type TransactionKind = "add" | "drop" | "add_drop" | "waiver_claim";

export interface TransactionInput {
  ref: YahooLeagueRef;
  leagueId: string;
  period: Period;
  ruleset: Ruleset;
  index: PlayerIndex;
  kind: TransactionKind;
  /** Canonical id of the player to add (add, add_drop, waiver_claim). */
  add?: string;
  /** Canonical id of the player to drop (drop, add_drop; optional with waiver_claim). */
  drop?: string;
  /** Canonical ids that must never be dropped (league settings). */
  protectedPlayerIds?: readonly string[];
  /**
   * File an add / add_drop whose player is on waivers as a waiver claim (true: a pickup for the rest of the season).
   * Not set or false: refuse it before posting. A move for this week only (a K/DEF stream) must never become a claim
   * that clears after the week's games and then drops a player who may still play this week.
   */
  claimIfOnWaivers?: boolean;
  /**
   * Claims this system placed lately ({ add, drop } in canonical ids). Dropping a player who is the drop in a claim
   * Yahoo still shows pending would void that claim, so it is refused.
   */
  pendingClaimDrops?: ReadonlyArray<{ add: string; drop: string }>;
  /**
   * Players this system's other moves filed waiver claims for lately (canonical ids). A claim Yahoo shows pending for one
   * of them is that move's, so it never confirms this one; any other pending claim for the player this move adds is taken
   * as this move's own earlier save (audit BUG-043).
   */
  claimedByOtherMoves?: readonly string[];
  /**
   * How many players the latest roster import showed on my team. A drop alone is taken as already made only on a page
   * showing at least one fewer (the whole roster minus him), never on a page cut short (audit, Dec 1 2026).
   */
  expectedRosterSize?: number;
  /**
   * Whether the team page's pending-claims block counts as proof (`parsePendingClaims`). It was never checked on a
   * real page with a claim pending, so the executor passes `REAL_PAGE_VERIFIED.pendingClaims` (false) and a claim is
   * never read `confirmed` from it (audit R-07): a claim that was posted ends "posted, unverified: check Yahoo", and a
   * claim the block seems to show before any post is refused with nothing posted (still never filed twice). Not set
   * counts as false.
   */
  trustPendingClaims?: boolean;
  /**
   * Called right before the save is sent, outside the save's own error handling: a throw here means nothing was sent
   * (the executor renews its lease and re-checks the move is still approved).
   */
  beforePost?: () => Promise<void>;
  /** The proof read after the save: tries and wait (roster.ts `fetchTeamPageAfterSave`; the tests pass no wait). */
  reread?: { tries?: number; waitMs?: number; sleep?: (ms: number) => Promise<void> };
}

/**
 * `confirmed` with `posted: false`: the read before any post already showed the move (an earlier save of it whose ledger
 * write never happened, or Kyle made it himself); nothing was sent (audit BUG-043).
 */
export type TransactionResult =
  | {
      outcome: "confirmed"; posted: boolean; url: string; verifiedAt: Date; added?: string; dropped?: string; claim: boolean;
      /**
       * Confirmed from a claim for the player already pending on Yahoo, nothing posted: which player that claim drops is not
       * on the page, so `dropped` is left empty (audit BUG-190: it may be a claim Kyle filed by hand with another drop).
       */
      alreadyPending?: true;
    }
  | { outcome: "failed"; posted: boolean; url: string; reason: string; detail?: unknown };

/**
 * Yahoo's available-players list: players a page, and how many pages a move reads at most. The search ends when the
 * player is found or the list does (a short page, an empty one, a repeat); the bound only stops a list that never
 * ends. It was 4 pages (100 players), which a breakout WR or RB with a poor Yahoo rank can sit below (audit B-37);
 * 10 pages (250) is deeper than any position's rosterable players, and a K or DEF list ends long before it.
 */
const LIST_PAGE_SIZE = 25;
export const AVAILABLE_LIST_PAGES = 10;
const LIST_PAGES = AVAILABLE_LIST_PAGES;

function fail(url: string, posted: boolean, reason: string, detail?: unknown): TransactionResult {
  return detail === undefined ? { outcome: "failed", posted, url, reason } : { outcome: "failed", posted, url, reason, detail };
}

/** True when a players-page or team-page row is the canonical player (defenses match by team). */
function rowIs(row: { key: string; yahooId?: string }, canonicalId: string, yahooId: string | undefined): boolean {
  if (canonicalId.startsWith("DEF:")) return row.key.startsWith("DEF:") && defenseTeam(row.key.slice(4)) === canonicalId.slice(4);
  // A defense row carries Yahoo's numeric team id too (audit BUG-015): never taken for a player's id.
  return yahooId !== undefined && !row.key.startsWith("DEF:") && row.yahooId === yahooId;
}

export async function addDrop(browser: YahooBrowser, input: TransactionInput): Promise<TransactionResult> {
  const url = teamPageUrl(input.ref, input.ref.team, input.period.week);
  const wantsAdd = input.kind !== "drop";
  const wantsDrop = input.kind === "drop" || input.kind === "add_drop" || (input.kind === "waiver_claim" && !!input.drop);
  if (wantsAdd && !input.add) return fail(url, false, `${input.kind} needs a player to add`);
  if (input.kind === "drop" && !input.drop) return fail(url, false, "drop needs a player to drop");
  if (input.kind === "add_drop" && !input.drop) return fail(url, false, "add_drop needs a player to drop");
  if (input.kind === "drop" && input.add) return fail(url, false, "drop must not name a player to add");
  if (input.kind === "add" && input.drop) return fail(url, false, "add must not name a player to drop; use add_drop");
  if (input.drop && input.protectedPlayerIds?.includes(input.drop)) return fail(url, false, `${input.drop} is a protected player and is never dropped by the system`);
  // Filed and verified as a waiver claim: a waiver_claim row, or an add / add_drop whose player is on waivers (step 2).
  let claim = input.kind === "waiver_claim";

  // 1. The roster as Yahoo shows it now.
  let page;
  try {
    page = await fetchTeamPage(browser, url);
  } catch (e) {
    if (leavesMoveApproved(e)) throw e;
    return fail(url, false, (e as Error).message);
  }
  const parsed = parseTeamPage(page.html);
  if (!parsed.rows.length) return fail(url, false, "no roster rows on the page");
  // The week Yahoo shows must be the move's: its locks are that week's (audit, Nov 24 2026).
  // A page whose week cannot be read is refused too (audit B-36): the guard must not pass when Yahoo's markup changes.
  if (parsed.week === undefined) return fail(url, false, `could not read the week on Yahoo's team page (asked for week ${input.period.week}); nothing posted`);
  if (parsed.week !== input.period.week) return fail(url, false, `Yahoo shows week ${parsed.week}, not week ${input.period.week}; nothing posted`);
  const before = rosterFromTeamPage({ leagueId: input.leagueId, period: input.period, rows: parsed.rows, ruleset: input.ruleset, index: input.index });
  if (before.unresolved.length) return fail(url, false, "roster rows did not resolve", before.unresolved);

  const readAt = page.fetchedAt;
  const pendingOnPage = parsePendingClaims(page.html);

  // The player to add, by the index (a defense matches by team).
  const rec = wantsAdd && !input.add!.startsWith("DEF:") ? input.index.get(input.add!) : undefined;
  if (wantsAdd && !input.add!.startsWith("DEF:") && !rec) return fail(url, false, `player ${input.add} is not in the player index`);
  const addYahooId = rec?.yahooId;
  const addName = rec?.name ?? input.add;
  /**
   * A waiver claim for the player to add, pending on this page: this move's own earlier save (its ledger write cut off) or
   * one Kyle filed by hand, confirmed as a claim with nothing posted (its drop is not on the page, so none is named:
   * audit BUG-190); or another of our moves' claim, never filed again (a second post could leave two claims with
   * different drops). Undefined when no pending claim names him.
   */
  const pendingClaimFor = (addId?: string): TransactionResult | undefined => {
    if (!pendingOnPage.some((k) => rowIs({ key: k, yahooId: k }, input.add!, addYahooId) || (addId !== undefined && k === addId))) return undefined;
    if (input.claimedByOtherMoves?.includes(input.add!)) return fail(url, false, `a waiver claim for ${addName} is already pending on Yahoo (an earlier move); nothing posted`);
    // The block is a guess until a real page with a claim pending is captured: enough to refuse a second post, never
    // enough to call the claim confirmed (audit R-07).
    if (!input.trustPendingClaims) return fail(url, false, `a waiver claim for ${addName} seems to be pending on Yahoo already (read from a block that is ${NOT_VERIFIED_REASON}); nothing posted. Check Yahoo's pending claims`);
    return { outcome: "confirmed", posted: false, url, verifiedAt: readAt, added: input.add, claim: true, alreadyPending: true };
  };

  // 1b. Already done? A save of this move whose ledger write never happened (the PC slept or was stopped between the post
  // and the transition) leaves the row approved; Yahoo's page is the proof it was made, on the same evidence the re-read
  // after a save asks for: the added player on the roster and the dropped one gone, or a pending claim naming the player.
  // Confirmed from this read, nothing posted, instead of a false "not made" (audit BUG-043).
  const onRoster = (id: string) => before.players.some((p) => p.id === id);
  // A drop alone is "done" only on a page that shows the whole roster: a page missing a table or cut short has no row
  // for the player either, and used to confirm a drop that never happened (audit, Dec 1 2026; the re-read after a
  // post already asks for this, BUG-163). With an add, the added player's own row is the proof.
  const wholePage = wantsAdd || input.expectedRosterSize === undefined || before.players.length >= input.expectedRosterSize - 1;
  if (wholePage && (!wantsAdd || onRoster(input.add!)) && (!wantsDrop || !onRoster(input.drop!))) {
    return { outcome: "confirmed", posted: false, url, verifiedAt: readAt, added: wantsAdd ? input.add : undefined, dropped: wantsDrop ? input.drop : undefined, claim: false };
  }
  if (wantsAdd && (input.kind === "waiver_claim" || input.claimIfOnWaivers)) {
    const pending = pendingClaimFor();
    if (pending) return pending;
  }

  let dropRow: YahooRosterRow | undefined;
  if (wantsDrop) {
    const p = before.players.find((x) => x.id === input.drop);
    if (!p) return fail(url, false, `player ${input.drop} is not on the roster Yahoo shows`);
    const key = rowKeyFor(p, parsed.rows);
    dropRow = parsed.rows.find((r) => r.key === key);
    if (!dropRow) return fail(url, false, `no page row for ${p.name}`);
    if (dropRow.locked) return fail(url, false, `${p.name} is locked (game started); Yahoo will not drop him this week`, { key });
    if (!yahooIdOf(dropRow)) return fail(url, false, `${p.name}: the team page shows no Yahoo id for this row, so the drop cannot be named; nothing posted`, { key });
    const committed = input.pendingClaimDrops?.find((c) => c.drop === input.drop);
    if (committed) {
      const claimYahooId = committed.add.startsWith("DEF:") ? undefined : input.index.get(committed.add)?.yahooId;
      if (pendingOnPage.some((k) => rowIs({ key: k, yahooId: k }, committed.add, claimYahooId))) {
        return fail(url, false, `${p.name} is the drop in a waiver claim still pending on Yahoo (for ${committed.add}); dropping him now would void that claim, nothing posted`);
      }
    }
  }

  // 2. The player to add must be listed as available, with the right availability for the kind.
  let addRow: YahooPlayerListRow | undefined;
  if (wantsAdd) {
    // On the roster while the drop is still there (else 1b confirmed the move): he came some other way, not this move.
    if (onRoster(input.add!)) return fail(url, false, `${addName} is already on the roster`);
    const position = input.add!.startsWith("DEF:") ? "DEF" : rec!.position;
    // Yahoo lists 25 available players a page (audit BUG-170): a wanted player further down is looked for on the next
    // pages (`count=25, 50, 75, ...`), one at a time (the browser spaces its loads), until he is found, a page comes back
    // short, a page repeats one already read (the offset ignored), or after LIST_PAGES pages (audit B-37). The second page's markup is
    // UNVERIFIED (never captured; assumed to be the first page's, tested on a synthetic two-page list).
    const seen = new Set<string>();
    let listUrl = playersUrl(input.ref, { status: "A", pos: position, week: input.period.week });
    for (let n = 0; n < LIST_PAGES && !addRow; n++) {
      listUrl = playersUrl(input.ref, { status: "A", pos: position, week: input.period.week, count: n * LIST_PAGE_SIZE });
      let list;
      try {
        list = await browser.get(listUrl);
      } catch (e) {
        if (leavesMoveApproved(e)) throw e;
        return fail(listUrl, false, `could not read the available players: ${(e as Error).message}`);
      }
      // Only a sure sign-in page counts: every signed-in Yahoo page carries login.yahoo.com links in its top bar.
      if (isSignInPage(list)) throw new LoginRequiredError(listUrl);
      if (isTransientStatus(list.status)) throw new PageUnavailableError(`Yahoo returned ${list.status} for ${listUrl}`);
      if (list.status >= 400) return fail(listUrl, false, `Yahoo returned ${list.status} for the available-players page`);
      const players = parsePlayersPage(list.html);
      if (!players.rows.length) {
        if (n === 0) return fail(listUrl, false, "no player rows on the available-players page (capture it so the parser can be checked)");
        break;
      }
      const fresh = players.rows.filter((r) => !seen.has(r.key));
      if (!fresh.length) break;
      for (const r of fresh) seen.add(r.key);
      addRow = fresh.find((r) => rowIs(r, input.add!, addYahooId));
      if (players.rows.length < LIST_PAGE_SIZE) break;
    }
    if (!addRow) return fail(listUrl, false, `${rec?.name ?? input.add} is not listed as available at ${position}`, { listed: seen.size });
    if (addRow.availability === "owned") return fail(listUrl, false, `${addRow.name} is owned by ${addRow.owner ?? "another team"}`);
    if (addRow.availability === "unknown") return fail(listUrl, false, `${addRow.name}: the page does not say whether he is a free agent or on waivers`);
    if (input.kind === "waiver_claim" && addRow.availability !== "W") return fail(listUrl, false, `${addRow.name} is a free agent, not on waivers; record an add instead`);
    if (input.kind !== "waiver_claim" && addRow.availability === "W") {
      if (!input.claimIfOnWaivers) {
        return fail(listUrl, false, `${addRow.name} is on waivers (${addRow.waiverNote}); not filed as a claim: ${input.claimIfOnWaivers === false ? "a move for this week only would clear after the week's games" : "this needs a waiver_claim"}`);
      }
      claim = true;
    }
    if (!wantsDrop && parsed.rows.length >= rosterCapacity(input.ruleset)) return fail(url, false, `the roster is full (${parsed.rows.length}); a drop is needed to add ${addRow.name}`);
  }

  // 3. The confirmation page and its form.
  const addId = addRow?.addId ?? addRow?.yahooId;
  // A claim already pending for this player is never filed again: another of our moves' claim stands (a second post
  // could leave two claims with different drops, and the verification below would pass on the first one's strength);
  // any other is this move's own earlier save, confirmed from the read (audit BUG-043). Checked again here for an add the
  // list only now shows on waivers, by its add id too.
  if (claim) {
    const pending = pendingClaimFor(addId);
    if (pending) return pending;
  }
  if (wantsAdd && !addId) return fail(url, false, `${addRow!.name}: the players page gives no add link or id for this row`);
  const confirmUrl = wantsAdd
    ? addRow!.addUrl && !/#$/.test(addRow!.addUrl)
      ? withDrop(resolveUrl(url, addRow!.addUrl), yahooIdOf(dropRow))
      : addPlayerUrl(input.ref, addId!, yahooIdOf(dropRow))
    : dropPlayerUrl(input.ref, yahooIdOf(dropRow));
  let confirm;
  try {
    confirm = await browser.get(confirmUrl);
  } catch (e) {
    if (leavesMoveApproved(e)) throw e;
    return fail(confirmUrl, false, `could not open the confirmation page: ${(e as Error).message}`);
  }
  if (isSignInPage(confirm)) throw new LoginRequiredError(confirmUrl);
  if (isTransientStatus(confirm.status)) throw new PageUnavailableError(`Yahoo returned ${confirm.status} for ${confirmUrl}`);
  if (confirm.status >= 400 || !confirm.html) return fail(confirmUrl, false, `Yahoo returned ${confirm.status} for the confirmation page`);
  const form = parseTransactionForm(confirm.html);
  if (!form) return fail(confirmUrl, false, "no transaction form on the confirmation page (capture it so the parser can be checked)");
  if (form.method !== "post") return fail(confirmUrl, false, `the confirmation form's method is ${form.method}, not post; nothing posted`);
  const built = buildTransactionBody(form, { drop: yahooIdOf(dropRow), dropKey: dropRow?.key });
  if (!built.ok) return fail(confirmUrl, false, "could not build the confirmation request", built.problems);

  // 4. Post once, then verify from a fresh read; the post's own response is not trusted.
  const postUrl = resolveUrl(confirmUrl, form.action);
  // Only this team's add or drop confirmation (audit S-04): a form naming any other address posts nothing.
  const refused = yahooPostRefusal(input.ref, postUrl, wantsAdd ? ["addplayer"] : ["dropplayer"]);
  if (refused) return fail(postUrl, false, `nothing posted: the confirmation form posts to ${refused}`);
  await input.beforePost?.();
  let resp;
  try {
    resp = await browser.post(postUrl, built.body);
    if (resp.status >= 400) return fail(postUrl, true, `Yahoo answered ${resp.status} to the transaction`);
  } catch (e) {
    if (e instanceof NotPostedError) throw e;
    return fail(postUrl, true, `transaction request failed: ${(e as Error).message}`);
  }
  let check;
  try {
    check = await fetchTeamPageAfterSave(browser, url, input.reread);
  } catch (e) {
    return fail(url, true, `posted, but the re-read failed: ${(e as Error).message}`);
  }
  const after = parseTeamPage(check.html).rows;
  const stillThere = dropRow ? after.some((r) => r.key === dropRow!.key) : false;
  if (claim) {
    // Only the re-read is proof (audit BUG-189): the post's own answer can be the claim page again with an error, naming him.
    const claims = new Set(parsePendingClaims(check.html));
    const named = [...claims].some((k) => rowIs({ key: k, yahooId: k }, input.add!, addYahooId) || k === addId);
    // Posted from the verified add page, but the block that would prove the claim is a guess (audit R-07): never
    // `confirmed` from it. The row fails as any unverified write does, and Kyle checks Yahoo's pending claims.
    if (!input.trustPendingClaims) {
      return fail(url, true, `posted, unverified: the waiver claim for ${addName} was sent, but the block of Yahoo's team page that lists pending claims is ${NOT_VERIFIED_REASON} (it ${named ? "seems to name him" : "does not name him"}). Check Yahoo's pending claims`, { claims: [...claims] });
    }
    if (!named) return fail(url, true, "no pending claim names the player after the post", { claims: [...claims] });
    return { outcome: "confirmed", posted: true, url, verifiedAt: check.fetchedAt, added: input.add, dropped: input.drop, claim: true };
  }
  const nowOn = wantsAdd ? after.some((r) => rowIs(r, input.add!, addYahooId)) : true;
  // "He is gone" is proof only on a whole roster (audit BUG-163): a re-read with no rows, or one missing rows besides the
  // dropped one (a page cut short, an error page that kept the roster table), would confirm a drop Yahoo may have refused.
  const missing = dropRow ? parsed.rows.filter((r) => r.key !== dropRow!.key && !after.some((x) => x.key === r.key)).map((r) => r.key) : [];
  const wholeRoster = after.length > 0 && !missing.length;
  if (!nowOn || stillThere || !wholeRoster) {
    return fail(url, true, "re-read does not show the transaction", { addedShows: nowOn, droppedShows: stillThere, rows: after.length, ...(missing.length ? { missingRows: missing } : {}) });
  }
  return { outcome: "confirmed", posted: true, url, verifiedAt: check.fetchedAt, added: wantsAdd ? input.add : undefined, dropped: wantsDrop ? input.drop : undefined, claim: false };
}

/**
 * The id Yahoo's add/drop pages take for a roster row (`dpid`): the player's id, or a defense's numeric team id. Never a
 * defense's "DEF:<name>" key, which Yahoo would not take (audit BUG-015): undefined when the row has no numeric id.
 */
function yahooIdOf(row: YahooRosterRow | undefined): string | undefined {
  if (!row) return undefined;
  if (row.yahooId) return row.yahooId;
  return row.key.startsWith("DEF:") ? undefined : row.key;
}

function withDrop(addUrl: string, dropId: string | undefined): string {
  if (!dropId) return addUrl;
  const u = new URL(addUrl);
  u.searchParams.set("dpid", dropId);
  return u.toString();
}
