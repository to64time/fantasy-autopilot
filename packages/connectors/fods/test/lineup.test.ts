/**
 * setLineup against recorded pages: posts only a legal, unlocked change; confirms only from the re-read;
 * never posts anywhere but the lineup submit path.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { assertAllowedWrite, ForbiddenWriteError, guarded, HAWKS_TEAM_ID, isSignInPage, lineupUrl, LINEUP_SUBMIT_URL, parseLineupPage, ReadOnlyFodsBrowserError, RecordedBrowser, setLineup } from "../src";

const root = join(import.meta.dirname, "..", "..", "..", "..");
const html = readFileSync(join(root, "fixtures/hawks/fods/lineup-2026-10-20.html"), "utf8");
const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
const PAGE_URL = lineupUrl();
/** The re-read pins the team and the day, so a recorded page is served under both addresses. */
const REREAD_URL = lineupUrl({ teamId: HAWKS_TEAM_ID, date: "2026-10-20" });
const pages = (h: string) => ({ [PAGE_URL]: h, [REREAD_URL]: h });
const POOLE = "3f2422fb-deb2-4cd9-aebf-a37d5740c385"; // FLX
const THOMAS = "b47ebfac-2e2c-4721-a25e-965202486248"; // BENCH, G,F
const JACKSON = "78357d86-e8f5-4cce-86f1-bf99f9d76b2f"; // C
const NGOY = "586f57e9-96f6-4e47-8bd1-810e05981887"; // MINORS

/** Rewrite the roster literal so a later GET shows the posted slots (FODS applied the save). */
function applySlots(page: string, slots: Record<string, string>): string {
  return page.replace(/"id":"([0-9a-f-]{36})","name":"([^"]*)","position":"([^"]*)","slot":"([A-Z]+)"/g, (m, id: string, name: string, pos: string, slot: string) =>
    `"id":"${id}","name":"${name}","position":"${pos}","slot":"${slots[id] ?? slot}"`,
  );
}

function setLocked(page: string, id: string): string {
  return page.replace(new RegExp(`("id":"${id}"[^}]*"locked":)false`), "$1true");
}

describe("the write gate", () => {
  it("allows the lineup submit path only", () => {
    expect(() => assertAllowedWrite(LINEUP_SUBMIT_URL)).not.toThrow();
    expect(() => assertAllowedWrite("/nba/lineup/submit")).not.toThrow();
    for (const bad of [
      "/admin/nba",
      "/admin/nba-player-awards/add",
      `/nba/player/${POOLE}/contract`,
      `/nba/player/${POOLE}/injury`,
      `/nba/player/${POOLE}/acquisition`,
      `/nba/player/${POOLE}/drop`,
      "/nba/key-dates/add",
      "/nba/trade-machine/submit",
      "/nba/gleague-fa/bid",
      "https://example.com/nba/lineup/submit",
    ]) {
      expect(() => assertAllowedWrite(bad), bad).toThrow(ForbiddenWriteError);
    }
  });

  it("wraps a browser so a forbidden POST never leaves", async () => {
    const rec = new RecordedBrowser();
    const g = guarded(rec);
    await expect(g.postJson(`/nba/player/${POOLE}/injury`, {})).rejects.toThrow(ForbiddenWriteError);
    expect(rec.posts).toEqual([]);
  });

  it("tells a sign-in page from a signed-in one", () => {
    expect(isSignInPage({ html, finalUrl: PAGE_URL, status: 200, fetchedAt: new Date() })).toBe(false);
    expect(isSignInPage({ html: "", finalUrl: "https://frontofficedynastysports.com/login?next=/nba/lineup", status: 200, fetchedAt: new Date() })).toBe(true);
    expect(isSignInPage({ html: '<form><input type="password" name="pw"></form>', finalUrl: PAGE_URL, status: 200, fetchedAt: new Date() })).toBe(true);
  });
});

