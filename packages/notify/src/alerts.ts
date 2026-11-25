/**
 * Alert composition: one plan -> the ntfy message and Slack blocks, with the buttons that fit the
 * platform. Yahoo (manual execution): "Open Yahoo" + "Done". Platforms with execution: Approve/Reject.
 */
import { type Decision, signApproval } from "./token";
import type { NtfyMessage } from "./ntfy";
import { slackBlocks, type SlackButton } from "./slack";

export interface AlertInput {
  title: string;
  body: string;
  /** The ledger action the buttons act on (omit for informational alerts). */
  actionId?: string;
  /** Every action the buttons act on when the alert covers several moves; `actionId` is added if missing. */
  actionIds?: string[];
  /** Which buttons: manual platforms get done/reject, executing platforms get approve/reject. */
  mode: "manual" | "approve" | "info";
  /** Link to the platform page where the move is made (Yahoo roster page). */
  platformUrl?: string;
  /** The label of the ntfy button that opens `platformUrl` (default "Open Yahoo"; the Hawks' is "Open Fantrax"). */
  platformLabel?: string;
  approvalBaseUrl: string;
  secret: string;
  expiresAt: Date;
  ntfyTopic: string;
  priority?: NtfyMessage["priority"];
  /** ntfy's tags (an emoji each): default ["football"], the NFL alerts'; a Hawks or system alert passes its own (audit BUG-208). */
  tags?: string[];
}

/** Slack's limit on a button's value; it refuses the whole message over it. An approval link passes it at about 36 moves. */
export const SLACK_BUTTON_VALUE_MAX = 2000;

export function composeAlert(a: AlertInput): { ntfy: NtfyMessage; slack: { text: string; blocks: unknown[] } } {
  const link = (d: Decision) => `${a.approvalBaseUrl.replace(/\/$/, "")}/a/${signApproval(a.secret, { actionId: a.actionId!, actionIds: a.actionIds, decision: d, expiresAt: a.expiresAt.getTime() })}`;
  const ntfyActions: NtfyMessage["actions"] = [];
  const slackButtons: SlackButton[] = [];
  if (a.actionId && a.mode === "manual") {
    if (a.platformUrl) ntfyActions.push({ label: a.platformLabel ?? "Open Yahoo", url: a.platformUrl, kind: "view" });
    ntfyActions.push({ label: "Done", url: link("done"), kind: "http" }, { label: "Skip", url: link("reject"), kind: "http" });
    slackButtons.push({ label: "Done", value: link("done"), style: "primary" }, { label: "Skip", value: link("reject") });
  } else if (a.actionId && a.mode === "approve") {
    ntfyActions.push({ label: "Approve", url: link("approve"), kind: "http" }, { label: "Reject", url: link("reject"), kind: "http" });
    slackButtons.push({ label: "Approve", value: link("approve"), style: "primary" }, { label: "Reject", value: link("reject"), style: "danger" });
  }
  // Links too long for Slack's buttons (a token over many moves): the DM goes without them and says where to answer,
  // instead of Slack refusing the whole message (needs-confirmation 14 of the Nov 24 2026 audit).
  const fits = slackButtons.every((b) => b.value.length <= SLACK_BUTTON_VALUE_MAX);
  const slackBody = fits ? a.body : `${a.body}\n\nToo many moves for buttons here: approve them on the site's to-do.`;
  return {
    ntfy: { topic: a.ntfyTopic, title: a.title, body: a.body, priority: a.priority ?? 4, tags: a.tags ?? ["football"], actions: ntfyActions, click: a.platformUrl },
    slack: { text: `${a.title}\n${slackBody}`, blocks: slackBlocks(a.title, slackBody, fits ? slackButtons : []) },
  };
}
