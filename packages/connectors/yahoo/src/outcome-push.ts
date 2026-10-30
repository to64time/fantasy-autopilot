/**
 * What Kyle hears after an executor pass's moves (Kyle, Oct 29 2026: no push means it was not saved), from the PC loop
 * and the cloud browser alike: the moves Yahoo's re-read confirmed are "Saved on Yahoo" with their summaries; a save
 * that went out but the re-read does not show "could not be confirmed" (an unverified-write pauses everything); an
 * approved move that failed before anything was posted "was not made". A held move (Yahoo would not show its page;
 * retried in 10 minutes) gets nothing until it settles one way or the other.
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
  if (saved.length) {
    const what = saved.length === 1 ? (LABELS[saved[0]!.type] ?? saved[0]!.type) : `${saved.length} moves`;
    const lines = saved.map((r) => `✓ ${summaries.get(r.actionId) ?? LABELS[r.type] ?? r.type}`);
    out.push({ title: `Saved on Yahoo: ${what}`, body: `${lines.join("\n")}\n${who}, checked on Yahoo's page after the save.`, priority: 3 });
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
  return out;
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
