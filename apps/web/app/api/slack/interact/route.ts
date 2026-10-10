/** Slack button clicks. The button value is the same signed approval link path; Slack's own signature is checked first. */
import { NextResponse } from "next/server";
import { transition } from "@fa/db";
import { verifyApproval, verifySlackSignature } from "@fa/notify";
import { db } from "@/lib/db";

export async function POST(req: Request) {
  const raw = await req.text();
  const ts = req.headers.get("x-slack-request-timestamp") ?? "";
  const sig = req.headers.get("x-slack-signature") ?? "";
  const signing = process.env.SLACK_SIGNING_SECRET;
  if (!signing || !verifySlackSignature(signing, ts, raw, sig)) return new NextResponse("bad signature", { status: 401 });
  const payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "{}") as { actions?: Array<{ value?: string }> };
  const value = payload.actions?.[0]?.value ?? "";
  const token = value.split("/a/")[1] ?? value;
  const v = verifyApproval(process.env.APPROVAL_SECRET ?? "", token);
  if (!v.ok) return NextResponse.json({ text: `Link ${v.reason}` });
  const map = { done: ["alerted", "reported_done"], approve: ["awaiting_approval", "submitted"], reject: ["awaiting_approval", "cancelled"] } as const;
  const [from, to] = map[v.token.decision];
  const r = await transition(db(), { actionId: v.token.actionId, from, to, actor: "kyle:slack" });
  return NextResponse.json({ replace_original: false, text: r.ok ? `Recorded ${v.token.decision}.` : `Already handled (${r.reason}).` });
}
