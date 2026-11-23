/**
 * Real-NBA contract news for the Hawks' contracts board (Kyle, Nov 22 2026: "start on the real-NBA contract news"):
 * the contract moves in the news lines Fantrax shows on each roster read (`fantraxNews`), kept from every archived
 * read. A real team declining a rookie option, waiving a player or sending him overseas changes what his league
 * contract is worth, so the board shows it beside the contract.
 *
 * What it can and cannot see: Fantrax shows one news line per player, cut short ("The Nuggets declined Holmes'
 * $5.55..."), and only the newest; a note posted and replaced between two reads is never seen, and a move Fantrax never
 * posts is not either (Topic's declined 2027-28 option, Nov 1 2026: his line stayed on an injury note through Nov 3).
 * So this is what Fantrax said, never a list of every move. Injury and G-League assignment notes are left out.
 */

export type NbaContractKind = "option-declined" | "option-exercised" | "option" | "waived" | "two-way" | "extension" | "overseas" | "signed" | "traded";

export const NBA_CONTRACT_LABEL: Record<NbaContractKind, string> = {
  "option-declined": "option declined",
  "option-exercised": "option exercised",
  option: "option",
  waived: "waived",
  "two-way": "two-way",
  extension: "extension",
  overseas: "overseas",
  signed: "signed",
  traded: "traded",
};

/** One contract note: Fantrax's day for it, its kind and its words, and when a read first showed it. */
export interface NbaContractNote {
  /** "YYYY-MM-DD", from Fantrax's stamp and the read's year. */
  date: string;
  stamp: string;
  kind: NbaContractKind;
  text: string;
  /** ISO time of the first read that showed it. */
  seenAt: string;
}

/**
 * The contract move a note reports, or undefined (an injury, a game, a G-League assignment). The words are Fantrax's,
 * often cut before the end, so each rule needs only the first ones: "The Bulls exercised Essengue's team...", "The
 * Nuggets declined Holmes' $5.55...", "Ingram was converted to a two-way...". First match wins, most specific first.
 */
export function classifyContractNote(text: string): NbaContractKind | undefined {
  const t = text.replace(/\s+/g, " ");
  if (/\bdeclin(?:ed|es|ing)\b/i.test(t) && !/declin\w* to (?:comment|play|speak)/i.test(t)) return "option-declined";
  if (/\b(?:won't|will not|did not|didn't|not to) (?:pick up|exercise)\b/i.test(t)) return "option-declined";
  if (/\bexercis(?:ed|es|ing)\b/i.test(t) || /\bpicked up\b.*\boption\b|\boption\b.*\bpicked up\b/i.test(t)) return "option-exercised";
  // An option note cut before its verb ("Shannon's contract option for next..."): an option, outcome not shown.
  if (/\boption\b/i.test(t)) return "option";
  // Claimed off waivers is a pickup, not a waiver.
  if (/\bclaimed\b.*\boff waivers\b/i.test(t)) return "signed";
  if (/\b(?:waived|waive|released)\b/i.test(t)) return "waived";
  if (/\btwo-way\b/i.test(t) && /\b(?:sign\w*|agree\w*|convert\w*)\b/i.test(t)) return "two-way";
  if (/\bextension\b/i.test(t) && /\b(?:sign\w*|agree\w*|ink\w*|reach\w*)\b/i.test(t)) return "extension";
  if (/\b(?:sign\w*|agree\w*)\b/i.test(t) && /\b(?:club|FC|BC|KK|Euroleague|overseas|abroad|China|Chinese|Japan|Australia|NBL|Turkey|Turkish|Spain|Spanish|Serbian|Greek|Israeli|Italian|French|German|Lithuanian|Russian|Alba|Roma)\b/.test(t)) return "overseas";
  if (/\b(?:signed|agreed to (?:a|terms))\b/i.test(t) || /\bExhibit 10\b/.test(t)) return "signed";
  if (/\b(?:traded|acquired)\b/i.test(t)) return "traded";
  return undefined;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The day of a stamp ("Oct 20, 11:47 AM") seen by a read at `seenAt`: the read's year, or the year before when the
 * stamp's month is later than the read's (a December note seen in January). Undefined for a stamp it cannot read.
 */
export function noteDay(stamp: string, seenAt: Date): string | undefined {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}),/.exec(stamp);
  const month = m ? MONTHS.indexOf(m[1]!) : -1;
  if (!m || month < 0) return undefined;
  const year = seenAt.getUTCFullYear() - (month > seenAt.getUTCMonth() ? 1 : 0);
  return `${year}-${String(month + 1).padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
}

export interface NewsRead {
  at: Date;
  players: ReadonlyArray<{ id: string; notes: ReadonlyArray<{ stamp: string; text: string }> }>;
}

/**
 * Every contract note the reads showed, by Fantrax player id, each once (by stamp and words), newest first; a note's
 * `seenAt` is the first read that showed it.
 */
export function contractNewsFromReads(reads: readonly NewsRead[]): Record<string, NbaContractNote[]> {
  const byPlayer = new Map<string, Map<string, NbaContractNote>>();
  for (const r of [...reads].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    for (const p of r.players) {
      for (const n of p.notes) {
        const kind = classifyContractNote(n.text);
        const date = kind ? noteDay(n.stamp, r.at) : undefined;
        if (!kind || !date) continue;
        const seen = byPlayer.get(p.id) ?? new Map<string, NbaContractNote>();
        const key = `${n.stamp}|${n.text}`;
        if (!seen.has(key)) seen.set(key, { date, stamp: n.stamp, kind, text: n.text, seenAt: r.at.toISOString() });
        byPlayer.set(p.id, seen);
      }
    }
  }
  const out: Record<string, NbaContractNote[]> = {};
  for (const [id, notes] of byPlayer) out[id] = [...notes.values()].sort((a, b) => b.date.localeCompare(a.date) || b.seenAt.localeCompare(a.seenAt));
  return out;
}
