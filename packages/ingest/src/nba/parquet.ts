/**
 * sportsdataverse publishes injuries and depth charts as parquet only (zstd). hyparquet reads them in pure JS;
 * BigInt columns are turned into numbers, Date columns into ISO dates, so the rest of the package sees plain rows.
 */
import { parquetReadObjects } from "hyparquet";
import { compressors } from "hyparquet-compressors";
import type { Row } from "../csv";
import { assertTermsChecked } from "../sources";

export async function parseParquet(bytes: Uint8Array | ArrayBuffer): Promise<Row[]> {
  const file = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const objects = (await parquetReadObjects({ file: file as ArrayBuffer, compressors })) as Record<string, unknown>[];
  return objects.map((o) => {
    const row: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(o)) {
      if (v === null || v === undefined) row[k] = undefined;
      else if (typeof v === "bigint") row[k] = String(v);
      else if (v instanceof Date) row[k] = v.toISOString();
      else row[k] = String(v);
    }
    return row;
  });
}

/** GET a binary file (parquet) with the same user agent and timeout as fetchText. */
export async function fetchBytes(url: string, opts: { timeoutMs?: number } = {}): Promise<{ url: string; bytes: Uint8Array; fetchedAt: Date }> {
  assertTermsChecked(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 120_000);
  try {
    const res = await fetch(url, { headers: { "user-agent": "fantasy-autopilot/0.1 (personal, non-commercial)" }, signal: ctrl.signal, redirect: "follow" });
    if (!res.ok) throw new Error(`GET ${url} -> ${res.status} ${res.statusText}`);
    return { url, bytes: new Uint8Array(await res.arrayBuffer()), fetchedAt: new Date() };
  } finally {
    clearTimeout(timer);
  }
}
