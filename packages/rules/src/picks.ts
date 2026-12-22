import type { Cap } from "./schema";
import type { CapFinding, DraftPick } from "./cap";

/**
 * Protected picks and pick swaps (the commissioner's post of Dec 20 2026, `leagues/hawks/sources/slack-2026-12-20-picks.txt`;
 * the CBA, Pg. 5 and Pg. 10 (C)): the terms a trade may put on a draft pick, their names, what each can convey and the
 * checks a term must pass on its own. `checkTradeSalary` (cap.ts) adds the checks that need both teams' picks: who
 * owns what, the horizon, the apron #2 freeze and the Stepien rule on every way a protection can resolve.
 *
 * What is built: a protected pick (top-N, its backup: nothing, a later pick that is unprotected or protected again with
 * its own backup, or other picks such as 2nds), and a swap of two picks of one draft and round. Not built: a protected
 * swap ("If anyone is brave enough to try this, godspeed") and a swap on a swap (the ledger shows them; the ideas never
 * make one).
 */

/** What a protected pick turns into when it lands inside its protection. */
export type PickBackup =
  /** The pick stays with its team and nothing conveys. */
  | { kind: "nothing" }
  /** A later pick conveys: unprotected (no `top`), or protected again with its own backup. */
  | { kind: "pick"; pick: DraftPick; top?: number; else?: PickBackup }
  /** Other picks convey, unprotected (2nd-round picks or other 1st-round capital). */
  | { kind: "picks"; picks: DraftPick[] };

/** A pick sent top-`top` protected: it conveys unless it lands in picks 1 to `top`, then the backup conveys. */
export interface ProtectedPick {
  kind: "protected";
  pick: DraftPick;
  top: number;
  else: PickBackup;
}

/**
 * A swap the sending team gives: the receiving team ends with the better of the two picks and the sender with the
 * worse. `pick` is the sender's pick, `with` the receiver's own pick of the same draft and round. No pick changes hands
 * unless the receiver's pick is the worse one.
 */
export interface PickSwap {
  kind: "swap";
  pick: DraftPick;
  with: DraftPick;
}

export type PickTerm = ProtectedPick | PickSwap;

const round = (r: 1 | 2) => (r === 1 ? "1st" : "2nd");
const label = (p: DraftPick) => `${p.year} ${round(p.round)} (${p.from})`;
const key = (p: DraftPick) => `${p.year}|${p.round}|${p.from}`;

function backupLabel(b: PickBackup): string {
  if (b.kind === "nothing") return "nothing";
  if (b.kind === "picks") return b.picks.map(label).join(" + ");
  return b.top === undefined || !b.else ? label(b.pick) : `${label(b.pick)} top-${b.top} protected, else ${backupLabel(b.else)}`;
}

/**
 * A term's name, the one every page, pitch and plan uses: "2028 1st (PHI) top-5 protected, else 2029 1st (PHI)",
 * "... else nothing", "2028 1st swap (better of PHI and ATL)" (the sender's pick first, the receiver's own second; the
 * receiver gets the better). `parsePickTermLabel` reads it back.
 */
export function pickTermLabel(t: PickTerm): string {
  if (t.kind === "swap") return `${t.pick.year} ${round(t.pick.round)} swap (better of ${t.pick.from} and ${t.with.from})`;
  return `${label(t.pick)} top-${t.top} protected, else ${backupLabel(t.else)}`;
}

const PICK = /^(\d{4}) (1st|2nd) \(([A-Z]{2,4})\)/;

function readPick(s: string): { pick: DraftPick; rest: string } | undefined {
  const m = PICK.exec(s);
  if (!m) return undefined;
  return { pick: { year: Number(m[1]), round: m[2] === "1st" ? 1 : 2, from: m[3]! }, rest: s.slice(m[0].length) };
}

