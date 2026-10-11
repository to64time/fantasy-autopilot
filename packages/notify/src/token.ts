/**
 * Approval links: one signed, single-use, expiring token per button. The secret never leaves the
 * server; the token carries the action id, the decision and the expiry, and an HMAC over them.
 * Single use is enforced by the ledger (a second click finds the action no longer awaiting approval).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import type { ApprovalDecision } from "@fa/core";

export type Decision = ApprovalDecision;

export interface ApprovalToken {
  /** The first (or only) ledger action the button acts on. */
  actionId: string;
  /** Every action the button acts on when one alert covers several moves (the lineup and a stream, say); includes `actionId`. */
  actionIds?: string[];
  decision: Decision;
  expiresAt: number;
}

/** The ids a token acts on, `actionId` first, without duplicates. */
export function tokenActionIds(t: ApprovalToken): string[] {
  return [...new Set([t.actionId, ...(t.actionIds ?? [])])];
}

const enc = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const dec = (s: string) => Buffer.from(s, "base64url").toString("utf8");

export function signApproval(secret: string, t: ApprovalToken): string {
  const others = tokenActionIds(t).slice(1);
  const body = enc(JSON.stringify({ a: t.actionId, d: t.decision, e: t.expiresAt, ...(others.length ? { s: others } : {}) }));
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
  let parsed: { a: string; d: Decision; e: number; s?: unknown };
  try {
    parsed = JSON.parse(dec(body));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (typeof parsed.a !== "string" || !["approve", "reject", "done"].includes(parsed.d) || typeof parsed.e !== "number") return { ok: false, reason: "malformed" };
  if (parsed.s !== undefined && !(Array.isArray(parsed.s) && parsed.s.every((x) => typeof x === "string"))) return { ok: false, reason: "malformed" };
  if (parsed.e <= now.getTime()) return { ok: false, reason: "expired" };
  const others = (parsed.s as string[] | undefined) ?? [];
  return { ok: true, token: { actionId: parsed.a, ...(others.length ? { actionIds: [parsed.a, ...others] } : {}), decision: parsed.d, expiresAt: parsed.e } };
}
