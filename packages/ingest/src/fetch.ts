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
}

export interface FetchOptions {
  cacheDir?: string;
  cacheName?: string;
  /** Reuse a cached copy younger than this. 0 = always refetch. */
  maxAgeMs?: number;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export async function fetchText(url: string, opts: FetchOptions = {}): Promise<Fetched> {
  const cachePath = opts.cacheDir && opts.cacheName ? join(opts.cacheDir, opts.cacheName) : undefined;
  if (cachePath && opts.maxAgeMs && existsSync(cachePath)) {
    const st = statSync(cachePath);
    if (Date.now() - st.mtimeMs < opts.maxAgeMs) {
      const text = readFileSync(cachePath, "utf8");
      return { url, text, sha256: sha256Hex(text), fetchedAt: st.mtime, fromCache: true };
    }
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 120_000);
  try {
    const res = await fetch(url, { headers: { "user-agent": "fantasy-autopilot/0.1 (personal, non-commercial)", ...opts.headers }, signal: ctrl.signal, redirect: "follow" });
    if (!res.ok) throw new Error(`GET ${url} -> ${res.status} ${res.statusText}`);
    const text = await res.text();
    if (cachePath) {
      mkdirSync(opts.cacheDir!, { recursive: true });
      writeFileSync(cachePath, text);
    }
    return { url, text, sha256: sha256Hex(text), fetchedAt: new Date(), fromCache: false };
  } finally {
    clearTimeout(timer);
  }
}
