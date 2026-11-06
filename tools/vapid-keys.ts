/**
 * The app's web push keys (notifications step 2, docs/NOTIFICATIONS-APP.md; docs/SETUP.md §14). Run once, on Kyle's own
 * PC, never in a chat: the private key is a secret. The same pair goes on Trigger.dev (the worker sends) and Vercel (the
 * phone signs up with the public key; the site's test push signs with the private one).
 *   pnpm vapid:keys
 */
import { newVapidKeys } from "@fa/notify";

const k = newVapidKeys();
console.log("Paste each into Trigger.dev (Production env vars) and Vercel (Production env vars), then redeploy both:\n");
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${k.privateKey}`);
console.log("\nThe private key is a secret: do not paste it into a chat.");
