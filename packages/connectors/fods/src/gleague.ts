/**
 * G-League free agency and the two-way switch on FODS (Kyle, Dec 6 2026: "i just want you to pick up players and have a
 * roaster", "so lets build it out where you can do it"). Read on Kyle's signed-in page Dec 6 2026
 * (`fixtures/hawks/fods/gleague-fa-2026-12-06-lawal.html`, the player page's forms in docs/FODS-CONNECTOR.md):
 *
 * - `/nba/gleague-fa[?q=&pos=]`: "Your G-League Budget" (Budget, Committed (open bids), Available), "Live Auctions"
 *   (Player, Pos, NBA, GP, High Bid, Leader, Closes as `.glfa-countdown[data-expires]`), "Eligible Players" (Player as a
 *   `/nba/player/<uuid>` link, Pos, NBA, GP, Current Bid, Leader, and a Bid button `openBid(this, '<uuid>', <high>)`).
 * - A bid: the page's script posts FormData `player_id`, `team_id`, `amount` to `/nba/gleague-fa/bid` and reads JSON
 *   (`{ error }` on a refusal). The minimum is the high bid + $1,000, in $1,000 steps.
 * - The two-way switch: a plain form on the player page, `POST /nba/player/<uuid>/two-way` with `value=true` (the button
 *   "+ TWO-WAY"; the G-League switch beside it shows "✓ G-LEAGUE" with `value=false` when on).
 *
 * The same page shows Kyle's account commissioner tools (Close Period, the pool's ✕ and Restore); the player page a
 * force-drop and the G-League / main-roster switches. The write gate refuses all of them (`FORBIDDEN_WRITE_PATTERNS`).
 * Every write here is read before and re-read after: `confirmed` only when the re-read shows it.
 */
import { type FodsBrowser, ForbiddenWriteError, fodsId, guarded, isFodsId, isSignInPage, LoginRequiredError } from "./browser";
import { FODS_ORIGIN } from "./browser";
import { dollars as fodsDollars } from "./cap-page";

export const GLEAGUE_FA_PATH = "/nba/gleague-fa";
export const GLEAGUE_BID_URL = `${FODS_ORIGIN}/nba/gleague-fa/bid`;
export const GLEAGUE_STEP = 1_000;

export function gleagueFaUrl(q?: string): string {
  const u = new URL(GLEAGUE_FA_PATH, FODS_ORIGIN);
  if (q) u.searchParams.set("q", q);
  return u.toString();
}
export function twoWayUrl(playerId: string): string {
  return `${FODS_ORIGIN}/nba/player/${fodsId(playerId)}/two-way`;
}

export interface GleagueFaRow {
  id: string;
  name: string;
  pos: string;
  nbaTeam?: string;
  /** NBA games FODS shows ("—" when none). */
  gp?: number;
  /** The current high bid (0: no bids). */
  high: number;
  leader?: string;
  /** FODS marks the signed-in owner's own lead "(you)". */
  mine?: boolean;
  /** Live auctions: when the 24 hours end (ISO). */
  expires?: string;
}

export interface GleagueFaPage {
  periodOpen: boolean;
  budget?: { team: string; budget: number; committed: number; available: number };
  live: GleagueFaRow[];
  eligible: GleagueFaRow[];
  /** The bid modal's own team (`#bid-team`): the team a bid from this page goes for. */
  bidTeamId?: string;
}

const text = (h: string) =>
  h
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/**
 * A whole cell as dollars, by the cap page's strict reader (audit H-07): "$93,000", "-$5,000" and "$-5,000" read, a
 * cell with anything else ("$15K", "$5,000 left") is unread, never the digits it happens to hold.
 */
const dollars = (s: string) => fodsDollars(s) ?? undefined;
/** A cell that says there is no bid yet ("—", "no bids", blank): no high bid, not an unread one. */
const noBid = (s: string) => !s || /^(—|-|no bids?)$/i.test(s.trim());

/** The section of the page after the header whose title matches, up to the next section header. */
function section(html: string, title: RegExp): string | undefined {
  const parts = html.split(/<div class="tc-section-header"/i);
  for (const p of parts.slice(1)) {
    const head = p.slice(0, p.indexOf("</div>") + 6);
    if (title.test(text(head))) return p;
  }
  return undefined;
}

