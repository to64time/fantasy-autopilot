/**
 * The Hawks' League tab (Kyle, Oct 27 2026): the nightly `hawks-league` snapshot shaped for the page (the map, the
 * trade ideas, the deadlines), and the two buttons on an idea. A thumbs-up is Operations' draft: a by-hand
 * `trade_propose` row (`alerted`: Done / Skip on the to-do) carrying the WordPress post for Kyle to edit and post
 * himself (his "2A": the system never posts or makes a cap move); a thumbs-down is a declined note, so the idea never
 * comes back. Nothing is sent anywhere from here.
 */
import { SITE_ACTOR } from "@fa/core";
import { type Db, type FirstStep, type LeagueSettings, actions, appendTradeNote, recordIntent } from "@fa/db";
import type { HawksCalendar, UpcomingDeadline } from "@fa/planner/nba-calendar";
import { daysUntil } from "@fa/planner/nba-calendar";
import { type LeagueIdea, type LeagueTeamView, draftTradePost } from "@fa/planner/nba-league";
import type { IdeaTalk } from "@fa/planner/nba-league-talk";
import { matchesNote } from "@fa/planner/trade-notes";
import { and, eq, inArray } from "drizzle-orm";
import type { DynastyPayload } from "./hawks-trade";
import { siteDay, siteStamp } from "./site-time";
import { alreadyDraftedText, finishDraft, liveDraft, redraftAfter, redraftNote } from "./drafts";

export interface HawksLeagueSnapshot {
  date: string;
  generatedAt: string;
  myTeamId: string;
  model: string;
  dynastyModel?: string;
  currentSeason?: number;
  window?: { seasons: number; decay: number };
  standings?: Array<{ teamId: string; name: string; rank: number; wins: number; losses: number; ties: number; pointsFor: number }>;
  standingsError?: string;
  map: LeagueTeamView[];
  /** Each with the team's Slack talk when it bears on it (a team shopping a player we would get comes first). */
  ideas: Array<LeagueIdea & { talk?: IdeaTalk }>;
  values: Record<string, { teamId: string; teamName: string; date: string; model: string; ros: Array<{ id: string; name: string; gamesRemaining: number; perGame: number; pPlay: number; ros: number; horizonGames: number; horizon: number; note: string }>; players: Array<{ id: string; name: string; positions: string[]; status: "active" | "reserve" | "ir" | "minors" }>; unmatched: string[]; dynasty?: DynastyPayload; picks?: Array<{ year: number; round: 1 | 2; from: string; fromTeamId: string }> }>;
  /**
   * My Fantrax picks against FODS's My Team page, when FODS has been read. `carried`: FODS's picks are those of the read
   * at `fodsReadAt`, carried because a newer read listed none; `fodsListedNone`: FODS listed no picks, so nothing was
   * compared and `note` says so.
   */
  picksCheck?: { fodsReadAt: string; agree: boolean; onlyFantrax: string[]; onlyFods: string[]; carried?: true; fodsListedNone?: true; note?: string };
  failures: Array<{ teamId: string; name: string; error: string }>;
  salaries: { mine?: string; rosters?: string };
  calendar: HawksCalendar;
  /** The contracts board's sell list the ideas led with (Fantrax ids). */
  sell?: string[];
  contractsNote?: string;
  /** How the free-agent lists went last night. */
  freeAgentsNote?: string;
  /** The league talk the ideas were ranked with, or why there was none. */
  talkNote?: string;
  /** How the trade brainstorm went last night (Kyle, Oct 31 2026; the Brainstorm page). */
  brainstormNote?: string;
  /** Re-sign or walk as last night's ideas counted it (build C, Dec 3 2026): every player's deal end by Fantrax id, and the note. */
  resign?: { through: Record<string, string>; note: string };
}

export const IDEA_TIMELINES = ["contender", "middle", "rebuilder"] as const;
export const LEAGUE_SHAPES = ["1-for-1", "2-for-1", "1-for-2", "2-for-2"] as const;

