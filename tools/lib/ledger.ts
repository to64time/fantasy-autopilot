import { join } from "node:path";
/**
 * The multiplicity ledger's file (docs/backtest/ledger.json; packages/backtest/src/nba-h0.ts) for the NBA study tools
 * (audit BUG-186, Kyle Nov 24 2026): a study run for the record enters its line before its result is read; that is the
 * default, `--dry-run` the explicit exception; a final run on the holdout is entered by `openFinalHoldout`, never a dry
 * run.
 */
import { statSync, readFileSync, writeFileSync } from "node:fs";
import { HoldoutError, type LedgerLook, type MultiplicityLedger, NBA_HOLDOUT } from "@fa/backtest";

export const LEDGER_PATH = "docs/backtest/ledger.json";

export function readLedger(path = LEDGER_PATH): MultiplicityLedger {
  return JSON.parse(readFileSync(path, "utf8")) as MultiplicityLedger;
}

/** The ledger written back as the tools always wrote it (two-space JSON and a newline). */
export function saveLedger(path = LEDGER_PATH): (ledger: MultiplicityLedger) => void {
  return (ledger) => writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);
}

/** Today's Pacific date, as the ledger's lines are dated. */
export function pacificToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
}

/**
 * A run's line on a scored season, appended to `ledger`; a season the ledger does not list yet is added as a test season.
 * Never the holdout's: its one final run is entered by `openFinalHoldout`. Returns the ledger for the caller to save.
 */
export function addLook(ledger: MultiplicityLedger, season: number, look: LedgerLook): MultiplicityLedger {
  if (season === NBA_HOLDOUT.season || look.final) throw new HoldoutError(`a run on the ${NBA_HOLDOUT.season} holdout is entered by openFinalHoldout (--final-holdout), once per study`);
  const entry = ledger.seasons[String(season)] ?? (ledger.seasons[String(season)] = { role: "test", looks: [] });
  entry.looks.push(look);
  return ledger;
}

/**
 * The season box files a study will read, checked to be there and not empty BEFORE its ledger line is entered: a
 * final-holdout run is on record before it reads the holdout, so a missing file or a mistyped `--raw` used to spend
 * the one final run with no result (audit, Dec 1 2026). Only looks at the files' names and sizes, never their rows.
 */
export function requireBoxFiles(rawDir: string, seasons: readonly number[]): void {
  const missing = [...new Set(seasons)].sort().map((s) => `player_box_${s}.csv`).filter((f) => {
    try {
      return statSync(join(rawDir, f)).size === 0;
    } catch {
      return true;
    }
  });
  if (missing.length) {
    console.error(`Nothing run and nothing entered in the ledger: missing or empty in ${rawDir}: ${missing.join(", ")}`);
    process.exit(1);
  }
}
