/**
 * Free-agent offers on FODS (Kyle, Dec 7 2026: "Auto NBA waivers: picks up and drops players within your rules";
 * docs/PICKUPS.md). A standard signing in this league is an offer to the player's agency, who accepts, rejects or
 * counters (CBA Pg. 7, 11). Read on Kyle's signed-in pages Dec 6 2026 (nothing posted; fixtures
 * `free-agents-2026-12-06.html`, `fa-offer-new-2026-12-06-phillips.html`, `my-offers-2026-12-06.html`):
 *
 * - `/nba/free-agents[?q=]`: the pool (players on active NBA teams by default): ID, Player as a `/nba/player/<uuid>`
 *   link, Pos, Real-life Tm, Status ("Available" + UFA / RFA), 2026 Cap, Interested, RACE and INTEL links.
 * - `/nba/offer/new?player=<uuid>`: the offer form, `POST /nba/offers/submit` (urlencoded): `player_id`,
 *   `offering_team_id`, `exception_used` (MLE / BAE / Min / Sign-and-Trade / Other, filled by the page's script from
 *   `teamExceptions`, each with `available` and `ceiling`), `years`, `starting_salary`, `raise_pct`, `final_year_option`
 *   ("" guaranteed / "player" / "team"), `notes` (visible to the agent). The script sets the minimum salary for the
 *   player (`minSalary`, by his tenure: $2,449,421 for Julian Phillips) and caps a minimum deal at `minMaxYears` (2).
 * - `/nba/my-offers`: the Hawks' outgoing offers: Player, Status (FINALIZED, ...), Years ("4yr"), Starting, Total,
 *   Submitted, VIEW (`/nba/offers/<uuid>`).
 *
 * The page also shows Kyle's account a commissioner contract editor and the race room (join, chat seen by every team in
 * the race): the write gate refuses both. Only the minimum exception is sent from here: the plan never spends the BAE
 * or another exception without Kyle (docs/PICKUPS.md).
 */
import { type FodsBrowser, FODS_ORIGIN, fodsId, guarded, isFodsId, isSignInPage, LoginRequiredError } from "./browser";
import { dollars as fodsDollars } from "./cap-page";

export const FA_OFFER_SUBMIT_URL = `${FODS_ORIGIN}/nba/offers/submit`;
export const MY_OFFERS_URL = `${FODS_ORIGIN}/nba/my-offers`;

export function freeAgentsUrl(q?: string): string {
  const u = new URL("/nba/free-agents", FODS_ORIGIN);
  if (q) u.searchParams.set("q", q);
  return u.toString();
}
export function offerFormUrl(playerId: string): string {
  return `${FODS_ORIGIN}/nba/offer/new?player=${fodsId(playerId)}`;
}

const text = (h: string) =>
  h
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&mdash;/g, "—")
    .replace(/&rsaquo;/g, "›")
    .replace(/\s+/g, " ")
    .trim();
/** A whole cell as dollars, by the cap page's strict reader (audit H-07); anything else is unread. */
const dollars = (s: string) => fodsDollars(s) ?? undefined;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

function bodyRows(html: string): string[][] {
  const body = html.match(/<tbody>([\s\S]*?)<\/tbody>/i)?.[1] ?? "";
  return [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => [...r[1]!.matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/gi)].map((c) => c[0]));
}

/** A name as FODS and the plan compare it. */
export const offerNameKey = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

export interface FodsFreeAgent {
  id: string;
  name: string;
  pos: string;
  nbaTeam?: string;
  /** "UFA" or "RFA" (an RFA's team may match). */
  status?: string;
  /** The 2026 Cap cell: a figure, or a note such as "G-League Contract". */
  cap?: number;
  capNote?: string;
}

