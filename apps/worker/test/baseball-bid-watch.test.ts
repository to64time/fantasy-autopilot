/**
 * The rival bid watch in the worker (Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct";
 * his card "Up to 20% past, vs Jacksonville"; docs/BASEBALL-BID-WATCH.md): the morning's moves run reads the league's
 * bid history beside the pending bids, withdraws an untapped ask another team's bid has passed for a new one, saves the
 * watch and books the end-game pass; a pass between mornings runs only while a target is live, once a slot; the executor
 * sends a bid past the walk-away only within Kyle's allowance and only over the rival it names. On PGlite, with FODS's
 * real pages of Dec 10-16 2026 rewritten for the auctions (`RecordedBrowser`: nothing reaches FODS).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LoginRequiredError, RecordedBrowser, baseballBidHistoryUrl, baseballFreeAgentListUrl, baseballFreeAgentsUrl, baseballPendingBidsUrl, baseballPlayerUrl, baseballPageState, parseBaseballRoster, submitBaseballBid } from "@fa/connector-fods";
import { actions, exceptions, history, leagues, recordIntent, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { and, eq } from "drizzle-orm";
import { BASEBALL_BID_WATCH_KIND, BID_WATCH_ACTOR, bidWatchConfig } from "../src/lib/baseball-bid-watch";
import { runBidWatchPass, startBidWatchIfDue } from "../src/lib/baseball-bid-watch-pass";
import { bidPayloadProblem, executeBaseballSubmitted, offseasonMovesConfig, runBaseballMoves } from "../src/lib/baseball-moves";

const root = join(import.meta.dirname, "..", "..", "..");
const fx = (f: string) => readFileSync(join(root, "fixtures/baseball/fods", f), "utf8");
const fixturePlan = offseasonMovesConfig();
// The restructure is done in this story (FODS applied Woodruff's on Dec 16): the bids alone.
const plan = { ...fixturePlan, restructure: { ...fixturePlan.restructure!, decided: false } };
const config = bidWatchConfig();
const AAA = plan.fodsLeagueId;
const AROZARENA = "0a0a0a0a-1111-4222-8333-444444444444";
const JAX = "Jacksonville Jumbo Shrimp";
const ME = "Gwinnett Stripers";

const roster = fx("roster-gwinnett-2026-12-10.html");
const teamControl = fx("team-control-2026-12-10.html");
const noFreeAgents = "<html><body><main><h2>Free Agent Search</h2><p>No free agents found matching your criteria.</p></main></body></html>";
const arozarenaSearch = fx("moves/free-agents-aaa-abad-2026-12-11.html").replace(/cf15ef45-d7ed-4a64-8180-4bc499f1abb8/g, AROZARENA).replace(/Andelzon Abad/g, "Randy Arozarena");
const arozarenaPage = fx("moves/player-free-agent-2026-12-11.html").replace(/cf15ef45-d7ed-4a64-8180-4bc499f1abb8/g, AROZARENA).replace("Andelzon Abad <span class=\"milb-badge\">MiLB</span>", "Randy Arozarena").replace("<title>Andelzon Abad", "<title>Randy Arozarena");

type Bid = { team: string; years: number; aav: number; points: number; at: string };
const money = (n: number) => `$${n.toLocaleString("en-US")}`;
/** His page with these bids in its Bid History (FODS's markup). */
const withBids = (bids: Bid[]) =>
  arozarenaPage.replace(
    '<div id="game-log-section"',
    `<div class="bid-history-section"><details><summary><strong>Bid History (${bids.length} bids)</strong></summary><table><thead><tr><th>Team</th><th>Bid Points</th><th>Years</th><th>AAV</th><th>Date</th></tr></thead><tbody>${bids.map((b) => `<tr><td><span class="team-name-colored">${b.team}</span></td><td>${b.points.toFixed(2)}</td><td>${b.years}</td><td>${money(b.aav)}</td><td>${b.at.slice(0, 19)}</td></tr>`).join("")}</tbody></table></details></div><div id="game-log-section"`,
  );
