/**
 * Read part: FODS's NBA Pick Ledger (`/nba/pick-ledger`, new in December 2026 with pick protections and swaps; the
 * commissioner's post of Dec 20 2026). One server-rendered page: every pick the league holds (year, round, the original
 * team, the current owner, the status tags and the terms FODS generated for it), the active protections and swap stacks
 * as cards ("8 ENCUMBRANCES"), and an audit log of pick events. Read only: the page's one form is a GET filter.
 *
 * The parser reads the inventory table by its header ("Generated Terms / Freeze Reason"), each row's tags by FODS's own
 * words (✓ TRADEABLE, 🔒 STEPIEN, ⇄ SWAP STREAM, 🛡 PROTECTED, ❄ FROZEN, ACQUIRED) and the terms by the sentences the page
 * writes ("Swap: LAL receives least favorable of MEM/NYK.", "Protected (from POR to NOP): 2029 top-3 protected, then 2030
 * unprotected.", before Dec 22 2026 "Top-3 protected (from POR to NOP); if protected, carries over unprotected to 2030
 * 1st (POR).", "Cannot be #1 or top 5 ..."). A sentence it does not know is kept as text, never guessed at. Each page
 * checks itself against its own count of encumbrances (`pickLedgerProblem`).
 *
 * Verified on the real page the nightly read kept on Dec 24 2026 (fixtures/hawks/fods/pick-ledger-2026-12-24.html, its
 * rows cut) and on the structure of the one read in Kyle's Chrome on Dec 21 (pick-ledger-2026-12-21-rebuilt.html).
 */
import { type HTMLElement, parse } from "node-html-parser";
import { type FodsBrowser, isSignInPage, LoginRequiredError } from "./browser";
import { PICK_LEDGER_URL } from "./urls";

/**
 * The franchise codes FODS's terms use where the pick column uses another (the column and Fantrax write BRK, GS, NO, SA,
 * WSH; the terms the three-letter NBA codes).
 */
export const LEDGER_CODE_ALIASES: Readonly<Record<string, string>> = { BKN: "BRK", GSW: "GS", NOP: "NO", SAS: "SA", WAS: "WSH", PHO: "PHX", UTAH: "UTA", NY: "NYK" };
const code = (c: string) => LEDGER_CODE_ALIASES[c] ?? c;

export type LedgerTerm =
  /** "Unencumbered". */
  | { kind: "none" }
  /** The lottery's limits on the pick (CBA Pg. 10 (B)): never #1 (`noFirst`), never in the top `noTop`. */
  | { kind: "lottery-limit"; noFirst: boolean; noTop?: number; text: string }
  /** A swap: the owner `receiver` gets the `better` or `worse` of the two picks of this draft (original teams `picks`). */
  | { kind: "swap"; receiver: string; gets: "better" | "worse"; picks: [string, string]; text: string }
  /**
   * Protected: conveys from `from` to `to` unless it lands in the top `top`; then `else` (a later pick) conveys, or
   * nothing. FODS's words since Dec 22 2026 name only the later pick's year, so its round and team can be missing.
   */
  | { kind: "protected"; top: number; from: string; to: string; else?: { year: number; round?: 1 | 2; from?: string; unprotected: boolean }; text: string }
  /** A backup pick waiting on another pick's protection: frozen until it resolves. */
  | { kind: "conditional"; to?: string; text: string }
  /** A sentence the parser does not know: kept whole. */
  | { kind: "other"; text: string };

export interface LedgerPick {
  year: number;
  round: 1 | 2;
  /** The original team's code as the pick column writes it ("ATL", "NO"). */
  from: string;
  /** The current owner, as FODS names the franchise ("Atlanta Hawks"). */
  owner: string;
  /** FODS's ACQUIRED tag: the owner is not the original team. */
  acquired: boolean;
  tradeable: boolean;
  /** Held back by the Stepien rule (🔒 STEPIEN). */
  stepien: boolean;
  swap: boolean;
  protected: boolean;
  /** Frozen: cannot be traded until something resolves (a protection's backup, a trade awaiting approval). */
  frozen: boolean;
  /** Every status tag as the page prints it. */
  tags: string[];
  /** The terms column as the page prints it. */
  terms: string;
  parsed: LedgerTerm[];
}

export interface LedgerEvent {
  at: string;
  pick: string;
  event: string;
  teams: string;
  details: string;
}

export interface PickLedgerPage {
  picks: LedgerPick[];
  /** The page's own count of active protections and swap stacks ("8 ENCUMBRANCES"); undefined when not shown. */
  encumbrances?: number;
  events: LedgerEvent[];
}

const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const txt = (el: HTMLElement | null | undefined) => clean(el?.text);
const TRADEABLE = /^(?:✓\s*)?TRADEABLE$/i;
const has = (tags: readonly string[], word: RegExp) => tags.some((t) => word.test(t));

