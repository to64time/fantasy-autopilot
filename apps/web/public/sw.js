/*
 * The home-screen app's service worker (notifications step 2, Kyle Nov 5 2026; docs/NOTIFICATIONS-APP.md). It shows
 * each push (iOS shows the title and text, no buttons), sets the icon's badge to what waits on Kyle, and on a tap opens
 * the push's page (/n/<id>: the inbox row, read, then its own page) in the app. Nothing is cached: the site is live.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Fantasy Autopilot", body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "Fantasy Autopilot";
  const url = typeof data.url === "string" && data.url.startsWith("/") && !data.url.startsWith("//") ? data.url : "/inbox";
  const work = [
    self.registration.showNotification(title, {
      body: data.body || "",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { url },
      ...(data.tag ? { tag: data.tag, renotify: true } : {}),
    }),
  ];
  if (typeof data.badge === "number" && "setAppBadge" in self.navigator) {
    work.push(data.badge > 0 ? self.navigator.setAppBadge(data.badge) : self.navigator.clearAppBadge());
  }
  event.waitUntil(Promise.all(work).catch(() => undefined));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/inbox", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (win) return win.navigate(url).then((w) => (w || win).focus());
      return self.clients.openWindow(url);
    }),
  );
});
