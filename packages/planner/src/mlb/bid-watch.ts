/**
 * The rival bid watch for the Gwinnett Stripers (Kyle, Dec 16 2026: "lets do all of them. take your time and build them
 * correct", item 2 of the coordinator's list: track who else bids in free agency and adjust Gwinnett's bids when a rival
 * moves on one of its targets; docs/BASEBALL-BID-WATCH.md). Pure: FODS's AAA pages as read (the pending bids, and the
 * league's bid history, which lists every team's every bid, the losing ones too), the bid plan
 * (`leagues/baseball/offseason-moves.json`), the morning's market read, the model's values, the 30 rosters and the
 * settings in; what each team is bidding, where each of Gwinnett's targets stands, the race value of keeping a target
 * from a division rival, AAA's clock, and what changed since the last read out. It decides nothing and places nothing:
 * the bids themselves are `planOffseasonMoves`'s (`offseason-moves.ts`), each on Kyle's Approve.
 *
 * What it adds to the plan:
 * - **The market between mornings.** `overlayMarket` lays the newest pending bids and bid history over the morning's
 *   read of each target, so a watch pass sees an outbid the same day and the planner answers it.
 * - **Kyle's stretch against Jacksonville** (his card, Dec 16 2026 7:25 PM PST: "Up to 20% past, vs Jacksonville"): while
 *   a division rival that is competing holds the high bid on a target, the walk-away may rise by the smaller of his share
 *   (`stretch.maxOver`) and the race value of keeping the player from that rival: the PAR he adds to the rival's lineup at
 *   the model's price per PAR, spread over the contract's compete-weighted seasons (the walk-away's own weighting).
 * - **AAA's clock.** The pending page gives each auction's end; set beside each auction's last bid, it reads 48 hours
 *   from the last bid (the CBA) or one fixed close for all (FODS's MLB league in December 2026). A fixed close moves an
 *   "answer" target's opening ahead of it (`closeAt`).
 */
import { z } from "zod";
import { pointsToBeat } from "@fa/rules";
import type { MarketEntry, OffseasonMovesPlan } from "./offseason-moves";
import { nameKey } from "./offseason-moves";
import type { BaseballRosterPage } from "./desk";
import { type RivalDirection, type RivalsConfig, type RostersSnapshot, gainOf, teamEntries, tenderEstimate } from "./rivals";
import { type MlbValue, type MlbValuesFile, bestLineup, bestPar, playerNameKey, valueOf } from "./strength";

export const BASEBALL_BID_WATCH_KIND = "baseball-bid-watch";

/* ------------------------------------------------------------------ settings ------------------------------------------------------------------ */

const settingsSchema = z.object({
  offseasonFrom: z.string().refine((s) => Number.isFinite(Date.parse(s)), "offseasonFrom must be an ISO time"),
  passes: z.object({
    timesPT: z.array(z.string().regex(/^\d{2}:\d{2}$/)),
    endGameHours: z.number().positive(),
    maxPerDay: z.number().int().min(0),
    maxPerMonth: z.number().int().min(0),
    minGapMinutes: z.number().int().min(0),
  }),
  stretch: z.object({ maxOver: z.number().min(0).max(0.5), denyWeight: z.number().min(0).max(1), decided: z.string() }),
  lastCallHours: z.number().positive(),
  push: z.object({ rivalPlayerPar: z.number().min(0) }),
  competeWeights: z.array(z.number().min(0)).length(5),
});

export type BidWatchSettings = z.infer<typeof settingsSchema>;
export type BidWatchConfig = BidWatchSettings & { rivals: RivalsConfig };