export interface LeagueFilters {
  team?: string;
  timeline?: (typeof IDEA_TIMELINES)[number];
  shape?: (typeof LEAGUE_SHAPES)[number];
  /** One of my players (a Fantrax id), or "sell": ideas selling a player the contracts board marks to sell. */
  give?: string;
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function parseLeagueFilters(q: Record<string, string | string[] | undefined>): LeagueFilters {
  const f: LeagueFilters = {};
  const team = one(q.fteam);
  if (team && /^[a-z0-9]{16}$/.test(team)) f.team = team;
  const tl = one(q.ftimeline);
  if ((IDEA_TIMELINES as readonly string[]).includes(tl ?? "")) f.timeline = tl as LeagueFilters["timeline"];
  const shape = one(q.fshape);
  if ((LEAGUE_SHAPES as readonly string[]).includes(shape ?? "")) f.shape = shape as LeagueFilters["shape"];
  const give = one(q.fgive);
  if (give && /^[A-Za-z0-9]{2,16}$/.test(give)) f.give = give;
  return f;
}

export function leagueFilterQuery(f: LeagueFilters): string {
  return [f.team ? `fteam=${f.team}` : "", f.timeline ? `ftimeline=${f.timeline}` : "", f.shape ? `fshape=${encodeURIComponent(f.shape)}` : "", f.give ? `fgive=${f.give}` : ""].filter(Boolean).join("&");
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");

/** True when a ledger payload is this idea (same team, same players each way). */
export function sameLeagueTrade(payload: unknown, t: { teamId: string; give: readonly string[]; get: readonly string[] }): boolean {
  const p = (payload ?? {}) as { teamId?: string; give?: string[]; get?: string[] };
  return p.teamId === t.teamId && sameSet(p.give ?? [], t.give) && sameSet(p.get ?? [], t.get);
}

/** The ideas still to show: not liked (a trade row exists) and not declined (a note matches), then the filters. */
export function openLeagueIdeas<T extends LeagueIdea>(ideas: readonly T[], tradeRows: ReadonlyArray<{ payload: unknown }>, declined: LeagueSettings["declinedTrades"], f: LeagueFilters, nameOf: (id: string) => string | undefined): T[] {
  return ideas.filter((i) => {
    if (tradeRows.some((r) => sameLeagueTrade(r.payload, i))) return false;
    if ((declined ?? []).some((n) => n.team === undefined && matchesNote(n, { team: 0, give: i.give, get: i.get }, nameOf))) return false;
    if (f.team && i.teamId !== f.team) return false;
    if (f.timeline && i.timeline !== f.timeline) return false;
    if (f.shape && i.shape !== f.shape) return false;
    if (f.give === "sell" ? !i.sells?.length : f.give && !i.give.includes(f.give)) return false;
    return true;
  });
}

/**
 * The ideas League talk weighs beside each post (audit BUG-231): every open idea with the team the page is filtered to,
 * not the page's other filters (a post then said "No open idea with them clears the bar" when one only failed the
 * timeline filter), plus the ideas already liked (a trade row exists), so a post can say "reply drafted". Declined
 * ideas stay out. The ideas' own order (best first) is kept.
 */
export function talkIdeas<T extends LeagueIdea>(ideas: readonly T[], tradeRows: ReadonlyArray<{ payload: unknown }>, declined: LeagueSettings["declinedTrades"], team: string | undefined, nameOf: (id: string) => string | undefined): T[] {
  const open = new Set(openLeagueIdeas(ideas, tradeRows, declined, team ? { team } : {}, nameOf));
  return ideas.filter((i) => open.has(i) || ((!team || i.teamId === team) && tradeRows.some((r) => sameLeagueTrade(r.payload, i))));
}

/**
 * The picks check in words, for the Cap page and the League map: the same, different (each side's extras), or, when
 * FODS listed none, the worker's note rather than a "differ" with nothing on either side; and when FODS's picks were
 * carried from an earlier read, which read (Pacific time).
 */
export function picksCheckLine(pc: NonNullable<HawksLeagueSnapshot["picksCheck"]>): { tone: "notes" | "warn"; text: string } {
  const from = pc.carried ? ` FODS's picks are from its read of ${siteStamp(pc.fodsReadAt)}.` : "";
  if (pc.fodsListedNone) return { tone: "warn", text: `${pc.note ?? "FODS's My Team listed no picks, so they were not compared with Fantrax's."}${from}` };
  if (pc.agree) return { tone: "notes", text: `Fantrax lists the same picks as FODS (checked in the nightly league map).${from}` };
  return { tone: "warn", text: `Fantrax and FODS differ on your picks: only on Fantrax ${pc.onlyFantrax.join(", ") || "none"}; only on FODS ${pc.onlyFods.join(", ") || "none"}. FODS is the league's record for the Stepien status; check both sites.${from}` };
}

/** The calendar's dated deadlines from today on, soonest first, each with its days left. */
export function deadlinesFrom(cal: HawksCalendar | undefined, today: string): UpcomingDeadline[] {
  return (cal?.dates ?? []).map((d) => ({ ...d, daysLeft: daysUntil(today, d.date) })).filter((d) => d.daysLeft >= 0);
}

export interface LeagueMoveResult {
  ok: boolean;
  text: string;
  actionId?: string;
}

const list = (xs: readonly string[]) => xs.join(" + ");

/** The Hawks' open trade rows (any status but cancelled and expired), for hiding liked ideas and listing drafts. */
export async function hawksTradeRows(db: Db, leagueId: string) {
  return db
    .select({ id: actions.id, status: actions.status, payload: actions.payload, explanation: actions.explanation, createdAt: actions.createdAt })
    .from(actions)
    .where(and(eq(actions.leagueId, leagueId), eq(actions.type, "trade_propose"), inArray(actions.status, ["proposed", "awaiting_approval", "alerted", "submitted", "reported_done", "confirmed"])));
}

/**
 * 👍: Operations drafts the WordPress post and puts "post it" on Kyle's to-do (a by-hand `trade_propose` row, Done /
 * Skip). The same idea twice is one row while the first is open or made, the same day or a later night.
 */
export async function likeLeagueIdea(db: Db, input: { leagueId: string; idea: LeagueIdea; myName: string; season: number; date: string }): Promise<LeagueMoveResult> {
  const { idea } = input;
  const summary = `Post on WordPress: ${input.myName} give ${list(idea.giveNames)} to ${idea.teamName} for ${list(idea.getNames)}`;
  const draft = draftTradePost(idea, input.myName);
  const payload = { teamId: idea.teamId, give: [...idea.give], get: [...idea.get] };
  // The same idea liked on an earlier night, still open or made: that row answers, no second draft (audit BUG-151).
  const live = await liveDraft(db, input.leagueId, "trade_propose", payload, input.date);
  // The row and its step to the to-do are one transaction; a row found still `proposed` takes the step now (B-31).
  const step: FirstStep = { to: "alerted", actor: SITE_ACTOR, note: "Operations drafted the WordPress post; Kyle posts it and makes the trade on Fantrax himself" };
  const drafted = `${summary}: the draft is on your to-do and on this page. Edit it, post it on WordPress, make the trade on Fantrax, then tap Done.`;
  if (live) {
    const f = await finishDraft(db, live, step);
    return { ok: true, text: f.placed ? drafted : alreadyDraftedText(f.status, live), actionId: live.id };
  }
  const recorded = await recordIntent(db, {
    leagueId: input.leagueId,
    period: { season: input.season, date: input.date },
    type: "trade_propose",
    payload,
    actor: SITE_ACTOR,
    reopenTerminal: redraftAfter,
    firstStep: step,
    note: "liked on the League tab",
    explanation: { summary, draft, trade: { mePerGame: idea.mePerGame, themPerGame: idea.themPerGame, timeline: idea.timeline, salary: idea.salary } },
  });
  if (!recorded.placed) return { ok: true, text: alreadyDraftedText(recorded.action.status), actionId: recorded.action.id };
  return { ok: true, text: `${drafted}${await redraftNote(db, recorded)}`, actionId: recorded.action.id };
}

/** 👎: a declined note (no team number: matched by the players' names), so the idea never comes back. Dated by Kyle's Pacific day, not UTC's (audit BUG-041). */
export async function dislikeLeagueIdea(db: Db, input: { leagueId: string; idea: LeagueIdea; now?: Date }): Promise<LeagueMoveResult> {
  const now = input.now ?? new Date();
  const names = new Map([...input.idea.give.map((id, i) => [id, input.idea.giveNames[i]!] as const), ...input.idea.get.map((id, i) => [id, input.idea.getNames[i]!] as const)]);
  // Read and appended under the settings lock: two quick taps keep both notes (audit BUG-146).
  const { created } = await appendTradeNote(
    db,
    input.leagueId,
    "declinedTrades",
    { give: [...input.idea.giveNames], get: [...input.idea.getNames], date: siteDay(now), note: `declined on the League tab (${input.idea.teamName})` },
    (notes) => notes.some((n) => n.team === undefined && matchesNote(n, { team: 0, give: input.idea.give, get: input.idea.get }, (id) => names.get(id))),
    SITE_ACTOR,
    now,
  );
  if (!created) return { ok: true, text: "Already declined." };
  return { ok: true, text: `Declined: ${list(input.idea.giveNames)} for ${list(input.idea.getNames)} with ${input.idea.teamName} will not be suggested again.` };
}