/** AAA's pending bids with Arozarena's auction (FODS's markup of Dec 11, its rows replaced). */
const pendingPage = (high: Bid | undefined, endsAt: string) =>
  fx("moves/bids-pending-mlb-2026-12-11.html").replace(
    /<tbody>[\s\S]*<\/tbody>/,
    `<tbody>${high ? `<tr><td><a href="/player/${AROZARENA}"><strong>Randy Arozarena</strong></a></td><td>OF</td><td>AAA</td><td><span class="team-name-colored">${high.team}</span></td><td>${high.points.toFixed(2)}</td><td>${high.years}</td><td>${money(high.aav)}</td><td><span class="time-remaining" data-end="${Date.parse(endsAt) / 1000}">48h</span></td><td></td></tr>` : ""}</tbody>`,
  );
/** The league's bid history (FODS's markup of Dec 16, its rows replaced). */
const historyPage = (bids: Bid[]) =>
  fx("moves/bids-history-aaa-2026-12-16.html").replace(
    /<tbody>[\s\S]*<\/tbody>/,
    `<tbody>${bids.map((b) => `<tr><td><a href="/player/${AROZARENA}">Randy Arozarena</a></td><td>AAA</td><td>${b.team}</td><td>${b.points.toFixed(2)}</td><td>${b.years}</td><td>${money(b.aav)}</td><td>${b.at.slice(0, 19)}</td></tr>`).join("")}</tbody>`,
  );

const JAX_NIGHT: Bid = { team: JAX, years: 5, aav: 18_500_000, points: 111, at: "2027-01-02T06:00:00.000Z" }; // Jan 1, 10 PM PST
const JAX_NOON: Bid = { team: JAX, years: 5, aav: 18_680_000, points: 112.08, at: "2027-01-02T20:00:00.000Z" }; // Jan 2, noon PST
const plus48 = (b: Bid) => new Date(Date.parse(b.at) + 48 * 3_600_000).toISOString();

function market(bids: Bid[]) {
  const top = [...bids].sort((a, b) => b.points - a.points)[0];
  const pages: Record<string, string> = {
    [baseballPendingBidsUrl(AAA)]: pendingPage(top, top ? plus48(bids.at(-1)!) : "2027-01-01T00:00:00Z"),
    [baseballBidHistoryUrl(AAA)]: historyPage(bids),
    [baseballFreeAgentsUrl(AAA, "Randy Arozarena")]: arozarenaSearch,
    [baseballFreeAgentListUrl(AAA)]: noFreeAgents,
    [baseballPlayerUrl(AROZARENA)]: withBids(bids),
  };
  for (const b of plan.bids) if (b.player !== "Randy Arozarena") pages[baseballFreeAgentsUrl(AAA, b.player)] = noFreeAgents;
  return Object.assign(new RecordedBrowser(pages), { close: async () => undefined });
}

type Db = Awaited<ReturnType<typeof openMemoryDb>>["db"];
let n = 0;
const MORNING = new Date("2027-01-02T17:30:00Z"); // 9:30 AM PST

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "gwinnett", name: "Gwinnett Stripers", sport: "mlb", platform: "fods", settings: { automation: { fa_bid: "recommend", restructure: "recommend" } } as never });
  await h.db.insert(snapshots).values({ id: `s${++n}`, leagueId: null, source: "fods", kind: "baseball-desk-read", periodKey: "2027-01-02", fetchedAt: new Date("2027-01-02T16:45:00Z"), sha256: "x", payload: { readAt: "2027-01-02T16:45:00Z", myTeam: parseBaseballRoster(roster), windows: { "team-control": baseballPageState(teamControl) } } as never });
  return h;
}

