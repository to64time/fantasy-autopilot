/**
 * G-League free agency on FODS against Kyle's real pages of Dec 6 2026: the page parser, the bid (read, refuse what it
 * must, post FODS's own form, confirm only from the re-read), the two-way switch, and the write gate around both.
 * Nothing here reaches FODS: `RecordedBrowser` plays the pages back.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertAllowedWrite,
  ForbiddenWriteError,
  GLEAGUE_BID_URL,
  findRow,
  gleagueFaUrl,
  guarded,
  HAWKS_TEAM_ID,
  isFodsId,
  offerFormUrl,
  parseGleagueFaPage,
  parsePlayerForms,
  placeGleagueBid,
  RecordedBrowser,
  switchToTwoWay,
  submitFaOffer,
  twoWayUrl,
  waiveGleaguePlayer,
  waiveUrl,
} from "../src";

const root = join(import.meta.dirname, "..", "..", "..", "..");
const lawal = readFileSync(join(root, "fixtures/hawks/fods/gleague-fa-2026-12-06-lawal.html"), "utf8");
const live = readFileSync(join(root, "fixtures/hawks/fods/gleague-fa-2026-12-06-live.html"), "utf8");
const LAWAL = "29af8f2a-a889-4b82-b1b8-f802ad41896d";
const CHOMCHE = "7f559d1d-0890-4042-8e28-d909b034f6ee";
const NGOY = "586f57e9-96f6-4e47-8bd1-810e05981887";
const bid = { ownTeamId: HAWKS_TEAM_ID, ownTeamName: "Atlanta Hawks", maxAmount: 3_000 };

/** Lawal's row after a bid: the Hawks lead at `amount` (what FODS's page shows once a bid stands). */
function lawalLed(amount: number): string {
  return lawal
    .replace('<span style="color: var(--tc-text-faint);">—</span></td>', `$${amount.toLocaleString("en-US")}</td>`)
    .replace('<span style="color: var(--tc-text-faint);">no bids</span>', "Atlanta Hawks (you)")
    .replace("'29af8f2a-a889-4b82-b1b8-f802ad41896d',  0 )", `'29af8f2a-a889-4b82-b1b8-f802ad41896d',  ${amount} )`);
}

describe("the G-League page", () => {
  it("reads the budget, the live auctions and the eligible players (Dec 6, before any bid)", () => {
    const p = parseGleagueFaPage(lawal);
    expect(p.periodOpen).toBe(true);
    expect(p.budget).toEqual({ team: "Atlanta Hawks", budget: 100_000, committed: 0, available: 100_000 });
    expect(p.live).toEqual([]);
    expect(p.eligible).toEqual([{ id: LAWAL, name: "Tobi Lawal", pos: "F", nbaTeam: "DAL", high: 0 }]);
    expect(p.bidTeamId).toBe(HAWKS_TEAM_ID);
  });

  it("reads the Hawks' own leads, marked (you), with each auction's close (Dec 6, after four bids)", () => {
    const p = parseGleagueFaPage(live);
    expect(p.budget).toEqual({ team: "Atlanta Hawks", budget: 100_000, committed: 7_000, available: 93_000 });
    expect(p.live.map((r) => [r.name, r.high, r.leader, r.mine, r.expires])).toEqual([
      ["Kennedy Chandler", 2_000, "Atlanta Hawks", true, "2026-12-08T01:33:26Z"],
      ["Juan Nunez", 2_000, "Atlanta Hawks", true, "2026-12-08T01:33:26Z"],
      ["Trentyn Flowers", 2_000, "Atlanta Hawks", true, "2026-12-08T01:33:26Z"],
      ["Ulrich Chomche", 1_000, "Atlanta Hawks", true, "2026-12-08T01:33:26Z"],
    ]);
    expect(p.eligible).toEqual([{ id: CHOMCHE, name: "Ulrich Chomche", pos: "F", high: 1_000, leader: "Atlanta Hawks", mine: true }]);
  });

  it("never reads the commissioner's removed players as eligible", () => {
    expect(parseGleagueFaPage(lawal).eligible.map((r) => r.name)).not.toContain("Ron Baker");
  });
});