function rows(sec: string | undefined): string[][] {
  if (!sec) return [];
  const body = sec.match(/<tbody>([\s\S]*?)<\/tbody>/i)?.[1] ?? "";
  return [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => [...r[1]!.matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/gi)].map((c) => c[0]));
}

function playerRow(cells: string[], live: boolean): GleagueFaRow | undefined {
  const link = cells[0]?.match(/href="\/nba\/player\/([0-9a-f-]{36})"[^>]*>([\s\S]*?)<\/a>/i);
  if (!link) return undefined;
  const gp = text(cells[3] ?? "");
  const bidArg = cells.join(" ").match(/openBid\(this,\s*'([0-9a-f-]{36})',\s*(\d+)?\s*\)/);
  const highText = text(cells[4] ?? "");
  const highCell = dollars(highText);
  // No bid button to say the high bid and a cell that is neither dollars nor "no bid": the row is unread (audit H-07).
  if (bidArg?.[2] === undefined && highCell === undefined && !noBid(highText)) return undefined;
  const leaderCell = text(cells[5] ?? "");
  const mine = /\(you\)\s*$/i.test(leaderCell);
  const leader = leaderCell.replace(/\s*\(you\)\s*$/i, "");
  const expires = live ? (cells[6] ?? "").match(/data-expires="([^"]+)"/)?.[1] : undefined;
  return {
    id: link[1]!,
    name: text(link[2]!),
    pos: text(cells[1] ?? ""),
    ...(text(cells[2] ?? "") ? { nbaTeam: text(cells[2] ?? "") } : {}),
    ...(/^\d+$/.test(gp) ? { gp: Number(gp) } : {}),
    high: bidArg?.[2] !== undefined ? Number(bidArg[2]) : (highCell ?? 0),
    ...(leader && !/^no bids$/i.test(leader) && leader !== "—" ? { leader } : {}),
    ...(mine ? { mine } : {}),
    ...(expires ? { expires } : {}),
  };
}

/** FODS's G-League page no longer reads as the parser knows it (a renamed badge or section): audit BUG-043. */
export class GleaguePageChangedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GleaguePageChangedError";
  }
}

/**
 * FODS's G-League free-agent page. A page whose header says neither "PERIOD OPEN" nor "PERIOD CLOSED", or an open one
 * missing its budget block or both auction sections, throws (audit BUG-043): a renamed badge or section was read as
 * "closed" or "no live auctions" and quietly stopped the raises and the hourly plan. The throw makes the read fail
 * loudly (the nightly read's exception and push). A budget block whose cells do not read stays `budget` undefined (B-27).
 */
export function parseGleagueFaPage(html: string): GleagueFaPage {
  const first = html.search(/<div class="tc-section-header"/i);
  const head = text(first >= 0 ? html.slice(0, first) : html);
  const open = /PERIOD OPEN/i.test(head);
  const closed = /PERIOD CLOSED/i.test(head);
  if (open === closed) throw new GleaguePageChangedError(open ? "FODS's G-League page says both PERIOD OPEN and PERIOD CLOSED: the page changed, not read" : "FODS's G-League page shows no PERIOD OPEN or PERIOD CLOSED badge: the page changed, not read");
  const budgetSection = section(html, /your g-league budget/i);
  const liveSection = section(html, /live auctions/i);
  const eligibleSection = section(html, /eligible players/i);
  if (open && !budgetSection) throw new GleaguePageChangedError("FODS's G-League page has no \"Your G-League Budget\" section: the page changed, not read");
  if (open && !liveSection && !eligibleSection) throw new GleaguePageChangedError("FODS's G-League page has neither a \"Live Auctions\" nor an \"Eligible Players\" section: the page changed, not read");
  const budgetRows = rows(budgetSection);
  const b = budgetRows[0];
  // A cell that is not dollars leaves the budget unread, never $0 or room (audit B-27).
  const cells = b && b.length >= 4 ? [dollars(text(b[1]!)), dollars(text(b[2]!)), dollars(text(b[3]!))] : [];
  const budget = b && cells.length === 3 && cells.every((c) => c !== undefined) ? { team: text(b[0]!), budget: cells[0]!, committed: cells[1]!, available: cells[2]! } : undefined;
  const live = rows(liveSection)
    .map((c) => playerRow(c, true))
    .filter((r): r is GleagueFaRow => !!r);
  const eligible = rows(eligibleSection)
    .map((c) => playerRow(c, false))
    .filter((r): r is GleagueFaRow => !!r);
  const bidTeamId = html.match(/id="bid-team"[^>]*value="([0-9a-f-]{36})"/i)?.[1] ?? html.match(/value="([0-9a-f-]{36})"[^>]*id="bid-team"/i)?.[1];
  return { periodOpen: open, ...(budget ? { budget } : {}), live, eligible, ...(bidTeamId ? { bidTeamId } : {}) };
}

