/**
 * The news watch's role rules on real seasons (docs/backtest/PREREG-news-roles.md, docs/BASEBALL-NEWS.md): each
 * morning of 2025 and 2026 run as the watch would, every MLB player watched, and each item judged against what
 * happened next.
 *   NODE_USE_ENV_PROXY=1 pnpm backtest:news-roles --fetch     (MLB's Stats API, 1 request a second, once)
 *   pnpm backtest:news-roles [--data /mnt/project-files/mlb-news/calibration] [--out docs/backtest]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  type MlbAppearance,
  type MlbGame,
  type MlbTransaction,
  type MlbWhere,
  MLB_TRANSACTION_FIELDS,
  mlbPitchingLogsUrl,
  mlbScheduleRangeUrl,
  parseMlbClubs,
  parseMlbPitchingLogs,
  parseMlbScheduleRange,
  parseMlbTransactions,
} from "@fa/ingest";
import { DEFAULT_NEWS_CONFIG, type NewsKind, ROSTER_MOVES, type RoleRules, type RoleState, type Watched, classifyTransaction, readRoles } from "@fa/planner/mlb-news";

const { values } = parseArgs({
  options: {
    data: { type: "string", default: "/mnt/project-files/mlb-news/calibration" },
    out: { type: "string", default: "docs/backtest" },
    seasons: { type: "string", default: "2025,2026" },
    fetch: { type: "boolean", default: false },
  },
});
const DATA = values.data!;
const SEASONS = values.seasons!.split(",").map(Number);
const MONTHS = ["03", "04", "05", "06", "07", "08", "09", "10"];

/* ------------------------------------------------------------ fetch (once) ------------------------------------------------------------ */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function get(url: string, file: string): Promise<unknown> {
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  await sleep(1100);
  const res = await fetch(url, { headers: { "user-agent": "fantasy-autopilot study (personal use)" } });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  const json = await res.json();
  writeFileSync(file, JSON.stringify(json));
  console.log(`  ${file.split("/").pop()} ${JSON.stringify(json).length} B`);
  return json;
}
const monthEnd = (season: number, mm: string) => new Date(Date.UTC(season, Number(mm), 0)).toISOString().slice(0, 10);

async function fetchSeason(season: number): Promise<void> {
  const dir = resolve(DATA, "raw", String(season));
  mkdirSync(dir, { recursive: true });
  for (const mm of MONTHS) {
    const start = `${season}-${mm}-01`;
    const end = monthEnd(season, mm);
    await get(mlbScheduleRangeUrl(start, end), resolve(dir, `schedule-${mm}.json`));
    await get(`https://statsapi.mlb.com/api/v1/transactions?sportId=1&startDate=${start}&endDate=${end}&fields=${MLB_TRANSACTION_FIELDS}`, resolve(dir, `transactions-${mm}.json`));
  }
  const pool = (await get(`https://statsapi.mlb.com/api/v1/stats?stats=season&group=pitching&season=${season}&sportId=1&playerPool=ALL&limit=3000&fields=stats,splits,player,id`, resolve(dir, "pitchers.json"))) as {
    stats: Array<{ splits: Array<{ player: { id: number } }> }>;
  };
  const ids = [...new Set(pool.stats.flatMap((s) => s.splits.map((x) => x.player.id)))].sort((a, b) => a - b);
  for (let i = 0; i < ids.length; i += 40) await get(mlbPitchingLogsUrl(ids.slice(i, i + 40), `${season}-03-01`, `${season}-10-31`), resolve(dir, `logs-${String(i / 40).padStart(3, "0")}.json`));
}

/* ------------------------------------------------------------ load ------------------------------------------------------------ */

interface Season {
  season: number;
  games: MlbGame[];
  tx: MlbTransaction[];
  pitching: Map<number, MlbAppearance[]>;
  start: string;
  end: string;
}

const CLUBS = parseMlbClubs(JSON.parse(readFileSync(resolve(import.meta.dirname, "../fixtures/baseball/mlb/news-clubs-2026.json"), "utf8")));

