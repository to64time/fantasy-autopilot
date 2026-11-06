/**
 * Settings → Notifications (Kyle, Nov 5 2026; docs/NOTIFICATIONS-APP.md): one select per group, `notify-<group>` =
 * ring | inbox. Only the groups whose value changed come back; an unknown value is left out.
 */
import { NOTICE_GROUPS, NOTICE_RINGS, type NoticeGroup, type NoticeRing } from "@fa/db";

export function parseNotifyForm(form: FormData, current: Readonly<Record<NoticeGroup, NoticeRing>>): Partial<Record<NoticeGroup, NoticeRing>> {
  const out: Partial<Record<NoticeGroup, NoticeRing>> = {};
  for (const g of NOTICE_GROUPS) {
    const v = form.get(`notify-${g}`);
    if (typeof v !== "string" || !(NOTICE_RINGS as readonly string[]).includes(v)) continue;
    if (v !== current[g]) out[g] = v as NoticeRing;
  }
  return out;
}
