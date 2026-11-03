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

/**
 * The shortest key the links are signed with. An HMAC under an empty key is still an HMAC: with APPROVAL_SECRET unset
 * anyone could mint a token that verifies, so an empty or short key is refused here, in the library, rather than
 * trusted to every caller (audit BUG-040). SETUP asks for 32+ random characters; 16 is the floor that catches an unset,
 * blank or placeholder value without refusing a real one.
 */
export const MIN_APPROVAL_SECRET_LENGTH = 16;

export class ApprovalSecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalSecretError";
  }
}

/** Why a key cannot sign or verify links, or undefined when it can; the routes answer 500 with this before any token is read. */
export function approvalSecretProblem(secret: string | null | undefined): string | undefined {
  const s = (secret ?? "").trim();
  if (!s) return "APPROVAL_SECRET is not set";
  if (s.length < MIN_APPROVAL_SECRET_LENGTH) return `APPROVAL_SECRET is too short (at least ${MIN_APPROVAL_SECRET_LENGTH} characters)`;
  return undefined;
}

function requireSecret(secret: string | null | undefined): asserts secret is string {
  const problem = approvalSecretProblem(secret);
  if (problem) throw new ApprovalSecretError(problem);
}

/** Throws `ApprovalSecretError` for an empty or short key: a link is never signed with a key anyone could guess. */
export function signApproval(secret: string, t: ApprovalToken): string {
  requireSecret(secret);
  const others = tokenActionIds(t).slice(1);
  const body = enc(JSON.stringify({ a: t.actionId, d: t.decision, e: t.expiresAt, ...(others.length ? { s: others } : {}) }));
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export type VerifyResult = { ok: true; token: ApprovalToken } | { ok: false; reason: "malformed" | "bad-signature" | "expired" };

/**
 * Throws `ApprovalSecretError` for an empty or short key (audit BUG-040), so a missing APPROVAL_SECRET fails closed.
 * A token with no signature part is refused as malformed first: that needs no key, and nothing is accepted without one.
 */
export function verifyApproval(secret: string, token: string, now: Date = new Date()): VerifyResult {
  const [body, mac] = token.split(".");
  if (!body || !mac) return { ok: false, reason: "malformed" };
  requireSecret(secret);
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
