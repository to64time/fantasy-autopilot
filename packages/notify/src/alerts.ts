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
  return {
    ntfy: { topic: a.ntfyTopic, title: a.title, body: a.body, priority: a.priority ?? 4, tags: a.tags ?? ["football"], actions: ntfyActions, click: a.platformUrl },
    slack: { text: `${a.title}\n${a.body}`, blocks: slackBlocks(a.title, a.body, slackButtons) },
  };
}
