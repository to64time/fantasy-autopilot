import type { MetadataRoute } from "next";

/**
 * The site as a home-screen app (notifications step 2, Kyle Nov 5 2026; docs/NOTIFICATIONS-APP.md): Safari → Share →
 * Add to Home Screen gives it this name and icon, full screen, opening on the team pages (`/app`, a tab per team; Kyle,
 * Nov 21 2026: it was the inbox). The `id` stays, so it is the same app. iPhone web push needs it there.
 */
/** The app's first tab (lib/today.ts `tabOrder`: the Hawks first; `test/app-start.test.ts` keeps the two in step). */
export const APP_START_LEAGUE = "hawks";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/inbox",
    name: "Fantasy Autopilot",
    short_name: "Autopilot",
    description: "Kyle's fantasy teams: a page per team, the inbox and every league.",
    // The first team's page itself (audit O-06): `/app` only read the registry and redirected there, a second request
    // (and on a cold function a second cold start) on every open. `/app` still redirects, for old installs.
    start_url: `/app/${APP_START_LEAGUE}`,
    scope: "/",
    display: "standalone",
    background_color: "#0B1220",
    theme_color: "#060A13",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
