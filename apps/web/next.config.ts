import type { NextConfig } from "next";

/**
 * Headers on every response (audit S-11, Dec 17 2026): no other site may frame a page, no address leaves the site in
 * a Referer, no content sniffing. The Referer stays on for the site's own requests (`same-origin`): the sign-in gate
 * reads it to bring Kyle back to the page a button was on (lib/sign-in.ts). An approval link sends none at all. The Content-Security-Policy holds only the parts that cannot break a page (framing, `<base>`,
 * plugins); the fonts are the site's own files since Dec 17 2026 (audit O-05), and a script and style policy still
 * waits for a nonce for Next's inline scripts.
 */
export const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
];
/** An approval link and a button's answer are never kept by a browser or a cache (the routes set it too). */
const NO_STORE = [{ key: "Cache-Control", value: "no-store" }];

const config: NextConfig = {
  transpilePackages: ["@fa/autopilot", "@fa/core", "@fa/db", "@fa/notify", "@fa/decisions", "@fa/rules", "@fa/connector-manual", "@fa/planner", "@fa/players"],
  serverExternalPackages: ["postgres", "@electric-sql/pglite"],
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      { source: "/a/:token", headers: [...NO_STORE, { key: "Referrer-Policy", value: "no-referrer" }] },
      { source: "/api/act/:name", headers: NO_STORE },
    ];
  },
};
export default config;
