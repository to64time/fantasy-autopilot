/**
 * Gwinnett's news watch (Kyle, Dec 16 2026, "lets do all of them. take your time and build them correct", item 5 of the
 * coordinator's list: "Watch injuries and news. Get a push when a Gwinnett player or a target gets hurt, changes role or
 * gets called up"; docs/BASEBALL-NEWS.md). Fixed rules, no model; nothing here is a move: it tells, Kyle acts.
 *
 * Who is watched: every player on Gwinnett's FODS roster (the desk's newest read), the bid list in force
 * (`leagues/baseball/offseason-moves.json`), the players the trade agent's offers would get, the deadline plan's pitches,
 * the pickups waiting on his Approve and any name he adds (`leagues/baseball/news.json` `extra`).
 *
 * What counts as news, by MLB's announcement day:
 * - MLB's transactions at every level: injured lists (on, moved to the 60-day, off), rehab assignments, call-ups,
 *   options, contracts selected, DFAs, outrights, waivers, releases, trades, signings, non-tenders, elections of free
 *   agency, suspensions, retirements, the Rule 5 draft, farm promotions;
 * - ESPN's injury list (Kyle's card, Dec 16 2026, "Yes, add ESPN's notes"): a player newly on it, his status or
 *   expected return moving, a new note, coming off it;
 * - in the regular season, his role from MLB's own box scores (posted lineups, game logs): an everyday hitter losing
 *   his job (or a part-timer winning one), out of the lineup three straight games with no IL move, a starter moving to
 *   the bullpen (or back), a new closer or a lost closing job, a starter skipped with no IL move;
 * - a club change MLB's rosters show that no transaction explained (a safety net).
 *
 * One push a read when something at or above `pushMinPriority` is new (smaller items ride along and stay on the page);
 * the first read sends one summary instead.
 */
import type { EspnMlbInjury, MlbAppearance, MlbClub, MlbGame, MlbTransaction, MlbWhere } from "@fa/ingest";
import type { BaseballRosterPlayer } from "./desk";
import { playerNameKey } from "./strength";

export const BASEBALL_NEWS_KIND = "baseball-news";

/**
 * The Stats API's sport ids for the affiliated levels: the same table as `@fa/ingest`'s `MLB_LEVELS` (a test holds them
 * equal), kept here so the site can read this module without the ingest package.
 */
export const LEVELS: Readonly<Record<number, { label: string; rank: number }>> = {
  1: { label: "MLB", rank: 6 },
  11: { label: "Triple-A", rank: 5 },
  12: { label: "Double-A", rank: 4 },
  13: { label: "High-A", rank: 3 },
  14: { label: "Single-A", rank: 2 },
  16: { label: "Rookie", rank: 1 },
};

/* ------------------------------------------------------------ config ------------------------------------------------------------ */

export interface RoleRules {
  /** Days of games each role is read from (ending yesterday). */
  windowDays: number;
  /** A role is read only from at least this many of his club's games since his last roster move. */
  minClubGames: number;
  /** A hitter's share of his club's starts: everyday from `everyday`, leaves it below `leaveEveryday`; bench at or
   * below `bench`, leaves it from `leaveBench`. Between: part-time. */
  hitter: { everyday: number; leaveEveryday: number; bench: number; leaveBench: number; absentGames: number };
  /** A starter with no start this many days while his club played `skippedClubGames` since. */
  pitcher: { closerSaves: number; setupHolds: number; reliefInARow: number; noStartDays: number; skippedDays: number; skippedClubGames: number };
}

export interface NewsConfig {
  /** In the regular season, a second read from this Pacific time (transactions and ESPN only). */
  afternoonPT?: string;
  /** Days of transactions each read asks for (a late-posted move is still caught). */
  lookbackDays: { season: number; offseason: number };
  /** The first read's look back, for its summary. */
  firstRunDays: number;
  /** Items at or above this priority ring; the rest ride along and stay on the page. */
  pushMinPriority: number;
  /** Lines in one push. */
  maxLines: number;
  /** Days an item stays on the page (and its key in `seen`). */
  keepDays: number;
  /** Players searched by name a read when no file links them, at most. */
  searchesPerRead: number;
  roles: RoleRules;
  /** Names Kyle adds to the watch (with an MLBAM id when the name is shared). */
  extra: Array<{ name: string; mlbam?: number; note?: string }>;
}

export const DEFAULT_NEWS_CONFIG: NewsConfig = {
  afternoonPT: "15:30",
  lookbackDays: { season: 3, offseason: 7 },
  firstRunDays: 7,
  pushMinPriority: 3,
  maxLines: 8,
  keepDays: 30,
  searchesPerRead: 5,
  // The role rules as the study of 2025 and 2026 set them (docs/backtest/PREREG-news-roles.md, news-roles-2025-2026.json):
  // the hitters' rule tuned on 2025 (21 days, 10 club games, leaving everyday below 0.50), checked on 2026.
  roles: {
    windowDays: 21,
    minClubGames: 10,
    hitter: { everyday: 0.8, leaveEveryday: 0.5, bench: 0.3, leaveBench: 0.45, absentGames: 3 },
    pitcher: { closerSaves: 2, setupHolds: 2, reliefInARow: 2, noStartDays: 10, skippedDays: 10, skippedClubGames: 8 },
  },
  extra: [],
};

/** `leagues/baseball/news.json` over the defaults (a missing key keeps its default). */
export function parseNewsConfig(raw: unknown): NewsConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<NewsConfig> & { roles?: Partial<RoleRules> };
  const d = DEFAULT_NEWS_CONFIG;
  return {
    ...d,
    ...r,
    lookbackDays: { ...d.lookbackDays, ...(r.lookbackDays ?? {}) },
    roles: {
      ...d.roles,
      ...(r.roles ?? {}),
      hitter: { ...d.roles.hitter, ...(r.roles?.hitter ?? {}) },
      pitcher: { ...d.roles.pitcher, ...(r.roles?.pitcher ?? {}) },
    },
    extra: Array.isArray(r.extra) ? r.extra.filter((e) => e && typeof e.name === "string") : [],
  };
}

/* ------------------------------------------------------------ who is watched ------------------------------------------------------------ */

export type WatchTag =
  | { kind: "gwinnett"; status: string; positions: string[] }
  | { kind: "bid"; role?: string; open?: string }
  | { kind: "trade"; team: string }
  | { kind: "deadline"; team: string }
  | { kind: "pickup" }
  | { kind: "extra"; note?: string };

export interface Watched {
  mlbam: number;
  name: string;
  fodsId?: string;
  /** H = hitter, P = pitcher (from the day rates' role, else FODS's positions). */
  side?: "H" | "P";
  tags: WatchTag[];
}

export interface WatchCandidate {
  name: string;
  fodsId?: string;
  mlbam?: number;
  /** The real club as FODS shows it, for a name search's tie-break ("LAD"). */
  mlbTeam?: string;
  side?: "H" | "P";
  tag: WatchTag;
}

export interface WatchList {
  watched: Watched[];
  /** Candidates no file or search links to an MLBAM id: not watched, said on the page. */
  unresolved: Array<{ name: string; fodsId?: string; key: string; tag: WatchTag; mlbTeam?: string }>;
}

/** The key a name search's answer is kept under (`resolved` in the snapshot). */
export const resolveKey = (c: Pick<WatchCandidate, "name" | "fodsId">) => (c.fodsId ? `fods:${c.fodsId}` : `name:${playerNameKey(c.name)}`);

const sideOf = (positions: readonly string[]): "H" | "P" | undefined => {
  if (!positions.length) return undefined;
  return positions.every((p) => /^(SP|RP|P)$/i.test(p)) ? "P" : "H";
};

/** Gwinnett's roster players as candidates (a restricted or unknown row is watched too: news may explain it). */
export function rosterCandidates(players: readonly BaseballRosterPlayer[]): WatchCandidate[] {
  return players.map((p) => {
    const side = sideOf(p.positions);
    return { name: p.name, fodsId: p.id, ...(p.mlbTeam ? { mlbTeam: p.mlbTeam } : {}), ...(side ? { side } : {}), tag: { kind: "gwinnett", status: p.status, positions: p.positions } };
  });
}

