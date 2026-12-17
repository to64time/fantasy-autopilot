import type { Metadata } from "next";
import { Archivo, Inter } from "next/font/google";
import type { ReactNode } from "react";
import { NavLinks } from "@/components/NavLinks";
import { PendingButtons } from "@/components/PendingButtons";
import { mayRenderPage } from "@/lib/auth";
import "./globals.css";

export const metadata: Metadata = {
  title: "Fantasy Autopilot",
  // The home-screen app (docs/NOTIFICATIONS-APP.md step 2): its icon and name on an iPhone, full screen.
  icons: { apple: "/icons/apple-touch-icon.png", icon: "/icons/icon-192.png" },
  appleWebApp: { capable: true, title: "Autopilot", statusBarStyle: "black" },
};
/**
 * The two fonts are served by the site itself (audit O-05): `next/font` downloads them when the site is built and
 * serves them with the page's own files, so a page load asks Google for nothing (no blocking stylesheet, no
 * connection to two more hosts). Both are variable fonts, so every weight the stylesheet uses is in one file each
 * (Archivo's italic is a second). globals.css reads them through `--font-archivo` and `--font-inter`.
 */
const archivo = Archivo({ subsets: ["latin"], style: ["normal", "italic"], display: "swap", variable: "--font-archivo" });
const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });

export const viewport = { width: "device-width", initialScale: 1, themeColor: "#060A13" };

const NAV = [
  { href: "/app", label: "Today" },
  { href: "/", label: "Home" },
  { href: "/inbox", label: "Inbox" },
  { href: "/activity", label: "Activity" },
  { href: "/exceptions", label: "Exceptions" },
  { href: "/system", label: "System" },
];

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The proxy sends a signed-out visitor to the sign-in page before this runs; this is the second check (audit H-06),
  // so a mistake in the proxy's path list never shows a page. `children` is only rendered when it is returned.
  const allowed = await mayRenderPage();
  return (
    <html lang="en" className={`${archivo.variable} ${inter.variable}`}>
      <body>
        <a className="skip" href="#content">Skip to content</a>
        <PendingButtons />
        <header className="topbar">
          <div className="wrap">
            <a className="brand" href="/">
              <svg width="26" height="26" viewBox="0 0 26 26" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="2" y="2" width="22" height="22" rx="4" /><path d="M7 17l4-5 3 3 5-7" /></svg>
              <span>Fantasy Autopilot</span>
            </a>
            <nav aria-label="Main" className="topnav">
              <NavLinks className="navlink" links={NAV} />
            </nav>
          </div>
        </header>
        <div id="content">
          {allowed ? children : <main className="wrap"><p className="flash bad" role="alert">You are signed out. <a href="/login">Sign in</a> to see this page.</p></main>}
        </div>
      </body>
    </html>
  );
}