describe("setLineup", () => {
  it("posts a legal swap and confirms it from the re-read", async () => {
    const rec = new RecordedBrowser(pages(html), (_url, body, store) => {
      const b = body as { slots: Record<string, string> };
      store.set(REREAD_URL, applySlots(html, b.slots));
    });
    const res = await setLineup(rec, {
      ruleset,
      ownTeamId: HAWKS_TEAM_ID,
      lineup: [
        { slot: "BN", playerId: POOLE },
        { slot: "FLX", playerId: THOMAS },
      ],
    });
    expect(res.outcome).toBe("confirmed");
    if (res.outcome !== "confirmed") return;
    expect(res.posted).toBe(true);
    expect(res.moves).toEqual([
      { playerId: POOLE, name: "Jordan Poole", from: "FLX", to: "BENCH" },
      { playerId: THOMAS, name: "Cameron Thomas", from: "BENCH", to: "FLX" },
    ]);
    expect(rec.posts).toHaveLength(1);
    expect(rec.posts[0]!.url).toBe(LINEUP_SUBMIT_URL);
    const body = rec.posts[0]!.body as { team_id: string; date: string; slots: Record<string, string> };
    expect(body.date).toBe("2026-10-20");
    expect(body.slots[POOLE]).toBe("BENCH");
    expect(body.slots[THOMAS]).toBe("FLX");
    expect(body.slots[NGOY]).toBe("MINORS");
    expect(res.after.find((a) => a.playerId === THOMAS)?.slot).toBe("FLX");
  });

  it("does nothing when the page already shows the wanted lineup", async () => {
    const rec = new RecordedBrowser(pages(html));
    const res = await setLineup(rec, { ruleset, ownTeamId: HAWKS_TEAM_ID, lineup: [{ slot: "FLX", playerId: POOLE }] });
    expect(res).toMatchObject({ outcome: "confirmed", posted: false, moves: [] });
    expect(rec.posts).toEqual([]);
  });

  it("refuses an illegal lineup without posting", async () => {
    const rec = new RecordedBrowser(pages(html));
    // Poole (G) at C, Jackson (C) at FLX: C holds a non-center.
    const res = await setLineup(rec, {
      ruleset,
      ownTeamId: HAWKS_TEAM_ID,
      lineup: [
        { slot: "C", playerId: POOLE },
        { slot: "FLX", playerId: JACKSON },
      ],
    });
    expect(res.outcome).toBe("failed");
    if (res.outcome !== "failed") return;
    expect(res.posted).toBe(false);
    expect(res.reason).toMatch(/not legal/);
    expect(rec.posts).toEqual([]);
  });

  it("refuses to move a locked player, and to touch the G-League unit", async () => {
    const locked = new RecordedBrowser(pages(setLocked(html, POOLE)));
    const r1 = await setLineup(locked, {
      ruleset,
      ownTeamId: HAWKS_TEAM_ID,
      lineup: [
        { slot: "BN", playerId: POOLE },
        { slot: "FLX", playerId: THOMAS },
      ],
    });
    expect(r1.outcome).toBe("failed");
    expect(locked.posts).toEqual([]);

    const rec = new RecordedBrowser(pages(html));
    const r2 = await setLineup(rec, { ruleset, ownTeamId: HAWKS_TEAM_ID, lineup: [{ slot: "BN", playerId: NGOY }] });
    expect(r2).toMatchObject({ outcome: "failed", posted: false });
    expect((r2 as { reason: string }).reason).toMatch(/G-League/);
    expect(rec.posts).toEqual([]);
  });

  it("reports a save FODS accepted but did not apply as a failure", async () => {
    const rec = new RecordedBrowser(pages(html)); // the re-read still shows the old slots
    const res = await setLineup(rec, {
      ruleset,
      ownTeamId: HAWKS_TEAM_ID,
      lineup: [
        { slot: "BN", playerId: POOLE },
        { slot: "FLX", playerId: THOMAS },
      ],
    });
    expect(res).toMatchObject({ outcome: "failed", posted: true });
    expect((res as { reason: string }).reason).toMatch(/re-read/);
  });

  it("reports FODS's own error message", async () => {
    const rec = new RecordedBrowser(pages(html), () => JSON.stringify({ error: "lineup locked" }));
    const res = await setLineup(rec, {
      ruleset,
      ownTeamId: HAWKS_TEAM_ID,
      lineup: [
        { slot: "BN", playerId: POOLE },
        { slot: "FLX", playerId: THOMAS },
      ],
    });
    expect(res).toMatchObject({ outcome: "failed", posted: true });
    expect((res as { reason: string }).reason).toMatch(/lineup locked/);
  });

  it("stops at a sign-in bounce", async () => {
    const rec = new RecordedBrowser();
    rec.set(PAGE_URL, '<form method="post"><input type="password" name="password"></form>');
    const res = await setLineup(rec, { ruleset, ownTeamId: HAWKS_TEAM_ID, lineup: [{ slot: "BN", playerId: POOLE }] });
    expect(res).toMatchObject({ outcome: "failed", posted: false });
    expect((res as { reason: string }).reason).toMatch(/login/i);
  });

  it("posts only on the Hawks' own page: another team's page, or another team asked for, posts nothing (audit BUG-048)", async () => {
    const OTHER = "11111111-1111-1111-1111-aaaaaaaa0012";
    const swap = [
      { slot: "BN", playerId: POOLE },
      { slot: "FLX", playerId: THOMAS },
    ];
    // The page FODS serves is another franchise's (FODS's save would take its team_id).
    const theirs = new RecordedBrowser(pages(html.replace(/const teamID = "[^"]*"/, `const teamID = "${OTHER}"`)));
    const r1 = await setLineup(theirs, { ruleset, ownTeamId: HAWKS_TEAM_ID, lineup: swap });
    expect(r1).toMatchObject({ outcome: "failed", posted: false });
    expect((r1 as { reason: string }).reason).toMatch(/not the Hawks/);
    expect(theirs.posts).toEqual([]);
    // Asked for another team's page outright: refused before any read.
    const asked = new RecordedBrowser(pages(html));
    const r2 = await setLineup(asked, { ruleset, ownTeamId: HAWKS_TEAM_ID, teamId: OTHER, lineup: swap });
    expect(r2).toMatchObject({ outcome: "failed", posted: false });
    expect(asked.posts).toEqual([]);
    // No own team given at all.
    const none = new RecordedBrowser(pages(html));
    expect(await setLineup(none, { ruleset, ownTeamId: "", lineup: swap })).toMatchObject({ outcome: "failed", posted: false });
    expect(none.posts).toEqual([]);
  });

  it("never moves anyone into or out of IR (audit BUG-016)", async () => {
    // Thomas was on the bench when the plan was made and is on IR now (FODS flags him on_il).
    const irPage = applySlots(html, { [THOMAS]: "IR" }).replace(new RegExp(`("id":"${THOMAS}"[^}]*"on_il":)false`), "$1true");
    const onIr = new RecordedBrowser(pages(irPage));
    const r1 = await setLineup(onIr, {
      ruleset,
      ownTeamId: HAWKS_TEAM_ID,
      lineup: [
        { slot: "BN", playerId: POOLE },
        { slot: "FLX", playerId: THOMAS },
      ],
    });
    expect(r1).toMatchObject({ outcome: "failed", posted: false });
    expect((r1 as { reason: string }).reason).toMatch(/on IR.*IR activation/);
    const r2 = await setLineup(onIr, { ruleset, ownTeamId: HAWKS_TEAM_ID, lineup: [{ slot: "BN", playerId: THOMAS }] });
    expect(r2).toMatchObject({ outcome: "failed", posted: false });
    expect(onIr.posts).toEqual([]);
    // Left on IR he is no move; and nobody is sent to IR or to the G-League unit by a lineup.
    expect(await setLineup(onIr, { ruleset, ownTeamId: HAWKS_TEAM_ID, lineup: [{ slot: "IR", playerId: THOMAS }] })).toMatchObject({ outcome: "confirmed", posted: false, moves: [] });
    const rec = new RecordedBrowser(pages(html));
    expect(((await setLineup(rec, { ruleset, ownTeamId: HAWKS_TEAM_ID, lineup: [{ slot: "IR", playerId: THOMAS }] })) as { reason: string }).reason).toMatch(/roster move/);
    expect(((await setLineup(rec, { ruleset, ownTeamId: HAWKS_TEAM_ID, lineup: [{ slot: "MINORS", playerId: THOMAS }] })) as { reason: string }).reason).toMatch(/G-League/);
    expect(rec.posts).toEqual([]);
  });

  it("a post error is 'not sent' only for the write gate or the read-only browser; anything else may have reached FODS (audit BUG-048)", async () => {
    const swap = [
      { slot: "BN", playerId: POOLE },
      { slot: "FLX", playerId: THOMAS },
    ];
    const throwing = (err: Error) => {
      const rec = new RecordedBrowser(pages(html));
      return Object.assign(rec, { postJson: async () => Promise.reject(err) });
    };
    const timeout = await setLineup(throwing(new Error("The operation was aborted due to timeout")), { ruleset, ownTeamId: HAWKS_TEAM_ID, lineup: swap });
    expect(timeout).toMatchObject({ outcome: "failed", posted: true, postedUnknown: true });
    expect((timeout as { reason: string }).reason).toMatch(/may have reached FODS/);
    const readOnly = await setLineup(throwing(new ReadOnlyFodsBrowserError(LINEUP_SUBMIT_URL)), { ruleset, ownTeamId: HAWKS_TEAM_ID, lineup: swap });
    expect(readOnly).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not sent/) });
    expect((readOnly as { postedUnknown?: boolean }).postedUnknown).toBeUndefined();
    const gate = await setLineup(throwing(new ForbiddenWriteError(LINEUP_SUBMIT_URL)), { ruleset, ownTeamId: HAWKS_TEAM_ID, lineup: swap });
    expect(gate).toMatchObject({ outcome: "failed", posted: false });
  });

  it("parses the page it posts against", () => {
    expect(parseLineupPage(applySlots(html, { [POOLE]: "BENCH" })).roster.find((p) => p.id === POOLE)?.slot).toBe("BENCH");
  });
});