/**
 * The watch list: every candidate linked to an MLBAM id (its own, the day rates' by FODS id, or an earlier name
 * search's), one entry per player with all his tags (Gwinnett's first).
 */
export function buildWatchList(candidates: readonly WatchCandidate[], link: { byFods: (fodsId: string) => { mlbam?: number; side?: "H" | "P" } | undefined; resolved: Readonly<Record<string, number | null>> }): WatchList {
  const byId = new Map<number, Watched>();
  const unresolved: WatchList["unresolved"] = [];
  const seenUnresolved = new Set<string>();
  for (const c of candidates) {
    const rate = c.fodsId ? link.byFods(c.fodsId) : undefined;
    const key = resolveKey(c);
    const mlbam = c.mlbam ?? rate?.mlbam ?? link.resolved[key] ?? undefined;
    if (!mlbam) {
      if (!seenUnresolved.has(key)) unresolved.push({ name: c.name, ...(c.fodsId ? { fodsId: c.fodsId } : {}), key, tag: c.tag, ...(c.mlbTeam ? { mlbTeam: c.mlbTeam } : {}) });
      seenUnresolved.add(key);
      continue;
    }
    const w = byId.get(mlbam) ?? { mlbam, name: c.name, tags: [] };
    if (!w.fodsId && c.fodsId) w.fodsId = c.fodsId;
    const side = rate?.side ?? c.side;
    if (!w.side && side) w.side = side;
    if (!w.tags.some((t) => JSON.stringify(t) === JSON.stringify(c.tag))) w.tags.push(c.tag);
    byId.set(mlbam, w);
  }
  const rank = (t: WatchTag) => ["gwinnett", "bid", "trade", "deadline", "pickup", "extra"].indexOf(t.kind);
  for (const w of byId.values()) w.tags.sort((a, b) => rank(a) - rank(b));
  return { watched: [...byId.values()], unresolved };
}

/**
 * A name search's answer → the one MLBAM id it can mean: a single hit, else the single active hit, else the single hit
 * with FODS's club as its organization; null when it stays ambiguous or empty (searched, not linked).
 */
export function pickSearchHit(hits: ReadonlyArray<{ id: number; fullName: string; active: boolean; orgId?: number }>, name: string, orgId?: number): number | null {
  const same = hits.filter((h) => playerNameKey(h.fullName) === playerNameKey(name));
  if (same.length === 1) return same[0]!.id;
  const active = same.filter((h) => h.active);
  if (active.length === 1) return active[0]!.id;
  if (orgId !== undefined) {
    const club = same.filter((h) => h.orgId === orgId);
    if (club.length === 1) return club[0]!.id;
  }
  return null;
}

export function tagLabel(t: WatchTag): string {
  switch (t.kind) {
    case "gwinnett":
      return t.status === "active" ? "Gwinnett 26-man" : t.status === "forty-minors" ? "Gwinnett 40-man, minors" : t.status === "minors" ? "Gwinnett minors" : t.status === "il" ? "Gwinnett IL" : "Gwinnett";
    case "bid":
      return t.role === "backup" ? "bid backup" : "bid target";
    case "trade":
      return `trade target, ${t.team}`;
    case "deadline":
      return `deadline target, ${t.team}`;
    case "pickup":
      return "pickup idea";
    case "extra":
      return t.note ? `watch list: ${t.note}` : "watch list";
  }
}

/** "Logan Webb (Gwinnett 26-man, SP)": the name with his first tag and, for Gwinnett, his FODS positions. */
export function who(w: Pick<Watched, "name" | "tags">): string {
  const t = w.tags[0];
  if (!t) return w.name;
  const pos = t.kind === "gwinnett" && t.positions.length ? `, ${t.positions.join("/")}` : "";
  const more = w.tags.length > 1 ? `; also ${w.tags.slice(1).map(tagLabel).join(", ")}` : "";
  return `${w.name} (${tagLabel(t)}${pos}${more})`;
}

/* ------------------------------------------------------------ what MLB did ------------------------------------------------------------ */

export type NewsKind =
  | "il"
  | "il-60"
  | "il-off"
  | "rehab"
  | "minor-il"
  | "up"
  | "down"
  | "selected"
  | "dfa"
  | "outright"
  | "waived"
  | "released"
  | "claimed"
  | "traded"
  | "signed"
  | "non-tender"
  | "free-agent"
  | "suspended"
  | "restricted"
  | "retired"
  | "personal"
  | "rule5"
  | "returned"
  | "farm"
  | "lateral"
  | "winter"
  | "invite"
  | "other"
  | "hurt"
  | "hurt-update"
  | "hurt-off"
  | "role"
  | "rotation"
  | "closer"
  | "absent"
  | "skipped"
  | "moved";

export interface NewsItem {
  /** One per event (`seen` keeps it): a transaction's id, ESPN's note time, a role's day. */
  key: string;
  mlbam: number;
  name: string;
  /** "Logan Webb (Gwinnett 26-man, SP)". */
  who: string;
  tags: WatchTag[];
  kind: NewsKind;
  /** YYYY-MM-DD: the day it was announced (MLB), written (ESPN) or seen (roles). */
  day: string;
  /** What happened, short ("to the 15-day IL, right elbow inflammation"). */
  headline: string;
  /** The source's own words (MLB's description, ESPN's note). */
  detail?: string;
  /** What it means for Gwinnett, when there is a fixed thing to say. */
  note?: string;
  source: "mlb" | "espn" | "box scores" | "rosters";
  priority: 1 | 2 | 3 | 4;
}

