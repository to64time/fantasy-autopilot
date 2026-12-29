/**
 * Gwinnett's roster moves that cost no money, on FODS's baseball roster page (Kyle, Dec 11 2026: "all of them if you
 * can"; his card the same day, "Lineups auto, pickups on Approve": every call-up or IL move waits for his tap;
 * docs/BASEBALL-LINEUPS.md). The page's buttons post JSON `{ player_id, team_id }` (the IL adds `duration`) to
 * `/baseball/roster/move/<move>`:
 *   option   — 26-man → the 40-man's minors (uses an option year; "0/3 years, 0/5 this season" in the Opts column);
 *   26man    — the 40-man's minors → the 26-man (a call-up);
 *   40man    — the minors (non-40) → the 40-man;
 *   il       — onto the 10-day (hitters), 15-day (pitchers) or 60-day IL (the 60-day does not count on the 26 or 40);
 *   activate — off the IL "back to the roster spot he came from". FODS warns that when that spot is full the move is
 *              refused, he stays on the IL, "and your whole lineup scores 0 for this matchup period and every one after
 *              it until he comes off the IL": an activation is sent only when the 26-man and the 40-man both have room.
 * DFA, outright, release, waive and the restricted list are refused by the write gate (they cost money or need the
 * commissioner). Every move is confirmed only from a re-read of the roster page.
 *
 * The page and its script were read in Kyle's signed-in browser pane on Fri Dec 11 2026 (GET only; nothing was sent).
 */
import { FODS_ORIGIN, type FodsBrowser, ForbiddenWriteError, LoginRequiredError, guarded, isSignInPage } from "./browser";
import { type BaseballRosterPage, type BaseballRosterPlayer, baseballUrls, parseBaseballRoster } from "./baseball";
import { FodsBrowserUnavailableError, ReadOnlyFodsBrowserError } from "./remote-browser";

export const BASEBALL_ROSTER_MOVES = ["option", "26man", "40man", "il", "activate"] as const;
export type BaseballRosterMove = (typeof BASEBALL_ROSTER_MOVES)[number];
export const BASEBALL_IL_DAYS = ["10", "15", "60"] as const;
export type BaseballIlDays = (typeof BASEBALL_IL_DAYS)[number];

export function baseballMoveUrl(move: BaseballRosterMove): string {
  return `${FODS_ORIGIN}/baseball/roster/move/${move}`;
}

export const PITCHER_POSITIONS: ReadonlySet<string> = new Set(["SP", "RP", "P"]);
export const isPitcher = (p: { positions: readonly string[] }) => p.positions.some((x) => PITCHER_POSITIONS.has(x.toUpperCase()));
export const isStarter = (p: { positions: readonly string[] }) => p.positions.some((x) => x.toUpperCase() === "SP");

/** "0yr / 0s" → option years used 0, send-downs this season 0. */
export function optionsUsed(opts: string | undefined): { years: number; thisSeason: number } | undefined {
  const m = (opts ?? "").match(/(\d+)\s*yr\s*\/\s*(\d+)\s*s/i);
  return m ? { years: Number(m[1]), thisSeason: Number(m[2]) } : undefined;
}

export interface BaseballMoveInput {
  ownTeamId: string;
  playerId: string;
  move: BaseballRosterMove;
  /** The IL's length: 10 for a hitter, 15 for a pitcher (the page's own default), or 60. */
  duration?: BaseballIlDays;
}

/** The status each move leaves a player in, as the roster page shows it. */
const AFTER: Record<BaseballRosterMove, BaseballRosterPlayer["status"] | "off-il"> = {
  option: "forty-minors",
  "26man": "active",
  "40man": "forty-minors",
  il: "il",
  activate: "off-il",
};

const count = (page: BaseballRosterPage, label: string) => page.counts[label];

/** Why this move cannot be sent now (from the roster page as read), or an empty list. */
export function baseballMoveProblems(page: BaseballRosterPage, html: string, input: BaseballMoveInput): string[] {
  const p = page.players.find((x) => x.id === input.playerId.toLowerCase());
  if (!p) return [`player ${input.playerId} is not on the roster page`];
  // The page must be Gwinnett's own: only the owner's page carries the move buttons with his team's id.
  const own = new RegExp(`'${input.playerId}',\\s*'${input.ownTeamId}'`, "i");
  if (!own.test(html)) return [`the roster page shows no move buttons for ${p.name} on team ${input.ownTeamId}: not Gwinnett's own page`];
  // A status FODS words in a way this reader does not know is never moved on a guess (audit B-28).
  if (p.statusUnrecognised) return [`${p.name}'s status was not recognised ("${p.statusText}" under "${p.section}"): the move is not sent`];
  const out: string[] = [];
  const roster26 = count(page, "26-Man");
  const roster40 = count(page, "40-Man");
  const sp26 = count(page, "SP on 26-Man");
  // A count the page does not show (a renamed label, a changed bar) is no room, never room (audit B-24): FODS zeroes
  // the whole lineup on a refused activation, so the move is not sent on a guess.
  const full = (c: { n: number; max?: number } | undefined, label: string, what: (n: number, max: number) => string) => {
    if (c?.max === undefined) out.push(`the roster page's "${label}" count was not read: the move is not sent without it`);
    else if (c.n >= c.max) out.push(what(c.n, c.max));
  };
  switch (input.move) {
    case "option": {
      if (p.status !== "active") out.push(`${p.name} is not on the 26-man (${p.statusText})`);
      const used = optionsUsed(p.options);
      if (!used) out.push(`${p.name}'s options are not shown ("${p.options ?? ""}")`);
      else {
        if (used.thisSeason >= 5) out.push(`${p.name} was sent down 5 times this season: a sixth needs waivers`);
        if (used.years >= 3 && used.thisSeason === 0) out.push(`${p.name} has no option year left`);
      }
      break;
    }
    case "26man":
      if (p.status !== "forty-minors") out.push(`${p.name} is not on the 40-man's minors (${p.statusText})`);
      full(roster26, "26-Man", (n, max) => `the 26-man is full (${n}/${max})`);
      if (isStarter(p)) full(sp26, "SP on 26-Man", (n, max) => `the 26-man already has ${n} starting pitchers (max ${max})`);
      break;
    case "40man":
      if (p.status !== "minors") out.push(`${p.name} is not in the minors off the 40-man (${p.statusText})`);
      full(roster40, "40-Man", (n, max) => `the 40-man is full (${n}/${max})`);
      break;
    case "il": {
      if (p.status === "il") out.push(`${p.name} is already on the IL`);
      if (p.status !== "active" && p.status !== "forty-minors") out.push(`${p.name} is not on the 26-man or the 40-man (${p.statusText})`);
      const d = input.duration ?? (isPitcher(p) ? "15" : "10");
      if (d === "10" && isPitcher(p)) out.push("pitchers go on the 15-day IL, not the 10-day");
      if (d === "15" && !isPitcher(p)) out.push("hitters go on the 10-day IL, not the 15-day");
      break;
    }
    case "activate":
      if (p.status !== "il") out.push(`${p.name} is not on the IL`);
      // FODS: a refused activation zeroes the whole lineup until he is off the IL. Both units must have room.
      full(roster26, "26-Man", (n, max) => `the 26-man is full (${n}/${max}): make room before activating`);
      full(roster40, "40-Man", (n, max) => `the 40-man is full (${n}/${max}): make room before activating`);
      if (isStarter(p)) full(sp26, "SP on 26-Man", (n, max) => `the 26-man already has ${n} starting pitchers (max ${max})`);
      break;
  }
  return out;
}

