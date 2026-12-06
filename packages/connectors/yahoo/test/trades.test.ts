import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScrape, rosterFromScrape } from "@fa/connector-manual";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import {
  LoginRequiredError,
  RecordedBrowser, buildProposeBody, confirmationStep, decisionControl, parsePendingClaims, parseProposeForm, parseTradeOffers, parseTradeReviewPage, proposeTrade, proposeTradeUrl, readTradeOffers, respondTrade, teamPageUrl,
} from "../src/index";
import { renderProposePage, renderTeamPage, renderTradeReviewPage, type SyntheticOffer } from "./synthetic";

const root = new URL("../../../../", import.meta.url).pathname;
const ruleset = requireRuleset(JSON.parse(readFileSync(`${root}leagues/hypeseason/ruleset.v1.json`, "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const scrape = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows;
const team6 = scrape.filter((r) => r.team === 6);
const team3 = scrape.filter((r) => r.team === 3);
const ref = { leagueId: "751011", team: 6 };
const period = { season: 2026, week: 5 };
const teamUrl = teamPageUrl(ref, 6, 5);
const mine = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: scrape, ruleset, index });
const theirs = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 3, rows: scrape, ruleset, index });
const myWr = mine.players.filter((p) => p.position === "WR" && p.slot === "BN")[0]!;
const myRb = mine.players.filter((p) => p.position === "RB")[0]!;
const theirWr = theirs.players.filter((p) => p.position === "WR")[0]!;
const theirRb = theirs.players.filter((p) => p.position === "RB")[0]!;
const pk = (p: { yahooId?: string; id: string; name: string }) => ({ key: p.yahooId ?? p.id, name: p.name });
const offer: SyntheticOffer = { key: "751011.l.6.tr.17", otherTeam: 3, otherName: "Team Three", players: [pk(theirWr), pk(myWr)] };
const reviewUrl = `https://football.fantasysports.yahoo.com/f1/751011/6/tradereview?transaction_key=${encodeURIComponent(offer.key)}`;
const reviewPage = (extra: Partial<Parameters<typeof renderTradeReviewPage>[0]> = {}) => renderTradeReviewPage({ key: offer.key, otherTeam: 3, otherName: "Team Three", theirs: [pk(theirWr)], mine: [pk(myWr)], ...extra });
const base = () => ({ ref, leagueId: "hypeseason", period, ruleset, index });
const sides = { team: 3, give: [myWr.id], get: [theirWr.id] };

describe("parseTradeOffers", () => {
  it("reads each offer's team, review link, key and players, siding them by my roster, and ignores the nav's Trades link", () => {
    const html = renderTeamPage(team6, index, { tradeOffers: [offer, { key: "x2", otherTeam: 9, otherName: "Nine", players: [pk(myRb), { key: "DEF:Lions", name: "Lions" }], noLink: true }] });
    const page = parseTradeOffers(html, { leagueId: "751011", myTeam: 6, myKeys: team6.map((r) => r.yahooId) });
    expect(page.offers).toHaveLength(2);
    expect(page.offers[0]).toMatchObject({ key: offer.key, otherTeam: 3, otherTeamName: "Team Three", give: [myWr.yahooId], get: [theirWr.yahooId], unsided: [] });
    expect(page.offers[0]!.reviewUrl).toMatch(/tradereview\?transaction_key=/);
    expect(page.offers[0]!.names[myWr.yahooId!]).toBe(myWr.name);
    expect(page.offers[1]).toMatchObject({ otherTeam: 9, give: [myRb.yahooId], get: ["DEF:Lions"], key: undefined });
    expect(parseTradeOffers(renderTeamPage(team6, index), { leagueId: "751011", myTeam: 6 }).offers).toEqual([]);
    expect(parsePendingClaims(html)).toEqual([]);
  });
  it("leaves the side unknown without a roster, and finds offers in a trade block with no review link", () => {
    const html = renderTeamPage(team6, index, { tradeOffers: [{ ...offer, noLink: true }] });
    const page = parseTradeOffers(html, { leagueId: "751011", myTeam: 6 });
    expect(page.offers[0]).toMatchObject({ give: [], get: [], unsided: [theirWr.yahooId, myWr.yahooId], otherTeam: 3 });
  });
});