const LIST = /(\d+)-day injured list/i;
const isMlb = (clubs: ReadonlyMap<number, MlbClub> | undefined, id: number | undefined) => id !== undefined && clubs?.get(id)?.sportId === 1;
const levelOf = (clubs: ReadonlyMap<number, MlbClub> | undefined, id: number | undefined) => (id !== undefined ? clubs?.get(id)?.sportId : undefined);
const levelLabel = (sportId: number | undefined) => (sportId !== undefined ? LEVELS[sportId]?.label : undefined);
const clubWithLevel = (clubs: ReadonlyMap<number, MlbClub> | undefined, t: { id: number; name: string } | undefined) => {
  if (!t) return "";
  const l = levelOf(clubs, t.id);
  return l && l !== 1 ? `${t.name} (${levelLabel(l)})` : t.name;
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-07-08" → "Jul 8". */
export const shortDay = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;

/** The injury MLB names after the list ("... injured list retroactive to July 8, 2026. Left calf strain." → "left calf strain"). */
export function injuryOf(description: string): string | undefined {
  const m = description.match(/injured list(?:\s+retroactive to [A-Za-z]+\.? \d{1,2}, \d{4})?\.\s*(.+?)\.?\s*$/i);
  const s = m?.[1]?.trim();
  return s ? s.charAt(0).toLowerCase() + s.slice(1) : undefined;
}

/**
 * One transaction → what it is, in words; undefined for what is not news (a number change, an All-Star roster, the
 * season's last-day activations with no list named). The club's level decides majors from minors.
 */
export function classifyTransaction(t: MlbTransaction, clubs?: ReadonlyMap<number, MlbClub>): { kind: NewsKind; headline: string } | undefined {
  const d = t.description;
  const to = t.toTeam;
  const from = t.fromTeam;
  const club = to ?? from;
  const toMlb = isMlb(clubs, to?.id);
  const retro = t.effectiveDate && t.effectiveDate < t.date ? ` (retroactive to ${shortDay(t.effectiveDate)})` : "";
  if (t.code === "NUM") return undefined;
  // A club outside affiliated baseball (winter ball, Mexico, the independents, Australia): a signing there can mean he
  // left; every other move there (reserve lists, winter assignments, trades between winter clubs) is the page's only.
  if (clubs && club && !clubs.has(club.id)) {
    if (["SFA", "SGN", "IFA", "NC"].includes(t.code)) return { kind: "signed", headline: `signed with ${club.name} (outside affiliated baseball)` };
    if (/All-Stars|All-Star Game/i.test(`${club.name} ${d}`)) return undefined;
    if (t.code === "SC" && !/\b(placed|activated|reinstated|transferred)\b.* list\b/i.test(d)) return undefined;
    const what = t.code === "ASG" ? `playing for ${club.name}` : t.code === "REL" ? `released by ${club.name}` : t.code === "TR" ? `traded to ${to?.name ?? club.name}` : /reserve list/i.test(d) ? `${/\bactivated\b/i.test(d) ? "off" : "on"} ${club.name}'s reserve list` : /injured list/i.test(d) ? `${/\bactivated\b/i.test(d) ? "off" : "on"} ${club.name}'s injured list` : (t.type || t.code).toLowerCase() + ` (${club.name})`;
    return { kind: "winter", headline: `outside affiliated ball: ${what}` };
  }
  switch (t.code) {
    case "SC": {
      if (/All-Stars/i.test(club?.name ?? "")) return undefined;
      const list = d.match(LIST)?.[1];
      const minorList = /full-season injured list|7-day injured list|development list/i.test(d) || (club && clubs && !isMlb(clubs, club.id) && /injured list/i.test(d));
      if (/\btransferred\b/i.test(d) && /60-day injured list/i.test(d) && !minorList) return { kind: "il-60", headline: `moved to the 60-day IL${injuryOf(d) ? `, ${injuryOf(d)}` : ""}` };
      if (/\bplaced\b/i.test(d) && /injured list/i.test(d)) {
        if (minorList) return { kind: "minor-il", headline: `to the minor-league IL${club ? ` with ${clubWithLevel(clubs, club)}` : ""}${injuryOf(d) ? `, ${injuryOf(d)}` : ""}` };
        return { kind: "il", headline: `to the ${list ?? ""}${list ? "-day " : ""}IL${injuryOf(d) ? `, ${injuryOf(d)}` : ""}${retro}` };
      }
      if (/\b(activated|reinstated)\b/i.test(d) && /injured list/i.test(d)) return minorList ? { kind: "farm", headline: `off the minor-league IL${club ? ` with ${clubWithLevel(clubs, club)}` : ""}` } : { kind: "il-off", headline: `back from the IL${club ? ` (${club.name})` : ""}` };
      if (/(bereavement|paternity|family medical emergency) list/i.test(d)) {
        const which = d.match(/(bereavement|paternity|family medical emergency) list/i)![1]!.toLowerCase();
        return /\bplaced\b/i.test(d) ? { kind: "personal", headline: `on the ${which} list` } : { kind: "personal", headline: `off the ${which} list` };
      }
      if (/restricted list|ineligible list|suspended list|military list|reserve list/i.test(d)) {
        const which = d.match(/(restricted|ineligible|suspended|military|reserve) list/i)![1]!.toLowerCase();
        return /\b(activated|reinstated)\b/i.test(d) ? { kind: "restricted", headline: `off the ${which} list` } : { kind: "restricted", headline: `to the ${which} list` };
      }
      if (/\bretired\b/i.test(d)) return { kind: "retired", headline: "retired" };
      if (/reassigned .* to the minor leagues/i.test(d)) return { kind: "down", headline: `reassigned to the minor leagues${club ? ` by ${club.name}` : ""}` };
      return undefined;
    }
    case "OPT":
      return { kind: "down", headline: `optioned to ${clubWithLevel(clubs, to) || "the minors"}` };
    case "CU":
      return toMlb || !clubs ? { kind: "up", headline: `called up by ${to?.name ?? "his club"}${from ? ` from ${clubWithLevel(clubs, from)}` : ""}` } : { kind: "farm", headline: `moved to ${clubWithLevel(clubs, to)}` };
    case "SE":
    case "PUR":
    case "CP":
      return toMlb || !clubs ? { kind: "selected", headline: `contract selected: up to ${to?.name ?? "the majors"}${from && from.id !== to?.id ? ` from ${clubWithLevel(clubs, from)}` : ""} (on the 40-man)` } : { kind: "farm", headline: `contract bought by ${clubWithLevel(clubs, to)}` };
    case "DES":
      return { kind: "dfa", headline: `designated for assignment by ${club?.name ?? "his club"}` };
    case "OUT":
      return { kind: "outright", headline: `sent outright to ${clubWithLevel(clubs, to) || "the minors"} (off the 40-man)` };
    case "WA":
      return { kind: "waived", headline: `put on waivers by ${club?.name ?? "his club"}` };
    case "REL":
    case "URL":
      return { kind: "released", headline: `released by ${club?.name ?? "his club"}` };
    case "CLW":
      return { kind: "claimed", headline: `claimed off waivers by ${to?.name ?? "a club"}${from ? ` from ${from.name}` : ""}` };
    case "TR":
      return { kind: "traded", headline: `traded to ${clubWithLevel(clubs, to) || "a new club"}${from ? ` from ${from.name}` : ""}` };
    case "SFA":
    case "IFA":
      return { kind: "signed", headline: `signed with ${clubWithLevel(clubs, to) || "a club"}${/minor league contract/i.test(d) ? " (minor-league deal)" : ""}` };
    case "SGN":
    case "NC":
      return { kind: "signed", headline: `signed by ${clubWithLevel(clubs, to) || "his club"}${/extension/i.test(d) ? " (extension)" : ""}` };
    case "ACQ":
    case "OBT":
      return { kind: "signed", headline: `acquired by ${clubWithLevel(clubs, to) || "a club"}${from ? ` from ${from.name}` : ""}` };
    case "NTC":
      return { kind: "non-tender", headline: `not tendered by ${club?.name ?? "his club"}: a free agent` };
    case "DFA":
      return { kind: "free-agent", headline: "elected free agency" };
    case "SU":
    case "DEI":
      return { kind: "suspended", headline: "suspended" };
    case "RET":
      return { kind: "retired", headline: "retired" };
    case "R5":
    case "R5M":
      return { kind: "rule5", headline: `taken in the Rule 5 draft by ${to?.name ?? "a club"}` };
    case "RTN":
      return { kind: "returned", headline: `returned to ${to?.name ?? "his club"}${from ? ` from ${from.name}` : ""}` };
    case "ASG": {
      if (/All-Stars|All-Star Game/i.test(`${to?.name ?? ""} ${d}`)) return undefined;
      if (/rehab assignment/i.test(d)) return { kind: "rehab", headline: `on a rehab assignment with ${clubWithLevel(clubs, to) || "a farm club"}` };
      if (/invited non-roster/i.test(d)) return { kind: "invite", headline: `invited to ${to?.name ?? "a club"}'s spring training (non-roster)` };
      return farmMove(t, clubs);
    }
    default:
      return { kind: "other", headline: (t.type || t.code || "a move").toLowerCase() };
  }
}

/** An assignment inside an organization's farm: up a level, down one, across (the page's only), or to the organization. */
function farmMove(t: MlbTransaction, clubs: ReadonlyMap<number, MlbClub> | undefined): { kind: NewsKind; headline: string } {
  const to = t.toTeam;
  const from = t.fromTeam;
  const toLevel = levelOf(clubs, to?.id);
  const fromLevel = levelOf(clubs, from?.id);
  if (to && toLevel === 1) return { kind: "farm", headline: `assigned to the ${to.name} organization` };
  if (to && toLevel !== undefined && fromLevel !== undefined && from && fromLevel !== 1) {
    const up = LEVELS[toLevel]!.rank - LEVELS[fromLevel]!.rank;
    if (up > 0) return { kind: "farm", headline: `promoted to ${clubWithLevel(clubs, to)} from ${clubWithLevel(clubs, from)}` };
    if (up < 0) return { kind: "farm", headline: `sent down to ${clubWithLevel(clubs, to)} from ${clubWithLevel(clubs, from)}` };
    return { kind: "lateral", headline: `moved to ${clubWithLevel(clubs, to)} from ${from.name}` };
  }
  return { kind: "farm", headline: `assigned to ${clubWithLevel(clubs, to) || "a farm club"}` };
}

/** Moves that change where a player is: a role is read only from games after the last of them. */
export const ROSTER_MOVES: ReadonlySet<NewsKind> = new Set(["il", "il-60", "il-off", "up", "down", "selected", "dfa", "outright", "released", "claimed", "traded", "signed", "returned", "rule5", "personal", "restricted", "suspended"]);

/* ------------------------------------------------------------ how much it matters ------------------------------------------------------------ */

type Group = "core" | "depth" | "farm" | "target";

/** Gwinnett's 26-man (and FODS IL) is the core; its 40-man in the minors the depth; its minors the farm; the rest targets. */
export function groupOf(tags: readonly WatchTag[]): Group {
  const g = tags.find((t) => t.kind === "gwinnett") as Extract<WatchTag, { kind: "gwinnett" }> | undefined;
  if (g) return g.status === "active" || g.status === "il" ? "core" : g.status === "forty-minors" ? "depth" : "farm";
  return "target";
}

// [core, depth, farm, target]: 4 rings loud, 3 rings, 2 rides along, 1 the page only.
const PRIORITY: Record<NewsKind, [number, number, number, number]> = {
  il: [4, 3, 2, 3],
  "il-60": [4, 3, 2, 3],
  "il-off": [3, 2, 2, 2],
  rehab: [2, 2, 1, 2],
  "minor-il": [2, 2, 2, 1],
  up: [3, 4, 3, 2],
  down: [4, 2, 1, 3],
  selected: [3, 4, 3, 2],
  dfa: [4, 3, 2, 3],
  outright: [4, 3, 2, 3],
  waived: [4, 3, 2, 3],
  released: [4, 3, 3, 3],
  claimed: [4, 3, 2, 3],
  traded: [4, 3, 2, 3],
  signed: [3, 3, 2, 3],
  "non-tender": [4, 3, 2, 2],
  "free-agent": [3, 3, 2, 2],
  suspended: [4, 3, 2, 3],
  restricted: [4, 3, 2, 3],
  retired: [4, 3, 3, 3],
  personal: [2, 1, 1, 1],
  rule5: [3, 3, 3, 2],
  returned: [3, 2, 2, 2],
  farm: [2, 2, 2, 1],
  lateral: [1, 1, 1, 1],
  winter: [1, 1, 1, 1],
  invite: [2, 2, 1, 1],
  other: [1, 1, 1, 1],
  hurt: [4, 3, 2, 3],
  "hurt-update": [2, 2, 1, 2],
  "hurt-off": [2, 2, 1, 2],
  // From MLB's box scores, as the study of 2025 and 2026 left them (docs/BASEBALL-NEWS.md): a hitter's role and an
  // absence ring; a starter moved to or from the bullpen, a closer change and a skipped start were right too seldom
  // (45-65%, 16-52%) and ride along.
  role: [3, 3, 2, 3],
  rotation: [2, 2, 2, 2],
  closer: [2, 2, 2, 2],
  absent: [3, 2, 1, 2],
  skipped: [2, 2, 1, 2],
  moved: [3, 3, 2, 3],
};

export function priorityOf(kind: NewsKind, tags: readonly WatchTag[]): 1 | 2 | 3 | 4 {
  const g = groupOf(tags);
  const row = PRIORITY[kind];
  return row[["core", "depth", "farm", "target"].indexOf(g)] as 1 | 2 | 3 | 4;
}

/* ------------------------------------------------------------ roles in the season ------------------------------------------------------------ */

export type HitterRole = "everyday" | "part-time" | "bench";
export type PitcherRole = "rotation" | "closer" | "setup" | "bullpen";
export type Role = HitterRole | PitcherRole;

export interface RoleState {
  role: Role;
  /** The day the role was first read. */
  since: string;
  /** The numbers behind it ("started 11 of 12"). */
  evidence: string;
}

/** A hitter's share of his club's starts → his role, with a dead band so a share near a line does not flip daily. */
export function hitterRole(prev: Role | undefined, starts: number, games: number, r: RoleRules["hitter"]): HitterRole {
  const share = games ? starts / games : 0;
  const base: HitterRole = share >= r.everyday ? "everyday" : share <= r.bench ? "bench" : "part-time";
  if (prev === "everyday") return share >= r.leaveEveryday ? "everyday" : base === "everyday" ? "part-time" : base;
  if (prev === "bench") return share < r.leaveBench ? "bench" : base === "bench" ? "part-time" : base;
  return base;
}

/**
 * A pitcher's appearances since his last roster move (oldest first) → his role, or undefined when they do not say
 * (keep the last one): rotation once his last appearance is a start and he has two; relief once his last
 * `reliefInARow` appearances were relief with no start in `noStartDays`, then closer (saves), setup (holds) or bullpen;
 * a closer stays one until his recent relief shows no save and holds or no finishes.
 */
export function pitcherRole(prev: Role | undefined, apps: readonly MlbAppearance[], today: string, r: RoleRules["pitcher"]): PitcherRole | undefined {
  if (!apps.length) return undefined;
  const last = apps[apps.length - 1]!;
  const starts = apps.filter((a) => a.started);
  if (last.started && (starts.length >= 2 || prev === "rotation")) return "rotation";
  const tail = apps.slice(-r.reliefInARow);
  const lastStart = starts[starts.length - 1]?.date;
  const relief = tail.length >= r.reliefInARow && tail.every((a) => !a.started) && (!lastStart || daysBetween(lastStart, today) >= r.noStartDays);
  if (!relief) return prev === "rotation" || prev === undefined ? undefined : (prev as PitcherRole);
  const pen = apps.filter((a) => !a.started);
  const saves = pen.reduce((s, a) => s + a.saves, 0);
  const holds = pen.reduce((s, a) => s + a.holds, 0);
  const recent = pen.slice(-4);
  if (prev === "closer") {
    const lost = recent.length >= 4 && recent.every((a) => a.saves === 0) && (recent.reduce((s, a) => s + a.holds, 0) >= r.setupHolds || recent.every((a) => !a.finished));
    if (!lost) return "closer";
    return holds >= r.setupHolds ? "setup" : "bullpen";
  }
  if (saves >= r.closerSaves && recent.some((a) => a.saves > 0)) return "closer";
  if (holds >= r.setupHolds) return "setup";
  return "bullpen";
}

export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Each club's final games in a window that have posted lineups, oldest first: [day, lineup] per game. */
export function clubLineups(games: readonly MlbGame[]): Map<number, Array<{ day: string; lineup: ReadonlySet<number>; starter?: number }>> {
  const out = new Map<number, Array<{ day: string; lineup: ReadonlySet<number>; starter?: number }>>();
  for (const g of games) {
    if (g.status !== "final") continue;
    for (const side of [g.away, g.home]) {
      const list = out.get(side.teamId) ?? [];
      if (side.lineup?.length) list.push({ day: g.officialDate, lineup: new Set(side.lineup), ...(side.probable ? { starter: side.probable.id } : {}) });
      out.set(side.teamId, list);
    }
  }
  return out;
}

const ROLE_WORDS: Record<Role, string> = { everyday: "an everyday starter", "part-time": "a part-time starter", bench: "on the bench", rotation: "in the rotation", closer: "the closer", setup: "a setup man", bullpen: "in the bullpen" };

/** The news in a role change, or undefined when the change is not news (setup ↔ bullpen, a first read). */
export function roleHeadline(prev: Role, now: Role): string | undefined {
  if (prev === now) return undefined;
  const pen = (x: Role) => x === "closer" || x === "setup" || x === "bullpen";
  if (prev === "rotation" && pen(now)) return now === "closer" ? "out of the rotation and closing" : "moved from the rotation to the bullpen";
  if (pen(prev) && now === "rotation") return "moved into the rotation";
  if (now === "closer") return "now closing";
  if (prev === "closer") return now === "setup" ? "lost the closer's job: setting up now" : "lost the closer's job";
  if (pen(prev) && pen(now)) return undefined;
  if (prev === "everyday") return now === "bench" ? "lost his starting job: on the bench" : "no longer starting every day";
  if (now === "everyday") return "starting every day now";
  if (prev === "bench" && now === "part-time") return "starting part of the time now";
  if (prev === "part-time" && now === "bench") return "out of the lineup most days now";
  return `${ROLE_WORDS[prev]} → ${ROLE_WORDS[now]}`;
}

export interface RoleRead {
  roles: Record<string, RoleState>;
  items: Array<Omit<NewsItem, "who" | "tags" | "priority" | "name"> & { mlbam: number }>;
}

/**
 * The season's role reads for the watched players MLB has on an active roster: each hitter's starts from the posted
 * lineups and each pitcher's appearances, counted from the later of the window's start and the day after his last
 * roster move; a change of role, an everyday hitter out of the lineup `absentGames` straight games, or a starter skipped,
 * as items. A hitter out of the lineup keeps his role (the absence is the news, not a demotion).
 */
export function readRoles(input: {
  today: string;
  watched: readonly Watched[];
  where: ReadonlyMap<number, MlbWhere>;
  games: readonly MlbGame[];
  pitching: ReadonlyMap<number, MlbAppearance[]>;
  previous: Readonly<Record<string, RoleState>>;
  lastMove: Readonly<Record<string, string>>;
  rules: RoleRules;
}): RoleRead {
  const { today, rules } = input;
  const windowStart = addDays(today, -rules.windowDays);
  const lineups = clubLineups(input.games.filter((g) => g.officialDate >= windowStart && g.officialDate < today));
  const roles: Record<string, RoleState> = {};
  const items: RoleRead["items"] = [];
  for (const w of input.watched) {
    const key = String(w.mlbam);
    const prev = input.previous[key];
    const where = input.where.get(w.mlbam);
    const settledFrom = input.lastMove[key] && input.lastMove[key]! >= windowStart ? addDays(input.lastMove[key]!, 1) : windowStart;
    if (where?.level !== "mlb" || where.teamId === undefined) {
      if (prev) roles[key] = prev;
      continue;
    }
    const club = (lineups.get(where.teamId) ?? []).filter((g) => g.day >= settledFrom);
    const apps = (input.pitching.get(w.mlbam) ?? []).filter((a) => a.date >= settledFrom && a.date < today);
    const pitcher = w.side === "P" || (w.side === undefined && apps.length > 0);
    let next: Role | undefined;
    let evidence = "";
    if (!pitcher) {
      const starts = club.filter((g) => g.lineup.has(w.mlbam)).length;
      const lastN = club.slice(-rules.hitter.absentGames);
      const absent = lastN.length === rules.hitter.absentGames && lastN.every((g) => !g.lineup.has(w.mlbam));
      if (club.length >= rules.minClubGames) {
        next = absent && prev?.role === "everyday" ? "everyday" : hitterRole(prev?.role, starts, club.length, rules.hitter);
        evidence = `started ${starts} of his club's last ${club.length} games`;
      }
      const lastStart = [...club].reverse().find((g) => g.lineup.has(w.mlbam))?.day;
      if (absent && prev?.role === "everyday" && daysBetween(lastN[lastN.length - 1]!.day, today) <= 2) {
        items.push({ key: `absent:${w.mlbam}:${lastStart ?? lastN[0]!.day}`, mlbam: w.mlbam, kind: "absent", day: today, headline: `out of the lineup ${lastN.length} straight games${lastStart ? ` (last start ${shortDay(lastStart)})` : ""}, with no IL move: hurt or benched?`, source: "box scores" });
      }
    } else {
      const r = pitcherRole(prev?.role, apps, today, rules.pitcher);
      if (r && club.length >= Math.min(rules.minClubGames, 6)) next = r;
      const starts = apps.filter((a) => a.started);
      const pen = apps.filter((a) => !a.started);
      evidence = `${starts.length} start${starts.length === 1 ? "" : "s"}, ${pen.length} relief (${pen.reduce((s, a) => s + a.saves, 0)} SV, ${pen.reduce((s, a) => s + a.holds, 0)} HLD) in his club's last ${club.length} games`;
      const lastStart = starts[starts.length - 1]?.date;
      const sinceStart = lastStart ? club.filter((g) => g.day > lastStart).length : club.length;
      const pitchedSince = apps.some((a) => !a.started && (!lastStart || a.date > lastStart));
      if (prev?.role === "rotation" && !pitchedSince && (lastStart ? daysBetween(lastStart, today) >= rules.pitcher.skippedDays : true) && sinceStart >= rules.pitcher.skippedClubGames) {
        items.push({ key: `skipped:${w.mlbam}:${lastStart ?? windowStart}`, mlbam: w.mlbam, kind: "skipped", day: today, headline: `no start since ${lastStart ? shortDay(lastStart) : "before " + shortDay(windowStart)} while his club played ${sinceStart}, with no IL move: skipped or hurt?`, source: "box scores" });
      }
    }
    if (!next) {
      if (prev) roles[key] = prev;
      continue;
    }
    roles[key] = prev && prev.role === next ? { ...prev, evidence } : { role: next, since: today, evidence };
    if (prev && prev.role !== next) {
      const headline = roleHeadline(prev.role, next);
      const kind: NewsKind = !pitcher ? "role" : next === "closer" || prev.role === "closer" ? (next === "rotation" || prev.role === "rotation" ? "rotation" : "closer") : "rotation";
      if (headline) items.push({ key: `role:${w.mlbam}:${next}:${today}`, mlbam: w.mlbam, kind, day: today, headline: `${headline}: ${evidence}`, source: "box scores" });
    }
  }
  return { roles, items };
}

/* ------------------------------------------------------------ ESPN's list ------------------------------------------------------------ */

export interface EspnState {
  athleteId: string;
  status: string;
  date: string;
  injury?: string;
  returnDate?: string;
  comment?: string;
}

/** ESPN's clubs by its abbreviation → MLB's team id (where they differ from MLB's own). */
const ESPN_CLUB: Record<string, number> = { ARI: 109, AZ: 109, ATH: 133, OAK: 133, CHW: 145, CWS: 145, KC: 118, SD: 135, SF: 137, TB: 139, WSH: 120, LAA: 108, LAD: 119, NYM: 121, NYY: 147 };

/**
 * ESPN's rows matched to watched players by name, the club deciding when two watched players share a name or ESPN's
 * club disagrees with MLB's organization for a player MLB has with a club.
 */
export function matchEspn(rows: readonly EspnMlbInjury[], watched: readonly Watched[], where: ReadonlyMap<number, MlbWhere & { orgId?: number }>, mlbTeamId: (abbr: string) => number | undefined): Map<number, EspnMlbInjury> {
  const byName = new Map<string, Watched[]>();
  for (const w of watched) byName.set(playerNameKey(w.name), [...(byName.get(playerNameKey(w.name)) ?? []), w]);
  const out = new Map<number, EspnMlbInjury>();
  for (const r of rows) {
    const same = byName.get(playerNameKey(r.name)) ?? [];
    if (!same.length) continue;
    const espnOrg = r.team ? (ESPN_CLUB[r.team.toUpperCase()] ?? mlbTeamId(r.team)) : undefined;
    const fits = same.filter((w) => {
      const org = where.get(w.mlbam)?.orgId;
      return org === undefined || espnOrg === undefined || org === espnOrg;
    });
    const pick = same.length === 1 ? fits[0] : fits.filter((w) => where.get(w.mlbam)?.orgId === espnOrg).length === 1 ? fits.find((w) => where.get(w.mlbam)?.orgId === espnOrg) : undefined;
    if (pick) out.set(pick.mlbam, r);
  }
  return out;
}

/** "Out, right elbow surgery; ESPN expects him back about Feb 1 2027" (the year only when it is not `today`'s). */
export const espnLine = (r: Pick<EspnMlbInjury, "status" | "injury" | "returnDate">, today: string) =>
  `${r.status}${r.injury ? `, ${r.injury.toLowerCase()}` : ""}${r.returnDate ? `; ESPN expects him back about ${shortDay(r.returnDate)}${r.returnDate.slice(0, 4) !== today.slice(0, 4) ? ` ${r.returnDate.slice(0, 4)}` : ""}` : ""}`;

/* ------------------------------------------------------------ the read ------------------------------------------------------------ */

export interface WhereNow {
  level: MlbWhere["level"];
  clubId?: number;
  club?: string;
  /** The club's level (MLB, Triple-A, ...). */
  levelLabel?: string;
  orgId?: number;
  org?: string;
  forty: boolean;
  code?: string;
}

export interface LastTx {
  kind: NewsKind;
  club?: number;
  day: string;
  key: string;
}

/** Days within which the same move at the same club, nothing between, is MLB re-posting one event. */
const REPOST_DAYS = 3;
/** ESPN's list losing more than half of this many or more watched players in one read is held one read (audit B-58). */
const ESPN_HOLD_MIN = 3;

export interface BaseballNewsSection {
  id: string;
  title: string;
  lines: string[];
}

export interface BaseballNews {
  builtAt: string;
  /** Pacific day and slot: the snapshot's period key is `<day>-<slot>`. */
  day: string;
  slot: "morning" | "afternoon";
  inSeason: boolean;
  first: boolean;
  watch: { count: number; gwinnett: number; targets: number; unresolved: Array<{ name: string; tag: string }> };
  /** The windows read: MLB's transactions (announced) and the games behind the roles. */
  windows: { transactions?: { start: string; end: string }; games?: { start: string; end: string } };
  where: Record<string, WhereNow>;
  roles: Record<string, RoleState>;
  espn: Record<string, EspnState>;
  /** Whether ESPN's list was read this time (its state carries over when not). */
  espnRead: boolean;
  /** A read of ESPN's list has had rows: only then is a later empty list taken as a list (audit B-58). */
  espnNonEmpty?: boolean;
  /** Most of the watched players on ESPN's list left it in one read: held this read, taken at the next (audit B-58). */
  espnHeld?: boolean;
  /** Each player's last roster move (announced day), for the role reads. */
  lastMove: Record<string, string>;
  /** Each player's last news-making transaction, to fold MLB's re-posts of it into one. */
  lastTx?: Record<string, LastTx>;
  /** New this read. */
  items: NewsItem[];
  /** Everything within `keepDays`, newest first (this read's included). */
  recent: NewsItem[];
  /** Item keys already told, with their day. */
  seen: Record<string, string>;
  /** Name searches' answers: an MLBAM id, or null (searched, not one clear hit). */
  resolved: Record<string, number | null>;
  /** The clubs, kept a week between reads. */
  clubs?: { season: number; readAt: string; list: MlbClub[] };
  missed: Array<{ what: string; error: string }>;
  sections: BaseballNewsSection[];
  push?: { title: string; body: string; priority: 1 | 2 | 3 | 4 };
}

export interface BaseballNewsInput {
  now: Date;
  slot: "morning" | "afternoon";
  config: NewsConfig;
  /** MLB's regular season (leagues/baseball/lineups.json): roles are read only inside it. */
  season: { start: string; end: string };
  watch: WatchList;
  previous?: BaseballNews;
  /** undefined: not read this time. */
  transactions?: MlbTransaction[];
  clubs?: ReadonlyMap<number, MlbClub>;
  where?: ReadonlyMap<number, MlbWhere>;
  pitching?: ReadonlyMap<number, MlbAppearance[]>;
  games?: readonly MlbGame[];
  espn?: readonly EspnMlbInjury[];
  /** Gwinnett bids or pickups waiting on Kyle's Approve, by MLBAM id or FODS id. */
  pendingBids?: Array<{ mlbam?: number; fodsId?: string; player: string }>;
  /** FODS's club spelling → MLB's team id (`mlbTeamId`). */
  mlbTeamId: (abbr: string) => number | undefined;
  windows: BaseballNews["windows"];
  missed: Array<{ what: string; error: string }>;
  resolved: Record<string, number | null>;
}

const TZ = "America/Los_Angeles";
export const pacificDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
const easternDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });

/** The note for an item when there is a fixed thing to say about Gwinnett's side of it. */
function noteFor(kind: NewsKind, w: Watched, inSeason: boolean, pending: boolean): string | undefined {
  const g = groupOf(w.tags);
  const notes: string[] = [];
  if (inSeason && g === "core" && (kind === "il" || kind === "il-60")) notes.push("The 8:30 AM lineup run proposes his FODS IL move for your Approve.");
  if (inSeason && g === "core" && kind === "il-off") notes.push("The 8:30 AM lineup run proposes his FODS activation for your Approve.");
  if (inSeason && (g === "depth" || g === "farm") && (kind === "up" || kind === "selected")) notes.push("The 8:30 AM call-up check weighs bringing him up on FODS.");
  if (inSeason && g === "core" && (kind === "down" || kind === "outright" || kind === "dfa")) notes.push("He scores nothing while off an MLB roster: the morning call-up check looks for his replacement.");
  const bid = w.tags.find((t) => t.kind === "bid") as Extract<WatchTag, { kind: "bid" }> | undefined;
  if (bid && ["il", "il-60", "hurt", "signed", "traded", "retired", "suspended", "down", "role", "rotation", "closer"].includes(kind)) notes.push(`He is on your bid list (${bid.role === "backup" ? "backup" : bid.open === "answer" ? "bid on an answer" : "bid now"}): weigh this before you approve his bid.`);
  if (pending) notes.push("A bid for him waits on your Approve.");
  if (w.tags.some((t) => t.kind === "trade" || t.kind === "deadline") && ["il", "il-60", "hurt", "traded", "released", "dfa", "down", "role", "rotation", "closer"].includes(kind)) notes.push("He is in a trade offer the agent may pitch: weigh this before you approve that pitch.");
  return notes.length ? notes.join(" ") : undefined;
}

