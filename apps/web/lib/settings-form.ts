/**
 * The league Settings form → a registry edit (`@fa/db` updateRegistry checks every value again). Pure, so tested
 * without a page. Only what changed is sent, so saving the form untouched writes nothing but the edit stamp.
 */
import type { RegistryEdit } from "@fa/db";

export interface FormSource {
  get(name: string): FormDataEntryValue | null;
}

export function parseSettingsForm(form: FormSource, current: { name: string; teamNames: Record<string, string>; waiverAlert?: { day: string; time: string } }, opts: { waivers: boolean }): RegistryEdit {
  const edit: RegistryEdit = {};
  const name = String(form.get("name") ?? "").trim();
  if (name && name !== current.name) edit.name = name;
  const names: Record<string, string> = {};
  for (const [team, was] of Object.entries(current.teamNames)) {
    const v = form.get(`team-${team}`);
    if (v === null) continue;
    const s = String(v).trim();
    if (s !== was) names[team] = s;
  }
  if (Object.keys(names).length) edit.teamNames = names;
  if (opts.waivers) {
    if (form.get("waiver-off") === "on") {
      if (current.waiverAlert) edit.waiverAlert = null;
    } else {
      const day = String(form.get("waiver-day") ?? "");
      const time = String(form.get("waiver-time") ?? "");
      if (day && time && (day !== current.waiverAlert?.day || time !== current.waiverAlert?.time)) edit.waiverAlert = { day, time };
    }
  }
  return edit;
}

/** True when the edit changes nothing. */
export function isEmptyEdit(e: RegistryEdit): boolean {
  return e.name === undefined && e.teamNames === undefined && e.waiverAlert === undefined;
}
