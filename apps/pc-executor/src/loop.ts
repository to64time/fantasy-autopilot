/** Something only Kyle can fix (no DATABASE_URL, a league not seeded, a migration not run): the loop stops on it. */
export class SetupError extends Error {
  override name = "SetupError";
}

/**
 * `run --loop <s>` (and `read --loop`): a pass now, then one every `everySeconds` until stopped. A pass that throws (the
 * database or the network gone for a moment), the first one included, is logged and tried again on the next interval:
 * the game-day loop must not end on one bad pass. A SetupError ends the loop: trying again cannot fix it.
 */
export async function loopEvery(
  everySeconds: number,
  pass: () => Promise<void>,
  deps: { sleep?: (ms: number) => Promise<void>; log?: (line: string) => void } = {},
): Promise<never> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = deps.log ?? ((line: string) => console.error(line));
  for (let first = true; ; first = false) {
    if (!first) await sleep(everySeconds * 1000);
    try {
      await pass();
    } catch (e) {
      if (e instanceof SetupError) throw e;
      log(`${new Date().toISOString()} the pass failed, trying again in ${everySeconds} s: ${(e as Error).message}`);
    }
  }
}
