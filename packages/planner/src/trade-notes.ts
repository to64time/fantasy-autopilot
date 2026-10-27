/**
 * Owner trade notes (declined or pending trades) and the one rule that matches a trade to them, shared by the planner
 * (ideas left out, offers rejected again) and the site (an idea liked or declined there disappears at once). No
 * imports beyond name normalization, so the site loads it alone (`@fa/planner/trade-notes`).
 */
import { normalizeName } from "@fa/players/names";

/** A trade Kyle already declined or has pending (leagues.json → preferences; players as names or canonical ids). */
export interface TradeNote {
  team?: number;
  give?: string[];
  get?: string[];
  date?: string;
  note?: string;
}

/** True when the note names the same team (when it names one) and the same players on each side, each by name or canonical id. */
export function matchesNote(note: TradeNote, trade: { team: number; give: readonly string[]; get: readonly string[] }, nameOf: (id: string) => string | undefined): boolean {
  if (note.team !== undefined && note.team !== trade.team) return false;
  const same = (noted: readonly string[] | undefined, ids: readonly string[]) => {
    const wanted = (noted ?? []).map((x) => normalizeName(x));
    if (wanted.length !== ids.length) return false;
    const left = ids.map((id) => [normalizeName(id), normalizeName(nameOf(id) ?? "")]);
    for (const w of wanted) {
      const i = left.findIndex(([id, name]) => id === w || (name !== "" && name === w));
      if (i < 0) return false;
      left.splice(i, 1);
    }
    return true;
  };
  return same(note.give, trade.give) && same(note.get, trade.get);
}
