/**
 * Write part, lineups: set the Hawks' slots for one day and verify by re-reading the page.
 * The result says `confirmed` only when the re-read shows every wanted slot. A post FODS accepted but
 * did not apply is a failure, reported with the difference, never a success. Nothing is ever posted
 * when the wanted lineup is illegal for the roster as the page shows it now, touches a locked player, moves anyone
 * into or out of IR or the G-League unit, or the page is not the Hawks' own.
 */
import { type Ruleset, type SlotAssignment, validateLineup } from "@fa/rules";
import { type FodsBrowser, ForbiddenWriteError, guarded } from "./browser";
import { buildLineupBody, type FodsSlot, type LineupPage, lineupFromPage, toFodsSlot } from "./lineup-page";
import { ReadOnlyFodsBrowserError } from "./remote-browser";
import { fetchLineupPage, toRulesPlayers } from "./roster";
import { LINEUP_SUBMIT_URL } from "./urls";

export interface SetLineupInput {
  ruleset: Ruleset;
  /** The day to set (YYYY-MM-DD); defaults to the page's "today". */
  date?: string;
  /**
   * The Hawks' own FODS team uuid (`HAWKS_TEAM_ID`). The page read before the save must show this team, or nothing is
   * posted: FODS's save takes any `team_id`, and Kyle's account sees commissioner-looking pages (audit BUG-048).
   */
  ownTeamId: string;
  /** The team whose Lineup page to load; defaults to the signed-in owner's own. Must be `ownTeamId` when given. */
  teamId?: string;
  /** The wanted lineup in FODS player uuids and ruleset slots (G, F, C, FLX, BN, IR). Players not listed keep their slot. */
  lineup: SlotAssignment[];
}

export interface LineupMove {
  playerId: string;
  name: string;
  from: FodsSlot;
  to: FodsSlot;
}

export type SetLineupResult =
  | { outcome: "confirmed"; posted: boolean; url: string; moves: LineupMove[]; verifiedAt: Date; after: SlotAssignment[] }
  | {
      outcome: "failed";
      /** True whenever the save may have reached FODS; false only when it provably never left. */
      posted: boolean;
      /** The save left but no answer came back (a timeout, a dropped connection): `posted` is true because it may have applied (audit BUG-048). */
      postedUnknown?: boolean;
      url: string;
      reason: string;
      detail?: unknown;
    };

function fullWanted(page: LineupPage, wanted: readonly SlotAssignment[]): SlotAssignment[] {
  const bySlot = new Map(wanted.map((a) => [a.playerId, a.slot]));
  return lineupFromPage(page).map((a) => ({ slot: bySlot.get(a.playerId) ?? a.slot, playerId: a.playerId }));
}

