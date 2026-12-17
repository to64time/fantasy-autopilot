// Not a "use server" module (audit, Dec 1 2026, and again Dec 17 2026, S-09): the forms post to /api/act/<name>, which
// checks the session and the origin before it calls these. `test/no-server-actions.test.ts` keeps the directive out.
/**
 * The autopilot's kill switch (Phase 0, Dec 6 2026): Stop pauses every league and every move at once (a global pause,
 * which every executor honours and `@fa/autopilot` decide turns into "log"); Resume clears it.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { SITE_ACTOR } from "@fa/core";
import { resumeEverything, stopEverything } from "@fa/db";
import { db } from "@/lib/db";
import { safeBack, withFlash } from "@/lib/flash";

export async function stopAutopilot(formData: FormData): Promise<void> {
  const back = safeBack(formData.get("back"), "/");
  await stopEverything(db(), SITE_ACTOR, String(formData.get("note") ?? "").trim() || undefined);
  revalidatePath("/", "layout");
  redirect(withFlash(back, "good", "Stopped: nothing runs in any league until you tap Resume. Decisions are still logged."));
}

export async function resumeAutopilot(formData: FormData): Promise<void> {
  const back = safeBack(formData.get("back"), "/");
  const n = await resumeEverything(db());
  revalidatePath("/", "layout");
  redirect(withFlash(back, n ? "good" : "bad", n ? "Resumed: the autopilot runs again within its tiers." : "Nothing changed: Stop was not on."));
}