function whereNow(w: MlbWhere, clubs: ReadonlyMap<number, MlbClub> | undefined): WhereNow {
  const club = w.teamId !== undefined ? clubs?.get(w.teamId) : undefined;
  const org = club?.orgId !== undefined ? clubs?.get(club.orgId) : undefined;
  return {
    level: w.level,
    ...(w.teamId !== undefined ? { clubId: w.teamId } : {}),
    ...(club ? { club: club.name, levelLabel: levelLabel(club.sportId) } : {}),
    ...(club?.orgId !== undefined ? { orgId: club.orgId } : {}),
    ...(org ? { org: org.name } : {}),
    forty: w.forty,
    ...(w.code ? { code: w.code } : {}),
  };
}

/** One read's news: items, state, the page's sections and the push. */
export function buildBaseballNews(input: BaseballNewsInput): BaseballNews {
  const { now, config: c, previous: prev } = input;
  const day = pacificDay(now);
  const today = easternDay(now);
  const inSeason = today >= input.season.start && today <= input.season.end;
  const first = !prev;
  const byId = new Map(input.watch.watched.map((w) => [w.mlbam, w]));
  const pendingIds = new Set((input.pendingBids ?? []).map((b) => b.mlbam).filter((x): x is number => x !== undefined));
  const pendingFods = new Set((input.pendingBids ?? []).map((b) => b.fodsId).filter((x): x is string => !!x));
  const isPending = (w: Watched) => pendingIds.has(w.mlbam) || (!!w.fodsId && pendingFods.has(w.fodsId));
  const seen: Record<string, string> = { ...(prev?.seen ?? {}) };
  const lastMove: Record<string, string> = { ...(prev?.lastMove ?? {}) };
  const lastTx: Record<string, LastTx> = { ...(prev?.lastTx ?? {}) };
  const raw: Array<Omit<NewsItem, "who" | "tags" | "priority" | "name" | "note">> = [];

  // MLB's transactions, by announcement, each once.
  const txByPlayer = new Map<number, MlbTransaction[]>();
  for (const t of input.transactions ?? []) {
    if (!byId.has(t.mlbam)) continue;
    txByPlayer.set(t.mlbam, [...(txByPlayer.get(t.mlbam) ?? []), t]);
    const k = classifyTransaction(t, input.clubs);
    if (!k) continue;
    if (ROSTER_MOVES.has(k.kind) && (!lastMove[t.mlbam] || lastMove[t.mlbam]! < t.date)) lastMove[t.mlbam] = t.date;
    // MLB re-posts a move under a new id now and then (Nick Kurtz's IL placement, Jul 10 and again Jul 11 2026 with
    // "retroactive to July 10"): the same kind at the same club within `repostDays` of the last one, nothing between, is
    // one event.
    const club = t.toTeam?.id ?? t.fromTeam?.id;
    const last = lastTx[t.mlbam];
    const repost = !!last && last.kind === k.kind && last.club === club && last.key !== `tx:${t.id}:${t.mlbam}` && Math.abs(daysBetween(last.day, t.date)) <= REPOST_DAYS;
    if (!last || last.day <= t.date) lastTx[t.mlbam] = { kind: k.kind, ...(club !== undefined ? { club } : {}), day: t.date, key: `tx:${t.id}:${t.mlbam}` };
    if (repost) {
      seen[`tx:${t.id}:${t.mlbam}`] ??= t.date;
      continue;
    }
    raw.push({ key: `tx:${t.id}:${t.mlbam}`, mlbam: t.mlbam, kind: k.kind, day: t.date, headline: k.headline, detail: t.description, source: "mlb" });
  }

  // Where MLB has each player: the clubs behind the page, and a safety net for a club change no transaction explained.
  const where: Record<string, WhereNow> = {};
  if (input.where) {
    for (const [id, w] of input.where) if (byId.has(id)) where[id] = whereNow(w, input.clubs);
    for (const [id, now] of Object.entries(where)) {
      const before = prev?.where[id];
      const mlbam = Number(id);
      if (!before || txByPlayer.has(mlbam) || (lastMove[id] && daysBetween(lastMove[id]!, today) <= 30)) continue;
      if (now.orgId !== undefined && before.orgId !== undefined && now.orgId !== before.orgId) raw.push({ key: `moved:${id}:${now.orgId}:${today}`, mlbam, kind: "moved", day: today, headline: `now with ${now.org ?? now.club ?? "a new organization"} (was ${before.org ?? before.club ?? "another"}); MLB's rosters show it, no transaction posted yet`, source: "rosters" });
      else if (now.orgId !== undefined && before.orgId === undefined && before.level === "none") raw.push({ key: `moved:${id}:${now.orgId}:${today}`, mlbam, kind: "signed", day: today, headline: `now with ${now.club ?? now.org ?? "a club"}${now.levelLabel && now.levelLabel !== "MLB" ? ` (${now.levelLabel})` : ""}; MLB's rosters show it, no transaction posted yet`, source: "rosters" });
    }
  } else if (prev) Object.assign(where, prev.where);

  // ESPN's list: news against the last read's state (the first read is the baseline).
  const espn: Record<string, EspnState> = {};
  const missed = [...input.missed];
  let espnHeld = false;
  if (input.espn) {
    const matched = matchEspn(input.espn, input.watch.watched, new Map(Object.entries(where).map(([k, v]) => [Number(k), { level: v.level, forty: v.forty, ...(v.orgId !== undefined ? { orgId: v.orgId } : {}) } as MlbWhere & { orgId?: number }])), input.mlbTeamId);
    for (const [mlbam, r] of matched) espn[mlbam] = { athleteId: r.athleteId, status: r.status, date: r.date, ...(r.injury ? { injury: r.injury } : {}), ...(r.returnDate ? { returnDate: r.returnDate } : {}), ...(r.comment ? { comment: r.comment } : {}) };
    // Most of the watched players leaving the list in one read is ESPN's outage far more often than a mass return
    // (audit B-58): the read is held once (the last state stays, nothing is told) and taken at the next read.
    const had = Object.keys(prev?.espn ?? {}).filter((id) => byId.has(Number(id)));
    const gone = had.filter((id) => !espn[id]);
    if (prev?.espnRead && !prev.espnHeld && had.length >= ESPN_HOLD_MIN && gone.length * 2 > had.length) {
      espnHeld = true;
      for (const k of Object.keys(espn)) delete espn[k];
      Object.assign(espn, prev.espn);
      missed.push({ what: "ESPN's injury list", error: `${gone.length} of the ${had.length} watched players on it left at once: held until the next read` });
    } else if (prev?.espnRead) {
      for (const [id, s] of Object.entries(espn)) {
        const before = prev.espn[id];
        const mlbam = Number(id);
        const d = s.date.slice(0, 10);
        const detail = s.comment;
        if (!before) raw.push({ key: `espn:${s.athleteId}:${s.date}`, mlbam, kind: "hurt", day: d, headline: `on ESPN's injury list: ${espnLine(s, today)}`, ...(detail ? { detail } : {}), source: "espn" });
        else if (before.status !== s.status) raw.push({ key: `espn:${s.athleteId}:${s.date}`, mlbam, kind: "hurt", day: d, headline: `ESPN: ${before.status} → ${espnLine(s, today)}`, ...(detail ? { detail } : {}), source: "espn" });
        else if (s.returnDate && before.returnDate && daysBetween(before.returnDate, s.returnDate) >= 14) raw.push({ key: `espn:${s.athleteId}:${s.date}`, mlbam, kind: "hurt", day: d, headline: `ESPN pushed his return back to about ${shortDay(s.returnDate)} (was ${shortDay(before.returnDate)})${s.injury ? `, ${s.injury.toLowerCase()}` : ""}`, ...(detail ? { detail } : {}), source: "espn" });
        else if (before.date !== s.date) raw.push({ key: `espn:${s.athleteId}:${s.date}`, mlbam, kind: "hurt-update", day: d, headline: `ESPN's note: ${espnLine(s, today)}`, ...(detail ? { detail } : {}), source: "espn" });
      }
      for (const [id, before] of Object.entries(prev.espn)) {
        if (espn[id] || !byId.has(Number(id))) continue;
        raw.push({ key: `espn-off:${before.athleteId}:${before.date}`, mlbam: Number(id), kind: "hurt-off", day: today, headline: `off ESPN's injury list (was ${before.status}${before.injury ? `, ${before.injury.toLowerCase()}` : ""})`, source: "espn" });
      }
    }
  } else if (prev) Object.assign(espn, prev.espn);

  // Roles, in the regular season, from the morning's box scores.
  let roles: Record<string, RoleState> = { ...(prev?.roles ?? {}) };
  if (inSeason && input.games && input.pitching && input.where) {
    const read = readRoles({ today, watched: input.watch.watched, where: input.where, games: input.games, pitching: input.pitching, previous: prev?.roles ?? {}, lastMove, rules: c.roles });
    roles = read.roles;
    raw.push(...read.items);
  }

  // Each item once; an ESPN note on a player MLB put on the IL this read joins that line instead of its own.
  const fresh = raw.filter((r) => !seen[r.key]);
  const ilNow = new Map(fresh.filter((r) => r.source === "mlb" && (r.kind === "il" || r.kind === "il-60")).map((r) => [r.mlbam, r]));
  const joined = new Set<string>();
  for (const r of fresh) {
    const il = ilNow.get(r.mlbam);
    if (!il || r.source !== "espn" || (r.kind !== "hurt" && r.kind !== "hurt-update")) continue;
    il.detail = [il.detail, `ESPN: ${r.detail ?? r.headline}`].filter(Boolean).join(" ");
    joined.add(r.key);
  }
  const items: NewsItem[] = [];
  for (const r of fresh) {
    // The day it was told, not the event's own (audit B-58): an old injury's key is not pruned the moment it is kept.
    seen[r.key] = r.day > day ? r.day : day;
    if (joined.has(r.key)) continue;
    const w = byId.get(r.mlbam)!;
    const note = noteFor(r.kind, w, inSeason, isPending(w));
    items.push({ ...r, name: w.name, who: who(w), tags: w.tags, priority: priorityOf(r.kind, w.tags), ...(note ? { note } : {}) });
  }
  items.sort((a, b) => b.priority - a.priority || groupRank(a.tags) - groupRank(b.tags) || b.day.localeCompare(a.day) || a.name.localeCompare(b.name));

  const keepFrom = addDays(day, -c.keepDays);
  // A key this read still raises (a long injury still on ESPN's list) is kept however old: it rings once.
  const current = new Set(raw.map((r) => r.key));
  for (const [k, d] of Object.entries(seen)) if (d < keepFrom && !current.has(k)) delete seen[k];
  const recent = [...items, ...(prev?.recent ?? []).filter((i) => i.day >= keepFrom && !items.some((x) => x.key === i.key))].sort((a, b) => b.day.localeCompare(a.day) || b.priority - a.priority);

  const gwinnett = input.watch.watched.filter((w) => w.tags.some((t) => t.kind === "gwinnett")).length;
  const news: BaseballNews = {
    builtAt: now.toISOString(),
    day,
    slot: input.slot,
    inSeason,
    first,
    watch: { count: input.watch.watched.length, gwinnett, targets: input.watch.watched.length - gwinnett, unresolved: input.watch.unresolved.map((u) => ({ name: u.name, tag: tagLabel(u.tag) })) },
    windows: input.windows,
    where,
    roles,
    espn,
    espnRead: !!input.espn || !!prev?.espnRead,
    ...((input.espn?.length ?? 0) > 0 || prev?.espnNonEmpty ? { espnNonEmpty: true } : {}),
    ...(espnHeld ? { espnHeld: true } : {}),
    lastMove,
    lastTx,
    items,
    recent,
    seen,
    resolved: input.resolved,
    missed,
    sections: [],
  };
  news.sections = newsSections(news, input.watch, c);
  const push = first ? firstPush(news, input.watch) : newsPush(items, c);
  if (push) news.push = push;
  return news;
}

