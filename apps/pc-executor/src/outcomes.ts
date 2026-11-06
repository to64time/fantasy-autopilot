/**
 * After each pass's moves on the PC: what the cloud browser says too (`outcomePushes`: "Saved on Yahoo", a save that
 * could not be confirmed, a move not made), pushed to ntfy and, with SLACK_BOT_TOKEN + SLACK_CHANNEL set here as on
 * Trigger.dev, a Slack DM (Kyle, Oct 29 2026: no push means it was not saved). From this PC's own address, so ntfy.sh's
 * per-IP quota is not the one Trigger.dev's servers share. Without NTFY_TOPIC it says so once and carries on; a push
 * that fails is logged and never stops the loop.
 */
import { type ExecuteReport, moveSummaries, outcomePushes } from "@fa/connector-yahoo";
import { type Db, deliverNotice } from "@fa/db";
import { type PushChannels, type PushMessage, type PushOutcome, sendPush, storedMessage } from "@fa/notify";

export interface OutcomeDeps {
  env: Readonly<Record<string, string | undefined>>;
  /** The league the moves are in: each push is recorded in its inbox first (docs/NOTIFICATIONS-APP.md). */
  leagueId: string;
  /** The clock (tests): the quiet hours are read from it. */
  now?: () => Date;
  send?: (channels: PushChannels, m: PushMessage) => Promise<unknown>;
  error: (line: string) => void;
}

export function outcomeNotifier(db: Db, deps: OutcomeDeps): (report: ExecuteReport) => Promise<void> {
  const told = new Set<string>();
  let warned = false;
  return async (report) => {
    const fresh = report.results.filter((r) => !told.has(r.actionId) && r.outcome !== "held");
    if (!fresh.length) return;
    for (const r of fresh) told.add(r.actionId);
    const messages = outcomePushes(fresh, await moveSummaries(db, fresh.map((r) => r.actionId)), "PC");
    if (!messages.length) return;
    const topic = deps.env.NTFY_TOPIC;
    if (!topic) {
      if (!warned) deps.error("NTFY_TOPIC is not set on this PC: no saved / not-saved pushes (docs/SETUP.md §8). The site's Activity page shows every move.");
      warned = true;
      return;
    }
    const token = deps.env.SLACK_BOT_TOKEN;
    const channel = deps.env.SLACK_CHANNEL;
    const channels: PushChannels = { ntfyServer: deps.env.NTFY_SERVER ?? "https://ntfy.sh", ...(token && channel ? { slack: { token, channel } } : {}) };
    for (const m of messages) {
      const message: PushMessage = { ntfy: { topic, title: m.title, body: m.body, priority: m.priority, tags: ["football"] } };
      try {
        // Through the inbox like the cloud's pushes: rung, held for the quiet hours, or left in the inbox by the switch.
        await deliverNotice(
          db,
          { leagueId: deps.leagueId, group: "outcome", kind: "yahoo-outcome", title: m.title, body: m.body, path: `/l/${deps.leagueId}/activity` },
          storedMessage(message),
          async () => ((await (deps.send ?? sendPush)(channels, message)) as PushOutcome | undefined) ?? { delivered: [], failed: [] },
          { warn: (line, data) => deps.error(`${line}: ${JSON.stringify(data)}`), ...(deps.now ? { now: deps.now() } : {}) },
        );
      } catch (e) {
        deps.error(`push failed (${m.title}): ${(e as Error).message}`);
      }
    }
  };
}

/**
 * One `run` pass with its outcome pushes, however it ends. `pass` gets a report the moves fill as they run, and the
 * notifier to call once its moves are done (runPass's `onMovesDone`, before the roster re-read). runPass calls that only
 * when the moves end normally: a move saved and then a sign-in page, a lost lease, the deadline or a save that never left
 * on the next one throws past it. So the report is told here too, at the end, whatever happened, as the cloud browser
 * does; the notifier tells each move once, so a move already told is not pushed twice (audit BUG-013: no push means not
 * saved). A failing push never hides the pass's own result or error.
 */
export async function passWithPushes<T>(
  notify: (report: ExecuteReport) => Promise<void>,
  pass: (report: ExecuteReport, onMovesDone: (report: ExecuteReport) => Promise<void>) => Promise<T>,
  error: (line: string) => void,
): Promise<T> {
  const report: ExecuteReport = { considered: 0, results: [] };
  try {
    return await pass(report, notify);
  } finally {
    await notify(report).catch((e) => error(`outcome pushes failed: ${(e as Error).message}`));
  }
}
