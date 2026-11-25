/**
 * The League tab's free agents: a thumbs-up drafts the post for the route Kyle picks as a by-hand `contract` row (on
 * the to-do, Done / Skip), once; a closed route drafts nothing; the liked player leaves the lists' buttons.
 */
import { describe, expect, it } from "vitest";
import { actions, leagues, transition } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import type { FreeAgentPick } from "@fa/planner/nba-free-agents";
import { eq } from "drizzle-orm";
import { draftableRoutes, likeFreeAgent, likedFreeAgents, signingDrafts, starterLineText } from "../lib/free-agents";

const pick = (over: Partial<FreeAgentPick> = {}): FreeAgentPick => ({
  id: "0abcd",
  name: "Young Guard",
  positions: ["G"],
  nbaTeam: "MEM",
  age: 21,
  perGame: 14.2,
  ros: 900,
  nowGain: 1.25,
  wouldStart: false,
  competeValue: 1500,
  windowGain: 0.8,
  routes: [
    { route: "two-way", open: "check", text: "two-way", cite: "CBA Pg. 3-4" },
    { route: "g-league", open: "check", text: "G-League claim", cite: "CBA Pg. 4" },
    { route: "standard", open: "yes", text: "standard", cite: "CBA Pg. 7-8" },
  ],
  best: "g-league",
  flags: [],
  ...over,
});

describe("the stash list's starter line", () => {
  it("says when it comes from a partial league map", () => {
    expect(starterLineText({ starterLine: 1712.4 })).toBe(" (the starter line: 1,712)");
    expect(starterLineText({ starterLine: 1712.4, starterLinePartial: { read: 24, of: 30 } })).toBe(" (the starter line: 1,712, from a partial league map: 24 of 30 teams read)");
    expect(starterLineText({})).toBe("");
  });
});

describe("a thumbs-up on a free agent", () => {
  it("drafts the post for the route picked, on the to-do by hand, once", async () => {
    const { db, close } = await openMemoryDb();
    await db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
    expect(draftableRoutes(pick())).toEqual(["g-league", "two-way", "standard"]);
    const r = await likeFreeAgent(db, { leagueId: "hawks", pick: pick(), route: "g-league", myName: "Atlanta Hawks", season: 2027, date: "2026-10-28" });
    expect(r).toMatchObject({ ok: true, text: "Bid on Young Guard (g-league claim): post it on WordPress: the draft is on your to-do and on the League tab." });
    const [row] = await db.select().from(actions).where(eq(actions.id, r.actionId!));
    expect(row).toMatchObject({ type: "contract", status: "alerted", payload: { freeAgent: "0abcd", route: "g-league" } });
    expect((row!.explanation as { draft: string }).draft).toMatch(/^G-League claim: Atlanta Hawks bid \$1,000 on Young Guard/);
    expect((row!.explanation as { todo: string }).todo).toBe("Post the bid on WordPress (24 hours), then tap Done.");
    expect((await likeFreeAgent(db, { leagueId: "hawks", pick: pick(), route: "g-league", myName: "Atlanta Hawks", season: 2027, date: "2026-10-28" })).text).toBe("Already on your to-do.");
    expect([...(await likedFreeAgents(db, "hawks"))]).toEqual(["0abcd"]);
    expect((await signingDrafts(db, "hawks")).map((d) => d.id)).toEqual([r.actionId]);
    // Skipped, then liked again: a fresh draft (it answered "Already on your to-do." with nothing on it).
    await transition(db, { actionId: r.actionId!, from: "alerted", to: "cancelled", actor: "kyle:site", note: "skipped" });
    const again = await likeFreeAgent(db, { leagueId: "hawks", pick: pick(), route: "g-league", myName: "Atlanta Hawks", season: 2027, date: "2026-10-28" });
    expect(again.text).toMatch(/Drafted again: you skipped the earlier one\.$/);
    expect((await signingDrafts(db, "hawks")).map((d) => d.id)).toEqual([again.actionId]);
    // A route the CBA closes for him is refused.
    const closed = pick({ id: "0vet", routes: [{ route: "two-way", open: "no", text: "", cite: "" }, { route: "standard", open: "yes", text: "", cite: "" }], best: "standard" });
    expect(await likeFreeAgent(db, { leagueId: "hawks", pick: closed, route: "two-way", myName: "Atlanta Hawks", season: 2027, date: "2026-10-28" })).toEqual({ ok: false, text: "Two-way is not open for Young Guard; nothing was drafted." });
    await close();
  });
});
