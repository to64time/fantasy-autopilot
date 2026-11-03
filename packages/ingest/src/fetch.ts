/**
 * Fetch a source file with a content hash and timestamp, so every input is a point-in-time record.
 * An on-disk cache (data/raw by default) avoids re-downloading inside its max age.
 */
import { sha256Hex } from "@fa/core";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Fetched {
  url: string;
  text: string;
  sha256: string;
  fetchedAt: Date;
  fromCache: boolean;
  /**
   * When the server says the file last changed (its Last-Modified header; GitHub's release assets send one): the
   * data's own age for the freshness gate, which the download time cannot tell (audit BUG-023). Kept beside a cached
   * copy, so a cache hit still knows it.
   */
  lastModified?: Date;
}

export interface FetchOptions {
  cacheDir?: string;
  cacheName?: string;
  /** Reuse a cached copy younger than this. 0 = always refetch. */
  maxAgeMs?: number;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

/** The header as a date, when it is one. */
export function parseLastModified(header: string | null | undefined): Date | undefined {
  if (!header) return undefined;
  const t = Date.parse(header);
  return Number.isFinite(t) ? new Date(t) : undefined;
}

const metaPath = (cachePath: string) => `${cachePath}.meta.json`;

function readMeta(cachePath: string): { lastModified?: Date } {
  try {
    const raw = JSON.parse(readFileSync(metaPath(cachePath), "utf8")) as { lastModified?: string };
    const lastModified = parseLastModified(raw.lastModified);
    return lastModified ? { lastModified } : {};
  } catch {
    return {};
  }
}

export async function fetchText(url: string, opts: FetchOptions = {}): Promise<Fetched> {
  const cachePath = opts.cacheDir && opts.cacheName ? join(opts.cacheDir, opts.cacheName) : undefined;
  if (cachePath && opts.maxAgeMs && existsSync(cachePath)) {
    const st = statSync(cachePath);
    if (Date.now() - st.mtimeMs < opts.maxAgeMs) {
      const text = readFileSync(cachePath, "utf8");
      return { url, text, sha256: sha256Hex(text), fetchedAt: st.mtime, fromCache: true, ...readMeta(cachePath) };
    }
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 120_000);
  try {
    const res = await fetch(url, { headers: { "user-agent": "fantasy-autopilot/0.1 (personal, non-commercial)", ...opts.headers }, signal: ctrl.signal, redirect: "follow" });
    if (!res.ok) throw new Error(`GET ${url} -> ${res.status} ${res.statusText}`);
    const text = await res.text();
    const lastModified = parseLastModified(res.headers.get("last-modified"));
    if (cachePath) {
      mkdirSync(opts.cacheDir!, { recursive: true });
      writeFileSync(cachePath, text);
      writeFileSync(metaPath(cachePath), JSON.stringify(lastModified ? { lastModified: lastModified.toISOString() } : {}));
    }
    return { url, text, sha256: sha256Hex(text), fetchedAt: new Date(), fromCache: false, ...(lastModified ? { lastModified } : {}) };
  } finally {
    clearTimeout(timer);
  }
}
