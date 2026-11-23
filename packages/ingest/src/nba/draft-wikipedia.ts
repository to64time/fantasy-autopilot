/**
 * The real NBA draft from Wikipedia's "<year> NBA draft" page (its wikitext, read through the MediaWiki API by
 * `pnpm nba:drafts`, written to `fixtures/ingest/nba/drafts-wikipedia.csv`). It replaces sportsdataverse's
 * `espn_nba_draft` files, which hold ESPN's pre-draft prospect order, not the picks (found Nov 22 2026: 2022 lists
 * Holmgren 1, Banchero 3; 2026 Peterson 1, Dybantsa 2). Content: CC BY-SA 4.0; a draft's picks are facts.
 *
 * The page's selections table: one row per pick (`|-` between rows), cells on one line (`||`) or one a line (`|`), a
 * cell's attributes before a single `|` (`align=center|1`). Round and overall pick are read from the row (a forfeited
 * pick leaves a round short: 2003's first round has 29), the player from `{{sortname|First|Last}}` or a `[[link|name]]`,
 * the drafting team from the team cell's first link.
 */
import type { NbaDraftPick } from "./draft";

export interface WikiDraftPick extends NbaDraftPick {
  /** The team that made the pick (the team cell's first link), before any trade of his rights. */
  team: string;
}

/** Remove `<ref>…</ref>`, `<ref …/>`, comments and `{{refn|…}}` / `{{ref label|…}}` (balanced). */
function stripNotes(s: string): string {
  let out = s.replace(/<!--[\s\S]*?-->/g, "").replace(/<ref[^>/]*\/>/g, "").replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, "");
  for (const name of ["refn", "ref label", "efn", "sfn", "cite[^|}]*"]) {
    const re = new RegExp(`\\{\\{\\s*(?:${name})\\s*\\|`, "i");
    for (let m = re.exec(out); m; m = re.exec(out)) {
      const end = balancedEnd(out, m.index);
      out = out.slice(0, m.index) + out.slice(end);
    }
  }
  return out;
}

/** The index just past the `}}` closing the template that opens at `start`. */
function balancedEnd(s: string, start: number): number {
  let depth = 0;
  for (let i = start; i < s.length - 1; i++) {
    if (s[i] === "{" && s[i + 1] === "{") (depth++, i++);
    else if (s[i] === "}" && s[i + 1] === "}") {
      depth--;
      i++;
      if (depth === 0) return i + 1;
    }
  }
  return s.length;
}

/** Split at a separator that is not inside `[[…]]` or `{{…}}`. */
function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const two = s.slice(i, i + 2);
    if (two === "[[" || two === "{{") (depth++, i++);
    else if (two === "]]" || two === "}}") (depth = Math.max(0, depth - 1), i++);
    else if (depth === 0 && s.startsWith(sep, i)) {
      out.push(s.slice(from, i));
      from = i + sep.length;
      i += sep.length - 1;
    }
  }
  out.push(s.slice(from));
  return out;
}

