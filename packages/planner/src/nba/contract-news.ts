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

/** One contract note: its day, its kind and its words, and when a read first showed it. */
export interface NbaContractNote {
  /** "YYYY-MM-DD" (Pacific for ESPN; Fantrax's stamp with the read's year). */
  date: string;
  /** "Oct 20, 11:47 AM" as the source prints it (ESPN's in Pacific time). */
  stamp: string;
  kind: NbaContractKind;
  /** Fantrax's first words, or ESPN's headline. */
  text: string;
  /** ISO time of the first read that showed it. */
  seenAt: string;
  /** Where it came from: Fantrax's news line (the default) or ESPN's headline news. */
  source?: "espn";
  /** ESPN's story. */
  url?: string;
}

/**
 * The contract move a note reports, or undefined (an injury, a game, a G-League assignment). The words are Fantrax's,
 * often cut before the end, so each rule needs only the first ones: "The Bulls exercised Essengue's team...", "The
 * Nuggets declined Holmes' $5.55...", "Ingram was converted to a two-way...". First match wins, most specific first.
 */
export function classifyContractNote(text: string): NbaContractKind | undefined {
  const t = text.replace(/\s+/g, " ");
  // Any tense: Fantrax writes "The Nuggets declined Holmes' $5.55...", ESPN's headlines "Thunder decline option for ...".
  if (/\bdeclin(?:e|es|ed|ing)\b/i.test(t) && !/declin\w* to (?:comment|play|speak)/i.test(t)) return "option-declined";
  if (/\b(?:won't|will not|did not|didn't|not to) (?:pick up|exercise)\b/i.test(t)) return "option-declined";
  if (/\bexercis(?:e|es|ed|ing)\b/i.test(t) || /\bpick(?:s|ed|ing)? up\b.*\boptions?\b|\boptions?\b.*\bpicked up\b/i.test(t)) return "option-exercised";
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

// ---- ESPN's headline news (Kyle, Nov 22 2026: "Add ESPN nightly") ----

const PT = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", minute: "2-digit", hour12: true });

/** ISO time → the Pacific day and a stamp in Fantrax's form ("Nov 1, 6:34 PM"). */
function pacificStamp(iso: string): { date: string; stamp: string } {
  const parts = Object.fromEntries(PT.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, stamp: `${MONTHS[Number(parts.month) - 1]} ${Number(parts.day)}, ${parts.hour}:${parts.minute} ${String(parts.dayPeriod).toUpperCase()}` };
}

/** The last name to look for: the last word that is not a suffix ("Kelly Oubre Jr." → "oubre"). */
function lastName(name: string): string {
  const words = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[.'’]/g, "").split(/\s+/).filter((w) => !/^(jr|sr|ii|iii|iv|v)$/.test(w));
  return words.at(-1) ?? "";
}

/**
 * ESPN's news items about one player kept as contract notes: the item must name him (his last name in the headline or
 * the description: an article that only mentions him beside a trade of others is left out) and its headline, else its
 * description, must read as a contract move (`classifyContractNote`).
 */
export function contractNewsFromEspn(items: ReadonlyArray<{ id: string; headline: string; description?: string; published: string; url?: string }>, playerName: string, seenAt: Date): NbaContractNote[] {
  const last = lastName(playerName);
  // Periods and apostrophes dropped as `lastName` drops them ("O'Neale" \u2192 "oneale"), after a possessive (audit BUG-223).
  const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['\u2019]s\b/g, "").replace(/[.'\u2019]/g, "");
  const out: NbaContractNote[] = [];
  for (const a of items) {
    const words = `${a.headline} ${a.description ?? ""}`;
    if (!last || !new RegExp(`\\b${last.replace(/[^a-z0-9-]/g, "")}\\b`).test(plain(words))) continue;
    const kind = classifyContractNote(a.headline) ?? (a.description ? classifyContractNote(a.description) : undefined);
    if (!kind) continue;
    const { date, stamp } = pacificStamp(a.published);
    out.push({ date, stamp, kind, text: a.headline, seenAt: seenAt.toISOString(), source: "espn", ...(a.url ? { url: a.url } : {}) });
  }
  return out;
}

/** Fantrax's and ESPN's notes together, by Fantrax id, newest first (ESPN's first on the same day). */
export function mergeContractNews(...sets: ReadonlyArray<Readonly<Record<string, readonly NbaContractNote[]>>>): Record<string, NbaContractNote[]> {
  const out: Record<string, NbaContractNote[]> = {};
  for (const set of sets) for (const [id, notes] of Object.entries(set)) out[id] = [...(out[id] ?? []), ...notes];
  for (const id of Object.keys(out)) out[id]!.sort((a, b) => b.date.localeCompare(a.date) || (a.source === "espn" ? -1 : 0) - (b.source === "espn" ? -1 : 0) || b.seenAt.localeCompare(a.seenAt));
  return out;
}