/** `leagues/baseball/bid-watch.json` checked, with the rival tracker's settings (division, directions, the line). */
export function parseBidWatchConfig(raw: unknown, rivals: RivalsConfig): BidWatchConfig {
  const r = settingsSchema.safeParse(raw);
  if (!r.success) throw new Error(`leagues/baseball/bid-watch.json: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return { ...r.data, rivals };
}

/** The division rivals Kyle's stretch applies to: competing ones (`rivals.json` directions; today Jacksonville). */
export function stretchRivals(config: Pick<BidWatchConfig, "rivals">): string[] {
  const me = nameKey(config.rivals.myTeam.name);
  return config.rivals.division.teams.filter((t) => nameKey(t) !== me && config.rivals.directions[t]?.direction === "compete");
}

/** The most an offseason bid may reach under the stretch: the plan's walk-away plus Kyle's share, in FODS's $10,000 steps. */
export function stretchCap(walkAwayAav: number, maxOver: number): number {
  return Math.floor((walkAwayAav * (1 + maxOver)) / 10_000) * 10_000;
}

/* ------------------------------------------------------------------ FODS's rows ------------------------------------------------------------------ */

/** One bid from the league's bid history (`parseBaseballBidHistory`). */
export interface LeagueBid {
  playerId: string;
  player: string;
  league: string;
  team: string;
  points: number;
  years: number;
  aav: number;
  at: string;
}

/** One row of the pending bids (`parseBaseballPendingBids`). */
export interface PendingAuction {
  playerId: string;
  name: string;
  league: string;
  highBidder: string;
  points: number;
  years: number;
  aav: number;
  endsAt?: string;
}

/** A read of the two pages. */
export interface BidMarketRead {
  readAt: string;
  pending?: PendingAuction[];
  history?: LeagueBid[];
  /** A page that could not be read (the rest stands). */
  missed: Array<{ page: string; error: string }>;
}

/* ------------------------------------------------------------------ the output ------------------------------------------------------------------ */

export interface Auction {
  playerId: string;
  player: string;
  /** The high bid now: the history's best row this offseason (exact), else the pending page's. */
  high: { team: string; points: number; years: number; aav: number; at?: string };
  endsAt?: string;
  /** Every bid on him this offseason, oldest first. */
  bids: Array<{ team: string; points: number; years: number; aav: number; at: string }>;
  bidders: string[];
  /** Still on the pending page; false: he left it (the auction closed; the signing is read the next morning). */
  pending: boolean;
  valueM?: number;
  /** The high AAV as a share of his 2027 value (the market's reading against the 0.62 the plans assume). */
  share?: number;
  /** Gwinnett's plan role for him. */
  role?: "primary" | "backup";
  /** The high bidder is in Gwinnett's division. */
  division: boolean;
  /** What he adds to the high bidder's lineup (PAR), when the values and its roster are known. */
  gainToHigh?: number;
}

export interface TargetWatch {
  player: string;
  role: "primary" | "backup";
  open: "now" | "answer";
  years: number;
  walkAwayAav: number;
  walkAwayPoints: number;
  state: "no bids" | "yours" | "rival high" | "closed";
  high?: Auction["high"];
  endsAt?: string;
  /** What beating the high bid takes at the plan's length. */
  answer?: { points: number; aav: number; within: "walk-away" | "stretch" | "past" };
  /** Kyle's stretch, while a competing division rival is high. */
  stretch?: { rival: string; aav: number; raceAav: number; capAav: number; gain: number; why: string };
  /** The high bidder's money: its room after its leading bids, and the most it can bid at the plan's length without going over the line. */
  rival?: { team: string; division: boolean; direction: RivalDirection; roomLeft?: number; ceilingPoints?: number; gain?: number };
}

export interface TeamBids {
  team: string;
  division: boolean;
  direction: RivalDirection;
  /** Bids it made this offseason. */
  bids: number;
  /** Auctions it leads now, with what they would add to its 2027 payroll. */
  leads: Array<{ player: string; points: number; years: number; aav: number }>;
  leadingAav: number;
  /** Its 2027 room under the line after its tenders (the rival tracker's estimate), and after its leading bids. */
  room?: number;
  roomLeft?: number;
}

export type Clock = { kind: "rolling"; hours: number; note: string } | { kind: "fixed"; closeAt: string; note: string } | { kind: "unknown"; note: string };

export interface BidWatch {
  builtAt: string;
  readAt: string;
  pass: string;
  season: number;
  offseasonFrom: string;
  auctions: Auction[];
  targets: TargetWatch[];
  teams: TeamBids[];
  clock: Clock;
  market: { n: number; medianShare?: number; assumed: number; note: string };
  /** Bids first seen since the previous watch (all bids on the first one). */
  fresh: LeagueBid[];
  /** Every bid this offseason (the identity of each, for the next watch's "fresh"). */
  seen: string[];
  /** A target or Gwinnett is in a live auction: the watch passes between mornings run only then. */
  live: Array<{ player: string; endsAt?: string; high: string; mine: boolean }>;
  /** For the planner. */
  stretch: Record<string, { rival: string; aav: number; why: string }>;
  closeAt?: string;
  missed: BidMarketRead["missed"];
  matters: string[];
  sections: Array<{ id: string; title: string; lines: string[] }>;
}

/* ------------------------------------------------------------------ helpers ------------------------------------------------------------------ */

const TZ = "America/Los_Angeles";
const m2 = (n: number) => `$${(n / 1e6).toFixed(2)}M`;
const int = (x: number) => Math.round(x).toLocaleString("en-US");
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: TZ });
const bidKey = (b: Pick<LeagueBid, "playerId" | "team" | "points" | "at">) => `${b.playerId}|${nameKey(b.team)}|${b.points.toFixed(2)}|${b.at}`;
const median = (xs: number[]) => {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.floor(s.length / 2);
  return s.length % 2 ? s[i]! : (s[i - 1]! + s[i]!) / 2;
};
const sameTeam = (a: string | undefined, b: string | undefined) => !!a && !!b && nameKey(a) === nameKey(b);

/** The model's price of a point above replacement: its 2027 values over each player's PAR at his best slot (about $182,650 on Dec 17 2026). */
export function valuePerPar(values: MlbValuesFile): number | undefined {
  const r: number[] = [];
  for (const v of [...Object.values(values.players), ...Object.values(values.freeAgents ?? {})]) {
    if (!v.valueM) continue;
    const par = bestPar(v, values.replacement);
    if (par > 5) r.push((v.valueM * 1e6) / par);
  }
  return median(r);
}

/** Bids of this offseason in this league (an earlier season's rows are history, not a bid on him now). */
export function offseasonBids(history: readonly LeagueBid[], since: string, league: string): LeagueBid[] {
  const from = Date.parse(since);
  return history.filter((b) => Date.parse(b.at) >= from && (!b.league || nameKey(b.league) === nameKey(league))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Each auction: the pending page's rows with this offseason's bids on them, and any player bid on who has left the page. */
export function auctionsOf(pending: readonly PendingAuction[], bids: readonly LeagueBid[], league: string): Array<Omit<Auction, "division" | "role">> {
  const byPlayer = new Map<string, LeagueBid[]>();
  for (const b of bids) byPlayer.set(b.playerId, [...(byPlayer.get(b.playerId) ?? []), b]);
  const out: Array<Omit<Auction, "division" | "role">> = [];
  const done = new Set<string>();
  const shape = (xs: LeagueBid[]) => xs.map((b) => ({ team: b.team, points: b.points, years: b.years, aav: b.aav, at: b.at }));
  for (const p of pending) {
    if (p.league && nameKey(p.league) !== nameKey(league)) continue;
    const xs = byPlayer.get(p.playerId) ?? [];
    const best = [...xs].sort((a, b) => b.points - a.points || Date.parse(a.at) - Date.parse(b.at))[0];
    done.add(p.playerId);
    out.push({
      playerId: p.playerId,
      player: p.name,
      high: best && best.points >= p.points - 0.005 ? { team: best.team, points: best.points, years: best.years, aav: best.aav, at: best.at } : { team: p.highBidder, points: p.points, years: p.years, aav: p.aav },
      ...(p.endsAt ? { endsAt: p.endsAt } : {}),
      bids: shape(xs),
      bidders: [...new Set(xs.map((b) => b.team))],
      pending: true,
    });
  }
  for (const [id, xs] of byPlayer) {
    if (done.has(id)) continue;
    const best = [...xs].sort((a, b) => b.points - a.points || Date.parse(a.at) - Date.parse(b.at))[0]!;
    out.push({ playerId: id, player: best.player, high: { team: best.team, points: best.points, years: best.years, aav: best.aav, at: best.at }, bids: shape(xs), bidders: [...new Set(xs.map((b) => b.team))], pending: false });
  }
  return out;
}

/**
 * AAA's clock from its own pages: each live auction's end (still ahead at `now`) against its last bid. Every end 48 hours
 * (±30 minutes) after the last bid: the CBA's rolling clock. Fixed only when two or more auctions share one end (±2
 * minutes), their last bids hours apart, and none fits 48 hours: that shared end is the close (audit D-15: one auction
 * with an odd end read as "fixed", with the close taken from the earliest end of any auction, which opened every
 * "answer" target weeks early). Anything else, mixed evidence included, is unknown; a close already past is ignored.
 */
export function readClock(auctions: ReadonlyArray<Pick<Auction, "endsAt" | "bids" | "pending">>, now: Date): Clock {
  const live = auctions.filter((a) => a.pending && a.endsAt && a.bids.length && Date.parse(a.endsAt) > now.getTime());
  if (!live.length) return { kind: "unknown", note: "no live auction with a shown end and a bid yet" };
  const rows = live.map((a) => ({ end: Date.parse(a.endsAt!), last: Math.max(...a.bids.map((b) => Date.parse(b.at))) }));
  const hours = rows.map((r) => (r.end - r.last) / 3_600_000);
  const fits48 = (h: number) => Math.abs(h - 48) <= 0.5;
  if (hours.every(fits48)) return { kind: "rolling", hours: 48, note: `each auction ends 48 hours after its last bid (${rows.length} read)` };
  const oneEnd = rows.every((r) => Math.abs(r.end - rows[0]!.end) <= 120_000);
  const spread = Math.max(...rows.map((r) => r.last)) - Math.min(...rows.map((r) => r.last));
  if (rows.length >= 2 && oneEnd && !hours.some(fits48) && spread > 2 * 3_600_000) {
    const closeAt = new Date(Math.max(...rows.map((r) => r.end))).toISOString();
    return { kind: "fixed", closeAt, note: `auctions close at a fixed time (${when(closeAt)} PT), not 48 hours after the last bid` };
  }
  return { kind: "unknown", note: `the ends do not read as either rule yet (${hours.map((h) => `${h.toFixed(1)}h`).join(", ")} after the last bids)` };
}

/**
 * The morning's market read with the newest pages laid over it: a target on the pending page has his high bid and end
 * from them; one bid on this offseason who has left the page is `ended` (the next morning reads who signed him) only once
 * an end FODS showed for him (the morning's) has passed at `now` (audit X-09: a pending page that read empty took every
 * auction as closed and withdrew Kyle's untapped asks). Without a known end that has passed he keeps the history's high
 * bid and stays open; the rest stay as the morning read them.
 */
export function overlayMarket(morning: readonly MarketEntry[], plan: Pick<OffseasonMovesPlan, "bids">, auctions: ReadonlyArray<Pick<Auction, "playerId" | "player" | "high" | "endsAt" | "pending">>, now: Date): MarketEntry[] {
  const out: MarketEntry[] = [];
  for (const b of plan.bids) {
    const was = morning.find((m) => nameKey(m.player) === nameKey(b.player));
    const id = was?.fodsId ?? b.fodsId;
    const a = auctions.find((x) => (id && x.playerId === id) || (!id && nameKey(x.player) === nameKey(b.player))) ?? auctions.find((x) => nameKey(x.player) === nameKey(b.player));
    if (!a) {
      if (was) out.push(was);
      continue;
    }
    if (was?.fantasyTeam) {
      out.push(was);
      continue;
    }
    const knownEnd = a.endsAt ?? was?.endsAt;
    const ended = !a.pending && !!knownEnd && Date.parse(knownEnd) <= now.getTime();
    out.push({ player: b.player, found: true, fodsId: a.playerId, high: { ...a.high }, ...(knownEnd ? { endsAt: knownEnd } : {}), ...(ended ? { ended: true } : {}) });
  }
  return out;
}

/* ------------------------------------------------------------------ the watch ------------------------------------------------------------------ */

export interface BidWatchInput {
  now: Date;
  pass: string;
  config: BidWatchConfig;
  plan: OffseasonMovesPlan;
  read: BidMarketRead;
  values?: MlbValuesFile;
  rosters?: RostersSnapshot;
  /** Gwinnett's own newest roster (the desk's daily read), when newer than the 30. */
  myRoster?: BaseballRosterPage;
  /** The last watch: what it had seen, its clock, and what it found live (kept when the pending bids do not read: X-09). */
  previous?: Pick<BidWatch, "seen" | "clock" | "builtAt"> & { live?: BidWatch["live"] };
  /** Targets out of the plan's play (signed elsewhere), by name key: one Kyle turned down stays in it (audit U-07). */
  out?: ReadonlySet<string>;
}

export function watchBids(input: BidWatchInput): BidWatch {
  const { config, plan, read, values, now } = input;
  const me = plan.team.name;
  const league = config.rivals.league;
  const season = plan.season;
  const line = config.rivals.taxLine;
  const division = new Set(config.rivals.division.teams.map(nameKey));
  const dir = (team: string): RivalDirection => config.rivals.directions[team]?.direction ?? (Object.entries(config.rivals.directions).find(([k]) => sameTeam(k, team))?.[1]?.direction ?? "unknown");
  const mults = (y: number) => config.rivals.multipliers[String(y)] ?? 1;
  const bids = offseasonBids(read.history ?? [], config.offseasonFrom, league);
  const raw = auctionsOf(read.pending ?? [], bids, league);

  // Values and rosters: each team's lineup, its gain from a player, its money.
  const rosterOf = (team: string): BaseballRosterPage | undefined => (sameTeam(team, me) && input.myRoster ? input.myRoster : input.rosters?.teams.find((t) => sameTeam(t.team, team)));
  const lineups = new Map<string, { entries: ReturnType<typeof teamEntries>; base: number } | null>();
  const lineupOf = (team: string) => {
    const k = nameKey(team);
    if (!lineups.has(k)) {
      const r = values ? rosterOf(team) : undefined;
      if (!r || !values) lineups.set(k, null);
      else {
        const entries = teamEntries(r, values, season);
        lineups.set(k, { entries, base: bestLineup(entries, values.replacement).total });
      }
    }
    return lineups.get(k) ?? undefined;
  };
  const valueFor = (playerId: string, player: string): MlbValue | undefined => (values ? valueOf(values, { id: playerId, name: player }) ?? values.freeAgents?.[playerNameKey(player)] : undefined);
  const gain = (team: string, playerId: string, player: string): number | undefined => {
    const lu = lineupOf(team);
    const v = valueFor(playerId, player);
    if (!lu || !v || !values) return undefined;
    return gainOf(lu.entries, lu.base, { key: `fa:${playerId}`, value: v }, values.replacement);
  };
  const perPar = values ? valuePerPar(values) : undefined;

  const roleOf = new Map(plan.bids.map((b) => [nameKey(b.player), b.role] as const));
  const auctions: Auction[] = raw.map((a) => {
    const v = valueFor(a.playerId, a.player);
    const role = roleOf.get(nameKey(a.player));
    const g = !sameTeam(a.high.team, me) ? gain(a.high.team, a.playerId, a.player) : undefined;
    return {
      ...a,
      ...(v?.valueM ? { valueM: v.valueM, share: v.valueM > 0 ? a.high.aav / (v.valueM * 1e6) : undefined } : {}),
      ...(role ? { role } : {}),
      division: division.has(nameKey(a.high.team)) && !sameTeam(a.high.team, me),
      ...(g !== undefined ? { gainToHigh: g } : {}),
    };
  });
  for (const a of auctions) if (a.share === undefined) delete a.share;

  // Each team's bids and money.
  const teamNames = [...new Set(bids.map((b) => b.team).concat(auctions.filter((a) => a.pending).map((a) => a.high.team)))].filter((t) => !sameTeam(t, me));
  const teams: TeamBids[] = teamNames.map((team) => {
    const leads = auctions.filter((a) => a.pending && sameTeam(a.high.team, team)).map((a) => ({ player: a.player, points: a.high.points, years: a.high.years, aav: a.high.aav }));
    const leadingAav = leads.reduce((s, x) => s + x.aav, 0);
    const r = rosterOf(team);
    const payroll = r?.financials?.["Total Payroll"]?.[String(season)] ?? r?.financials?.["Active Payroll"]?.[String(season)];
    const room = r && values && payroll !== undefined ? line - payroll - tenderEstimate(r, values, season, config.rivals).cost : undefined;
    return {
      team,
      division: division.has(nameKey(team)),
      direction: dir(team),
      bids: bids.filter((b) => sameTeam(b.team, team)).length,
      leads,
      leadingAav,
      ...(room !== undefined ? { room, roomLeft: room - leadingAav } : {}),
    };
  });
  teams.sort((a, b) => Number(b.division) - Number(a.division) || b.leadingAav - a.leadingAav || b.bids - a.bids);

  // Gwinnett's targets.
  const rivalsForStretch = new Set(stretchRivals(config).map(nameKey));
  const stretch: BidWatch["stretch"] = {};
  const targets: TargetWatch[] = plan.bids.map((b) => {
    const a = auctions.find((x) => (b.fodsId && x.playerId === b.fodsId) || nameKey(x.player) === nameKey(b.player));
    const walkAwayPoints = Math.round(b.years * b.walkAwayAav * mults(b.years)) / 1e6;
    const base: TargetWatch = { player: b.player, role: b.role, open: b.open ?? "now", years: b.years, walkAwayAav: b.walkAwayAav, walkAwayPoints: Math.round(walkAwayPoints * 100) / 100, state: "no bids" };
    if (!a) return base;
    const mine = sameTeam(a.high.team, me);
    // Closed only when the pending page read, he has left it and an end FODS showed for him has passed (audit X-09):
    // a page that did not read, or read empty while his end is ahead, never closes him.
    const end = a.endsAt ?? input.previous?.live?.find((l) => nameKey(l.player) === nameKey(a.player))?.endsAt;
    const closed = !a.pending && !!read.pending && !!end && Date.parse(end) <= now.getTime();
    const t: TargetWatch = { ...base, state: closed ? "closed" : mine ? "yours" : "rival high", high: a.high, ...(end ? { endsAt: end } : {}) };
    if (mine || closed) return t;
    const needed = pointsToBeat(a.high);
    const aav = Math.max(b.aav, Math.ceil((needed * 1e6) / (b.years * mults(b.years)) / 10_000) * 10_000);
    const team = teams.find((x) => sameTeam(x.team, a.high.team));
    const g = a.gainToHigh;
    t.rival = {
      team: a.high.team,
      division: a.division,
      direction: dir(a.high.team),
      ...(team?.roomLeft !== undefined ? { roomLeft: team.roomLeft, ceilingPoints: Math.round(b.years * Math.max(0, team.roomLeft + a.high.aav) * mults(b.years) / 1e4) / 100 } : {}),
      ...(g !== undefined ? { gain: g } : {}),
    };
    let within: "walk-away" | "stretch" | "past" = aav <= b.walkAwayAav ? "walk-away" : "past";
    if (config.stretch.maxOver > 0 && rivalsForStretch.has(nameKey(a.high.team)) && g !== undefined && g > 0 && perPar) {
      const w = config.competeWeights.slice(0, b.years).reduce((s, x) => s + x, 0) || 1;
      const raceAav = (g * perPar * config.stretch.denyWeight) / w;
      const capAav = stretchCap(b.walkAwayAav, config.stretch.maxOver);
      const sAav = Math.min(capAav, Math.floor((b.walkAwayAav + raceAav) / 10_000) * 10_000);
      if (sAav > b.walkAwayAav) {
        const why = `he adds about ${int(g)} points to ${a.high.team}'s lineup, worth ${m2(raceAav)} a year more to you in the race over ${b.years} year${b.years > 1 ? "s" : ""}; your cap is ${Math.round(config.stretch.maxOver * 100)}% past the walk-away (${m2(capAav)})`;
        t.stretch = { rival: a.high.team, aav: sAav, raceAav, capAav, gain: g, why };
        stretch[nameKey(b.player)] = { rival: a.high.team, aav: sAav, why: `${Math.round(config.stretch.maxOver * 100)}% cap, race value ${m2(raceAav)} a year` };
        if (within === "past" && aav <= sAav) within = "stretch";
      }
    }
    t.answer = { points: needed, aav, within };
    return t;
  });

  // The clock, the market, what is new.
  const clock = readClock(auctions, now);
  const shares = auctions.filter((a) => a.share !== undefined && a.share > 0).map((a) => a.share!);
  const med = median(shares);
  const assumed = config.rivals.marketFactor;
  const market: BidWatch["market"] = {
    n: shares.length,
    ...(med !== undefined ? { medianShare: Math.round(med * 100) / 100 } : {}),
    assumed,
    note:
      shares.length >= 3
        ? `the high bids run at a median ${Math.round(med! * 100)}% of the model's 2027 values over ${shares.length} auctions (the plans assume ${Math.round(assumed * 100)}%)`
        : `${shares.length ? `${shares.length} auction${shares.length > 1 ? "s" : ""} with a value so far` : "no auction with a value yet"}: too few to read against the ${Math.round(assumed * 100)}% the plans assume`,
  };
  const seenBefore = new Set(input.previous?.seen ?? []);
  const fresh = input.previous ? bids.filter((b) => !seenBefore.has(bidKey(b))) : bids;
  const out = input.out ?? new Set<string>();
  // With no pending page read nothing says an auction closed: the last watch's live list stands, so the later passes
  // still run (audit X-09: one bad read stopped every pass of the day).
  const live = !read.pending && input.previous?.live
    ? input.previous.live
    : auctions
        .filter((a) => a.pending && ((a.role && !out.has(nameKey(a.player))) || a.bidders.some((t) => sameTeam(t, me)) || sameTeam(a.high.team, me)))
        .map((a) => ({ player: a.player, ...(a.endsAt ? { endsAt: a.endsAt } : {}), high: a.high.team, mine: sameTeam(a.high.team, me) }));

  // What matters to Kyle: a rival on a target, a closed target auction, a competing division rival's lead on a player
  // worth something to it, the clock read for the first time.
  const matters: string[] = [];
  const freshByPlayer = new Map<string, LeagueBid[]>();
  for (const b of fresh) freshByPlayer.set(b.playerId, [...(freshByPlayer.get(b.playerId) ?? []), b]);
  for (const t of targets) {
    const a = auctions.find((x) => (plan.bids.find((b) => b.player === t.player)?.fodsId === x.playerId) || nameKey(x.player) === nameKey(t.player));
    if (!a) continue;
    const news = (freshByPlayer.get(a.playerId) ?? []).filter((b) => !sameTeam(b.team, me));
    if (!news.length && t.state !== "closed") continue;
    if (t.state === "closed") {
      if (input.previous && !news.length && !(freshByPlayer.get(a.playerId) ?? []).length) {
        // Closed before the previous read too: told then.
        continue;
      }
      matters.push(`${t.player}'s auction has closed with ${sameTeam(a.high.team, me) ? "you" : a.high.team} high (${a.high.points.toFixed(2)} points, ${a.high.years}y ${m2(a.high.aav)}); the morning read confirms the signing.`);
      continue;
    }
    const last = news.at(-1)!;
    const who = `${last.team}${division.has(nameKey(last.team)) ? " (NL East)" : ""}`;
    const head = `${who} bid on ${t.player} (your ${t.role}): ${last.points.toFixed(2)} points, ${last.years}y ${m2(last.aav)}, ${when(last.at)} PT${news.length > 1 ? ` (${news.length} new bids on him)` : ""}.`;
    let tail = "";
    if (t.state === "yours") tail = " You still hold the high bid.";
    else if (t.answer) {
      tail =
        t.answer.within === "walk-away"
          ? ` Beating it takes ${t.years}y ${m2(t.answer.aav)} (${t.answer.points.toFixed(2)}), inside your walk-away ${m2(t.walkAwayAav)}.`
          : t.answer.within === "stretch"
            ? ` Beating it takes ${t.years}y ${m2(t.answer.aav)}, past your walk-away ${m2(t.walkAwayAav)} but inside the ${m2(t.stretch!.aav)} you allowed against ${t.stretch!.rival}.`
            : ` Beating it takes ${t.years}y ${m2(t.answer.aav)}, past your walk-away ${m2(t.walkAwayAav)}${t.stretch ? ` and the ${m2(t.stretch.aav)} you allowed against ${t.stretch.rival}` : ""}: let go.`;
      if (t.rival?.gain !== undefined) tail += ` He adds about ${int(t.rival.gain)} points to ${t.rival.team}.`;
    }
    matters.push(head + tail);
  }
  const playerPar = config.push.rivalPlayerPar;
  for (const a of auctions) {
    if (!a.pending || a.role || !a.division || dir(a.high.team) !== "compete") continue;
    const news = (freshByPlayer.get(a.playerId) ?? []).filter((b) => sameTeam(b.team, a.high.team));
    if (!news.length || (a.gainToHigh ?? 0) < playerPar) continue;
    matters.push(`${a.high.team} leads the bidding on ${a.player} (not in your plan): ${a.high.points.toFixed(2)} points, ${a.high.years}y ${m2(a.high.aav)}; he adds about ${int(a.gainToHigh!)} points to its lineup.`);
  }
  if (clock.kind !== "unknown" && input.previous?.clock?.kind !== clock.kind) matters.push(`AAA's clock: ${clock.note}.${clock.kind === "fixed" ? ` Your "answer" targets nobody has bid on open ${config.lastCallHours} hours before it.` : ""}`);

  // The site's sections.
  const targetLine = (t: TargetWatch): string => {
    const head = `${t.player} (${t.role}, ${t.open === "answer" ? "answer" : "bid now"}; walk-away ${t.years}y ${m2(t.walkAwayAav)}, ${t.walkAwayPoints.toFixed(1)} points)`;
    if (!t.high) return `${head}: no bid on him this offseason.`;
    const ends = t.endsAt ? `; ends ${when(t.endsAt)} PT` : "";
    if (t.state === "closed") return `${head}: auction closed, ${t.high.team} high at ${t.high.points.toFixed(2)}.`;
    if (t.state === "yours") return `${head}: yours at ${t.high.points.toFixed(2)} points (${t.high.years}y ${m2(t.high.aav)})${ends}.`;
    const r = t.rival;
    const money = r?.roomLeft !== undefined ? ` ${r.team} has about ${m2(Math.max(0, r.roomLeft))} of room left after its leading bids (at most about ${r.ceilingPoints?.toFixed(1)} points at ${t.years}y without going over the line).` : "";
    const st = t.stretch ? ` Against ${t.stretch.rival} you allowed up to ${m2(t.stretch.aav)}: ${t.stretch.why}.` : "";
    return `${head}: ${t.high.team} high at ${t.high.points.toFixed(2)} (${t.high.years}y ${m2(t.high.aav)})${ends}. A point over is ${t.years}y ${m2(t.answer!.aav)} (${t.answer!.within === "past" ? "past what you allow: let go" : t.answer!.within === "stretch" ? "inside your stretch" : "inside your walk-away"}).${money}${st}`;
  };
  const sections: BidWatch["sections"] = [
    { id: "targets", title: "Your targets", lines: targets.map(targetLine) },
    {
      id: "auctions",
      title: `Live auctions in ${league}`,
      lines: auctions.filter((a) => a.pending).length
        ? auctions
            .filter((a) => a.pending)
            .sort((x, y) => Number(!!y.role) - Number(!!x.role) || Number(y.division) - Number(x.division) || (y.valueM ?? 0) - (x.valueM ?? 0))
            .slice(0, 40)
            .map((a) => `${a.player}${a.role ? ` (your ${a.role})` : ""}: ${a.high.team} ${a.high.points.toFixed(2)} (${a.high.years}y ${m2(a.high.aav)}), ${a.bids.length} bid${a.bids.length === 1 ? "" : "s"} by ${a.bidders.length || 1} team${a.bidders.length > 1 ? "s" : ""}${a.endsAt ? `, ends ${when(a.endsAt)} PT` : ""}${a.share !== undefined ? `; ${Math.round(a.share * 100)}% of his value` : ""}${a.gainToHigh !== undefined && a.gainToHigh >= 1 ? `; +${int(a.gainToHigh)} to its lineup` : ""}.`)
        : [`No pending bids in ${league}.`],
    },
    {
      id: "teams",
      title: "Who is bidding",
      lines: teams.length
        ? teams.map((t) => `${t.team}${t.division ? " (NL East)" : ""}${t.direction !== "unknown" ? `, ${t.direction}` : ""}: ${t.bids} bid${t.bids === 1 ? "" : "s"} this offseason; leads ${t.leads.length ? `${t.leads.map((l) => `${l.player} ${l.years}y ${m2(l.aav)}`).join(", ")} (${m2(t.leadingAav)} a year)` : "nothing"}${t.room !== undefined ? `; about ${m2(t.room)} of 2027 room after its tenders, ${m2(t.roomLeft!)} after its leading bids` : ""}.`)
        : ["Nobody has bid this offseason."],
    },
    { id: "fresh", title: input.previous ? "New since the last read" : "Bids this offseason", lines: fresh.length ? fresh.slice(-30).map((b) => `${when(b.at)} PT: ${b.team} on ${b.player}, ${b.points.toFixed(2)} points (${b.years}y ${m2(b.aav)}).`) : ["None."] },
    {
      id: "market",
      title: "The market",
      lines: [`${market.note[0]!.toUpperCase()}${market.note.slice(1)}.`, `AAA's clock: ${clock.note}.`, ...(read.missed.length ? [`Not read this time: ${read.missed.map((m) => `${m.page} (${m.error.slice(0, 80)})`).join("; ")}.`] : [])],
    },
  ];

  return {
    builtAt: now.toISOString(),
    readAt: read.readAt,
    pass: input.pass,
    season,
    offseasonFrom: config.offseasonFrom,
    auctions,
    targets,
    teams,
    clock,
    market,
    fresh,
    seen: bids.map(bidKey),
    live,
    stretch,
    ...(clock.kind === "fixed" ? { closeAt: clock.closeAt } : {}),
    missed: read.missed,
    matters,
    sections,
  };
}