function loadSeason(season: number): Season {
  const dir = resolve(DATA, "raw", String(season));
  const read = (f: string) => JSON.parse(readFileSync(resolve(dir, f), "utf8"));
  const byPk = new Map<number, MlbGame>();
  for (const mm of MONTHS) for (const g of parseMlbScheduleRange(read(`schedule-${mm}.json`))) byPk.set(g.gamePk, g);
  const games = [...byPk.values()].filter((g) => g.gameType === "R").sort((a, b) => a.officialDate.localeCompare(b.officialDate) || a.start.localeCompare(b.start));
  const tx = MONTHS.flatMap((mm) => parseMlbTransactions(read(`transactions-${mm}.json`)));
  const pitching = new Map<number, MlbAppearance[]>();
  for (let i = 0; existsSync(resolve(dir, `logs-${String(i).padStart(3, "0")}.json`)); i++) for (const [id, apps] of parseMlbPitchingLogs(read(`logs-${String(i).padStart(3, "0")}.json`))) pitching.set(id, apps);
  const final = games.filter((g) => g.status === "final");
  return { season, games, tx, pitching, start: final[0]!.officialDate, end: final[final.length - 1]!.officialDate };
}

/* ------------------------------------------------------------ simulate ------------------------------------------------------------ */

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const days = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const MINORS: ReadonlySet<NewsKind> = new Set(["down", "outright", "dfa", "released"]);
const BACK: ReadonlySet<NewsKind> = new Set(["up", "selected", "il-off", "claimed", "traded", "returned"]);

interface Event {
  day: string;
  /** Sorts a game day's events: transactions announced that day come after its games. */
  order: number;
  kind: "game" | NewsKind;
  teamId?: number;
}

interface Item {
  rule: "hitter-role" | "absent" | "pitcher-rotation" | "closer" | "skipped";
  mlbam: number;
  day: string;
  from?: string;
  to?: string;
  headline: string;
}

interface Prepared {
  s: Season;
  events: Map<number, Event[]>;
  side: Map<number, "H" | "P">;
  roster: Map<number, Array<{ day: string; kind: NewsKind }>>;
  clubGames: Map<number, Array<{ day: string; lineup: Set<number> }>>;
  starts: Map<number, number>;
}

function prepare(s: Season): Prepared {
  const events = new Map<number, Event[]>();
  const push = (id: number, e: Event) => events.set(id, [...(events.get(id) ?? []), e]);
  const starts = new Map<number, number>();
  const clubGames = new Map<number, Array<{ day: string; lineup: Set<number> }>>();
  for (const g of s.games) {
    if (g.status !== "final") continue;
    for (const side of [g.away, g.home]) {
      if (!side.lineup?.length) continue;
      clubGames.set(side.teamId, [...(clubGames.get(side.teamId) ?? []), { day: g.officialDate, lineup: new Set(side.lineup) }]);
      for (const id of side.lineup) {
        push(id, { day: g.officialDate, order: 0, kind: "game", teamId: side.teamId });
        starts.set(id, (starts.get(id) ?? 0) + 1);
      }
    }
  }
  for (const [id, apps] of s.pitching) for (const a of apps) push(id, { day: a.date, order: 0, kind: "game", ...(a.teamId ? { teamId: a.teamId } : {}) });
  const roster = new Map<number, Array<{ day: string; kind: NewsKind }>>();
  for (const t of s.tx) {
    const k = classifyTransaction(t, CLUBS);
    if (!k || !ROSTER_MOVES.has(k.kind)) continue;
    const team = t.toTeam?.id ?? t.fromTeam?.id;
    push(t.mlbam, { day: t.date, order: 1, kind: k.kind, ...(team && CLUBS.get(team)?.sportId === 1 ? { teamId: team } : {}) });
    roster.set(t.mlbam, [...(roster.get(t.mlbam) ?? []), { day: t.date, kind: k.kind }]);
  }
  for (const list of events.values()) list.sort((a, b) => a.day.localeCompare(b.day) || a.order - b.order);
  const side = new Map<number, "H" | "P">();
  for (const id of events.keys()) {
    const apps = s.pitching.get(id)?.length ?? 0;
    side.set(id, apps > (starts.get(id) ?? 0) ? "P" : "H");
  }
  return { s, events, side, roster, clubGames, starts };
}

