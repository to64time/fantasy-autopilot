/**
 * Kyle's roster for the Hawks session tools (`pnpm hawks:trade`, `pnpm hawks:today`; audit BUG-034 of Dec 27 2026: both
 * defaulted to the Oct 21 2026 capture and never said its date). A capture given with `--roster` is read and its date
 * printed; without one, the newest plan read the worker stored (`fantrax-roster`, read "plan") when DATABASE_URL is set,
 * reads only; otherwise the tool stops and says what to pass. Never the old fixture by default.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type FantraxRoster, parseRosterInfo } from "@fa/connector-fantrax";
import { openPostgres } from "@fa/db";
import { newestPlanRoster } from "../../apps/worker/src/lib/hawks";

export interface ToolRoster {
  roster: FantraxRoster;
  /** Where it came from and when, for the printout. */
  label: string;
}

const pt = (d: Date) => `${new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d)} PT`;

/** A saved getTeamRosterInfo capture (`{ responses: [{ data }] }` or the bare response), with its file's date. */
export function rosterFromCapture(root: string, path: string): ToolRoster {
  const full = join(root, path);
  const captured = JSON.parse(readFileSync(full, "utf8")) as { responses?: Array<{ data: unknown }> };
  const roster = parseRosterInfo(captured.responses ? captured.responses[0]!.data : captured);
  return { roster, label: `${path} (file saved ${pt(statSync(full).mtime)}; Fantrax period ${roster.period})` };
}

/** What to say when there is neither a capture nor a database to read. */
export const NO_ROSTER = "No roster: pass --roster <a getTeamRosterInfo capture of Kyle's team> (the Oct 21 2026 fixture is no longer the default), or set DATABASE_URL to use the newest plan read the worker stored.";

/** `--roster` when given, else the newest stored plan read, else a stop that says what to pass. */
export async function hawksToolRoster(root: string, rosterPath: string | undefined, databaseUrl: string | undefined = process.env.DATABASE_URL): Promise<ToolRoster> {
  if (rosterPath) return rosterFromCapture(root, rosterPath);
  if (!databaseUrl) throw new Error(NO_ROSTER);
  const { db, close } = openPostgres(databaseUrl);
  try {
    const got = await newestPlanRoster(db);
    if (!got) throw new Error(`No Fantrax plan read of the Hawks is stored. ${NO_ROSTER}`);
    return { roster: got.roster, label: `the newest stored plan read (${pt(got.readAt)}; Fantrax period ${got.roster.period})` };
  } finally {
    await close();
  }
}
