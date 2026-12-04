/**
 * The same-day refresh (build B, Kyle, Dec 3 2026: "Button + auto on trades", "2 a day", "Only if it touches my
 * offers"): which feed trades start a refresh and when not, Fantrax's lag, the push, and the read that runs it.
 */
import { describe, expect, it } from "vitest";
import type { LeagueTalk, OfferRow } from "@fa/planner";
import { leagues, readRequests, recentReadRequests, requestRead, snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { MY_TEAM_URL, RecordedBrowser } from "@fa/connector-fods";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { MAX_AUTO_REFRESHES, type RefreshState, afterSweep, autoRefresh, feedTrades, finishSweep, firstTipToday, loadRefreshState, planAutoRefresh, reflectedOn, refreshFailedState, refreshPushes } from "../src/lib/hawks-refresh";
import { type ReadDeps, runReadRequest } from "../src/lib/hawks-reads";

const GSW = "gsw0000000000000";
const POR = "por0000000000000";
const NOP = "r0rf6p3bmo1jpstj";
const ATL = "ey8ec4urmo1jpsti";

type Deal = LeagueTalk["teams"][number]["deals"][number];
const team = (teamId: string, name: string, deals: Deal[]) => ({ teamId, name, deals }) as unknown as LeagueTalk["teams"][number];
/** Both sides of a feed trade as League talk credits them; a side sending no player sends a pick. */
const tradeDeals = (postId: string, at: string, a: [string, string, string[]], b: [string, string, string[]]): Array<[string, string, Deal]> => {
  const give = a[2].join(", ") || "2027 2nd (POR)";
  const get = b[2].join(", ") || "2027 2nd (POR)";
  const text = `:left_right_arrow: *Trade* — ${a[1]} send ${give} to ${b[1]} for ${get}. /nba/trades`;
  return [
    [a[0], a[1], { at, postId, text, players: [...a[2], ...b[2]], type: "trade", summary: `Traded ${give} to ${b[1]} for ${get}`, sent: a[2] }],
    [b[0], b[1], { at, postId, text, players: [...a[2], ...b[2]], type: "trade", summary: `Traded ${get} to ${a[1]} for ${give}`, sent: b[2] }],
  ];
};
function talkOf(...trades: Array<Array<[string, string, Deal]>>): LeagueTalk {
  const byTeam = new Map<string, { name: string; deals: Deal[] }>();
  for (const t of trades) for (const [id, name, d] of t) byTeam.set(id, { name, deals: [...(byTeam.get(id)?.deals ?? []), d] });
  return { teams: [...byTeam].map(([id, t]) => team(id, t.name, t.deals)), posts: [] } as unknown as LeagueTalk;
}
const morant = tradeDeals("w1", "2026-12-03T20:00:00.000Z", [GSW, "Golden State Warriors", ["Spencer Jones", "Kelly Oubre Jr."]], [POR, "Portland Trail Blazers", ["Ja Morant"]]);
const harris = tradeDeals("w2", "2026-12-03T21:30:00.000Z", [NOP, "New Orleans Pelicans", ["Gary Harris"]], [POR, "Portland Trail Blazers", []]);
const third = tradeDeals("w3", "2026-12-03T22:10:00.000Z", [GSW, "Golden State Warriors", ["Moses Moody"]], [NOP, "New Orleans Pelicans", ["Jordan Hawkins"]]);

/** 2 PM PST on Dec 3. */
const two = new Date("2026-12-03T22:00:00Z");
const seeded = (): RefreshState => planAutoRefresh({ talk: talkOf(), now: new Date("2026-12-03T14:00:00Z"), busy: false }).state;

describe("the feed's trades", () => {
  it("one per post, both teams with what each sent, the line from the first team's side", () => {
    expect(feedTrades(talkOf(morant))).toEqual([
      {
        postId: "w1",
        at: "2026-12-03T20:00:00.000Z",
        line: "Golden State Warriors send Spencer Jones, Kelly Oubre Jr. to Portland Trail Blazers for Ja Morant",
        teams: [
          { teamId: GSW, name: "Golden State Warriors", sent: ["Spencer Jones", "Kelly Oubre Jr."] },
          { teamId: POR, name: "Portland Trail Blazers", sent: ["Ja Morant"] },
        ],
      },
    ]);
  });
});

describe("when the hourly read asks for a refresh", () => {
  it("marks the feed's trades seen on its first read, then refreshes for each new one, two a day, then waits for the night", () => {
    const first = planAutoRefresh({ talk: talkOf(morant), now: new Date("2026-12-03T21:00:00Z"), busy: false });
    expect(first.request).toBe(false);
    expect(first.state.trades.map((t) => t.status)).toEqual(["seen"]);
    const a = planAutoRefresh({ state: first.state, talk: talkOf(morant, harris), now: two, busy: false });
    expect(a).toMatchObject({ request: true, reason: expect.stringMatching(/^refresh 1 of 2 today for New Orleans Pelicans send Gary Harris to Portland Trail Blazers for 2027 2nd \(POR\)$/) });
    expect(a.state.trades.map((t) => t.status)).toEqual(["seen", "requested"]);
    const b = planAutoRefresh({ state: a.state, talk: talkOf(morant, harris, third), now: new Date("2026-12-03T23:00:00Z"), busy: false });
    expect(b.request).toBe(true);
    expect(b.state.auto).toBe(MAX_AUTO_REFRESHES);
    // A third trade the same day: no refresh; it waits for the nightly sweep (and pushes now if it touches an offer).
    const fourth = tradeDeals("w4", "2026-12-04T00:10:00.000Z", [POR, "Portland Trail Blazers", ["Deni Avdija"]], [GSW, "Golden State Warriors", ["Jonathan Kuminga"]]);
    const c = planAutoRefresh({ state: b.state, talk: talkOf(morant, harris, third, fourth), now: new Date("2026-12-04T00:42:00Z"), busy: false });
    expect(c).toMatchObject({ request: false, reason: expect.stringMatching(/^2 automatic refreshes today already: the nightly sweep reads/) });
    expect(c.state.trades.find((t) => t.postId === "w4")!.status).toBe("capped");
    // The next Pacific day counts from zero again.
    const fifth = tradeDeals("w5", "2026-12-04T19:00:00.000Z", [POR, "Portland Trail Blazers", ["Toumani Camara"]], [NOP, "New Orleans Pelicans", ["Herb Jones"]]);
    const d = planAutoRefresh({ state: c.state, talk: talkOf(morant, harris, third, fourth, fifth), now: new Date("2026-12-04T19:42:00Z"), busy: false });
    expect(d).toMatchObject({ request: true, state: { day: "2026-12-04", auto: 1 } });
  });

  it("not in the hour before Kyle's first tip-off, not while the nightly read is due, not while a refresh is asked for", () => {
    const state = seeded();
    const tip = new Date("2026-12-03T22:30:00Z");
    expect(planAutoRefresh({ state, talk: talkOf(harris), now: two, firstTip: tip, busy: false })).toMatchObject({ request: false, reason: expect.stringMatching(/^within the hour before the first tip-off, Thu, Dec 3, 2:30 PM PST/) });
    expect(planAutoRefresh({ state, talk: talkOf(harris), now: new Date("2026-12-03T22:31:00Z"), firstTip: tip, busy: false }).request).toBe(true);
    expect(planAutoRefresh({ state, talk: talkOf(harris), now: new Date("2026-12-04T06:42:00Z"), busy: false })).toMatchObject({ request: false, reason: expect.stringMatching(/^the nightly salary read and sweep are due/) });
    const busy = planAutoRefresh({ state, talk: talkOf(harris), now: two, busy: true });
    expect(busy).toMatchObject({ request: false, reason: expect.stringMatching(/^a refresh is already asked for/) });
    expect(busy.state.trades[0]!.status).toBe("pending");
  });

  it("a trade a league read started after is already covered (the nightly sweep, or a button's refresh)", () => {
    const p = planAutoRefresh({ state: seeded(), talk: talkOf(harris), now: two, sweptAt: new Date("2026-12-03T21:45:00Z"), busy: false });
    expect(p.request).toBe(false);
    expect(p.state.trades[0]).toMatchObject({ status: "covered", covered: { by: "nightly", at: "2026-12-03T21:45:00.000Z" } });
  });

  it("Kyle's first tip-off is the earliest of today's (Pacific) among his players", () => {
    const now = new Date("2026-12-03T18:00:00Z");
    expect(firstTipToday(["2026-12-04T03:00:00.000Z", undefined, "2026-12-04T00:30:00.000Z", "2026-12-05T00:00:00.000Z", "bad"], now)?.toISOString()).toBe("2026-12-04T00:30:00.000Z");
    expect(firstTipToday([undefined], now)).toBeUndefined();
  });
});

describe("whether Fantrax shows the trade", () => {
  const trade = feedTrades(talkOf(morant))[0]!;
  it("no: a sent player is still on the sending team; yes: none is and they are on the other side (suffixes aside)", () => {
    expect(reflectedOn(trade, { [GSW]: { players: [{ name: "Kelly Oubre" }, { name: "Stephen Curry" }] }, [POR]: { players: [{ name: "Spencer Jones" }] } })).toEqual({ reflected: false, notYet: ["Kelly Oubre Jr."] });
    expect(reflectedOn(trade, { [GSW]: { players: [{ name: "Ja Morant" }] }, [POR]: { players: [{ name: "Spencer Jones" }, { name: "Kelly Oubre" }] } })).toEqual({ reflected: true, notYet: [] });
  });
  it("unknown with nothing to check by: picks only, or names on neither roster (never guessed)", () => {
    expect(reflectedOn({ teams: [{ teamId: GSW, name: "G", sent: [] }, { teamId: POR, name: "P", sent: [] }] }, {})).toEqual({ notYet: [] });
    expect(reflectedOn(trade, { [GSW]: { players: [] }, [POR]: { players: [] } })).toEqual({ notYet: [] });
  });
});

describe("after a league read", () => {
  const requested = () => planAutoRefresh({ state: seeded(), talk: talkOf(morant), now: two, busy: false }).state;
  const stale = { [GSW]: { players: [{ name: "Kelly Oubre" }] }, [POR]: { players: [] } };
  const shown = { [GSW]: { players: [{ name: "Ja Morant" }] }, [POR]: { players: [{ name: "Spencer Jones" }, { name: "Kelly Oubre" }] } };

  it("a refresh before Fantrax shows the trade reads it once more; the second closes it", () => {
    const one = afterSweep(requested(), { sweptAt: new Date("2026-12-03T22:05:00Z"), by: "refresh", rosters: stale });
    expect(one.trades[0]).toMatchObject({ status: "pending", attempts: 1, covered: { by: "refresh", reflected: false, notYet: ["Kelly Oubre Jr."] } });
    const two_ = afterSweep(one, { sweptAt: new Date("2026-12-03T23:05:00Z"), by: "refresh", rosters: shown });
    expect(two_.trades[0]).toMatchObject({ status: "covered", attempts: 2, covered: { reflected: false }, last: { reflected: true } });
    // A trade posted after the read started is not covered by it.
    expect(afterSweep(requested(), { sweptAt: new Date("2026-12-03T19:00:00Z"), by: "refresh", rosters: shown }).trades[0]!.status).toBe("requested");
  });

  it("the nightly sweep closes what it covers, shown or not; a failed refresh puts its trades back to waiting", () => {
    expect(afterSweep(requested(), { sweptAt: new Date("2026-12-04T07:39:00Z"), by: "nightly", rosters: stale }).trades[0]).toMatchObject({ status: "covered", covered: { by: "nightly", reflected: false } });
    expect(refreshFailedState(requested(), two).trades[0]!.status).toBe("pending");
  });
});

/** An open conversation with New Orleans: Kyle offered Thybulle for Harris and their 2nds. */
const nopRow = (status: OfferRow["status"] = "open"): OfferRow =>
  ({
    thread: { key: "D0B2T71FS8L", teamId: NOP, teamName: "New Orleans Pelicans", channel: { id: "D0B2T71FS8L", kind: "dm" }, offers: [{ id: "s1", at: "2026-12-03T23:05:00.000Z", by: "me" }] },
    offer: { versions: [{ giveNames: ["Matisse Thybulle"], getNames: ["Gary Harris"], unresolvedPicks: [{ side: "get", text: "your 2nd rounders" }] }] },
    by: "me",
    status,
    move: "them",
    conflicts: [],
  }) as unknown as OfferRow;

describe("the push (only for a trade that touches an open offer)", () => {
  it("once, after the first read that covers it, with the offer and what the read found", () => {
    let s = planAutoRefresh({ state: seeded(), talk: talkOf(morant, harris), now: two, busy: false }).state;
    s = afterSweep(s, { sweptAt: new Date("2026-12-03T22:05:00Z"), by: "refresh", rosters: { [NOP]: { players: [{ name: "Gary Harris" }] }, [POR]: { players: [] } } });
    const p = refreshPushes(s, { rows: [nopRow()], myTeamId: ATL, now: new Date("2026-12-03T22:20:00Z") });
    expect(p.pushes).toHaveLength(1);
    expect(p.pushes[0]).toEqual({
      postId: "w2",
      title: "Trade by New Orleans Pelicans: your open offer",
      body: [
        "New Orleans Pelicans send Gary Harris to Portland Trail Blazers for 2027 2nd (POR) (Thu, Dec 3, 1:30 PM PST).",
        'Your open offer with New Orleans Pelicans: you offered Matisse Thybulle for Gary Harris + "your 2nd rounders" (Thu, Dec 3, 3:05 PM PST; their move).',
        "A refresh at Thu, Dec 3, 2:05 PM PST read Fantrax before it showed the trade (Gary Harris still with the old team): one more refresh at a later hourly read.",
      ].join("\n"),
      path: "/l/hawks/trades#offers",
    });
    expect(p.state.trades.find((t) => t.postId === "w2")!.pushed).toBe("2026-12-03T22:20:00.000Z");
    expect(refreshPushes(p.state, { rows: [nopRow()], myTeamId: ATL, now: two }).pushes).toEqual([]);
  });

  it("none for a closed offer, a trade with other teams, Kyle's own trade, or one only seen before the first read", () => {
    let s = planAutoRefresh({ state: seeded(), talk: talkOf(morant, harris), now: two, busy: false }).state;
    s = afterSweep(s, { sweptAt: new Date("2026-12-03T22:05:00Z"), by: "refresh", rosters: {} });
    expect(refreshPushes(s, { rows: [nopRow("dead")], now: two }).pushes).toEqual([]);
    expect(refreshPushes(s, { rows: [nopRow()], myTeamId: POR, now: two }).pushes).toEqual([]);
    const first = planAutoRefresh({ talk: talkOf(harris), now: two, busy: false }).state;
    expect(refreshPushes(first, { rows: [nopRow()], now: two }).pushes).toEqual([]);
  });

  it("a trade the day's refreshes cannot cover pushes at once, saying so", () => {
    const s: RefreshState = { day: "2026-12-03", auto: 2, trades: [], updatedAt: two.toISOString() };
    const capped = planAutoRefresh({ state: s, talk: talkOf(harris), now: two, busy: false }).state;
    const p = refreshPushes(capped, { rows: [nopRow()], now: two });
    expect(p.pushes[0]!.body).toMatch(/Not refreshed: the day's two automatic refreshes are used; tonight's sweep reads it \(or Refresh on the Trades page\)\.$/);
  });
});

describe("in the worker", () => {
  const root = new URL("../../../", import.meta.url).pathname;
  const myTeam = readFileSync(root + "fixtures/hawks/fods/my-team-2026-10-20.html", "utf8");
  async function setup() {
    const h = await openMemoryDb();
    await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    return h;
  }

  it("the hourly read seeds the list, asks for a refresh for a new trade, and the refresh's end closes it", async () => {
    const { db, close } = await setup();
    const asked: string[] = [];
    const request = async () => {
      const q = await requestRead(db, { leagueId: "hawks", kind: "league-refresh", by: "auto:slack-trade", now: two });
      asked.push(q.request.id);
      return { id: q.request.id, created: q.created };
    };
    expect(await autoRefresh(db, { now: new Date("2026-12-03T21:00:00Z"), talk: talkOf(morant), request })).toEqual({ note: "first read: 1 trade(s) in the feed marked seen" });
    const a = await autoRefresh(db, { now: two, talk: talkOf(morant, harris), request });
    expect(a).toMatchObject({ requestId: asked[0], note: expect.stringMatching(/^refresh 1 of 2 today/) });
    expect((await loadRefreshState(db))!.trades.map((t) => t.status)).toEqual(["seen", "requested"]);
    // An hour later the request is still running: nothing more is asked for.
    expect((await autoRefresh(db, { now: new Date("2026-12-03T22:42:00Z"), talk: talkOf(morant, harris), request })).requestId).toBeUndefined();
    const note = await finishSweep(db, { now: new Date("2026-12-03T22:50:00Z"), sweptAt: new Date("2026-12-03T22:02:00Z"), by: "refresh", rosters: { [NOP]: { players: [] }, [POR]: { players: [{ name: "Gary Harris" }] } } });
    expect(note).toBe("trades read: New Orleans Pelicans send Gary Harris to Portland Trail Blazers for 2027 2nd (POR) (on Fantrax)");
    expect((await loadRefreshState(db))!.trades[1]).toMatchObject({ status: "covered", attempts: 1, covered: { reflected: true } });
    // The 3:42 PM read changed nothing: no row for it.
    expect(await db.select().from(snapshots).where(eq(snapshots.kind, "hawks-refresh"))).toHaveLength(3);
    await close();
  });

  it("a league-refresh read: the salaries, then the sweep; a failure puts its trades back to waiting", async () => {
    const { db, close } = await setup();
    const swept: Date[] = [];
    const failed: Date[] = [];
    const deps = (sweep: ReadDeps["refresh"]): ReadDeps => ({
      now: () => two,
      openFods: () => Object.assign(new RecordedBrowser({ [MY_TEAM_URL]: myTeam }), { close: async () => undefined }),
      openFantrax: () => {
        throw new Error("not in this test");
      },
      sources: async () => {
        throw new Error("not in this test");
      },
      refresh: sweep,
    });
    const { request } = await requestRead(db, { leagueId: "hawks", kind: "league-refresh", by: "kyle:site", now: two });
    const r = await runReadRequest(db, request.id, deps({ sweep: async (now) => (swept.push(now), "league refreshed: 30 rosters read"), failed: async (now) => void failed.push(now) }));
    expect(r.status).toBe("done");
    expect(r.note).toMatch(/^My Team read \(payroll \$199\.447M.*; league refreshed: 30 rosters read$/);
    expect(swept).toEqual([two]);
    const again = await requestRead(db, { leagueId: "hawks", kind: "league-refresh", by: "auto:slack-trade", now: two });
    const f = await runReadRequest(db, again.request.id, deps({ sweep: async () => { throw new Error("Browserless could not open a browser"); }, failed: async (now) => void failed.push(now) }));
    expect(f).toMatchObject({ status: "failed", note: "Browserless could not open a browser" });
    expect(failed).toEqual([two]);
    expect((await recentReadRequests(db, "hawks", { kind: "league-refresh" })).map((x) => x.status)).toEqual(["failed", "done"]);
    expect((await db.select().from(readRequests)).length).toBe(2);
    await close();
  });
});