/** Yesterday's ask on Arozarena at the plan's price, still waiting for Kyle's tap. */
async function untappedAsk(db: Db) {
  const r = await recordIntent(db, { leagueId: "gwinnett", period: { season: 2027, date: "2027-01-01" }, type: "fa_bid", payload: { player: "Randy Arozarena", fodsId: AROZARENA, years: 5, aav: 18_270_000, points: 109.62, maxAav: 18_860_000, source: "offseason" }, actor: "planner:baseball-offseason", approvalExpiresAt: new Date("2027-01-02T23:00:00Z") });
  await transition(db, { actionId: r.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
  return r.action.id;
}

const fa = (db: Db) => db.select().from(actions).where(and(eq(actions.leagueId, "gwinnett"), eq(actions.type, "fa_bid")));
type Push = { title: string; body: string; mode: string; actionId?: string; kind?: string };

describe("the morning run with the watch", () => {
  it("withdraws the ask Jacksonville's overnight bid passed, asks a point over it, saves the watch and books the end-game pass", async () => {
    const { db } = await setup();
    const old = await untappedAsk(db);
    const pushes: Push[] = [];
    const booked: Array<{ at: Date; key: string }> = [];
    const browser = market([JAX_NIGHT]);
    const r = await runBaseballMoves(db, { now: MORNING, plan, openFods: () => browser, notify: async (p) => void pushes.push(p), book: async (b) => void booked.push(b) });
    expect(browser.posts).toEqual([]);

    const rows = await fa(db);
    const was = rows.find((a) => a.id === old)!;
    expect(was.status).toBe("cancelled");
    expect((await history(db, old)).at(-1)).toMatchObject({ actor: BID_WATCH_ACTOR, note: "withdrawn: Jacksonville Jumbo Shrimp bid 111.00 points since: your 5y $18.27M (109.62) can no longer win" });
    const ask = rows.find((a) => a.id !== old)!;
    expect(ask.status).toBe("awaiting_approval");
    // A point over 111.00 at 5 years: $18.67M (112.02), inside the $18.86M walk-away.
    expect(ask.payload).toEqual({ player: "Randy Arozarena", fodsId: AROZARENA, years: 5, aav: 18_670_000, points: 112.02, maxAav: 18_860_000, source: "offseason", vs: { team: JAX, points: 111 }, endsAt: "2027-01-04T06:00:00.000Z" });
    // His auction ends after the usual 30 hours: the ask runs its 30 hours, and says when the auction ends (audit U-07).
    expect(ask.approvalExpiresAt).toEqual(new Date(MORNING.getTime() + 30 * 3_600_000));

    const approve = pushes.find((p) => p.mode === "approve")!;
    expect(approve).toMatchObject({ actionId: ask.id, title: "Gwinnett: bid on Randy Arozarena, 5y $18.67M, $93.35M in all (112.02 pts)" });
    expect(approve.body).toMatch(/Jacksonville Jumbo Shrimp holds 111\.00 points \(5y \$18\.50M\); this is a point over/);
    expect(approve.body).toMatch(/It replaces your untapped ask: Jacksonville Jumbo Shrimp bid 111\.00 points since/);
    expect(approve.body).toMatch(/His auction ends Sun, Jan 3, 10:00 PM PT; this ask lasts until then\. Reject means not at this price: he stays on the list, and you are asked again only if the price changes\./);
    // The first watch says it is on; the bid on Arozarena is the Approve push's, not repeated.
    const on = pushes.find((p) => p.kind === "baseball-bid-watch")!;
    expect(on.title).toBe("Gwinnett: the rival bid watch is on");
    expect(on.body).toMatch(/^Watching 7 targets in AAA: 1 live auction in the league, 1 on your targets\./);
    expect(on.body).not.toMatch(/bid on Randy Arozarena/);
    expect(on.body).toMatch(/A bid is on your to-do: Randy Arozarena\./);

    const [saved] = await db.select().from(snapshots).where(and(eq(snapshots.leagueId, "gwinnett"), eq(snapshots.kind, BASEBALL_BID_WATCH_KIND)));
    expect(saved!.periodKey).toBe("2027-01-02 morning");
    const w = saved!.payload as { live: Array<{ player: string; high: string }>; clock: { kind: string }; outcome: { supersede: Array<{ cancelled: boolean }> } };
    expect(w.live).toEqual([{ player: "Randy Arozarena", endsAt: "2027-01-04T06:00:00.000Z", high: JAX, mine: false }]);
    expect(w.clock.kind).toBe("rolling");
    expect(w.outcome.supersede).toEqual([expect.objectContaining({ cancelled: true })]);
    // Three hours before his auction's end (Jan 3, 10 PM PST): 7 PM.
    expect(booked).toEqual([{ at: new Date("2027-01-04T03:00:00.000Z"), key: "2027-01-03 end 2027-01-04T06:00:00.000Z", endsAt: "2027-01-04T06:00:00.000Z" }]);
    expect(r.watch).toMatchObject({ live: 1, superseded: 1, booked: "2027-01-03 end 2027-01-04T06:00:00.000Z" });
  });

  it("an ask on an auction that ends first runs out with it, and says when (audit U-07)", async () => {
    const { db } = await setup();
    // Jacksonville's bid at 4 AM PST: his auction ends Jan 4 at 4 AM PST (48 hours), and the morning asks a point over.
    const early: Bid = { ...JAX_NIGHT, at: "2027-01-02T12:00:00.000Z" };
    const morning = new Date("2027-01-03T17:30:00Z"); // Jan 3, 9:30 AM PST: 18.5 hours before the end
    await db.insert(snapshots).values({ id: `s${++n}`, leagueId: null, source: "fods", kind: "baseball-desk-read", periodKey: "2027-01-03", fetchedAt: new Date("2027-01-03T16:45:00Z"), sha256: "u7", payload: { readAt: "2027-01-03T16:45:00Z", myTeam: parseBaseballRoster(roster), windows: { "team-control": baseballPageState(teamControl) } } as never });
    const pushes: Push[] = [];
    await runBaseballMoves(db, { now: morning, plan, openFods: () => market([early]), notify: async (p) => void pushes.push(p) });
    const ask = (await fa(db)).find((a) => a.status === "awaiting_approval")!;
    expect(ask.approvalExpiresAt).toEqual(new Date(plus48(early)));
    expect(pushes.find((p) => p.mode === "approve")!.body).toMatch(/His auction ends Mon, Jan 4, 4:00 AM PT; this ask lasts until then/);
    // The row carries the end, so a lapse with the auction is told apart from one on Kyle (the planner's test).
    expect(ask.payload).toMatchObject({ endsAt: plus48(early) });
  });

  it("never withdraws an ask Kyle approved meanwhile, and asks nothing new for that player", async () => {
    const { db } = await setup();
    const old = await untappedAsk(db);
    await transition(db, { actionId: old, from: "awaiting_approval", to: "submitted", actor: "kyle:site", note: "Approve" });
    await runBaseballMoves(db, { now: MORNING, plan, openFods: () => market([JAX_NIGHT]), notify: async () => undefined });
    const rows = await fa(db);
    expect(rows.map((a) => [a.id === old, a.status])).toEqual([[true, "submitted"]]);
  });

  it("goes on without the watch when its settings are off", async () => {
    const { db } = await setup();
    const pushes: Push[] = [];
    const r = await runBaseballMoves(db, { now: MORNING, plan, watchConfig: null, openFods: () => market([JAX_NIGHT]), notify: async (p) => void pushes.push(p) });
    expect(r.watch).toBeUndefined();
    expect(pushes.map((p) => p.kind)).not.toContain("baseball-bid-watch");
    expect((await fa(db)).map((a) => (a.payload as { aav: number }).aav)).toEqual([18_670_000]);
  });
});

describe("a pass between mornings", () => {
  const PASS = new Date("2027-01-02T20:45:00Z"); // 12:45 PM PST

  it("starts only after the morning's run, while a target is live, at a slot not run", async () => {
    const { db } = await setup();
    const keys: string[] = [];
    const start = async (k: string) => void keys.push(k);
    expect(await startBidWatchIfDue(db, PASS, start, { plan: () => plan })).toBeUndefined();
    await runBaseballMoves(db, { now: MORNING, plan, openFods: () => market([JAX_NIGHT]), notify: async () => undefined });
    expect(await startBidWatchIfDue(db, new Date("2027-01-02T19:00:00Z"), start, { plan: () => plan })).toBeUndefined(); // 11 AM: no slot yet
    expect(await startBidWatchIfDue(db, PASS, start, { plan: () => plan })).toBe("baseball-bid-watch-2027-01-02 12:30");
    expect(keys).toEqual(["baseball-bid-watch-2027-01-02 12:30"]);
  });

  it("answers Jacksonville's noon raise the same day: the morning's ask withdrawn, a point over it in its place, once a slot", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { now: MORNING, plan, openFods: () => market([JAX_NIGHT]), notify: async () => undefined });
    const morningAsk = (await fa(db))[0]!;
    const pushes: Push[] = [];
    const browser = market([JAX_NIGHT, JAX_NOON]);
    const r = await runBidWatchPass(db, { now: PASS, slot: "12:30", plan, openFods: () => browser, notify: async (p) => void pushes.push(p), book: async () => undefined });
    expect(r).toMatchObject({ key: "2027-01-02 12:30", superseded: 1, live: 1 });
    expect(browser.posts).toEqual([]);
    const rows = await fa(db);
    expect(rows.find((a) => a.id === morningAsk.id)!.status).toBe("cancelled");
    const raise = rows.find((a) => a.status === "awaiting_approval")!;
    // A point over 112.08: $18.85M (113.10), inside the $18.86M walk-away.
    expect(raise.payload).toMatchObject({ aav: 18_850_000, points: 113.1, vs: { team: JAX, points: 112.08 } });
    expect(pushes).toEqual([expect.objectContaining({ mode: "approve", actionId: raise.id, title: "Gwinnett: bid on Randy Arozarena, 5y $18.85M, $94.25M in all (113.10 pts)" })]);
    expect(pushes[0]!.body).toMatch(/It replaces your untapped ask: Jacksonville Jumbo Shrimp bid 112\.08 points since: your 5y \$18\.67M \(112\.02\) can no longer win/);
    // The same slot again: nothing read.
    let opened = 0;
    const again = await runBidWatchPass(db, { now: new Date(PASS.getTime() + 600_000), slot: "12:30", plan, openFods: () => (opened++, market([JAX_NIGHT, JAX_NOON])), notify: async () => undefined });
    expect(again.skipped).toBe("the 12:30 pass ran");
    expect(opened).toBe(0);
  });

  it("a sign-in page opens FODS's sign-in hold with one push, and the pass says what clears it (audit BUG-027)", async () => {
    const { db } = await setup();
    await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
    await runBaseballMoves(db, { now: MORNING, plan, openFods: () => market([JAX_NIGHT]), notify: async () => undefined });
    const pushes: Push[] = [];
    const stopped = market([JAX_NIGHT]);
    stopped.get = async (url: string) => {
      throw new LoginRequiredError(url);
    };
    const r = await runBidWatchPass(db, { now: PASS, slot: "12:30", plan, openFods: () => stopped, notify: async (p) => void pushes.push(p) });
    expect(r.skipped).toMatch(/FODS asked for a sign-in, so the pass read nothing: the "FODS needs a sign-in" item on the to-do says what clears it/);
    expect(pushes.map((p) => p.title)).toEqual(["Hawks: FODS needs a sign-in"]);
    expect(pushes[0]!.body).toMatch(/Gwinnett's bid watch pass could not be read/);
    expect(await db.select().from(exceptions).where(eq(exceptions.kind, "fods-login-required"))).toHaveLength(1);
  });

  it("lets him go past the walk-away with no rival allowance, withdrawing the ask and saying so", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { now: MORNING, plan, openFods: () => market([JAX_NIGHT]), notify: async () => undefined });
    const pushes: Push[] = [];
    const far: Bid = { team: JAX, years: 5, aav: 19_000_000, points: 114, at: "2027-01-02T20:00:00.000Z" };
    await runBidWatchPass(db, { now: PASS, slot: "12:30", plan, openFods: () => market([JAX_NIGHT, far]), notify: async (p) => void pushes.push(p) });
    expect((await fa(db)).map((a) => a.status)).toEqual(["cancelled"]);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ mode: "info", kind: "baseball-bid-watch" });
    expect(pushes[0]!.body).toMatch(/Jacksonville Jumbo Shrimp \(NL East\) bid on Randy Arozarena \(your primary\): 114\.00 points, 5y \$19\.00M, .*past your walk-away \$18\.86M.*: let go\./);
    expect(pushes[0]!.body).toMatch(/Withdrew the ask on Randy Arozarena: Jacksonville Jumbo Shrimp bid 114\.00 points since/);
  });

  it("never withdraws an ask because the pending bids did not read or read empty before his end (audit X-09)", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { now: MORNING, plan, openFods: () => market([JAX_NIGHT]), notify: async () => undefined });
    const ask = (await fa(db))[0]!;
    expect(ask.status).toBe("awaiting_approval");
    // FODS renamed the AAV column: the pending bids do not read, and nothing is planned on a guess.
    const withPending = (html: string) => {
      const b = market([JAX_NIGHT]);
      b.set(baseballPendingBidsUrl(AAA), html);
      return b;
    };
    const renamed = pendingPage(JAX_NIGHT, plus48(JAX_NIGHT)).replace("<th>AAV</th>", "<th>Avg Salary</th>");
    const pushes: Push[] = [];
    const r1 = await runBidWatchPass(db, { now: PASS, slot: "12:30", plan, openFods: () => withPending(renamed), notify: async (p) => void pushes.push(p) });
    expect(r1.skipped).toBe("the pending bids did not read: nothing planned this pass");
    expect(r1.missed).toEqual([expect.objectContaining({ page: "pending bids", error: expect.stringMatching(/no AAV column/) })]);
    expect(r1.live).toBe(1);
    // At 4:30 the page says "No pending bids found." while his auction (Jacksonville's bid, 48 hours) has a day and more to go.
    const r2 = await runBidWatchPass(db, { now: new Date("2027-01-03T00:45:00Z"), slot: "16:30", plan, openFods: () => withPending(fx("bids-pending-2026-12-10.html")), notify: async (p) => void pushes.push(p) });
    // The pass ran (the 12:30 one kept the morning's live list, since nothing said his auction closed) and withdrew nothing.
    expect(r2).toMatchObject({ key: "2027-01-02 16:30", superseded: 0 });
    expect((await fa(db)).map((a) => [a.id, a.status])).toEqual([[ask.id, "awaiting_approval"]]);
    expect(pushes.map((p) => p.body).join(" ")).not.toMatch(/auction closed|is moot/);
  });

  it("a booked end-game pass before the day's morning run stands on yesterday's plan and answers a late bid (audit R-16)", async () => {
    const { db } = await setup();
    await runBaseballMoves(db, { now: MORNING, plan, openFods: () => market([JAX_NIGHT]), notify: async () => undefined });
    const morningAsk = (await fa(db))[0]!;
    // Jan 3, 6 AM PST: Jacksonville bids again overnight; the end-game pass runs at 7 AM, before Jan 3's morning run.
    const late: Bid = { ...JAX_NOON, at: "2027-01-03T14:00:00.000Z" };
    const at = new Date("2027-01-03T15:00:00Z");
    const end = `2027-01-03 end ${plus48(late)}`;
    // A slot's pass still needs the day's morning run.
    expect((await runBidWatchPass(db, { now: at, slot: "12:30", plan, openFods: () => market([JAX_NIGHT, late]), notify: async () => undefined })).skipped).toBe("the morning's moves run comes first");
    const r = await runBidWatchPass(db, { now: at, end, plan, openFods: () => market([JAX_NIGHT, late]), notify: async () => undefined, book: async () => undefined });
    expect(r.skipped).toBeUndefined();
    expect(r).toMatchObject({ key: end, superseded: 1 });
    const rows = await fa(db);
    expect(rows.find((a) => a.id === morningAsk.id)!.status).toBe("cancelled");
    expect(rows.find((a) => a.status === "awaiting_approval")!.payload).toMatchObject({ aav: 18_850_000, points: 113.1, vs: { team: JAX, points: 112.08 } });
    // With no plan in the 30 hours, it does not run on a guess.
    expect((await runBidWatchPass(db, { now: new Date("2027-01-04T02:00:00Z"), end: "2027-01-03 end other", plan, openFods: () => market([JAX_NIGHT, late]), notify: async () => undefined })).skipped).toBe("no moves plan of the last 30 hours to stand on");
  });

  it("does not run without the morning's run or with nothing live", async () => {
    const { db } = await setup();
    expect((await runBidWatchPass(db, { now: PASS, plan, openFods: () => market([]), notify: async () => undefined })).skipped).toBe("the morning's moves run comes first");
    await runBaseballMoves(db, { now: MORNING, plan, openFods: () => market([]), notify: async () => undefined });
    let opened = 0;
    const r = await runBidWatchPass(db, { now: PASS, plan, openFods: () => (opened++, market([])), notify: async () => undefined });
    expect(r.skipped).toMatch(/no live auction/);
    expect(opened).toBe(0);
  });
});

