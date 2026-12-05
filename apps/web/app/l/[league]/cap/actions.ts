// Not a "use server" module (audit, Dec 1 2026): every form posts to /api/act/<name>, which checks the session and the
// origin before it calls these. As server actions they were also reachable by a POST to the public /login path with
// an action id, with no session check of their own. Sign-in's own action is the only server action (app/login).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { SettingsError, recordHoldChoice } from "@fa/db";
import { leagueOr404 } from "@/lib/data";
import { db } from "@/lib/db";
import { withFlash } from "@/lib/flash";

const field = (f: FormData, k: string) => String(f.get(k) ?? "");

/**
 * Keep / Renounce / Board's call on one cap hold in the summer plan (Kyle's build F, Dec 5 2026: "Switch per player"):
 * stored in the league's settings; the Cap tab's room follows at once, the grades at the next nightly run. Nothing is
 * renounced or signed: that is Kyle's post on WordPress.
 */
export async function saveHoldChoice(formData: FormData): Promise<void> {
  const l = await leagueOr404(field(formData, "league"));
  const name = field(formData, "name");
  const choice = field(formData, "choice");
  const back = `/l/${l.id}/cap`;
  if (!name || !["keep", "renounce", "default"].includes(choice)) redirect(`${withFlash(back, "bad", "That button did not say which player or what to do.")}#summer`);
  let text: string;
  try {
    const r = await recordHoldChoice(db(), l.id, { name, choice: choice as "keep" | "renounce" | "default" }, "kyle:site");
    text = !r.changed ? "Nothing changed." : choice === "default" ? `${name}: back to the board's call.` : `${name}: ${choice === "keep" ? "kept (re-signed with Bird rights)" : "renounced"} in the summer plan. Nothing is posted: renouncing is your post on WordPress.`;
  } catch (e) {
    if (!(e instanceof SettingsError)) throw e;
    redirect(`${withFlash(back, "bad", e.message)}#summer`);
  }
  revalidatePath(back);
  redirect(`${withFlash(back, "good", text)}#summer`);
}