export async function setLineup(rawBrowser: FodsBrowser, input: SetLineupInput): Promise<SetLineupResult> {
  const browser = guarded(rawBrowser);
  const url = LINEUP_SUBMIT_URL;
  if (!input.ownTeamId) return { outcome: "failed", posted: false, url, reason: "no own team uuid given: a lineup is only ever saved on the Hawks' own page" };
  if (input.teamId && input.teamId !== input.ownTeamId) {
    return { outcome: "failed", posted: false, url, reason: `team ${input.teamId} is not the Hawks (${input.ownTeamId}); a lineup is only ever saved on our own team` };
  }
  let before: LineupPage;
  try {
    before = (await fetchLineupPage(browser, { teamId: input.teamId, date: input.date })).page;
  } catch (e) {
    return { outcome: "failed", posted: false, url, reason: (e as Error).message };
  }
  // The body's team_id comes from the page, so the page must be ours (audit BUG-048).
  if (before.teamId !== input.ownTeamId) {
    return { outcome: "failed", posted: false, url, reason: `the Lineup page shows team ${before.teamId}, not the Hawks (${input.ownTeamId}); nothing was posted` };
  }
  if (input.date && before.date !== input.date) {
    return { outcome: "failed", posted: false, url, reason: `the page shows ${before.date}, not the wanted ${input.date}` };
  }
  const byId = new Map(before.roster.map((p) => [p.id, p]));
  for (const a of input.lineup) {
    const p = byId.get(a.playerId);
    if (!p) return { outcome: "failed", posted: false, url, reason: `player ${a.playerId} is not on the roster FODS shows` };
    if (p.slot === "MINORS" || a.slot === "MINORS") return { outcome: "failed", posted: false, url, reason: `${p.name}: the G-League unit is never touched by a daily lineup (an up/down move is a cap move)` };
    // IR in either direction is a roster move, never a lineup change (audit BUG-016, the Fantrax guard's twin): a player
    // put on IR after the plan was made is never activated, and nobody is sent to IR.
    if (p.slot === "IR" && a.slot !== "IR") return { outcome: "failed", posted: false, url, reason: `${p.name} is on IR on FODS; moving him to ${a.slot} is an IR activation, a roster move, not a lineup change` };
    if (a.slot === "IR" && p.slot !== "IR") return { outcome: "failed", posted: false, url, reason: `${p.name} to IR is a roster move, not a lineup change` };
  }

  // The wanted lineup must be legal for the roster as FODS shows it now, locks included.
  const players = toRulesPlayers(before);
  const current = lineupFromPage(before);
  const wanted = fullWanted(before, input.lineup);
  const errors = validateLineup(input.ruleset, players, wanted, { previous: current }).filter((v) => v.severity === "error");
  if (errors.length) return { outcome: "failed", posted: false, url, reason: "wanted lineup is not legal for the current roster", detail: errors };

  const moves: LineupMove[] = [];
  for (const a of input.lineup) {
    const p = byId.get(a.playerId)!;
    const to = toFodsSlot(a.slot);
    if (p.slot !== to) moves.push({ playerId: p.id, name: p.name, from: p.slot, to });
  }
  if (!moves.length) {
    return { outcome: "confirmed", posted: false, url, moves: [], verifiedAt: new Date(), after: current };
  }
  const locked = moves.filter((m) => byId.get(m.playerId)!.locked);
  if (locked.length) return { outcome: "failed", posted: false, url, reason: "a wanted move touches a locked player", detail: locked };

  const body = buildLineupBody(before, input.lineup);
  let reply;
  try {
    reply = await browser.postJson(url, body);
  } catch (e) {
    // Only the write gate's refusal and the read-only cloud browser's are known to happen before anything leaves. A
    // timeout, a dropped connection or a sign-in bounce answering the POST may come after FODS got the save, so it is
    // reported as posted (unknown), and the caller checks the page before anything else (audit BUG-048).
    if (e instanceof ForbiddenWriteError || e instanceof ReadOnlyFodsBrowserError) {
      return { outcome: "failed", posted: false, url, reason: `not sent: ${(e as Error).message}` };
    }
    return { outcome: "failed", posted: true, postedUnknown: true, url, reason: `the save may have reached FODS, but no answer came back: ${(e as Error).message}. Check the Lineup page.` };
  }
  let error: string | undefined;
  try {
    const json = JSON.parse(reply.html) as { error?: unknown };
    if (json && typeof json.error === "string" && json.error) error = json.error;
  } catch {
    // Not JSON: FODS normally answers JSON; the re-read decides.
  }
  if (reply.status >= 400 || error) {
    return { outcome: "failed", posted: true, url, reason: `FODS rejected the lineup: ${error ?? `status ${reply.status}`}`, detail: reply.html.slice(0, 500) };
  }

  // Confirm only from the re-read.
  let after: LineupPage;
  try {
    after = (await fetchLineupPage(browser, { teamId: before.teamId, date: before.date })).page;
  } catch (e) {
    return { outcome: "failed", posted: true, url, reason: `posted, but the re-read failed: ${(e as Error).message}` };
  }
  if (after.teamId !== before.teamId) {
    return { outcome: "failed", posted: true, url, reason: `posted, but the re-read shows team ${after.teamId}, not ${before.teamId}` };
  }
  const afterById = new Map(after.roster.map((p) => [p.id, p.slot]));
  const missing = moves.filter((m) => afterById.get(m.playerId) !== m.to);
  if (missing.length) {
    return {
      outcome: "failed",
      posted: true,
      url,
      reason: "posted, but the re-read does not show every wanted slot",
      detail: missing.map((m) => ({ ...m, shows: afterById.get(m.playerId) ?? "(gone)" })),
    };
  }
  return { outcome: "confirmed", posted: true, url, moves, verifiedAt: new Date(), after: lineupFromPage(after) };
}
