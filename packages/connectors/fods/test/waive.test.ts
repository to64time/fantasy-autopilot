/**
 * The G-League drop on FODS (Kyle, Dec 7 2026): the owner's waive form, a request to the player's agent, read from FODS's
 * real page for Ulrich Chomche (read by the cloud Dec 7). Sent only for an off-cap contract with $0 dead money, never the
 * commissioner's force-drop, and confirmed only from a re-read. `RecordedBrowser` plays the pages back.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertAllowedWrite, ForbiddenWriteError, guarded, pageToasts, parseWaivePage, RecordedBrowser, WAIVE_URL, waiveGleaguePlayer, waiveUrl } from "../src";

const root = join(import.meta.dirname, "..", "..", "..", "..");
const waive = readFileSync(join(root, "fixtures/hawks/fods/waive-2026-12-07-chomche.html"), "utf8");
const CHOMCHE = "7f559d1d-0890-4042-8e28-d909b034f6ee";
const playerUrl = `https://frontofficedynastysports.com/nba/player/${CHOMCHE}`;
const player = (own: boolean, extra = "") => `<html><head><title>Ulrich Chomche - Front Office Dynasty</title></head><body>${own ? "YOU OWN THIS TEAM" : ""}${extra}
<a href="/nba/waive?player=${CHOMCHE}">WAIVE — SUBMIT TO AGENT ›</a>
<form method="POST" action="/nba/player/${CHOMCHE}/drop"><button>⚙ Force-drop (no agent, no dead money)</button></form></body></html>`;

describe("FODS's waive page", () => {
  it("reads the real page: the player on the Hawks, off the cap, one $0 year to send", () => {
    expect(parseWaivePage(waive)).toEqual({
      name: "Ulrich Chomche",
      team: "Atlanta Hawks",
      offCap: true,
      form: { playerId: CHOMCHE, years: [{ name: "dm_2026", value: 0, label: "2026–2027 (G-League Contract)" }] },
    });
  });

  it("a contract with money on it is not off the cap", () => {
    const guaranteed = waive.replace(/<strong>No cap hit\.<\/strong>[\s\S]*?even if edited\./, "").replace('name="dm_2026" type="number" min="0" step="100000" value="0"', 'name="dm_2026" type="number" min="0" step="100000" value="6000000"');
    expect(parseWaivePage(guaranteed)).toMatchObject({ offCap: false, form: { years: [{ name: "dm_2026", value: 6_000_000 }] } });
  });

  it("reads FODS's toasts, not its toast function", () => {
    expect(pageToasts(`<script>function showToast(message, type = "info") {}</script><script>showToast("Waive request sent to Ulrich's agent.", "success");</script>`)).toEqual([{ message: "Waive request sent to Ulrich's agent.", type: "success" }]);
  });

  it("the write gate lets the waive form through and still refuses the commissioner's force-drop", () => {
    expect(() => assertAllowedWrite(WAIVE_URL, ["gleague-waive"])).not.toThrow();
    expect(() => assertAllowedWrite(WAIVE_URL, ["gleague-bid", "two-way"])).toThrow(ForbiddenWriteError);
    expect(() => assertAllowedWrite(`${playerUrl}/drop`, ["gleague-waive"])).toThrow(ForbiddenWriteError);
    expect(() => assertAllowedWrite(`${playerUrl}/g-league`, ["gleague-waive"])).toThrow(ForbiddenWriteError);
  });
});

describe("waiveGleaguePlayer", () => {
  it("sends FODS's own form with $0 and confirms when the re-read shows the request pending with his agent", async () => {
    const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: player(true) }, (_u, _f, pages) => {
      pages.set(waiveUrl(CHOMCHE), "<html><body>WAIVING Ulrich Chomche F · current team: Atlanta Hawks <p>A waive request is pending with his agent.</p></body></html>");
      return `<html><body><script>showToast("Waive request sent to Ulrich's agent.", "success");</script></body></html>`;
    });
    const r = await waiveGleaguePlayer(b, { playerId: CHOMCHE, name: "Ulrich Chomche" });
    expect(r).toMatchObject({ outcome: "confirmed", posted: true, state: "pending" });
    expect(r.outcome === "confirmed" && r.note).toMatch(/pending with his agent.*FODS: "Waive request sent/);
    expect(b.posts).toEqual([{ url: WAIVE_URL, body: { player_id: CHOMCHE, notes: "", dm_2026: "0", encoding: "urlencoded" } }]);
    expect(r.pages?.map((p) => p.path)).toEqual(["after-waive:/nba/waive", `after-waive:/nba/player/${CHOMCHE}`, `after-waive:/nba/waive?player=${CHOMCHE}`]);
  });

  it("confirms him gone when the re-read shows him off the Hawks", async () => {
    const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: player(true) }, (_u, _f, pages) => void pages.set(playerUrl, player(false)));
    expect(await waiveGleaguePlayer(b, { playerId: CHOMCHE, name: "Ulrich Chomche" })).toMatchObject({ outcome: "confirmed", posted: true, state: "gone" });
  });

  it("a post the re-read does not show is a failure that may have reached FODS, never sent twice", async () => {
    const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: player(true) });
    const r = await waiveGleaguePlayer(b, { playerId: CHOMCHE, name: "Ulrich Chomche" });
    expect(r).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/nothing will be sent again/) });
    expect(b.posts).toHaveLength(1);
  });

  it("FODS's own refusal is a failure that changed nothing", async () => {
    const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: player(true) }, () => `<script>showToast("Waive window is closed", "error");</script>`);
    expect(await waiveGleaguePlayer(b, { playerId: CHOMCHE, name: "Ulrich Chomche" })).toMatchObject({ outcome: "failed", posted: false, reason: "FODS refused the waive: Waive window is closed" });
  });

  it("posts nothing for money on the contract, another team, another player's form, or a waive already pending", async () => {
    const pages = [
      waive.replace('value="0">', 'value="2000000">'),
      waive.replace("<strong>Atlanta Hawks</strong>", "<strong>Toronto Raptors</strong>"),
      waive.replace(`name="player_id" value="${CHOMCHE}"`, 'name="player_id" value="11111111-2222-3333-4444-555555555555"'),
      waive.replace(/<strong>No cap hit\.<\/strong>[\s\S]*?even if edited\./, ""),
      "<html><body>WAIVING Ulrich Chomche F · current team: Atlanta Hawks <p>Waive request pending with his agent since Dec 7.</p></body></html>",
    ];
    for (const page of pages) {
      const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: page, [playerUrl]: player(true) });
      const r = await waiveGleaguePlayer(b, { playerId: CHOMCHE, name: "Ulrich Chomche" });
      expect(b.posts).toEqual([]);
      expect(r.posted).toBe(false);
    }
  });

  it("a post that never answered is never confirmed, even when his page then lacks the banner (audit B-03)", async () => {
    const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: player(true) });
    b.postForm = async (url, fields) => {
      b.posts.push({ url, body: fields });
      b.set(playerUrl, player(false));
      throw new Error("the connection closed");
    };
    const r = await waiveGleaguePlayer(b, { playerId: CHOMCHE, name: "Ulrich Chomche" });
    expect(r).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/^unverified: .*no answer came back.*nothing will be sent again/) });
    expect(b.posts).toHaveLength(1);
  });

  it("a page after the post that is not his page is not 'gone' (audit B-03)", async () => {
    const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: player(true) }, (_u, _f, pages) => void pages.set(playerUrl, "<html><head><title>Something went wrong - Front Office Dynasty</title></head><body>Try again later.</body></html>"));
    const r = await waiveGleaguePlayer(b, { playerId: CHOMCHE, name: "Ulrich Chomche" });
    expect(r).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/^unverified: the page read after the post is not his/) });
  });

  it("posts nothing when his page was not seen as the Hawks' player before the post (audit B-03)", async () => {
    for (const page of [player(false), undefined, "<html><head><title>Someone Else - Front Office Dynasty</title></head><body>YOU OWN THIS TEAM</body></html>"]) {
      const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, ...(page ? { [playerUrl]: page } : {}) });
      const r = await waiveGleaguePlayer(b, { playerId: CHOMCHE, name: "Ulrich Chomche" });
      expect(b.posts).toEqual([]);
      expect(r).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/before the waive.*nothing was posted/) });
    }
  });

  it("a form-less page with a pending-looking line is a failure, not a confirmed waive; another player's page is refused first (audit B-26)", async () => {
    const pending = "<html><body>WAIVING Ulrich Chomche F · current team: Atlanta Hawks <p>Waive request pending with his agent since Dec 7.</p></body></html>";
    const r = await waiveGleaguePlayer(new RecordedBrowser({ [waiveUrl(CHOMCHE)]: pending, [playerUrl]: player(true) }), { playerId: CHOMCHE, name: "Ulrich Chomche" });
    expect(r).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/no waive form.*already with his agent/) });
    const other = await waiveGleaguePlayer(new RecordedBrowser({ [waiveUrl(CHOMCHE)]: pending.replace("Ulrich Chomche", "Other Player"), [playerUrl]: player(true) }), { playerId: CHOMCHE, name: "Ulrich Chomche" });
    expect(other).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/names Other Player/) });
    // "Free Agents" beside "pending" is no waive.
    expect(parseWaivePage("<html><body><p>Pending offers: see Free Agents</p></body></html>").pending).toBeUndefined();
    // After a post, a pending line counts only on a page that names him and the Hawks.
    const b = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: player(true) }, (_u, _f, pages) => void pages.set(waiveUrl(CHOMCHE), "<html><body><p>A waive request is pending with the agent.</p></body></html>"));
    expect(await waiveGleaguePlayer(b, { playerId: CHOMCHE, name: "Ulrich Chomche" })).toMatchObject({ outcome: "failed", posted: true });
  });

  it("only through the waive kind: a browser guarded for bids cannot send it", async () => {
    const inner = new RecordedBrowser({ [waiveUrl(CHOMCHE)]: waive, [playerUrl]: player(true) });
    await expect(waiveGleaguePlayer(guarded(inner, ["gleague-bid"]), { playerId: CHOMCHE, name: "Ulrich Chomche" })).rejects.toThrow(ForbiddenWriteError);
    expect(inner.posts).toEqual([]);
  });
});