function simulate(p: Prepared, rules: RoleRules): Item[] {
  const { s } = p;
  const items: Item[] = [];
  let previous: Record<string, RoleState> = {};
  const seen = new Set<string>();
  const cursor = new Map<number, number>();
  const state = new Map<number, { level: MlbWhere["level"]; teamId?: number; lastGame?: string; lastMove?: string }>();
  for (let day = addDays(s.start, 14); day <= s.end; day = addDays(day, 1)) {
    // Every event before this morning.
    for (const [id, list] of p.events) {
      let i = cursor.get(id) ?? 0;
      const st = state.get(id) ?? { level: "minors" as const };
      while (i < list.length && list[i]!.day < day) {
        const e = list[i]!;
        if (e.kind === "game") Object.assign(st, { level: "mlb", ...(e.teamId ? { teamId: e.teamId } : {}), lastGame: e.day });
        else {
          st.lastMove = e.day;
          if (e.kind === "il" || e.kind === "il-60") st.level = "il";
          else if (MINORS.has(e.kind)) st.level = "minors";
          else if (BACK.has(e.kind) && e.teamId) Object.assign(st, { level: "mlb", teamId: e.teamId });
        }
        i++;
      }
      cursor.set(id, i);
      state.set(id, st);
    }
    const watched: Watched[] = [];
    const where = new Map<number, MlbWhere>();
    const lastMove: Record<string, string> = {};
    for (const [id, st] of state) {
      if (!st.lastGame || days(st.lastGame, day) > 30) continue;
      watched.push({ mlbam: id, name: String(id), side: p.side.get(id)!, tags: [] });
      where.set(id, { level: st.level, ...(st.teamId ? { teamId: st.teamId } : {}), forty: true });
      if (st.lastMove) lastMove[id] = st.lastMove;
    }
    const read = readRoles({ today: day, watched, where, games: s.games.filter((g) => g.officialDate >= addDays(day, -rules.windowDays) && g.officialDate < day), pitching: s.pitching, previous, lastMove, rules });
    for (const it of read.items) {
      // Each item once, by the watch's own key (its snapshot's `seen`): an absence or a skipped turn is told on the
      // first morning it shows, not again each morning it lasts.
      if (seen.has(it.key)) continue;
      seen.add(it.key);
      const id = it.mlbam;
      if (it.kind === "absent") items.push({ rule: "absent", mlbam: id, day, headline: it.headline });
      else if (it.kind === "skipped") items.push({ rule: "skipped", mlbam: id, day, headline: it.headline });
      else {
        const from = previous[id]?.role;
        const to = read.roles[id]?.role;
        const rule = it.kind === "role" ? "hitter-role" : it.kind === "rotation" ? "pitcher-rotation" : "closer";
        items.push({ rule, mlbam: id, day, ...(from ? { from } : {}), ...(to ? { to } : {}), headline: it.headline });
      }
    }
    // Roles of players not read today carry over, as in the watch's snapshot.
    previous = { ...previous, ...read.roles };
  }
  return items;
}

/* ------------------------------------------------------------ judge ------------------------------------------------------------ */

type Verdict = "yes" | "no" | "unjudged";

