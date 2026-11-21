import type { Metadata } from "next";
import type { ReactNode } from "react";
import { NavLinks } from "@/components/NavLinks";
import "./globals.css";

export const metadata: Metadata = {
  title: "Fantasy Autopilot",
  // The home-screen app (docs/NOTIFICATIONS-APP.md step 2): its icon and name on an iPhone, full screen.
  icons: { apple: "/icons/apple-touch-icon.png", icon: "/icons/icon-192.png" },
  appleWebApp: { capable: true, title: "Autopilot", statusBarStyle: "black" },
};
export const viewport = { width: "device-width", initialScale: 1, themeColor: "#060A13" };

const NAV = [
  { href: "/app", label: "Today" },
  { href: "/", label: "Home" },
  { href: "/inbox", label: "Inbox" },
  { href: "/activity", label: "Activity" },
  { href: "/exceptions", label: "Exceptions" },
  { href: "/system", label: "System" },
];

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:ital,wght@0,400..900;1,700..900&family=Inter:wght@400;500;600;700;800&display=swap" />
      </head>
      <body>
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
        {children}
      </body>
    </html>
  );
}