export function parseFreeAgentsPage(html: string): FodsFreeAgent[] {
  const out: FodsFreeAgent[] = [];
  for (const c of bodyRows(html)) {
    const link = c[1]?.match(new RegExp(`href="/nba/player/(${UUID})"[^>]*>([\\s\\S]*?)</a>`, "i"));
    if (!link) continue;
    const status = text(c[4] ?? "").match(/\b(UFA|RFA)\b/)?.[1];
    const capCell = text(c[5] ?? "");
    const cap = dollars(capCell);
    out.push({
      id: link[1]!,
      name: text(link[2]!),
      pos: text(c[2] ?? ""),
      ...(text(c[3] ?? "") ? { nbaTeam: text(c[3] ?? "") } : {}),
      ...(status ? { status } : {}),
      ...(cap !== undefined ? { cap } : capCell && capCell !== "—" ? { capNote: capCell } : {}),
    });
  }
  return out;
}

export interface OfferException {
  code: string;
  label: string;
  available: boolean;
  ceiling: number;
}

export interface OfferForm {
  playerId?: string;
  playerName?: string;
  /** The header's tag says FREE AGENT. */
  freeAgent: boolean;
  /** The offering-team choices (Kyle's account: the Hawks only). */
  teamIds: string[];
  /** The exceptions the page's script offers each team. */
  exceptions: Record<string, OfferException[]>;
  /** The minimum salary the page fills in for this player, and the minimum deal's longest length. */
  minSalary?: number;
  minMaxYears?: number;
  /** Whether the form has the raise field at all, its default, and the least and most it takes (`min` / `max`). */
  raiseField: boolean;
  raisePct?: number;
  raiseMin?: number;
  raiseMax?: number;
}

export function parseOfferForm(html: string): OfferForm {
  const form = html.match(/<form[^>]*action="\/nba\/offers\/submit"[^>]*>([\s\S]*?)<\/form>/i)?.[1] ?? "";
  const playerId = form.match(new RegExp(`name="player_id"\\s+value="(${UUID})"`, "i"))?.[1];
  const playerName = html.match(/Offer to\s*<em>([\s\S]*?)<\/em>/i)?.[1];
  const teamSelect = form.match(/<select name="offering_team_id"[\s\S]*?<\/select>/i)?.[0] ?? "";
  const teamIds = [...teamSelect.matchAll(new RegExp(`<option value="(${UUID})"`, "gi"))].map((m) => m[1]!);
  const exceptions: Record<string, OfferException[]> = {};
  const te = html.match(/const teamExceptions\s*=\s*(\[[\s\S]*?\]);\s*\n/);
  if (te) {
    try {
      for (const t of JSON.parse(te[1]!) as Array<{ teamId: string; exceptions: OfferException[] }>) exceptions[t.teamId] = t.exceptions;
    } catch {
      // A page whose script changed shape offers nothing: the offer is refused below.
    }
  }
  const num = (re: RegExp) => {
    const m = html.match(re)?.[1];
    return m !== undefined && Number.isFinite(Number(m)) ? Number(m) : undefined;
  };
  const minSalary = num(/const minSalary\s*=\s*(\d+)\s*;/);
  const minMaxYears = num(/const minMaxYears\s*=\s*(\d+)\s*;/);
  // The raise field itself (audit D-24): its default, and the least and most FODS's form takes.
  const raiseInput = html.match(/<input[^>]*name="raise_pct"[^>]*>/i)?.[0];
  const attrOf = (a: string) => {
    const m = raiseInput?.match(new RegExp(`\\b${a}="([\\d.]+)"`, "i"))?.[1];
    return m !== undefined && Number.isFinite(Number(m)) ? Number(m) : undefined;
  };
  const raisePct = attrOf("value");
  const raiseMin = attrOf("min");
  const raiseMax = attrOf("max");
  return {
    ...(playerId ? { playerId } : {}),
    ...(playerName ? { playerName: text(playerName) } : {}),
    freeAgent: /tc-tag[^>]*>\s*FREE AGENT\s*</i.test(html),
    teamIds,
    exceptions,
    ...(minSalary !== undefined ? { minSalary } : {}),
    ...(minMaxYears !== undefined ? { minMaxYears } : {}),
    raiseField: !!raiseInput,
    ...(raisePct !== undefined ? { raisePct } : {}),
    ...(raiseMin !== undefined ? { raiseMin } : {}),
    ...(raiseMax !== undefined ? { raiseMax } : {}),
  };
}

