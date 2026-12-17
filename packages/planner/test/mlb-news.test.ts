/**
 * Gwinnett's news watch (`mlb/news.ts`; docs/BASEBALL-NEWS.md): who is watched, what MLB's moves mean in words (real
 * answers of Jul 10-11, Mar 20-22 and Dec 1-7 2026), how loud each one is, ESPN's list read against the last read, roles
 * from box scores, each item once (MLB's re-posts folded), the push and the page.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { type EspnMlbInjury, MLB_LEVELS, type MlbAppearance, type MlbGame, type MlbWhere, mlbTeamId, parseEspnMlbInjuries, parseMlbClubs, parseMlbTransactions } from "@fa/ingest";
import type { BaseballRosterPlayer } from "../src/mlb/desk";
import {
  type BaseballNews,
  type BaseballNewsInput,
  DEFAULT_NEWS_CONFIG,
  type NewsItem,
  type RoleState,
  type WatchCandidate,
  type Watched,
  buildBaseballNews,
  buildWatchList,
  classifyTransaction,
  espnLine,
  hitterRole,
  injuryOf,
  LEVELS,
  matchEspn,
  newsPush,
  parseNewsConfig,
  pickSearchHit,
  pitcherRole,
  priorityOf,
  readRoles,
  rosterCandidates,
  roleHeadline,
  who,
} from "../src/mlb/news";

const ROOT = resolve(import.meta.dirname, "../../..");
const fixture = (name: string) => JSON.parse(readFileSync(resolve(ROOT, "fixtures/baseball/mlb", name), "utf8"));
const clubs = parseMlbClubs(fixture("news-clubs-2026.json"));
const july = parseMlbTransactions(fixture("news-transactions-2026-07-10.json"));
const march = parseMlbTransactions(fixture("news-transactions-2026-03-20.json"));
const december = parseMlbTransactions(fixture("news-transactions-2026-12-01.json"));
const all = [...july, ...march, ...december];
const tx = (id: number, mlbam?: number) => all.find((t) => t.id === id && (mlbam === undefined || t.mlbam === mlbam))!;
const said = (id: number, mlbam?: number) => classifyTransaction(tx(id, mlbam), clubs);

describe("what MLB's moves say", () => {
  it("reads the injured lists: on (retroactive named), moved to the 60-day, off, the minors' own", () => {
    expect(said(926706)).toEqual({ kind: "il", headline: "to the 10-day IL, left calf strain (retroactive to Jul 8)" });
    expect(said(926764)).toEqual({ kind: "il", headline: "to the 10-day IL, right hand fracture" });
    expect(said(926806)).toEqual({ kind: "il", headline: "to the 60-day IL, right elbow inflammation" });
    expect(said(926752)).toEqual({ kind: "il-60", headline: "moved to the 60-day IL, right shoulder strain" });
    expect(said(926741)).toEqual({ kind: "il-off", headline: "back from the IL (Kansas City Royals)" });
    expect(said(926884)).toEqual({ kind: "minor-il", headline: "to the minor-league IL with Montgomery Biscuits (Double-A)" });
    expect(injuryOf("Athletics placed 1B Nick Kurtz on the 10-day injured list retroactive to July 10, 2026. Right thumb capsule sprain.")).toBe("right thumb capsule sprain");
    expect(injuryOf("Texas Rangers transferred LHP Jalen Beeks from the 10-day injured list to the 60-day injured list.")).toBeUndefined();
  });

  it("reads the roster moves with the club's level", () => {
    expect(said(926770)).toEqual({ kind: "up", headline: "called up by Athletics from Las Vegas Aviators (Triple-A)" });
    expect(said(926754)).toEqual({ kind: "down", headline: "optioned to Nashville Sounds (Triple-A)" });
    expect(said(926765)).toEqual({ kind: "selected", headline: "contract selected: up to New York Mets from Syracuse Mets (Triple-A) (on the 40-man)" });
    expect(said(926755)).toEqual({ kind: "dfa", headline: "designated for assignment by Milwaukee Brewers" });
    expect(said(926831)).toEqual({ kind: "outright", headline: "sent outright to Memphis Redbirds (Triple-A) (off the 40-man)" });
    expect(said(926947)).toEqual({ kind: "claimed", headline: "claimed off waivers by Minnesota Twins from Boston Red Sox" });
    expect(said(926807, 667297)).toEqual({ kind: "traded", headline: "traded to Minnesota Twins from Toronto Blue Jays" });
    expect(said(928252)).toEqual({ kind: "rehab", headline: "on a rehab assignment with FCL Astros (Rookie)" });
    expect(said(926786)).toEqual({ kind: "signed", headline: "signed with Kansas City Royals (minor-league deal)" });
    expect(said(951498)).toEqual({ kind: "signed", headline: "signed with San Diego Padres" });
    expect(said(951637)).toEqual({ kind: "free-agent", headline: "elected free agency" });
    expect(said(926758)).toEqual({ kind: "personal", headline: "off the paternity list" });
  });

  it("reads the farm: up a level, down one, across (page only), outside affiliated ball (page only)", () => {
    expect(said(926571)).toEqual({ kind: "farm", headline: "sent down to ACL Athletics (Rookie) from Stockton Ports (Single-A)" });
    expect(said(926493)).toEqual({ kind: "lateral", headline: "moved to DSL Rojos (Rookie) from DSL Reds" });
    expect(said(926834)).toEqual({ kind: "winter", headline: "outside affiliated ball: on Tigres de Quintana Roo's reserve list" });
    expect(said(926987)).toEqual({ kind: "winter", headline: "outside affiliated ball: off Tigres de Quintana Roo's reserve list" });
  });

  it("names the levels as the readers do", () => {
    expect(LEVELS).toEqual(MLB_LEVELS);
  });

  it("leaves out what is not news", () => {
    expect(said(951642)).toBeUndefined(); // a number change
    expect(said(951471)).toBeUndefined(); // "activated", no list named
    expect(said(952606)).toBeUndefined(); // an independent club's activation
  });

  it("is loud by who he is to Gwinnett", () => {
    const core = [{ kind: "gwinnett" as const, status: "active", positions: ["SP"] }];
    const depth = [{ kind: "gwinnett" as const, status: "forty-minors", positions: ["SP"] }];
    const farm = [{ kind: "gwinnett" as const, status: "minors", positions: ["SS"] }];
    const target = [{ kind: "bid" as const, role: "primary", open: "now" }];
    expect([priorityOf("il", core), priorityOf("il", depth), priorityOf("il", farm), priorityOf("il", target)]).toEqual([4, 3, 2, 3]);
    expect([priorityOf("up", core), priorityOf("up", depth), priorityOf("up", farm)]).toEqual([3, 4, 3]);
    expect(priorityOf("lateral", core)).toBe(1);
    expect(priorityOf("winter", depth)).toBe(1);
    // The study of 2025-26: a hitter's role and an absence ring; the pitchers' role changes and a skipped start ride along.
    expect([priorityOf("role", core), priorityOf("absent", core), priorityOf("rotation", core), priorityOf("closer", core), priorityOf("skipped", core)]).toEqual([3, 3, 2, 2, 2]);
  });
});

/* ------------------------------------------------------------ who is watched ------------------------------------------------------------ */

