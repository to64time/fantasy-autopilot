/**
 * The ladder in `leagues/leagues.json` against the one stored in the database (audit R-17). The executors obey the
 * stored ladder, and the file only reaches it when Set up database or `pnpm db:seed` runs: a merge that changes a
 * level without that step left the feature at "by hand" with nothing saying so. Pure comparison here; the daily
 * planner raises one notice that holds nothing, and `pnpm db:seed --check` prints the same list.
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "./client";
import { raiseException } from "./exceptions";
import { type LeagueSettings, exceptions, leagues } from "./schema";

export const LADDER_DRIFT_KIND = "ladder-drift";
export const LADDER_DRIFT_START = "The move levels in the database differ from leagues/leagues.json";

export interface LadderDiff {
  block: "automation" | "automationAfterFirstSave";
  type: string;
  /** The file's level; absent when the file does not name the move kind. */
  file?: string;
  /** The stored level; absent when the database has none. */
  stored?: string;
}

export interface FileLadder {
  automation?: Record<string, string>;
  automationAfterFirstSave?: Record<string, string>;
}

/**
 * Every move kind whose level differs between the file and the database. A kind Kyle set on the site
 * (`settings.siteEdits.automation`) differs on purpose and is skipped. A league whose file has no `automation` block
 * is never compared (the seed tool writes nothing for it).
 */
export function ladderDrift(file: FileLadder, stored: LeagueSettings | undefined): LadderDiff[] {
  if (!file.automation) return [];
  const site = new Set<string>(stored?.siteEdits?.automation ?? []);
  const out: LadderDiff[] = [];
  const compare = (block: LadderDiff["block"], f: Record<string, string>, s: Record<string, string>) => {
    for (const type of [...new Set([...Object.keys(f), ...Object.keys(s)])].sort()) {
      if (site.has(type) || f[type] === s[type]) continue;
      out.push({ block, type, ...(f[type] !== undefined ? { file: f[type] } : {}), ...(s[type] !== undefined ? { stored: s[type] } : {}) });
    }
  };
  compare("automation", file.automation, (stored?.automation ?? {}) as Record<string, string>);
  compare("automationAfterFirstSave", file.automationAfterFirstSave ?? {}, (stored?.automationAfterFirstSave ?? {}) as Record<string, string>);
  return out;
}

/** One line a league: "hawks: fa_offer file approve, database (none)". */
export function describeLadderDrift(leagueId: string, diffs: readonly LadderDiff[]): string {
  const one = (d: LadderDiff) => `${d.type}${d.block === "automationAfterFirstSave" ? " (after the first save)" : ""} file ${d.file ?? "(not named)"}, database ${d.stored ?? "(none)"}`;
  return `${leagueId}: ${diffs.map(one).join("; ")}`;
}

/**
 * Compare every league of the file with its stored row; raise one notice that holds nothing when any differs and
 * close it when they are in step again. Returns the lines (empty = in step).
 */
export async function checkLadderDrift(db: Db, fileLeagues: ReadonlyArray<{ id: string } & FileLadder>, opts: { raise?: boolean } = {}): Promise<string[]> {
  const rows = await db.select({ id: leagues.id, settings: leagues.settings }).from(leagues);
  const byId = new Map(rows.map((r) => [r.id, r.settings]));
  const lines: string[] = [];
  for (const l of fileLeagues) {
    if (!byId.has(l.id)) continue;
    const diffs = ladderDrift(l, byId.get(l.id));
    if (diffs.length) lines.push(describeLadderDrift(l.id, diffs));
  }
  if (opts.raise === false) return lines;
  if (lines.length) {
    await raiseException(db, {
      kind: LADDER_DRIFT_KIND,
      dedupeOn: LADDER_DRIFT_START,
      blocks: false,
      message: `${LADDER_DRIFT_START}: ${lines.join(" | ")}. The jobs obey the database, so a level the file raised is not in force (those moves arrive as by-hand to-dos). Set up database (or pnpm db:seed) writes the file's levels; nothing is held meanwhile.`,
    });
  } else {
    await db.update(exceptions).set({ status: "resolved", resolvedAt: new Date(), resolution: "the file and the database are in step again (closed by itself)" }).where(and(eq(exceptions.kind, LADDER_DRIFT_KIND), eq(exceptions.status, "open")));
  }
  return lines;
}
