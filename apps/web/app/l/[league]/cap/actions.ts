// Not a "use server" module (audit, Dec 1 2026): every form posts to /api/act/<name>, which checks the session and the
// origin before it calls these. As server actions they were also reachable by a POST to the public /login path with
// an action id, with no session check of their own. Sign-in's own action is the only server action (app/login).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { SettingsError, recordDpe, recordHoldChoice } from "@fa/db";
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
  if (!name || !["keep", "renounce", "sign-and-trade", "default"].includes(choice)) redirect(`${withFlash(back, "bad", "That button did not say which player or what to do.")}#summer`);
  let text: string;
  try {
    const r = await recordHoldChoice(db(), l.id, { name, choice: choice as "keep" | "renounce" | "sign-and-trade" | "default" }, "kyle:site");
    text = !r.changed ? "Nothing changed." : choice === "default" ? `${name}: back to the board's call.` : choice === "sign-and-trade" ? `${name}: sign-and-trade in the summer plan. Nothing is sent: it is made through his agent, the partner and a commissioner.` : `${name}: ${choice === "keep" ? "kept (re-signed with Bird rights)" : "renounced"} in the summer plan. Nothing is posted: renouncing is your post on WordPress.`;
  } catch (e) {
    if (!(e instanceof SettingsError)) throw e;
    redirect(`${withFlash(back, "bad", e.message)}#summer`);
  }
  revalidatePath(back);
  redirect(`${withFlash(back, "good", text)}#summer`);
}

/**
 * A Disabled Player Exception on the Cap tab (Kyle, Dec 5 2026: "Flag + use once approved"): Approved once Memphis
 * grants it (the trade checks then use it until the deadline), Used once he has used it, Clear to drop the line.
 * Nothing is applied for or posted: Kyle applies to the commissioner himself.
 */
export async function saveDpe(formData: FormData): Promise<void> {
  const l = await leagueOr404(field(formData, "league"));
  const player = field(formData, "player");
  const season = field(formData, "season");
  const status = field(formData, "status");
  const back = `/l/${l.id}/cap`;
  if (!player || !season || !["approved", "used", "clear"].includes(status)) redirect(`${withFlash(back, "bad", "That button did not say which player or what to do.")}#dpe`);
  let text: string;
  try {
    const r = await recordDpe(db(), l.id, { player, season, status: status as "approved" | "used" | "clear" }, "kyle:site");
    text = !r.changed ? "Nothing changed." : status === "approved" ? `${player}'s DPE: approved. The trade checks use it until the deadline or until you mark it used.` : status === "used" ? `${player}'s DPE: used. The trade checks no longer offer it.` : `${player}'s DPE line is cleared.`;
  } catch (e) {
    if (!(e instanceof SettingsError)) throw e;
    redirect(`${withFlash(back, "bad", e.message)}#dpe`);
  }
  revalidatePath(back);
  redirect(`${withFlash(back, "good", text)}#dpe`);
}