function judge(p: Prepared, it: Item): Verdict {
  const { s } = p;
  const id = it.mlbam;
  const apps = s.pitching.get(id) ?? [];
  const within = (d: string, from: string, n: number) => d >= from && d < addDays(from, n);
  const roster = p.roster.get(id) ?? [];
  if (it.rule === "hitter-role" || it.rule === "absent") {
    const club = [...p.events.get(id)!].reverse().find((e) => e.kind === "game" && e.day < it.day)?.teamId;
    const next = (p.clubGames.get(club ?? -1) ?? []).filter((g) => g.day >= it.day);
    if (it.rule === "hitter-role") {
      if (next.length < 14) return "unjudged";
      const share = next.slice(0, 14).filter((g) => g.lineup.has(id)).length / 14;
      if (it.to === "everyday") return share >= 0.7 ? "yes" : "no";
      if (it.from === "everyday") return share < 0.7 ? "yes" : "no";
      if (it.from === "bench" && it.to === "part-time") return share > 0.3 ? "yes" : "no";
      if (it.from === "part-time" && it.to === "bench") return share <= 0.45 ? "yes" : "no";
      return "unjudged";
    }
    if (next.length < 5 || addDays(it.day, 7) > s.end) return "unjudged";
    const il = roster.some((r) => (r.kind === "il" || r.kind === "il-60") && within(r.day, it.day, 8));
    const missed = next.slice(0, 5).filter((g) => !g.lineup.has(id)).length;
    return il || missed >= 3 ? "yes" : "no";
  }
  if (it.rule === "skipped") {
    if (addDays(it.day, 10) > s.end) return "unjudged";
    const moved = roster.some((r) => ["il", "il-60", "down", "outright", "dfa", "released"].includes(r.kind) && within(r.day, it.day, 10));
    const relief = apps.some((a) => !a.started && within(a.date, it.day, 10));
    return moved || relief ? "yes" : "no";
  }
  if (it.rule === "pitcher-rotation") {
    if (addDays(it.day, 14) > s.end) return "unjudged";
    const startsNext = apps.filter((a) => a.started && within(a.date, it.day, 14)).length;
    return it.to === "rotation" ? (startsNext >= 2 ? "yes" : "no") : startsNext === 0 ? "yes" : "no";
  }
  // closer
  if (it.to === "closer") {
    if (addDays(it.day, 14) > s.end) return "unjudged";
    return apps.filter((a) => a.saves > 0 && within(a.date, it.day, 14)).reduce((n, a) => n + a.saves, 0) >= 2 ? "yes" : "no";
  }
  if (addDays(it.day, 21) > s.end) return "unjudged";
  return apps.filter((a) => within(a.date, it.day, 21)).reduce((n, a) => n + a.saves, 0) <= 1 ? "yes" : "no";
}

interface RuleStats {
  items: number;
  judged: number;
  confirmed: number;
  share: number | null;
  players: number;
  rate: number;
  flipBacks: number;
  flipBackShare: number | null;
  examples: string[];
}

const RULES = ["hitter-role", "absent", "pitcher-rotation", "closer", "skipped"] as const;

function measure(p: Prepared, items: Item[]): Record<(typeof RULES)[number], RuleStats> {
  const { s } = p;
  const hitters = [...p.starts].filter(([, n]) => n >= 60).length;
  const starters = [...s.pitching].filter(([, a]) => a.filter((x) => x.started).length >= 10).length;
  const relievers = [...s.pitching].filter(([, a]) => a.filter((x) => !x.started).length >= 30).length;
  const pop = { "hitter-role": hitters, absent: hitters, "pitcher-rotation": starters + relievers, closer: relievers, skipped: starters };
  const out = {} as Record<(typeof RULES)[number], RuleStats>;
  for (const rule of RULES) {
    const mine = items.filter((i) => i.rule === rule);
    const verdicts = mine.map((i) => judge(p, i));
    const judged = verdicts.filter((v) => v !== "unjudged").length;
    const confirmed = verdicts.filter((v) => v === "yes").length;
    const flips = mine.filter((i) => i.from && items.some((j) => j.mlbam === i.mlbam && j.day > i.day && days(i.day, j.day) <= 14 && j.to === i.from && j.from === i.to)).length;
    out[rule] = {
      items: mine.length,
      judged,
      confirmed,
      share: judged ? Math.round((1000 * confirmed) / judged) / 1000 : null,
      players: pop[rule],
      rate: pop[rule] ? Math.round((100 * mine.length) / pop[rule]) / 100 : 0,
      flipBacks: flips,
      flipBackShare: mine.length && rule !== "absent" && rule !== "skipped" ? Math.round((1000 * flips) / mine.length) / 1000 : null,
      examples: mine.slice(0, 6).map((i, k) => `${i.day} ${i.mlbam} ${i.headline} → ${verdicts[k]}`),
    };
  }
  return out;
}

