import { strictNumber } from "@fa/core";
import { parse } from "csv-parse/sync";

export type Row = Readonly<Record<string, string | undefined>>;

export function parseCsv(text: string): Row[] {
  return parse(text, { columns: true, skip_empty_lines: true, relax_column_count: true, bom: true });
}

/** The cell as a number by the shared strict reading (`strictNumber` in @fa/core; audit BUG-213); undefined for anything else. */
export function num(row: Row, col: string): number | undefined {
  const n = strictNumber(row[col]);
  return typeof n === "number" ? n : undefined;
}

export const num0 = (row: Row, col: string): number => num(row, col) ?? 0;

/**
 * A source file that does not have the shape its parser reads (audit R-28): a required column is missing (renamed
 * upstream, or an error body where the file should be), or rows came in and none could be read. Thrown, never turned
 * into "no rows": an empty schedule reads as "no games" and an empty injury list as "everyone healthy". Callers alert.
 */
export class SourceShapeError extends Error {
  constructor(readonly what: string, readonly problem: string) {
    super(`${what} does not have the expected shape: ${problem}`);
    this.name = "SourceShapeError";
  }
}

/**
 * Throws a `SourceShapeError` when the first row lacks a required column (an entry that is a list needs any one of
 * its names: a source that has spelled a column two ways). A file with no rows at all has nothing to check.
 */
export function requireColumns(what: string, firstRow: Row | undefined, columns: ReadonlyArray<string | readonly string[]>): void {
  if (!firstRow) return;
  const missing = columns.filter((c) => (typeof c === "string" ? !(c in firstRow) : !c.some((x) => x in firstRow))).map((c) => (typeof c === "string" ? c : c.join(" or ")));
  if (missing.length) throw new SourceShapeError(what, `missing column${missing.length > 1 ? "s" : ""} ${missing.join(", ")} (has ${Object.keys(firstRow).slice(0, 12).join(", ")})`);
}

/** Throws a `SourceShapeError` when rows came in and none of them could be read: a renamed value, never "nothing there". */
export function requireSomeRows(what: string, rowsIn: number, rowsOut: number): void {
  if (rowsIn > 0 && rowsOut === 0) throw new SourceShapeError(what, `${rowsIn} row${rowsIn > 1 ? "s" : ""}, none of them readable`);
}

/** The header line's column names of a CSV text (quotes and a byte-order mark dropped). */
export function csvHeader(text: string): string[] {
  const line = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "";
  return line.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
}
