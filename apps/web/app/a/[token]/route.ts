/**
 * Approval links from alerts. GET shows what the tap will do; POST (what ntfy's http action sends)
 * applies it to every move the token names, through the ledger's APPROVAL_TRANSITIONS: done ->
 * reported_done, approve -> submitted, reject -> cancelled. A token is single use because the
 * ledger refuses a second transition from a status the action has already left. An approved move's executor starts
 * at once when its alert stored a wake token (lib/wake.ts); otherwise it runs at the next scheduled pass.
 * Without a usable APPROVAL_SECRET both answer 500 before a token is read: a link signed with an empty key would
 * otherwise verify (audit BUG-040).
 */
import { NextResponse } from "next/server";
import { needsSecondTap } from "@fa/core";
import { actions, applyDecision } from "@fa/db";
import { inArray } from "drizzle-orm";
import { approvalSecretProblem, tokenActionIds, verifyApproval } from "@fa/notify";
import { db } from "@/lib/db";
import { DONE_UNDO_HINT, refusedText, screenDecision } from "@/lib/decide";
import { afterApproveText } from "@/lib/holds";
import { wakeExecutors } from "@/lib/wake";

/** The link is a capability: its answers are never kept by a browser or a cache (audit S-11). */
const NO_STORE = { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };

/** The ledger statuses in which a move still waits for Kyle's answer. */
const WAITING: ReadonlySet<string> = new Set(["proposed", "awaiting_approval", "alerted"]);

/**
 * What the Yes is about (audit R-19): each move's own summary, the line its alert already carried, and whether it
 * still waits. Nothing else of the move is shown: the page needs no sign-in. A read that fails shows no list.
 */
async function moveLines(ids: readonly string[]): Promise<Array<{ text: string; waiting: boolean; secondTap?: boolean }> | undefined> {
  try {
    const rows = await db().select({ id: actions.id, type: actions.type, status: actions.status, explanation: actions.explanation }).from(actions).where(inArray(actions.id, [...ids]));
    return ids.map((id) => {
      const row = rows.find((r) => r.id === id);
      if (!row) return { text: "A move that no longer exists", waiting: false };
      const summary = (row.explanation as { summary?: unknown } | null)?.summary;
      return { text: typeof summary === "string" && summary ? summary.slice(0, 300) : row.type.replace(/_/g, " "), waiting: WAITING.has(row.status), secondTap: needsSecondTap(row.type) };
    });
  } catch (e) {
    console.error(`approval link: the moves were not read: ${(e as Error).message}`);
    return undefined;
  }
}

async function apply(token: string): Promise<{ status: number; text: string }> {
  try {
    return await applyUnguarded(token);
  } catch (e) {
    // The Slack path's answer for the same failure (audit R-19): never Next's blank 500. The detail goes to the log.
    console.error(`approval link: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    return { status: 500, text: "Not recorded: an error on the site. Try again, or decide on the site's to-do." };
  }
}

async function applyUnguarded(token: string) {
  const secret = process.env.APPROVAL_SECRET;
  const problem = approvalSecretProblem(secret);
  if (problem || !secret) return { status: 500, text: problem ?? "APPROVAL_SECRET is not set" };
  const v = verifyApproval(secret, token);
  if (!v.ok) return { status: 400, text: v.reason === "expired" ? "This link is expired: approve on the site's to-do instead." : "This link is not valid." };
  // The site's own pre-check (audit BUG-198): an Approve the executor would fail (its approval ran out, or its type is
  // off the ladder in force) is refused and the move stays waiting.
  const screen = await screenDecision(db(), tokenActionIds(v.token), v.token.decision, new Date());
  if (!screen.allowed.length) return { status: 409, text: refusedText(screen.refused) };
  const notApproved = screen.refused.length ? ` ${refusedText(screen.refused)}` : "";
  const r = await applyDecision(db(), { actionIds: screen.allowed, decision: v.token.decision, actor: "kyle:link" });
  if (!screen.refused.length && r.outcomes.every((o) => o.reason === "not-found")) return { status: 404, text: "That move no longer exists." };
  if (!r.applied) return { status: 409, text: `That move was already handled or has expired.${notApproved}` };
  const done = r.outcomes.filter((o) => o.ok).map((o) => `${o.type} now ${o.status}`).join(", ");
  const skipped = r.outcomes.length - r.applied;
  const approved = r.outcomes.filter((o) => o.ok && o.status === "submitted").map((o) => o.actionId);
  const wake = await wakeExecutors(db(), approved);
  return { status: 200, text: `Recorded: ${v.token.decision} for ${r.applied} move${r.applied > 1 ? "s" : ""} (${done})${skipped ? `; ${skipped} already handled` : ""}.${notApproved}${await afterApproveText(db(), approved, wake.woken)}${v.token.decision === "done" ? DONE_UNDO_HINT : ""}` };
}

/** Text for an HTML page: every character that could open markup or end an attribute is escaped (audit BUG-040). */
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function POST(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const r = await apply(token);
  return new NextResponse(r.text, { status: r.status, headers: NO_STORE });
}

const page = (body: string, status = 200) =>
  new NextResponse(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;padding:24px">${body}</body>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...NO_STORE, "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" },
  });

export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const secret = process.env.APPROVAL_SECRET;
  // Like POST: no usable key, no page (audit BUG-040). The page used to verify against "" and show what it found.
  const problem = approvalSecretProblem(secret);
  if (problem || !secret) return page(`<p>${escapeHtml(problem ?? "APPROVAL_SECRET is not set")}: approve on the <a href="/">site's to-do</a> instead.</p>`, 500);
  const v = verifyApproval(secret, token);
  if (!v.ok) return page(v.reason === "expired" ? `<p>This link is expired: approve on the <a href="/">site's to-do</a> instead.</p>` : `<p>This link is not valid.</p>`);
  const ids = tokenActionIds(v.token);
  const lines = await moveLines(ids);
  // Everything taken from the token or the ledger is escaped: a signed token is trusted to name a move, never to carry markup.
  const decision = escapeHtml(v.token.decision);
  if (lines && !lines.some((l) => l.waiting)) {
    return page(`<p>${ids.length > 1 ? "These moves were" : "This move was"} already handled or no longer ${ids.length > 1 ? "wait" : "waits"}: nothing to record.</p><ul>${lines.map((l) => `<li>${escapeHtml(l.text)}</li>`).join("")}</ul><p><a href="/">The site's to-do</a></p>`);
  }
  const list = lines ? `<ul>${lines.map((l) => `<li>${escapeHtml(l.text)}${l.waiting ? "" : " <i>(already handled)</i>"}</li>`).join("")}</ul>` : "";
  // An Approve of a move that cannot be taken back says so and asks "Yes, send it" (audit U-09; ntfy opens this page for
  // such a move instead of posting at once).
  const twice = v.token.decision === "approve" && !!lines?.some((l) => l.waiting && l.secondTap);
  return page(`<form method="post"><p>Record <b>${decision}</b> for ${ids.length > 1 ? `${ids.length} moves` : lines ? "this move" : `move ${escapeHtml(v.token.actionId)}`}?</p>${list}${twice ? "<p>This can't be taken back once it goes out.</p>" : ""}<button style="font-size:18px;padding:12px 24px">${twice ? "Yes, send it" : "Yes"}</button></form>`);
}
