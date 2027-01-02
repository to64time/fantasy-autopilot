/**
 * The GMs pages under the League tab (Kyle, Dec 27 2026: "One page per owner: what they buy, what they turn down and
 * what they need, used to aim your trade pitches"; docs/GM-SCOUTING.md): the list of the other teams, best aim first,
 * each linking its own page, and one team's page. Made-up teams, players and owners in the snapshot's shape.
 */
import { describe, expect, it } from "vitest";
import type { ScoutReport, Scouting } from "@fa/planner/nba-scouting";

const empty = { bought: 0, sold: 0, swap: 0, dumped: 0, absorbed: 0 };
const report = (o: Partial<ScoutReport> & Pick<ScoutReport, "teamId" | "name">): ScoutReport => ({
  owners: [],
  reachable: true,
  buys: { trades: [], firstsSent: 0, firstsGot: 0, secondsSent: 0, secondsGot: 0, roles: { ...empty }, headline: "No trades in the feed." },
  withYou: { dms: 0, sent: [], theirs: [], inquiries: [], passes: [], answered: 0, pending: [], lines: [] },
  needs: { slots: [], asks: [], firsts: 0, seconds: 0, lockedFirsts: 0, shopping: [], offers: [], openToAll: false, lines: [] },
  aim: { score: 0, tone: "unknown", reasons: [], askedAbout: [], fits: [], deals: [], priceNote: "No trades to price them by: the league's going rate applies.", angle: "No clear fit tonight." },
  ...o,
});

const den = report({
  teamId: "den id",
  name: "Denver Nuggets",
  owners: ["Owner D"],
  buys: {
    trades: [{ at: "2026-12-10T20:00:00Z", partner: "Utah Jazz", got: ["Star Guard"], gave: ["Bench Wing", "2029 1st (DEN)"], role: "bought", firstsGot: 0, firstsSent: 1, secondsGot: 0, secondsSent: 0, bestGot: { name: "Star Guard", value: 2400, age: 27 }, bestSent: { name: "Bench Wing", value: 900 }, valued: true, withHawks: false, line: "*Trade* Denver gets Star Guard; Utah gets Bench Wing, 2029 1st (DEN)" }],
    firstsSent: 1, firstsGot: 0, secondsSent: 0, secondsGot: 0, roles: { ...empty, bought: 1 },
    paidFirst: { firsts: 1, player: "Star Guard", value: 2400, at: "2026-12-10T20:00:00Z" },
    headline: "A buyer: 1 bought, 0 sold; 1 first sent.",
  },
  withYou: {
    dms: 3, lastDm: "2026-12-24T18:00:00Z", answered: 1, medianHours: 2, pending: [{ at: "2026-12-26T06:00:00Z", line: "Vet Forward for 2030 2nd (DEN)" }],
    sent: [{ id: "o1", at: "2026-12-12T18:00:00Z", summary: "Vet Forward for Old Center + a 2nd", players: ["Vet Forward"], outcome: "passed", answer: { at: "2026-12-12T22:30:00Z", text: "not for me, thanks" }, hours: 4.5 }],
    theirs: [], inquiries: [{ id: "q1", at: "2026-12-24T18:00:00Z", players: ["Vet Forward"] }], passes: [{ player: "Vet Forward", n: 1 }],
    lines: ["Dec 12: Vet Forward for Old Center + a 2nd: passed (\"not for me, thanks\")."],
  },
  needs: { timeline: "contender", standing: { rank: 2, wins: 20, losses: 8 }, slots: ["F"], asks: [], payroll: 201_500_000, band: "tax", firsts: 2, seconds: 3, lockedFirsts: 1, shopping: [], offers: ["picks"], openToAll: false, lines: ["Contender: 3rd in the league now, 5th later."] },
  aim: {
    score: 2.5, tone: "warm", reasons: ["asked about Vet Forward (Dec 24)", "paid a 1st for a player (Dec 10)"], askedAbout: [{ name: "Vet Forward", at: "2026-12-24T18:00:00Z", how: "inquiry" }],
    fits: [{ player: "Vet Forward", slots: ["F"] }], deals: [{ player: "Vet Forward", deal: "Vet Forward for Old Center + 2030 2nd (DEN)", source: "deadline", state: "due" }],
    priceNote: "Has paid a 1st for a player of about 2,400 points a season (Star Guard, Dec 10); below that, no 1st from them.",
    angle: "They asked about Vet Forward (Dec 24): lead there. Has paid a 1st for ~2,400 pts.",
  },
});
const uta = report({ teamId: "uta", name: "Utah Jazz", reachable: false, aim: { ...report({ teamId: "x", name: "x" }).aim, tone: "cold", score: -1, angle: "No clear fit tonight. Passed on Bench Wing (Dec 1)." } });
const s: Scouting = { generatedAt: "2026-12-27T06:45:00Z", trades: 22, tradesSince: "2026-08-04T19:00:00Z", talkSince: "2026-11-27T00:00:00Z", reports: [den, uta], notes: [] };
const at = new Date("2026-12-27T06:45:00Z");

describe("the GMs pages", async () => {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  (globalThis as { React?: unknown }).React = React;
  const { ScoutingIndex, ScoutingReportView, reportFor, scoutingHref } = await import("../components/Scouting");

  it("list every other team best aim first, each linking its own page under the League tab", () => {
    const html = renderToStaticMarkup(React.createElement(ScoutingIndex, { s, at, league: "hawks" }));
    expect(html).toContain("the other 2 GMs");
    expect(html.indexOf("Denver Nuggets")).toBeLessThan(html.indexOf("Utah Jazz"));
    expect(html).toContain(`href="/l/hawks/league/gms/den%20id"`);
    expect(html).toContain("They asked about Vet Forward (Dec 24): lead there.");
    expect(html).toContain("a pitch can&#x27;t reach them yet");
    expect(html).toContain(">warm<");
    expect(html).toContain(">cold<");
    // One pitch waits for Kyle's Approve; 22 league trades since Aug 4.
    expect(html).toMatch(/PITCHES<\/div><div class="val">1</);
    expect(html).toContain("since Aug 4");
    expect(scoutingHref("hawks", "den id")).toBe("/l/hawks/league/gms/den%20id");
  });

  it("show one team's aim, what they buy, what they turned down and what they need", () => {
    const r = reportFor(s, "den id")!;
    const html = renderToStaticMarkup(React.createElement(ScoutingReportView, { s, r, at, league: "hawks" }));
    expect(html).toContain("Denver Nuggets · Owner D");
    expect(html).toContain("Has paid a 1st for a player of about 2,400 points a season");
    expect(html).toContain("deadline plan (due)");
    expect(html).toContain("Bought: Star Guard from Utah Jazz for Bench Wing, 2029 1st (DEN)");
    expect(html).toContain("got Star Guard 2,400; sent Bench Wing 900");
    expect(html).toContain(">passed<");
    expect(html).toContain("not for me, thanks");
    expect(html).toContain("Vet Forward ×1");
    expect(html).toContain("Waiting for your Approve: Vet Forward for 2030 2nd (DEN) (Dec 25)");
    expect(html).toContain("$201.5M");
    expect(html).toContain("2nd in the standings");
    expect(html).toContain("1 locked");
    expect(reportFor(s, "nobody")).toBeUndefined();
  });
});