const groupRank = (tags: readonly WatchTag[]) => ["core", "depth", "target", "farm"].indexOf(groupOf(tags));

const lastName = (name: string) => name.replace(/\s+(Jr\.?|Sr\.?|II|III|IV)$/i, "").split(/\s+/).pop() ?? name;

/** An item as one line: who, what, the note. */
export function itemLine(i: NewsItem, opts: { day?: boolean } = {}): string {
  return `${i.who}: ${i.headline}${opts.day ? ` (${shortDay(i.day)})` : ""}.${i.note ? ` ${i.note}` : ""}`;
}

/** The read's push: the items at or above `pushMinPriority`, biggest first; the smaller ones counted; none → no push. */
export function newsPush(items: readonly NewsItem[], c: Pick<NewsConfig, "pushMinPriority" | "maxLines">): BaseballNews["push"] {
  const loud = items.filter((i) => i.priority >= c.pushMinPriority);
  if (!loud.length) return undefined;
  const quiet = items.length - loud.length;
  const top = loud[0]!;
  const title = loud.length === 1 ? `${top.name}: ${top.headline.split(/[:;,(]/)[0]!.trim()}` : `Gwinnett news: ${lastName(top.name)} ${top.headline.split(/[:;,(]/)[0]!.trim()} and ${loud.length - 1} more`;
  const lines = loud.slice(0, c.maxLines).map((i) => `• ${itemLine(i)}`);
  if (loud.length > c.maxLines) lines.push(`…and ${loud.length - c.maxLines} more.`);
  if (quiet) lines.push(`Also ${quiet} smaller item${quiet === 1 ? "" : "s"} on the news page.`);
  return { title: title.slice(0, 120), body: lines.join("\n"), priority: Math.max(...loud.map((i) => i.priority)) as 1 | 2 | 3 | 4 };
}

