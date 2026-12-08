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
import { type FodsBrowser, ForbiddenWriteError, guarded, isSignInPage, LoginRequiredError } from "./browser";
import { FODS_ORIGIN } from "./browser";

export const GLEAGUE_FA_PATH = "/nba/gleague-fa";
export const GLEAGUE_BID_URL = `${FODS_ORIGIN}/nba/gleague-fa/bid`;
export const GLEAGUE_STEP = 1_000;

export function gleagueFaUrl(q?: string): string {
  const u = new URL(GLEAGUE_FA_PATH, FODS_ORIGIN);
  if (q) u.searchParams.set("q", q);
  return u.toString();
}
export function twoWayUrl(playerId: string): string {
  return `${FODS_ORIGIN}/nba/player/${playerId}/two-way`;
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
const dollars = (s: string) => {
  const m = s.match(/\$\s*([\d,]+)/);
  return m ? Number(m[1]!.replace(/,/g, "")) : undefined;
};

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
  const highCell = dollars(text(cells[4] ?? ""));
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

export function parseGleagueFaPage(html: string): GleagueFaPage {
  const budgetRows = rows(section(html, /your g-league budget/i));
  const b = budgetRows[0];
  const budget =
    b && b.length >= 4
      ? { team: text(b[0]!), budget: dollars(text(b[1]!)) ?? 0, committed: dollars(text(b[2]!)) ?? 0, available: dollars(text(b[3]!)) ?? 0 }
      : undefined;
  const live = rows(section(html, /live auctions/i))
    .map((c) => playerRow(c, true))
    .filter((r): r is GleagueFaRow => !!r);
  const eligible = rows(section(html, /eligible players/i))
    .map((c) => playerRow(c, false))
    .filter((r): r is GleagueFaRow => !!r);
  const bidTeamId = html.match(/id="bid-team"[^>]*value="([0-9a-f-]{36})"/i)?.[1] ?? html.match(/value="([0-9a-f-]{36})"[^>]*id="bid-team"/i)?.[1];
  const first = html.search(/<div class="tc-section-header"/i);
  const head = first >= 0 ? html.slice(0, first) : html;
  return { periodOpen: /PERIOD OPEN/i.test(text(head)), ...(budget ? { budget } : {}), live, eligible, ...(bidTeamId ? { bidTeamId } : {}) };
}

/** A name as FODS and the feed compare it. */
const key = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

/** The row for a player on the page: by uuid when known, else the one row whose name matches. */
export function findRow(page: GleagueFaPage, who: { id?: string; name: string }): { row: GleagueFaRow; live: boolean } | undefined {
  for (const [list, live] of [[page.live, true], [page.eligible, false]] as const) {
    const byId = who.id ? list.find((r) => r.id === who.id) : undefined;
    if (byId) return { row: byId, live };
  }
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
  | { outcome: "failed"; posted: boolean; playerId?: string; reason: string; detail?: unknown };

/**
 * Bid on one G-League free agent for the Hawks. Read the page (searched by name) first: nothing is posted when free
 * agency is closed, the player is not on the page, the page's bid team is not the Hawks, the Hawks already lead (at
 * this amount or more: nothing to do), the amount is under the page's minimum (high + $1,000), off the $1,000 steps,
 * over the cap, or over the budget FODS shows available. After the post the page is read again: `confirmed` only when
 * the Hawks show as the leader at the amount.
 */
export async function placeGleagueBid(raw: FodsBrowser, input: PlaceBidInput): Promise<PlaceBidResult> {
  const browser = guarded(raw, ["gleague-bid"]);
  if (!browser.postForm) return { outcome: "failed", posted: false, reason: "this browser cannot send FODS's bid form; nothing was posted" };
  const url = gleagueFaUrl(input.name);
  const before = await readPage(browser, url);
  if (!before.periodOpen) return { outcome: "failed", posted: false, reason: "G-League free agency is closed on FODS; nothing was posted" };
  if (before.bidTeamId !== input.ownTeamId) return { outcome: "failed", posted: false, reason: `the page's bid team is ${before.bidTeamId ?? "missing"}, not the Hawks (${input.ownTeamId}); nothing was posted` };
  const found = findRow(before, { ...(input.playerId ? { id: input.playerId } : {}), name: input.name });
  if (!found) return { outcome: "failed", posted: false, reason: `${input.name} is not on FODS's G-League free-agent page (signed, removed, or another name); nothing was posted` };
  const { row } = found;
  const ours = (r: GleagueFaRow) => r.mine === true || r.leader === input.ownTeamName;
  if (ours(row) && row.high >= input.amount) {
    return { outcome: "confirmed", posted: false, playerId: row.id, amount: row.high, ...(row.expires ? { expires: row.expires } : {}), verifiedAt: new Date(), note: `the Hawks already lead at $${row.high.toLocaleString("en-US")} (nothing posted)` };
  }
  const min = row.high + GLEAGUE_STEP;
  if (input.amount % GLEAGUE_STEP !== 0) return { outcome: "failed", posted: false, playerId: row.id, reason: `$${input.amount} is not in $1,000 steps; nothing was posted` };
  if (input.amount < min) return { outcome: "failed", posted: false, playerId: row.id, reason: `the high bid is now $${row.high.toLocaleString("en-US")} (${row.leader ?? "no leader"}): the minimum is $${min.toLocaleString("en-US")}, over the approved $${input.amount.toLocaleString("en-US")}; nothing was posted`, detail: { high: row.high, leader: row.leader } };
  if (input.amount > input.maxAmount) return { outcome: "failed", posted: false, playerId: row.id, reason: `$${input.amount} is over the $${input.maxAmount} cap; nothing was posted` };
  if (before.budget && input.amount > before.budget.available) return { outcome: "failed", posted: false, playerId: row.id, reason: `FODS shows $${before.budget.available.toLocaleString("en-US")} available, under $${input.amount.toLocaleString("en-US")}; nothing was posted` };
  let reply;
  try {
    reply = await browser.postForm(GLEAGUE_BID_URL, { player_id: row.id, team_id: input.ownTeamId, amount: String(input.amount) }, "multipart");
  } catch (e) {
    // It may have left: the re-read below is the only word on it, never a second post.
    reply = { html: JSON.stringify({ error: `no answer: ${(e as Error).message.slice(0, 200)}` }), finalUrl: GLEAGUE_BID_URL, status: 0, fetchedAt: new Date() };
  }
  // FODS answers JSON: {"message":"Bid placed"} or {"error":"..."} (e.g. "that player has already been won": a released
  // two-way stays won and cannot be bid on again, Dec 6 2026).
  let answer: { error?: string; message?: string } | undefined;
  try {
    answer = JSON.parse(reply.html) as { error?: string; message?: string };
  } catch {
    answer = undefined;
  }
  const after = await readPage(browser, url).catch(() => undefined);
  const now = after ? findRow(after, { id: row.id, name: row.name }) : undefined;
  if (now && ours(now.row) && now.row.high === input.amount) {
    return { outcome: "confirmed", posted: true, playerId: row.id, amount: input.amount, ...(now.row.expires ? { expires: now.row.expires } : {}), verifiedAt: new Date(), note: `the re-read shows the Hawks leading at $${input.amount.toLocaleString("en-US")}${now.row.expires ? ` until ${now.row.expires}` : ""}` };
  }
  const reason = answer?.error ? `FODS refused the bid: ${answer.error}` : now ? `the re-read shows ${now.row.leader ?? "no leader"} at $${now.row.high.toLocaleString("en-US")}, not the Hawks at $${input.amount.toLocaleString("en-US")}` : "the re-read did not show the player";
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
  return `${FODS_ORIGIN}/nba/waive?player=${playerId}`;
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

const PENDING_WAIVE = /[^.<>]{0,120}(?:waive[^.<>]{0,80}(?:pending|awaiting|sent to)|(?:pending|awaiting)[^.<>]{0,80}(?:waive|agent))[^.<>]{0,120}/i;

export function parseWaivePage(html: string): WaivePage {
  const t = text(html);
  const name = t.match(/WAIVING\s+(.+?)\s+(?:[A-Z]{1,2}(?:\/[A-Z]{1,2})?\s+)?·\s*current team:/)?.[1]?.trim();
  const team = t.match(/current team:\s*(.+?)(?=\s+(?:WV\.|Dead Money|$))/)?.[1]?.trim();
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
 * dead money, the form is for his id and every year it would send is $0, and no waive is pending already. After the post
 * his page and the waive page are read again: `confirmed` when he is off the Hawks (`gone`) or a re-read shows the
 * request pending with his agent (`pending`); otherwise `failed` with `posted: true`, never sent again. The pages after
 * the post come back in `pages`, so the first real waive shows what FODS answers.
 */
export async function waiveGleaguePlayer(raw: FodsBrowser, input: { playerId: string; name: string }): Promise<WaiveResult> {
  const browser = guarded(raw, ["gleague-waive"]);
  if (!browser.postForm) return { outcome: "failed", posted: false, reason: "this browser cannot send FODS's waive form; nothing was posted" };
  const read = async (url: string) => {
    const p = await browser.get(url);
    if (isSignInPage(p)) throw new LoginRequiredError(p.finalUrl);
    if (p.status >= 400) throw new Error(`FODS answered HTTP ${p.status} for ${new URL(url).pathname}`);
    return p;
  };
  const playerUrl = `${FODS_ORIGIN}/nba/player/${input.playerId}`;
  const before = parseWaivePage((await read(waiveUrl(input.playerId))).html);
  const same = (a?: string) => !!a && key(a) === key(input.name);
  if (before.pending) return { outcome: "confirmed", posted: false, state: "pending", verifiedAt: new Date(), note: `a waive is already pending with his agent: "${before.pending}" (nothing posted)` };
  if (!before.form) return { outcome: "failed", posted: false, reason: `no waive form on ${input.name}'s waive page; nothing was posted` };
  if (!same(before.name)) return { outcome: "failed", posted: false, reason: `the waive page names ${before.name ?? "nobody"}, not ${input.name}; nothing was posted` };
  if (before.team !== HAWKS_FODS_NAME) return { outcome: "failed", posted: false, reason: `FODS shows ${input.name} on ${before.team ?? "no team"}, not the Hawks; nothing was posted` };
  if (before.form.playerId !== input.playerId) return { outcome: "failed", posted: false, reason: `the waive form is for ${before.form.playerId ?? "no player"}, not ${input.playerId}; nothing was posted` };
  if (!before.offCap) return { outcome: "failed", posted: false, reason: `FODS does not show ${input.name}'s contract as off the cap with no dead money: a waive would cost money, which stays Kyle's own move; nothing was posted` };
  if (!before.form.years.length || before.form.years.some((y) => y.value !== 0)) return { outcome: "failed", posted: false, reason: `the waive form would send dead money (${before.form.years.map((y) => `${y.name} ${y.value}`).join(", ") || "no years"}); nothing was posted` };
  const fields: Record<string, string> = { player_id: input.playerId, notes: "" };
  for (const y of before.form.years) fields[y.name] = "0";
  let reply;
  try {
    reply = await browser.postForm(WAIVE_URL, fields, "urlencoded");
  } catch (e) {
    // The write gate refused it: nothing left.
    if (e instanceof ForbiddenWriteError) throw e;
    // It may have left: only the re-read speaks for it, never a second post.
    reply = { html: "", finalUrl: WAIVE_URL, status: 0, fetchedAt: new Date(), error: (e as Error).message.slice(0, 200) };
  }
  const toasts = pageToasts(reply.html);
  const pages: Array<{ path: string; status: number; html: string }> = [{ path: `after-waive:${new URL(reply.finalUrl, FODS_ORIGIN).pathname}`, status: reply.status, html: reply.html }];
  const afterPlayer = await read(playerUrl).catch(() => undefined);
  const afterWaive = await read(waiveUrl(input.playerId)).catch(() => undefined);
  if (afterPlayer) pages.push({ path: `after-waive:/nba/player/${input.playerId}`, status: afterPlayer.status, html: afterPlayer.html });
  if (afterWaive) pages.push({ path: `after-waive:/nba/waive?player=${input.playerId}`, status: afterWaive.status, html: afterWaive.html });
  const said = toasts.map((x) => x.message).join(" / ");
  if (afterPlayer && !parsePlayerForms(afterPlayer.html, input.playerId).ownPlayer) {
    return { outcome: "confirmed", posted: true, state: "gone", verifiedAt: new Date(), note: `the re-read shows ${input.name} off the Hawks${said ? ` (FODS: "${said}")` : ""}`, pages };
  }
  const pendingNow = (afterWaive ? parseWaivePage(afterWaive.html).pending : undefined) ?? (afterPlayer ? text(afterPlayer.html).match(PENDING_WAIVE)?.[0]?.trim() : undefined);
  if (pendingNow) return { outcome: "confirmed", posted: true, state: "pending", verifiedAt: new Date(), note: `the re-read shows the waive pending with his agent: "${pendingNow}"${said ? ` (FODS: "${said}")` : ""}`, pages };
  const refused = toasts.find((x) => /error|danger|warning/i.test(x.type));
  const reason = refused ? `FODS refused the waive: ${refused.message}` : `${said ? `FODS answered "${said}", but` : "No"} re-read shows ${input.name} off the Hawks or a waive pending (HTTP ${reply.status}); check My Team on FODS (nothing will be sent again)`;
  return { outcome: "failed", posted: !refused, reason, detail: { status: reply.status, toasts }, pages };
}
