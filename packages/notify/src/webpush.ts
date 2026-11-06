/**
 * The app's own web push (notifications step 2, Kyle Nov 5 2026; docs/NOTIFICATIONS-APP.md): one payload to every phone
 * signed up from the home-screen app, through the phone's own push service (Apple's for an iPhone), signed with the
 * site's VAPID keys. Free: no account, no paid key. The service worker (`apps/web/public/sw.js`) shows the payload.
 */
import webpush from "web-push";

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  /** Who sends: the site's https address (a mailto: also works; Kyle's email is never used). */
  subject: string;
}

export interface AppSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** What the service worker shows: iOS shows the title and text only (no buttons); a tap opens `url`. */
export interface AppPayload {
  title: string;
  body: string;
  /** A path on the site: `/n/<id>` (the inbox row, which opens its page). */
  url: string;
  /** A newer push with the same tag replaces the older one on the lock screen. */
  tag?: string;
  /** The number on the app's icon: what waits on Kyle. */
  badge?: number;
}

export interface AppPushResult {
  id: string;
  ok: boolean;
  gone?: boolean;
  error?: string;
}

type SendFn = (sub: webpush.PushSubscription, payload: string, options: webpush.RequestOptions) => Promise<unknown>;

/** The payload, kept under the push services' 4 KB limit. */
export function appPayload(p: AppPayload): string {
  return JSON.stringify({ ...p, title: p.title.slice(0, 120), body: p.body.slice(0, 1500) });
}

/** Push to every phone; each answers on its own. A 404 / 410 means the phone dropped the subscription. */
export async function sendAppPush(vapid: VapidKeys, subs: readonly AppSubscription[], payload: AppPayload, send: SendFn = webpush.sendNotification): Promise<AppPushResult[]> {
  const body = appPayload(payload);
  const out: AppPushResult[] = [];
  for (const s of subs) {
    try {
      await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
        vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        TTL: 24 * 3600,
        urgency: "high",
        timeout: 10_000,
      });
      out.push({ id: s.id, ok: true });
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      out.push({ id: s.id, ok: false, gone: status === 404 || status === 410, error: `${status ? `${status} ` : ""}${(e as Error).message}`.slice(0, 300) });
    }
  }
  return out;
}

/** A fresh VAPID key pair (`pnpm vapid:keys`, run on Kyle's PC: the private key is a secret). */
export function newVapidKeys(): { publicKey: string; privateKey: string } {
  return webpush.generateVAPIDKeys();
}