const rosterPlayer = (id: string, name: string, status: string, positions: string[], mlbTeam?: string): BaseballRosterPlayer => ({ id, name, milb: status === "minors", positions, status, statusText: status, section: status, contract: {}, ...(mlbTeam ? { mlbTeam } : {}) });
const RATES: Record<string, { mlbam?: number; side?: "H" | "P" }> = { "f-mclain": { mlbam: 680574, side: "H" }, "f-kurtz": { mlbam: 701762, side: "H" }, "f-meneses": { mlbam: 608841, side: "H" }, "f-teng": { mlbam: 678906, side: "P" }, "f-delgado": { mlbam: 837677, side: "P" }, "f-king": { mlbam: 650633, side: "P" } };
const roster = [
  rosterPlayer("f-mclain", "Matt McLain", "active", ["2B", "SS"], "CIN"),
  rosterPlayer("f-kurtz", "Nick Kurtz", "active", ["1B"], "ATH"),
  rosterPlayer("f-meneses", "Joey Meneses", "forty-minors", ["1B"], "ATH"),
  rosterPlayer("f-teng", "Kai-Wei Teng", "minors", ["RP"], "HOU"),
  rosterPlayer("f-delgado", "Luis Delgado", "minors", ["SP"], "CIN"),
  rosterPlayer("f-nobody", "Zander Mueth", "minors", ["SP"], "PIT"),
];
const candidates: WatchCandidate[] = [
  ...rosterCandidates(roster),
  { name: "Michael King", fodsId: "f-king", tag: { kind: "bid", role: "primary", open: "answer" } },
  { name: "Jack Anderson", mlbam: 681252, side: "P", tag: { kind: "trade", team: "Syracuse" } },
  { name: "Nick Kurtz", fodsId: "f-kurtz", tag: { kind: "deadline", team: "Las Vegas" } },
];
const watch = buildWatchList(candidates, { byFods: (id) => RATES[id], resolved: { "name:jack anderson": 1 } });

