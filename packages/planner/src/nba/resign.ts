/**
 * Re-sign or walk (Kyle's build C, Dec 3 2026; docs/TRADE-BRAINSTORM.md → Re-sign or walk). A player's dynasty values
 * run the whole window whatever his contract, so a player whose deal ends inside it used to count in every later
 * season as if he re-signed for nothing (Kuzma, Poole). On MY side of a grade, a season past his deal now counts only
 * if he re-signs:
 * - my players follow the contracts board's call: keeper, extend, develop re-sign; sell by the deadline, let expire,
 *   sell high walk; with no call (not on the board yet) he re-signs, as he counted before;
 * - a player I would get walks unless Kyle switches him (Kyle, multiple choice: "Walk");
 * - a re-sign costs, each season past the deal, an agent's quote for that season when one is on record (front-office
 *   .json `quotes`, recorded by a chat when Kyle reports it: "Tell a chat"), else the league's going rate on his value
 *   that season (Kyle: "League rate"): the books and the "after salary" number carry it.
 * Their side counts every player as before: what the other team would do with a player is theirs to decide. A two-way
 * or G-League contract (off the cap) and a contract not known are left as they were: never guessed.
 */
import type { BoardCall, GoingRate } from "./contracts";
import { rateWorth, seasonEnd, seasonText } from "./contracts";
import type { DynastyAsset } from "./trade";

export type ResignChoice = "re-sign" | "walk";

/** An agent's quote for a player (front-office.json `quotes`): the seasons it covers and their salaries. */
export interface ResignQuote {
  /** The player's name as FODS and Fantrax show it. */
  name: string;
  /** An extension or a new deal after his current one: the seasons past it, with their salaries. */
  kind: "extension";
  years: Array<{ season: string; salary: number }>;
  /** When the agent gave it (YYYY-MM-DD) and who. */
  date: string;
  from: string;
  /** His words as Kyle reported them. */
  wording?: string;
}

/** A player's later seasons as my side counts them. */
export interface ResignView {
  /** His values with the choice applied (a walk is 0 past his deal). */
  values: number[];
  /** What a re-sign costs in each season of the window: 0 within his deal and when he walks. */
  salary: number[];
  /** The window's indexes past his deal (empty when it runs through the window or is not known). */
  after: number[];
  /** A re-sign's seasons by how each is priced: an agent's quote, the league's going rate, nothing (no rate known). */
  priced?: { quote: number; rate: number; none: number };
}

/** The board's call as a re-sign choice; undefined when the call says nothing about it (a two-way, an unknown). */
export function boardChoice(call: BoardCall | undefined): ResignChoice | undefined {
  if (call === "keeper" || call === "extend" || call === "develop") return "re-sign";
  if (call === "sell-by-deadline" || call === "let-expire" || call === "sell-high") return "walk";
  return undefined;
}

/**
 * A player's values over the window (`seasons`: end years, index 0 = this season) with re-sign or walk applied past
 * his deal (`through`, "2026-27"). Undefined `through`: his contract is not known, or off the cap: his values as before.
 */
export function resignView(values: readonly number[], o: { seasons: readonly number[]; through?: string; choice: ResignChoice; rate?: GoingRate; quote?: ResignQuote }): ResignView {
  const end = o.through ? seasonEnd(o.through) : undefined;
  const after = end === undefined || !Number.isFinite(end) ? [] : o.seasons.map((s, i) => (s > end ? i : -1)).filter((i) => i >= 0);
  const out = o.seasons.map((_, i) => values[i] ?? 0);
  const salary = o.seasons.map(() => 0);
  if (!after.length) return { values: out, salary, after };
  if (o.choice === "walk") {
    for (const i of after) out[i] = 0;
    return { values: out, salary, after };
  }
  const priced = { quote: 0, rate: 0, none: 0 };
  for (const i of after) {
    const q = o.quote?.years.find((y) => y.season === seasonText(o.seasons[i]!));
    if (q) {
      salary[i] = q.salary;
      priced.quote++;
    } else if (o.rate) {
      salary[i] = Math.round(rateWorth(o.rate, out[i]!));
      priced.rate++;
    } else priced.none++;
  }
  // A season neither a quote nor a rate prices still counts (re-signed) at no salary: `priced.none` says so.
  return { values: out, salary, after, priced };
}

/** What decided a player's choice: Kyle's switch, the board's call, the incoming default, or no call (re-signs). */
export type ResignSource = "switch" | "board" | "incoming" | "no-call";

