/**
 * Renders a Yahoo-shaped team page from scrape rows, with the markup features the parser relies on
 * (statTable ids, header columns with colspans, player/team links, status classes, the roster edit
 * form with one slot <select> per row). It is a stand-in until Kyle saves a real page (see
 * docs/YAHOO-CONNECTOR.md); the real page must be added to the fixtures and these tests pointed at it.
 */
import type { ScrapeRow } from "@fa/connector-manual";
import type { PlayerIndex } from "@fa/players";

const SLOT_OPTIONS = ["QB", "RB", "WR", "TE", "W/T", "W/R", "K", "DEF", "BN"];
const LABEL: Record<string, string> = { ARI: "Ari", ATL: "Atl", BAL: "Bal", BUF: "Buf", CAR: "Car", CHI: "Chi", CIN: "Cin", CLE: "Cle", DAL: "Dal", DEN: "Den", DET: "Det", GB: "GB", HOU: "Hou", IND: "Ind", JAX: "Jax", KC: "KC", LV: "LV", LAC: "LAC", LA: "LAR", MIA: "Mia", MIN: "Min", NE: "NE", NO: "NO", NYG: "NYG", NYJ: "NYJ", PHI: "Phi", PIT: "Pit", SF: "SF", SEA: "Sea", TB: "TB", TEN: "Ten", WAS: "Was" };

export interface RenderOptions {
  /** Rows with no slot control (game started). */
  locked?: ReadonlySet<string>;
  /** Replace the page with Yahoo's login form. */
  login?: boolean;
  crumb?: string;
  /** Leave the edit form out entirely. */
  noForm?: boolean;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

function optionsFor(slot: string, position: string | undefined): string[] {
  const eligible: Record<string, string[]> = { QB: ["QB", "BN"], RB: ["RB", "W/R", "BN"], WR: ["WR", "W/T", "W/R", "BN"], TE: ["TE", "W/T", "BN"], K: ["K", "BN"], DEF: ["DEF", "BN"] };
  const opts = position ? (eligible[position] ?? SLOT_OPTIONS) : SLOT_OPTIONS;
  return opts.includes(slot) ? opts : [...opts, slot];
}

export function renderTeamPage(rows: ScrapeRow[], index: PlayerIndex, opts: RenderOptions = {}): string {
  if (opts.login) {
    return `<!doctype html><html><head><title>Yahoo - login</title></head><body><form action="https://login.yahoo.com/" method="post"><input name="username"><input name="passwd" type="password"></form></body></html>`;
  }
  const week = rows[0]?.week ?? 0;
  const team = rows[0]?.team ?? 0;
  const groups: Array<[string, (r: ScrapeRow) => boolean]> = [
    ["Offense", (r) => !["K", "DEF"].includes(r.slot) && !r.yahooId.startsWith("DEF:") && !isKicker(r, index)],
    ["Kickers", (r) => r.slot === "K" || isKicker(r, index)],
    ["Defense/Special Teams", (r) => r.slot === "DEF" || r.yahooId.startsWith("DEF:")],
  ];
  const tables = groups.map(([title, pick], i) => {
    const body = rows.filter(pick).map((r) => renderRow(r, index, opts)).join("\n");
    return `<table id="statTable${i}" class="Table Ta-start">
<thead><tr><th colspan="3">${title}</th><th colspan="2">Fantasy</th><th colspan="3">Season</th></tr>
<tr><th>Pos</th><th class="edit Js-hidden">Edit</th><th>${title}</th><th>Bye</th><th>Fan Pts</th><th>Proj Pts</th><th>% Start</th><th>% Rost</th><th>Rank</th></tr></thead>
<tbody>
${body}
</tbody></table>`;
  });
  const form = opts.noForm
    ? tables.join("\n")
    : `<form id="roster-edit-form" action="/f1/751011/${team}/editroster" method="post">
<input type="hidden" name="crumb" value="${opts.crumb ?? "crumb-abc"}">
<input type="hidden" name="week" value="${week}">
<input type="hidden" name="stat1" value="S">
${tables.join("\n")}
<input type="submit" name="jsubmit" value="Save Changes" class="Hidden">
</form>`;
  return `<!doctype html><html><head><title>HypeSeason - Yahoo Fantasy Football</title></head><body>
<div id="team-nav"><select name="week">${[week - 1, week, week + 1].map((w) => `<option value="${w}"${w === week ? " selected" : ""}>Week ${w}</option>`).join("")}</select></div>
${form}
</body></html>`;
}

function isKicker(r: ScrapeRow, index: PlayerIndex): boolean {
  return index.byId("yahoo", r.yahooId)?.position === "K";
}

function renderRow(r: ScrapeRow, index: PlayerIndex, opts: RenderOptions): string {
  const isDef = r.yahooId.startsWith("DEF:");
  const rec = isDef ? undefined : index.byId("yahoo", r.yahooId);
  const teamPos = rec?.team && rec.position ? `<span class="Fz-xxs">${LABEL[rec.team] ?? rec.team} - ${rec.position}</span>` : "";
  const link = isDef
    ? `<a class="Nowrap name F-link" href="https://sports.yahoo.com/nfl/teams/${r.name.toLowerCase()}/">${esc(r.name)}</a><span class="Fz-xxs">${isDef ? "DEF" : ""}</span>`
    : `<a class="Nowrap name F-link" href="https://sports.yahoo.com/nfl/players/${r.yahooId}">${esc(r.name)}</a>${teamPos}`;
  const status = r.status ? `<span class="ysf-player-status F-injury Fz-xxs">${r.status}</span>` : "";
  const locked = opts.locked?.has(r.yahooId) ?? false;
  const control = locked
    ? `<div class="Ta-c"><input type="hidden" name="pos[${esc(r.yahooId)}]" value="${r.slot}">${r.slot}</div>`
    : `<select name="pos[${esc(r.yahooId)}]">${optionsFor(r.slot, isDef ? "DEF" : rec?.position).map((o) => `<option value="${o}"${o === r.slot ? " selected" : ""}>${o}</option>`).join("")}</select>`;
  const game = r.bye ? "Bye" : locked ? `<a href="#">Final W 20-17 vs&nbsp;</a><a href="#">Opp</a>` : `<a href="#">Sun 1:25 pm vs&nbsp;</a><a href="#">Opp</a>`;
  const pts = r.bye ? "Bye" : r.points === undefined ? "–" : r.points.toFixed(2);
  const proj = r.bye ? "43%" : r.projected === undefined ? "–" : r.projected.toFixed(2);
  return `<tr class="${locked ? "" : "editable"}"><td class="pos"><span class="pos-label">${r.slot}</span></td><td class="edit Js-hidden">${control}</td><td class="player"><div class="ysf-player-name">${link} ${status}</div><div class="ysf-player-detail"><span class="ysf-game-status">${game}</span></div></td><td>9</td><td class="Ta-end">${pts}</td><td class="Ta-end">${proj}</td><td>50%</td><td>99%</td><td>12</td></tr>`;
}
