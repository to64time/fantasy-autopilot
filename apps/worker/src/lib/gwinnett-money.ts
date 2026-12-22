/**
 * Gwinnett's money ceiling for the jobs (audit H-14): the league's tax line and what Kyle allows over it, read from
 * the one file that holds them with their sources (`@fa/rules` `gwinnettMoney`, `leagues/baseball/offseason-2027.json`).
 * The loaders of the files that still carry a copy (offseason-moves, deadline-2027, lineups, rivals, report) take the
 * two numbers from here, so a change to the ceiling reaches every job at once; the copies stay for the command-line
 * tools and are held equal by `packages/rules/test/baseball-money.test.ts`.
 */
import { readFileSync } from "node:fs";
import { GWINNETT_MONEY_SOURCE, type GwinnettMoney, gwinnettMoney } from "@fa/rules";
import { repoFile } from "./env";

type Read = (path: string) => string;
const readRepo: Read = (path) => readFileSync(repoFile(path), "utf8");

/** The line, the allowance and the ceiling for a season. Throws when the file or either number is missing: never a default. */
export function gwinnettMoneyInForce(season: number, read: Read = readRepo): GwinnettMoney {
  return gwinnettMoney(JSON.parse(read(GWINNETT_MONEY_SOURCE)), season);
}

/**
 * The same for a job that only reports (the rival tracker, the Sunday report): when the file cannot be read it says so
 * and the job goes on with its own file's copy, which the test holds equal to the source.
 */
export function gwinnettMoneyOrCopy(season: number, read: Read = readRepo, warn: (m: string, d?: Record<string, unknown>) => void = () => undefined): GwinnettMoney | undefined {
  try {
    return gwinnettMoneyInForce(season, read);
  } catch (e) {
    warn(`${GWINNETT_MONEY_SOURCE} not read: the file's own copy of the tax line and allowance is used`, { error: (e as Error).message });
    return undefined;
  }
}
