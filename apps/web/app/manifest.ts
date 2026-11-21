import type { MetadataRoute } from "next";

/**
 * The site as a home-screen app (notifications step 2, Kyle Nov 5 2026; docs/NOTIFICATIONS-APP.md): Safari → Share →
 * Add to Home Screen gives it this name and icon, full screen, opening on the team pages (`/app`, a tab per team; Kyle,
 * Nov 21 2026: it was the inbox). The `id` stays, so it is the same app. iPhone web push needs it there.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/inbox",
    name: "Fantasy Autopilot",
    short_name: "Autopilot",
    description: "Kyle's fantasy teams: a page per team, the inbox and every league.",
    start_url: "/app",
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
