/**
 * setLineup against recorded pages: posts only a legal, unlocked change; confirms only from the re-read;
 * never posts anywhere but the lineup submit path.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { requireRuleset } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { assertAllowedWrite, ForbiddenWriteError, guarded, HAWKS_TEAM_ID, isSignInPage, lineupUrl, LINEUP_SUBMIT_URL, parseLineupPage, RecordedBrowser, setLineup } from "../src";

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
    const res = await setLineup(rec, { ruleset, lineup: [{ slot: "FLX", playerId: POOLE }] });
    expect(res).toMatchObject({ outcome: "confirmed", posted: false, moves: [] });
    expect(rec.posts).toEqual([]);
  });

  it("refuses an illegal lineup without posting", async () => {
    const rec = new RecordedBrowser(pages(html));
    // Poole (G) at C, Jackson (C) at FLX: C holds a non-center.
    const res = await setLineup(rec, {
      ruleset,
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
      lineup: [
        { slot: "BN", playerId: POOLE },
        { slot: "FLX", playerId: THOMAS },
      ],
    });
    expect(r1.outcome).toBe("failed");
    expect(locked.posts).toEqual([]);

    const rec = new RecordedBrowser(pages(html));
    const r2 = await setLineup(rec, { ruleset, lineup: [{ slot: "BN", playerId: NGOY }] });
    expect(r2).toMatchObject({ outcome: "failed", posted: false });
    expect((r2 as { reason: string }).reason).toMatch(/G-League/);
    expect(rec.posts).toEqual([]);
  });

  it("reports a save FODS accepted but did not apply as a failure", async () => {
    const rec = new RecordedBrowser(pages(html)); // the re-read still shows the old slots
    const res = await setLineup(rec, {
      ruleset,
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
    const res = await setLineup(rec, { ruleset, lineup: [{ slot: "BN", playerId: POOLE }] });
    expect(res).toMatchObject({ outcome: "failed", posted: false });
    expect((res as { reason: string }).reason).toMatch(/login/i);
  });

  it("parses the page it posts against", () => {
    expect(parseLineupPage(applySlots(html, { [POOLE]: "BENCH" })).roster.find((p) => p.id === POOLE)?.slot).toBe("BENCH");
  });
});