/** A name as FODS and the feed compare it. */
const key = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

/**
 * The row for a player on the page: by uuid when known, else the one row whose name matches. A known uuid not on the
 * page is "not on the page", never a namesake's row (audit BUG-050).
 */
export function findRow(page: GleagueFaPage, who: { id?: string; name: string }): { row: GleagueFaRow; live: boolean } | undefined {
  for (const [list, live] of [[page.live, true], [page.eligible, false]] as const) {
    const byId = who.id ? list.find((r) => r.id === who.id) : undefined;
    if (byId) return { row: byId, live };
  }
  if (who.id) return undefined;
  for (const [list, live] of [[page.live, true], [page.eligible, false]] as const) {
    const named = list.filter((r) => key(r.name) === key(who.name));
    if (named.length === 1) return { row: named[0]!, live };
  }
  return undefined;
}

async function readPage(browser: FodsBrowser, url: string): Promise<GleagueFaPage> {
  const page = await browser.get(url);
  if (isSignInPage(page)) throw new LoginRequiredError(page.finalUrl);
  if (page.status >= 400) throw new Error(`FODS answered HTTP ${page.status} for ${new URL(url).pathname}`);
  return parseGleagueFaPage(page.html);
}

export interface PlaceBidInput {
  /** The Hawks' FODS team uuid: the page's own bid team must be this one. */
  ownTeamId: string;
  /** The franchise name FODS shows as the leader for the Hawks ("Atlanta Hawks"). */
  ownTeamName: string;
  playerId?: string;
  name: string;
  amount: number;
  /** Never more than this, whatever the page's minimum (Kyle's per-player cap). */
  maxAmount: number;
}

export type PlaceBidResult =
  | { outcome: "confirmed"; posted: boolean; playerId: string; amount: number; expires?: string; verifiedAt: Date; note: string }
  | {
      outcome: "failed";
      posted: boolean;
      playerId?: string;
      reason: string;
      detail?: unknown;
      /** Another team bid again before this one went: FODS's high bid when the page was read (nothing posted; audit D-04). */
      priceMoved?: { high: number; leader?: string };
    };

/**
 * Bid on one G-League free agent for the Hawks. Read the page (searched by name) first: nothing is posted when free
 * agency is closed, the player is not on the page, the page's bid team is not the Hawks, the Hawks already lead (at any
 * amount: a bid over the Hawks' own lead only spends more and restarts the clock, audit X-15), the amount is under the page's minimum (high + $1,000), off the $1,000 steps,
 * over the cap, or over the budget FODS shows available. After the post the page is read again: `confirmed` only when
 * the Hawks show as the leader at the amount.
 */
