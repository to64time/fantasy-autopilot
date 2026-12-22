"use client";
import { useEffect, useState } from "react";

/** The VAPID public key as the browser wants it. */
function keyBytes(base64url: string): Uint8Array {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

type State = "checking" | "no-keys" | "unsupported" | "add-to-home" | "denied" | "off" | "on" | "working" | "error";

/**
 * "Turn on notifications on this iPhone" (docs/NOTIFICATIONS-APP.md step 2). iOS gives web push only to a site added
 * to the Home Screen and opened from its icon, and asks only after a tap: so this says what is missing, registers the
 * service worker, and on the tap asks iOS, subscribes, and stores the subscription on the site.
 */
/** SHA-256 of a string as hex, the browser's way (matches the site's `endpointHash`). */
async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * `activeHashes`: the hashes of the endpoints the site holds as on (undefined when it could not read them). A phone
 * whose browser holds a subscription the site does not (turned off on this page, or its sign-up never stored) is "off"
 * with the button, so it can be signed up again (audit, Dec 1 2026: it read "on" with no button, and no push came).
 */
export function EnablePush({ vapidPublicKey, activeHashes }: { vapidPublicKey?: string; activeHashes?: readonly string[] }) {
  const [state, setState] = useState<State>("checking");
  const [note, setNote] = useState("");
  useEffect(() => {
    (async () => {
      if (!vapidPublicKey) return setState("no-keys");
      const ios = /iPhone|iPad/.test(navigator.userAgent);
      const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
      // iOS gives push only to the Home Screen app: a Safari tab is told to add it first, whatever it reports.
      if (ios && !standalone) return setState("add-to-home");
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) return setState("unsupported");
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      if (Notification.permission === "denied") return setState("denied");
      const sub = await reg.pushManager.getSubscription();
      if (!sub || Notification.permission !== "granted") return setState("off");
      if (activeHashes && !activeHashes.includes(await sha256Hex(sub.endpoint))) {
        setNote("It was turned off here, or its sign-up never reached the site: turn it on again.");
        return setState("off");
      }
      setState("on");
    })().catch((e: unknown) => {
      setNote((e as Error).message);
      setState("error");
    });
  }, [vapidPublicKey, activeHashes]);

  async function turnOn() {
    setState("working");
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return setState(permission === "denied" ? "denied" : "off");
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(vapidPublicKey!) as BufferSource }));
      const res = await fetch("/api/push/subscribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
      const out = (await res.json().catch(() => ({ ok: false, error: "the site did not answer (signed out?)" }))) as { ok: boolean; error?: string; device?: string };
      if (!out.ok) throw new Error(out.error ?? "not saved");
      setNote(`Signed up as ${out.device ?? "this phone"}. Send yourself a test below.`);
      setState("on");
      window.location.reload();
    } catch (e) {
      setNote((e as Error).message);
      setState("error");
    }
  }

  const say: Record<State, string> = {
    checking: "Checking this phone…",
    "no-keys": "The app's push keys are not set on the site yet (docs/SETUP.md §14). Until then Slack and ntfy ring as before.",
    unsupported: "This browser cannot get the app's notifications. On an iPhone: open the site in Safari, then Share → Add to Home Screen.",
    "add-to-home": "First add the site to your Home Screen: Share → Add to Home Screen, then open it from the new Autopilot icon and come back here.",
    denied: "Notifications are off for this app: iPhone Settings → Notifications → Autopilot → Allow Notifications.",
    off: "This phone is not signed up yet.",
    on: "This phone gets the app's notifications.",
    working: "Asking iOS…",
    error: "That did not work",
  };
  return (
    <div className="stack-sm">
      <p className="ink2">{say[state]}{state === "error" && note ? `: ${note}` : (state === "on" || state === "off") && note ? ` ${note}` : ""}</p>
      {state === "off" || state === "error" ? (
        <div className="row">
          <button type="button" className="btn go" onClick={() => void turnOn()}>Turn on notifications on this iPhone</button>
        </div>
      ) : null}
    </div>
  );
}

/** The app icon's number (what waits on Kyle), set whenever a page that knows it opens. */
export function AppBadge({ count }: { count?: number }) {
  useEffect(() => {
    if (count === undefined) return;
    const nav = navigator as unknown as { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    (count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.())?.catch(() => undefined);
  }, [count]);
  return null;
}
