/**
 * The app's web push keys on the site (docs/NOTIFICATIONS-APP.md step 2): the same pair as the worker's, set on Vercel
 * as VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY. The public half goes to the phone when it signs up; the private half signs
 * the test push. Undefined until both are set.
 */
export const SITE_URL = "https://fantasy-autopilot-nine.vercel.app";

export function siteVapid(env: Readonly<Record<string, string | undefined>> = process.env): { publicKey: string; privateKey: string; subject: string } | undefined {
  const publicKey = env.VAPID_PUBLIC_KEY;
  const privateKey = env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return undefined;
  return { publicKey, privateKey, subject: env.VAPID_SUBJECT || env.APPROVAL_BASE_URL || SITE_URL };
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