describe("the write gate for G-League moves", () => {
  it("allows the bid and the two-way switch only when named", () => {
    expect(() => assertAllowedWrite(GLEAGUE_BID_URL)).toThrow(ForbiddenWriteError);
    expect(() => assertAllowedWrite(GLEAGUE_BID_URL, ["gleague-bid"])).not.toThrow();
    expect(() => assertAllowedWrite(twoWayUrl(NGOY), ["gleague-bid"])).toThrow(ForbiddenWriteError);
    expect(() => assertAllowedWrite(twoWayUrl(NGOY), ["two-way"])).not.toThrow();
  });

  it("refuses every commissioner tool and call-up on the pages, whatever is named", () => {
    const all = ["lineup", "gleague-bid", "two-way"] as const;
    for (const bad of ["/nba/gleague-fa/toggle", "/nba/gleague-fa/exclude", `/nba/player/${NGOY}/drop`, `/nba/player/${NGOY}/g-league`, `/nba/player/${NGOY}/active`, `/nba/player/${NGOY}/contract`, `/nba/player/${NGOY}/trade-block`, "/nba/player/not-a-uuid/two-way"]) {
      expect(() => assertAllowedWrite(bad, all), bad).toThrow(ForbiddenWriteError);
    }
  });

  it("guarded() passes postForm through the gate", async () => {
    const b = guarded(new RecordedBrowser(), ["gleague-bid"]);
    await expect(b.postForm!("/nba/gleague-fa/toggle", { open: "0" }, "urlencoded")).rejects.toThrow(ForbiddenWriteError);
  });
});

