// Not a "use server" module (audit, Dec 1 2026): every form posts to /api/act/<name>, which checks the session and the
// origin before it calls these. As server actions they were also reachable by a POST to the public /login path with
// an action id, with no session check of their own. Sign-in's own action is the only server action (app/login).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { type LeagueSettings, RegistryError, ScanError, SettingsError, clearPause, createScan, deleteScan, editPreferences, isActionType, leagues, listScans, noticeGroups, pause, readRegistry, settingsInForce, updateLadder, updateNotifyGroups, updateRegistry, updateScan } from "@fa/db";
import { eq } from "drizzle-orm";
import { myRoster } from "@/lib/data";
import { db } from "@/lib/db";
import { ladderTypes, parseLadderForm, pauseTypes } from "@/lib/ladder-form";
import { parsePreferencesForm } from "@/lib/preferences-form";
import { parseScanForm, sameScan } from "@/lib/scan-form";
import { parseNotifyForm } from "@/lib/notify-form";
import { isEmptyEdit, parseSettingsForm } from "@/lib/settings-form";

const SITE_ACTOR = "kyle:site";

async function leagueFrom(formData: FormData) {
  const id = String(formData.get("league") ?? "");
  const l = (await readRegistry(db())).find((x) => x.id === id);
  if (!l) redirect(`/?flash=${encodeURIComponent("That league is not in the database.")}&tone=bad`);
  return l;
}

const back = (id: string, q: string) => `/l/${encodeURIComponent(id)}/settings?${q}`;
const failed = (id: string, e: unknown): never => {
  if (e instanceof SettingsError || e instanceof RegistryError || e instanceof ScanError) redirect(back(id, `error=${encodeURIComponent(e.message)}`));
  throw e;
};
function done(id: string, what: string): never {
  revalidatePath(`/l/${id}`, "layout");
  revalidatePath("/");
  redirect(back(id, `saved=${what}`));
}

async function storedSettings(id: string): Promise<LeagueSettings> {
  const [row] = await db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, id));
  return (row?.settings ?? {}) as LeagueSettings;
}

/** Save the league's name, team names and waiver alert (the site-editable registry keys). The middleware has checked the sign-in. */
export async function saveLeagueSettings(formData: FormData): Promise<void> {
  const l = await leagueFrom(formData);
  if (!l.registry) redirect(back(l.id, `error=${encodeURIComponent("This league has no registry yet: run Set up database first.")}`));
  const edit = parseSettingsForm(formData, { name: l.name, teamNames: l.registry.teamNames, waiverAlert: l.registry.waivers?.alert }, { waivers: l.sport === "nfl" });
  if (isEmptyEdit(edit)) redirect(back(l.id, "saved=none"));
  try {
    await updateRegistry(db(), l.id, edit, SITE_ACTOR);
  } catch (e) {
    failed(l.id, e);
  }
  done(l.id, "1");
}

/** Set move types' levels, up to Approve (Kyle, Oct 27 2026); the levels compared are the ones in force. */
export async function saveLadder(formData: FormData): Promise<void> {
  const l = await leagueFrom(formData);
  const { settings } = await settingsInForce(db(), l.id);
  const changes = parseLadderForm(formData, settings.automation ?? {}, ladderTypes(l.sport));
  if (!Object.keys(changes).length) redirect(back(l.id, "saved=none"));
  try {
    await updateLadder(db(), l.id, changes, SITE_ACTOR);
  } catch (e) {
    failed(l.id, e);
  }
  done(l.id, "ladder");
}

/**
 * Pause the whole league or one move type: no plan alerts for it and no executor runs it until it is unpaused. A double
 * tap pauses once (`@fa/db` pause returns the active pause of the same scope; audit BUG-200).
 */
export async function pauseMoves(formData: FormData): Promise<void> {
  const l = await leagueFrom(formData);
  const scope = String(formData.get("scope") ?? "");
  if (scope && (!isActionType(scope) || !pauseTypes(l.sport).includes(scope))) redirect(back(l.id, `error=${encodeURIComponent("Pick the whole league or one of its move types.")}`));
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 200) || "paused on the site";
  await pause(db(), { leagueId: l.id, actionType: scope && isActionType(scope) ? scope : undefined, reason, createdBy: SITE_ACTOR });
  done(l.id, "paused");
}

