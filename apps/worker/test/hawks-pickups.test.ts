/**
 * The Hawks' pickups in the worker (Kyle, Dec 7 2026: "Auto NBA waivers: picks up and drops players within your rules,
 * which while tanking means young upside, not wins"): in shadow the night's offer is journaled and nothing else; at
 * approve it waits on Kyle's to-do with one push, never twice; an approved offer is sent through FODS's own form and
 * confirmed from My Offers; nothing is sent without the Approve. On PGlite, with FODS's real pages of Dec 6
 * (`RecordedBrowser`: nothing reaches FODS).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FA_OFFER_SUBMIT_URL, MY_OFFERS_URL, RecordedBrowser, offerFormUrl, parseFreeAgentsPage, parseMyOffers } from "@fa/connector-fods";
import { type Policy, loadPolicy } from "@fa/autopilot";
import { DEFAULT_PICKUP_POLICY } from "@fa/planner";
import { actions, applyDecision, autopilotDecisions, exceptions, leagues, snapshots, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { and, eq } from "drizzle-orm";
import { PICKUP_POOL_KIND, executePickupsSubmitted, offerRows, pickupOutcomePush, offerStatusLines, pickupCandidates, pickupRoster, planPickupRun } from "../src/lib/hawks-pickups";

const root = join(import.meta.dirname, "..", "..", "..");
const fx = (f: string) => readFileSync(join(root, "fixtures/hawks/fods", f), "utf8");
const poolPage = fx("free-agents-2026-12-06.html");
const formPage = fx("fa-offer-new-2026-12-06-phillips.html");
const myOffers = fx("my-offers-2026-12-06.html");
const PHILLIPS = "90cbfabf-06e5-458b-a804-41c2210c1715";
const policyFile = JSON.parse(readFileSync(join(root, "leagues/autopilot.json"), "utf8")) as Policy;
const withTier = (tier: string): Policy => {
  const p = structuredClone(policyFile);
  (p.leagues.hawks!.tiers as Record<string, string>).fa_offer = tier;
  return loadPolicy(p);
};

type Db = Awaited<ReturnType<typeof openMemoryDb>>["db"];
let n = 0;
const snap = (db: Db, kind: string, at: string, payload: Record<string, unknown>) =>
  db.insert(snapshots).values({ id: `s${++n}`, leagueId: "hawks", source: "test", kind, periodKey: at.slice(0, 10), fetchedAt: new Date(at), sha256: "x", payload });
const NOW = new Date("2026-12-07T07:30:00Z");

const cap = { bands: { floor: 140_000_000, softCap: 154_647_000, luxuryTax: 200_428_000, apron1: 209_015_000, apron2: 221_978_000 } } as never;
/** FODS's My Team of Sat Dec 5, 11:39 PM PST: 14 of 15, $2.15M over the tax line. */
const myTeam = { page: { payroll: 202_578_270, space: { luxuryTax: -2_150_270 }, capacity: { "15-MAN ROSTER": { max: 15, used: 14 } } } };
const contracts = {
  cards: [
    { name: "Darryn Peterson", unit: "g-league", competeValue: 1_400, keeper: true, salary: 9_000_000, years: [{ season: "2026-27", salary: 9_000_000 }] },
    { name: "Kyle Kuzma", unit: "active", competeValue: 576, salary: 35_000_000, years: [{ season: "2026-27", salary: 35_000_000 }, { season: "2027-28", salary: 35_000_000, kind: "cap-hold" }] },
  ],
};
const route = (games: number) => ({ route: "g-league", open: games >= 82 ? "no" : "check", text: games >= 82 ? `G-League claim (bids from $1k, 24 hours on WordPress): ${games} NBA games (82 or more); 6 G-League spots open` : `G-League claim: ${games} NBA games`, cite: "" });
const pick = (id: string, name: string, age: number, competeValue: number, games: number, wouldStart = false) => ({ id, name, positions: ["F"], age, competeValue, perGame: 6.7, wouldStart, windowGain: 1.2, routes: [route(games)] });
const freeAgents = { lists: { feePerMillion: 3.3, stash: [pick("06cdf", "Julian Phillips", 23, 353, 219), pick("076ub", "Tobi Lawal", 24, 327, 8)], helpNow: [pick("05g3q", "Gabe Vincent", 31, 31, 199, true)] } };
const pool = { readAt: "2026-12-07T06:45:00Z", pool: parseFreeAgentsPage(poolPage), offers: parseMyOffers(myOffers) };

