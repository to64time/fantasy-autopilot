"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { clearScanHit, markNoticesRead, resolveException } from "@fa/db";
import { db } from "@/lib/db";
import { decideFromSite, isSiteDecision } from "@/lib/decide";
import { safeBack, withFlash } from "@/lib/flash";
import { askRead } from "@/lib/reads";

/** Approve / Reject / Done / Skip on one move from the site. The middleware has checked the sign-in. */
export async function decideMove(formData: FormData): Promise<void> {
  const back = safeBack(formData.get("back"));
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  if (!id || !isSiteDecision(decision)) redirect(withFlash(back, "bad", "That button did not say which move or what to do."));
  const r = await decideFromSite(db(), { actionId: id, decision });
  revalidatePath("/", "layout");
  redirect(withFlash(back, r.ok ? "good" : "bad", r.text));
}

/** "Read <team> from Fantrax" / "Read from FODS" (Hawks): record the request and start the worker's read. */
export async function requestHawksRead(formData: FormData): Promise<void> {
  const back = safeBack(formData.get("back"));
  const kind = String(formData.get("kind") ?? "");
  const target = String(formData.get("target") ?? "") || undefined;
  const label = String(formData.get("label") ?? "").slice(0, 80) || (kind === "fods-cap" ? "the salaries from FODS" : "that team");
  if (kind !== "fantrax-team" && kind !== "fods-cap") redirect(withFlash(back, "bad", "That button did not say what to read."));
  if (kind === "fantrax-team" && !/^[a-z0-9]{16}$/.test(target ?? "")) redirect(withFlash(back, "bad", "That is not a Fantrax team."));
  const r = await askRead(db(), { leagueId: "hawks", kind, target: kind === "fantrax-team" ? target : undefined, label });
  revalidatePath("/", "layout");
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
  revalidatePath("/", "layout");
  redirect(withFlash(back, "good", ok ? "Cleared." : "Already cleared."));
}

/** Resolved / Override on one open exception (the Exceptions page). */
export async function resolveExceptionFromSite(formData: FormData): Promise<void> {
  const id = String(formData.get("id") ?? "");
  const how = String(formData.get("how")) === "override" ? "overridden" : "resolved";
  if (!id) redirect(withFlash("/exceptions", "bad", "That button did not say which exception."));
  await resolveException(db(), id, `${how} by Kyle on the site`, how);
  revalidatePath("/exceptions");
  revalidatePath("/");
  redirect(withFlash("/exceptions", "good", how === "overridden" ? "Overridden: the moves it held go ahead." : "Resolved."));
}

/** The inbox's "Mark all read": every unread row, or one league's (docs/NOTIFICATIONS-APP.md). */
export async function markInboxRead(formData: FormData): Promise<void> {
  const back = safeBack(formData.get("back"), "/inbox");
  const league = String(formData.get("league") ?? "") || undefined;
  const n = await markNoticesRead(db(), league ? { leagueId: league } : {});
  revalidatePath("/inbox", "layout");
  redirect(withFlash(back, "good", n ? `Marked ${n} read.` : "Nothing was unread."));
}