describe("placeGleagueBid", () => {
  it("posts FODS's own form and confirms from the re-read", async () => {
    const b = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: lawal }, (url, _body, pages) => {
      pages.set(gleagueFaUrl("Tobi Lawal"), lawalLed(1_000));
      return JSON.stringify({ message: "Bid placed" });
    });
    const r = await placeGleagueBid(b, { ...bid, name: "Tobi Lawal", amount: 1_000 });
    expect(r).toMatchObject({ outcome: "confirmed", posted: true, playerId: LAWAL, amount: 1_000 });
    expect(b.posts).toEqual([{ url: GLEAGUE_BID_URL, body: { player_id: LAWAL, team_id: HAWKS_TEAM_ID, amount: "1000", encoding: "multipart" } }]);
  });

  it("reports FODS's refusal and the bid as not placed", async () => {
    const b = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: lawal }, () => JSON.stringify({ error: "that player has already been won" }));
    const r = await placeGleagueBid(b, { ...bid, name: "Tobi Lawal", amount: 1_000 });
    expect(r).toMatchObject({ outcome: "failed", posted: false, reason: "FODS refused the bid: that player has already been won" });
  });

  it("posts nothing when the Hawks already lead", async () => {
    const b = new RecordedBrowser({ [gleagueFaUrl("Ulrich Chomche")]: live });
    const r = await placeGleagueBid(b, { ...bid, name: "Ulrich Chomche", amount: 1_000 });
    expect(r).toMatchObject({ outcome: "confirmed", posted: false });
    expect(b.posts).toEqual([]);
  });

  it("never outbids the Hawks' own lead, whatever the approved amount (audit X-15)", async () => {
    // A $3,000 raise was approved; Kyle bid $2,000 by hand since, and the Hawks lead.
    const b = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: lawalLed(2_000) });
    const r = await placeGleagueBid(b, { ...bid, name: "Tobi Lawal", amount: 3_000 });
    expect(r).toMatchObject({ outcome: "confirmed", posted: false, amount: 2_000, note: "the Hawks already lead at $2,000 (nothing posted; the approved $3,000 is not needed)" });
    expect(b.posts).toEqual([]);
  });

  it("posts nothing under the page's minimum, off the steps, over the cap, or over the budget", async () => {
    const led = lawalLed(2_000).replace("Atlanta Hawks (you)", "Sacramento Kings");
    for (const [page, amount, max, why] of [
      [led, 2_000, 3_000, /minimum is \$3,000/],
      [lawal, 1_500, 3_000, /not in \$1,000 steps/],
      [lawal, 4_000, 3_000, /over the \$3000 cap/],
      [lawal.replace("$100,000</td>\n            </tr>", "$500</td>\n            </tr>"), 1_000, 3_000, /\$500 available/],
    ] as const) {
      const b = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: page });
      const r = await placeGleagueBid(b, { ...bid, maxAmount: max, name: "Tobi Lawal", amount });
      expect(r.outcome).toBe("failed");
      expect(r.posted).toBe(false);
      expect(r.outcome === "failed" ? r.reason : "").toMatch(why);
      expect(b.posts).toEqual([]);
    }
  });

  it("posts nothing when the budget table is missing or a cell is not dollars (audit B-27)", async () => {
    // A missing budget section is a page that changed (audit BUG-043): the bid fails with that reason, nothing posted.
    const renamed = lawal.replace("Your G-League Budget", "Your Budget");
    expect(() => parseGleagueFaPage(renamed)).toThrow(/no "Your G-League Budget" section/);
    const rb = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: renamed });
    expect(await placeGleagueBid(rb, { ...bid, name: "Tobi Lawal", amount: 1_000 })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/the page changed.*nothing was posted/) });
    expect(rb.posts).toEqual([]);
    for (const page of [lawal.replace(/(Your G-League Budget[\s\S]*?<tbody>[\s\S]*?<td[^>]*>[\s\S]*?<\/td>[\s\S]*?<td[^>]*>[\s\S]*?<\/td>[\s\S]*?<td[^>]*>[\s\S]*?<\/td>\s*<td[^>]*>)[\s\S]*?(<\/td>)/, "$1n/a$2")]) {
      expect(parseGleagueFaPage(page).budget).toBeUndefined();
      const b = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: page });
      const r = await placeGleagueBid(b, { ...bid, name: "Tobi Lawal", amount: 1_000 });
      expect(b.posts).toEqual([]);
      expect(r).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/budget table could not be read/) });
    }
  });

  it("a renamed badge or section is a page that changed, never \"closed\" or \"no live auctions\" (audit BUG-043)", () => {
    const p = parseGleagueFaPage(live);
    expect(p.periodOpen).toBe(true);
    expect(p.live.length).toBeGreaterThan(0);
    expect(() => parseGleagueFaPage(live.replace(/PERIOD OPEN/g, "AUCTIONS LIVE"))).toThrow(/no PERIOD OPEN or PERIOD CLOSED badge/);
    expect(() => parseGleagueFaPage(live.replace(/Live Auctions/g, "Open Auctions").replace(/Eligible Players/g, "Free Agents"))).toThrow(/neither a "Live Auctions" nor an "Eligible Players" section/);
    // One section renamed and the other there still reads (a search page may show only one).
    expect(parseGleagueFaPage(live.replace(/Eligible Players/g, "Free Agents")).live).toEqual(p.live);
    // Closed is read only from FODS's own words, and a closed page need not show the auctions.
    const closed = parseGleagueFaPage(live.replace(/PERIOD OPEN/g, "PERIOD CLOSED").replace(/Live Auctions/g, "x").replace(/Eligible Players/g, "y"));
    expect(closed).toMatchObject({ periodOpen: false, live: [], eligible: [] });
  });

  it("a known FODS id that is not on the page finds no row, never a namesake's (audit BUG-050)", () => {
    const p = parseGleagueFaPage(live);
    const row = p.live[0]!;
    expect(findRow(p, { id: row.id, name: row.name })?.row.id).toBe(row.id);
    expect(findRow(p, { name: row.name })?.row.id).toBe(row.id);
    expect(findRow(p, { id: "00000000-0000-4000-8000-000000000000", name: row.name })).toBeUndefined();
  });

  it("reads a cell's dollars whole: a minus sign counts, a K or M suffix or a word leaves it unread (audit H-07)", async () => {
    const budgetCell = (v: string) => lawal.replace(/(Your G-League Budget[\s\S]*?<tbody>[\s\S]*?<td[^>]*>[\s\S]*?<\/td>[\s\S]*?<td[^>]*>[\s\S]*?<\/td>[\s\S]*?<td[^>]*>[\s\S]*?<\/td>\s*<td[^>]*>)[\s\S]*?(<\/td>)/, `$1${v}$2`);
    expect(parseGleagueFaPage(budgetCell("-$5,000")).budget?.available).toBe(-5_000);
    expect(parseGleagueFaPage(budgetCell("$-5,000")).budget?.available).toBe(-5_000);
    expect(parseGleagueFaPage(budgetCell("$15K")).budget).toBeUndefined();
    expect(parseGleagueFaPage(budgetCell("$5,000 left")).budget).toBeUndefined();
    // Overspent shows as overspent: no bid is posted on it.
    const b = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: budgetCell("-$5,000") });
    const r = await placeGleagueBid(b, { ...bid, name: "Tobi Lawal", amount: 1_000 });
    expect(r).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/FODS shows \$-5,000 available/) });
    expect(b.posts).toEqual([]);
    // A high-bid cell it cannot read, with no bid button to say it, leaves the row unread rather than at $0.
    const unread = lawal.replace('<span style="color: var(--tc-text-faint);">—</span></td>', "$2K</td>").replace("'29af8f2a-a889-4b82-b1b8-f802ad41896d',  0 )", "'29af8f2a-a889-4b82-b1b8-f802ad41896d')");
    expect(parseGleagueFaPage(unread).eligible).toEqual([]);
    expect(parseGleagueFaPage(lawal).eligible).toMatchObject([{ name: "Tobi Lawal", high: 0 }]);
  });

  it("posts nothing when free agency is closed, the player is missing, or the page bids for another team", async () => {
    for (const [page, name, why] of [
      [lawal.replace("● PERIOD OPEN", "● PERIOD CLOSED"), "Tobi Lawal", /closed/],
      [lawal, "Jonas Aidoo", /not on FODS's G-League free-agent page/],
      [lawal.replace('id="bid-team" value="11111111-1111-1111-1111-aaaaaaaa0011"', 'id="bid-team" value="11111111-1111-1111-1111-aaaaaaaa0001"'), "Tobi Lawal", /not the Hawks/],
    ] as const) {
      const b = new RecordedBrowser({ [gleagueFaUrl(name)]: page });
      const r = await placeGleagueBid(b, { ...bid, name, amount: 1_000 });
      expect(r.outcome === "failed" ? r.reason : "").toMatch(why);
      expect(b.posts).toEqual([]);
    }
  });

  it("a post that got no answer is sent and unverified, never \"FODS refused the bid\" (audit B-01)", async () => {
    const b = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: lawal }, () => {
      throw new Error("timeout after 15000 ms");
    });
    const r = await placeGleagueBid(b, { ...bid, name: "Tobi Lawal", amount: 1_000 });
    expect(r).toMatchObject({ outcome: "failed", posted: true });
    expect(r.outcome === "failed" ? r.reason : "").toMatch(/^unverified: the bid may have reached FODS, but no answer came back \(timeout after 15000 ms\)/);
    expect(r.outcome === "failed" ? r.reason : "").not.toMatch(/refused/);
    expect(b.posts).toHaveLength(1);
    // FODS took it after all: the re-read shows the Hawks leading at the amount, so it is confirmed.
    const took = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: lawal }, (_u, _b, pages) => {
      pages.set(gleagueFaUrl("Tobi Lawal"), lawalLed(1_000));
      throw new Error("socket hang up");
    });
    expect(await placeGleagueBid(took, { ...bid, name: "Tobi Lawal", amount: 1_000 })).toMatchObject({ outcome: "confirmed", posted: true });
  });

  it("calls a post the re-read does not show a failure that may have reached FODS", async () => {
    const b = new RecordedBrowser({ [gleagueFaUrl("Tobi Lawal")]: lawal }, () => JSON.stringify({ message: "Bid placed" }));
    const r = await placeGleagueBid(b, { ...bid, name: "Tobi Lawal", amount: 1_000 });
    expect(r).toMatchObject({ outcome: "failed", posted: true });
  });
});

