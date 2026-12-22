/**
 * Public projections logged beside ours (review recommendation D1, docs/reviews/model-review-2026-12.md): Sleeper's and
 * ESPN's weekly stat-line projections, scored under the league's own ruleset and keyed by our player id, so the source
 * log carries them point in time. Logged only: no decision reads them, and the source grade (item E) does not score
 * them until a study is pre-registered for them. Pure. Not fed yet: the jobs do not fetch Sleeper or ESPN (PR #229, Dec 21
 * 2026: no direct ESPN request from Trigger.dev's cloud), so `PlanInput.publicProjections` stays unset (docs/MODEL.md).
 */
import type { EspnRow, SleeperRow } from "@fa/ingest";
import { type PlayerIndex, normalizeTeam } from "@fa/players";
import type { Ruleset } from "@fa/rules";
import { scoreStatLine } from "@fa/scoring";

export interface PublicProjections {
  /** Sleeper's projected points this week under the league's scoring, by our player id. */
  sleeper?: ReadonlyMap<string, number>;
  /** ESPN's projected points this week under the league's scoring (QB/RB/WR/TE only), by our player id. */
  espn?: ReadonlyMap<string, number>;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/** Sleeper rows -> points by our id. A team defense comes keyed by its team code ("NE"); a player by his Sleeper id. */
export function sleeperPoints(rows: readonly SleeperRow[], index: PlayerIndex, ruleset: Ruleset): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const team = /^[A-Z]{2,3}$/.test(r.sleeperId) ? normalizeTeam(r.sleeperId) : undefined;
    const player = team ? { id: `DEF:${team}`, position: "DEF" } : index.byId("sleeper", r.sleeperId);
    if (!player || out.has(player.id)) continue;
    const score = scoreStatLine(ruleset, player.position, r.stats);
    if (score.positionUnknown) continue;
    out.set(player.id, round2(score.total));
  }
  return out;
}

/** ESPN rows -> points by our id: by ESPN id, else by exact name within the position (never a guess between two). */
export function espnPoints(rows: readonly EspnRow[], index: PlayerIndex, ruleset: Ruleset): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const hit = index.resolve({ kind: r.espnId ? "espn" : undefined, id: r.espnId, name: r.name, position: r.position });
    if (!hit || out.has(hit.player.id)) continue;
    const score = scoreStatLine(ruleset, hit.player.position, r.stats);
    if (score.positionUnknown) continue;
    out.set(hit.player.id, round2(score.total));
  }
  return out;
}