describe("who is watched", () => {
  it("links each candidate to MLB's id, one entry a player with Gwinnett's tag first", () => {
    expect(watch.watched.map((w) => w.mlbam).sort()).toEqual([608841, 650633, 678906, 680574, 681252, 701762, 837677].sort());
    const kurtz = watch.watched.find((w) => w.mlbam === 701762)!;
    expect(kurtz.tags.map((t) => t.kind)).toEqual(["gwinnett", "deadline"]);
    expect(who(kurtz)).toBe("Nick Kurtz (Gwinnett 26-man, 1B; also deadline target, Las Vegas)");
    expect(who(watch.watched.find((w) => w.mlbam === 650633)!)).toBe("Michael King (bid target)");
    expect(watch.unresolved).toEqual([{ name: "Zander Mueth", fodsId: "f-nobody", key: "fods:f-nobody", tag: { kind: "gwinnett", status: "minors", positions: ["SP"] }, mlbTeam: "PIT" }]);
  });

  it("takes a name search's one clear hit only", () => {
    const hits = [
      { id: 571970, fullName: "Max Muncy", active: true, orgId: 119 },
      { id: 691777, fullName: "Max Muncy", active: true, orgId: 133 },
    ];
    expect(pickSearchHit(hits, "Max Muncy")).toBeNull();
    expect(pickSearchHit(hits, "Max Muncy", 133)).toBe(691777);
    expect(pickSearchHit([{ id: 700400, fullName: "Matt Ager", active: true }], "Matt Ager")).toBe(700400);
    expect(pickSearchHit([{ id: 1, fullName: "Elvis Andrus", active: false }, { id: 2, fullName: "Elvis Andrus", active: true }], "Elvis Andrus")).toBe(2);
    expect(pickSearchHit([], "Zander Mueth")).toBeNull();
  });

  it("reads Kyle's settings over the defaults", () => {
    const c = parseNewsConfig({ pushMinPriority: 4, roles: { hitter: { absentGames: 4 } }, extra: [{ name: "Jackson Chourio", note: "trade idea" }, { bad: 1 }] });
    expect(c.pushMinPriority).toBe(4);
    expect(c.roles.hitter).toEqual({ ...DEFAULT_NEWS_CONFIG.roles.hitter, absentGames: 4 });
    expect(c.roles.windowDays).toBe(21);
    expect(c.extra).toEqual([{ name: "Jackson Chourio", note: "trade idea" }]);
  });
});

/* ------------------------------------------------------------ a read ------------------------------------------------------------ */

const SEASON = { start: "2026-03-25", end: "2026-09-27" };
const baseInput = (over: Partial<BaseballNewsInput>): BaseballNewsInput => ({
  now: new Date("2026-07-11T16:30:00Z"),
  slot: "morning",
  config: DEFAULT_NEWS_CONFIG,
  season: SEASON,
  watch,
  transactions: july,
  clubs,
  mlbTeamId,
  windows: { transactions: { start: "2026-07-08", end: "2026-07-11" } },
  missed: [],
  resolved: {},
  ...over,
});

