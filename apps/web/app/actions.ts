// Not a "use server" module (audit, Dec 1 2026): every form posts to /api/act/<name>, which checks the session and the
// origin before it calls these. As server actions they were also reachable by a POST to the public /login path with
// an action id, with no session check of their own. Sign-in's own action is the only server action (app/login).
import { redirect } from "next/navigation";
import { activePushSubscriptions, clearScanHit, deliverNotice, disablePushSubscription, markNoticesRead, markPushResults, resolveException, waitingOnKyleCount } from "@fa/db";
import { sendAppPush } from "@fa/notify";
import { db } from "@/lib/db";
import { decideFromSite, isSiteDecision, undoDoneFromSite } from "@/lib/decide";
import { safeBack, withFlash } from "@/lib/flash";
import { askRead } from "@/lib/reads";
import { siteVapid } from "@/lib/vapid";

/** Approve / Reject / Done / Skip on one move from the site. The proxy has checked the sign-in. */
export async function decideMove(formData: FormData): Promise<void> {
  const back = safeBack(formData.get("back"));
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  if (!id || !isSiteDecision(decision)) redirect(withFlash(back, "bad", "That button did not say which move or what to do."));
  // "Yes, send it" (audit U-09): the second tap a move that cannot be taken back asks before its Approve.
  const r = await decideFromSite(db(), { actionId: id, decision, confirmed: formData.get("confirm") === "yes" });
  // A Done's answer carries its Undo button (audit U-08): components/Flash.tsx shows it for this move.
  const url = withFlash(back, r.ok ? "good" : "bad", r.text);
  redirect(r.ok && decision === "done" ? `${url}&undo=${encodeURIComponent(id)}` : url);
}

/** Undo on a Done Kyle tapped in the last 24 hours (audit U-08; his card Dec 22 2026, "Undo for 24 hours"). */
export async function undoDoneMove(formData: FormData): Promise<void> {
  const back = safeBack(formData.get("back"));
  const id = String(formData.get("id") ?? "");
  if (!id) redirect(withFlash(back, "bad", "That button did not say which move."));
  const r = await undoDoneFromSite(db(), { actionId: id });
  redirect(withFlash(back, r.ok ? "good" : "bad", r.text));
}

/**
 * "Read <team> from Fantrax" / "Read from FODS" / "Refresh rosters and payrolls" (Hawks; the last is build B, Dec 3
 * 2026): record the request and start the worker's read.
 */
export async function requestHawksRead(formData: FormData): Promise<void> {
  const back = safeBack(formData.get("back"));
  const kind = String(formData.get("kind") ?? "");
  const target = String(formData.get("target") ?? "") || undefined;
  const label = String(formData.get("label") ?? "").slice(0, 80) || (kind === "fods-cap" ? "the salaries from FODS" : kind === "league-refresh" ? "every roster and payroll" : "that team");
  if (kind !== "fantrax-team" && kind !== "fods-cap" && kind !== "league-refresh") redirect(withFlash(back, "bad", "That button did not say what to read."));
  if (kind === "fantrax-team" && !/^[a-z0-9]{16}$/.test(target ?? "")) redirect(withFlash(back, "bad", "That is not a Fantrax team."));
  const r = await askRead(db(), { leagueId: "hawks", kind, target: kind === "fantrax-team" ? target : undefined, label });
  const keep = kind === "fantrax-team" && target ? `team=${target}&` : "";
  const url = withFlash(back, r.ok ? "good" : "bad", r.text);
  redirect(keep ? url.replace("?", `?${keep}`) : url);
}

/** Clear a scan's finding from the to-do (it is never pushed again). */
export async function clearFinding(formData: FormData): Promise<void> {
  const back = safeBack(formData.get("back"));
  const id = String(formData.get("id") ?? "");
  if (!id) redirect(withFlash(back, "bad", "That button did not say which line to clear."));
  const ok = await clearScanHit(db(), id, "kyle:site");
  redirect(withFlash(back, "good", ok ? "Cleared." : "Already cleared."));
}

