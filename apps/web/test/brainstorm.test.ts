/**
 * The Hawks' Brainstorm page's buttons (Kyle, Oct 31 2026; docs/TRADE-BRAINSTORM.md): a thumbs-up on a version is a
 * by-hand `trade_propose` row on the to-do with the WordPress post and the Slack message drafted (the withheld salary
 * in both), once per day, plus an "up" reaction; a thumbs-down stores one reason the next night's ideas follow.
 */
import { describe, expect, it } from "vitest";
import { type LeagueSettings, actions, leagues, recordIntent } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { BrainstormIdea } from "@fa/planner/nba-brainstorm";
import { eq } from "drizzle-orm";
import { type BrainstormSnapshot, findVersion, likeBrainstormVersion, reactToBrainstorm } from "../lib/brainstorm";

const idea: BrainstormIdea = {
  key: "sell:kylekuzma:mia",
  kind: "sell",
  teamId: "mia",
  teamName: "Miami Heat",
  timeline: "contender",
  tags: ["contender"],
  focus: { id: "k1", name: "Kyle Kuzma" },
  versions: [
    { label: "ask", give: ["k1"], get: ["pick:2027|1|MIA", "pick:2028|1|MIA"], giveNames: ["Kyle Kuzma"], getNames: ["2027 1st (MIA)", "2028 1st (MIA)"], mePerGame: 2.1, mePerGameToday: 0.4, themPerGame: -0.3, salary: { verdict: "legal" } },
    { label: "expected", give: ["k1"], get: ["pick:2027|1|MIA", "j1"], giveNames: ["Kyle Kuzma"], getNames: ["2027 1st (MIA)", "Nikola Jovic"], withheld: { id: "k1", name: "Kyle Kuzma", amount: 15_000_000 }, mePerGame: 1.4, mePerGameToday: 0.2, themPerGame: 0.1, salary: { verdict: "unclear", note: "withholds $15.0M of Kyle Kuzma's year-1 salary: ask the commissioner" } },
  ],
  redTeam: ["Kyle Kuzma is worth 1250 lineup points this season."],
  rebuttal: "Stay the course.",
  notes: [],
  score: 1.45,
};
const snap: BrainstormSnapshot = {
  ideas: [idea],
  groups: { "trade-block": [], "apron-2": [], contender: [idea.key], "sells-for-picks": [idea.key] },
  snoozed: [],
  notes: [],
  date: "2026-10-30",
  generatedAt: "2026-10-31T06:40:00Z",
  myTeamId: "atl",
  myName: "Atlanta Hawks",
  rules: { weights: [0.5, 0.7, 0.9, 1, 1], untouchable: ["Darryn Peterson"], sell: { expiring: true, names: ["Cameron Thomas"] }, withhold: { maxShare: 0.5, flag: "ask-commissioner" }, maxPerSide: 3, perGroup: 3 },
  salaries: "FODS: My Team and the League Index (30 teams)",
};

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
  return h;
}