export async function placeGleagueBid(raw: FodsBrowser, input: PlaceBidInput): Promise<PlaceBidResult> {
  const browser = guarded(raw, ["gleague-bid"]);
  if (!browser.postForm) return { outcome: "failed", posted: false, reason: "this browser cannot send FODS's bid form; nothing was posted" };
  if (input.playerId !== undefined && !isFodsId(input.playerId)) return { outcome: "failed", posted: false, reason: `"${String(input.playerId).slice(0, 60)}" is not a FODS player id; nothing was posted` };
  const url = gleagueFaUrl(input.name);
  let before: GleagueFaPage;
  try {
    before = await readPage(browser, url);
  } catch (e) {
    // A page that changed is a failed bid with its reason (nothing was sent), never a pass that waits on it unsaid.
    if (e instanceof GleaguePageChangedError) return { outcome: "failed", posted: false, reason: `${e.message}; nothing was posted` };
    throw e;
  }
  if (!before.periodOpen) return { outcome: "failed", posted: false, reason: "G-League free agency is closed on FODS; nothing was posted" };
  if (before.bidTeamId !== input.ownTeamId) return { outcome: "failed", posted: false, reason: `the page's bid team is ${before.bidTeamId ?? "missing"}, not the Hawks (${input.ownTeamId}); nothing was posted` };
  const found = findRow(before, { ...(input.playerId ? { id: input.playerId } : {}), name: input.name });
  if (!found) return { outcome: "failed", posted: false, reason: `${input.name} is not on FODS's G-League free-agent page (signed, removed, or another name); nothing was posted` };
  const { row } = found;
  const ours = (r: GleagueFaRow) => r.mine === true || r.leader === input.ownTeamName;
  if (ours(row)) {
    const under = row.high < input.amount ? `; the approved $${input.amount.toLocaleString("en-US")} is not needed` : "";
    return { outcome: "confirmed", posted: false, playerId: row.id, amount: row.high, ...(row.expires ? { expires: row.expires } : {}), verifiedAt: new Date(), note: `the Hawks already lead at $${row.high.toLocaleString("en-US")} (nothing posted${under})` };
  }
  const min = row.high + GLEAGUE_STEP;
  if (input.amount % GLEAGUE_STEP !== 0) return { outcome: "failed", posted: false, playerId: row.id, reason: `$${input.amount} is not in $1,000 steps; nothing was posted` };
  if (input.amount < min) return { outcome: "failed", posted: false, playerId: row.id, reason: `the high bid is now $${row.high.toLocaleString("en-US")} (${row.leader ?? "no leader"}): the minimum is $${min.toLocaleString("en-US")}, over the approved $${input.amount.toLocaleString("en-US")}; nothing was posted`, detail: { high: row.high, leader: row.leader }, priceMoved: { high: row.high, ...(row.leader ? { leader: row.leader } : {}) } };
  if (input.amount > input.maxAmount) return { outcome: "failed", posted: false, playerId: row.id, reason: `$${input.amount} is over the $${input.maxAmount} cap; nothing was posted` };
  // No budget table on the page is no room (audit B-27): the bid is never sent unchecked against FODS's own count.
  if (!before.budget) return { outcome: "failed", posted: false, playerId: row.id, reason: "FODS's G-League budget table could not be read on the page; nothing was posted" };
  if (input.amount > before.budget.available) return { outcome: "failed", posted: false, playerId: row.id, reason: `FODS shows $${before.budget.available.toLocaleString("en-US")} available, under $${input.amount.toLocaleString("en-US")}; nothing was posted` };
  let reply;
  let noAnswer: string | undefined;
  try {
    reply = await browser.postForm(GLEAGUE_BID_URL, { player_id: row.id, team_id: input.ownTeamId, amount: String(input.amount) }, "multipart");
  } catch (e) {
    // The write gate refused it: nothing left.
    if (e instanceof ForbiddenWriteError) throw e;
    // It may have left: the re-read below is the only word on it, never a second post, and no answer is no refusal
    // (audit B-01: it was told as "FODS refused the bid", nothing sent, while the money could be committed on FODS).
    noAnswer = (e as Error).message.slice(0, 200);
    reply = { html: "", finalUrl: GLEAGUE_BID_URL, status: 0, fetchedAt: new Date() };
  }
  // FODS answers JSON: {"message":"Bid placed"} or {"error":"..."} (e.g. "that player has already been won": a released
  // two-way stays won and cannot be bid on again, Dec 6 2026). Only FODS's own error is a refusal.
  let answer: { error?: string; message?: string } | undefined;
  try {
    answer = noAnswer === undefined ? (JSON.parse(reply.html) as { error?: string; message?: string }) : undefined;
  } catch {
    answer = undefined;
  }
  const after = await readPage(browser, url).catch(() => undefined);
  const now = after ? findRow(after, { id: row.id, name: row.name }) : undefined;
  if (now && ours(now.row) && now.row.high === input.amount) {
    return { outcome: "confirmed", posted: true, playerId: row.id, amount: input.amount, ...(now.row.expires ? { expires: now.row.expires } : {}), verifiedAt: new Date(), note: `the re-read shows the Hawks leading at $${input.amount.toLocaleString("en-US")}${now.row.expires ? ` until ${now.row.expires}` : ""}` };
  }
  const reread = now ? `the re-read shows ${now.row.leader ?? "no leader"} at $${now.row.high.toLocaleString("en-US")}, not the Hawks at $${input.amount.toLocaleString("en-US")}` : "the re-read did not show the player";
  const reason = answer?.error ? `FODS refused the bid: ${answer.error}` : noAnswer !== undefined ? `unverified: the bid may have reached FODS, but no answer came back (${noAnswer}), and ${reread}; check FODS's G-League page (nothing will be sent again)` : reread;
  return { outcome: "failed", posted: !answer?.error, playerId: row.id, reason, detail: { status: reply.status, answer: reply.html.slice(0, 300) } };
}

