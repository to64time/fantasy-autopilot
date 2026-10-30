/**
 * Approval links from alerts. GET shows what the tap will do; POST (what ntfy's http action sends)
 * applies it to every move the token names, through the ledger's APPROVAL_TRANSITIONS: done ->
 * reported_done, approve -> submitted, reject -> cancelled. A token is single use because the
 * ledger refuses a second transition from a status the action has already left. An approved move's executor starts
 * at once when its alert stored a wake token (lib/wake.ts); otherwise it runs at the next scheduled pass.
 */
import { NextResponse } from "next/server";
import { applyDecision } from "@fa/db";
import { tokenActionIds, verifyApproval } from "@fa/notify";
import { db } from "@/lib/db";
import { wakeExecutors, wakeLine } from "@/lib/wake";

async function apply(token: string) {
  const secret = process.env.APPROVAL_SECRET;
  if (!secret) return { status: 500, text: "APPROVAL_SECRET is not set" };
  const v = verifyApproval(secret, token);
  if (!v.ok) return { status: 400, text: v.reason === "expired" ? "This link is expired: approve on the site's to-do instead." : "This link is not valid." };
  const r = await applyDecision(db(), { actionIds: tokenActionIds(v.token), decision: v.token.decision, actor: "kyle:link" });
  if (r.outcomes.every((o) => o.reason === "not-found")) return { status: 404, text: "That move no longer exists." };
  if (!r.applied) return { status: 409, text: "That move was already handled or has expired." };
  const done = r.outcomes.filter((o) => o.ok).map((o) => `${o.type} now ${o.status}`).join(", ");
  const skipped = r.outcomes.length - r.applied;
  const approved = r.outcomes.filter((o) => o.ok && o.status === "submitted").map((o) => o.actionId);
  const wake = await wakeExecutors(db(), approved);
  return { status: 200, text: `Recorded: ${v.token.decision} for ${r.applied} move${r.applied > 1 ? "s" : ""} (${done})${skipped ? `; ${skipped} already handled` : ""}.${wakeLine(approved.length, wake.woken.length)}` };
}

export async function POST(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const r = await apply(token);
  return new NextResponse(r.text, { status: r.status });
}

export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const secret = process.env.APPROVAL_SECRET ?? "";
  const v = verifyApproval(secret, token);
  const n = v.ok ? tokenActionIds(v.token).length : 0;
  const body = v.ok
    ? `<form method="post"><p>Record <b>${v.token.decision}</b> for ${n > 1 ? `${n} moves` : `move ${v.token.actionId}`}?</p><button style="font-size:18px;padding:12px 24px">Yes</button></form>`
    : v.ok === false && v.reason === "expired"
      ? `<p>This link is expired: approve on the <a href="/">site's to-do</a> instead.</p>`
      : `<p>This link is not valid.</p>`;
  return new NextResponse(`<!doctype html><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;padding:24px">${body}</body>`, { headers: { "content-type": "text/html" } });
}
