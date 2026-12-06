/**
 * The `/api/act/<name>` route itself (lib/act.ts behind it), with a stand-in registry: a button's post comes back as a
 * 303 to the page the action names, and another site's post as a 403.
 */
import { NextRequest } from "next/server";
import { redirect } from "next/navigation";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sessionValue } from "../lib/session";

const taps: unknown[] = [];
vi.mock("@/lib/taps", () => ({ recordTap: async (t: unknown) => void taps.push(t) }));
vi.mock("@/lib/act-registry", () => ({
  FORM_ACTIONS: {
    decideMove: async (f: FormData) => redirect(`/?flash=${encodeURIComponent(`Approved ${String(f.get("id"))}.`)}&tone=good`),
  },
}));
const { POST } = await import("../app/api/act/[name]/route");

const SECRET = "test-site-secret";
const cookie = `fa_session=${await sessionValue(SECRET)}`;
beforeAll(() => vi.stubEnv("SITE_SECRET", SECRET));
afterAll(() => vi.unstubAllEnvs());

const post = (name: string, origin: string, fields: Record<string, string>) => {
  const body = new URLSearchParams(fields);
  const req = new NextRequest(`https://fa.example.com/api/act/${name}`, { method: "POST", body, headers: { origin, cookie, "content-type": "application/x-www-form-urlencoded", host: "fa.example.com" } });
  return POST(req, { params: Promise.resolve({ name }) });
};

describe("/api/act/<name>", () => {
  it("runs the action and answers a 303 to the page it names, so the browser loads it with a GET", async () => {
    const res = await post("decideMove", "https://fa.example.com", { id: "a1", decision: "approve", back: "/" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://fa.example.com/?flash=Approved%20a1.&tone=good");
    // The tap trail (lib/taps.ts) has the tap and what came of it.
    expect(taps.at(-1)).toMatchObject({ name: "decideMove", outcome: "ran", back: "/" });
  });
  it("answers an unknown button with a reload request, and another site's post with a 403", async () => {
    const old = await post("someOldAction", "https://fa.example.com", { back: "/l/hawks" });
    expect(old.status).toBe(303);
    expect(old.headers.get("location")).toMatch(/^https:\/\/fa\.example\.com\/l\/hawks\?flash=That\+button\+is\+from\+an\+older\+version/);
    const evil = await post("decideMove", "https://evil.example", { id: "a1", decision: "approve" });
    expect(evil.status).toBe(403);
    expect(taps.slice(-2)).toMatchObject([{ name: "someOldAction", outcome: "unknown-action" }, { name: "decideMove", outcome: "refused" }]);
  });
  it("answers a body that is not a form with a 400, not a 500 (audit BUG-202)", async () => {
    const req = new NextRequest("https://fa.example.com/api/act/decideMove", { method: "POST", body: "--x\r\nnot a form", headers: { origin: "https://fa.example.com", cookie, "content-type": "multipart/form-data", host: "fa.example.com" } });
    const res = await POST(req, { params: Promise.resolve({ name: "decideMove" }) });
    expect(res.status).toBe(400);
  });
});
