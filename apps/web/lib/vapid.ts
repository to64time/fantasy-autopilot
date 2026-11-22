import { vapidKeysFrom } from "@fa/notify";

/**
 * The app's web push keys on the site (docs/NOTIFICATIONS-APP.md step 2): the same pair as the worker's, by the same
 * rule (`@fa/notify` `vapidKeysFrom`): VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY when both are set on Vercel, otherwise the
 * pair derived from APPROVAL_SECRET, which Vercel and Trigger.dev already share. The public half goes to the phone when
 * it signs up; the private half signs the test push. Undefined with neither.
 */
export const SITE_URL = "https://fantasy-autopilot-nine.vercel.app";

export function siteVapid(env: Readonly<Record<string, string | undefined>> = process.env): { publicKey: string; privateKey: string; subject: string } | undefined {
  return vapidKeysFrom(env, SITE_URL);
}

/** A short name for a phone from its browser's user agent. */
export function deviceName(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android phone";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows PC";
  return "This device";
}