export interface MyOfferRow {
  offerId?: string;
  playerId: string;
  name: string;
  status: string;
  years?: number;
  starting?: number;
  total?: number;
  submitted: string;
}

/** Statuses after which an offer is over (anything else is open: with the agent, countered). */
export const CLOSED_OFFER = /^(FINALIZED|SIGNED|ACCEPTED|REJECTED|DECLINED|WITHDRAWN|EXPIRED|CANCELL?ED|VOID)/i;

/**
 * Statuses that say an offer stands with the agency (audit B-30): only these let a row already on My Offers stand in
 * for the offer about to be sent. A status in neither list ("LOST", "CLOSED", a new word of FODS's) is unknown, and an
 * unknown row confirms nothing.
 */
export const OPEN_OFFER = /^(PENDING|SUBMITTED|WITH AGENT|COUNTER(ED)?|OPEN)\b/i;

export function parseMyOffers(html: string): MyOfferRow[] {
  const out: MyOfferRow[] = [];
  for (const c of bodyRows(html)) {
    const link = c[0]?.match(new RegExp(`href="/nba/player/(${UUID})"[^>]*>([\\s\\S]*?)</a>`, "i"));
    if (!link) continue;
    const years = text(c[2] ?? "").match(/(\d+)\s*yr/i)?.[1];
    const offerId = c[6]?.match(new RegExp(`/nba/offers/(${UUID})`, "i"))?.[1];
    const starting = dollars(text(c[3] ?? ""));
    const total = dollars(text(c[4] ?? ""));
    out.push({
      ...(offerId ? { offerId } : {}),
      playerId: link[1]!,
      name: text(link[2]!),
      status: text(c[1] ?? "").toUpperCase(),
      ...(years ? { years: Number(years) } : {}),
      ...(starting !== undefined ? { starting } : {}),
      ...(total !== undefined ? { total } : {}),
      submitted: text(c[5] ?? ""),
    });
  }
  return out;
}

async function read(browser: FodsBrowser, url: string, what: string): Promise<string> {
  const p = await browser.get(url);
  if (isSignInPage(p)) throw new LoginRequiredError(p.finalUrl);
  if (p.status >= 400) throw new Error(`FODS answered HTTP ${p.status} for ${what}`);
  return p.html;
}

export async function readMyOffers(browser: FodsBrowser): Promise<MyOfferRow[]> {
  return parseMyOffers(await read(browser, MY_OFFERS_URL, "My Offers"));
}

/** The free agent's FODS row by name (a search; the one row whose name matches, else none). */
export async function findFreeAgent(browser: FodsBrowser, name: string): Promise<FodsFreeAgent | undefined> {
  const rows = parseFreeAgentsPage(await read(browser, freeAgentsUrl(name), "the free-agent scan"));
  const named = rows.filter((r) => offerNameKey(r.name) === offerNameKey(name));
  return named.length === 1 ? named[0] : undefined;
}

export interface FaOfferInput {
  /** The Hawks' FODS team uuid: the form must offer it. */
  ownTeamId: string;
  playerId?: string;
  name: string;
  /** Years asked (1 or 2 at the minimum: the page's `minMaxYears`). */
  years: number;
  finalYearOption: "" | "team" | "player";
  /** Never a starting salary above this (Kyle's cap for a pickup), whatever the page's minimum for him. */
  maxSalary: number;
  /**
   * The yearly raise in percent: Kyle's (front-office.json `pickups.raisePct`), sent as written. The form's own default
   * is never used, and a form with no raise field, or one that does not take this raise, is refused (audit D-24).
   */
  raisePct: number;
  /**
   * The most offers open at a time (Kyle's rule, front-office.json `pickups.maxOpenOffers`): with this many open to
   * other players on My Offers, nothing is posted (audit D-14). Left out, not checked.
   */
  maxOpen?: number;
}

