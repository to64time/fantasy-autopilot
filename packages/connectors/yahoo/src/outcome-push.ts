/**
 * What Kyle hears after an executor pass's moves (Kyle, Oct 29 2026: no push means it was not saved), from the PC loop
 * and the cloud browser alike: the moves Yahoo's re-read confirmed are "Saved on Yahoo" with their summaries; a save
 * that went out but the re-read does not show "could not be confirmed" (an unverified-write pauses everything); an
 * approved move that failed before anything was posted "was not made". A held move (Yahoo would not show its page;
 * retried in 10 minutes) gets nothing until it settles one way or the other.
 *
 * Read off each result's note, as the executor writes it: a failed note starts with "posted" exactly when something was
 * sent; a confirmed note saying "nothing posted" is a move Yahoo already showed before any save (an earlier save whose
 * ledger write was cut off, or Kyle's own); a skipped note starting "Yahoo shows" is a move on Yahoo whose ledger row had
 * moved on when the result was written; a skipped note starting "expired: week" is an approved move never run before its
 * week ended (audit BUG-109); a skipped note "superseded by <id>" is an approved lineup closed unsent because a newer one
 * Kyle approved for the week replaces it (audit BUG-191). Each of these is told (audit BUG-043: no push means not saved).
 */
import { type Db, actions } from "@fa/db";
import { inArray } from "drizzle-orm";
import type { ExecuteReport } from "./execute";

export interface OutcomePush {
  title: string;
  body: string;
  priority: 3 | 4;
}

type Result = ExecuteReport["results"][number];

const LABELS: Record<string, string> = {
  set_lineup: "lineup",
  add_drop: "add/drop",
  add: "pickup",
  drop: "drop",
  waiver_claim: "waiver claim",
  move_to_ir: "IR move",
  trade_respond: "trade reply",
  trade_propose: "trade proposal",
};

/** The pushes for these results; `summaries` = each move's own one-line summary (its explanation), when it has one. */
export function outcomePushes(results: readonly Result[], summaries: ReadonlyMap<string, string>, who: string): OutcomePush[] {
  const out: OutcomePush[] = [];
  const saved = results.filter((r) => r.outcome === "confirmed");
  const unconfirmed = results.filter((r) => r.outcome !== "confirmed" && r.note.startsWith("posted"));
  const notRun = results.filter((r) => r.outcome === "failed" && !r.note.startsWith("posted"));
  // Approved, never run, and its week is over (the executor expired it at the rollover; audit BUG-109).
  const weekEnded = results.filter((r) => r.outcome === "skipped" && r.note.startsWith("expired: week"));
  const ledgerMovedOn = results.filter((r) => r.outcome === "skipped" && r.note.startsWith("Yahoo shows"));
  // Closed unsent: a newer approved lineup for the same week replaces it (not one that could not be closed: that row had
  // moved on elsewhere).
  const superseded = results.filter((r) => r.outcome === "skipped" && /^superseded by \S+$/.test(r.note));
  const label = (r: Result) => summaries.get(r.actionId) ?? LABELS[r.type] ?? r.type;
  if (saved.length) {
    const what = saved.length === 1 ? (LABELS[saved[0]!.type] ?? saved[0]!.type) : `${saved.length} moves`;
    const lines = saved.map((r) => `✓ ${label(r)}${alreadyOnYahoo(r) ? " (already on Yahoo, nothing sent)" : ""}`);
    const allAlready = saved.every(alreadyOnYahoo);
    const tail = allAlready ? `${who} found it on Yahoo's page before saving anything.` : `${who}, checked on Yahoo's page after the save.`;
    out.push({ title: `${allAlready ? "Already on Yahoo" : "Saved on Yahoo"}: ${what}`, body: `${lines.join("\n")}\n${tail}`, priority: 3 });
    // A stream whose added player could not be started (audit BUG-092): the summary says "start him at K", so the push
    // must say he is on the bench, or the slot scores nothing unseen.
    const notStarted = saved.map((r) => ({ r, m: /not started at ([^:;]+): ([^;]*)/.exec(r.note) })).filter((x) => x.m);
    if (notStarted.length) {
      out.push({
        title: `${who}: added, but not started`,
        body: `${notStarted.map(({ r, m }) => `${label(r)}: NOT started at ${m![1]} (${m![2]!.slice(0, 160)})`).join("\n")}\nHe is on your bench: move him into ${notStarted.length === 1 ? "the slot" : "his slot"} on Yahoo yourself.`,
        priority: 4,
      });
    }
  }
  if (ledgerMovedOn.length) {
    out.push({
      title: `${who}: on Yahoo, but the ledger row had changed`,
      body: `${ledgerMovedOn.map((r) => `${label(r)}: ${r.note}`).join("; ")}. Yahoo's page shows the move; its row was no longer approved when the result was written, so it is not marked confirmed. See the move's history on the site's Activity page.`,
      priority: 4,
    });
  }
  if (unconfirmed.length) {
    out.push({
      title: `${who}: a save could not be confirmed`,
      body: `${unconfirmed.map((r) => `${r.type}: ${r.note}`).join("; ")}. Check your team page on Yahoo, then resolve the unverified-write on the site's Exceptions page; moves and alerts are paused until then.`,
      priority: 4,
    });
  }
  if (notRun.length) {
    out.push({ title: `${who}: an approved move was not made`, body: `${notRun.map((r) => `${r.type}: ${r.note}`).join("; ")}. Nothing was posted for it; make it on Yahoo by hand if you still want it.`, priority: 4 });
  }
  if (superseded.length) {
    out.push({
      title: `${who}: an older approved lineup was not saved`,
      body: `${superseded.map(label).join("; ")}. A newer lineup you approved for the same week replaces it; nothing was posted for the older one.`,
      priority: 3,
    });
  }
  if (weekEnded.length) {
    out.push({ title: `${who}: an approved move was not made: the week ended`, body: `${weekEnded.map((r) => `${label(r)} (${r.note.replace(/^expired: /, "")})`).join("; ")}. It was approved but never run before its week ended; nothing was posted and it is closed.`, priority: 4 });
  }
  return out;
}

/** A confirmed move nothing was sent for: Yahoo's page already showed it (a lineup already set, a pickup already made). */
function alreadyOnYahoo(r: Result): boolean {
  return r.outcome === "confirmed" && /\bnothing posted\b/.test(r.note);
}

/** Each move's summary line from its ledger row (the planner's `explanation.summary`). */
export async function moveSummaries(db: Db, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await db.select({ id: actions.id, explanation: actions.explanation }).from(actions).where(inArray(actions.id, [...ids]));
  const out = new Map<string, string>();
  for (const r of rows) {
    const s = (r.explanation as { summary?: unknown } | null)?.summary;
    if (typeof s === "string" && s) out.set(r.id, s);
  }
  return out;
}