describe("parseTradeReviewPage and decisionControl", () => {
  it("keeps the hidden fields, lists every player and the buttons, and picks exactly one per decision", () => {
    const page = parseTradeReviewPage(reviewPage(), { leagueId: "751011", myTeam: 6 })!;
    expect(page.action).toBe("/f1/751011/6/tradereview");
    expect(page.fields).toEqual([{ name: "crumb", value: "crumb-abc" }, { name: "transaction_key", value: offer.key }]);
    expect(page.players).toEqual([theirWr.yahooId, myWr.yahooId]);
    expect(page.otherTeams).toEqual([{ team: 3, name: "Team Three" }]);
    expect(page.submits.map((s) => s.label)).toEqual(["Accept Trade", "Reject Trade", "Counter Offer"]);
    expect(decisionControl(page, "accept")).toEqual({ name: "accept", value: "Accept Trade", label: "Accept Trade" });
    expect(decisionControl(page, "reject")).toEqual({ name: "reject", value: "Reject Trade", label: "Reject Trade" });
    expect(decisionControl({ submits: [] }, "accept")).toBeUndefined();
    expect(parseTradeReviewPage(reviewPage({ noButtons: true }), { leagueId: "751011", myTeam: 6 })).toBeUndefined();
    expect(parseTradeReviewPage(renderTeamPage(team6, index), { leagueId: "751011", myTeam: 6 })).toBeUndefined();
  });
});

describe("parseProposeForm and buildProposeBody", () => {
  const html = renderProposePage({ otherTeam: 3, otherName: "Team Three", mine: team6.map((r) => ({ key: r.yahooId, name: r.name })), theirs: team3.map((r) => ({ key: r.yahooId, name: r.name })) });
  it("offers one choice per player, keeps the hidden fields, and posts exactly the wanted players with the note and the send button", () => {
    const form = parseProposeForm(html)!;
    expect(form.action).toBe("/f1/751011/6/proposetrade");
    expect(form.fields).toEqual([{ name: "crumb", value: "crumb-abc" }, { name: "tid", value: "3" }]);
    expect(form.choices).toHaveLength(team6.length + team3.length);
    expect(form.noteField).toBe("note");
    const built = buildProposeBody(form, { players: [myWr.yahooId!, theirWr.yahooId!], note: "hi" });
    expect(built.ok).toBe(true);
    expect(built.body.toString()).toBe(`crumb=crumb-abc&tid=3&yplayers%5B%5D=${myWr.yahooId}&tplayers%5B%5D=${theirWr.yahooId}&note=hi&submit=Send+Trade+Proposal`);
    expect(buildProposeBody(form, { players: ["999"] })).toMatchObject({ ok: false, problems: [expect.stringMatching(/does not offer/)] });
    const pre = parseProposeForm(renderProposePage({ otherTeam: 3, otherName: "T", mine: [pk(myWr), pk(myRb)], theirs: [pk(theirWr)], preselected: myRb.yahooId }))!;
    expect(buildProposeBody(pre, { players: [myWr.yahooId!, theirWr.yahooId!] })).toMatchObject({ ok: false, problems: [expect.stringMatching(/pre-selects/)] });
    const noNote = parseProposeForm(renderProposePage({ otherTeam: 3, otherName: "T", mine: [pk(myWr)], theirs: [pk(theirWr)], noNote: true }))!;
    expect(buildProposeBody(noNote, { players: [myWr.yahooId!], note: "x" })).toMatchObject({ ok: false, problems: [expect.stringMatching(/no note field/)] });
    expect(parseProposeForm(renderProposePage({ otherTeam: 3, otherName: "T", mine: [], theirs: [], noForm: true }))).toBeUndefined();
  });
  it("recognises a review-and-send step and nothing else", () => {
    const step = confirmationStep(renderProposePage({ otherTeam: 3, otherName: "T", mine: [], theirs: [], stage2: { give: ["1"], get: ["2"] } }))!;
    expect(step.action).toBe("/f1/751011/6/proposetrade");
    expect(step.body.toString()).toBe("crumb=crumb-abc&stage=2&tid=3&yplayers%5B%5D=1&tplayers%5B%5D=2&submit=Confirm+and+Send");
    expect(confirmationStep(html)).toBeUndefined();
    expect(confirmationStep("<html>ok</html>")).toBeUndefined();
  });
});