describe("the executor and Kyle's stretch", () => {
  const target = fixturePlan.bids.find((b) => b.player === "Randy Arozarena")!; // walk-away $18.86M: 20% past is $22.63M
  const row = (aav: number, rival = JAX) => ({ player: "Randy Arozarena", fodsId: AROZARENA, years: 5, aav, points: 0, maxAav: 22_630_000, source: "offseason", stretch: { rival, walkAwayAav: target.walkAwayAav } });

  it("allows up to 20% past the plan's walk-away, only against Jacksonville, and none without the settings", () => {
    expect(bidPayloadProblem(row(20_000_000), fixturePlan, config)).toBeUndefined();
    expect(bidPayloadProblem(row(22_630_000), fixturePlan, config)).toBeUndefined();
    expect(bidPayloadProblem({ ...row(22_640_000), maxAav: 23_000_000 }, fixturePlan, config)).toMatch(/over the 20% stretch past the plan's walk-away \(\$22,630,000\)/);
    expect(bidPayloadProblem(row(20_000_000, "Durham Bulls"), fixturePlan, config)).toMatch(/covers Jacksonville Jumbo Shrimp, not Durham Bulls/);
    expect(bidPayloadProblem(row(20_000_000), fixturePlan)).toMatch(/did not read/);
    const { stretch: _s, ...plain } = row(20_000_000);
    expect(bidPayloadProblem(plain, fixturePlan, config)).toMatch(/over the plan's walk-away/);
  });

  it("sends a stretched bid only over Jacksonville, and every bid reads this offseason's history only", async () => {
    const { db } = await setup();
    const r = await recordIntent(db, { leagueId: "gwinnett", period: { season: 2027, date: "2027-01-02" }, type: "fa_bid", payload: row(19_090_000), actor: "planner:baseball-offseason", approvalExpiresAt: new Date("2027-01-03T23:00:00Z") });
    await transition(db, { actionId: r.action.id, from: "proposed", to: "awaiting_approval", actor: "notifier" });
    await transition(db, { actionId: r.action.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site", note: "Approve" });
    const inputs: Array<Parameters<typeof submitBaseballBid>[1]> = [];
    const out = await executeBaseballSubmitted(db, {
      browser: () => market([]),
      now: MORNING,
      watch: config,
      bid: async (_b, input) => {
        inputs.push(input);
        return { outcome: "failed", posted: false, reason: "test" };
      },
    });
    expect(out).toEqual([expect.objectContaining({ outcome: "failed" })]);
    expect(inputs).toEqual([expect.objectContaining({ player: "Randy Arozarena", aav: 19_090_000, onlyOver: JAX, since: "2026-12-12T10:25:00Z" })]);
    expect(config.rivals.myTeam.name).toBe(ME);
  });
});
