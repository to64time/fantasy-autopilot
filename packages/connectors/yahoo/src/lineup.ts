/**
 * Write part, lineups: set our team's slots on Yahoo and verify by re-reading the page.
 * The result says `confirmed` only when the re-read shows every wanted slot. A post that Yahoo
 * accepted but did not apply is a failure, reported with the difference, never a success.
 * With the plan's `base` (the lineup its roster read showed), only the plan's own changes are made, on top of the page
 * as it is now, so Kyle's edits on Yahoo since the read stay (`mergeApprovedLineup`, Kyle Nov 2 2026).
 */
import type { Period } from "@fa/core";
import type { PlayerIndex } from "@fa/players";
import { defenseTeam } from "@fa/players";
import { type Ruleset, type SlotAssignment, validateLineup } from "@fa/rules";
import { NotPostedError, type YahooBrowser, leavesMoveApproved } from "./browser";
import { type SlotChange, describeMergeConflict, mergeApprovedLineup } from "./lineup-merge";
import { fetchTeamPage, fetchTeamPageAfterSave, rosterFromTeamPage } from "./roster";
import { buildLineupBody, normalizeSlot, parseRosterForm } from "./roster-form";
import { parseTeamPage, type YahooRosterRow } from "./team-page";
import { resolveUrl, teamPageUrl, type YahooLeagueRef, yahooPostRefusal } from "./urls";

export interface SetLineupInput {
  ref: YahooLeagueRef;
  leagueId: string;
  period: Period;
  ruleset: Ruleset;
  index: PlayerIndex;
  /** The wanted lineup in canonical player ids (the planner's set_lineup payload). */
  lineup: SlotAssignment[];
  /**
   * The lineup the plan was built from (the plan's `previousLineup`). When given, only the plan's changes against it
   * are made, on top of Yahoo's lineup now; a change that overlaps Kyle's own edits since the read, or a locked or
   * dropped player, saves nothing. Without it the whole lineup is saved (Kyle's own lineup from the site).
   */
  base?: SlotAssignment[];
  /**
   * Called right before the save is sent, outside the save's own error handling: a throw here means nothing was sent
   * (the executor renews its lease and re-checks the move is still approved).
   */
  beforePost?: () => Promise<void>;
  /** The proof read after the save: tries and wait (roster.ts `fetchTeamPageAfterSave`; the tests pass no wait). */
  reread?: { tries?: number; waitMs?: number; sleep?: (ms: number) => Promise<void> };
}

export type SetLineupResult =
  | {
      outcome: "confirmed"; posted: boolean; url: string; moves: Array<{ key: string; from: string; to: string }>; verifiedAt: Date; after: SlotAssignment[];
      /** Kyle's own changes on Yahoo since the plan's read, left as he set them (only with a `base`). */
      kept?: SlotChange[];
      /** Canonical id -> name, as the page shows them. */
      names?: Record<string, string>;
    }
  | { outcome: "failed"; posted: boolean; url: string; reason: string; detail?: unknown };