/** A cell's content without its attributes (`style="…"| 1` → ` 1`). */
function cellContent(cell: string): string {
  const parts = splitTop(cell, "|");
  if (parts.length > 1 && /=/.test(parts[0]!) && !/\[\[|\{\{/.test(parts[0]!)) return parts.slice(1).join("|");
  return cell;
}

/** The text a link or template shows: `[[a|b]]` → b, `[[a]]` → a, `{{sortname|F|L…}}` → "F L". */
function shown(s: string): string {
  return s
    .replace(/\{\{\s*sortname\s*\|([^|}]*)\|([^|}]*)(?:\|[^}]*)?\}\}/gi, (_, f: string, l: string) => `${f.trim()} ${l.trim()}`.trim())
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/\{\{[^{}]*\}\}/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&#160;/g, " ");
}

/** "P. J. Washington" → "P.J. Washington", the way ESPN's box scores spell initials (normalizeNbaName then agrees). */
export function espnStyleInitials(name: string): string {
  return name.replace(/\b([A-Z])\.\s+(?=[A-Z]\.)/g, "$1.");
}

function playerName(cell: string): string {
  const m = /\{\{\s*sortname\s*\|([^|}]*)\|([^|}]*)(?:\|[^}]*)?\}\}/i.exec(cell);
  const raw = m ? `${m[1]!.trim()} ${m[2]!.trim()}` : shown(cell);
  // The page's markers after the name (Hall of Fame, All-NBA, All-Star, never played: * ^ + # ~ x).
  return espnStyleInitials(raw.replace(/[*^+#~†‡]/g, "").replace(/\s+/g, " ").trim());
}

/** The drafting team: the article a link before any "(from …)" names (`[[Brooklyn Nets|Brooklyn]]` → Brooklyn Nets), else the text before it. */
function teamName(cell: string): string {
  const head = cell.split(/<small>|\{\{\s*small|\(/i)[0]!;
  const m = /\[\[([^|\]#]*)[^\]]*\]\]/.exec(head);
  return (m ? m[1]! : shown(head)).replace(/\s+/g, " ").trim();
}

/** The draft's selections table: the wikitable whose header names a pick and a player and that has the most rows. */
function selectionsTable(wikitext: string): string | undefined {
  let best: { t: string; rows: number } | undefined;
  for (let i = wikitext.indexOf("{|"); i >= 0; i = wikitext.indexOf("{|", i + 2)) {
    const end = wikitext.indexOf("\n|}", i);
    if (end < 0) break;
    const t = wikitext.slice(i, end);
    const header = t.slice(0, t.indexOf("\n|-", t.indexOf("\n!")) + 1 || 600);
    if (!/pick/i.test(header) || !/player/i.test(header)) continue;
    const rows = t.split("\n|-").length;
    if (!best || rows > best.rows) best = { t, rows };
  }
  return best?.t;
}

/**
 * The picks of one draft from its page's wikitext, in overall order. Throws when the table is not found or a row
 * cannot be read: a page whose layout changed is never read as a short draft.
 */
export function parseWikipediaDraft(wikitext: string, draft: number): WikiDraftPick[] {
  const table = selectionsTable(wikitext);
  if (!table) throw new Error(`${draft} NBA draft: no selections table`);
  const out: WikiDraftPick[] = [];
  for (const rawRow of table.split("\n|-").slice(1)) {
    // The `|-` line's own attributes go; a cell starts a line with `|` or `!` (a row header: 2012's pick, 2018's
    // player) or follows `||` / `!!` on the same line.
    const row = stripNotes(rawRow).replace(/^[^\n]*\n?/, "\n");
    if (!row.trim()) continue; // an empty row before the table's end (2022, 2023)
    const cells = splitTop(row.replace(/\n\s*[|!](?![|}+])/g, "||").replace(/!!/g, "||").replace(/^\s*\|\|/, ""), "||").map(cellContent);
    const nums = cells.slice(0, 2).map((c) => Number(shown(c).trim()));
    if (!nums.every((n) => Number.isInteger(n) && n > 0)) {
      // The column headings, and a forfeited pick (2004: "–", "Forfeited Pick"): no selection on the row.
      if (/forfeit/i.test(row) || (/\n\s*!/.test(row) && /pick/i.test(row) && /player/i.test(row))) continue;
      throw new Error(`${draft} NBA draft: a row not read: ${rawRow.slice(0, 160)}`);
    }
    if (cells.length < 6) throw new Error(`${draft} NBA draft: a row with ${cells.length} cells: ${rawRow.slice(0, 160)}`);
    const [round, overall] = nums as [number, number];
    if (round !== 1 && round !== 2) throw new Error(`${draft} NBA draft: round ${round} at pick ${overall}`);
    const name = playerName(cells[2]!);
    if (!name) throw new Error(`${draft} NBA draft: no player at pick ${overall}`);
    out.push({ draft, round, overall, name, team: teamName(cells[5]!) });
  }
  out.sort((a, b) => a.overall - b.overall);
  return out;
}

/** The checks a draft must pass before it is written: picks 1…n once each, n of 54-60, rounds in order. */
export function draftProblems(picks: readonly WikiDraftPick[], draft: number): string[] {
  const problems: string[] = [];
  const n = picks.length;
  if (n < 54 || n > 60) problems.push(`${draft}: ${n} picks (a draft has 54-60)`);
  picks.forEach((p, i) => {
    if (p.overall !== i + 1) problems.push(`${draft}: pick ${i + 1} is listed as ${p.overall}`);
    if (i > 0 && p.round < picks[i - 1]!.round) problems.push(`${draft}: round ${p.round} after round ${picks[i - 1]!.round} at pick ${p.overall}`);
  });
  const firsts = picks.filter((p) => p.round === 1).length;
  if (firsts < 27 || firsts > 30) problems.push(`${draft}: ${firsts} first-round picks`);
  const names = new Set<string>();
  for (const p of picks) {
    if (names.has(p.name)) problems.push(`${draft}: ${p.name} listed twice`);
    names.add(p.name);
  }
  return problems;
}

/**
 * The committed file's columns: `parseNbaDraft` reads it as it read sportsdataverse's (season, round, overall_pick,
 * athlete_display_name). `athlete_display_name` is ESPN's spelling where the box scores spell him apart (the hand list
 * `fixtures/ingest/nba/drafts-espn-names.csv`, `applyEspnNames`), else Wikipedia's; `wikipedia_name` is always the page's.
 */
export const DRAFT_CSV_COLUMNS = ["season", "round", "overall_pick", "athlete_display_name", "team", "source_revid", "wikipedia_name"] as const;

export interface EspnNameRow {
  season: number;
  overall: number;
  wikipediaName: string;
  espnName: string;
}

/**
 * ESPN's spelling for the picks the box scores spell apart (Saša Vujačić → Sasha Vujacic, Enes Kanter → Enes Freedom),
 * so a real pick is matched to his games instead of counting as never played. Every row must name the pick the page
 * lists at that slot: a stale row throws, never renames another player.
 */
export function applyEspnNames<T extends WikiDraftPick>(picks: readonly T[], rows: readonly EspnNameRow[]): (T & { wikipediaName: string })[] {
  const out = picks.map((p) => ({ ...p, wikipediaName: p.name }));
  for (const r of rows) {
    const p = out.find((x) => x.draft === r.season && x.overall === r.overall);
    if (!p || p.wikipediaName !== r.wikipediaName) throw new Error(`drafts-espn-names: ${r.season} #${r.overall} is ${p ? p.wikipediaName : "no pick"}, not ${r.wikipediaName}`);
    p.name = r.espnName;
  }
  return out;
}