function readBackup(s: string): PickBackup | undefined {
  if (s === "nothing") return { kind: "nothing" };
  const first = readPick(s);
  if (!first) return undefined;
  const prot = /^ top-(\d{1,2}) protected, else (.+)$/.exec(first.rest);
  if (prot) {
    const inner = readBackup(prot[2]!);
    return inner ? { kind: "pick", pick: first.pick, top: Number(prot[1]), else: inner } : undefined;
  }
  if (first.rest === "") return first.pick.round === 1 ? { kind: "pick", pick: first.pick } : { kind: "picks", picks: [first.pick] };
  // "2028 2nd (PHI) + 2029 2nd (PHI)": other picks, unprotected.
  const picks: DraftPick[] = [first.pick];
  let rest = first.rest;
  while (rest.startsWith(" + ")) {
    const next = readPick(rest.slice(3));
    if (!next) return undefined;
    picks.push(next.pick);
    rest = next.rest;
  }
  return rest === "" ? { kind: "picks", picks } : undefined;
}

/** The term a name stands for (`pickTermLabel`'s words), or undefined when the name is a plain pick or not a term. */
export function parsePickTermLabel(name: string): PickTerm | undefined {
  const s = name.trim();
  const swap = /^(\d{4}) (1st|2nd) swap \(better of ([A-Z]{2,4}) and ([A-Z]{2,4})\)$/.exec(s);
  if (swap) {
    const year = Number(swap[1]);
    const r: 1 | 2 = swap[2] === "1st" ? 1 : 2;
    return { kind: "swap", pick: { year, round: r, from: swap[3]! }, with: { year, round: r, from: swap[4]! } };
  }
  const base = readPick(s);
  if (!base) return undefined;
  const prot = /^ top-(\d{1,2}) protected, else (.+)$/.exec(base.rest);
  if (!prot) return undefined;
  const backup = readBackup(prot[2]!);
  return backup ? { kind: "protected", pick: base.pick, top: Number(prot[1]), else: backup } : undefined;
}

/**
 * Every pick the sender might part with under the term: a protected pick's own pick and each pick of its chain (one of
 * them conveys), a swap's own pick (it conveys if it is the better). The ownership, horizon and freeze checks read these.
 */
export function pickTermPicks(t: PickTerm): DraftPick[] {
  if (t.kind === "swap") return [t.pick];
  const out: DraftPick[] = [t.pick];
  let b: PickBackup | undefined = t.else;
  while (b) {
    if (b.kind === "nothing") break;
    if (b.kind === "picks") {
      out.push(...b.picks);
      break;
    }
    out.push(b.pick);
    b = b.top === undefined ? undefined : b.else;
  }
  return out;
}

/**
 * The ways a protected pick can resolve, each as the picks that convey: the pick itself, else each level of the chain in
 * turn, ending in its last backup (nothing conveys: an empty list). A swap moves no pick for the Stepien rule (each team
 * still has a 1st that draft), so it has one way: nothing.
 */
export function pickTermOutcomes(t: PickTerm): DraftPick[][] {
  if (t.kind === "swap") return [[]];
  const out: DraftPick[][] = [[t.pick]];
  let b: PickBackup | undefined = t.else;
  while (b) {
    if (b.kind === "nothing") {
      out.push([]);
      break;
    }
    if (b.kind === "picks") {
      out.push([...b.picks]);
      break;
    }
    out.push([b.pick]);
    if (b.top === undefined) break;
    if (!b.else) break;
    b = b.else;
  }
  return out;
}

/** The pick a term is built on, the one a team must not also send plain or put a second term on. */
export const pickTermBase = (t: PickTerm): DraftPick => t.pick;
export const pickTermKey = (t: PickTerm) => (t.kind === "swap" ? `swap:${key(t.pick)}/${t.with.from}` : `protected:${key(t.pick)}`);

const citeOf = (c: { source: { locator?: string } } | undefined) => c?.source.locator ?? "";

/**
 * The checks a term passes on its own, the cap's rules read (`cap.picks.protections`, `cap.picks.swaps`): a protection
 * is on a 1st, never top 12 to top 15 (Pg. 10 (C)), every level has a backup and the chain ends, each protected level a
 * later draft than the one before; a swap pairs two different picks of one draft and round. Ownership, the horizon and
 * the Stepien rule are `checkTradeSalary`'s, which sees both teams' picks.
 */
