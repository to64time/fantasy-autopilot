"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { RegistryError, readRegistry, updateRegistry } from "@fa/db";
import { db } from "@/lib/db";
import { isEmptyEdit, parseSettingsForm } from "@/lib/settings-form";

/** Save the league's name, team names and waiver alert (the site-editable registry keys). The middleware has checked the sign-in. */
export async function saveLeagueSettings(formData: FormData): Promise<void> {
  const id = String(formData.get("league") ?? "");
  const l = (await readRegistry(db())).find((x) => x.id === id);
  if (!l?.registry) redirect(`/l/${encodeURIComponent(id)}/settings?error=${encodeURIComponent("This league has no registry yet: run Set up database first.")}`);
  const edit = parseSettingsForm(formData, { name: l.name, teamNames: l.registry.teamNames, waiverAlert: l.registry.waivers?.alert }, { waivers: l.sport === "nfl" });
  if (isEmptyEdit(edit)) redirect(`/l/${l.id}/settings?saved=none`);
  try {
    await updateRegistry(db(), l.id, edit, "kyle:site");
  } catch (e) {
    if (e instanceof RegistryError) redirect(`/l/${l.id}/settings?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath(`/l/${l.id}`, "layout");
  revalidatePath("/");
  redirect(`/l/${l.id}/settings?saved=1`);
}