export interface ResignEntry {
  id: string;
  name: string;
  /** The deal's last season. */
  through: string;
  choice: ResignChoice;
  source: ResignSource;
  call?: BoardCall;
  quote?: ResignQuote;
  view: ResignView;
}

/** What is known of a player for the choice: his deal's last season (undefined: not known or off the cap), the board's call, a quote, Kyle's switch. */
export interface ResignFacts {
  through?: string;
  call?: BoardCall;
  quote?: ResignQuote;
  switched?: ResignChoice;
}

/**
 * A team's assets as my side counts them: each player whose deal ends inside the window gets `mine` (his values with
 * the choice applied) and an entry saying why. `side`: "mine" follows the board's call (no call: re-sign), "theirs" (a
 * player I would get) walks; Kyle's switch beats both. Picks and players whose deal runs through the window are as
 * they were.
 */
export function planResign<T extends DynastyAsset>(assets: readonly T[], o: { side: "mine" | "theirs"; seasons: readonly number[]; rate?: GoingRate; facts: (a: T) => ResignFacts | undefined }): { assets: T[]; entries: ResignEntry[] } {
  const entries: ResignEntry[] = [];
  const out = assets.map((a) => {
    if (a.kind !== "player") return a;
    const f = o.facts(a);
    if (!f?.through) return a;
    const fromBoard = o.side === "mine" ? boardChoice(f.call) : undefined;
    const choice: ResignChoice = f.switched ?? (o.side === "theirs" ? "walk" : (fromBoard ?? "re-sign"));
    const source: ResignSource = f.switched ? "switch" : o.side === "theirs" ? "incoming" : fromBoard ? "board" : "no-call";
    const view = resignView(a.values, { seasons: o.seasons, through: f.through, choice, ...(o.rate ? { rate: o.rate } : {}), ...(f.quote ? { quote: f.quote } : {}) });
    if (!view.after.length) return a;
    entries.push({ id: a.id, name: a.name, through: f.through, choice, source, ...(f.call ? { call: f.call } : {}), ...(f.quote ? { quote: f.quote } : {}), view });
    return { ...a, mine: view.values };
  });
  return { assets: out, entries };
}

/** The asset's values as my side counts them (`planResign`): `mine` when set, else its values. */
export const myValues = (a: Pick<DynastyAsset, "values" | "mine">): readonly number[] => a.mine ?? a.values;

/**
 * front-office.json `quotes`, checked (a chat writes them when Kyle reports an agent's numbers): each with a name, the
 * kind ("extension"), at least one season ("2027-28") with a positive salary in dollars, the day (YYYY-MM-DD) and who
 * quoted it. A bad entry throws, naming it: a quote is never half-read.
 */
export function parseResignQuotes(raw: unknown): ResignQuote[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error("front-office.json quotes: expected a list");
  return raw.map((q: unknown, i) => {
    const o = (q ?? {}) as Record<string, unknown>;
    const bad = (why: string) => new Error(`front-office.json quotes[${i}]${typeof o.name === "string" ? ` (${o.name})` : ""}: ${why}`);
    if (typeof o.name !== "string" || !o.name.trim()) throw bad("a name is required");
    if (o.kind !== "extension") throw bad('kind must be "extension"');
    if (!Array.isArray(o.years) || !o.years.length) throw bad("at least one season is required");
    const years = (o.years as unknown[]).map((y) => {
      const r = (y ?? {}) as Record<string, unknown>;
      if (typeof r.season !== "string" || !/^\d{4}-\d{2}$/.test(r.season) || Number(r.season.slice(5)) !== (Number(r.season.slice(0, 4)) + 1) % 100) throw bad(`a season like "2027-28" is required, not ${JSON.stringify(r.season)}`);
      if (typeof r.salary !== "number" || !Number.isFinite(r.salary) || r.salary <= 0) throw bad(`${r.season}: the salary must be a positive number of dollars`);
      return { season: r.season, salary: r.salary };
    });
    if (typeof o.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(o.date)) throw bad("the day it was quoted (YYYY-MM-DD) is required");
    if (typeof o.from !== "string" || !o.from.trim()) throw bad("who quoted it is required");
    return { name: o.name, kind: "extension" as const, years, date: o.date, from: o.from, ...(typeof o.wording === "string" && o.wording ? { wording: o.wording } : {}) };
  });
}
