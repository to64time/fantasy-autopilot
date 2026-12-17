/**
 * Which Yahoo writes have met a real page (audit R-07, H-10, H-20). One table, read by the executor before anything
 * is posted: a write kind whose page parsers have only ever seen HTML written by hand is refused with "not verified
 * on a real page", whatever the ladder says, so putting a type on the ladder cannot turn it on by accident. A kind is
 * lifted here, in the same change that adds its capture to `test/real-page.test.ts`.
 *
 * - `set_lineup`: the team page and its roster form (`team-6-w05.html`, `team-6-w13.html`).
 * - `add`, `drop`, `add_drop`, `waiver_claim`: the available-players list and the add and drop confirmation pages
 *   (`players-w06.html`, `add-w13.html`, `drop-w13.html`).
 * - `trade_propose`, `trade_respond`: no capture yet (`trades-w06.html`, `review-w06.html`, `propose-w06.html` are
 *   the three skipped suites), so no trade is sent or answered by the executor.
 * - `pendingClaims`: the block of the team page that lists waiver claims while they wait (`parsePendingClaims`). No
 *   page with a claim pending was ever captured, so it is no proof: a claim is still posted on Approve (its pages are
 *   the add pages above), but it is never read `confirmed` from that block. See `addDrop` → `trustPendingClaims`.
 */
import type { ActionType } from "@fa/core";

export interface RealPageVerified {
  /** Write kinds whose pages pass a real-page suite. A kind missing here is never posted. */
  kinds: ReadonlySet<ActionType>;
  /** Whether the pending-claims block of the team page has been checked on a real page with a claim pending. */
  pendingClaims: boolean;
}

export const REAL_PAGE_VERIFIED: RealPageVerified = {
  kinds: new Set<ActionType>(["set_lineup", "add", "drop", "add_drop", "waiver_claim"]),
  pendingClaims: false,
};

/** The ledger note and exception text for a kind refused by the table. */
export const NOT_VERIFIED_REASON = "not verified on a real page";
