import { JOBS_STOPPED_KIND, activePushSubscriptions, deliverNotice, markPushResults, newestDispatchBeat, raiseException } from "@fa/db";
import { sendAppPush } from "@fa/notify";
import { db } from "@/lib/db";
import { cronAllowed, jobsAlert } from "@/lib/jobs-alive";
import { siteVapid } from "@/lib/vapid";

export const dynamic = "force-dynamic";

/**
 * Vercel's cron calls this (audit R-03): are the jobs on Trigger.dev alive? One read of the dispatcher's heartbeat.
 * Over an hour old: one notice on the to-do for the day and one push to the phones signed up to the app (the only
 * channel the site holds keys for). Answers only Vercel's own cron (CRON_SECRET); says nothing about the system.
 */
export async function GET(req: Request): Promise<Response> {
  if (!cronAllowed(req.headers.get("authorization"), process.env.CRON_SECRET)) return new Response("Not found", { status: 404 });
  const now = new Date();
  const { alive, alert } = jobsAlert(await newestDispatchBeat(db()), now);
  if (!alert) return Response.json({ state: alive.state });
  const raised = await raiseException(db(), { kind: JOBS_STOPPED_KIND, message: alert.message, blocks: false });
  if (!raised.created) return Response.json({ state: alive.state, told: "already" });
  const vapid = siteVapid();
  const phones = vapid ? await activePushSubscriptions(db()).catch(() => []) : [];
  let rang = 0;
  await deliverNotice(db(), { leagueId: null, group: "warning", kind: JOBS_STOPPED_KIND, title: alert.title, body: alert.body, path: "/exceptions", alwaysRings: true }, { ntfy: { title: alert.title, body: alert.body } }, async (id) => {
    if (!vapid || !phones.length) throw new Error("no phone is signed up to the app");
    const results = await sendAppPush(vapid, phones, { title: alert.title, body: alert.body, url: id ? `/n/${id}` : "/exceptions" });
    await markPushResults(db(), results).catch(() => undefined);
    rang = results.filter((r) => r.ok).length;
    if (!rang) throw new Error(results.map((r) => r.error).join("; ") || "no phone took it");
    return { delivered: ["app"], failed: results.filter((r) => !r.ok).map((r) => ({ channel: "app", error: r.error ?? "failed" })) };
  }).catch((e: unknown) => console.error(`jobs-alive: the push was not delivered: ${e instanceof Error ? e.message : String(e)}`));
  return Response.json({ state: alive.state, told: "now", phones: rang });
}
