import { pacificStamp } from "@fa/core";

/** The time on each console line, as Kyle reads it on his PC: Pacific (audit B-39). */
const stamp = () => pacificStamp(new Date(), { seconds: true });

/** Something only Kyle can fix (no DATABASE_URL, a league not seeded, a migration not run): the loop stops on it. */
export class SetupError extends Error {
  override name = "SetupError";
}

/**
 * Between passes: wake early for a new Approve (Kyle, Oct 23 2026: "when I push approve it makes all the changes for
 * me"). `check` asks the ledger every `everySeconds`; a check that throws (the database gone for a moment) is skipped
 * quietly and the loop still runs at its own interval.
 */
export interface Wake {
  everySeconds: number;
  check: () => Promise<boolean>;
}

/**
 * `run --loop <s>` (and `read --loop`): a pass now, then one every `everySeconds` until stopped, or sooner when `wake`
 * sees an approved move. A pass that throws (the database or the network gone for a moment), the first one included,
 * is logged and tried again on the next interval: the game-day loop must not end on one bad pass. A SetupError ends
 * the loop: trying again cannot fix it.
 */
export async function loopEvery(
  everySeconds: number,
  pass: () => Promise<void>,
  deps: { sleep?: (ms: number) => Promise<void>; log?: (line: string) => void; wake?: Wake } = {},
): Promise<never> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = deps.log ?? ((line: string) => console.error(line));
  for (let first = true; ; first = false) {
    if (!first) await waitForNext(everySeconds * 1000, sleep, log, deps.wake);
    try {
      await pass();
    } catch (e) {
      if (e instanceof SetupError) throw e;
      log(`${stamp()} the pass failed, trying again in ${everySeconds} s: ${(e as Error).message}`);
    }
  }
}

async function waitForNext(totalMs: number, sleep: (ms: number) => Promise<void>, log: (line: string) => void, wake?: Wake): Promise<void> {
  const step = wake ? Math.min(wake.everySeconds * 1000, totalMs) : totalMs;
  for (let waited = 0; waited < totalMs; ) {
    const ms = Math.min(step, totalMs - waited);
    await sleep(ms);
    waited += ms;
    if (!wake || waited >= totalMs) continue;
    try {
      if (await wake.check()) {
        log(`${stamp()} a move was just approved: running a pass now`);
        return;
      }
    } catch {
      // The interval pass still comes; a failed check is not worth a line every few seconds.
    }
  }
}