export interface PlayerFormState {
  /** The page says the signed-in owner owns this player's team. */
  ownPlayer: boolean;
  /** The two-way switch: on (`value=false` would turn it off) or off (`value=true` turns it on); absent when not shown. */
  twoWay?: boolean;
  /** The G-League switch, the same way. */
  gLeague?: boolean;
  name?: string;
}

/** The player page's own-team switches (the two-way and G-League forms' hidden `value`: the state a press sets). */
export function parsePlayerForms(html: string, playerId: string): PlayerFormState {
  const form = (name: string) => html.match(new RegExp(`<form[^>]*action="/nba/player/${playerId}/${name}"[^>]*>([\\s\\S]*?)</form>`, "i"))?.[1];
  const state = (f: string | undefined) => {
    const v = f?.match(/name="value"\s+value="(true|false)"/i)?.[1] ?? f?.match(/value="(true|false)"\s+name="value"/i)?.[1];
    return v === undefined ? undefined : v === "false";
  };
  const tw = state(form("two-way"));
  const gl = state(form("g-league"));
  const name = html.match(/<title>\s*([^<-]+?)\s*-/i)?.[1];
  return { ownPlayer: /YOU OWN THIS TEAM/i.test(html), ...(tw !== undefined ? { twoWay: tw } : {}), ...(gl !== undefined ? { gLeague: gl } : {}), ...(name ? { name: name.trim() } : {}) };
}

export type TwoWayResult = { outcome: "confirmed"; posted: boolean; verifiedAt: Date; note: string } | { outcome: "failed"; posted: boolean; reason: string; detail?: unknown };

/**
 * Switch one of the Hawks' G-League players to a two-way contract. Read his page first: nothing is posted unless the
 * page says the Hawks own him, he is in the G-League unit, and the two-way switch is off. After the post the page is read
 * again: `confirmed` only when the switch shows on. (Whether he may be two-way, a G-League free agent the Hawks won and
 * under 82 NBA games, is the planner's check: FODS shows the switch on every own player.)
 */
export async function switchToTwoWay(raw: FodsBrowser, input: { playerId: string; name: string }): Promise<TwoWayResult> {
  const browser = guarded(raw, ["two-way"]);
  if (!browser.postForm) return { outcome: "failed", posted: false, reason: "this browser cannot send FODS's two-way form; nothing was posted" };
  if (!isFodsId(input.playerId)) return { outcome: "failed", posted: false, reason: `"${String(input.playerId).slice(0, 60)}" is not a FODS player id; nothing was posted` };
  const pageUrl = `${FODS_ORIGIN}/nba/player/${input.playerId}`;
  const read = async () => {
    const p = await browser.get(pageUrl);
    if (isSignInPage(p)) throw new LoginRequiredError(p.finalUrl);
    if (p.status >= 400) throw new Error(`FODS answered HTTP ${p.status} for his page`);
    return parsePlayerForms(p.html, input.playerId);
  };
  const before = await read();
  if (!before.ownPlayer) return { outcome: "failed", posted: false, reason: `FODS does not show ${input.name} on the Hawks; nothing was posted` };
  if (before.twoWay === true) return { outcome: "confirmed", posted: false, verifiedAt: new Date(), note: `${input.name} is already on a two-way (nothing posted)` };
  if (before.twoWay === undefined) return { outcome: "failed", posted: false, reason: `no two-way switch on ${input.name}'s page; nothing was posted` };
  if (before.gLeague !== true) return { outcome: "failed", posted: false, reason: `${input.name} is not in the G-League unit on FODS; nothing was posted` };
  let status = 0;
  try {
    status = (await browser.postForm(twoWayUrl(input.playerId), { value: "true" }, "urlencoded")).status;
  } catch (e) {
    status = 0;
    void e;
  }
  const after = await read().catch(() => undefined);
  if (after?.twoWay === true) return { outcome: "confirmed", posted: true, verifiedAt: new Date(), note: `the re-read shows ${input.name} on a two-way` };
  return { outcome: "failed", posted: true, reason: `the re-read does not show ${input.name} on a two-way (HTTP ${status})`, detail: after };
}