export type BaseballMoveResult =
  | { outcome: "confirmed"; url: string; player: string; from: string; to: string; verifiedAt: Date }
  | { outcome: "failed"; posted: boolean; postedUnknown?: boolean; url: string; reason: string; detail?: unknown };

/**
 * Send one roster move for Gwinnett and confirm it from a re-read of the roster page. A FODS sign-in or a Browserless
 * browser that did not open on the first read is thrown, not returned (audit BUG-012): nothing was posted, so the
 * caller leaves the approved move for its next pass and says the sign-in once, instead of failing it.
 */
export async function moveBaseballPlayer(rawBrowser: FodsBrowser, input: BaseballMoveInput): Promise<BaseballMoveResult> {
  const browser = guarded(rawBrowser, ["baseball-roster-move"]);
  const url = baseballMoveUrl(input.move);
  if (!(BASEBALL_ROSTER_MOVES as readonly string[]).includes(input.move)) return { outcome: "failed", posted: false, url, reason: `"${input.move}" is not a move this connector sends` };
  if (!input.ownTeamId) return { outcome: "failed", posted: false, url, reason: "no own team uuid given" };
  const rosterUrl = baseballUrls.roster(input.ownTeamId);
  let html: string;
  let before: BaseballRosterPage;
  try {
    const got = await browser.get(rosterUrl);
    if (isSignInPage(got)) throw new LoginRequiredError(got.finalUrl);
    if (got.status >= 400) throw new Error(`FODS answered ${got.status} for the roster page`);
    html = got.html;
    before = parseBaseballRoster(html);
  } catch (e) {
    if (e instanceof LoginRequiredError || e instanceof FodsBrowserUnavailableError) throw e;
    return { outcome: "failed", posted: false, url, reason: (e as Error).message };
  }
  const problems = baseballMoveProblems(before, html, input);
  if (problems.length) return { outcome: "failed", posted: false, url, reason: "the move cannot be sent now", detail: problems };
  const p = before.players.find((x) => x.id === input.playerId.toLowerCase())!;
  const body: Record<string, string> = { player_id: p.id, team_id: input.ownTeamId };
  if (input.move === "il") body.duration = input.duration ?? (isPitcher(p) ? "15" : "10");

  let reply;
  try {
    reply = await browser.postJson(url, body);
  } catch (e) {
    if (e instanceof ForbiddenWriteError || e instanceof ReadOnlyFodsBrowserError) return { outcome: "failed", posted: false, url, reason: `not sent: ${(e as Error).message}` };
    return { outcome: "failed", posted: true, postedUnknown: true, url, reason: `the move may have reached FODS, but no answer came back: ${(e as Error).message}. Check the roster page.` };
  }
  let error: string | undefined;
  try {
    const j = JSON.parse(reply.html) as { error?: unknown };
    if (j && typeof j.error === "string" && j.error) error = j.error;
  } catch {
    // Not JSON: the re-read decides.
  }
  if (reply.status >= 400 || error) return { outcome: "failed", posted: true, url, reason: `FODS refused the move: ${error ?? `status ${reply.status}`}` };

  let after: BaseballRosterPage;
  try {
    after = parseBaseballRoster((await browser.get(rosterUrl)).html);
  } catch (e) {
    return { outcome: "failed", posted: true, url, reason: `posted, but the re-read failed: ${(e as Error).message}` };
  }
  const q = after.players.find((x) => x.id === p.id);
  const want = AFTER[input.move];
  const done = q && (want === "off-il" ? q.status !== "il" : q.status === want);
  if (!done) return { outcome: "failed", posted: true, url, reason: `posted, but the re-read shows ${p.name} as ${q?.statusText ?? "gone"}` };
  return { outcome: "confirmed", url, player: p.name, from: p.statusText, to: q!.statusText, verifiedAt: new Date() };
}