describe("a read", () => {
  const first = buildBaseballNews(baseInput({}));

  it("tells each watched player's moves once, the farm's quiet ones included, MLB's re-posts folded", () => {
    const lines = first.items.map((i) => `${i.name}|${i.kind}|${i.priority}`);
    expect(lines).toEqual(
      expect.arrayContaining(["Matt McLain|il|4", "Nick Kurtz|il|4", "Joey Meneses|up|4", "Kai-Wei Teng|rehab|1", "Luis Delgado|lateral|1", "Jack Anderson|claimed|3"]),
    );
    // Kurtz's placement was posted Jul 10 and again Jul 11 ("retroactive to July 10"); Teng's rehab twice on Jul 10.
    expect(first.items.filter((i) => i.name === "Nick Kurtz")).toHaveLength(1);
    expect(first.items.filter((i) => i.name === "Kai-Wei Teng")).toHaveLength(1);
    expect(Object.keys(first.seen)).toEqual(expect.arrayContaining(["tx:931316:701762", "tx:926897:701762"]));
    // Loudest first, then Gwinnett's 26-man.
    expect(first.items[0]!.priority).toBe(4);
    expect(first.items.at(-1)!.priority).toBe(1);
    expect(first.lastMove["701762"]).toBe("2026-07-11");
  });

  it("adds what it means for Gwinnett", () => {
    const mclain = first.items.find((i) => i.name === "Matt McLain")!;
    expect(mclain.note).toBe("The 8:30 AM lineup run proposes his FODS IL move for your Approve.");
    const kurtz = first.items.find((i) => i.name === "Nick Kurtz")!;
    expect(kurtz.note).toContain("He is in a trade offer the agent may pitch");
    expect(first.items.find((i) => i.name === "Joey Meneses")!.note).toBe("The 8:30 AM call-up check weighs bringing him up on FODS.");
  });

  it("sends one summary on its first read, then only what is new", () => {
    expect(first.first).toBe(true);
    expect(first.push!.title).toBe("Gwinnett news watch is on");
    expect(first.push!.body).toMatch(/^Watching 7 players: 5 on Gwinnett and 2 targets\./);
    expect(first.push!.body).toContain("No MLB id for 1: Zander Mueth.");
    const again = buildBaseballNews(baseInput({ previous: first, now: new Date("2026-07-11T23:00:00Z"), slot: "afternoon" }));
    expect(again.first).toBe(false);
    expect(again.items).toEqual([]);
    expect(again.push).toBeUndefined();
    expect(again.recent.length).toBe(first.items.length);
    expect(again.sections.find((s) => s.id === "new")!.lines).toEqual(["Nothing new since the last read."]);
  });

  it("forgets what is older than keepDays", () => {
    const later = buildBaseballNews(baseInput({ previous: first, transactions: [], now: new Date("2026-08-20T16:30:00Z") }));
    expect(later.recent).toEqual([]);
    expect(Object.keys(later.seen)).toEqual([]);
  });

  it("tells a bid target's real-life signing with a word on the bid", () => {
    const n = buildBaseballNews(baseInput({ transactions: december, now: new Date("2026-12-02T17:30:00Z"), previous: { ...first, items: [], recent: [], seen: {} } }));
    const king = n.items.find((i) => i.name === "Michael King")!;
    expect(king).toMatchObject({ kind: "signed", priority: 3, headline: "signed with San Diego Padres" });
    expect(king.note).toBe("He is on your bid list (bid on an answer): weigh this before you approve his bid.");
    expect(n.push!.title).toBe("Michael King: signed with San Diego Padres");
    expect(n.inSeason).toBe(false);
  });
});

/* ------------------------------------------------------------ ESPN ------------------------------------------------------------ */

const espnRow = (over: Partial<EspnMlbInjury>): EspnMlbInjury => ({ athleteId: "1", name: "Matt McLain", team: "CIN", status: "Day-To-Day", date: "2026-07-09T18:00:00.000Z", injury: "Left Calf Strain", comment: "McLain left Tuesday's game.", ...over });

