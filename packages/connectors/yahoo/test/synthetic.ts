/**
 * Renders a Yahoo-shaped team page from scrape rows, with the markup features the parser relies on
 * (statTable ids, header columns with colspans, player/team links, status classes, the roster edit
 * form with one slot <select> per row). It is a stand-in until Kyle saves a real page (see
 * docs/YAHOO-CONNECTOR.md); the real page must be added to the fixtures and these tests pointed at it.
 */
import type { ScrapeRow } from "@fa/connector-manual";
import type { PlayerIndex } from "@fa/players";

const SLOT_OPTIONS = ["QB", "RB", "WR", "TE", "W/T", "W/R", "K", "DEF", "BN"];
/** Yahoo's team label for each team code, as its pages print it. */
export const LABEL: Record<string, string> = { ARI: "Ari", ATL: "Atl", BAL: "Bal", BUF: "Buf", CAR: "Car", CHI: "Chi", CIN: "Cin", CLE: "Cle", DAL: "Dal", DEN: "Den", DET: "Det", GB: "GB", HOU: "Hou", IND: "Ind", JAX: "Jax", KC: "KC", LV: "LV", LAC: "LAC", LA: "LAR", MIA: "Mia", MIN: "Min", NE: "NE", NO: "NO", NYG: "NYG", NYJ: "NYJ", PHI: "Phi", PIT: "Pit", SF: "SF", SEA: "Sea", TB: "TB", TEN: "Ten", WAS: "Was" };

export interface RenderOptions {
  /** Rows with no slot control (game started). */
  locked?: ReadonlySet<string>;
  /** Replace the page with Yahoo's login form. */
  login?: boolean;
  crumb?: string;
  /** Leave the edit form out entirely. */
  noForm?: boolean;
  /** Player keys shown in a "Pending Transactions" block (waiver claims waiting). */
  pendingClaims?: readonly string[];
  /** Trade offers shown in a "Pending Trades" block, each with a review link unless `noLink`. */
  tradeOffers?: readonly SyntheticOffer[];
  /** Yahoo's numeric id per defense key ("DEF:Bengals" -> "100004"), on the name link's data-ys-playerid as on the real page. */
  defenseIds?: Readonly<Record<string, string>>;
}

export interface SyntheticOffer {
  key: string;
  otherTeam: number;
  otherName: string;
  /** Page keys and names of every player named in the offer (both sides). */
  players: Array<{ key: string; name: string }>;
  noLink?: boolean;
}

function playerLink(p: { key: string; name: string }): string {
  return p.key.startsWith("DEF:") ? `<a href="https://sports.yahoo.com/nfl/teams/${esc(p.key.slice(4).toLowerCase())}/">${esc(p.name)}</a>` : `<a href="https://sports.yahoo.com/nfl/players/${esc(p.key)}">${esc(p.name)}</a>`;
}