function injuredNow(n: BaseballNews, watch: WatchList): string[] {
  const out: string[] = [];
  for (const w of watch.watched) {
    const wh = n.where[w.mlbam];
    const e = n.espn[w.mlbam];
    const il = wh?.code && /^D\d+$/.test(wh.code) ? `MLB's ${wh.code.slice(1)}-day IL (${wh.org ?? wh.club ?? "his club"})` : undefined;
    if (!il && !e) continue;
    out.push(`${who(w)}: ${[il, e ? `ESPN: ${espnLine(e, n.day)}${e.comment ? `. ${e.comment}` : ""}` : undefined].filter(Boolean).join("; ")}`);
  }
  return out;
}

function noClub(n: BaseballNews, watch: WatchList): string[] {
  return watch.watched.filter((w) => n.where[w.mlbam]?.level === "none").map((w) => who(w));
}

function newsSections(n: BaseballNews, watch: WatchList, c: NewsConfig): BaseballNewsSection[] {
  const out: BaseballNewsSection[] = [];
  out.push({ id: "new", title: n.first ? "This first read" : "New this read", lines: n.items.length ? n.items.map((i) => itemLine(i, { day: true })) : ["Nothing new since the last read."] });
  const older = n.recent.filter((i) => !n.items.some((x) => x.key === i.key));
  if (older.length) out.push({ id: "recent", title: `The last ${c.keepDays} days`, lines: older.slice(0, 80).map((i) => itemLine(i, { day: true })) });
  const hurt = injuredNow(n, watch);
  out.push({ id: "injured", title: "Hurt now (MLB's IL and ESPN's list)", lines: hurt.length ? hurt : ["Nobody watched is on an MLB injured list or ESPN's list."] });
  const none = noClub(n, watch);
  if (none.length) out.push({ id: "no-club", title: "Without an MLB club in real life (free agents, released, retired)", lines: none });
  if (n.inSeason) {
    const roles = watch.watched
      .filter((w) => groupOf(w.tags) === "core" && n.roles[w.mlbam])
      .map((w) => `${who(w)}: ${ROLE_WORDS[n.roles[w.mlbam]!.role]} since ${shortDay(n.roles[w.mlbam]!.since)} (${n.roles[w.mlbam]!.evidence})`);
    if (roles.length) out.push({ id: "roles", title: "Gwinnett's 26-man: roles from MLB's box scores", lines: roles });
  }
  const counts = `${n.watch.count} players: ${n.watch.gwinnett} on Gwinnett, ${n.watch.targets} targets (bids, trades, pickups, your list).`;
  out.push({ id: "watching", title: "Watching", lines: [counts, ...(n.watch.unresolved.length ? [`Not watched, no MLB id found: ${n.watch.unresolved.map((u) => `${u.name} (${u.tag})`).join(", ")}.`] : [])] });
  if (n.missed.length) out.push({ id: "missed", title: "Not read this time", lines: n.missed.map((m) => `${m.what}: ${m.error}`) });
  return out;
}

