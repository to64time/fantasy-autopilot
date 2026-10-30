/**
 * A test push started by hand (Kyle, Oct 29 2026, Session 3u: "can you test it"): one ntfy message and one Slack DM
 * with a test button, through the same `push` every job uses. The button's value is not an approval token, so a tap
 * reaches `/api/slack/interact`, passes or fails Slack's signature check (the signing secret on Vercel) and is then
 * answered "Link malformed" before the ledger is read: no move is ever approved, rejected or changed.
 */
import { type PushMessage, slackBlocks } from "@fa/notify";

/** Not an approval token (no "." part), so `verifyApproval` refuses it as malformed. */
export const TEST_BUTTON_VALUE = "push-test";

export function testPushMessage(topic: string, now: Date, timezone = "America/Los_Angeles"): PushMessage {
  const at = now.toLocaleString("en-US", { timeZone: timezone, weekday: "short", hour: "numeric", minute: "2-digit" });
  const title = "Test push from Fantasy Autopilot";
  const body = [
    `Sent by hand, ${at} PT. If you can read this, pushes reach you.`,
    "Tap the button below: it only checks that Slack's taps reach the site. Nothing is approved or changed.",
  ].join("\n");
  return {
    ntfy: { topic, title, body, priority: 2, tags: ["test_tube"] },
    slack: { text: `${title}\n${body}`, blocks: slackBlocks(title, body, [{ label: "Test the button", value: TEST_BUTTON_VALUE }]) },
  };
}
