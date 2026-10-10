/**
 * The ATMFL scrape format: one line per roster row for every team in the league,
 *   <team>,<week>,<slot>,<yahooId|DEF:Name>,<fanPts>,<projPts>,<status>|<player name>
 * between SCRAPE_BEGIN and SCRAPE_END (anything outside is ignored). Produced by
 * scripts/yahoo_scrape.js in the ATMFL repo from Yahoo's team pages.
 */
export interface ScrapeRow {
  team: number;
  week: number;
  slot: string;
  yahooId: string;
  /** Yahoo's posted points, when the game has been played. */
  points?: number;
  /** Yahoo's projected points for the week (0 on a bye). */
  projected?: number;
  /** Yahoo injury designation: "", Q, D, O, IR, IR-R, PUP-R, NFI-R, CEL, SUSP, NA. */
  status: string;
  name: string;
  /** True when Yahoo's row showed "Bye" in the points column. */
  bye: boolean;
}

export interface ScrapeParseResult {
  rows: ScrapeRow[];
  /** Lines inside the markers that did not parse. */
  skipped: string[];
}

export function parseScrape(text: string): ScrapeParseResult {
  const body = text.includes("SCRAPE_BEGIN") ? text.split("SCRAPE_BEGIN", 2)[1]! : text;
  const inner = body.includes("SCRAPE_END") ? body.split("SCRAPE_END", 1)[0]! : body;
  const rows: ScrapeRow[] = [];
  const skipped: string[] = [];
  for (const raw of inner.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const bar = line.indexOf("|");
    const left = bar >= 0 ? line.slice(0, bar) : line;
    const name = bar >= 0 ? line.slice(bar + 1).trim() : "";
    const v = left.split(",");
    if (v.length !== 7) {
      skipped.push(line);
      continue;
    }
    const [t, w, slot, yid, ptsRaw, projRaw, status] = v as [string, string, string, string, string, string, string];
    const team = Number(t);
    const week = Number(w);
    if (!Number.isInteger(team) || !Number.isInteger(week) || !slot || !yid) {
      skipped.push(line);
      continue;
    }
    // Yahoo shifts bye rows: "Bye" lands in the Fan Pts column and "% rostered" in Proj Pts.
    const bye = ptsRaw === "Bye";
    const points = bye || ptsRaw === "" ? undefined : Number(ptsRaw);
    const projected = bye ? 0 : projRaw === "" ? undefined : Number(projRaw);
    if ((points !== undefined && !Number.isFinite(points)) || (projected !== undefined && !Number.isFinite(projected))) {
      skipped.push(line);
      continue;
    }
    rows.push({ team, week, slot, yahooId: yid, points, projected, status: status.trim(), name: name || yid.replace(/^DEF:/, ""), bye });
  }
  return { rows, skipped };
}
