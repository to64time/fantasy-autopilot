/*
 * The home-screen app's service worker (notifications step 2, Kyle Nov 5 2026; docs/NOTIFICATIONS-APP.md). It shows
 * each push (iOS shows the title and text, no buttons), sets the icon's badge to what waits on Kyle, and on a tap opens
 * the push's page (/n/<id>: the inbox row, read, then its own page) in the app. Nothing is cached: the site is live.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** A push's page as a path on this site; anything that resolves to another origin ("//x", "/\\x", "https://x") is the inbox. */
function sitePath(raw) {
  if (typeof raw !== "string" || !raw.startsWith("/")) return "/inbox";
  try {
    const u = new URL(raw, self.location.origin);
    return u.origin === self.location.origin ? u.pathname + u.search + u.hash : "/inbox";
  } catch {
    return "/inbox";
  }
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Fantasy Autopilot", body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "Fantasy Autopilot";
  const url = sitePath(data.url);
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
  const url = new URL(sitePath(event.notification.data && event.notification.data.url), self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (!win) return self.clients.openWindow(url);
      // navigate() rejects on a window this worker does not control (one opened before it took over): the tap then
      // opened nothing. A new window is opened instead.
      return Promise.resolve()
        .then(() => win.navigate(url))
        .then((w) => (w || win).focus())
        .catch(() => self.clients.openWindow(url));
    }),
  );
});
