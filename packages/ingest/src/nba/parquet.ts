/**
 * sportsdataverse publishes injuries and depth charts as parquet only (zstd). hyparquet reads them in pure JS;
 * BigInt columns are turned into numbers, Date columns into ISO dates, so the rest of the package sees plain rows.
 */
import { parquetRead, parquetReadObjects } from "hyparquet";
import { compressors } from "hyparquet-compressors";
import type { Row } from "../csv";
import { HttpStatusError } from "../fetch";
import { assertTermsChecked, redactUrl } from "../sources";

const fileOf = (bytes: Uint8Array | ArrayBuffer): ArrayBuffer =>
  bytes instanceof ArrayBuffer ? bytes : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);

/**
 * Only the named columns of a parquet file, as raw values (numbers, booleans, strings; never a row of strings), and the
 * rows built one at a time while they are walked. For the big files read in a 1 GB job: `parseParquet` on a season of
 * college box scores (about 200,000 rows of 55 columns) holds about 1.4 GB and was OOM-killed in the nightly league
 * sweep (Dec 6-7 2026); the 19 columns the watch list reads, kept as columns, fit in a 128 MB heap. A column the file
 * does not have reads as undefined on every row.
 */
export async function parquetColumnRows(bytes: Uint8Array | ArrayBuffer, columns: readonly string[]): Promise<{ length: number; rows: () => Generator<Record<string, unknown>> }> {
  const chunks = new Map<string, Array<{ rowStart: number; data: ArrayLike<unknown> }>>();
  let length = 0;
  await parquetRead({
    file: fileOf(bytes),
    compressors,
    columns: [...columns],
    onChunk: (c) => {
      chunks.set(c.columnName, [...(chunks.get(c.columnName) ?? []), { rowStart: c.rowStart, data: c.columnData }]);
      length = Math.max(length, c.rowEnd);
    },
  });
  // One array per column (the usual one chunk is kept as it came, typed or not).
  const data = new Map<string, ArrayLike<unknown>>();
  for (const [name, parts] of chunks) {
    if (parts.length === 1 && parts[0]!.rowStart === 0) {
      data.set(name, parts[0]!.data);
      continue;
    }
    const all = new Array<unknown>(length);
    for (const p of parts) for (let i = 0; i < p.data.length; i++) all[p.rowStart + i] = p.data[i];
    data.set(name, all);
  }
  const cols = [...data];
  return {
    length,
    rows: function* () {
      for (let i = 0; i < length; i++) {
        const row: Record<string, unknown> = {};
        for (const [name, values] of cols) row[name] = values[i];
        yield row;
      }
    },
  };
}

export async function parseParquet(bytes: Uint8Array | ArrayBuffer): Promise<Row[]> {
  const objects = (await parquetReadObjects({ file: fileOf(bytes), compressors })) as Record<string, unknown>[];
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

/**
 * GET a binary file (parquet) with the same user agent, timeout and single retry as fetchText: a network error, a 5xx
 * or a 429 is tried once more after a short wait (audit BUG-014 of Dec 27: one 503 on the daily injury or depth file
 * ended the nightly sweep); any other status throws `HttpStatusError` (a 404 is a file not there).
 */
export async function fetchBytes(url: string, opts: { timeoutMs?: number; retryDelayMs?: number } = {}): Promise<{ url: string; bytes: Uint8Array; fetchedAt: Date }> {
  assertTermsChecked(url);
  const shown = redactUrl(url);
  const once = async (): Promise<{ url: string; bytes: Uint8Array; fetchedAt: Date }> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 120_000);
    try {
      let res: Response;
      try {
        res = await fetch(url, { headers: { "user-agent": "fantasy-autopilot/0.1 (personal, non-commercial)" }, signal: ctrl.signal, redirect: "follow" });
      } catch (e) {
        throw new RetryableBytesError(`GET ${shown} failed: ${(e as Error).message}`);
      }
      if (res.status >= 500 || res.status === 429) throw new RetryableBytesError(`GET ${shown} -> ${res.status} ${res.statusText}`);
      if (!res.ok) throw new HttpStatusError(`GET ${shown} -> ${res.status} ${res.statusText}`, res.status);
      const bytes = new Uint8Array(await res.arrayBuffer());
      // An empty 200 is never a parquet file (audit R-26).
      if (!bytes.length) throw new Error(`GET ${shown} -> ${res.status}, but the body is empty: not used`);
      return { url, bytes, fetchedAt: new Date() };
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    return await once();
  } catch (e) {
    if (!(e instanceof RetryableBytesError)) throw e;
    await new Promise<void>((resolve) => setTimeout(resolve, opts.retryDelayMs ?? 1_500));
    return await once();
  }
}

/** A binary download that may be tried once more (as fetchText's): the network failed, or a 5xx or 429. */
class RetryableBytesError extends Error {}