/* ------------------------------------------------------------ the grid ------------------------------------------------------------ */

/** The rules as pre-registered (the defaults of Dec 17 2026, before the study). */
const D: RoleRules = {
  windowDays: 14,
  minClubGames: 8,
  hitter: { everyday: 0.8, leaveEveryday: 0.6, bench: 0.3, leaveBench: 0.45, absentGames: 3 },
  pitcher: { closerSaves: 2, setupHolds: 2, reliefInARow: 2, noStartDays: 10, skippedDays: 10, skippedClubGames: 8 },
};
const GRID: Record<(typeof RULES)[number], RoleRules[]> = {
  "hitter-role": [[0.8, 0.6], [0.85, 0.65], [0.75, 0.55], [0.8, 0.5]].flatMap(([e, l]) => [8, 10].flatMap((m) => [14, 21].map((w) => ({ ...D, windowDays: w, minClubGames: m, hitter: { ...D.hitter, everyday: e!, leaveEveryday: l! } })))),
  absent: [3, 4].map((n) => ({ ...D, hitter: { ...D.hitter, absentGames: n } })),
  "pitcher-rotation": [2, 3].flatMap((r) => [10, 14].flatMap((n) => [2, 3].map((c) => ({ ...D, pitcher: { ...D.pitcher, reliefInARow: r, noStartDays: n, closerSaves: c } })))),
  closer: [2, 3].flatMap((r) => [10, 14].flatMap((n) => [2, 3].map((c) => ({ ...D, pitcher: { ...D.pitcher, reliefInARow: r, noStartDays: n, closerSaves: c } })))),
  skipped: [[10, 8], [12, 10], [14, 10]].map(([d, g]) => ({ ...D, pitcher: { ...D.pitcher, skippedDays: d!, skippedClubGames: g! } })),
};
const bar = (rule: (typeof RULES)[number], st: RuleStats) => (st.share ?? 0) >= (rule === "absent" || rule === "skipped" ? 0.5 : 0.7) && (st.flipBackShare ?? 0) <= 0.2;
const label = (r: RoleRules) => JSON.stringify({ windowDays: r.windowDays, minClubGames: r.minClubGames, hitter: r.hitter, pitcher: r.pitcher });

