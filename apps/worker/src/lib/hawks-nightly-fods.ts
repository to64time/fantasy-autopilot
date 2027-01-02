/**
 * The nightly FODS reads after the salary read (`hawks-cap`): the G-League page and FODS's free-agent pool with My
 * Offers, in one connection. Each used to log a failure and nothing more (audit Dec 27 2026, BUG-026): the pickups then
 * stopped 36 hours later with no word, and a sign-in page met here opened no hold. Now:
 *
 * - a sign-in stop goes through `noteFodsSignIn`, as the executors' sends do: the `fods-login-required` hold opens (or
 *   stays open) and Kyle gets one push when it opens;
 * - any other failure opens one non-blocking `fods-nightly-read-failed` exception a day, with one push, and the next
 *   night whose reads both work closes it.
 */
import { LoginRequiredError as FodsLoginRequiredError } from "@fa/connector-fods";
import { type Db, raiseException, resolveOpenExceptions } from "@fa/db";
import { pacificDay } from "@fa/core";
import { noteFodsSignIn } from "./fods-session";

export const FODS_NIGHTLY_READ_FAILED = "fods-nightly-read-failed";
const LEAGUE = "hawks";

/** The start of the day's exception text: the same day is one exception and one push, whatever the error says. */
export const nightlyReadFailedPrefix = (day: string) => `FODS's nightly read failed on ${day}`;

export interface NightlyFodsDeps<B extends { close: () => Promise<unknown> }> {
  now: Date;
  /** Opens the connection (the kept session and the hold read first); a throw counts as both reads failing. */
  open: () => B | Promise<B>;
  readGleague: (fods: B) => Promise<string>;
  readPool: (fods: B) => Promise<string>;
  notify: (title: string, body: string, about?: { kind: string; path: string }) => Promise<unknown>;
  warn?: (message: string, data: Record<string, unknown>) => void;
}

/** Both reads, and what Kyle is told when one stops. Never throws. Returns the note for the log. */
export async function nightlyFodsReads<B extends { close: () => Promise<unknown> }>(db: Db, deps: NightlyFodsDeps<B>): Promise<string> {
  const notes: string[] = [];
  const failed: Array<{ what: string; error: string }> = [];
  let signIn: unknown;
  const steps: Array<[string, (fods: B) => Promise<string>]> = [
    ["G-League page", deps.readGleague],
    ["free-agent pool", deps.readPool],
  ];
  let fods: B | undefined;
  try {
    fods = await deps.open();
  } catch (e) {
    if (e instanceof FodsLoginRequiredError) signIn = e;
    else for (const [what] of steps) failed.push({ what, error: (e as Error).message });
  }
  try {
    for (const [what, read] of steps) {
      if (!fods || signIn) break;
      try {
        notes.push(await read(fods));
      } catch (e) {
        // A sign-in page stops the connection: the next read would meet the same page.
        if (e instanceof FodsLoginRequiredError) signIn = e;
        else failed.push({ what, error: (e as Error).message });
      }
    }
  } finally {
    await fods?.close().catch(() => undefined);
  }
  if (signIn) {
    notes.push(`stopped at a FODS sign-in: ${(signIn as Error).message.slice(0, 120)}`);
    try {
      const n = await noteFodsSignIn(db, signIn, { waiting: "FODS's G-League page and free-agent pool (the pickups and G-League bids stand on them)", read: true });
      if (n?.created) await deps.notify(n.title, n.body, { kind: "fods-login-required", path: "/exceptions" });
    } catch (e) {
      deps.warn?.("nightly FODS reads: the sign-in stop was not noted", { error: (e as Error).message });
    }
  }
  if (failed.length) {
    const day = pacificDay(deps.now);
    const what = failed.map((f) => f.what).join(" and ");
    notes.push(...failed.map((f) => `${f.what} read failed: ${f.error.slice(0, 120)}`));
    try {
      const prefix = nightlyReadFailedPrefix(day);
      const raised = await raiseException(db, {
        leagueId: LEAGUE,
        kind: FODS_NIGHTLY_READ_FAILED,
        message: `${prefix} (not a sign-in): the ${what}. ${failed.map((f) => `${f.what}: ${f.error.slice(0, 200)}`).join("; ")}`,
        blocks: false,
        dedupeOn: prefix,
      });
      if (raised.created) {
        const pool = failed.some((f) => f.what === "free-agent pool");
        await deps.notify(
          `Hawks: FODS's ${what} did not read tonight`,
          `${failed.map((f) => `• ${f.what}: ${f.error.slice(0, 200)}`).join("\n")}\n${pool ? "Pickup offers stop once the last good pool read is 36 hours old. " : ""}The G-League plan keeps the last good page. The next night's read tries again; one that works closes this. Lineups are not affected.`,
          { kind: FODS_NIGHTLY_READ_FAILED, path: "/exceptions" },
        );
      }
    } catch (e) {
      deps.warn?.("nightly FODS reads: the failure was not noted", { error: (e as Error).message });
    }
  }
  if (!signIn && !failed.length) {
    const n = await resolveOpenExceptions(db, LEAGUE, FODS_NIGHTLY_READ_FAILED, "the nightly FODS reads worked again").catch(() => 0);
    if (n) notes.push(`closed ${n} failed nightly read exception(s)`);
  }
  return notes.join("; ");
}
