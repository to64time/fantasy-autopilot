import type { ReactNode } from "react";

export const metadata = { title: "Fantasy Autopilot" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0, background: "#0f1115", color: "#e8e8e8" }}>
        <nav style={{ display: "flex", gap: 16, padding: "12px 16px", borderBottom: "1px solid #2a2d35", fontSize: 14 }}>
          <a href="/" style={{ color: "#fff", fontWeight: 600 }}>Home</a>
          <a href="/team" style={{ color: "#ccc" }}>Team</a>
          <a href="/hawks" style={{ color: "#ccc" }}>Hawks</a>
          <a href="/matchup" style={{ color: "#ccc" }}>Matchup</a>
          <a href="/trades" style={{ color: "#ccc" }}>Trades</a>
          <a href="/exceptions" style={{ color: "#ccc" }}>Exceptions</a>
          <a href="/scorecard" style={{ color: "#ccc" }}>Scorecard</a>
          <a href="/activity" style={{ color: "#ccc" }}>Activity</a>
          <a href="/system" style={{ color: "#ccc" }}>System</a>
        </nav>
        <main style={{ padding: 16, maxWidth: 900, margin: "0 auto" }}>{children}</main>
      </body>
    </html>
  );
}