async function main(): Promise<void> {
  if (values.fetch) {
    for (const season of SEASONS) {
      console.log(`fetching ${season}`);
      await fetchSeason(season);
    }
    return;
  }
  const prepared = new Map(SEASONS.map((season) => [season, prepare(loadSeason(season))]));
  const [tune, check] = SEASONS as [number, number];
  const results: Record<string, unknown> = {};
  const defaults = new Map<number, ReturnType<typeof measure>>();
  for (const [season, p] of prepared) {
    const m = measure(p, simulate(p, D));
    defaults.set(season, m);
    console.log(`\n== ${season} (${p.s.start} to ${p.s.end}, ${p.s.games.length} games), defaults`);
    for (const rule of RULES) console.log(`  ${rule}: ${m[rule].items} items, ${m[rule].confirmed}/${m[rule].judged} confirmed (${m[rule].share}), ${m[rule].rate} per player-season, flip-backs ${m[rule].flipBacks} (${m[rule].flipBackShare})  bar ${bar(rule, m[rule]) ? "met" : "MISSED"}`);
  }
  const decision: Record<string, unknown> = {};
  const adopted: RoleRules[] = [];
  for (const rule of RULES) {
    const d0 = defaults.get(tune)![rule];
    if (bar(rule, d0)) {
      decision[rule] = { result: "default ships", tune: d0, check: defaults.get(check)![rule] };
      continue;
    }
    const tried = GRID[rule].map((r) => ({ r, st: measure(prepared.get(tune)!, simulate(prepared.get(tune)!, r))[rule] }));
    const ok = tried.filter((t) => t.st.rate <= 1.25 * d0.rate).sort((a, b) => (b.st.share ?? 0) - (a.st.share ?? 0) || a.st.items - b.st.items);
    const best = ok[0];
    const checked = best ? measure(prepared.get(check)!, simulate(prepared.get(check)!, best.r))[rule] : undefined;
    const d1 = defaults.get(check)![rule];
    // The tuned values must meet the bar where they were chosen (2025) as well as on the check (2026): a grid whose best
    // misses on 2025 has not fixed the rule, whatever 2026 says (the reading of the pre-registration's "meets the bar
    // above", written down after the first run: docs/BASEBALL-NEWS.md → The role rules on real seasons).
    const adopt = !!best && !!checked && bar(rule, best.st) && (checked.share ?? 0) >= (d1.share ?? 0) && bar(rule, checked);
    if (adopt) adopted.push(best.r);
    decision[rule] = {
      result: adopt ? "tuned values adopted" : "rides along (priority 2): bar not met",
      tune: d0,
      check: d1,
      grid: tried.map((t) => ({ rules: label(t.r), items: t.st.items, share: t.st.share, rate: t.st.rate, flipBackShare: t.st.flipBackShare })),
      ...(best ? { best: label(best.r), bestTune: best.st, bestCheck: checked } : {}),
    };
    console.log(`\n${rule}: ${(decision[rule] as { result: string }).result}${best ? ` (best ${label(best.r)}: 2025 ${best.st.share}, 2026 ${checked?.share} vs default 2026 ${d1.share})` : ""}`);
  }
  results.decision = decision;
  // The rules as they will run: the defaults with every adopted rule's values (a window and a minimum of club games are
  // shared by all the rules, so every rule is measured again under them).
  const final: RoleRules = adopted.reduce((acc, r) => ({ ...acc, windowDays: r.windowDays, minClubGames: r.minClubGames, hitter: r.hitter !== D.hitter ? r.hitter : acc.hitter, pitcher: r.pitcher !== D.pitcher ? r.pitcher : acc.pitcher }), D);
  results.final = { rules: final, seasons: Object.fromEntries(SEASONS.map((season) => [season, measure(prepared.get(season)!, simulate(prepared.get(season)!, final))])) };
  console.log(`\nfinal rules ${label(final)}${label(final) === label(DEFAULT_NEWS_CONFIG.roles) ? " (the watch's defaults)" : " DIFFER FROM THE WATCH'S DEFAULTS: update DEFAULT_NEWS_CONFIG"}`);
  for (const season of SEASONS) {
    const m = (results.final as { seasons: Record<number, ReturnType<typeof measure>> }).seasons[season]!;
    for (const rule of RULES) console.log(`  ${season} ${rule}: ${m[rule].items} items, ${m[rule].share} confirmed, ${m[rule].rate} per player-season, flip-backs ${m[rule].flipBackShare}  bar ${bar(rule, m[rule]) ? "met" : "MISSED"}`);
  }
  results.defaults = Object.fromEntries([...defaults].map(([k, v]) => [k, v]));
  mkdirSync(values.out!, { recursive: true });
  const file = resolve(values.out!, `news-roles-${SEASONS.join("-")}.json`);
  writeFileSync(file, JSON.stringify({ prereg: "docs/backtest/PREREG-news-roles.md", ranAt: new Date().toISOString(), seasons: SEASONS, ...results }, null, 1));
  console.log(`\nwrote ${file}`);
}

await main();
