import { parse } from "csv-parse/sync";

export type Row = Readonly<Record<string, string | undefined>>;

export function parseCsv(text: string): Row[] {
  return parse(text, { columns: true, skip_empty_lines: true, relax_column_count: true, bom: true });
}

export function num(row: Row, col: string): number | undefined {
  const v = row[col];
  if (v === undefined || v === "" || v === "NA") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export const num0 = (row: Row, col: string): number => num(row, col) ?? 0;