/* ------------------------------------------------------------------ when the passes run ------------------------------------------------------------------ */

/** A Pacific clock time ("12:30") on a Pacific day, as an instant. */
export function pacificInstant(day: string, hhmm: string): Date {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  // The day's offset: noon UTC on that day read in Pacific time (PST -8, PDT -7).
  const probe = new Date(`${day}T12:00:00Z`);
  const local = new Date(probe.toLocaleString("en-US", { timeZone: TZ }));
  const offsetMin = Math.round((probe.getTime() - local.getTime()) / 60_000);
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), h, m) + offsetMin * 60_000);
}

export interface PassHistory {
  /** Watch passes already made (their slot or booking key), with when. */
  passes: Array<{ key: string; at: Date }>;
}

/**
 * The slot a watch pass is due for now, or why none: only while something is live, after the morning's read, at the
 * newest slot passed today that has not run, never within `minGapMinutes` of another pass, inside the day's and the
 * month's caps (each pass is about one Browserless unit).
 */
export function passDue(now: Date, day: string, settings: Pick<BidWatchSettings, "passes">, state: { live: boolean; morningDone: boolean; history: PassHistory; monthStart: Date }): { slot: string } | { skip: string } {
  if (!state.morningDone) return { skip: "the morning's read comes first" };
  if (!state.live) return { skip: "no live auction on a target or with Gwinnett in it" };
  const slots = settings.passes.timesPT.filter((s) => pacificInstant(day, s) <= now);
  const slot = slots.at(-1);
  if (!slot) return { skip: "no slot yet today" };
  const today = state.history.passes.filter((p) => p.key.startsWith(day));
  if (today.some((p) => p.key === `${day} ${slot}`)) return { skip: `the ${slot} pass ran` };
  if (today.length >= settings.passes.maxPerDay) return { skip: `today's ${settings.passes.maxPerDay} passes are used` };
  if (state.history.passes.filter((p) => p.at >= state.monthStart).length >= settings.passes.maxPerMonth) return { skip: `this month's ${settings.passes.maxPerMonth} passes are used` };
  const lastAt = Math.max(0, ...state.history.passes.map((p) => p.at.getTime()));
  if (now.getTime() - lastAt < settings.passes.minGapMinutes * 60_000) return { skip: "a pass ran a moment ago" };
  return { slot };
}

