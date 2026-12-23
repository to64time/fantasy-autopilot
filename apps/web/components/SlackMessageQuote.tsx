import type { SlackMessage } from "@/lib/todo";

/**
 * A message a move sends from Kyle's Slack, every word of it and who gets it (audit Dec 22 2026, U-02): on the to-do
 * card beside its Approve and on the move's History page, so nothing goes out as him unread on the site.
 */
export function SlackMessageQuote({ message }: { message: SlackMessage }) {
  return (
    <figure className="stack-sm" style={{ margin: "8px 0 0" }}>
      <figcaption className="muted" style={{ fontSize: 13 }}>Sent as you on Slack to {message.to}:</figcaption>
      <blockquote style={{ margin: 0, padding: "6px 10px", borderLeft: "3px solid var(--line, #ccc)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{message.text}</blockquote>
    </figure>
  );
}
