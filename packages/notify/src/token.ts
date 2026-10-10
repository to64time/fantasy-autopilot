/**
 * Approval links: one signed, single-use, expiring token per button. The secret never leaves the
 * server; the token carries the action id, the decision and the expiry, and an HMAC over them.
 * Single use is enforced by the ledger (a second click finds the action no longer awaiting approval).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type Decision = "approve" | "reject" | "done";

export interface ApprovalToken {
  actionId: string;
  decision: Decision;
  expiresAt: number;
}

const enc = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const dec = (s: string) => Buffer.from(s, "base64url").toString("utf8");

export function signApproval(secret: string, t: ApprovalToken): string {
  const body = enc(JSON.stringify({ a: t.actionId, d: t.decision, e: t.expiresAt }));
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export type VerifyResult = { ok: true; token: ApprovalToken } | { ok: false; reason: "malformed" | "bad-signature" | "expired" };

export function verifyApproval(secret: string, token: string, now: Date = new Date()): VerifyResult {
  const [body, mac] = token.split(".");
  if (!body || !mac) return { ok: false, reason: "malformed" };
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "bad-signature" };
  let parsed: { a: string; d: Decision; e: number };
  try {
    parsed = JSON.parse(dec(body));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (typeof parsed.a !== "string" || !["approve", "reject", "done"].includes(parsed.d) || typeof parsed.e !== "number") return { ok: false, reason: "malformed" };
  if (parsed.e <= now.getTime()) return { ok: false, reason: "expired" };
  return { ok: true, token: { actionId: parsed.a, decision: parsed.d, expiresAt: parsed.e } };
}