/** A player page's own-team switches as FODS served them for Ngoy on Dec 6 (the forms only). */
function playerPage(id: string, opts: { twoWay: boolean; gLeague: boolean; own?: boolean }): string {
  return `<html><head><title>Ngoy - Front Office Dynasty</title></head><body><main>${opts.own === false ? "" : "YOU OWN THIS TEAM"}
<form method="POST" action="/nba/player/${id}/contract"><input name="c_2026"></form>
<form method="POST" action="/nba/player/${id}/two-way" style="display: inline;"> <input type="hidden" name="value" value="${opts.twoWay ? "false" : "true"}"> <button type="submit">${opts.twoWay ? "✓" : "+"} TWO-WAY </button> </form>
<form method="POST" action="/nba/player/${id}/g-league" style="display: inline;"> <input type="hidden" name="value" value="${opts.gLeague ? "false" : "true"}"> <button type="submit">${opts.gLeague ? "✓" : "+"} G-LEAGUE </button> </form>
<form method="POST" action="/nba/player/${id}/drop"><button>⚙ Force-drop</button></form>
</main></body></html>`;
}

describe("switchToTwoWay", () => {
  const url = `https://frontofficedynastysports.com/nba/player/${CHOMCHE}`;
  it("reads the switches", () => {
    expect(parsePlayerForms(playerPage(CHOMCHE, { twoWay: false, gLeague: true }), CHOMCHE)).toEqual({ ownPlayer: true, twoWay: false, gLeague: true, name: "Ngoy" });
  });

  it("posts the two-way form and confirms from the re-read", async () => {
    const b = new RecordedBrowser({ [url]: playerPage(CHOMCHE, { twoWay: false, gLeague: true }) }, (_u, _b, pages) => {
      pages.set(url, playerPage(CHOMCHE, { twoWay: true, gLeague: true }));
    });
    const r = await switchToTwoWay(b, { playerId: CHOMCHE, name: "Ulrich Chomche" });
    expect(r).toMatchObject({ outcome: "confirmed", posted: true });
    expect(b.posts).toEqual([{ url: twoWayUrl(CHOMCHE), body: { value: "true", encoding: "urlencoded" } }]);
  });

  it("posts nothing for another team's player, one already two-way, or one not in the G-League unit", async () => {
    for (const page of [playerPage(CHOMCHE, { twoWay: false, gLeague: true, own: false }), playerPage(CHOMCHE, { twoWay: true, gLeague: true }), playerPage(CHOMCHE, { twoWay: false, gLeague: false })]) {
      const b = new RecordedBrowser({ [url]: page });
      await switchToTwoWay(b, { playerId: CHOMCHE, name: "Ulrich Chomche" });
      expect(b.posts).toEqual([]);
    }
  });
});

