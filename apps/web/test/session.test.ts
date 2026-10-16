import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { safeNext, sessionValue, validSession } from "../lib/session";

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
