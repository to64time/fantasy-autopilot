/**
 * Reading the Lahman files `pnpm mlb:history` keeps in data/raw/mlb/lahman (docs/MLB-DATA-SOURCES.md): xz-decompressed
 * with the system's `xz`, read by `@fa/ingest` readRData, turned into canonical season lines. Node-only (child_process),
 * so it lives here and not in `@fa/ingest`, which the site bundles.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type MlbPerson, type MlbSeasonLine, LAHMAN_TABLES, type LahmanTable, type RCell, dataFrameRows, lahmanPeople, lahmanSeasonLines, readRData } from "@fa/ingest";

export interface MlbTeamSeason {
  season: number;
  team: string;
  league: string;
  games: number;
  /** Baseball-Reference-style multi-year park factors (100 = neutral) for batters and pitchers. */
  bpf: number;
  ppf: number;
  hr: number;
}

export interface LahmanData {
  people: Map<string, MlbPerson>;
  lines: MlbSeasonLine[];
  teams: MlbTeamSeason[];
  /** Each file's SHA-256, for the study's record of its inputs. */
  inputs: Record<string, string>;
}

function readTable(dir: string, table: LahmanTable, inputs: Record<string, string>): Array<Record<string, RCell>> {
  const file = join(dir, `${table}.RData`);
  const raw = readFileSync(file);
  inputs[file] = createHash("sha256").update(raw).digest("hex");
  const xz = spawnSync("xz", ["-dc"], { input: raw, maxBuffer: 512 * 1024 * 1024 });
  if (xz.error || xz.status !== 0) throw new Error(`${file}: xz -dc failed (${xz.error?.message ?? xz.stderr.toString().trim()}); the Lahman package's files are xz-compressed R data`);
  const objects = readRData(new Uint8Array(xz.stdout));
  const df = objects[table];
  if (!df) throw new Error(`${file}: no object named ${table} (found ${Object.keys(objects).join(", ")})`);
  return dataFrameRows(df);
}

/** The people, the season lines from `fromSeason` on, and the team seasons. */
export function loadLahman(dir: string, fromSeason: number): LahmanData {
  const inputs: Record<string, string> = {};
  const t = Object.fromEntries(LAHMAN_TABLES.map((name) => [name, readTable(dir, name, inputs)])) as Record<LahmanTable, Array<Record<string, RCell>>>;
  const teams: MlbTeamSeason[] = t.Teams.filter((r) => Number(r.yearID) >= fromSeason).map((r) => ({
    season: Number(r.yearID),
    team: String(r.teamID),
    league: String(r.lgID),
    games: Number(r.G),
    bpf: Number(r.BPF),
    ppf: Number(r.PPF),
    hr: Number(r.HR),
  }));
  return { people: lahmanPeople(t.People), lines: lahmanSeasonLines(t, fromSeason), teams, inputs };
}
