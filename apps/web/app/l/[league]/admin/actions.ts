// Not a "use server" module (audit, Dec 1 2026): every form posts to /api/act/<name>, which checks the session and the
// origin before it calls these.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { SettingsError, recordDeskDecision } from "@fa/db";
import type { TalkPost } from "@fa/planner/nba-league-talk";
import { askMemphis, askTier } from "@/lib/admin-desk";
import { latestSnapshotField, leagueOr404 } from "@/lib/data";
import { db } from "@/lib/db";
import { withFlash } from "@/lib/flash";

const field = (f: FormData, k: string) => String(f.get(k) ?? "");
const pacificDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(d);

/**
 * Confirm or Not a ruling on a Possible ruling (the league admin desk, Kyle, Dec 8 2026), or Undo. Stored in the
 * league's settings; nothing in the rules changes here: a confirmed ruling is written into the desk file and the
 * ruleset by a chat, in a PR.
 */
export async function saveDeskDecision(formData: FormData): Promise<void> {
  const l = await leagueOr404(field(formData, "league"));
  const postId = field(formData, "post");
  const status = field(formData, "status");
  const back = `/l/${l.id}/admin`;
  if (!postId || !["confirmed", "rejected", "clear"].includes(status)) redirect(`${withFlash(back, "bad", "That button did not say which post or what to do.")}#possible`);
  let text: string;
  try {
    const r = await recordDeskDecision(db(), l.id, { postId, status: status as "confirmed" | "rejected" | "clear" }, "kyle:site");
    text = !r.changed ? "Nothing changed." : status === "confirmed" ? "Confirmed as a ruling. The next chat writes it into the rules with its source." : status === "rejected" ? "Marked not a ruling." : "Back to Possible.";
  } catch (e) {
    if (!(e instanceof SettingsError)) throw e;
    redirect(`${withFlash(back, "bad", e.message)}#possible`);
  }
  revalidatePath(back);
  redirect(`${withFlash(back, "good", text)}#possible`);
}

/** Ask Memphis: the ticked open questions drafted as one short DM (lib/admin-desk.ts `askMemphis`). Nothing is sent here. */
export async function askMemphisAction(formData: FormData): Promise<void> {
  const l = await leagueOr404(field(formData, "league"));
  const back = `/l/${l.id}/admin`;
  const ids = formData.getAll("q").map(String).filter(Boolean);
  const now = new Date();
  const date = pacificDay(now);
  const posts = askTier() === "approve" ? ((await latestSnapshotField<TalkPost[]>(l.id, "hawks-league-talk", "posts"))?.value ?? []) : [];
  const r = await askMemphis(db(), { leagueId: l.id, ids, date, season: Number(date.slice(0, 4)), posts });
  revalidatePath(back);
  revalidatePath("/");
  redirect(`${withFlash(back, r.ok ? "good" : "bad", r.text)}#ask`);
}
