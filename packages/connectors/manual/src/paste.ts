/**
 * A Yahoo "My Team" page pasted as text. Yahoo renders each roster row with the slot, then the
 * player as "<Name> <Team> - <Pos>", then (sometimes) an injury tag. Copying the page as text keeps
 * that order, with the fields on one line or on consecutive lines depending on the browser.
 * We scan for "<Name> <Team> - <Pos>" and take the nearest preceding slot token.
 *
 * NOTE: tuned on the Yahoo markup as of Oct 2026; a real paste from Kyle should be added to the
 * fixtures the first time one is available (see docs/history/sessions-2026-10.md).
 */
import { normalizeTeam } from "@fa/players";

export interface PasteRow {
  slot: string;
  name: string;
  team?: string;
  position: string;
  status: string;
  bye: boolean;
}

const SLOTS = ["QB", "RB", "WR", "TE", "W/T", "W/R", "W/R/T", "Q/W/R/T", "FLEX", "K", "DEF", "BN", "IR", "IR+", "IL"];
const STATUSES = ["Q", "D", "O", "IR", "IR-R", "PUP-R", "PUP-P", "NFI-R", "NFI-A", "CEL", "SUSP", "NA", "COVID-19"];
const YAHOO_TEAMS: Record<string, string> = {
  Ari: "ARI", Atl: "ATL", Bal: "BAL", Buf: "BUF", Car: "CAR", Chi: "CHI", Cin: "CIN", Cle: "CLE", Dal: "DAL",
  Den: "DEN", Det: "DET", GB: "GB", Hou: "HOU", Ind: "IND", Jax: "JAX", KC: "KC", LV: "LV", LAC: "LAC", LAR: "LA",
  Mia: "MIA", Min: "MIN", NE: "NE", NO: "NO", NYG: "NYG", NYJ: "NYJ", Phi: "PHI", Pit: "PIT", SF: "SF", Sea: "SEA",
  TB: "TB", Ten: "TEN", Was: "WAS",
};
const TEAM_ALT = Object.keys(YAHOO_TEAMS).join("|");
const PLAYER_RE = new RegExp(`([A-Z][A-Za-z.'’/\\- ]+?)\\s+(${TEAM_ALT})\\s+-\\s+(QB|RB|WR|TE|K|DEF|D/ST|WR,TE|RB,WR|WR,RB|TE,WR)\\b`, "g");
const DEF_RE = /\b(Arizona|Atlanta|Baltimore|Buffalo|Carolina|Chicago|Cincinnati|Cleveland|Dallas|Denver|Detroit|Green Bay|Houston|Indianapolis|Jacksonville|Kansas City|Las Vegas|Los Angeles|Miami|Minnesota|New England|New Orleans|New York|Philadelphia|Pittsburgh|San Francisco|Seattle|Tampa Bay|Tennessee|Washington)\s+\((Ari|Atl|Bal|Buf|Car|Chi|Cin|Cle|Dal|Den|Det|GB|Hou|Ind|Jax|KC|LV|LAC|LAR|Mia|Min|NE|NO|NYG|NYJ|Phi|Pit|SF|Sea|TB|Ten|Was)\)\s+-\s+DEF\b/g;

export function parseYahooTeamPaste(text: string): PasteRow[] {
  // Flatten to one stream of tokens separated by single spaces, keeping line breaks as spaces.
  const flat = text.replace(/\r?\n|\t/g, " ").replace(/\s+/g, " ");
  const hits: Array<{ at: number; end: number; slot?: string; row: Omit<PasteRow, "slot" | "status" | "bye"> }> = [];
  for (const m of flat.matchAll(PLAYER_RE)) {
    const { name, slot } = peel(m[1]!);
    hits.push({ at: m.index!, end: m.index! + m[0].length, slot, row: { name, team: normalizeTeam(YAHOO_TEAMS[m[2]!]), position: m[3]!.split(",")[0]!.replace("D/ST", "DEF") } });
  }
  for (const m of flat.matchAll(DEF_RE)) {
    const team = normalizeTeam(YAHOO_TEAMS[m[2]!]);
    hits.push({ at: m.index!, end: m.index! + m[0].length, row: { name: m[1]!, team, position: "DEF" } });
  }
  hits.sort((a, b) => a.at - b.at);
  const out: PasteRow[] = [];
  let prevEnd = 0;
  for (const h of hits) {
    const before = flat.slice(prevEnd, h.at);
    const slot = h.slot ?? lastSlotToken(before) ?? "?";
    const after = flat.slice(h.end, h.end + 40);
    const st = after.match(/^\s*(Q|D|O|IR-R|IR|PUP-R|PUP-P|NFI-R|NFI-A|CEL|SUSP|NA)\b/);
    const bye = /^\s*(?:\S+\s+){0,3}Bye\b/.test(after);
    out.push({ slot, ...h.row, status: st?.[1] ?? "", bye });
    prevEnd = h.end;
  }
  return out;
}

const NOTE_WORDS = new Set(["Player", "Note", "No", "new", "player", "Notes", "New", "Notes:", "Video", "Playbook"]);

/**
 * The name match can start with the previous cell's text ("BN Khalil Shakir", "Player Note Josh Allen").
 * Peel leading slot, status and note tokens; a peeled slot token is the row's slot.
 */
function peel(captured: string): { name: string; slot?: string } {
  const words = captured.trim().split(" ");
  // Everything up to the last slot token belongs to earlier cells.
  let slot: string | undefined;
  for (let i = words.length - 3; i >= 0; i--) {
    if (SLOTS.includes(words[i]!)) {
      slot = words[i] === "IR+" ? "IR" : words[i];
      words.splice(0, i + 1);
      break;
    }
  }
  while (words.length > 2 && (STATUSES.includes(words[0]!) || NOTE_WORDS.has(words[0]!))) words.shift();
  // Without a slot token, a name is at most four words (first, last, suffix, nickname).
  if (slot === undefined && words.length > 4) words.splice(0, words.length - 4);
  return { name: words.join(" "), slot };
}

function lastSlotToken(s: string): string | undefined {
  const tokens = s.split(" ").filter(Boolean);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i]!;
    if (SLOTS.includes(t)) return t === "IR+" ? "IR" : t;
  }
  return undefined;
}