/** Unpause one of the pauses this league's page lists (its own or a global one); "Nothing changed" when it was not active (audit BUG-200). */
export async function unpauseMoves(formData: FormData): Promise<void> {
  const l = await leagueFrom(formData);
  const id = String(formData.get("pause") ?? "");
  const cleared = id ? await clearPause(db(), id, { leagueId: l.id }) : false;
  done(l.id, cleared ? "unpaused" : "none");
}

/** Protected players, hidden pickup positions, the two margins and the trade notes (NFL leagues). */
export async function savePreferences(formData: FormData): Promise<void> {
  const l = await leagueFrom(formData);
  const roster = await myRoster(l.id, l.registry?.myTeam);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
  let changed = false;
  try {
    // The form is read against the settings as stored at the write, under the lock: a 👎 tapped while this page was
    // open is kept, not overwritten by the list the page was drawn from (audit BUG-146).
    ({ changed } = await editPreferences(
      db(),
      l.id,
      (s) => {
        const candidates = new Map([...roster.map((p) => [p.id, p.name] as const), ...(s.protectedPlayers ?? []).map((p) => [p.id, p.name] as const)]);
        return parsePreferencesForm(
          formData,
          { protectedPlayers: s.protectedPlayers ?? [], hiddenPickupPositions: s.hiddenPickupPositions ?? [], declinedTrades: s.declinedTrades ?? [], pendingTrades: s.pendingTrades ?? [], valuableMargin: s.valuableMargin, stashMargin: s.stashMargin },
          candidates,
          today,
        );
      },
      SITE_ACTOR,
    ));
  } catch (e) {
    failed(l.id, e);
  }
  if (!changed) redirect(back(l.id, "saved=none"));
  done(l.id, "prefs");
}

/** Add a custom scan (Kyle, Oct 29 2026: scans are set on the site; NFL leagues). */
export async function addScan(formData: FormData): Promise<void> {
  const l = await leagueFrom(formData);
  if (l.sport !== "nfl") redirect(back(l.id, `error=${encodeURIComponent("Scans are for NFL leagues.")}`));
  try {
    const scan = parseScanForm(formData);
    // A double tap (or the same scan again) adds nothing: this league already has it.
    if (!(await listScans(db(), l.id)).some((s) => sameScan(s, scan))) await createScan(db(), { leagueId: l.id, ...scan, by: SITE_ACTOR });
  } catch (e) {
    failed(l.id, e);
  }
  done(l.id, "scan");
}

/** Turn a scan on or off, or delete it; only a scan of this league. */
export async function changeScan(formData: FormData): Promise<void> {
  const l = await leagueFrom(formData);
  const id = String(formData.get("scan") ?? "");
  const what = String(formData.get("what") ?? "");
  if (!(await listScans(db(), l.id)).some((s) => s.id === id)) redirect(back(l.id, `error=${encodeURIComponent("That scan is not in this league any more.")}`));
  if (what === "delete") {
    await deleteScan(db(), id);
    done(l.id, "scan-deleted");
  }
  // Only the three words the page's buttons send: anything else used to read as "turn it off" (audit, Dec 1 2026).
  if (what !== "on" && what !== "off") redirect(back(l.id, `error=${encodeURIComponent("That scan change was not understood; nothing changed.")}`));
  await updateScan(db(), id, { enabled: what === "on" });
  done(l.id, what === "on" ? "scan-on" : "scan-off");
}

/**
 * Which groups of pushes ring for this league and which only land in the inbox (Kyle, Nov 5 2026;
 * docs/NOTIFICATIONS-APP.md). The jobs read it at each push; Set up database never touches it.
 */
export async function saveNotifications(formData: FormData): Promise<void> {
  const l = await leagueFrom(formData);
  const changes = parseNotifyForm(formData, noticeGroups(await storedSettings(l.id)));
  if (!Object.keys(changes).length) redirect(back(l.id, "saved=none"));
  try {
    await updateNotifyGroups(db(), l.id, changes);
  } catch (e) {
    failed(l.id, e);
  }
  done(l.id, "notify");
}
