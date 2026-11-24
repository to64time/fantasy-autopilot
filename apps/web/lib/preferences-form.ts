/**
 * The Settings page's preferences form → a `@fa/db` PreferencesEdit with only what changed. Pure, so tested without a
 * page; `updatePreferences` checks every value again. Protected players are ticked from my roster (and whoever is
 * protected already), so a player is always stored by his canonical id, never guessed from a typed name.
 */
import type { PreferencesEdit, TradeNote } from "@fa/db";
import type { FormSource } from "./settings-form";

export interface FormWithLists extends FormSource {
  getAll(name: string): FormDataEntryValue[];
}

export interface PreferencesNow {
  protectedPlayers: Array<{ id: string; name: string; note?: string }>;
  hiddenPickupPositions: string[];
  declinedTrades: TradeNote[];
  pendingTrades: TradeNote[];
  valuableMargin?: number;
  stashMargin?: number;
}

const names = (x: FormDataEntryValue | null) => String(x ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("\u0001") === [...b].sort().join("\u0001");

function marginEdit(raw: FormDataEntryValue | null, now: number | undefined): number | null | undefined {
  if (raw === null) return undefined;
  const s = String(raw).trim();
  if (!s) return now === undefined ? undefined : null;
  const v = Number(s);
  return v === now ? undefined : v;
}

/**
 * A trade note's identity as the form posts it (audit BUG-197): what it says (team, give, get, date, note), never its
 * place in the list. The form is read against the list as stored at the write, so an index removed the next note on a
 * double-submit; a key removes only a note that says exactly this, and nothing once it is gone.
 */
export function tradeNoteKey(n: TradeNote): string {
  return JSON.stringify([n.team ?? null, n.give ?? [], n.get ?? [], n.date ?? "", n.note ?? ""]);
}

/**
 * `candidates` are the players who can be ticked (id → name). `today` (YYYY-MM-DD, Pacific) dates a new trade note.
 */
export function parsePreferencesForm(form: FormWithLists, now: PreferencesNow, candidates: ReadonlyMap<string, string>, today: string): PreferencesEdit {
  const edit: PreferencesEdit = {};
  const ticked = form.getAll("protect").map(String).filter((id) => candidates.has(id));
  if (!sameSet(ticked, now.protectedPlayers.map((p) => p.id))) {
    edit.protectedPlayers = ticked.map((id) => {
      const was = now.protectedPlayers.find((p) => p.id === id);
      return { id, name: was?.name ?? candidates.get(id)!, ...(was?.note ? { note: was.note } : {}) };
    });
  }
  const hidden = form.getAll("hide").map(String);
  if (!sameSet(hidden, now.hiddenPickupPositions)) edit.hiddenPickupPositions = hidden;
  const valuable = marginEdit(form.get("valuable-margin"), now.valuableMargin);
  if (valuable !== undefined) edit.valuableMargin = valuable;
  const stash = marginEdit(form.get("stash-margin"), now.stashMargin);
  if (stash !== undefined) edit.stashMargin = stash;

  const lists = { declined: [...now.declinedTrades], pending: [...now.pendingTrades] };
  const changed = { declined: false, pending: false };
  for (const list of ["declined", "pending"] as const) {
    const remove = new Set(form.getAll(`remove-${list}`).map(String));
    const kept = lists[list].filter((n) => !remove.has(tradeNoteKey(n)));
    if (kept.length !== lists[list].length) {
      lists[list] = kept;
      changed[list] = true;
    }
  }
  const give = names(form.get("new-give"));
  const get = names(form.get("new-get"));
  const team = String(form.get("new-team") ?? "").trim();
  const note = String(form.get("new-note") ?? "").trim();
  if (give.length || get.length || team) {
    const list = String(form.get("new-list")) === "pending" ? "pending" : "declined";
    lists[list].push({ ...(team ? { team: Number(team) } : {}), ...(give.length ? { give } : {}), ...(get.length ? { get } : {}), date: today, ...(note ? { note } : {}) });
    changed[list] = true;
  }
  if (changed.declined) edit.declinedTrades = lists.declined;
  if (changed.pending) edit.pendingTrades = lists.pending;
  return edit;
}

export function isEmptyPreferencesEdit(e: PreferencesEdit): boolean {
  return Object.values(e).every((v) => v === undefined);
}
