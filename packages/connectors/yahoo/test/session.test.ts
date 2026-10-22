import { describe, expect, it } from "vitest";
import { type SessionState, lostSignInCookies, openSession, sealSession, yahooCookieCount, yahooOnly } from "../src/index";

const key = "k".repeat(16) + "0123456789abcdef";
const state: SessionState = {
  cookies: [
    { name: "T", value: "z=abc", domain: ".yahoo.com", path: "/", expires: 1_800_000_000, httpOnly: true, secure: true, sameSite: "Lax" },
    { name: "A1", value: "d=xyz", domain: ".football.fantasysports.yahoo.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "None" },
    { name: "other", value: "1", domain: "example.com", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" },
  ],
  origins: [],
};

describe("sealed browser session", () => {
  it("round-trips with the key, and the sealed text shows none of the cookie values", () => {
    const sealed = sealSession(state, key);
    expect(sealed.startsWith("v1.")).toBe(true);
    // The values must not survive in the bytes (the base64 text itself is random and can spell anything).
    const bytes = Buffer.from(sealed.slice(3), "base64").toString("latin1");
    for (const plain of ["z=abc", "d=xyz", "yahoo.com", '"cookies"']) expect(bytes).not.toContain(plain);
    expect(openSession(sealed, key)).toEqual(state);
    expect(sealSession(state, key)).not.toBe(sealed);
  });
  it("refuses a wrong key, a changed text and a short key", () => {
    const sealed = sealSession(state, key);
    expect(() => openSession(sealed, key.replace("k", "j"))).toThrow();
    const raw = Buffer.from(sealed.slice(3), "base64");
    raw[raw.length - 1]! ^= 1;
    expect(() => openSession(`v1.${raw.toString("base64")}`, key)).toThrow();
    expect(() => sealSession(state, "short")).toThrow(/32\+ random characters/);
    expect(() => openSession(sealed, undefined)).toThrow(/YAHOO_SESSION_KEY/);
  });
  it("counts the Yahoo cookies, and an export keeps only Yahoo's cookies and storage", () => {
    expect(yahooCookieCount(state)).toBe(2);
    const mixed: SessionState = {
      cookies: [...state.cookies, { ...state.cookies[2]!, domain: ".notyahoo.com" }],
      origins: [{ origin: "https://football.fantasysports.yahoo.com", localStorage: [{ name: "a", value: "1" }] }, { origin: "https://mail.example.com", localStorage: [] }],
    };
    const only = yahooOnly(mixed);
    expect(only.cookies.map((c) => c.domain)).toEqual([".yahoo.com", ".football.fantasysports.yahoo.com"]);
    expect(only.origins.map((o) => o.origin)).toEqual(["https://football.fantasysports.yahoo.com"]);
  });
  it("keeps nothing of Yahoo Mail (Kyle's main email), only the fantasy, sports and sign-in hosts' storage", () => {
    const withMail: SessionState = {
      cookies: [...state.cookies, { ...state.cookies[0]!, name: "mailpref", domain: "mail.yahoo.com" }, { ...state.cookies[0]!, name: "m", domain: ".mail.yahoo.com" }],
      origins: ["https://mail.yahoo.com", "https://login.yahoo.com", "https://www.yahoo.com", "https://news.yahoo.com", "https://basketball.fantasysports.yahoo.com"].map((origin) => ({ origin, localStorage: [{ name: "x", value: "1" }] })),
    };
    const only = yahooOnly(withMail);
    expect(only.cookies.map((c) => c.name)).toEqual(["T", "A1"]);
    expect(only.origins.map((o) => o.origin)).toEqual(["https://login.yahoo.com", "https://www.yahoo.com", "https://basketball.fantasysports.yahoo.com"]);
  });
  it("tells when a pass signed the jar out: a sign-in cookie it had is gone", () => {
    const signedOut: SessionState = { ...state, cookies: state.cookies.filter((c) => c.name !== "T") };
    expect(lostSignInCookies(state, signedOut)).toBe(true);
    expect(lostSignInCookies(state, state)).toBe(false);
    expect(lostSignInCookies(signedOut, signedOut)).toBe(false); // nothing to lose
    expect(lostSignInCookies(state, { ...state, cookies: [...state.cookies.filter((c) => c.name !== "T"), { ...state.cookies[0]!, domain: "example.com" }] })).toBe(true);
  });
});
