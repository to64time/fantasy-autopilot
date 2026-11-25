import { parse } from "csv-parse/sync";

export type Row = Readonly<Record<string, string | undefined>>;

export function parseCsv(text: string): Row[] {
  return parse(text, { columns: true, skip_empty_lines: true, relax_column_count: true, bom: true });
}

/** A plain decimal (sign, digits, point, exponent): `Number` alone reads " " as 0 and "0x10" as 16 (audit BUG-213). */
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

export function num(row: Row, col: string): number | undefined {
  const raw: unknown = row[col];
  const v = raw === undefined || raw === null ? undefined : String(raw).trim();
  if (v === undefined || v === "" || v === "NA" || !DECIMAL.test(v)) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export const num0 = (row: Row, col: string): number => num(row, col) ?? 0;
