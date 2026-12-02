// Not a "use server" module (audit, Dec 1 2026): every form posts to /api/act/<name>, which checks the session and the
// origin before it calls these. As server actions they were also reachable by a POST to the public /login path with
// an action id, with no session check of their own. Sign-in's own action is the only server action (app/login).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { latestSnapshot, leagueOr404 } from "@/lib/data";
import { db } from "@/lib/db";
import { withFlash } from "@/lib/flash";
import { type BrainstormSnapshot, findVersion, isReason, likeBrainstormVersion, reactToBrainstorm } from "@/lib/brainstorm";

const field = (f: FormData, k: string) => String(f.get(k) ?? "");
/** The NBA season a day belongs to (2027 = 2026-27: July on counts toward the next spring). */
const nbaSeasonOf = (day: string) => Number(day.slice(0, 4)) + (Number(day.slice(5, 7)) >= 7 ? 1 : 0);

function back(league: string, key: string, tone: "good" | "bad", text: string): never {
  revalidatePath("/", "layout");
  redirect(`${withFlash(`/l/${league}/brainstorm`, tone, text)}#${encodeURIComponent(key)}`);
}

/** The idea the button names, found again in the latest brainstorm (the form is never trusted for the players). */
async function found(league: string, f: FormData) {
  const snap = await latestSnapshot<BrainstormSnapshot>(league, "hawks-brainstorm");
  if (!snap || snap.payload.date !== field(f, "date")) return undefined;
  const hit = findVersion(snap.payload, field(f, "key"), field(f, "label") || "expected");
  return hit ? { snap: snap.payload, ...hit } : undefined;
}

/** 👍 on a version: Operations drafts the WordPress post and the Slack message; "post it" goes on the to-do (by hand). */
export async function likeBrainstormAction(formData: FormData): Promise<void> {
  const l = await leagueOr404(field(formData, "league"));
  const key = field(formData, "key");
  const hit = await found(l.id, formData);
  if (!hit) back(l.id, key, "bad", "That idea is no longer in tonight's brainstorm; nothing was drafted.");
  const r = await likeBrainstormVersion(db(), { leagueId: l.id, snap: hit.snap, idea: hit.idea, version: hit.version, season: nbaSeasonOf(hit.snap.date) });
  back(l.id, key, r.ok ? "good" : "bad", r.text);
}

/** 👎 with one reason: tomorrow's ideas follow it. */
export async function dislikeBrainstormAction(formData: FormData): Promise<void> {
  const l = await leagueOr404(field(formData, "league"));
  const key = field(formData, "key");
  const reason = field(formData, "reason");
  const hit = await found(l.id, formData);
  if (!hit) back(l.id, key, "bad", "That idea is no longer in tonight's brainstorm.");
  if (!isReason(reason)) back(l.id, key, "bad", "Pick a reason.");
  // "Wrong player" names one of the players in the idea's versions, never free text.
  const player = field(formData, "player");
  const named = new Set(hit.idea.versions.flatMap((v) => [...v.giveNames, ...v.getNames]));
  if (reason === "wrong-player" && !named.has(player)) back(l.id, key, "bad", "Pick the player who is wrong for this one.");
  const r = await reactToBrainstorm(db(), { leagueId: l.id, snap: hit.snap, idea: hit.idea, reason, ...(reason === "wrong-player" ? { player } : {}) });
  back(l.id, key, r.ok ? "good" : "bad", r.text);
}
