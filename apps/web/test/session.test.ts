import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { safeBack } from "../lib/flash";
import { safeNext, sessionValue, sitePath, validSession } from "../lib/session";

describe("session cookie check", () => {
  const secret = "short-pw";
  it("matches the value the login page sets (auth.ts HMAC)", async () => {
    expect(await sessionValue(secret)).toBe(createHmac("sha256", secret).update("session-v1").digest("hex"));
  });
  it("accepts only the signed value", async () => {
    expect(await validSession(await sessionValue(secret), secret)).toBe(true);
    expect(await validSession("anything", secret)).toBe(false);
    expect(await validSession(await sessionValue("other"), secret)).toBe(false);
    expect(await validSession("", secret)).toBe(false);
    expect(await validSession(undefined, secret)).toBe(false);
  });
  it("signs nobody in without SITE_SECRET", async () => {
    expect(await validSession(await sessionValue(secret), undefined)).toBe(false);
    expect(await validSession(await sessionValue(secret), "")).toBe(false);
  });
});

describe("safeNext", () => {
  it("keeps paths on this site and drops other hosts", () => {
    expect(safeNext("/trades")).toBe("/trades");
    expect(safeNext("")).toBe("/");
    expect(safeNext(undefined)).toBe("/");
    expect(safeNext("https://evil.example")).toBe("/");
    expect(safeNext("//evil.example")).toBe("/");
    expect(safeNext("/\\evil.example")).toBe("/");
  });
});

// Every way a "next" or "back" value could leave the site once a browser reads it as a Location (audit BUG-011).
const ESCAPES = [
  "/\t/evil.example", // a tab: URL parsing drops it, leaving "//evil.example"
  "/\n/evil.example",
  "/\r//evil.example",
  "\t//evil.example",
  "/\u0000/evil.example",
  "/\u007f/evil.example",
  "/.//evil.example", // normalises to "//evil.example"
  "/./\\evil.example",
  "/\\/evil.example",
  "//evil.example",
  "///evil.example",
  "https://evil.example",
  "javascript:alert(1)",
  "evil.example",
];

describe("open redirects through next= and back= (audit BUG-011)", () => {
  it("never lets a sign-in land on another host", () => {
    for (const x of ESCAPES) expect(safeNext(x), JSON.stringify(x)).toBe("/");
    // What a browser does with the old checks' survivor: resolved against the site, it lands on another host.
    expect(new URL("/\t/evil.example", "https://fa.example").host).toBe("evil.example");
  });
  it("never lets a form send Kyle to another host", () => {
    for (const x of ESCAPES) expect(safeBack(x, "/l/hawks"), JSON.stringify(x)).toBe("/l/hawks");
  });
  it("keeps real paths, normalised, with the query and fragment for next and without them for back", () => {
    expect(safeNext("/l/hawks/trades?team=t1#grade")).toBe("/l/hawks/trades?team=t1#grade");
    expect(safeNext("/l/hawks/../hypeseason")).toBe("/l/hypeseason");
    expect(safeNext("/l/hawks/./league")).toBe("/l/hawks/league");
    expect(safeBack("/l/hawks/trades?team=t1#grade")).toBe("/l/hawks/trades");
    expect(safeBack("/")).toBe("/");
    // Whatever comes back resolves on the site's own origin.
    for (const x of ["/trades", "/l/hawks/../../x", "/a b"]) {
      const out = safeNext(x);
      expect(new URL(out, "https://fa.example").origin).toBe("https://fa.example");
      expect(out.startsWith("//")).toBe(false);
    }
    expect(sitePath(42)).toBeUndefined();
  });
});