async function setup(automation: Record<string, string> = { fa_offer: "recommend" }) {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation } as never });
  await snap(h.db, "fods-my-team", "2026-12-06T07:39:21Z", myTeam);
  await snap(h.db, "hawks-contracts", "2026-12-06T07:40:11Z", contracts);
  await snap(h.db, "hawks-free-agents", "2026-12-07T07:20:00Z", freeAgents);
  await snap(h.db, PICKUP_POOL_KIND, pool.readAt, pool);
  return h;
}
const offers = (db: Db) => db.select().from(actions).where(and(eq(actions.leagueId, "hawks"), eq(actions.type, "fa_offer")));
const deps = (over: Record<string, unknown> = {}) => ({ now: NOW, cap, policy: DEFAULT_PICKUP_POLICY, notify: async () => undefined, ...over });

describe("the pickups' inputs", () => {
  it("takes the lists' players with FODS's pool rows, and the G-League line from the route's games", () => {
    const c = pickupCandidates(freeAgents as never, pool);
    expect(c.map((x) => [x.name, x.gleagueRoute, x.fods?.id])).toEqual([
      ["Julian Phillips", "no", PHILLIPS],
      ["Tobi Lawal", "check", "29af8f2a-a889-4b82-b1b8-f802ad41896d"],
      ["Gabe Vincent", "no", undefined],
    ]);
  });

  it("reads the roster and payroll from My Team, the dead money from the contracts board (holds left out)", () => {
    const r = pickupRoster(myTeam.page, contracts.cards, cap, 3.3, 2027);
    expect(r).toMatchObject({ main: { used: 14, max: 15 }, payroll: 202_578_270, apron1: 209_015_000 });
    expect(r?.players).toEqual([{ name: "Kyle Kuzma", competeValue: 576, salary: 35_000_000, owed: 35_000_000 }]);
  });

  it("an agency's answer is news once; the summer's finalized offers are not", () => {
    expect(offerStatusLines(pool.offers, new Set())).toEqual([]);
    const signed = { playerId: PHILLIPS, name: "Julian Phillips", status: "FINALIZED", years: 2, starting: 2_449_421, submitted: "Dec 07 05:10", offerId: "o1" };
    const lines = offerStatusLines([signed], new Set());
    expect(lines.map((l) => l.text)).toEqual(["Julian Phillips signed (2 yrs at $2,449,421). FODS bills the league fee on the payroll it adds: pay it within 48 hours."]);
    expect(offerStatusLines([signed], new Set(lines.map((l) => l.id)))).toEqual([]);
  });
});