/**
 * The owner's waive form (`/nba/waive?player=<uuid>`, read on Kyle's account by the cloud, Dec 7 2026, Ulrich Chomche):
 * "WAIVING <name> · current team: <team>", then `POST /nba/waive` with `player_id`, one `dm_<season>` per contract year
 * (the dead money; later years disabled until more stretch years are picked) and an optional `notes` to the agent. A
 * G-League or two-way contract shows "No cap hit ... off the cap ... no dead money" and every year 0. The request goes to
 * the player's agent, who approves or declines; nothing changes on the roster until then. The player page also offers
 * the commissioner's "⚙ Force-drop" (`/nba/player/<id>/drop`): never used (the write gate refuses it).
 */
export function waiveUrl(playerId: string): string {
  return `${FODS_ORIGIN}/nba/waive?player=${fodsId(playerId)}`;
}
export const WAIVE_URL = `${FODS_ORIGIN}/nba/waive`;
/** The franchise name FODS shows for the Hawks. */
export const HAWKS_FODS_NAME = "Atlanta Hawks";

export interface WaivePage {
  /** "WAIVING <name>". */
  name?: string;
  /** "current team: <team>". */
  team?: string;
  /** FODS's own note that the contract is off the cap with no dead money. */
  offCap: boolean;
  form?: {
    playerId?: string;
    /** The enabled dead-money fields (the ones a press sends) with their values; the contract years' labels. */
    years: Array<{ name: string; value: number; label: string }>;
  };
  /** A line on the page about a waive already pending with the agent, if any. */
  pending?: string;
}

// The wording is a guess until a real pending page is recorded (audit B-26): the line must speak of a waive itself
// ("agent" alone matched "Free Agents"), and it counts only on a page that names the player and the Hawks.
const PENDING_WAIVE = /[^.<>]{0,120}(?:waive[^.<>]{0,80}(?:pending|awaiting|sent to)|(?:pending|awaiting)[^.<>]{0,80}waive)[^.<>]{0,120}/i;

export function parseWaivePage(html: string): WaivePage {
  const t = text(html);
  const name = t.match(/WAIVING\s+(.+?)\s+(?:[A-Z]{1,2}(?:\/[A-Z]{1,2})?\s+)?·\s*current team:/)?.[1]?.trim();
  const team = t.match(/current team:\s*(.+?)(?=\s+(?:WV\.|Dead Money)|\s*$)/)?.[1]?.trim();
  const formHtml = html.match(/<form\b[^>]*action="\/nba\/waive"[^>]*>([\s\S]*?)<\/form>/i)?.[1];
  let form: WaivePage["form"];
  if (formHtml) {
    const playerId = formHtml.match(/<input\b[^>]*name="player_id"[^>]*value="([0-9a-f-]{36})"/i)?.[1] ?? formHtml.match(/<input\b[^>]*value="([0-9a-f-]{36})"[^>]*name="player_id"/i)?.[1];
    const years: Array<{ name: string; value: number; label: string }> = [];
    for (const m of formHtml.matchAll(/<input\b([^>]*)>/gi)) {
      const attrs = m[1]!;
      const n = attrs.match(/name="(dm_\d{4})"/i)?.[1];
      if (!n || /\bdisabled\b/i.test(attrs)) continue;
      const v = Number(attrs.match(/value="([^"]*)"/i)?.[1] ?? "NaN");
      const label = text(formHtml.match(new RegExp(`<label[^>]*for="${n}"[^>]*>([\\s\\S]*?)</label>`, "i"))?.[1] ?? "");
      years.push({ name: n, value: v, label });
    }
    form = { ...(playerId ? { playerId } : {}), years };
  }
  const offCap = /No cap hit\.?[^.]*off the cap/i.test(t) && /no dead money/i.test(t);
  const pending = formHtml ? undefined : t.match(PENDING_WAIVE)?.[0]?.trim();
  return { ...(name ? { name } : {}), ...(team ? { team } : {}), offCap, ...(form ? { form } : {}), ...(pending ? { pending } : {}) };
}

