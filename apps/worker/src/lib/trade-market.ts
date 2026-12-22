/**
 * What the asks learn from (Kyle, Dec 8 2026: "the trades you keep asking for are way to much"; "lets first see why you
 * are doing that and learn from it"; his card "Apply all five fixes"), read each night for the brainstorm, the counter
 * replies and the deadline board:
 *
 * - the league's real trades, every `*Trade*` line of the site's feed (#woj-bombs) in the stored Slack reads
 *   (`hawks-league-talk` snapshots), once each: what a first actually buys here (`firstsLine` in `@fa/planner`);
 * - the passes: an owner's "pass" after one of Kyle's offers or a conversation closed as dead (the open offers list),
 *   and every pitch or counter reply Kyle himself turned down (a `trade_propose` row he cancelled).
 */
import { isKyleActor } from "@fa/core";
import { type Db, actionEvents, actions } from "@fa/db";
import { type MarketTrade, type OfferRow, countPasses, hawksSide, marketTrades, offerPasses } from "@fa/planner";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

const HAWKS = "hawks";

/** Every trade line the site's feed posted, from the stored Slack reads (the database picks the lines out). */
export async function leagueMarketTrades(db: Db): Promise<MarketTrade[]> {
  const res = (await db.execute(sql`
    select distinct p->>'at' as at, p->>'text' as text
    from snapshots s, jsonb_array_elements(case when jsonb_typeof(s.payload->'posts') = 'array' then s.payload->'posts' else '[]'::jsonb end) p
    where s.league_id = 'hawks' and s.kind = 'hawks-league-talk' and p->>'text' like '%*Trade*%'`)) as unknown as Array<{ at: string; text: string }> | { rows: Array<{ at: string; text: string }> };
  const rows = Array.isArray(res) ? res : res.rows;
  return marketTrades(rows.filter((r) => r.at && r.text));
}

/** The player a pitch was about: ours for a sell or a deadline target (the first we send), theirs for a buy or absorb. */
export function pitchFocus(p: { ideaKey?: string; give?: readonly string[]; get?: readonly string[] }): string | undefined {
  const kind = p.ideaKey?.split(/[:|]/)[0];
  return kind === "buy" || kind === "absorb" ? p.get?.[0] : p.give?.[0];
}

/** Kyle's own Rejects of a pitch or a counter reply: each a pass on that team and player. */
export async function rejectedPitches(db: Db): Promise<Array<{ teamId: string; player: string }>> {
  const rows = await db.select({ id: actions.id, payload: actions.payload }).from(actions).where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "trade_propose"), eq(actions.status, "cancelled")));
  if (!rows.length) return [];
  const events = await db.select({ actionId: actionEvents.actionId, actor: actionEvents.actor, to: actionEvents.toStatus }).from(actionEvents).where(inArray(actionEvents.actionId, rows.map((r) => r.id))).orderBy(desc(actionEvents.at));
  const out: Array<{ teamId: string; player: string }> = [];
  for (const r of rows) {
    const ending = events.find((e) => e.actionId === r.id && e.to === "cancelled");
    if (!isKyleActor(ending?.actor)) continue;
    const p = r.payload as { teamId?: string; ideaKey?: string; give?: string[]; get?: string[]; reply?: string };
    const player = pitchFocus(p);
    if (p.teamId && player && p.reply !== "decline") out.push({ teamId: p.teamId, player });
  }
  return out;
}

/** Passes per team and player: the open offers list's and Kyle's Rejects. */
export async function tradePasses(db: Db, rows: readonly OfferRow[]): Promise<Record<string, number>> {
  const fromRows = offerPasses(rows.map((r) => ({ thread: r.thread, by: r.by, status: r.status, players: r.offer ? hawksSide(r.offer).filter((x) => !x.id.includes("|")).map((x) => x.name) : [] })));
  return countPasses([...fromRows, ...(await rejectedPitches(db))]);
}