export function checkPickTerm(cap: Cap, t: PickTerm, team?: string): CapFinding[] {
  const out: CapFinding[] = [];
  const name = pickTermLabel(t);
  const at = team ? { team } : {};
  if (t.kind === "swap") {
    const sw = cap.picks.swaps;
    if (!sw) out.push({ level: "unknown", ...at, text: `${name}: this ruleset does not say whether pick swaps may be traded` });
    else if (!sw.allowed) out.push({ level: "illegal", ...at, text: `${name}: pick swaps may not be traded in this league`, cite: citeOf(sw) });
    if (t.pick.year !== t.with.year || t.pick.round !== t.with.round) out.push({ level: "illegal", ...at, text: `${name}: a swap pairs two picks of the same draft and round (${label(t.pick)} and ${label(t.with)})`, ...(sw ? { cite: citeOf(sw) } : {}) });
    if (key(t.pick) === key(t.with)) out.push({ level: "illegal", ...at, text: `${name}: a swap needs two different picks` });
    return out;
  }
  const rule = cap.picks.protections;
  if (!rule) {
    out.push({ level: "unknown", ...at, text: `${name}: this ruleset does not say how picks may be protected` });
    return out;
  }
  const cite = citeOf(rule);
  const level = (pick: DraftPick, top: number) => {
    if (!Number.isInteger(top) || top < 1 || top > 29) out.push({ level: "illegal", ...at, text: `${name}: top-${top} is no protection a 1st can have (1 to 29)` });
    else if (top >= rule.bannedTop.from && top <= rule.bannedTop.to) out.push({ level: "illegal", ...at, text: `${name}: no top-${rule.bannedTop.from} through top-${rule.bannedTop.to} protection may be attached to a traded pick`, cite });
    else if (top > rule.bannedTop.to) out.push({ level: "unknown", ...at, text: `${name}: a top-${top} protection is not written either way (only top ${rule.bannedTop.from} to ${rule.bannedTop.to} is barred; provision pick-protection-open-points)`, cite });
    if (pick.round !== 1) out.push({ level: "unknown", ...at, text: `${name}: the league's rules speak of protecting 1st-round picks; a protected 2nd is not written (provision pick-protection-open-points)`, cite });
  };
  level(t.pick, t.top);
  const seen = new Set([key(t.pick)]);
  let lastYear = t.pick.year;
  let b: PickBackup | undefined = t.else;
  let depth = 0;
  while (b) {
    if (++depth > 10) {
      out.push({ level: "illegal", ...at, text: `${name}: the chain does not end`, cite: citeOf(rule.backup) });
      break;
    }
    if (b.kind === "nothing") break;
    const picks = b.kind === "picks" ? b.picks : [b.pick];
    if (b.kind === "picks" && !b.picks.length) out.push({ level: "illegal", ...at, text: `${name}: a backup of other picks names none`, cite: citeOf(rule.backup) });
    for (const p of picks) {
      if (seen.has(key(p))) out.push({ level: "illegal", ...at, text: `${name}: ${label(p)} is named twice in the chain`, cite: citeOf(rule.backup) });
      seen.add(key(p));
    }
    if (b.kind === "picks") break;
    if (b.top === undefined) {
      if (b.else) out.push({ level: "illegal", ...at, text: `${name}: ${label(b.pick)} has a backup but no protection` });
      break;
    }
    // "another protection to another year": a protected level is a later draft, so the chain ends.
    if (b.pick.year <= lastYear) out.push({ level: "illegal", ...at, text: `${name}: the protected backup ${label(b.pick)} must be a later draft than ${lastYear}, so the chain ends`, cite: citeOf(rule.backup) });
    level(b.pick, b.top);
    if (!b.else) {
      out.push({ level: "illegal", ...at, text: `${name}: ${label(b.pick)} is protected again with no backup: every protection needs one and the chain must end`, cite: citeOf(rule.backup) });
      break;
    }
    lastYear = b.pick.year;
    b = b.else;
  }
  return out;
}
