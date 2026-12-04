/**
 * The open offers list on the Hawks' Trades page (build E; Kyle, Dec 3 2026: "E: open offers list", "Button + 7 days
 * quiet", "Top of Trades page"): the talk's offers both ways and its conversations, from the latest `hawks-league-talk`
 * snapshot, with Kyle's Done and Dead (`leagues.settings.offerCloses`), made into rows by `@fa/planner` `offerRows`. Done,
 * Dead and Reopen find the row again in the latest talk (the form is never trusted for the offer). Nothing is sent.
 */
import { SITE_ACTOR } from "@fa/core";
import { type Db, type LeagueSettings, leagues, recordOfferClose } from "@fa/db";
import { type OfferClose, type OfferRow, type OfferThread, type SentOffer, offerRows } from "@fa/planner/nba-open-offers";
import type { TradeOffer } from "@fa/planner/nba-trade-offers";
import { eq } from "drizzle-orm";

export type TalkOffers = { offers: TradeOffer[]; sent: SentOffer[]; offerThreads: OfferThread[] };

/** Kyle's Done and Dead for a league. */
export async function offerClosesOf(database: Db, leagueId: string): Promise<OfferClose[]> {
  const [row] = await database.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId));
  return ((row?.settings ?? {}) as LeagueSettings).offerCloses ?? [];
}

/** The rows, open first: every conversation of the latest talk with its status, whose move it is and its conflicts. */
export function rowsOf(talk: Partial<TalkOffers> | undefined, closes: readonly OfferClose[], now: Date): OfferRow[] {
  return offerRows({ threads: talk?.offerThreads ?? [], offers: talk?.offers ?? [], sent: talk?.sent ?? [], closes, now });
}

export const CLOSE_LABEL: Record<"done" | "dead" | "open", string> = { done: "Done", dead: "Dead", open: "Reopened" };

/**
 * Done, Dead or Reopen on a row (the conversation's key from the form, found again in the latest talk's conversations):
 * Done and Dead hold while its newest offer is the one there now; Reopen clears them.
 */
export async function closeOfferRow(database: Db, input: { leagueId: string; key: string; how: string; threads: readonly OfferThread[]; now?: Date }): Promise<{ ok: boolean; text: string }> {
  const how = input.how;
  if (how !== "done" && how !== "dead" && how !== "open") return { ok: false, text: "That button did not say Done, Dead or Reopen." };
  const t = input.threads.find((x) => x.key === input.key);
  if (!t) return { ok: false, text: "That conversation is no longer in League talk (it keeps the last 30 days); nothing changed." };
  const newest = t.offers[t.offers.length - 1]!;
  const r = await recordOfferClose(database, input.leagueId, { key: t.key, offerId: newest.id, teamId: t.teamId, teamName: t.teamName, how }, SITE_ACTOR, input.now ?? new Date());
  if (!r.changed) return { ok: true, text: `${t.teamName}: already ${how === "open" ? "open" : CLOSE_LABEL[how].toLowerCase()}.` };
  return { ok: true, text: how === "open" ? `${t.teamName}: open again.` : `${t.teamName}: marked ${CLOSE_LABEL[how]}. It moves to the closed list until a newer offer comes in that conversation.` };
}