export async function setLineup(browser: YahooBrowser, input: SetLineupInput): Promise<SetLineupResult> {
  const url = teamPageUrl(input.ref, input.ref.team, input.period.week);
  let page;
  try {
    page = await fetchTeamPage(browser, url);
  } catch (e) {
    if (leavesMoveApproved(e)) throw e;
    return { outcome: "failed", posted: false, url, reason: (e as Error).message };
  }
  const parsed = parseTeamPage(page.html);
  if (!parsed.rows.length) return { outcome: "failed", posted: false, url, reason: "no roster rows on the page" };
  // The week Yahoo shows must be the move's: its form saves the week it shows (audit, Nov 24 2026).
  // A page or a form whose week cannot be read is refused too (audit B-36): the guards must fail closed.
  if (parsed.week === undefined) return { outcome: "failed", posted: false, url, reason: `not saved: could not read the week on Yahoo's team page (asked for week ${input.period.week})` };
  if (parsed.week !== input.period.week) return { outcome: "failed", posted: false, url, reason: `Yahoo shows week ${parsed.week}, not week ${input.period.week}; nothing saved` };
  const before = rosterFromTeamPage({ leagueId: input.leagueId, period: input.period, rows: parsed.rows, ruleset: input.ruleset, index: input.index });
  if (before.unresolved.length) return { outcome: "failed", posted: false, url, reason: "roster rows did not resolve", detail: before.unresolved };

  const players = before.players.map((p) => ({ ...p, locked: parsed.rows.find((r) => r.key === rowKeyFor(p, parsed.rows))?.locked ?? false }));
  const names = Object.fromEntries(before.players.map((p) => [p.id, p.name]));
  const nameOf = (id: string) => names[id] ?? id;

  // With the plan's base: the approved changes on top of the page as it is now; Kyle's own edits since the read stay.
  let target = input.lineup;
  let kept: SlotChange[] | undefined;
  if (input.base) {
    const merged = mergeApprovedLineup({ base: input.base, wanted: input.lineup, live: before.lineup, locked: new Set(players.filter((p) => p.locked).map((p) => p.id)) });
    if (!merged.ok) return { outcome: "failed", posted: false, url, reason: describeMergeConflict(merged, nameOf) };
    target = merged.lineup;
    kept = merged.ownEdits;
  }

  // The wanted lineup must be legal for the roster as Yahoo shows it now (locks included).
  const errors = validateLineup(input.ruleset, players, target).filter((v) => v.severity === "error");
  if (errors.length) return { outcome: "failed", posted: false, url, reason: "wanted lineup is not legal for the current roster", detail: errors };

  const wantedByKey = new Map<string, string>();
  for (const a of target) {
    const p = before.players.find((x) => x.id === a.playerId);
    if (!p) return { outcome: "failed", posted: false, url, reason: `player ${a.playerId} is not on the roster Yahoo shows` };
    wantedByKey.set(rowKeyFor(p, parsed.rows), a.slot);
  }
  const currentByKey = new Map(parsed.rows.map((r) => [r.key, normalizeSlot(r.slot)]));
  const needed = [...wantedByKey].filter(([k, slot]) => currentByKey.get(k) !== normalizeSlot(slot));
  if (!needed.length) {
    return { outcome: "confirmed", posted: false, url, moves: [], verifiedAt: page.fetchedAt, after: before.lineup, kept, names };
  }
  const lockedMoves = needed.filter(([k]) => parsed.rows.find((r) => r.key === k)?.locked);
  if (lockedMoves.length) return { outcome: "failed", posted: false, url, reason: "a wanted move touches a locked row", detail: lockedMoves };

  const form = parseRosterForm(page.html);
  if (!form) return { outcome: "failed", posted: false, url, reason: "no roster edit form on the page (#roster-edit-form)" };
  if (form.method !== "post") return { outcome: "failed", posted: false, url, reason: `the roster form's method is ${form.method}, not post; nothing saved` };
  const formWeek = form.fields.find((f) => f.name === "week")?.value;
  if (!formWeek || !/^\d+$/.test(formWeek)) return { outcome: "failed", posted: false, url, reason: `not saved: could not read the week the roster form would save (asked for week ${input.period.week})` };
  if (Number(formWeek) !== input.period.week) return { outcome: "failed", posted: false, url, reason: `the roster form would save week ${formWeek}, not week ${input.period.week}; nothing saved` };
  // Only the rows that change go in the request map; every other control is posted back as it is.
  const built = buildLineupBody(form, new Map(needed));
  if (!built.ok) return { outcome: "failed", posted: false, url, reason: "could not build the save request", detail: built.problems };

  const postUrl = resolveUrl(url, form.action);
  // Only this team's roster form (audit S-04): a form naming any other address posts nothing.
  const refused = yahooPostRefusal(input.ref, postUrl, ["editroster"]);
  if (refused) return { outcome: "failed", posted: false, url, reason: `not saved: the roster form posts to ${refused}`, detail: { postUrl } };
  await input.beforePost?.();
  try {
    const resp = await browser.post(postUrl, built.body);
    if (resp.status >= 400) return { outcome: "failed", posted: true, url, reason: `Yahoo answered ${resp.status} to the save`, detail: { postUrl } };
  } catch (e) {
    // Only a save the browser says never left keeps the move approved; any other error may have reached Yahoo.
    if (e instanceof NotPostedError) throw e;
    return { outcome: "failed", posted: true, url, reason: `save request failed: ${(e as Error).message}` };
  }

  // Verify by re-reading the team page; the post's own response is not trusted.
  let check;
  try {
    check = await fetchTeamPageAfterSave(browser, url, input.reread);
  } catch (e) {
    return { outcome: "failed", posted: true, url, reason: `posted, but the re-read failed: ${(e as Error).message}` };
  }
  const afterRows = parseTeamPage(check.html).rows;
  const afterByKey = new Map(afterRows.map((r) => [r.key, normalizeSlot(r.slot)]));
  const wrong = [...wantedByKey].filter(([k, slot]) => afterByKey.get(k) !== normalizeSlot(slot)).map(([k, slot]) => ({ key: k, wanted: slot, shows: afterByKey.get(k) }));
  if (wrong.length) return { outcome: "failed", posted: true, url, reason: "re-read does not show the wanted lineup", detail: wrong };
  const after = rosterFromTeamPage({ leagueId: input.leagueId, period: input.period, rows: afterRows, ruleset: input.ruleset, index: input.index });
  return { outcome: "confirmed", posted: true, url, moves: built.moves, verifiedAt: check.fetchedAt, after: after.lineup, kept, names };
}

/** The page row key for an imported player: its Yahoo id, or the defense row whose nickname maps to its team. */
export function rowKeyFor(p: { id: string; yahooId?: string; position: string }, rows: YahooRosterRow[]): string {
  if (p.position === "DEF" || p.id.startsWith("DEF:")) {
    const team = p.id.slice(4);
    return rows.find((r) => r.key.startsWith("DEF:") && defenseTeam(r.key.slice(4)) === team)?.key ?? p.id;
  }
  return p.yahooId ?? p.id;
}