/** FODS's own answer on a page after a post: its toasts (`showToast("...", "success")`), the function itself left out. */
export function pageToasts(html: string): Array<{ message: string; type: string }> {
  const out: Array<{ message: string; type: string }> = [];
  for (const m of html.matchAll(/showToast\(\s*(["'`])((?:(?!\1)[^\\]|\\.){2,300})\1\s*(?:,\s*["'](\w+)["'])?\s*\)/g)) {
    out.push({ message: m[2]!.replace(/\\(.)/g, "$1"), type: m[3] ?? "info" });
  }
  return out;
}

export type WaiveResult =
  | { outcome: "confirmed"; posted: boolean; state: "gone" | "pending"; verifiedAt: Date; note: string; pages?: Array<{ path: string; status: number; html: string }> }
  | { outcome: "failed"; posted: boolean; reason: string; detail?: unknown; pages?: Array<{ path: string; status: number; html: string }> };

/**
 * Let one of the Hawks' G-League signings go: FODS's owner waive form, sent to his agent with $0 dead money. Read the
 * waive page first: nothing is posted unless it names him on the Hawks, FODS says the contract is off the cap with no
 * dead money, the form is for his id and every year it would send is $0. His own page is read before the post too and
 * must show him as the Hawks' (audit B-03: "gone" afterwards means something only when he was seen there before).
 *
 * `confirmed` only from positive evidence (audits B-03, B-26): the post answered, and then either his page loads as his
 * page (his name in its title) and no longer shows him as the Hawks' (`gone`), or the waive page names him and the Hawks
 * and shows the request pending (`pending`). A post that got no answer, a page after it that is not his, or anything
 * else is `failed` with `posted: true` and "unverified" in the reason, never sent again. A waive page with no form
 * before the post is a failure with nothing posted, whatever it says (no real pending page has been recorded yet).
 * The pages after the post come back in `pages`, so the first real waive shows what FODS answers.
 */