/**
 * The end-game pass: a read `endGameHours` before the first live target auction's end, so a late bid can still be
 * answered before it closes. None when that instant is past, or a slot pass already falls within `minGapMinutes` of it.
 */
export function endGameBooking(now: Date, live: BidWatch["live"], settings: Pick<BidWatchSettings, "passes">): { at: Date; key: string; endsAt: string } | undefined {
  const ends = live.filter((l) => l.endsAt && Date.parse(l.endsAt) > now.getTime()).map((l) => l.endsAt!).sort();
  const first = ends[0];
  if (!first) return undefined;
  const at = new Date(Date.parse(first) - settings.passes.endGameHours * 3_600_000);
  if (at.getTime() < now.getTime() + 15 * 60_000) return undefined;
  const day = at.toLocaleDateString("en-CA", { timeZone: TZ });
  const gap = settings.passes.minGapMinutes * 60_000;
  if (settings.passes.timesPT.some((s) => Math.abs(pacificInstant(day, s).getTime() - at.getTime()) < gap)) return undefined;
  return { at, key: `${day} end ${first}`, endsAt: first };
}

/* ------------------------------------------------------------------ the push ------------------------------------------------------------------ */

/**
 * The watch's push: what matters, minus the players a new ask already covers (their Approve push names the bid it
 * answers), with each ask replaced. Undefined when nothing is left.
 */