describe("ESPN's injury list", () => {
  it("matches by name, the club deciding between namesakes", () => {
    const rows = parseEspnMlbInjuries(fixture("news-espn-injuries-2026-12-16.json"))!;
    const lad: Watched = { mlbam: 571970, name: "Max Muncy", tags: [] };
    const where = new Map<number, MlbWhere & { orgId?: number }>([[571970, { level: "none", forty: false }]]);
    expect(matchEspn(rows, [lad], where, mlbTeamId).size).toBe(1); // no club for him: the one name decides
    where.set(571970, { level: "mlb", teamId: 119, forty: true, orgId: 119 });
    expect(matchEspn(rows, [lad], where, mlbTeamId).size).toBe(0); // ESPN's Max Muncy is the Athletics'
    const ath: Watched = { mlbam: 691777, name: "Max Muncy", tags: [] };
    where.set(691777, { level: "minors", teamId: 400, forty: true, orgId: 133 });
    expect([...matchEspn(rows, [lad, ath], where, mlbTeamId).keys()]).toEqual([691777]);
    expect(espnLine({ status: "Out", injury: "Left Knee Surgery", returnDate: "2027-02-15" }, "2026-12-17")).toBe("Out, left knee surgery; ESPN expects him back about Feb 15 2027");
  });

  it("takes the first read as the baseline, then tells new, changed and cleared players", () => {
    const quiet = baseInput({ transactions: [], now: new Date("2026-07-09T16:30:00Z") });
    const base = buildBaseballNews({ ...quiet, espn: [espnRow({})] });
    expect(base.items).toEqual([]);
    expect(base.espn["680574"]).toMatchObject({ status: "Day-To-Day" });
    const worse = buildBaseballNews({ ...quiet, previous: base, now: new Date("2026-07-12T16:30:00Z"), espn: [espnRow({ status: "10-Day-IL", date: "2026-07-11T20:00:00.000Z", returnDate: "2026-07-25" })] });
    expect(worse.items).toHaveLength(1);
    expect(worse.items[0]).toMatchObject({ kind: "hurt", priority: 4, headline: "ESPN: Day-To-Day → 10-Day-IL, left calf strain; ESPN expects him back about Jul 25", source: "espn" });
    const cleared = buildBaseballNews({ ...quiet, previous: worse, now: new Date("2026-07-27T16:30:00Z"), espn: [] });
    expect(cleared.items.map((i) => [i.kind, i.headline])).toEqual([["hurt-off", "off ESPN's injury list (was 10-Day-IL, left calf strain)"]]);
    // Not read this time: the last state carries over and nothing is told.
    const missed = buildBaseballNews({ ...quiet, previous: worse, now: new Date("2026-07-13T16:30:00Z"), missed: [{ what: "ESPN's injury list", error: "403" }] });
    expect(missed.items).toEqual([]);
    expect(missed.espn["680574"]!.status).toBe("10-Day-IL");
    expect(missed.sections.find((s) => s.id === "missed")!.lines).toEqual(["ESPN's injury list: 403"]);
  });

  it("holds a read where most watched players left ESPN's list at once, and rings a long injury once (audit B-58)", () => {
    const quiet = baseInput({ transactions: [], now: new Date("2026-07-09T16:30:00Z") });
    const ids = quiet.watch.watched.slice(0, 3).map((w) => String(w.mlbam));
    expect(ids).toHaveLength(3);
    const state = (date: string) => ({ athleteId: "9", status: "60-Day-IL", date, injury: "Elbow" });
    // Three watched players on the list in the last read, the oldest note months old.
    const before = { ...buildBaseballNews({ ...quiet, espn: [espnRow({})] }), espn: Object.fromEntries(ids.map((id, i) => [id, { ...state("2026-03-01T18:00:00.000Z"), athleteId: String(i + 1) }])) };
    const outage = buildBaseballNews({ ...quiet, previous: before, now: new Date("2026-07-10T16:30:00Z"), espn: [] });
    expect(outage.items).toEqual([]);
    expect(outage.espnHeld).toBe(true);
    expect(Object.keys(outage.espn).sort()).toEqual([...ids].sort());
    expect(outage.missed).toEqual([{ what: "ESPN's injury list", error: "3 of the 3 watched players on it left at once: held until the next read" }]);
    // The list is back at the next read: nobody is new, nobody rings again.
    const rows = ids.map((id, i) => {
      const w = quiet.watch.watched.find((x) => String(x.mlbam) === id)!;
      return espnRow({ athleteId: String(i + 1), name: w.name, ...(w.mlbTeam ? { team: w.mlbTeam } : {}), status: "60-Day-IL", date: "2026-03-01T18:00:00.000Z", injury: "Elbow" });
    });
    const back = buildBaseballNews({ ...quiet, previous: outage, now: new Date("2026-07-11T16:30:00Z"), espn: rows });
    expect(back.items).toEqual([]);
    expect(back.espnHeld).toBeUndefined();
    // Still empty at the next read: a real mass return, told one read late.
    const real = buildBaseballNews({ ...quiet, previous: outage, now: new Date("2026-07-11T16:30:00Z"), espn: [] });
    expect(real.items.map((i) => i.kind)).toEqual(["hurt-off", "hurt-off", "hurt-off"]);
    // A months-old injury told today is remembered by the day it was told, and while ESPN still lists it.
    const matched = Object.keys(back.espn);
    const fresh = buildBaseballNews({ ...quiet, previous: { ...back, espn: {} }, now: new Date("2026-07-12T16:30:00Z"), espn: rows });
    expect(fresh.items.filter((i) => i.kind === "hurt")).toHaveLength(matched.length);
    for (const i of fresh.items) expect(fresh.seen[i.key]).toBe("2026-07-12");
    const again = buildBaseballNews({ ...quiet, previous: { ...fresh, espn: {} }, now: new Date("2026-09-30T16:30:00Z"), espn: rows });
    expect(again.items).toEqual([]);
    expect(Object.keys(again.seen)).toEqual(expect.arrayContaining(fresh.items.map((i) => i.key)));
  });

  it("joins ESPN's note to MLB's IL line of the same read instead of telling it twice", () => {
    const quiet = baseInput({ transactions: [], now: new Date("2026-07-09T16:30:00Z") });
    const base = buildBaseballNews({ ...quiet, espn: [] });
    const n = buildBaseballNews({ ...baseInput({}), previous: base, espn: [espnRow({ status: "10-Day-IL", date: "2026-07-10T21:00:00.000Z", comment: "The Reds placed McLain on the IL." })] });
    const mclain = n.items.filter((i) => i.name === "Matt McLain");
    expect(mclain).toHaveLength(1);
    expect(mclain[0]!.kind).toBe("il");
    expect(mclain[0]!.detail).toContain("ESPN: The Reds placed McLain on the IL.");
  });
});