describe("readTradeOffers", () => {
  it("returns the offers in canonical ids with names, and flags what did not resolve", async () => {
    const browser = new RecordedBrowser({ [teamUrl]: renderTeamPage(team6, index, { tradeOffers: [offer, { key: "x", otherTeam: 4, otherName: "Four", players: [pk(myRb), { key: "424242", name: "Nobody Known" }] }] }) });
    const r = await readTradeOffers(browser, base());
    expect(r.offers).toHaveLength(2);
    expect(r.offers[0]).toMatchObject({ id: offer.key, otherTeam: 3, give: [myWr.id], get: [theirWr.id], unresolved: [] });
    expect(r.offers[0]!.names[myWr.id]).toBe(myWr.name);
    expect(r.offers[1]).toMatchObject({ give: [myRb.id], get: [], unresolved: ["424242"] });
    await expect(readTradeOffers(new RecordedBrowser({ [teamUrl]: renderTeamPage([], index, { login: true }) }), base())).rejects.toThrow(/login/);
  });
});

describe("respondTrade", () => {
  const pages = (review = reviewPage()) => ({ [teamUrl]: renderTeamPage(team6, index, { tradeOffers: [offer] }), [reviewUrl]: review });
  it("rejects an offer: one post with the reject button, confirmed when the re-read no longer lists it", async () => {
    const browser = new RecordedBrowser(pages(), (url, body, p) => {
      expect(url).toBe("https://football.fantasysports.yahoo.com/f1/751011/6/tradereview");
      expect(body.toString()).toBe(`crumb=crumb-abc&transaction_key=${encodeURIComponent(offer.key)}&reject=Reject+Trade`);
      p.set(teamUrl, renderTeamPage(team6, index));
    });
    const r = await respondTrade(browser, { ...base(), ...sides, decision: "reject" });
    expect(r).toMatchObject({ outcome: "confirmed", posted: true, what: "rejected", rosterChanged: false });
    expect(browser.posts).toHaveLength(1);
  });
  it("accepts an offer and notices when the re-read already shows the new player", async () => {
    const browser = new RecordedBrowser(pages(), (_u, body, p) => {
      expect(body.get("accept")).toBe("Accept Trade");
      p.set(teamUrl, renderTeamPage([...team6.filter((r) => r.yahooId !== myWr.yahooId), { ...team3.find((r) => r.yahooId === theirWr.yahooId)!, team: 6, slot: "BN" }], index));
    });
    expect(await respondTrade(browser, { ...base(), ...sides, decision: "accept" })).toMatchObject({ outcome: "confirmed", what: "accepted", rosterChanged: true });
  });
  it("never sends a review form whose method is not POST (audit, needs-confirmation 10)", async () => {
    const browser = new RecordedBrowser(pages(reviewPage().replace('method="post"', 'method="get"')));
    expect(await respondTrade(browser, { ...base(), ...sides, decision: "reject" })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/method is get/) });
    expect(browser.posts).toEqual([]);
  });
  it("accepts an offer that Yahoo then lists for league review (same players, no review link): confirmed with a note", async () => {
    const browser = new RecordedBrowser(pages(), (_u, _b, p) => {
      p.set(teamUrl, renderTeamPage(team6, index, { tradeOffers: [{ ...offer, noLink: true }] }));
    });
    const r = await respondTrade(browser, { ...base(), ...sides, decision: "accept" });
    expect(r).toMatchObject({ outcome: "confirmed", what: "accepted", rosterChanged: false, note: expect.stringMatching(/league review/) });
    expect(browser.posts).toHaveLength(1);
  });
  it("refuses before posting: a protected player given away, no matching offer, no review link, players missing or extra on the review page, no button", async () => {
    const protectedGive = await respondTrade(new RecordedBrowser(pages()), { ...base(), ...sides, decision: "accept", protectedPlayerIds: [myWr.id] });
    expect(protectedGive).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/protected player/) });
    expect(await respondTrade(new RecordedBrowser(pages()), { ...base(), ...sides, decision: "reject", protectedPlayerIds: [myWr.id] })).toMatchObject({ posted: true });
    const other = await respondTrade(new RecordedBrowser(pages()), { ...base(), team: 3, give: [myRb.id], get: [theirWr.id], decision: "reject" });
    expect(other).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/no pending offer matches/) });
    const noLink = await respondTrade(new RecordedBrowser({ [teamUrl]: renderTeamPage(team6, index, { tradeOffers: [{ ...offer, noLink: true }] }) }), { ...base(), ...sides, decision: "reject" });
    expect(noLink).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/no review link/) });
    const missing = await respondTrade(new RecordedBrowser(pages(reviewPage({ mine: [] }))), { ...base(), ...sides, decision: "reject" });
    expect(missing).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/does not name every player/) });
    const extra = await respondTrade(new RecordedBrowser(pages(reviewPage({ mine: [pk(myWr), pk(myRb)] }))), { ...base(), ...sides, decision: "reject" });
    expect(extra).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not part of the offer/) });
    const answered = await respondTrade(new RecordedBrowser(pages(reviewPage({ noButtons: true }))), { ...base(), ...sides, decision: "reject" });
    expect(answered).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/no trade form/) });
    const none = await respondTrade(new RecordedBrowser({ [teamUrl]: renderTeamPage(team6, index) }), { ...base(), ...sides, decision: "reject" });
    expect(none).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/no pending trade offer/) });
  });
  it("fails after a reject that the re-read still lists, with or without a review link (a rejected trade is never reviewed)", async () => {
    const browser = new RecordedBrowser(pages(), (_u, _b, p) => {
      p.set(teamUrl, renderTeamPage(team6, index, { tradeOffers: [{ ...offer, noLink: true }] }));
    });
    expect(await respondTrade(browser, { ...base(), ...sides, decision: "reject" })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/still listed after the reject/) });
  });
  it("fails after posting when the re-read is not a whole roster: an error page, or my side of the trade missing", async () => {
    for (const decision of ["accept", "reject"] as const) {
      const errorPage = new RecordedBrowser(pages(), (_u, _b, p) => {
        p.set(teamUrl, "<html><body><div class='error'>Something went wrong. Please try again later.</div></body></html>");
      });
      expect(await respondTrade(errorPage, { ...base(), ...sides, decision })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/not a team page/) });
      expect(errorPage.posts).toHaveLength(1);
    }
    const partial = new RecordedBrowser(pages(), (_u, _b, p) => {
      p.set(teamUrl, renderTeamPage(team6.filter((r) => r.yahooId !== myWr.yahooId), index, { tradeOffers: [offer] }));
    });
    expect(await respondTrade(partial, { ...base(), ...sides, decision: "accept" })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/neither side/) });
  });
  it("confirms an accept the roster already shows, posting nothing, whoever answered it (audit BUG-043)", async () => {
    const traded = renderTeamPage([...team6.filter((r) => r.yahooId !== myWr.yahooId), { ...team3.find((r) => r.yahooId === theirWr.yahooId)!, team: 6, slot: "BN" }], index);
    const browser = new RecordedBrowser({ [teamUrl]: traded });
    const r = await respondTrade(browser, { ...base(), ...sides, decision: "accept" });
    expect(r).toMatchObject({ outcome: "confirmed", posted: false, what: "accepted", rosterChanged: true, note: expect.stringMatching(/already shows the trade before any send.*nothing posted/) });
    expect(browser.posts).toEqual([]);
    // A reject is never confirmed from the trade having gone through.
    expect(await respondTrade(new RecordedBrowser({ [teamUrl]: traded }), { ...base(), ...sides, decision: "reject" })).toMatchObject({ outcome: "failed", posted: false });
  });
  it("after an earlier send whose run ended before its ledger write, judges the first read as that send's re-read (audit BUG-043)", async () => {
    // The offer gone and my side whole: a reject's end is the same either way, so it is confirmed. Nothing is posted.
    const gone = new RecordedBrowser({ [teamUrl]: renderTeamPage(team6, index) });
    expect(await respondTrade(gone, { ...base(), ...sides, decision: "reject", earlierSend: true })).toMatchObject({ outcome: "confirmed", posted: false, what: "rejected", rosterChanged: false, note: expect.stringMatching(/no longer pending/) });
    expect(gone.posts).toEqual([]);
    // An accept is proven only by the roster (audit BUG-088): gone with the roster unchanged is not "accepted" (it may
    // have been withdrawn after a send that never left). Unverified, nothing sent again.
    const goneAccept = new RecordedBrowser({ [teamUrl]: renderTeamPage(team6, index) });
    expect(await respondTrade(goneAccept, { ...base(), ...sides, decision: "accept", earlierSend: true })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/the offer is gone and the roster does not show the trade/) });
    expect(goneAccept.posts).toEqual([]);
    // An accept listed without a review link waits for the league's review.
    const review = new RecordedBrowser({ [teamUrl]: renderTeamPage(team6, index, { tradeOffers: [{ ...offer, noLink: true }] }) });
    expect(await respondTrade(review, { ...base(), ...sides, decision: "accept", earlierSend: true })).toMatchObject({ outcome: "confirmed", posted: false, note: expect.stringMatching(/league review/) });
    expect(review.posts).toEqual([]);
    // A reject still listed did not take, and is not sent blind: refused, as before.
    const listed = new RecordedBrowser({ [teamUrl]: renderTeamPage(team6, index, { tradeOffers: [{ ...offer, noLink: true }] }) });
    expect(await respondTrade(listed, { ...base(), ...sides, decision: "reject", earlierSend: true })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/no review link/) });
    // Still pending with its review link: the earlier send never took, so the answer is sent now, once.
    const pending = new RecordedBrowser(pages(), (_u, _b, p) => {
      p.set(teamUrl, renderTeamPage(team6, index));
    });
    expect(await respondTrade(pending, { ...base(), ...sides, decision: "reject", earlierSend: true })).toMatchObject({ outcome: "confirmed", posted: true, what: "rejected" });
    expect(pending.posts).toHaveLength(1);
    // My side of the trade not whole: nothing is confirmed.
    const partial = new RecordedBrowser({ [teamUrl]: renderTeamPage(team6.filter((r) => r.yahooId !== myWr.yahooId), index) });
    expect(await respondTrade(partial, { ...base(), ...sides, decision: "reject", earlierSend: true })).toMatchObject({ outcome: "failed", posted: false });
  });
  it("fails after posting when the offer is still pending, and stops at a login page on the review", async () => {
    const stuck = new RecordedBrowser(pages(), () => "<html>ok</html>");
    expect(await respondTrade(stuck, { ...base(), ...sides, decision: "reject" })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/still pending/) });
    const login = new RecordedBrowser(pages(renderTeamPage([], index, { login: true })));
    await expect(respondTrade(login, { ...base(), ...sides, decision: "reject" })).rejects.toBeInstanceOf(LoginRequiredError);
    expect(login.posts).toEqual([]);
  });
});

