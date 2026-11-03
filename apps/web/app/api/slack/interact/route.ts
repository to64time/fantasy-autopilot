/**
 * Slack button clicks: acknowledged at once, the decision and the reply after the answer is sent (lib/slack-interact.ts;
 * audit BUG-038). `after()` runs the deferred work once the response has gone; on Vercel it is kept alive with
 * `waitUntil`, inside this function's own time limit.
 */
import { after } from "next/server";
import { db } from "@/lib/db";
import { slackInteract } from "@/lib/slack-interact";

/** Room for the decision and two 5-second wakes after the ack (Vercel Hobby allows up to 60 s). */
export const maxDuration = 30;

export async function POST(req: Request) {
  return slackInteract(req, { db, defer: (task) => after(task) });
}