/* ------------------------------------------------------------ roles ------------------------------------------------------------ */

let pk = 1;
const game = (day: string, teamId: number, lineup: number[], starter?: number): MlbGame => ({
  gamePk: pk++,
  start: `${day}T23:05:00Z`,
  officialDate: day,
  gameType: "R",
  status: "final",
  detailedState: "Final",
  doubleHeader: "N",
  gameNumber: 1,
  startTimeTbd: false,
  away: { teamId, abbr: "X", lineup, ...(starter ? { probable: { id: starter, name: "S" } } : {}) },
  home: { teamId: 999, abbr: "Y", lineup: [9001, 9002, 9003, 9004, 9005, 9006, 9007, 9008, 9009] },
});
const dayN = (n: number) => new Date(Date.UTC(2026, 5, 1 + n)).toISOString().slice(0, 10); // Jun 1 + n
const others = [11, 12, 13, 14, 15, 16, 17, 18];

describe("roles from box scores", () => {
  const hitter: Watched = { mlbam: 10, name: "Every Day", side: "H", tags: [{ kind: "gwinnett", status: "active", positions: ["CF"] }] };
  const where = new Map<number, MlbWhere>([[10, { level: "mlb", teamId: 144, forty: true }]]);
  const rules = DEFAULT_NEWS_CONFIG.roles;
  const read = (today: string, games: MlbGame[], previous: Record<string, RoleState> = {}, lastMove: Record<string, string> = {}) => readRoles({ today, watched: [hitter], where, games, pitching: new Map(), previous, lastMove, rules });

  it("reads an everyday hitter, asks when he misses three straight, and tells a lost job", () => {
    const starting = Array.from({ length: 14 }, (_, i) => game(dayN(i), 144, [10, ...others]));
    const r1 = read(dayN(14), starting);
    expect(r1.roles["10"]).toMatchObject({ role: "everyday", evidence: "started 14 of his club's last 14 games" });
    expect(r1.items).toEqual([]); // the first read is the baseline
    const out3 = [...starting, ...[14, 15, 16].map((i) => game(dayN(i), 144, [19, ...others]))];
    const r2 = read(dayN(17), out3, r1.roles);
    expect(r2.roles["10"]!.role).toBe("everyday"); // the absence is the news, not a demotion
    expect(r2.items).toEqual([{ key: "absent:10:2026-06-14", mlbam: 10, kind: "absent", day: dayN(17), headline: "out of the lineup 3 straight games (last start Jun 14), with no IL move: hurt or benched?", source: "box scores" }]);
    // Sitting most days for two more weeks: 6 of his club's 21 games, at or under the bench line (0.30). (While the
    // last 3 games are all absences the role holds: the absence is told, the job read again once he starts.)
    const benched = [...out3, ...Array.from({ length: 14 }, (_, i) => game(dayN(17 + i), 144, i % 7 === 6 ? [10, ...others] : [19, ...others]))];
    const r3 = read(dayN(31), benched, r2.roles);
    expect(r3.roles["10"]!.role).toBe("bench");
    expect(r3.items.map((i) => [i.kind, i.headline])).toEqual([["role", "lost his starting job: on the bench: started 6 of his club's last 21 games"]]);
  });

  it("reads only games after his last roster move", () => {
    const starting = Array.from({ length: 14 }, (_, i) => game(dayN(i), 144, i < 7 ? [19, ...others] : [10, ...others]));
    // Called up on Jun 7: 7 club games since, under the 10 a role needs.
    expect(read(dayN(14), starting, {}, { "10": dayN(6) }).roles["10"]).toBeUndefined();
  });

  it("keeps a dead band so a share near a line does not flip", () => {
    const h = rules.hitter;
    expect(hitterRole(undefined, 8, 10, h)).toBe("everyday");
    expect(hitterRole("everyday", 6, 10, h)).toBe("everyday");
    expect(hitterRole("everyday", 4, 10, h)).toBe("part-time");
    expect(hitterRole("bench", 4, 10, h)).toBe("bench");
    expect(hitterRole("bench", 5, 10, h)).toBe("part-time");
    expect(roleHeadline("part-time", "everyday")).toBe("starting every day now");
    expect(roleHeadline("setup", "bullpen")).toBeUndefined();
  });

  it("reads a pitcher's role from his appearances", () => {
    const p = rules.pitcher;
    const a = (date: string, x: Partial<MlbAppearance> = {}): MlbAppearance => ({ date, started: false, saves: 0, holds: 0, finished: false, outs: 3, ...x });
    expect(pitcherRole(undefined, [a("2026-06-01", { started: true }), a("2026-06-06", { started: true })], "2026-06-10", p)).toBe("rotation");
    expect(pitcherRole("rotation", [a("2026-06-01", { started: true }), a("2026-06-12"), a("2026-06-14")], "2026-06-16", p)).toBe("bullpen");
    expect(pitcherRole("setup", [a("2026-06-01", { holds: 1 }), a("2026-06-03", { saves: 1, finished: true }), a("2026-06-05", { saves: 1, finished: true })], "2026-06-07", p)).toBe("closer");
    expect(pitcherRole("closer", [a("2026-06-01", { saves: 1 }), a("2026-06-03", { holds: 1 }), a("2026-06-05", { holds: 1 }), a("2026-06-07"), a("2026-06-09")], "2026-06-11", p)).toBe("setup");
    expect(roleHeadline("rotation", "closer")).toBe("out of the rotation and closing");
  });

  it("puts a closer change on the page and in other pushes, not a push of its own", () => {
    const closer: Watched = { mlbam: 20, name: "New Closer", side: "P", tags: [{ kind: "gwinnett", status: "active", positions: ["RP"] }] };
    const games = Array.from({ length: 12 }, (_, i) => game(dayN(i), 144, others));
    const apps: MlbAppearance[] = [1, 4, 7, 10].map((i) => ({ date: dayN(i), started: false, saves: i > 3 ? 1 : 0, holds: i > 3 ? 0 : 1, finished: i > 3, outs: 3 }));
    const n = buildBaseballNews({
      ...baseInput({ transactions: [], now: new Date(`${dayN(12)}T16:30:00Z`) }),
      watch: { watched: [closer], unresolved: [] },
      previous: { ...buildBaseballNews(baseInput({ transactions: [], watch: { watched: [closer], unresolved: [] } })), roles: { "20": { role: "setup", since: dayN(0), evidence: "" } } },
      where: new Map([[20, { level: "mlb", teamId: 144, forty: true }]]),
      games,
      pitching: new Map([[20, apps]]),
    });
    expect(n.items.map((i) => [i.kind, i.priority, i.headline.split(":")[0]])).toEqual([["closer", 2, "now closing"]]);
    expect(n.push).toBeUndefined();
    expect(n.sections.find((s) => s.id === "roles")!.lines[0]).toMatch(/^New Closer \(Gwinnett 26-man, RP\): the closer since Jun 13/);
  });
});

