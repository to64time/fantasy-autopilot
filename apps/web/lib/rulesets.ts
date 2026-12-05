import hawksFile from "../../../leagues/hawks/ruleset.v1.json" with { type: "json" };
import { type Ruleset, loadRuleset } from "@fa/rules";
import { storedRuleset } from "@/lib/today";

let deployed: Ruleset | null | undefined;

/** The Hawks' ruleset as deployed with the site (leagues/hawks/ruleset.v1.json), once; none when it does not load. */
function deployedHawks(): Ruleset | undefined {
  if (deployed === undefined) {
    const r = loadRuleset(hawksFile);
    if (!r.ok) console.error(`the deployed Hawks ruleset does not load: ${r.issues.filter((i) => i.severity === "error").map((i) => `${i.code}: ${i.message}`).join("; ").slice(0, 500)}`);
    deployed = r.ok && r.ruleset ? r.ruleset : null;
  }
  return deployed ?? undefined;
}

/** The league and cap season a stored ruleset was written for, read without validating it (it may no longer load). */
function stamp(input: unknown): { leagueId?: unknown; season?: unknown } {
  if (!input || typeof input !== "object") return {};
  const o = input as { leagueId?: unknown; cap?: { season?: unknown } };
  return { leagueId: o.leagueId, season: o.cap && typeof o.cap === "object" ? o.cap.season : undefined };
}

/**
 * The rules a FODS read's cap checks run on (the Trades checker, the Cap tab, the Today page): the ruleset deployed with
 * the site when it is the same league and the same cap season as the one stored with the read, else the stored one.
 *
 * The read stores the ruleset it was made with, so a rule added to the ruleset used to reach the site only with the next
 * FODS read: on Sat Dec 5 2026 the trade rules merged at 1 PM (PR #197: the G-League cash minimum, the 48-hour note, the
 * mid-level as a trade exception, sign-and-trades, the DPE) were missing from every check until the 11:39 PM read
 * ($500 of G-League cash passed as a consideration). The same season's bands and fees are the same in both; a read from
 * another season keeps its own rules.
 */
export function capRuleset(stored: unknown, what: string): Ruleset | undefined {
  const s = stamp(stored);
  const current = deployedHawks();
  if (current && s.leagueId === current.leagueId && current.cap && s.season === current.cap.season) return current;
  return storedRuleset(stored, what);
}
