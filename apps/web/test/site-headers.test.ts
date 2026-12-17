/**
 * The headers every response carries (audit S-11) and the site's database timeouts (audit R-22).
 */
import { describe, expect, it } from "vitest";
import config, { SECURITY_HEADERS } from "../next.config";
import { WEB_CONNECT_TIMEOUT_S, WEB_IDLE_TIMEOUT_S, webDatabaseUrl } from "../lib/db";

describe("security headers", () => {
  it("every path: no framing, no sniffing, no Referer to another site", async () => {
    const rules = await config.headers!();
    const all = rules.find((r) => r.source === "/:path*")!;
    expect(all.headers).toBe(SECURITY_HEADERS);
    const value = (key: string) => SECURITY_HEADERS.find((h) => h.key === key)?.value;
    expect(value("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(value("X-Frame-Options")).toBe("DENY");
    expect(value("X-Content-Type-Options")).toBe("nosniff");
    expect(value("Referrer-Policy")).toBe("same-origin");
  });
  it("an approval link and a button's answer are never stored, and the link sends no Referer", async () => {
    const rules = await config.headers!();
    for (const source of ["/a/:token", "/api/act/:name"]) expect(rules.find((r) => r.source === source)?.headers).toContainEqual({ key: "Cache-Control", value: "no-store" });
    expect(rules.find((r) => r.source === "/a/:token")?.headers).toContainEqual({ key: "Referrer-Policy", value: "no-referrer" });
  });
});

describe("webDatabaseUrl", () => {
  it("adds the idle and connect timeouts as driver options, keeping the rest of the address", () => {
    const u = new URL(webDatabaseUrl("postgres://user:p%40ss@db.example.com:6543/postgres?sslmode=require"));
    expect(u.searchParams.get("idle_timeout")).toBe(String(WEB_IDLE_TIMEOUT_S));
    expect(u.searchParams.get("connect_timeout")).toBe(String(WEB_CONNECT_TIMEOUT_S));
    expect(u.searchParams.get("sslmode")).toBe("require");
    expect(`${u.username}:${u.password}@${u.host}${u.pathname}`).toBe("user:p%40ss@db.example.com:6543/postgres");
  });
  it("keeps a value DATABASE_URL already sets, and leaves an address it cannot parse alone", () => {
    expect(new URL(webDatabaseUrl("postgres://u:p@h/db?idle_timeout=5")).searchParams.get("idle_timeout")).toBe("5");
    expect(webDatabaseUrl("not a url")).toBe("not a url");
  });
});