describe("proposeTrade", () => {
  const formUrl = proposeTradeUrl(ref, 3);
  it("opens the propose page at the address another team's page links to (seen Dec 6 2026)", () => {
    expect(formUrl).toBe("https://football.fantasysports.yahoo.com/f1/751011/6/proposetrade?stage=1&mid2=3");
  });
  const postUrl = "https://football.fantasysports.yahoo.com/f1/751011/6/proposetrade";
  const proposeHtml = renderProposePage({ otherTeam: 3, otherName: "Team Three", mine: team6.map((r) => ({ key: r.yahooId, name: r.name })), theirs: team3.map((r) => ({ key: r.yahooId, name: r.name })) });
  const pages = (form = proposeHtml) => ({ [teamUrl]: renderTeamPage(team6, index), [formUrl]: form });
  const listed = () => renderTeamPage(team6, index, { tradeOffers: [{ ...offer, key: "new" }] });
  it("posts the proposal once and confirms it from a re-read that lists it as pending", async () => {
    const browser = new RecordedBrowser(pages(), (url, body, p) => {
      expect(url).toBe(postUrl);
      expect(body.getAll("yplayers[]")).toEqual([myWr.yahooId]);
      expect(body.getAll("tplayers[]")).toEqual([theirWr.yahooId]);
      expect(body.get("note")).toBe("Fair?");
      p.set(teamUrl, listed());
    });
    const r = await proposeTrade(browser, { ...base(), ...sides, note: "Fair?" });
    expect(r).toMatchObject({ outcome: "confirmed", posted: true, what: "proposed" });
    expect(browser.posts).toHaveLength(1);
  });
  it("never sends a propose form, or its review-and-send step, whose method is not POST (audit, needs-confirmation 10)", async () => {
    const getForm = new RecordedBrowser(pages(proposeHtml.replace('method="post"', 'method="get"')));
    expect(await proposeTrade(getForm, { ...base(), ...sides })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/method is get/) });
    expect(getForm.posts).toEqual([]);
    // The step after the proposal went out: not sent, and the move is a posted, unconfirmed one.
    const getStep = new RecordedBrowser(pages(), () => renderProposePage({ otherTeam: 3, otherName: "T", mine: [], theirs: [], stage2: { give: [myWr.yahooId!], get: [theirWr.yahooId!] } }).replace('method="post"', 'method="get"'));
    expect(await proposeTrade(getStep, { ...base(), ...sides })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/step's form method is get/) });
    expect(getStep.posts).toHaveLength(1);
  });
  it("goes through a review-and-send step when Yahoo shows one, posting it exactly once", async () => {
    let n = 0;
    const browser = new RecordedBrowser(pages(), (_u, body, p) => {
      n++;
      if (n === 1) return renderProposePage({ otherTeam: 3, otherName: "T", mine: [], theirs: [], stage2: { give: [myWr.yahooId!], get: [theirWr.yahooId!] } });
      expect(body.get("stage")).toBe("2");
      p.set(teamUrl, listed());
    });
    expect(await proposeTrade(browser, { ...base(), ...sides })).toMatchObject({ outcome: "confirmed", what: "proposed" });
    expect(browser.posts).toHaveLength(2);
  });
  it("refuses before posting: a protected player, a player not on my roster, one already on it, an identical pending offer, a missing form", async () => {
    expect(await proposeTrade(new RecordedBrowser(pages()), { ...base(), ...sides, protectedPlayerIds: [myWr.id] })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/protected player/) });
    expect(await proposeTrade(new RecordedBrowser(pages()), { ...base(), team: 3, give: [theirRb.id], get: [theirWr.id] })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not on the roster/) });
    expect(await proposeTrade(new RecordedBrowser(pages()), { ...base(), team: 3, give: [myWr.id], get: [myRb.id] })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/already on my roster/) });
    expect(await proposeTrade(new RecordedBrowser({ ...pages(), [teamUrl]: listed() }), { ...base(), ...sides })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/identical offer/) });
    expect(await proposeTrade(new RecordedBrowser(pages(renderProposePage({ otherTeam: 3, otherName: "T", mine: [], theirs: [], noForm: true }))), { ...base(), ...sides })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/no propose form/) });
    expect(await proposeTrade(new RecordedBrowser(pages()), { ...base(), team: 6, give: [myWr.id], get: [theirWr.id] })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/own team/) });
    expect(await proposeTrade(new RecordedBrowser(pages()), { ...base(), team: 3, give: [], get: [theirWr.id] })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/each side/) });
  });
  it("confirms a proposal Yahoo already lists after an earlier send, and a trade the roster already shows; nothing posted (audit BUG-043)", async () => {
    const already = new RecordedBrowser({ ...pages(), [teamUrl]: listed() });
    expect(await proposeTrade(already, { ...base(), ...sides, earlierSend: true })).toMatchObject({ outcome: "confirmed", posted: false, what: "proposed", note: expect.stringMatching(/listed as pending before any send.*nothing posted/) });
    expect(already.posts).toEqual([]);
    const traded = new RecordedBrowser({ ...pages(), [teamUrl]: renderTeamPage([...team6.filter((r) => r.yahooId !== myWr.yahooId), { ...team3.find((r) => r.yahooId === theirWr.yahooId)!, team: 6, slot: "BN" }], index) });
    expect(await proposeTrade(traded, { ...base(), ...sides })).toMatchObject({ outcome: "confirmed", posted: false, rosterChanged: true, note: expect.stringMatching(/already shows the trade/) });
    expect(traded.posts).toEqual([]);
    // Not listed after an earlier send, roster unchanged: it may have left and been answered already, so nothing is sent
    // again (audit BUG-089); unverified. A send whose mark was cleared (it never left) is no earlier send: sent, once.
    const unsure = new RecordedBrowser(pages(), (_u, _b, p) => {
      p.set(teamUrl, listed());
    });
    expect(await proposeTrade(unsure, { ...base(), ...sides, earlierSend: true })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/nothing was sent again/) });
    expect(unsure.posts).toEqual([]);
    const fresh = new RecordedBrowser(pages(), (_u, _b, p) => {
      p.set(teamUrl, listed());
    });
    expect(await proposeTrade(fresh, { ...base(), ...sides, earlierSend: false })).toMatchObject({ outcome: "confirmed", posted: true });
    expect(fresh.posts).toHaveLength(1);
  });
  it("fails after posting when the re-read does not list the proposal", async () => {
    const silent = new RecordedBrowser(pages(), () => "<html>ok</html>");
    expect(await proposeTrade(silent, { ...base(), ...sides })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/does not list the proposal/) });
    expect(silent.posts).toHaveLength(1);
  });
});
