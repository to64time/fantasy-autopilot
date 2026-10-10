/**
 * Rehearsal for the PC executor: a local server stands in for Yahoo (synthetic team page from the
 * Week 5 scrape, a roster form that applies what is posted), and the real Playwright browser class
 * drives it through setLineup. Proves the browser plumbing end to end without touching Yahoo.
 *   pnpm yahoo:rehearse            (CHROME_PATH=... to use an installed Chrome; HEADLESS=0 to watch)
 */
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { parseScrape, rosterFromScrape } from "@fa/connector-manual";
import { setLineup } from "@fa/connector-yahoo";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { requireRuleset } from "@fa/rules";
import { PlaywrightYahooBrowser } from "../apps/pc-executor/src/playwright-browser";
import { renderTeamPage } from "../packages/connectors/yahoo/test/synthetic";

const ruleset = requireRuleset(JSON.parse(readFileSync("leagues/hypeseason/ruleset.v1.json", "utf8")));
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const scrape = parseScrape(readFileSync("fixtures/hypeseason/scrape-2026-w05.txt", "utf8")).rows;
let team6 = scrape.filter((r) => r.team === 6);
const posts: string[] = [];
const server = createServer((req, res) => {
  if (req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      posts.push(body);
      const p = new URLSearchParams(body);
      team6 = team6.map((r) => ({ ...r, slot: p.get(`pos[${r.yahooId}]`) ?? r.slot }));
      res.writeHead(302, { location: "/f1/751011/6?week=5" }).end();
    });
    return;
  }
  res.writeHead(200, { "content-type": "text/html" }).end(renderTeamPage(team6, index));
});
await new Promise<void>((r) => server.listen(8765, r));
const browser = new PlaywrightYahooBrowser({ profileDir: process.env.YAHOO_PROFILE_DIR ?? ".yahoo-profile-rehearsal", headless: process.env.HEADLESS !== "0", executablePath: process.env.CHROME_PATH, politeDelayMs: 0 });
const current = rosterFromScrape({ leagueId: "hypeseason", season: 2026, team: 6, rows: scrape, ruleset, index });
const b = current.players.find((p) => p.name === "Jacoby Brissett")!, c = current.players.find((p) => p.name === "Caleb Williams")!;
const lineup = current.lineup.map((a) => (a.playerId === b.id ? { ...a, slot: "BN" } : a.playerId === c.id ? { ...a, slot: "QB" } : a));
// Point the connector at the local server by rewriting the host inside the browser's fetches.
const real = browser.get.bind(browser), realPost = browser.post.bind(browser);
browser.get = (u) => real(u.replace("https://football.fantasysports.yahoo.com", "http://127.0.0.1:8765"));
browser.post = (u, body) => realPost(u.replace("https://football.fantasysports.yahoo.com", "http://127.0.0.1:8765"), body);
try {
  const r = await setLineup(browser, { ref: { leagueId: "751011", team: 6 }, leagueId: "hypeseason", period: { season: 2026, week: 5 }, ruleset, index, lineup });
  console.log(JSON.stringify({ outcome: r.outcome, posted: r.posted, moves: (r as any).moves, reason: (r as any).reason }, null, 1));
  console.log("posts:", posts.length, posts[0]?.slice(0, 120));
} finally {
  await browser.close();
  server.close();
}
