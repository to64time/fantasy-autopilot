/** Slack button clicks. The button value is the same signed approval link path; Slack's own signature is checked first. An approved move's executor starts at once, as from the link (lib/wake.ts). */
import { NextResponse } from "next/server";
import { applyDecision } from "@fa/db";
import { tokenActionIds, verifyApproval, verifySlackSignature } from "@fa/notify";
import { db } from "@/lib/db";
import { wakeExecutors, wakeLine } from "@/lib/wake";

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
  const r = await applyDecision(db(), { actionIds: tokenActionIds(v.token), decision: v.token.decision, actor: "kyle:slack" });
  const approved = r.outcomes.filter((o) => o.ok && o.status === "submitted").map((o) => o.actionId);
  const wake = await wakeExecutors(db(), approved);
  const text = r.applied
    ? `Recorded ${v.token.decision} for ${r.applied} move${r.applied > 1 ? "s" : ""}${r.outcomes.length > r.applied ? ` (${r.outcomes.length - r.applied} already handled)` : ""}.${wakeLine(approved.length, wake.woken.length)}`
    : `Already handled (${r.outcomes.map((o) => o.reason ?? "ok").join(", ")}).`;
  return NextResponse.json({ replace_original: false, text });
}