export async function waiveGleaguePlayer(raw: FodsBrowser, input: { playerId: string; name: string }): Promise<WaiveResult> {
  const browser = guarded(raw, ["gleague-waive"]);
  if (!browser.postForm) return { outcome: "failed", posted: false, reason: "this browser cannot send FODS's waive form; nothing was posted" };
  if (!isFodsId(input.playerId)) return { outcome: "failed", posted: false, reason: `"${String(input.playerId).slice(0, 60)}" is not a FODS player id; nothing was posted` };
  const read = async (url: string) => {
    const p = await browser.get(url);
    if (isSignInPage(p)) throw new LoginRequiredError(p.finalUrl);
    if (p.status >= 400) throw new Error(`FODS answered HTTP ${p.status} for ${new URL(url).pathname}`);
    return p;
  };
  const playerUrl = `${FODS_ORIGIN}/nba/player/${input.playerId}`;
  const before = parseWaivePage((await read(waiveUrl(input.playerId))).html);
  const same = (a?: string) => !!a && key(a) === key(input.name);
  const hawks = (team?: string) => !!team && (team === HAWKS_FODS_NAME || team.startsWith(`${HAWKS_FODS_NAME} `));
  // The player and the team first: no line on the page is believed before it is known whose page it is (audit B-26).
  if (!same(before.name)) return { outcome: "failed", posted: false, reason: `the waive page names ${before.name ?? "nobody"}, not ${input.name}; nothing was posted` };
  if (!before.form) {
    const says = before.pending && hawks(before.team) ? ` (it reads as if a waive is already with his agent: "${before.pending}")` : "";
    return { outcome: "failed", posted: false, reason: `no waive form on ${input.name}'s waive page${says}; nothing was posted. Check My Team on FODS` };
  }
  if (before.team !== HAWKS_FODS_NAME) return { outcome: "failed", posted: false, reason: `FODS shows ${input.name} on ${before.team ?? "no team"}, not the Hawks; nothing was posted` };
  if (before.form.playerId !== input.playerId) return { outcome: "failed", posted: false, reason: `the waive form is for ${before.form.playerId ?? "no player"}, not ${input.playerId}; nothing was posted` };
  if (!before.offCap) return { outcome: "failed", posted: false, reason: `FODS does not show ${input.name}'s contract as off the cap with no dead money: a waive would cost money, which stays Kyle's own move; nothing was posted` };
  if (!before.form.years.length || before.form.years.some((y) => y.value !== 0)) return { outcome: "failed", posted: false, reason: `the waive form would send dead money (${before.form.years.map((y) => `${y.name} ${y.value}`).join(", ") || "no years"}); nothing was posted` };
  // His own page before the post: it must load as his page and show him as the Hawks' (audit B-03).
  let ownedBefore: PlayerFormState | undefined;
  try {
    ownedBefore = parsePlayerForms((await read(playerUrl)).html, input.playerId);
  } catch (e) {
    if (e instanceof LoginRequiredError) throw e;
    return { outcome: "failed", posted: false, reason: `${input.name}'s page could not be read before the waive (${(e as Error).message.slice(0, 120)}); nothing was posted` };
  }
  if (!same(ownedBefore.name) || !ownedBefore.ownPlayer) {
    return { outcome: "failed", posted: false, reason: `${input.name}'s page did not read as the Hawks' player before the waive (${same(ownedBefore.name) ? "no own-team banner" : `it names ${ownedBefore.name ?? "nobody"}`}); nothing was posted` };
  }
  const fields: Record<string, string> = { player_id: input.playerId, notes: "" };
  for (const y of before.form.years) fields[y.name] = "0";
  let reply: { html: string; finalUrl: string; status: number };
  let noAnswer: string | undefined;
  try {
    reply = await browser.postForm(WAIVE_URL, fields, "urlencoded");
  } catch (e) {
    // The write gate refused it: nothing left.
    if (e instanceof ForbiddenWriteError) throw e;
    // It may have left: never a second post, and never confirmed (audit B-03).
    noAnswer = (e as Error).message.slice(0, 200);
    reply = { html: "", finalUrl: WAIVE_URL, status: 0 };
  }
  const toasts = pageToasts(reply.html);
  const pages: Array<{ path: string; status: number; html: string }> = [{ path: `after-waive:${new URL(reply.finalUrl, FODS_ORIGIN).pathname}`, status: reply.status, html: reply.html }];
  const afterPlayer = await read(playerUrl).catch(() => undefined);
  const afterWaive = await read(waiveUrl(input.playerId)).catch(() => undefined);
  if (afterPlayer) pages.push({ path: `after-waive:/nba/player/${input.playerId}`, status: afterPlayer.status, html: afterPlayer.html });
  if (afterWaive) pages.push({ path: `after-waive:/nba/waive?player=${input.playerId}`, status: afterWaive.status, html: afterWaive.html });
  const said = toasts.map((x) => x.message).join(" / ");
  if (noAnswer !== undefined) {
    return { outcome: "failed", posted: true, reason: `unverified: the waive may have reached FODS, but no answer came back (${noAnswer}); check My Team on FODS (nothing will be sent again)`, detail: { status: 0 }, pages };
  }
  const refused = toasts.find((x) => /error|danger|warning/i.test(x.type));
  if (refused || reply.status >= 400) {
    return { outcome: "failed", posted: !refused, reason: refused ? `FODS refused the waive: ${refused.message}` : `unverified: FODS answered HTTP ${reply.status} to the waive; check My Team on FODS (nothing will be sent again)`, detail: { status: reply.status, toasts }, pages };
  }
  const nowPlayer = afterPlayer ? parsePlayerForms(afterPlayer.html, input.playerId) : undefined;
  // Gone: the page is his (his name in its title), and the own-team banner it carried before the post is not there.
  if (nowPlayer && same(nowPlayer.name) && !nowPlayer.ownPlayer) {
    return { outcome: "confirmed", posted: true, state: "gone", verifiedAt: new Date(), note: `the re-read shows ${input.name} off the Hawks${said ? ` (FODS: "${said}")` : ""}`, pages };
  }
  // Pending: the waive page names him and the Hawks, and says the request is with his agent.
  const nowWaive = afterWaive ? parseWaivePage(afterWaive.html) : undefined;
  if (nowWaive?.pending && same(nowWaive.name) && hawks(nowWaive.team)) {
    return { outcome: "confirmed", posted: true, state: "pending", verifiedAt: new Date(), note: `the re-read shows the waive pending with his agent: "${nowWaive.pending}"${said ? ` (FODS: "${said}")` : ""}`, pages };
  }
  const why = !afterPlayer ? "his page could not be read after the post" : !same(nowPlayer?.name) ? "the page read after the post is not his" : "his page still shows him as the Hawks' and no waive shows as pending";
  return { outcome: "failed", posted: true, reason: `unverified: ${said ? `FODS answered "${said}", but ` : ""}${why} (HTTP ${reply.status}); check My Team on FODS (nothing will be sent again)`, detail: { status: reply.status, toasts }, pages };
}
