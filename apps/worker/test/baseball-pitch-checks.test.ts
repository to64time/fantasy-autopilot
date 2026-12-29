/**
 * Gwinnett's last check before a pitch goes out as Kyle (the Dec 27 2026 audit, BUG-004): a named player definitely
 * gone from the side that gives him, or a post in that DM after the draft, closes the row unsent; "not known" sends.
 */
import { describe, expect, it } from "vitest";
import { snapshots } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { baseballPitchCheck, staleBaseballPitchReason, type TeamRead } from "../src/lib/baseball-pitch-checks";
import type { PitchPayload } from "../src/lib/pitch-send";

const DRAFT = new Date("2027-01-05T18:00:00Z");
const payload: PitchPayload = { channel: "slack-dm", to: "U0JAXOWN1", toUser: "U0JAXOWN1", toName: "Jax (Dan)", teamId: "jax-id", team: "Jacksonville Jumbo Shrimp", text: "Would you do Kyle Stowers for Jordan Lawlar?", ideaKey: "k1", give: ["Kyle Stowers"], get: ["Jordan Lawlar"], workspace: "T0AAA" };
const team = (t: string, names: string[], teamId?: string): TeamRead => ({ team: t, ...(teamId ? { teamId } : {}), names: new Set(names.map((n) => n.toLowerCase())) });
const mine = team("Gwinnett Stripers", ["Kyle Stowers", "Pete Alonso"]);
const jax = team("Jacksonville Jumbo Shrimp", ["Jordan Lawlar", "Max Muncy"], "jax-id");
const msg = (at: string, more: Record<string, unknown> = {}) => ({ id: `D0JAXDM01:${Date.parse(at) / 1000}`, channelId: "D0JAXDM01", userId: "U0JAXOWN1", ts: String(Date.parse(at) / 1000), at, text: "not trading him", ...more });

describe("staleBaseballPitchReason", () => {
  it("sends when nothing changed, and when nothing is known", () => {
    expect(staleBaseballPitchReason({ payload, createdAt: DRAFT }, {})).toBeUndefined();
    expect(staleBaseballPitchReason({ payload, createdAt: DRAFT }, { mineBefore: mine, mineAfter: { ...mine, readAt: "x" }, leagueBefore: [jax], leagueAfter: { teams: [jax], readAt: "x" } })).toBeUndefined();
  });
  it("stops a pitch whose player left either side", () => {
    const traded = { teams: [team("Jacksonville Jumbo Shrimp", ["Max Muncy"], "jax-id"), team("Durham Bulls", ["Jordan Lawlar"], "dur")], readAt: "2027-01-06T16:00:00Z" };
    expect(staleBaseballPitchReason({ payload, createdAt: DRAFT }, { leagueBefore: [jax], leagueAfter: traded })).toBe("Jordan Lawlar is no longer on Jacksonville Jumbo Shrimp's roster (now Durham Bulls) in FODS's read of 2027-01-06T16:00:00Z");
    expect(staleBaseballPitchReason({ payload, createdAt: DRAFT }, { mineBefore: mine, mineAfter: { ...team("Gwinnett Stripers", ["Pete Alonso"]), readAt: "2027-01-06T16:00:00Z" } })).toMatch(/^Kyle Stowers is no longer on your roster/);
    // A team the newer read did not have (or carried from an older day) is not known.
    expect(staleBaseballPitchReason({ payload, createdAt: DRAFT }, { leagueBefore: [jax], leagueAfter: { teams: [], readAt: "x" } })).toBeUndefined();
  });
  it("stops a pitch once the owner, or Kyle, posted in that DM after the draft", () => {
    const dms = [{ id: "D0JAXDM01", kind: "dm" as const, userId: "U0JAXOWN1" }];
    expect(staleBaseballPitchReason({ payload, createdAt: DRAFT }, { messages: [msg("2027-01-05T17:00:00.000Z")], dms })).toBeUndefined();
    expect(staleBaseballPitchReason({ payload, createdAt: DRAFT }, { messages: [msg("2027-01-05T19:00:00.000Z")], dms })).toBe("Jax (Dan) posted in that DM at 2027-01-05T19:00:00.000Z after this was drafted");
    expect(staleBaseballPitchReason({ payload, createdAt: DRAFT }, { messages: [msg("2027-01-05T19:00:00.000Z", { userId: "U0KYLE001" })], dms })).toMatch(/^you posted in that DM/);
    // Without the directory, the owner's own post in a DM still counts; another DM of Kyle's does not.
    expect(staleBaseballPitchReason({ payload, createdAt: DRAFT }, { messages: [msg("2027-01-05T19:00:00.000Z")] })).toMatch(/posted in that DM/);
    expect(staleBaseballPitchReason({ payload, createdAt: DRAFT }, { messages: [msg("2027-01-05T19:00:00.000Z", { channelId: "D0OTHER01", userId: "U0KYLE001" })], dms })).toBeUndefined();
  });
});

describe("baseballPitchCheck on stored reads", () => {
  it("reads the desk, the league rosters and the Slack batches around the draft", async () => {
    const { db, close } = await openMemoryDb();
    let n = 0;
    const snap = (kind: string, at: Date, p: Record<string, unknown>) => db.insert(snapshots).values({ id: `s${++n}`, leagueId: null, source: "test", kind, periodKey: "x", fetchedAt: at, sha256: `x${n}`, payload: p });
    const players = (names: string[]) => names.map((name) => ({ name }));
    await snap("baseball-league-rosters", new Date(DRAFT.getTime() - 86_400_000), { readAt: "a", teams: [{ team: "Jacksonville Jumbo Shrimp", teamId: "jax-id", players: players(["Jordan Lawlar"]) }] });
    await snap("baseball-league-rosters", new Date(DRAFT.getTime() + 3_600_000), { readAt: "2027-01-05T19:00:00Z", teams: [{ team: "Jacksonville Jumbo Shrimp", teamId: "jax-id", players: players(["Max Muncy"]) }] });
    expect(await baseballPitchCheck(db)(payload, { createdAt: DRAFT })).toMatch(/^Jordan Lawlar is no longer on Jacksonville/);
    await close();
    const h = await openMemoryDb();
    n = 0;
    const snap2 = (kind: string, at: Date, p: Record<string, unknown>) => h.db.insert(snapshots).values({ id: `t${++n}`, leagueId: null, source: "test", kind, periodKey: "x", fetchedAt: at, sha256: `y${n}`, payload: p });
    await snap2("baseball-slack-messages", new Date(DRAFT.getTime() - 3_600_000), { messages: [], conversations: [{ id: "D0JAXDM01", kind: "dm", userId: "U0JAXOWN1" }] });
    expect(await baseballPitchCheck(h.db)(payload, { createdAt: DRAFT })).toBeUndefined();
    await snap2("baseball-slack-messages", new Date(DRAFT.getTime() + 3_600_000), { messages: [msg("2027-01-05T18:30:00.000Z", { userId: "U0KYLE001" })] });
    expect(await baseballPitchCheck(h.db)(payload, { createdAt: DRAFT })).toMatch(/^you posted in that DM/);
    await h.close();
  });
});