/** The first read: one summary of what the watch sees, instead of a push per item. */
function firstPush(n: BaseballNews, watch: WatchList): BaseballNews["push"] {
  const lines = [`Watching ${n.watch.count} players: ${n.watch.gwinnett} on Gwinnett and ${n.watch.targets} targets. One push when one gets hurt, moves, gets called up or sent down, or changes role.`];
  const hurt = injuredNow(n, watch);
  if (hurt.length) lines.push(`Hurt now: ${hurt.slice(0, 5).map((l) => l.replace(/\s*\(.*?\):/, ":").split(". ")[0]).join("; ")}${hurt.length > 5 ? `; and ${hurt.length - 5} more` : ""}.`);
  const none = watch.watched.filter((w) => n.where[w.mlbam]?.level === "none");
  if (none.length) lines.push(`No MLB club in real life: ${none.slice(0, 8).map((w) => `${w.name} (${tagLabel(w.tags[0]!)})`).join(", ")}${none.length > 8 ? ` and ${none.length - 8} more` : ""}.`);
  const top = n.items.filter((i) => i.priority >= 3).slice(0, 4);
  if (top.length) lines.push(`Lately: ${top.map((i) => `${i.name} ${i.headline.split(/[:;(]/)[0]!.trim()} (${shortDay(i.day)})`).join("; ")}.`);
  if (n.watch.unresolved.length) lines.push(`No MLB id for ${n.watch.unresolved.length}: ${n.watch.unresolved.slice(0, 4).map((u) => u.name).join(", ")}${n.watch.unresolved.length > 4 ? "…" : ""}.`);
  return { title: "Gwinnett news watch is on", body: lines.join("\n"), priority: 3 };
}
