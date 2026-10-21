/**
 * Fit the Hawks league's points per stat from FODS game logs.
 *
 * FODS shows every player's last 10 games with MIN PTS REB AST STL BLK TO FG 3P FP. The scoring is linear
 * (Fantrax H2H points, CBA Pg. 4), so FP = sum(weight_i * stat_i) exactly; with enough rows the least-squares
 * solution recovers the weights to the cent and the residual says whether anything is missing (a stat the
 * log does not show, or a rounding rule).
 *
 * Input: a JSON or CSV file of rows. Collect it read-only from Kyle's signed-in Chrome with the snippet in
 * docs/FODS-CONNECTOR.md ("Fitting the scoring"), which GETs each roster player's page and reads the table.
 * Columns (any order, case-insensitive): min pts reb ast stl blk to fg 3p fp, where fg and 3p may be "7-15"
 * (made-attempted) or plain made counts.
 *
 *   pnpm fods:fit-scoring data/raw/fods-gamelogs.json [--features pts,reb,ast,stl,blk,tov,fgm,fg3m]
 *
 * Prints the weights, the max residual, and the ruleset `rules` block to paste into leagues/hawks/ruleset.v1.json.
 */
import { readFileSync } from "node:fs";

type Row = Record<string, number>;

const DEFAULT_FEATURES = ["pts", "reb", "ast", "stl", "blk", "tov", "fgm", "fg3m"] as const;
const ALL_FEATURES = ["min", "pts", "reb", "ast", "stl", "blk", "tov", "fgm", "fga", "fg3m", "fg3a", "fgmiss", "fg3miss"];

function parseMadeAttempted(v: string): { made: number; att: number } {
  const m = v.trim().match(/^(-?\d+(?:\.\d+)?)\s*[-/]\s*(-?\d+(?:\.\d+)?)$/);
  if (m) return { made: Number(m[1]), att: Number(m[2]) };
  return { made: Number(v), att: NaN };
}

function normalizeRow(raw: Record<string, unknown>): Row {
  const get = (...keys: string[]) => {
    for (const k of keys) {
      const hit = Object.keys(raw).find((x) => x.toLowerCase() === k);
      if (hit !== undefined) return String(raw[hit]);
    }
    return "";
  };
  const fg = parseMadeAttempted(get("fg", "fgm"));
  const fg3 = parseMadeAttempted(get("3p", "fg3m", "3pm"));
  const row: Row = {
    fgmiss: Number.isNaN(fg.att) ? NaN : fg.att - fg.made,
    fg3miss: Number.isNaN(fg3.att) ? NaN : fg3.att - fg3.made,
    min: Number(get("min")),
    pts: Number(get("pts")),
    reb: Number(get("reb")),
    ast: Number(get("ast")),
    stl: Number(get("stl")),
    blk: Number(get("blk")),
    tov: Number(get("to", "tov")),
    fgm: fg.made,
    fga: fg.att,
    fg3m: fg3.made,
    fg3a: fg3.att,
    fp: Number(get("fp")),
  };
  return row;
}

function readRows(path: string): Row[] {
  const text = readFileSync(path, "utf8");
  if (path.endsWith(".json")) {
    const data = JSON.parse(text) as unknown;
    const list = Array.isArray(data) ? data : (data as { rows?: unknown[] }).rows ?? [];
    return (list as Record<string, unknown>[]).map(normalizeRow);
  }
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const sep = lines[0]!.includes("\t") ? "\t" : ",";
  const header = lines[0]!.split(sep).map((h) => h.trim());
  return lines.slice(1).map((l) => {
    const cells = l.split(sep);
    const o: Record<string, unknown> = {};
    header.forEach((h, i) => (o[h] = cells[i] ?? ""));
    return normalizeRow(o);
  });
}

/** Solve (X'X) w = X'y by Gaussian elimination with partial pivoting. */
function leastSquares(X: number[][], y: number[]): number[] {
  const n = X[0]!.length;
  const A: number[][] = Array.from({ length: n }, () => Array(n + 1).fill(0));
  for (let r = 0; r < X.length; r++) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) A[i]![j]! += X[r]![i]! * X[r]![j]!;
      A[i]![n]! += X[r]![i]! * y[r]!;
    }
  }
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[p]![c]!)) p = r;
    [A[c], A[p]] = [A[p]!, A[c]!];
    if (Math.abs(A[c]![c]!) < 1e-12) throw new Error(`feature ${c} is collinear or constant; drop it`);
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / A[c]![c]!;
      for (let j = c; j <= n; j++) A[r]![j]! -= f * A[c]![j]!;
    }
  }
  return A.map((row, i) => row[n]! / row[i]!);
}

function main(): void {
  const args = process.argv.slice(2);
  const path = args.find((a) => !a.startsWith("--"));
  if (!path) {
    console.error("usage: pnpm fods:fit-scoring <rows.json|rows.csv> [--features pts,reb,...]");
    process.exit(2);
  }
  const fIdx = args.indexOf("--features");
  const features = fIdx >= 0 ? args[fIdx + 1]!.split(",").map((s) => s.trim()) : [...DEFAULT_FEATURES];
  for (const f of features) if (!ALL_FEATURES.includes(f)) throw new Error(`unknown feature ${f}; known: ${ALL_FEATURES.join(" ")}`);

  const rows = readRows(path).filter((r) => Number.isFinite(r.fp) && features.every((f) => Number.isFinite(r[f]!)));
  if (rows.length < features.length + 2) throw new Error(`only ${rows.length} usable rows for ${features.length} features; collect more game logs`);
  const X = rows.map((r) => features.map((f) => r[f]!));
  const y = rows.map((r) => r.fp!);
  const w = leastSquares(X, y);
  const residuals = rows.map((r, i) => r.fp! - features.reduce((s, f, k) => s + w[k]! * r[f]!, 0));
  const maxAbs = Math.max(...residuals.map(Math.abs));
  const rounded = w.map((v) => Math.round(v * 100) / 100);
  const maxAbsRounded = Math.max(...rows.map((r) => Math.abs(r.fp! - features.reduce((s, f, k) => s + rounded[k]! * r[f]!, 0))));

  console.log(`rows: ${rows.length}`);
  console.log("weights (least squares):");
  features.forEach((f, k) => console.log(`  ${f.padEnd(7)} ${w[k]!.toFixed(4)}   -> ${rounded[k]}`));
  console.log(`max |residual|: ${maxAbs.toFixed(4)} (exact fit expected below 0.01); with 2-decimal weights: ${maxAbsRounded.toFixed(4)}`);
  if (maxAbs > 0.05) {
    console.log("NOT an exact fit: a stat the log does not show (FT? double-double?) or a non-linear rule is in play. Try --features with min/fga/fg3a/fgmiss/fg3miss, or ask the commissioner.");
  }
  const positions = ["PG", "SG", "G", "SF", "PF", "F", "C"];
  const block = features.map((f, k) => ({
    id: f,
    stat: f,
    points: rounded[k],
    appliesTo: positions,
    source: { source: "fods-gamelog-fit", locator: `${rows.length} game-log rows`, quote: `max |residual| ${maxAbs.toFixed(4)}` },
  }));
  console.log("\nruleset rules block (add a sources entry id fods-gamelog-fit, kind derived-data):");
  console.log(JSON.stringify(block, null, 2));
}

main();
