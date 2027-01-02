/**
 * The scouting reports on the other GMs in the worker (Kyle, Dec 27 2026: "Hawks GM scouting reports"; docs/
 * GM-SCOUTING.md): built each night in the league sweep from the reads it already has (the league map and values, the
 * buyer screen, the deadline board, the league talk and the open offers list, the passes) plus the site's whole trade
 * feed in the stored Slack reads and the pitches waiting for Kyle. Saved as the `hawks-scouting` snapshot for the
 * site's GMs pages; the trade agent ranks with it and quotes it in each pitch's push. Owners' words stay in the
 * database: nothing here is written to the repository or sent.
 */
import { type Db, actions, snapshots } from "@fa/db";
import { saveSnapshot } from "@fa/ingest";
import { type DeadlineBoard, type LeagueTalk, type MarketTrade, type OfferRow, SCOUTING_KIND, type Scouting, marketTrades, marketValueOf, nbaNameKey, scoutingReports } from "@fa/planner";
import { and, desc, eq, sql } from "drizzle-orm";
import type { BrainstormSnapshot, BuildContext } from "./hawks-brainstorm";
import { SLACK_MESSAGES_KIND, slackConfig } from "./hawks-slack";
import { leagueMarketTrades } from "./trade-market";
import { type PitchPayload, pitchRoute } from "./pitch-send";

const HAWKS = "hawks";

/**
 * Every trade line of the site's feed in the Slack archive (`slack-messages`, never pruned: back to the first read's
 * 90-day backfill), beside the talk's own. The price rules keep reading the talk's (`leagueMarketTrades`): this wider
 * list is for the scouting only, so no ask changes with it.
 */
export async function archiveMarketTrades(db: Db): Promise<MarketTrade[]> {
  const res = (await db.execute(sql`
    select distinct m->>'at' as at, m->>'text' as text
    from snapshots s, jsonb_array_elements(case when jsonb_typeof(s.payload->'messages') = 'array' then s.payload->'messages' else '[]'::jsonb end) m
    where s.league_id = ${HAWKS} and s.kind = ${SLACK_MESSAGES_KIND} and m->>'text' like '%*Trade*%'`)) as unknown as Array<{ at: string; text: string }> | { rows: Array<{ at: string; text: string }> };
  const rows = Array.isArray(res) ? res : res.rows;
  return marketTrades(rows.filter((r) => r.at && r.text));
}

/** The archive's trades and the talk's, once each (the same feed line read twice is one trade). */
export function allTrades(...lists: ReadonlyArray<readonly MarketTrade[]>): MarketTrade[] {
  const seen = new Map<string, MarketTrade>();
  for (const t of lists.flat()) {
    const old = seen.get(t.line);
    if (!old || Date.parse(t.at) < Date.parse(old.at)) seen.set(t.line, t);
  }
  return [...seen.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Pitches to other owners waiting for Kyle's Approve (not replies, not Ask Memphis). */
export async function pendingPitches(db: Db): Promise<Array<{ teamId: string; at: string; line: string }>> {
  const rows = await db.select({ payload: actions.payload, createdAt: actions.createdAt }).from(actions).where(and(eq(actions.leagueId, HAWKS), eq(actions.type, "trade_propose"), eq(actions.status, "awaiting_approval")));
  return rows
    .map((r) => ({ p: r.payload as Partial<PitchPayload> | null, at: r.createdAt }))
    .filter(({ p }) => p?.channel === "slack-dm" && p.teamId && !(p.reply || p.gm || p.ask || p.replyTo))
    .map(({ p, at }) => ({ teamId: p!.teamId!, at: new Date(at).toISOString(), line: `${(p!.give ?? []).join(" + ") || "nothing"} for ${(p!.get ?? []).join(" + ") || "nothing"}` }));
}

/** Each player's market value (the Brainstorm's `marketValueOf`) and age, by name, across tonight's rosters. */
export function scoutValues(ctx: Pick<BuildContext, "values" | "assets" | "gamesLeft">): (name: string) => { value: number; age?: number } | undefined {
  const out = new Map<string, { value: number; age?: number }>();
  for (const v of ctx.values) {
    const ages = new Map((v.dynasty?.values ?? []).map((d) => [d.id, d.age]));
    for (const a of ctx.assets(v)) {
      if (a.kind !== "player") continue;
      const age = ages.get(a.id);
      out.set(nbaNameKey(a.name), { value: marketValueOf({ gamesLeft: ctx.gamesLeft }, a), ...(typeof age === "number" ? { age } : {}) });
    }
  }
  return (n) => out.get(nbaNameKey(n));
}

/** The newest reports (last night's), for their talks with Kyle to carry over. */
export async function latestScouting(db: Db): Promise<Scouting | undefined> {
  const [row] = await db.select({ payload: snapshots.payload }).from(snapshots).where(and(eq(snapshots.leagueId, HAWKS), eq(snapshots.kind, SCOUTING_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1);
  return row?.payload as Scouting | undefined;
}

/** Tonight's reports from the sweep's reads. */
export async function buildScouting(db: Db, ctx: BuildContext, o: { snap: BrainstormSnapshot; deadline?: Pick<DeadlineBoard, "players">; talk?: LeagueTalk; rows?: readonly OfferRow[]; passes?: Readonly<Record<string, number>> }): Promise<Scouting> {
  const [archive, talkTrades, pending, previous] = await Promise.all([archiveMarketTrades(db), leagueMarketTrades(db), pendingPitches(db), latestScouting(db)]);
  const mine = ctx.values.find((v) => v.teamId === ctx.myTeamId);
  const owners = slackConfig().owners;
  return scoutingReports({
    now: ctx.now,
    myTeamId: ctx.myTeamId,
    map: ctx.map,
    trades: allTrades(archive, talkTrades),
    playerValue: scoutValues(ctx),
    ...(o.snap.buyers ? { buyers: o.snap.buyers } : {}),
    ...(o.talk ? { talk: o.talk } : {}),
    ...(o.rows ? { rows: o.rows } : {}),
    ...(o.passes ? { passes: o.passes } : {}),
    ...(o.deadline ? { deadline: o.deadline } : {}),
    pending,
    hawksPlayers: mine?.players.map((p) => p.name) ?? [],
    untouchable: ctx.rules.untouchable,
    ...(previous?.reports ? { previous } : {}),
    // The trade agent's own test of who a pitch can reach (pitch-send.ts): a DM on record, or one owner named in
    // leagues/hawks/slack.json or on the league's Slack.
    reachable: (teamId) => pitchRoute(teamId, o.talk, owners) !== undefined,
  });
}

export async function saveScouting(db: Db, s: Scouting, date: string, now: Date): Promise<void> {
  await saveSnapshot(db, { leagueId: HAWKS, source: "worker", kind: SCOUTING_KIND, periodKey: date, fetchedAt: now, payload: s });
}