export type FaOfferResult =
  | { outcome: "confirmed"; posted: boolean; playerId: string; salary: number; years: number; status: string; offerId?: string; verifiedAt: Date; note: string }
  | { outcome: "failed"; posted: boolean; playerId?: string; reason: string; detail?: unknown };

/**
 * Offer one free agent a minimum contract for the Hawks. Read first: nothing is posted when an open offer to him is
 * already on My Offers (confirmed, nothing posted), he is not in FODS's pool, the form is not for a free agent, does
 * not offer the Hawks, has no minimum exception open or no minimum salary, the minimum is over the cap, or the years
 * are over what a minimum deal allows. After the post My Offers is read again: `confirmed` only when a new open offer
 * to him shows there with the terms sent. Confirmed means the offer stands with his agency, not that he signed.
 */
export async function submitFaOffer(raw: FodsBrowser, input: FaOfferInput): Promise<FaOfferResult> {
  const browser = guarded(raw, ["fa-offer"]);
  if (!browser.postForm) return { outcome: "failed", posted: false, reason: "this browser cannot send FODS's offer form; nothing was posted" };
  if (input.playerId !== undefined && !isFodsId(input.playerId)) return { outcome: "failed", posted: false, reason: `"${String(input.playerId).slice(0, 60)}" is not a FODS player id; nothing was posted` };
  const before = await readMyOffers(browser);
  const fa = input.playerId ? undefined : await findFreeAgent(browser, input.name);
  const playerId = input.playerId ?? fa?.id;
  const openFor = (rows: MyOfferRow[], id: string) => rows.filter((r) => r.playerId === id && !CLOSED_OFFER.test(r.status));
  if (!playerId) return { outcome: "failed", posted: false, reason: `${input.name} is not in FODS's free-agent pool (signed, or another name); nothing was posted` };
  const already = openFor(before, playerId)[0];
  const form = parseOfferForm(
    await read(browser, offerFormUrl(playerId), "the offer form").catch((e) => {
      // With a row of his already on My Offers the form is only read to compare the terms: a failed read fails below.
      if (already && !(e instanceof LoginRequiredError)) return "";
      throw e;
    }),
  );
  if (already) {
    // An offer already there stands in for this one only when it is known to be open and its terms are the ones
    // approved: the years, and the minimum salary the form gives (audit B-30). Anything else is shown, nothing posted.
    const shows = `${already.status}, ${already.years ?? "?"} yr, ${already.starting !== undefined ? `$${already.starting.toLocaleString("en-US")}` : "no salary shown"}`;
    const sameTerms = already.years === input.years && already.starting !== undefined && !!form.minSalary && already.starting === form.minSalary && form.minSalary <= input.maxSalary;
    if (OPEN_OFFER.test(already.status) && sameTerms) {
      return { outcome: "confirmed", posted: false, playerId, salary: already.starting!, years: already.years!, status: already.status, ...(already.offerId ? { offerId: already.offerId } : {}), verifiedAt: new Date(), note: `an offer to ${input.name} with these terms is already open on My Offers (${already.status}; nothing posted)` };
    }
    const why = !OPEN_OFFER.test(already.status) ? "its status is not one known to be open" : !form.minSalary ? "the offer form could not be read to compare the terms" : `its terms are not the approved ones (${input.years} yr at the minimum, $${form.minSalary.toLocaleString("en-US")})`;
    return { outcome: "failed", posted: false, playerId, reason: `My Offers already shows an offer to ${input.name} (${shows}), and ${why}; nothing was posted`, detail: already };
  }
  const no = (reason: string): FaOfferResult => ({ outcome: "failed", posted: false, playerId, reason: `${reason}; nothing was posted` });
  // Offers open to other players (any status not known to be over counts): at the limit, this one waits.
  const openToOthers = before.filter((r) => r.playerId !== playerId && !CLOSED_OFFER.test(r.status));
  if (input.maxOpen !== undefined && openToOthers.length >= input.maxOpen) return no(`My Offers already shows ${openToOthers.length} open offer${openToOthers.length === 1 ? "" : "s"} (${openToOthers.map((r) => `${r.name}, ${r.status}`).join("; ")}), and at most ${input.maxOpen} may be open at a time`);
  if (form.playerId !== playerId) return no(`the offer form is for ${form.playerId ?? "no player"}, not ${input.name}`);
  if (form.playerName && offerNameKey(form.playerName) !== offerNameKey(input.name)) return no(`the offer form names ${form.playerName}, not ${input.name}`);
  if (!form.freeAgent) return no(`FODS no longer shows ${input.name} as a free agent`);
  if (!form.teamIds.includes(input.ownTeamId)) return no(`the form does not offer the Hawks (${input.ownTeamId}) as the offering team`);
  const min = (form.exceptions[input.ownTeamId] ?? []).find((e) => e.code === "Min");
  if (!min?.available) return no("the minimum exception is not open to the Hawks on the form");
  if (!form.minSalary || form.minSalary <= 0) return no("the form gives no minimum salary for him");
  if (form.minSalary > input.maxSalary) return no(`his minimum is $${form.minSalary.toLocaleString("en-US")}, over the $${input.maxSalary.toLocaleString("en-US")} cap`);
  if (!Number.isInteger(input.years) || input.years < 1) return no(`${input.years} years is not a length`);
  if (form.minMaxYears !== undefined && input.years > form.minMaxYears) return no(`a minimum deal runs at most ${form.minMaxYears} years on FODS, not ${input.years}`);
  if (!form.raiseField) return no("the offer form has no raise field, so the approved raise cannot be set");
  if (!Number.isFinite(input.raisePct) || input.raisePct < (form.raiseMin ?? 0) || (form.raiseMax !== undefined && input.raisePct > form.raiseMax)) return no(`a ${input.raisePct}% raise is outside what the form takes (${form.raiseMin ?? 0} to ${form.raiseMax ?? "?"}%)`);
  const raise = input.raisePct;
  const fields = {
    player_id: playerId,
    offering_team_id: input.ownTeamId,
    exception_used: "Min",
    years: String(input.years),
    starting_salary: String(form.minSalary),
    raise_pct: String(raise),
    final_year_option: input.years > 1 ? input.finalYearOption : "",
    notes: "",
  };
  let status = 0;
  try {
    status = (await browser.postForm(FA_OFFER_SUBMIT_URL, fields, "urlencoded")).status;
  } catch {
    // It may have left: the re-read below is the only word on it, never a second post.
    status = 0;
  }
  const after = await readMyOffers(browser).catch(() => undefined);
  const known = new Set(before.map((r) => r.offerId ?? `${r.playerId}@${r.submitted}`));
  const fresh = after ? openFor(after, playerId).filter((r) => !known.has(r.offerId ?? `${r.playerId}@${r.submitted}`)) : [];
  const match = fresh.find((r) => (r.years === undefined || r.years === input.years) && (r.starting === undefined || r.starting === form.minSalary));
  if (match) {
    return { outcome: "confirmed", posted: true, playerId, salary: form.minSalary, years: input.years, status: match.status, ...(match.offerId ? { offerId: match.offerId } : {}), verifiedAt: new Date(), note: `My Offers shows the offer to ${input.name} (${match.status}): $${form.minSalary.toLocaleString("en-US")} a year, ${input.years} year${input.years > 1 ? "s" : ""}, the minimum exception` };
  }
  return { outcome: "failed", posted: true, playerId, reason: after ? `My Offers does not show a new offer to ${input.name} (HTTP ${status})` : `My Offers could not be read after the post (HTTP ${status})`, detail: fresh };
}
