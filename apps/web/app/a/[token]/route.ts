/**
 * Approval links from alerts. GET shows what the tap will do; POST (what ntfy's http action sends)
 * applies it to every move the token names, through the ledger's APPROVAL_TRANSITIONS: done ->
 * reported_done, approve -> submitted, reject -> cancelled. A token is single use because the
 * ledger refuses a second transition from a status the action has already left. An approved move's executor starts
 * at once when its alert stored a wake token (lib/wake.ts); otherwise it runs at the next scheduled pass.
 * Without a usable APPROVAL_SECRET both answer 500 before a token is read: a link signed with an empty key would
 * otherwise verify (audit BUG-040).
 */
import { NextResponse } from "next/server";
import { applyDecision } from "@fa/db";
import { approvalSecretProblem, tokenActionIds, verifyApproval } from "@fa/notify";
import { db } from "@/lib/db";
import { refusedText, screenDecision } from "@/lib/decide";
import { staleExecutorLine, wakeExecutors, wakeLine } from "@/lib/wake";

async function apply(token: string) {
  const secret = process.env.APPROVAL_SECRET;
  const problem = approvalSecretProblem(secret);
  if (problem || !secret) return { status: 500, text: problem ?? "APPROVAL_SECRET is not set" };
  const v = verifyApproval(secret, token);
  if (!v.ok) return { status: 400, text: v.reason === "expired" ? "This link is expired: approve on the site's to-do instead." : "This link is not valid." };
  // The site's own pre-check (audit BUG-198): an Approve the executor would fail (its approval ran out, or its type is
  // off the ladder in force) is refused and the move stays waiting.
  const screen = await screenDecision(db(), tokenActionIds(v.token), v.token.decision, new Date());
  if (!screen.allowed.length) return { status: 409, text: refusedText(screen.refused) };
  const notApproved = screen.refused.length ? ` ${refusedText(screen.refused)}` : "";
  const r = await applyDecision(db(), { actionIds: screen.allowed, decision: v.token.decision, actor: "kyle:link" });
  if (!screen.refused.length && r.outcomes.every((o) => o.reason === "not-found")) return { status: 404, text: "That move no longer exists." };
  if (!r.applied) return { status: 409, text: `That move was already handled or has expired.${notApproved}` };
  const done = r.outcomes.filter((o) => o.ok).map((o) => `${o.type} now ${o.status}`).join(", ");
  const skipped = r.outcomes.length - r.applied;
  const approved = r.outcomes.filter((o) => o.ok && o.status === "submitted").map((o) => o.actionId);
  const wake = await wakeExecutors(db(), approved);
  return { status: 200, text: `Recorded: ${v.token.decision} for ${r.applied} move${r.applied > 1 ? "s" : ""} (${done})${skipped ? `; ${skipped} already handled` : ""}.${notApproved}${wakeLine(approved.length, wake.woken.length)}${await staleExecutorLine(db(), approved, wake.woken)}` };
}

/** Text for an HTML page: every character that could open markup or end an attribute is escaped (audit BUG-040). */
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function POST(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const r = await apply(token);
  return new NextResponse(r.text, { status: r.status });
}

const page = (body: string, status = 200) =>
  new NextResponse(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;padding:24px">${body}</body>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff" },
  });

export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const secret = process.env.APPROVAL_SECRET;
  // Like POST: no usable key, no page (audit BUG-040). The page used to verify against "" and show what it found.
  const problem = approvalSecretProblem(secret);
  if (problem || !secret) return page(`<p>${escapeHtml(problem ?? "APPROVAL_SECRET is not set")}: approve on the <a href="/">site's to-do</a> instead.</p>`, 500);
  const v = verifyApproval(secret, token);
  const n = v.ok ? tokenActionIds(v.token).length : 0;
  // Everything taken from the token is escaped: a signed token is trusted to name a move, never to carry markup.
  const body = v.ok
    ? `<form method="post"><p>Record <b>${escapeHtml(v.token.decision)}</b> for ${n > 1 ? `${n} moves` : `move ${escapeHtml(v.token.actionId)}`}?</p><button style="font-size:18px;padding:12px 24px">Yes</button></form>`
    : v.reason === "expired"
      ? `<p>This link is expired: approve on the <a href="/">site's to-do</a> instead.</p>`
      : `<p>This link is not valid.</p>`;
  return page(body);
}
