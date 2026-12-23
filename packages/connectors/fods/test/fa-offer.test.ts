/**
 * Free-agent offers on FODS against Kyle's real pages of Dec 6 2026 (read only; nothing was posted): the pool, the
 * offer form and My Offers parsers, the offer (read, refuse what it must, post FODS's own form, confirm only from the
 * re-read of My Offers) and the write gate. Nothing here reaches FODS: `RecordedBrowser` plays the pages back.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertAllowedWrite,
  FA_OFFER_SUBMIT_URL,
  ForbiddenWriteError,
  freeAgentsUrl,
  HAWKS_TEAM_ID,
  MY_OFFERS_URL,
  offerFormUrl,
  parseFreeAgentsPage,
  parseMyOffers,
  parseOfferForm,
  RecordedBrowser,
  submitFaOffer,
} from "../src";

const root = join(import.meta.dirname, "..", "..", "..", "..");
const fx = (f: string) => readFileSync(join(root, "fixtures/hawks/fods", f), "utf8");
const pool = fx("free-agents-2026-12-06.html");
const form = fx("fa-offer-new-2026-12-06-phillips.html");
const mine = fx("my-offers-2026-12-06.html");
const PHILLIPS = "90cbfabf-06e5-458b-a804-41c2210c1715";
const offer = { ownTeamId: HAWKS_TEAM_ID, name: "Julian Phillips", years: 2, finalYearOption: "team" as const, raisePct: 5, maxSalary: 3_000_000 };

/** My Offers with one more row on top: an open offer to Phillips. */
function withPhillips(status = "PENDING", starting = 2_449_421, years = 2): string {
  const row = `<tr>
    <td><a href="/nba/player/${PHILLIPS}">Julian Phillips</a></td>
    <td><span class="tc-tag">${status}</span></td>
    <td>${years}yr</td><td>$${starting.toLocaleString("en-US")}</td><td>$5,021,313</td><td>Dec 07 05:10</td>
    <td><a href="/nba/offers/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" class="tc-btn">VIEW &rsaquo;</a></td></tr>`;
  return mine.replace("<tbody>", `<tbody>${row}`);
}

function browser(after?: string) {
  return new RecordedBrowser({ [MY_OFFERS_URL]: mine, [freeAgentsUrl("Julian Phillips")]: pool, [offerFormUrl(PHILLIPS)]: form }, (url, _b, pages) => {
    if (url === FA_OFFER_SUBMIT_URL && after) pages.set(MY_OFFERS_URL, after);
  });
}

describe("the pages", () => {
  it("reads the pool: 26 free agents on active NBA teams, with each uuid", () => {
    const rows = parseFreeAgentsPage(pool);
    expect(rows).toHaveLength(26);
    expect(rows.find((r) => r.name === "Julian Phillips")).toEqual({ id: PHILLIPS, name: "Julian Phillips", pos: "F", nbaTeam: "HOU", status: "UFA" });
    expect(rows.find((r) => r.name === "Dru Smith")?.cap).toBe(1_980_000);
    expect(rows.find((r) => r.name === "Enrique Freeman")?.capNote).toBe("G-League Contract");
  });

  it("reads the offer form: the Hawks, their exceptions, his minimum and the minimum deal's length", () => {
    const f = parseOfferForm(form);
    expect(f.playerId).toBe(PHILLIPS);
    expect(f.playerName).toBe("Julian Phillips");
    expect(f.freeAgent).toBe(true);
    expect(f.teamIds).toEqual([HAWKS_TEAM_ID]);
    expect(f.exceptions[HAWKS_TEAM_ID]?.map((e) => [e.code, e.available, e.ceiling])).toEqual([
      ["MLE", false, 0],
      ["BAE", true, 5_477_000],
      ["Min", true, 0],
      ["Sign-and-Trade", true, 0],
      ["Other", true, 0],
    ]);
    expect(f.minSalary).toBe(2_449_421);
    expect(f.minMaxYears).toBe(2);
    expect(f.raisePct).toBe(5);
  });

  it("reads My Offers' and the pool's money cells whole: a K or M suffix is unread, never 15 dollars (audit H-07)", () => {
    const odd = withPhillips().replace("<td>$2,449,421</td><td>$5,021,313</td>", "<td>$2.4M</td><td>$5,021,313</td>");
    const row = parseMyOffers(odd).find((r) => r.name === "Julian Phillips");
    expect(row?.starting).toBeUndefined();
    expect(row?.total).toBe(5_021_313);
    expect(parseMyOffers(withPhillips()).find((r) => r.name === "Julian Phillips")?.starting).toBe(2_449_421);
  });

  it("reads My Offers: the summer's four offers, all finalized", () => {
    const rows = parseMyOffers(mine);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual({ offerId: "6189ff52-bb14-4977-889c-68551c7af03b", playerId: "78357d86-e8f5-4cce-86f1-bf99f9d76b2f", name: "Isaiah Jackson", status: "FINALIZED", years: 4, starting: 15_250_000, total: 65_575_000, submitted: "Jul 18 02:44" });
  });
});

