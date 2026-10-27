"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { decideFromSite, isSiteDecision } from "@/lib/decide";
import { safeBack, withFlash } from "@/lib/flash";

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