/* ------------------------------------------------------------ the push ------------------------------------------------------------ */

describe("the push", () => {
  const item = (name: string, priority: 1 | 2 | 3 | 4, headline: string): NewsItem => ({ key: name, mlbam: 1, name, who: `${name} (Gwinnett 26-man)`, tags: [], kind: "il", day: "2026-07-10", headline, source: "mlb", priority });

  it("rings for the loud items, names the first, counts the quiet ones", () => {
    const p = newsPush([item("Matt McLain", 4, "to the 10-day IL, left calf strain"), item("Nick Kurtz", 3, "to the 10-day IL, right thumb sprain"), item("Kai-Wei Teng", 1, "on a rehab assignment")], DEFAULT_NEWS_CONFIG)!;
    expect(p.title).toBe("Gwinnett news: McLain to the 10-day IL and 1 more");
    expect(p.body).toBe(["• Matt McLain (Gwinnett 26-man): to the 10-day IL, left calf strain.", "• Nick Kurtz (Gwinnett 26-man): to the 10-day IL, right thumb sprain.", "Also 1 smaller item on the news page."].join("\n"));
    expect(p.priority).toBe(4);
    expect(newsPush([item("Kai-Wei Teng", 2, "rehab")], DEFAULT_NEWS_CONFIG)).toBeUndefined();
  });

  it("caps the lines", () => {
    const many = Array.from({ length: 11 }, (_, i) => item(`Player ${i}`, 3, "optioned to Gwinnett Stripers (Triple-A)"));
    const p = newsPush(many, DEFAULT_NEWS_CONFIG)!;
    expect(p.body.split("\n")).toHaveLength(9);
    expect(p.body.split("\n").at(-1)).toBe("…and 3 more.");
  });
});

describe("a club change no move explained", () => {
  it("is told from MLB's rosters as a safety net", () => {
    const quiet = baseInput({ transactions: [], now: new Date("2026-12-10T17:00:00Z") });
    const before = buildBaseballNews({ ...quiet, where: new Map([[650633, { level: "none", forty: false }]]) });
    const after = buildBaseballNews({ ...quiet, previous: before, now: new Date("2026-12-11T17:00:00Z"), where: new Map([[650633, { level: "minors", teamId: 135, forty: true }]]) });
    expect(after.items.map((i) => [i.name, i.kind, i.headline])).toEqual([["Michael King", "signed", "now with San Diego Padres; MLB's rosters show it, no transaction posted yet"]]);
    const settled: BaseballNews = buildBaseballNews({ ...quiet, previous: after, now: new Date("2026-12-12T17:00:00Z"), where: new Map([[650633, { level: "minors", teamId: 135, forty: true }]]) });
    expect(settled.items).toEqual([]);
  });
});