const SWAP = /Swap: ([A-Z]{2,4}) receives (most|least) favorable of ([A-Z]{2,4})\/([A-Z]{2,4})\.?/g;
const PROTECTED = /Top-(\d{1,2}) protected \(from ([A-Z]{2,4}) to ([A-Z]{2,4})\)(?:; if protected, (?:carries over (unprotected|protected) to (\d{4}) (1st|2nd) \(([A-Z]{2,4})\)|(?:it )?(?:stays|is kept|conveys nothing)[^.]*))?\.?/g;
/** The words since Dec 22 2026: the chain of years, each "2029 top-3 protected" or, to end it, "2030 unprotected". */
const PROTECTED_CHAIN = /Protected \(from ([A-Z]{2,4}) to ([A-Z]{2,4})\): \d{4} top-(\d{1,2}) protected((?:, then \d{4} (?:top-\d{1,2} protected|unprotected))*)\.?/g;
const LOTTERY = /Cannot be (#1)?(?: or )?(?:top (\d{1,2}))?(?: \([^)]*\))?/;
const CONDITIONAL = /^Frozen\/Conditional:/;

/** The terms FODS wrote for one pick, each sentence it knows read, the rest kept as text. */
export function parseLedgerTerms(raw: string): LedgerTerm[] {
  const text = clean(raw);
  if (!text) return [];
  if (/^Unencumbered\.?$/i.test(text)) return [{ kind: "none" }];
  const out: LedgerTerm[] = [];
  let rest = text;
  for (const m of text.matchAll(SWAP)) {
    out.push({ kind: "swap", receiver: code(m[1]!), gets: m[2] === "most" ? "better" : "worse", picks: [code(m[3]!), code(m[4]!)], text: m[0] });
    rest = rest.replace(m[0], " ");
  }
  for (const m of text.matchAll(PROTECTED)) {
    const backup = m[5] ? { year: Number(m[5]), round: (m[6] === "1st" ? 1 : 2) as 1 | 2, from: code(m[7]!), unprotected: m[4] === "unprotected" } : undefined;
    out.push({ kind: "protected", top: Number(m[1]), from: code(m[2]!), to: code(m[3]!), ...(backup ? { else: backup } : {}), text: m[0] });
    rest = rest.replace(m[0], " ");
  }
  for (const m of text.matchAll(PROTECTED_CHAIN)) {
    const next = /^, then (\d{4}) (top-\d{1,2} protected|unprotected)/.exec(m[4]!);
    out.push({ kind: "protected", top: Number(m[3]), from: code(m[1]!), to: code(m[2]!), ...(next ? { else: { year: Number(next[1]), unprotected: next[2] === "unprotected" } } : {}), text: m[0] });
    rest = rest.replace(m[0], " ");
  }
  if (CONDITIONAL.test(text)) {
    const to = /conveys (?:unprotected )?to ([A-Z]{2,4})/.exec(text);
    out.push({ kind: "conditional", ...(to ? { to: code(to[1]!) } : {}), text });
    rest = "";
  }
  const lot = LOTTERY.exec(rest);
  if (lot && (lot[1] || lot[2])) {
    out.push({ kind: "lottery-limit", noFirst: !!lot[1], ...(lot[2] ? { noTop: Number(lot[2]) } : {}), text: clean(lot[0]) });
    rest = rest.replace(lot[0], " ");
  }
  if (!out.length) return [{ kind: "other", text }];
  const left = clean(rest).replace(/^[.;,\s]+|[.;,\s]+$/g, "");
  if (left) out.push({ kind: "other", text: left });
  return out;
}

function inventoryOf(root: HTMLElement): HTMLElement | undefined {
  return root.querySelectorAll("table").find((t) => t.querySelectorAll("thead th").some((th) => /Generated Terms/i.test(txt(th))));
}

function auditOf(root: HTMLElement): HTMLElement | undefined {
  return root.querySelectorAll("table").find((t) => {
    const heads = t.querySelectorAll("thead th").map(txt);
    return heads.some((h) => /^Timestamp$/i.test(h)) && heads.some((h) => /^Event$/i.test(h));
  });
}

/** FODS's Pick Ledger page: every pick with its owner, tags and terms, the page's encumbrance count and its audit log. */
export function parsePickLedgerPage(html: string): PickLedgerPage {
  const root = parse(html);
  const table = inventoryOf(root);
  const picks: LedgerPick[] = [];
  if (table) {
    const heads = table.querySelectorAll("thead th").map(txt);
    const col = (re: RegExp) => heads.findIndex((h) => re.test(h));
    const at = { year: col(/^Year$/i), round: col(/^Round$/i), from: col(/^Originating$/i), owner: col(/^Current Owner$/i), status: col(/^Status/i), terms: col(/Generated Terms/i) };
    for (const tr of table.querySelectorAll("tbody tr")) {
      const tds = tr.querySelectorAll("td");
      const cell = (i: number) => (i >= 0 ? tds[i] : undefined);
      const year = txt(cell(at.year));
      const round = txt(cell(at.round));
      const from = txt(cell(at.from));
      const r = round === "1st" ? 1 : round === "2nd" ? 2 : undefined;
      if (!/^\d{4}$/.test(year) || !r || !/^[A-Z]{2,4}$/.test(from)) continue;
      const ownerCell = cell(at.owner);
      const ownerTags = ownerCell?.querySelectorAll(".tc-tag").map(txt) ?? [];
      const ownerName = txt(ownerCell?.querySelector("a")) || clean(ownerCell?.text.replace(/ACQUIRED/g, ""));
      const tags = [...(cell(at.status)?.querySelectorAll(".tc-tag").map(txt) ?? []), ...ownerTags].filter(Boolean);
      const terms = txt(cell(at.terms));
      picks.push({
        year: Number(year),
        round: r,
        from,
        owner: ownerName,
        acquired: has(ownerTags, /^ACQUIRED$/i),
        tradeable: tags.some((t) => TRADEABLE.test(t)),
        stepien: has(tags, /STEPIEN/i),
        swap: has(tags, /SWAP/i),
        protected: has(tags, /PROTECTED/i),
        frozen: has(tags, /FROZEN/i),
        tags,
        terms,
        parsed: parseLedgerTerms(terms),
      });
    }
  }
  const count = /(\d+)\s+ENCUMBRANCES?\b/i.exec(clean(root.text));
  const events: LedgerEvent[] = [];
  const audit = auditOf(root);
  if (audit) {
    for (const tr of audit.querySelectorAll("tbody tr")) {
      const [at, pick, event, teams, details] = tr.querySelectorAll("td").map(txt);
      if (at && event) events.push({ at, pick: pick ?? "", event, teams: teams ?? "", details: details ?? "" });
    }
  }
  return { picks, ...(count ? { encumbrances: Number(count[1]) } : {}), events };
}

/**
 * Why a ledger page cannot be trusted, or undefined: no inventory, a pick listed twice, or its protections and swap
 * pairs not adding up to the page's own count of encumbrances. A pick FODS tags 🛡 PROTECTED counts as a protection even
 * when its terms are in words the parser does not know: the ideas treat it as encumbered by the tag, and one reworded
 * sentence threw the whole page away for two days (Dec 22-24 2026). A backup frozen behind one is not a second.
 */
export function pickLedgerProblem(page: PickLedgerPage): string | undefined {
  if (!page.picks.length) return "the Pick Ledger page shows no picks (no inventory table read)";
  const seen = new Set<string>();
  for (const p of page.picks) {
    const k = `${p.year}|${p.round}|${p.from}`;
    if (seen.has(k)) return `the Pick Ledger lists ${p.year} ${p.round === 1 ? "1st" : "2nd"} (${p.from}) twice`;
    seen.add(k);
  }
  if (page.encumbrances !== undefined) {
    const swaps = new Set(page.picks.flatMap((p) => p.parsed.filter((t) => t.kind === "swap").map((t) => `${p.year}|${p.round}|${[...(t as { picks: string[] }).picks].sort().join("/")}`)));
    const protections = page.picks.filter((p) => p.parsed.some((t) => t.kind === "protected") || (p.protected && !p.parsed.some((t) => t.kind === "conditional"))).length;
    if (swaps.size + protections !== page.encumbrances) return `the Pick Ledger counts ${page.encumbrances} encumbrances, the rows read ${protections} protection${protections === 1 ? "" : "s"} and ${swaps.size} swap${swaps.size === 1 ? "" : "s"}`;
  }
  return undefined;
}

export interface PickLedgerRead {
  page?: PickLedgerPage;
  html: string;
  at: Date;
  /** Why the page was not used (`pickLedgerProblem`, or FODS's error status): the raw page is kept beside it. */
  error?: string;
}

/** Read FODS's Pick Ledger (one GET). A sign-in page is `LoginRequiredError`; a page that does not check out is kept raw. */
export async function readPickLedger(browser: FodsBrowser): Promise<PickLedgerRead> {
  const res = await browser.get(PICK_LEDGER_URL);
  if (isSignInPage(res)) throw new LoginRequiredError(res.finalUrl);
  if (res.status >= 400) return { html: res.html, at: res.fetchedAt, error: `FODS answered ${res.status} for the Pick Ledger` };
  const page = parsePickLedgerPage(res.html);
  const problem = pickLedgerProblem(page);
  return problem ? { html: res.html, at: res.fetchedAt, error: problem } : { page, html: res.html, at: res.fetchedAt };
}
