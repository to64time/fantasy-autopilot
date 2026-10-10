/** Writes the synthetic Yahoo team page used by the connector tests, for inspection next to a real capture. */
import { readFileSync, writeFileSync } from "node:fs";
import { parseScrape } from "@fa/connector-manual";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { renderTeamPage } from "../packages/connectors/yahoo/test/synthetic";

const rows = parseScrape(readFileSync("fixtures/hypeseason/scrape-2026-w05.txt", "utf8")).rows.filter((r) => r.team === 6);
const html = renderTeamPage(rows, indexFromCrosswalkFile(fixtureCrosswalkPath(2026)));
writeFileSync("fixtures/hypeseason/yahoo/team-6-w05.synthetic.html", html);
console.log(`wrote ${html.length} bytes`);