describe("submitFaOffer", () => {
  it("posts FODS's own form at the minimum, then confirms from My Offers", async () => {
    const b = browser(withPhillips());
    const r = await submitFaOffer(b, offer);
    expect(b.posts).toEqual([
      { url: FA_OFFER_SUBMIT_URL, body: { player_id: PHILLIPS, offering_team_id: HAWKS_TEAM_ID, exception_used: "Min", years: "2", starting_salary: "2449421", raise_pct: "5", final_year_option: "team", notes: "", encoding: "urlencoded" } },
    ]);
    expect(r).toMatchObject({ outcome: "confirmed", posted: true, playerId: PHILLIPS, salary: 2_449_421, years: 2, status: "PENDING", offerId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" });
  });

  it("posts nothing while as many offers as Kyle allows are open to other players on My Offers (audit D-14)", async () => {
    const vincent = `<tr><td><a href="/nba/player/11111111-2222-4333-8444-555555555555">Gabe Vincent</a></td><td><span class="tc-tag">WITH AGENT</span></td><td>1yr</td><td>$2,296,274</td><td>$2,296,274</td><td>Dec 07 04:10</td><td><a href="/nba/offers/bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee" class="tc-btn">VIEW &rsaquo;</a></td></tr>`;
    const withVincent = mine.replace("<tbody>", `<tbody>${vincent}`);
    const b = new RecordedBrowser({ [MY_OFFERS_URL]: withVincent, [freeAgentsUrl("Julian Phillips")]: pool, [offerFormUrl(PHILLIPS)]: form });
    const r = await submitFaOffer(b, { ...offer, maxOpen: 1 });
    expect(b.posts).toEqual([]);
    expect(r).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/My Offers already shows 1 open offer \(Gabe Vincent, WITH AGENT\), and at most 1 may be open at a time; nothing was posted/) });
    // Under the limit it goes as before; the summer's finalized offers never count.
    const roomy = new RecordedBrowser({ [MY_OFFERS_URL]: withVincent, [freeAgentsUrl("Julian Phillips")]: pool, [offerFormUrl(PHILLIPS)]: form }, (url, _b, pages) => {
      if (url === FA_OFFER_SUBMIT_URL) pages.set(MY_OFFERS_URL, withPhillips().replace("<tbody>", `<tbody>${vincent}`));
    });
    expect((await submitFaOffer(roomy, { ...offer, maxOpen: 2 })).outcome).toBe("confirmed");
    expect((await submitFaOffer(browser(withPhillips()), { ...offer, maxOpen: 1 })).outcome).toBe("confirmed");
  });

  it("sends Kyle's raise as written, never the form's default, and refuses a form with no raise field or one that does not take it (audit D-24)", async () => {
    const flat = browser(withPhillips());
    expect((await submitFaOffer(flat, { ...offer, raisePct: 0 })).outcome).toBe("confirmed");
    expect(flat.posts[0]?.body).toMatchObject({ raise_pct: "0" });
    const noField = new RecordedBrowser({ [MY_OFFERS_URL]: mine, [freeAgentsUrl("Julian Phillips")]: pool, [offerFormUrl(PHILLIPS)]: form.replace(/<input[^>]*name="raise_pct"[^>]*>/, "") });
    expect(await submitFaOffer(noField, offer)).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/no raise field.*nothing was posted/) });
    const over = browser(withPhillips());
    expect(await submitFaOffer(over, { ...offer, raisePct: 9 })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/a 9% raise is outside what the form takes \(0 to 8%\)/) });
    expect([...noField.posts, ...over.posts]).toEqual([]);
  });

  it("posts nothing when an offer to him is already open", async () => {
    const b = new RecordedBrowser({ [MY_OFFERS_URL]: withPhillips("WITH AGENT"), [freeAgentsUrl("Julian Phillips")]: pool, [offerFormUrl(PHILLIPS)]: form });
    const r = await submitFaOffer(b, offer);
    expect(b.posts).toEqual([]);
    expect(r).toMatchObject({ outcome: "confirmed", posted: false, status: "WITH AGENT" });
  });

  it("an offer already there with other terms, or a status not known to be open, confirms nothing and posts nothing (audit B-30)", async () => {
    for (const [page, why] of [
      [withPhillips("WITH AGENT", 5_000_000, 2), /terms are not the approved ones/],
      [withPhillips("WITH AGENT", 2_449_421, 1), /terms are not the approved ones/],
      [withPhillips("LOST"), /not one known to be open/],
      [withPhillips("CLOSED"), /not one known to be open/],
    ] as const) {
      const b = new RecordedBrowser({ [MY_OFFERS_URL]: page, [freeAgentsUrl("Julian Phillips")]: pool, [offerFormUrl(PHILLIPS)]: form });
      const r = await submitFaOffer(b, offer);
      expect(b.posts).toEqual([]);
      expect(r).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(why) });
    }
    // The form unreadable: nothing to compare the row with.
    const b = new RecordedBrowser({ [MY_OFFERS_URL]: withPhillips("WITH AGENT"), [freeAgentsUrl("Julian Phillips")]: pool });
    expect(await submitFaOffer(b, offer)).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/could not be read to compare/) });
  });

  it("an old finalized offer to him does not count as open", async () => {
    const b = browser(withPhillips("PENDING"));
    b.set(MY_OFFERS_URL, withPhillips("REJECTED"));
    const r = await submitFaOffer(b, offer);
    expect(b.posts).toHaveLength(1);
    expect(r.outcome).toBe("failed"); // the re-read shows the same offer id as the rejected one: not a new offer
  });

  it("refuses a minimum over the cap, a deal longer than FODS allows, and a player not in the pool", async () => {
    for (const [input, why] of [
      [{ ...offer, maxSalary: 2_000_000 }, /over the \$2,000,000 cap/],
      [{ ...offer, years: 3 }, /at most 2 years/],
      [{ ...offer, name: "Somebody Else" }, /not in FODS's free-agent pool/],
    ] as const) {
      const b = browser(withPhillips());
      b.set(freeAgentsUrl("Somebody Else"), pool);
      const r = await submitFaOffer(b, input);
      expect(b.posts).toEqual([]);
      expect(r.outcome).toBe("failed");
      if (r.outcome === "failed") expect(r.reason).toMatch(why);
    }
  });

  it("refuses when the minimum exception is closed or the form offers another team", async () => {
    const closed = form.replace('{"code":"Min","label":"Minimum (any team)","available":true', '{"code":"Min","label":"Minimum (any team)","available":false');
    const other = form.replace(`<option value="${HAWKS_TEAM_ID}">`, '<option value="11111111-1111-1111-1111-aaaaaaaa0099">');
    for (const [page, why] of [
      [closed, /minimum exception is not open/],
      [other, /does not offer the Hawks/],
    ] as const) {
      const b = browser(withPhillips());
      b.set(offerFormUrl(PHILLIPS), page);
      const r = await submitFaOffer(b, offer);
      expect(b.posts).toEqual([]);
      if (r.outcome === "failed") expect(r.reason).toMatch(why);
      else throw new Error("expected a refusal");
    }
  });

  it("a post My Offers does not show is failed, with posted true (checked by hand, never re-sent)", async () => {
    const b = browser(); // the page never changes
    const r = await submitFaOffer(b, offer);
    expect(b.posts).toHaveLength(1);
    expect(r).toMatchObject({ outcome: "failed", posted: true });
  });
});

describe("the write gate", () => {
  it("lets the offer form through only when named, and never the race room or a change to an offer", () => {
    expect(() => assertAllowedWrite(FA_OFFER_SUBMIT_URL)).toThrow(ForbiddenWriteError);
    expect(() => assertAllowedWrite(FA_OFFER_SUBMIT_URL, ["fa-offer"])).not.toThrow();
    for (const u of [`/nba/fa/${PHILLIPS}/race/join`, `/nba/fa/${PHILLIPS}/race/message`, "/nba/offers/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/withdraw", `/nba/player/${PHILLIPS}/contract`, `/nba/player/${PHILLIPS}/drop`]) {
      expect(() => assertAllowedWrite(u, ["fa-offer", "gleague-bid", "two-way", "lineup"])).toThrow(ForbiddenWriteError);
    }
  });
});
