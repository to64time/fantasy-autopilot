/**
 * The contracts board on the site (Kyle, Oct 28 2026; docs/CONTRACTS-BOARD.md): the worker's `hawks-contracts`
 * snapshot, shaped for the Cap tab. Pure; the page loads the snapshot.
 */
import type { BoardCall, ContractBoard, ContractCard } from "@fa/planner/nba-contracts";
import { CALL_LABEL } from "@fa/planner/nba-contracts";

export interface HawksContractsSnapshot extends ContractBoard {
  generatedAt: string;
  frontOffice: { competeSeason: number; goingRate: string; expiringDefault: string; reminders: { daysBefore: number[]; push: boolean; todo: boolean } };
  sources: { myTeamAt: string; rostersAt?: string; valuesAt?: string; valuesFrom: "hawks-league" | "hawks-plan" | "none" };
}

/** The tag's tone for a call: green to keep, rust to act on. */
export const CALL_TONE: Record<BoardCall, "good" | "bad" | "warn" | ""> = {
  keeper: "good",
  extend: "good",
  "sell-by-deadline": "bad",
  "sell-high": "bad",
  "let-expire": "warn",
  develop: "",
  "two-way": "",
  unknown: "",
};

export const callLabel = (c: BoardCall) => CALL_LABEL[c];

/** What follows his deal, in a few words: "UFA 2027-28 (hold $35.0M)" / "RFA 2028-29 (QO $11.0M)". */
export function afterText(c: Pick<ContractCard, "after">): string {
  if (!c.after) return "";
  const m = (d: number) => `$${(d / 1e6).toFixed(d >= 1e7 ? 1 : 2)}M`;
  return `${c.after.status} ${c.after.season}${c.after.hold ? ` (hold ${m(c.after.hold)})` : c.after.qo ? ` (QO ${m(c.after.qo)})` : ""}`;
}

/** Salary against the going rate this season: positive = he earns less than his value is worth. */
export function surplus(c: Pick<ContractCard, "salary" | "worth">): number | undefined {
  return c.worth && c.salary !== null ? c.worth.now - c.salary : undefined;
}

/**
 * The board's counts for the header: "2 to extend by Jan 1 · 5 to sell by Dec 31 · 2 sell-high · 4 keepers". The sale's
 * date is the board's trade deadline (the calendar's, audit BUG-178), else "the trade deadline".
 */
export function boardSummary(b: Pick<ContractBoard, "cards" | "deadlines">): string {
  const n = (call: BoardCall) => b.cards.filter((c) => c.call === call).length;
  const tradeBy = b.deadlines.find((d) => d.id === "trade-deadline")?.date;
  const sellBy = tradeBy ? new Date(`${tradeBy}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "the trade deadline";
  return [
    n("extend") ? `${n("extend")} to extend by Jan 1` : "",
    n("sell-by-deadline") ? `${n("sell-by-deadline")} to sell by ${sellBy}` : "",
    n("sell-high") ? `${n("sell-high")} sell-high` : "",
    n("let-expire") ? `${n("let-expire")} to let expire` : "",
    n("keeper") ? `${n("keeper")} keeper${n("keeper") > 1 ? "s" : ""}` : "",
    n("develop") ? `${n("develop")} to develop` : "",
    n("unknown") ? `${n("unknown")} without a call` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