describe("the Brainstorm page's buttons", () => {
  it("finds a version by the idea's key and label, never by the form's players", () => {
    expect(findVersion(snap, idea.key, "expected")?.version.getNames).toEqual(["2027 1st (MIA)", "Nikola Jovic"]);
    expect(findVersion(snap, idea.key, "walk-away")).toBeUndefined();
    expect(findVersion(snap, "sell:nobody:mia", "ask")).toBeUndefined();
  });

  it("👍 on the same version the next night is the same draft, with that night's reaction (audit BUG-151)", async () => {
    const { db, close } = await setup();
    const { version } = findVersion(snap, idea.key, "expected")!;
    const first = await likeBrainstormVersion(db, { leagueId: "hawks", snap, idea, version, season: 2027 });
    const nextDay = new Date(new Date(`${snap.date}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
    const again = await likeBrainstormVersion(db, { leagueId: "hawks", snap: { ...snap, date: nextDay }, idea, version, season: 2027 });
    expect(again).toMatchObject({ ok: true, text: "Already on your to-do.", actionId: first.actionId });
    expect(await db.select().from(actions).where(eq(actions.leagueId, "hawks"))).toHaveLength(1);
    const [l] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, "hawks"));
    expect((l!.settings as LeagueSettings).tradeReactions?.map((r) => r.date)).toEqual([snap.date, nextDay]);
    await close();
  });

  it("👍 drafts the WordPress post and the Slack message on the to-do, withheld salary in both, once a day", async () => {
    const { db, close } = await setup();
    const { version } = findVersion(snap, idea.key, "expected")!;
    const r = await likeBrainstormVersion(db, { leagueId: "hawks", snap, idea, version, season: 2027, now: new Date("2026-10-31T16:00:00Z") });
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/Post on WordPress: Atlanta Hawks give Kyle Kuzma to Miami Heat for 2027 1st \(MIA\) and Nikola Jovic \(the expected version\)/);
    const [row] = await db.select().from(actions).where(eq(actions.leagueId, "hawks"));
    expect(row).toMatchObject({ type: "trade_propose", status: "alerted" });
    const e = row!.explanation as { draft: string; slackDraft: string; trade: { version: string } };
    expect(e.draft).toMatch(/Atlanta Hawks withhold \$15\.0M of Kyle Kuzma's year-1 salary \(CBA Pg\. 5; confirm with the commissioner/);
    expect(e.slackDraft).toBe("Would Kyle Kuzma help you? What about Kyle Kuzma for 2027 1st (MIA) + Nikola Jovic, with me keeping $15.0M of Kyle Kuzma's salary this season? Open to tweaks.");
    expect(e.trade.version).toBe("expected");
    expect((await likeBrainstormVersion(db, { leagueId: "hawks", snap, idea, version, season: 2027 })).text).toBe("Already on your to-do.");
    const [l] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, "hawks"));
    expect((l!.settings as LeagueSettings).tradeReactions).toMatchObject([{ key: idea.key, reason: "up", by: "kyle:site" }]);
    await close();
  });

  it("👎 stores one reason (a wrong player by name), once a day", async () => {
    const { db, close } = await setup();
    expect((await reactToBrainstorm(db, { leagueId: "hawks", snap, idea, reason: "wrong-player" })).ok).toBe(false);
    const r = await reactToBrainstorm(db, { leagueId: "hawks", snap, idea, reason: "wrong-player", player: "Nikola Jovic" });
    expect(r.text).toBe("Wrong player (Miami Heat, Kyle Kuzma): that player stays out of it next time, from tonight's brainstorm on.");
    expect((await reactToBrainstorm(db, { leagueId: "hawks", snap, idea, reason: "wrong-player", player: "Nikola Jovic" })).text).toBe("Already noted.");
    expect((await reactToBrainstorm(db, { leagueId: "hawks", snap, idea, reason: "not-now" })).text).toMatch(/hidden for 14 days/);
    const [l] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, "hawks"));
    expect((l!.settings as LeagueSettings).tradeReactions!.map((x) => [x.reason, x.player ?? ""])).toEqual([["wrong-player", "Nikola Jovic"], ["not-now", ""]]);
    await close();
  });
});

/**
 * A database holding the move `like` drafts as a row stranded in `proposed` (audit B-31: recorded, and the step to the
 * to-do never made). The row is copied from a scratch database where `like` ran, with no first step.
 */
async function stranded(like: (db: Awaited<ReturnType<typeof openMemoryDb>>["db"]) => Promise<{ actionId?: string }>, league: typeof leagues.$inferInsert) {
  const scratch = await openMemoryDb();
  await scratch.db.insert(leagues).values(league);
  const made = await like(scratch.db);
  const [row] = await scratch.db.select().from(actions).where(eq(actions.id, made.actionId!));
  await scratch.close();
  const h = await openMemoryDb();
  await h.db.insert(leagues).values(league);
  const r = await recordIntent(h.db, { leagueId: row!.leagueId, period: { season: Number(row!.periodKey.slice(0, 4)), date: row!.periodKey.slice(5) }, type: row!.type, payload: row!.payload, explanation: row!.explanation, actor: "kyle:site" });
  return { ...h, strandedId: r.action.id };
}

describe("a 👍 on a version whose step to the to-do never happened (audit B-31)", () => {
  it("puts the stranded row on the to-do, the same night or a later one", async () => {
    const { version } = findVersion(snap, idea.key, "expected")!;
    const nextDay = new Date(new Date(`${snap.date}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
    for (const date of [snap.date, nextDay]) {
      const like = (db: Awaited<ReturnType<typeof openMemoryDb>>["db"], on = snap.date) => likeBrainstormVersion(db, { leagueId: "hawks", snap: { ...snap, date: on }, idea, version, season: 2027 });
      const { db, close, strandedId } = await stranded(like, { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
      const r = await like(db, date);
      expect(r).toMatchObject({ ok: true, actionId: strandedId, text: expect.stringContaining("the drafts are on your to-do") });
      expect(await db.select({ id: actions.id, status: actions.status }).from(actions)).toEqual([{ id: strandedId, status: "alerted" }]);
      expect((await like(db, date)).text).toBe("Already on your to-do.");
      await close();
    }
  });
});
