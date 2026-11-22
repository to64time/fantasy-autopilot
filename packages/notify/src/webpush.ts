/**
 * The app's own web push (notifications step 2, Kyle Nov 5 2026; docs/NOTIFICATIONS-APP.md): one payload to every phone
 * signed up from the home-screen app, through the phone's own push service (Apple's for an iPhone), signed with the
 * site's VAPID keys. Free: no account, no paid key. The service worker (`apps/web/public/sw.js`) shows the payload.
 */
import { createECDH, hkdfSync } from "node:crypto";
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

/** The most the body may weigh as JSON, in UTF-8 bytes: with the title, the link and the encryption it stays under 4 KB. */
export const APP_BODY_BYTES = 3000;

/** The longest start of `text` whose JSON form weighs at most `maxBytes` in UTF-8 (never half a surrogate pair). */
function trimToBytes(text: string, maxBytes: number): string {
  const weight = (t: string) => Buffer.byteLength(JSON.stringify(t)) - 2;
  if (weight(text) <= maxBytes) return text;
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (weight(chars.slice(0, mid).join("")) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return chars.slice(0, lo).join("");
}

/**
 * The payload, kept under the push services' 4 KB limit: trimmed by its bytes, not its characters (audit BUG-104: a
 * bullet or an accented letter is 2-3 bytes, an emoji 4, so 1,500 characters could pass 4 KB and be refused with a 413).
 */
export function appPayload(p: AppPayload): string {
  return JSON.stringify({ ...p, title: trimToBytes(p.title.slice(0, 120), 360), body: trimToBytes(p.body.slice(0, 1500), APP_BODY_BYTES) });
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

/** The order of P-256: a private key is a scalar in [1, n-1]. */
const P256_N = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");

/**
 * The app's VAPID pair derived from a secret the site and the worker already share, APPROVAL_SECRET (Nov 21 2026: the
 * pasted pair never reached both sites, and Kyle: "do what ever is nessarcy to finsih this"). HKDF-SHA256 with its own
 * label, so the push key is a separate key from the approval links' HMAC key and neither reveals the other. The same
 * secret gives the same pair on Vercel and on Trigger.dev, so nothing is pasted. Rotating APPROVAL_SECRET changes the
 * pair: every phone then signs up again (Inbox → Phone notifications).
 */
export function vapidFromSecret(secret: string): { publicKey: string; privateKey: string } {
  if (!secret) throw new Error("vapidFromSecret: no secret");
  for (let i = 0; i < 8; i++) {
    const d = Buffer.from(hkdfSync("sha256", secret, "fantasy-autopilot", `web-push-vapid-p256-v1|${i}`, 32));
    const k = BigInt(`0x${d.toString("hex")}`);
    if (k === 0n || k >= P256_N) continue; // about 1 in 2^32: try the next label
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(d);
    return { publicKey: ecdh.getPublicKey().toString("base64url"), privateKey: d.toString("base64url") };
  }
  throw new Error("vapidFromSecret: no valid key in 8 tries");
}

/**
 * The keys in force, the same rule on the site and in the worker: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY when both are
 * set (a pair made with `pnpm vapid:keys` overrides), otherwise the pair derived from APPROVAL_SECRET; undefined with
 * neither. The subject is VAPID_SUBJECT, else APPROVAL_BASE_URL, else `site`.
 */
export function vapidKeysFrom(env: Readonly<Record<string, string | undefined>>, site: string): VapidKeys | undefined {
  const subject = env.VAPID_SUBJECT || env.APPROVAL_BASE_URL || site;
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject };
  if (env.APPROVAL_SECRET) return { ...vapidFromSecret(env.APPROVAL_SECRET), subject };
  return undefined;
}