export function bidWatchPush(w: Pick<BidWatch, "matters">, o: { asked?: readonly string[]; superseded?: ReadonlyArray<{ player: string; why: string }>; first?: boolean; summary?: string } = {}): { title: string; body: string } | undefined {
  const asked = new Set((o.asked ?? []).map(nameKey));
  const lines = w.matters.filter((l) => ![...asked].some((k) => nameKey(l.split(/[:(]/)[0] ?? "").includes(k) || nameKey(l).includes(k)));
  const asks = (o.asked ?? []).length ? [`${(o.asked ?? []).length === 1 ? "A bid is" : `${(o.asked ?? []).length} bids are`} on your to-do: ${(o.asked ?? []).join(", ")}.`] : [];
  const replaced = (o.superseded ?? []).map((s) => `Withdrew the ask on ${s.player}: ${s.why}.`);
  const all = [...lines, ...replaced, ...asks];
  if (o.first) return { title: "Gwinnett: the rival bid watch is on", body: [o.summary ?? "", ...all].filter(Boolean).join("\n") };
  if (!lines.length && !replaced.length) return undefined;
  const title = lines.length === 1 && !replaced.length ? `Gwinnett bids: ${lines[0]!.split(":")[0]}` : `Gwinnett bids: ${lines.length + replaced.length} things`;
  return { title: title.length > 90 ? `${title.slice(0, 89)}…` : title, body: all.slice(0, 8).join("\n") };
}
