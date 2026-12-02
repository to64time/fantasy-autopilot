/**
 * The 2027 offseason plan on the site (Kyle, Nov 23 2026; docs/OFFSEASON-PLANNER.md): the worker's `hawks-offseason`
 * snapshot, shaped for the Cap tab, the app's front office and the trade ideas' next-summer line. Pure.
 */
import type { OffseasonAction, OffseasonPlan, OffseasonRow } from "@fa/planner/nba-offseason";
import { ACTION_LABEL, roomAfterTrade } from "@fa/planner/nba-offseason";

export interface HawksOffseasonSnapshot extends OffseasonPlan {
  generatedAt: string;
  sources: { boardAt: string; myTeamAt?: string; leagueAt?: string; capTablesAt?: string };
}

export const actionLabel = (a: OffseasonAction) => ACTION_LABEL[a];

/** The call's tone: green kept, rust let go, plain otherwise. */
export function actionTone(r: Pick<OffseasonRow, "action">): "good" | "bad" | "" {
  if (r.action === "re-sign" || r.action === "qualify" || r.action === "exercise") return "good";
  if (r.action === "renounce" || r.action === "decline" || r.action === "no-qo") return "bad";
  return "";
}

export const STATUS_LABEL: Record<OffseasonRow["status"], string> = {
  contract: "under contract",
  "team-option": "team option",
  "player-option": "player option",
  "cap-hold": "cap hold (UFA)",
  "qualifying-offer": "QO (RFA)",
  none: "nothing listed",
};

/** "+7%" / "this season's". */
export const growthLabel = (g: number) => (g ? `+${Math.round(g * 100)}%` : "flat");

/**
 * One trade idea's line about next summer: the 2027-28 salary it adds (committed: options in, holds and QOs out) and the
 * plan's cap room before the picks after it, flat and grown. Undefined without the idea's salaries or a plan.
 */
/** What the next-summer line needs of the plan (the pages read only these two fields of the snapshot). */
export type NextSummerPlan = Pick<OffseasonPlan, "scenarios" | "season">;
export const nextSummerPlan = (p: Partial<NextSummerPlan> | undefined): NextSummerPlan | undefined => (p?.scenarios && p.season !== undefined ? { scenarios: p.scenarios, season: p.season } : undefined);

export function nextSummerLine(plan: Pick<OffseasonPlan, "scenarios" | "season"> | undefined, salaryBySeason: readonly number[] | undefined): string | undefined {
  const added = salaryBySeason?.[1];
  if (!plan || added === undefined) return undefined;
  const after = roomAfterTrade(plan, added);
  if (!after.length) return undefined;
  const m = (d: number) => `${d < 0 ? "-" : ""}$${(Math.abs(d) / 1e6).toFixed(1)}M`;
  const room = after.map((a) => `${m(a.capRoomAfter)}${a.growth ? ` (${growthLabel(a.growth)})` : ""}`).join(" · ");
  return `${plan.season}: ${added >= 0 ? "+" : "-"}${m(Math.abs(added))} on the books; the plan's cap room after it ${room}`;
}
