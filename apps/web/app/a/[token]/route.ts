/**
 * Approval links from alerts. GET shows what the tap will do; POST (what ntfy's http action sends)
 * applies it: done -> reported_done, approve -> submitted, reject -> cancelled. Each token is single
 * use because the ledger refuses a second transition from a status the action has already left.
 */
import { NextResponse } from "next/server";
import { transition } from "@fa/db";
import { verifyApproval } from "@fa/notify";
import { db } from "@/lib/db";

const TRANSITIONS = {
  done: [{ from: "alerted", to: "reported_done" }, { from: "proposed", to: "reported_done" }],
  approve: [{ from: "awaiting_approval", to: "submitted" }, { from: "proposed", to: "submitted" }],
  reject: [{ from: "awaiting_approval", to: "cancelled" }, { from: "alerted", to: "cancelled" }, { from: "proposed", to: "cancelled" }],
} as const;

async function apply(token: string) {
  const secret = process.env.APPROVAL_SECRET;
  if (!secret) return { status: 500, text: "APPROVAL_SECRET is not set" };
  const v = verifyApproval(secret, token);
  if (!v.ok) return { status: 400, text: `This link is ${v.reason === "expired" ? "expired" : "not valid"}.` };
  for (const t of TRANSITIONS[v.token.decision]) {
    const r = await transition(db(), { actionId: v.token.actionId, from: t.from, to: t.to, actor: "kyle:link" });
    if (r.ok) return { status: 200, text: `Recorded: ${v.token.decision} (${r.action.type}, now ${r.action.status}).` };
    if (r.reason === "not-found") return { status: 404, text: "That move no longer exists." };
  }
  return { status: 409, text: "That move was already handled or has expired." };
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
  const body = v.ok
    ? `<form method="post"><p>Record <b>${v.token.decision}</b> for move ${v.token.actionId}?</p><button style="font-size:18px;padding:12px 24px">Yes</button></form>`
    : `<p>This link is ${v.ok === false && v.reason === "expired" ? "expired" : "not valid"}.</p>`;
  return new NextResponse(`<!doctype html><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;padding:24px">${body}</body>`, { headers: { "content-type": "text/html" } });
}