describe("a write's page addresses take only a FODS id (audit S-05)", () => {
  const bad = ["../admin", `${CHOMCHE}/drop`, `${CHOMCHE}?x=1`, "", "not-a-uuid", `${CHOMCHE} `];
  it("knows a FODS id", () => {
    expect(isFodsId(CHOMCHE)).toBe(true);
    expect(isFodsId(CHOMCHE.toUpperCase())).toBe(true);
    for (const id of bad) expect(isFodsId(id), id).toBe(false);
    expect(isFodsId(undefined)).toBe(false);
  });
  it("builds no address from anything else", () => {
    for (const id of bad) {
      expect(() => waiveUrl(id), id).toThrow(/not a FODS id/);
      expect(() => twoWayUrl(id), id).toThrow(/not a FODS id/);
      expect(() => offerFormUrl(id), id).toThrow(/not a FODS id/);
    }
  });
  it("sends nothing and reads nothing for a row whose id is not one", async () => {
    for (const id of bad) {
      const b = new RecordedBrowser({});
      const pages: string[] = [];
      const get = b.get.bind(b);
      b.get = async (u: string) => (pages.push(u), get(u));
      expect(await switchToTwoWay(b, { playerId: id, name: "X" }), id).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not a FODS player id/) });
      expect(await waiveGleaguePlayer(b, { playerId: id, name: "X" }), id).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not a FODS player id/) });
      expect(await placeGleagueBid(b, { ...bid, name: "X", amount: 1_000, playerId: id }), id).toMatchObject({ outcome: "failed", posted: false });
      expect(await submitFaOffer(b, { ownTeamId: HAWKS_TEAM_ID, name: "X", years: 1, finalYearOption: "", raisePct: 5, maxSalary: 3_000_000, playerId: id }), id).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not a FODS player id/) });
      expect(b.posts).toEqual([]);
      expect(pages).toEqual([]);
    }
  });
});
