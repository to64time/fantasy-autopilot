/**
 * Did the morning's read of FODS's free-agent market work? (audit R-10, Dec 22 2026.) A morning on which every target
 * came back unread or not found ended "done" with a healthy heartbeat and no push, exactly like a quiet morning: the
 * Dec 16-22 stretch, when FODS's search had changed and no target was found for six days, was silent. Now the run says
 * so: one non-blocking notice and one push a day, and a plan left incomplete (so the day's two retries run) when more
 * than half the targets could not be read. Pure here; `runBaseballMoves` raises and pushes.
 */
import type { MarketEntry } from "@fa/planner/mlb-offseason-moves";

export const MARKET_UNREAD_KIND = "baseball-market-unread";
/** No target found on this many mornings in a row, while AAA has live auctions, is a broken search and not a quiet market. */
export const EMPTY_MORNINGS = 3;

export interface MarketHealth {
  targets: number;
  failed: number;
  /** More than half the targets could not be read: the plan is not marked complete, so the day's retries run. */
  incomplete: boolean;
  problem?: { message: string; title: string; body: string };
}

const noneFound = (market: readonly MarketEntry[]) => market.length > 0 && market.every((m) => !m.found);

/**
 * `emptyBefore`: on how many mornings in a row before today the saved plan found none of its targets.
 * `liveAuctions`: auctions open in AAA now (a market with none is the offseason's quiet stretch, not a fault).
 */
export function marketHealth(market: readonly MarketEntry[], o: { day: string; pendingMissed: boolean; liveAuctions: number; emptyBefore: number }): MarketHealth {
  const targets = market.length;
  const failed = market.filter((m) => m.readError).length;
  const incomplete = targets > 0 && failed * 2 > targets;
  const first = market.find((m) => m.readError)?.readError;
  const why: string[] = [];
  if (targets > 0 && failed === targets) why.push(`none of the ${targets} bid targets could be read${first ? ` (${first.slice(0, 120)})` : ""}`);
  else if (incomplete) why.push(`${failed} of the ${targets} bid targets could not be read${first ? ` (${first.slice(0, 120)})` : ""}`);
  if (o.pendingMissed) why.push("the pending-bids page could not be read, so the auctions' clocks are unknown");
  if (failed < targets && noneFound(market) && o.liveAuctions > 0 && o.emptyBefore + 1 >= EMPTY_MORNINGS) why.push(`no bid target has been found in FODS's free-agent search for ${o.emptyBefore + 1} mornings in a row while AAA has ${o.liveAuctions} live auction${o.liveAuctions === 1 ? "" : "s"}: the search has probably changed`);
  if (!why.length) return { targets, failed, incomplete };
  return {
    targets,
    failed,
    incomplete,
    problem: {
      // The day names it: one notice and one push a day while it lasts.
      message: `Gwinnett's read of FODS's free-agent market did not work on ${o.day}: ${why.join("; ")}.`,
      title: "Gwinnett: FODS's free-agent market was not read",
      body: `This morning ${why.join("; ")}. No bid was proposed for a player who was not read, so a quiet morning may not mean nothing is due: check the open auctions on FODS yourself.${incomplete ? " The run is tried again today (twice at most)." : ""}`,
    },
  };
}

/** From the saved plans of the days before `day`, newest first: how many in a row found none of their targets. */
export function emptyMorningsBefore(plans: ReadonlyArray<{ day: string; market: readonly MarketEntry[] }>, day: string): number {
  const byDay = new Map<string, readonly MarketEntry[]>();
  for (const p of plans) if (p.day < day && !byDay.has(p.day)) byDay.set(p.day, p.market);
  let n = 0;
  for (const d of [...byDay.keys()].sort().reverse()) {
    if (!noneFound(byDay.get(d)!)) break;
    n++;
  }
  return n;
}