function renderTradeBlock(offers: readonly SyntheticOffer[], league = "751011", team = 6): string {
  const items = offers.map((o) => `<li class="trade-offer">Trade offer from <a href="https://football.fantasysports.yahoo.com/f1/${league}/${o.otherTeam}">${esc(o.otherName)}</a>: ${o.players.map(playerLink).join(", ")} ${o.noLink ? `<a href="https://football.fantasysports.yahoo.com/f1/${league}/${team}#" class="Btn">Review</a>` : `<a href="/f1/${league}/${team}/tradereview?transaction_key=${encodeURIComponent(o.key)}">Review Trade</a>`}</li>`);
  return `<div id="pendingtrades" class="Pending-trades"><h3>Pending Trades</h3><ul>${items.join("")}</ul></div>`;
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
<div id="team-nav"><a href="/f1/751011/6/trades" class="Nav-link">Trades</a><select name="week">${[week - 1, week, week + 1].map((w) => `<option value="${w}"${w === week ? " selected" : ""}>Week ${w}</option>`).join("")}</select></div>
${form}
${opts.tradeOffers?.length ? renderTradeBlock(opts.tradeOffers) : ""}
${opts.pendingClaims?.length ? `<div id="pendingtransactions"><h3>Pending Transactions</h3><ul>${opts.pendingClaims.map((k) => (k.startsWith("DEF:") ? `<li>Waiver claim: <a href="https://sports.yahoo.com/nfl/teams/${esc(k.slice(4).toLowerCase())}/">${esc(k.slice(4))}</a></li>` : `<li>Waiver claim: <a href="https://sports.yahoo.com/nfl/players/${esc(k)}">Player ${esc(k)}</a></li>`)).join("")}</ul></div>` : ""}
</body></html>`;
}

export interface FreeAgentRow {
  yahooId: string;
  name: string;
  team: string;
  position: string;
  /** "FA", "W" (optionally with a note, "W (Wed)"), or an owning team's label. */
  availability: string;
  status?: string;
  projected?: number;
  /** Render the row's add action as the team page does for a JS button (href ending in "#"). */
  jsAdd?: boolean;
}

/** The available-players list (/f1/<league>/players?status=A&pos=...), Yahoo-shaped. */
export function renderPlayersPage(rows: FreeAgentRow[], league = "751011", team = 6): string {
  const body = rows
    .map((r) => {
      const isDef = r.yahooId.startsWith("DEF:");
      const link = isDef
        ? `<a class="Nowrap name F-link" href="https://sports.yahoo.com/nfl/teams/${r.name.toLowerCase()}/">${esc(r.name)}</a><span class="Fz-xxs">${LABEL[r.team] ?? r.team} - DEF</span>`
        : `<a class="Nowrap name F-link" href="https://sports.yahoo.com/nfl/players/${r.yahooId}">${esc(r.name)}</a><span class="Fz-xxs">${LABEL[r.team] ?? r.team} - ${r.position}</span>`;
      const status = r.status ? `<span class="ysf-player-status F-injury Fz-xxs">${r.status}</span>` : "";
      const apid = isDef ? `1000${(r.team.charCodeAt(0) % 9) + 1}` : r.yahooId;
      const add = r.jsAdd
        ? `<a title="Add Player" href="https://football.fantasysports.yahoo.com/f1/${league}/${team}#" class="F-icon">Add</a>`
        : `<a title="Add Player" href="/f1/${league}/${team}/addplayer?apid=${apid}" class="F-icon">Add</a>`;
      const avail = /^(FA|W\b)/.test(r.availability) ? esc(r.availability) : `<a href="https://football.fantasysports.yahoo.com/f1/${league}/3">${esc(r.availability)}</a>`;
      return `<tr><td class="player"><div class="ysf-player-name">${link} ${status}</div><div class="ysf-player-detail"><span class="ysf-game-status"><a href="#">Sun 1:25 pm vs&nbsp;</a><a href="#">Opp</a></span></div></td><td>${add}</td><td>${avail}</td><td>9</td><td class="Ta-end">–</td><td class="Ta-end">${r.projected === undefined ? "–" : r.projected.toFixed(2)}</td><td>12%</td></tr>`;
    })
    .join("\n");
  return `<!doctype html><html><head><title>Players - HypeSeason - Yahoo Fantasy Football</title></head><body>
<table id="statTable0" class="Table"><thead><tr><th colspan="3">Offense</th><th colspan="2">Fantasy</th><th colspan="2">Season</th></tr>
<tr><th>Offense</th><th>Action</th><th>Owner</th><th>Bye</th><th>Fan Pts</th><th>Proj Pts</th><th>% Rost</th></tr></thead>
<tbody>
${body}
</tbody></table></body></html>`;
}

export interface ConfirmOptions {
  league?: string;
  team?: number;
  crumb?: string;
  /** The player being added (apid hidden field). */
  apid?: string;
  /** Players the page offers to drop, as radios; `preselected` marks one checked. `team`: a defense, linked to its team page. */
  dropChoices?: Array<{ yahooId: string; name: string; team?: boolean }>;
  preselected?: string;
  /** Carry the drop as a hidden dpid field instead of radios (the add?apid=&dpid= shape). */
  dpid?: string;
  /** Leave the form out (a "transaction not allowed" page). */
  noForm?: boolean;
}

/** The add/drop confirmation page (behind .../addplayer?apid=... or .../dropplayer). */
export function renderConfirmPage(opts: ConfirmOptions = {}): string {
  const league = opts.league ?? "751011", team = opts.team ?? 6;
  if (opts.noForm) return `<!doctype html><html><body><div class="Alert">This player cannot be added right now.</div></body></html>`;
  const radios = (opts.dropChoices ?? [])
    .map((d) => `<tr><td><input type="radio" name="dpid" value="${d.yahooId}"${opts.preselected === d.yahooId ? " checked" : ""}></td><td><a href="https://sports.yahoo.com/nfl/${d.team ? `teams/${esc(d.name.toLowerCase())}/` : `players/${d.yahooId}`}">${esc(d.name)}</a></td></tr>`)
    .join("\n");
  return `<!doctype html><html><head><title>Add Player - Yahoo Fantasy Football</title></head><body>
<form action="/f1/${league}/${team}/addplayer" method="post" id="addplayer-form">
<input type="hidden" name="crumb" value="${opts.crumb ?? "crumb-abc"}">
<input type="hidden" name="stage" value="2">
${opts.apid ? `<input type="hidden" name="apid" value="${opts.apid}">` : ""}
${opts.dpid ? `<input type="hidden" name="dpid" value="${opts.dpid}">` : ""}
${radios ? `<table id="dropTable"><thead><tr><th>Drop</th><th>Player</th></tr></thead><tbody>${radios}</tbody></table>` : ""}
<input type="submit" name="submit" value="Continue" class="Btn">
</form></body></html>`;
}

function isKicker(r: ScrapeRow, index: PlayerIndex): boolean {
  return index.byId("yahoo", r.yahooId)?.position === "K";
}

function renderRow(r: ScrapeRow, index: PlayerIndex, opts: RenderOptions): string {
  const isDef = r.yahooId.startsWith("DEF:");
  const rec = isDef ? undefined : index.byId("yahoo", r.yahooId);
  const teamPos = rec?.team && rec.position ? `<span class="Fz-xxs">${LABEL[rec.team] ?? rec.team} - ${rec.position}</span>` : "";
  const defId = isDef ? opts.defenseIds?.[r.yahooId] : undefined;
  const link = isDef
    ? `<a class="Nowrap name F-link" href="https://sports.yahoo.com/nfl/teams/${r.name.toLowerCase()}/"${defId ? ` data-ys-playerid="${defId}"` : ""}>${esc(r.name)}</a><span class="Fz-xxs">${isDef ? "DEF" : ""}</span>`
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

export interface ReviewOptions {
  league?: string;
  team?: number;
  key: string;
  otherTeam: number;
  otherName: string;
  /** What they give me / what I give them, as page keys and names. */
  theirs: Array<{ key: string; name: string }>;
  mine: Array<{ key: string; name: string }>;
  /** Leave the buttons out (an offer already answered). */
  noButtons?: boolean;
}

/** The review page of an incoming offer (behind the team page's "Review Trade" link). */
export function renderTradeReviewPage(o: ReviewOptions): string {
  const league = o.league ?? "751011", team = o.team ?? 6;
  const side = (title: string, ps: Array<{ key: string; name: string }>) => `<table class="Trade-side"><thead><tr><th>${esc(title)}</th></tr></thead><tbody>${ps.map((p) => `<tr><td>${playerLink(p)}</td></tr>`).join("")}</tbody></table>`;
  return `<!doctype html><html><head><title>Review Trade - Yahoo Fantasy Football</title></head><body>
<div id="team-nav"><a href="/f1/${league}/${team}/trades" class="Nav-link">Trades</a></div>
<form action="/f1/${league}/${team}/tradereview" method="post" id="trade-review">
<input type="hidden" name="crumb" value="crumb-abc">
<input type="hidden" name="transaction_key" value="${esc(o.key)}">
<p>Offer from <a href="https://football.fantasysports.yahoo.com/f1/${league}/${o.otherTeam}">${esc(o.otherName)}</a></p>
${side(`${o.otherName} gives`, o.theirs)}
${side("You give", o.mine)}
${o.noButtons ? "<p>This trade has been answered.</p>" : `<input type="submit" name="accept" value="Accept Trade" class="Btn"><input type="submit" name="reject" value="Reject Trade" class="Btn"><button type="submit" name="counter" value="1">Counter Offer</button>`}
</form></body></html>`;
}

export interface ProposeOptions {
  league?: string;
  team?: number;
  otherTeam: number;
  otherName: string;
  mine: Array<{ key: string; name: string }>;
  theirs: Array<{ key: string; name: string }>;
  /** Render the "review and send" step instead (hidden fields only, one send button). */
  stage2?: { give: string[]; get: string[] };
  /** Pre-tick a player (a form that remembers an earlier attempt). */
  preselected?: string;
  noForm?: boolean;
  noNote?: boolean;
}

/** The propose-trade form (assumed at /f1/<league>/<team>/proposetrade?tid=<other>). */
export function renderProposePage(o: ProposeOptions): string {
  const league = o.league ?? "751011", team = o.team ?? 6;
  if (o.noForm) return `<!doctype html><html><body><div class="Alert">Trades are not allowed right now.</div></body></html>`;
  if (o.stage2) {
    return `<!doctype html><html><head><title>Propose Trade - Yahoo Fantasy Football</title></head><body>
<form action="/f1/${league}/${team}/proposetrade" method="post"><input type="hidden" name="crumb" value="crumb-abc"><input type="hidden" name="stage" value="2"><input type="hidden" name="tid" value="${o.otherTeam}">
${o.stage2.give.map((k) => `<input type="hidden" name="yplayers[]" value="${esc(k)}">`).join("")}${o.stage2.get.map((k) => `<input type="hidden" name="tplayers[]" value="${esc(k)}">`).join("")}
<p>You give ${o.stage2.give.length}, you get ${o.stage2.get.length}.</p>
<input type="submit" name="submit" value="Confirm and Send"><a href="/f1/${league}/${team}/proposetrade?tid=${o.otherTeam}">Edit</a></form></body></html>`;
  }
  const rows = (ps: Array<{ key: string; name: string }>, name: string) => ps.map((p) => `<tr><td><input type="checkbox" name="${name}" value="${esc(p.key.startsWith("DEF:") ? `1000${p.key.length}` : p.key)}"${o.preselected === p.key ? " checked" : ""}></td><td>${playerLink(p)}</td></tr>`).join("");
  return `<!doctype html><html><head><title>Propose Trade - Yahoo Fantasy Football</title></head><body>
<form action="/f1/${league}/${team}/proposetrade" method="post" id="propose-trade">
<input type="hidden" name="crumb" value="crumb-abc"><input type="hidden" name="tid" value="${o.otherTeam}">
<h3>${esc(o.otherName)}'s players</h3><table id="theirTable"><tbody>${rows(o.theirs, "tplayers[]")}</tbody></table>
<h3>Your players</h3><table id="myTable"><tbody>${rows(o.mine, "yplayers[]")}</tbody></table>
${o.noNote ? "" : `<textarea name="note"></textarea>`}
<input type="submit" name="submit" value="Send Trade Proposal"><button type="button">Cancel</button>
</form></body></html>`;
}