describe("the nightly run", () => {
  it("the committed policy has offers on Kyle's Approve (his card, Dec 6 2026)", () => {
    expect(policyFile.leagues.hawks!.tiers.fa_offer).toBe("approve");
    expect("waive" in policyFile.leagues.hawks!.tiers).toBe(false);
  });

  it("in shadow: journals the offer, makes no row, sends no push", async () => {
    const { db, close } = await setup();
    try {
      const pushes: unknown[] = [];
      const r = await planPickupRun(db, deps({ autopilot: withTier("shadow"), notify: async (p: unknown) => void pushes.push(p) }));
      expect(r.plan?.offers.map((o) => o.player)).toEqual(["Julian Phillips"]);
      expect(r.verdicts).toEqual([{ player: "Julian Phillips", outcome: "log" }]);
      expect(await offers(db)).toEqual([]);
      expect(pushes).toEqual([]);
      const journal = await db.select().from(autopilotDecisions);
      expect(journal.map((j) => [j.kind, j.tier, j.outcome, j.subject])).toEqual([["fa_offer", "shadow", "log", "Offer Julian Phillips the minimum (2 yrs)"]]);
    } finally {
      await close();
    }
  });

  it("at approve: the offer waits on Kyle's to-do with one push, and never twice", async () => {
    const { db, close } = await setup();
    try {
      const pushes: Array<{ title: string }> = [];
      const armed: string[] = [];
      const d = deps({ autopilot: withTier("approve"), notify: async (p: { title: string }) => void pushes.push(p), arm: async (id: string) => void armed.push(id) });
      await planPickupRun(db, d);
      const rows = await offers(db);
      expect(rows.map((a) => [a.status, (a.payload as { player: string }).player])).toEqual([["awaiting_approval", "Julian Phillips"]]);
      expect(armed).toEqual([rows[0]!.id]);
      expect(pushes.map((p) => p.title)).toEqual(["Hawks pickups: 1 offer to approve"]);
      await planPickupRun(db, { ...d, now: new Date(NOW.getTime() + 3_600_000) });
      expect(await offers(db)).toHaveLength(1);
      expect(pushes).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("each push is tried on its own, and an answered offer is marked told only once its push went (audit BUG-013)", async () => {
    const { db, close } = await setup();
    try {
      const signed = { playerId: PHILLIPS, name: "Julian Phillips", status: "FINALIZED", years: 2, starting: 2_449_421, submitted: "Dec 07 05:10", offerId: "o1" };
      await snap(db, PICKUP_POOL_KIND, "2026-12-07T06:50:00Z", { ...pool, readAt: "2026-12-07T06:50:00Z", offers: [...pool.offers, signed] });
      const tried: string[] = [];
      const sent: string[] = [];
      let failing = new Set(["Hawks pickups: 1 offer to approve", "Hawks pickups: 1 offer answered"]);
      const notify = async (p: { title: string }) => {
        tried.push(p.title);
        if (failing.has(p.title)) throw new Error("every channel failed");
        sent.push(p.title);
      };
      const d = deps({ autopilot: withTier("approve"), notify });
      // Both pushes fail: the second is still tried, and the answer is not marked told.
      await planPickupRun(db, d);
      expect(tried).toEqual(["Hawks pickups: 1 offer to approve", "Hawks pickups: 1 offer answered"]);
      expect(sent).toEqual([]);
      // The next run: the plan push fails again, the answer's push goes this time.
      failing = new Set(["Hawks pickups: 1 offer to approve"]);
      await planPickupRun(db, { ...d, now: new Date(NOW.getTime() + 3_600_000) });
      expect(sent).toEqual(["Hawks pickups: 1 offer answered"]);
      // Told once: never again.
      failing = new Set();
      await planPickupRun(db, { ...d, now: new Date(NOW.getTime() + 2 * 3_600_000) });
      expect(sent.filter((t) => /answered/.test(t))).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("plans no offer on a My Team read over two days old, says so once, and offers again after the next read (audit R-09)", async () => {
    const { db, close } = await setup();
    try {
      const pushes: Array<{ title: string; body: string }> = [];
      // Sat Dec 5's My Team, Tue Dec 8 2 AM PST: the pool is fresh, the roster and payroll are not.
      const late = new Date("2026-12-08T10:00:00Z");
      const d = deps({ now: late, autopilot: withTier("approve"), notify: async (p: { title: string; body: string }) => void pushes.push(p) });
      const r = await planPickupRun(db, d);
      expect(r.plan?.offers).toEqual([]);
      expect(r.plan?.notes[0]).toMatch(/FODS's My Team was last read Sat, Dec 5, 11:39 PM PST, over two days ago: no offer is planned/);
      expect(await offers(db)).toEqual([]);
      expect(pushes.map((p) => p.title)).toEqual(["Hawks pickups: no offers until My Team is read"]);
      await planPickupRun(db, { ...d, now: new Date(late.getTime() + 3_600_000) });
      expect(pushes).toHaveLength(1);
      await snap(db, "fods-my-team", new Date(late.getTime() + 2 * 3_600_000).toISOString(), myTeam);
      await planPickupRun(db, { ...d, now: new Date(late.getTime() + 3 * 3_600_000) });
      expect((await offers(db)).map((a) => (a.payload as { player: string }).player)).toEqual(["Julian Phillips"]);
    } finally {
      await close();
    }
  });

  it("an offer still waiting on Kyle's Approve counts as open: the next night proposes no second one until it lapses (audit D-14)", async () => {
    const { db, close } = await setup();
    try {
      const d = deps({ autopilot: withTier("approve") });
      await planPickupRun(db, d);
      expect((await offers(db)).map((a) => a.status)).toEqual(["awaiting_approval"]);
      expect(await offerRows(db, NOW, new Date(pool.readAt))).toMatchObject({ open: 1 });
      // The next night, 20 hours on, the ask still waits: it holds the one open offer (and its roster spot).
      const next = await planPickupRun(db, { ...d, now: new Date(NOW.getTime() + 20 * 3_600_000) });
      expect(next.plan?.notes.join(" ")).toMatch(/1 offer already open or waiting on your Approve \(at most 1 at a time\)/);
      // Once the 30 hours to approve are gone it holds nothing.
      expect(await offerRows(db, new Date(NOW.getTime() + 31 * 3_600_000), new Date(pool.readAt))).toMatchObject({ open: 0 });
    } finally {
      await close();
    }
  });

  it("the Stop button turns it back into a log", async () => {
    const { db, close } = await setup();
    try {
      const { pauses } = await import("@fa/db");
      await db.insert(pauses).values({ id: "p1", leagueId: null, actionType: null, reason: "Stop", createdBy: "kyle:site" } as never);
      const r = await planPickupRun(db, deps({ autopilot: withTier("approve") }));
      expect(r.verdicts).toEqual([{ player: "Julian Phillips", outcome: "log" }]);
      expect(await offers(db)).toEqual([]);
    } finally {
      await close();
    }
  });

  it("an approved offer is sent through FODS's form and confirmed from My Offers; nothing goes without the Approve", async () => {
    const { db, close } = await setup();
    try {
      // The raise is on the ask and in the row (audit D-24), sent as written: a flat second year here.
      await planPickupRun(db, deps({ autopilot: withTier("approve"), policy: { ...DEFAULT_PICKUP_POLICY, raisePct: 0 } }));
      const [row] = await offers(db);
      expect(row!.payload).toMatchObject({ years: 2, finalYearOption: "team", raisePct: 0 });
      expect((row!.explanation as { text: string }).text).toMatch(/the minimum, 2 years with a team option, a 0% raise in year two/);
      const opened = myOffers.replace("<tbody>", `<tbody><tr><td><a href="/nba/player/${PHILLIPS}">Julian Phillips</a></td><td><span class="tc-tag">PENDING</span></td><td>2yr</td><td>$2,449,421</td><td>$5,021,313</td><td>Dec 07 05:10</td><td><a href="/nba/offers/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee">VIEW</a></td></tr>`);
      const browser = new RecordedBrowser({ [MY_OFFERS_URL]: myOffers, [offerFormUrl(PHILLIPS)]: formPage }, (url, _b, pages) => {
        if (url === FA_OFFER_SUBMIT_URL) pages.set(MY_OFFERS_URL, opened);
      });
      // Not approved yet: nothing runs.
      expect(await executePickupsSubmitted(db, { browser: () => browser, now: NOW })).toEqual([]);
      expect(browser.posts).toEqual([]);
      await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site", note: "Approve" });
      const r = await executePickupsSubmitted(db, { browser: () => browser, now: NOW });
      expect(r).toMatchObject([{ actionId: row!.id, outcome: "confirmed", posted: true }]);
      expect(browser.posts).toHaveLength(1);
      expect(browser.posts[0]!.body).toMatchObject({ exception_used: "Min", starting_salary: "2449421", years: "2", final_year_option: "team", raise_pct: "0" });
      const [after] = await offers(db);
      expect(after!.status).toBe("confirmed");
    } finally {
      await close();
    }
  });

  it("an offer FODS took although Kyle's Reject landed under the send keeps the row cancelled and is told (audit B-06)", async () => {
    const { db, close } = await setup();
    try {
      await planPickupRun(db, deps({ autopilot: withTier("approve") }));
      const [row] = await offers(db);
      const opened = myOffers.replace("<tbody>", `<tbody><tr><td><a href="/nba/player/${PHILLIPS}">Julian Phillips</a></td><td><span class="tc-tag">PENDING</span></td><td>2yr</td><td>$2,449,421</td><td>$5,021,313</td><td>Dec 07 05:10</td><td><a href="/nba/offers/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee">VIEW</a></td></tr>`);
      const fods = new RecordedBrowser({ [MY_OFFERS_URL]: myOffers, [offerFormUrl(PHILLIPS)]: formPage }, (url, _b, pages) => {
        if (url === FA_OFFER_SUBMIT_URL) pages.set(MY_OFFERS_URL, opened);
      });
      await transition(db, { actionId: row!.id, from: "awaiting_approval", to: "submitted", actor: "kyle:site", note: "Approve" });
      // His Reject lands inside the send: the form goes through, the confirm is refused.
      const reject = async (url: string) => {
        if (url === FA_OFFER_SUBMIT_URL) await applyDecision(db, { actionIds: [row!.id], decision: "reject", actor: "kyle:site" });
      };
      const racing = {
        get: (u: string) => fods.get(u),
        postJson: async (u: string, b: unknown) => (await reject(u), fods.postJson(u, b)),
        postForm: async (u: string, f: Record<string, string>, enc: "multipart" | "urlencoded") => (await reject(u), fods.postForm(u, f, enc)),
      };
      const [r] = await executePickupsSubmitted(db, { browser: () => racing, now: NOW });
      expect(fods.posts).toHaveLength(1);
      expect(r).toMatchObject({ actionId: row!.id, outcome: "skipped", posted: true, afterEnd: "cancelled" });
      expect(r!.note).toMatch(/^An offer to Julian Phillips went through on FODS although its row was cancelled/);
      expect((await offers(db))[0]!.status).toBe("cancelled");
      const raised = await db.select().from(exceptions).where(eq(exceptions.kind, "wrote-after-end"));
      expect(raised).toHaveLength(1);
      expect(raised[0]).toMatchObject({ actionId: row!.id, blocks: false });
      expect(pickupOutcomePush(r!, "Julian Phillips")).toEqual({ title: "Hawks pickups: the offer to Julian Phillips went through although it was cancelled", body: r!.note });
    } finally {
      await close();
    }
  });
});