/**
 * Resolved / Override on one open exception (the Exceptions page). Only an open one changes, so a second tap keeps the
 * first answer and an unknown id says nothing changed (audit BUG-200).
 */
export async function resolveExceptionFromSite(formData: FormData): Promise<void> {
  const id = String(formData.get("id") ?? "");
  const how = String(formData.get("how")) === "override" ? "overridden" : "resolved";
  if (!id) redirect(withFlash("/exceptions", "bad", "That button did not say which exception."));
  const changed = await resolveException(db(), id, `${how} by Kyle on the site`, how);
  if (!changed) redirect(withFlash("/exceptions", "bad", "Nothing changed: that exception was already closed, or is not on the list."));
  redirect(withFlash("/exceptions", "good", how === "overridden" ? "Overridden: the moves it held go ahead." : "Resolved."));
}

/** The inbox's "Mark all read": every unread row, or one league's (docs/NOTIFICATIONS-APP.md). */
export async function markInboxRead(formData: FormData): Promise<void> {
  const back = safeBack(formData.get("back"), "/inbox");
  const league = String(formData.get("league") ?? "") || undefined;
  const n = await markNoticesRead(db(), league ? { leagueId: league } : {});
  redirect(withFlash(back, "good", n ? `Marked ${n} read.` : "Nothing was unread."));
}

/**
 * "Send a test" on the Phone notifications page: one push to every phone signed up, through the app's channel only,
 * recorded in the inbox like every push (it always rings). The flash says how many phones took it.
 */
export async function sendTestPush(formData: FormData): Promise<void> {
  const back = safeBack(formData.get("back"), "/devices");
  const vapid = siteVapid();
  if (!vapid) redirect(withFlash(back, "bad", "The app's push keys are not set on the site yet: APPROVAL_SECRET or the VAPID pair (docs/SETUP.md §14)."));
  const phones = await activePushSubscriptions(db());
  if (!phones.length) redirect(withFlash(back, "bad", "No phone is signed up: turn notifications on from the home-screen app first."));
  const title = "Test from the app";
  const body = "If this reached your phone, the app's notifications work. Tap it to open the inbox.";
  let took = 0;
  let refused = 0;
  try {
    await deliverNotice(db(), { leagueId: null, group: "report", kind: "app-test", title, body, path: "/devices", alwaysRings: true }, { ntfy: { title, body } }, async (id) => {
      const badge = await waitingOnKyleCount(db()).catch(() => undefined);
      const results = await sendAppPush(vapid!, phones, { title, body, url: id ? `/n/${id}` : "/inbox", ...(badge !== undefined ? { badge } : {}) });
      await markPushResults(db(), results);
      took = results.filter((r) => r.ok).length;
      refused = results.length - took;
      if (!took) throw new Error(results.map((r) => r.error).join("; "));
      return { delivered: ["app"], failed: results.filter((r) => !r.ok).map((r) => ({ channel: "app", error: r.error ?? "failed" })) };
    });
  } catch (e) {
    // The error's own text stays out of the address (audit B-32, as BUG-201 did for every other action): a push
    // service's or a database driver's message went into the address bar, the history and the log. It is logged here.
    console.error(`sendTestPush: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    redirect(withFlash(back, "bad", refused ? `Not delivered: ${refused === 1 ? "the phone" : `all ${refused} phones`} refused it. Open the app on the phone and turn notifications on again.` : "Not delivered: an error on the site. Try again; the inbox row has the reason."));
  }
  redirect(withFlash(back, "good", `Sent to ${took} of ${phones.length} phone${phones.length > 1 ? "s" : ""}.`));
}

/** "Turn off" one phone on the Phone notifications page; signing it up again turns it back on. */
export async function turnOffDevice(formData: FormData): Promise<void> {
  const back = safeBack(formData.get("back"), "/devices");
  const id = String(formData.get("id") ?? "");
  if (!id) redirect(withFlash(back, "bad", "That button did not say which phone."));
  const ok = await disablePushSubscription(db(), id);
  redirect(withFlash(back, "good", ok ? "Turned off: that phone gets no more of the app's notifications." : "Already off."));
}
