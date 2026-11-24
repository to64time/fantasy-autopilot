/**
 * Fetch a source file with a content hash and timestamp, so every input is a point-in-time record.
 * An on-disk cache (data/raw by default) avoids re-downloading inside its max age.
 */
import { sha256Hex } from "@fa/core";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertTermsChecked } from "./sources";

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

/** The data format a URL or cache name promises by its extension (`.csv`, `.json`); undefined for anything else. */
function expectedFormat(url: string, cacheName: string | undefined): "CSV" | "JSON" | undefined {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    // not a URL: its text is the path
  }
  for (const name of [path, cacheName ?? ""]) {
    const ext = /\.(csv|json)$/i.exec(name)?.[1];
    if (ext) return ext.toUpperCase() as "CSV" | "JSON";
  }
  return undefined;
}

/** An HTML page where a CSV or JSON file is expected: an error page served with a 200 (audit BUG-214). */
const isHtmlFor = (format: "CSV" | "JSON" | undefined, text: string) => !!format && text.trimStart().startsWith("<");

/** A temp file beside `path`, renamed over it once whole (audit BUG-214: a crash mid-write left a truncated cache). */
const tempPath = (path: string) => `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;

export async function fetchText(url: string, opts: FetchOptions = {}): Promise<Fetched> {
  assertTermsChecked(url);
  const cachePath = opts.cacheDir && opts.cacheName ? join(opts.cacheDir, opts.cacheName) : undefined;
  const format = expectedFormat(url, opts.cacheName);
  if (cachePath && opts.maxAgeMs && existsSync(cachePath)) {
    const st = statSync(cachePath);
    if (Date.now() - st.mtimeMs < opts.maxAgeMs) {
      const text = readFileSync(cachePath, "utf8");
      // An error page cached before this check existed is a miss, not data.
      if (!isHtmlFor(format, text)) return { url, text, sha256: sha256Hex(text), fetchedAt: st.mtime, fromCache: true, ...readMeta(cachePath) };
    }
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 120_000);
  try {
    const res = await fetch(url, { headers: { "user-agent": "fantasy-autopilot/0.1 (personal, non-commercial)", ...opts.headers }, signal: ctrl.signal, redirect: "follow" });
    if (!res.ok) throw new Error(`GET ${url} -> ${res.status} ${res.statusText}`);
    const text = await res.text();
    // A 200 that is an HTML page (a proxy's or rate limiter's error page) where a CSV or JSON file is expected is
    // refused, never cached (audit BUG-214). Every cached source today is a CSV; a page source is not checked.
    if (isHtmlFor(format, text)) throw new Error(`GET ${url} -> ${res.status}, but the body is an HTML page, not the ${format} file: not used, not cached`);
    const lastModified = parseLastModified(res.headers.get("last-modified"));
    if (cachePath) {
      mkdirSync(opts.cacheDir!, { recursive: true });
      const meta = metaPath(cachePath);
      const [tmpText, tmpMeta] = [tempPath(cachePath), tempPath(meta)];
      try {
        writeFileSync(tmpText, text);
        writeFileSync(tmpMeta, JSON.stringify(lastModified ? { lastModified: lastModified.toISOString() } : {}));
        // The file first, then its meta: a crash between leaves the new file with the older meta (an older
        // Last-Modified, so the freshness gate errs toward stale), never new meta on the old file.
        renameSync(tmpText, cachePath);
        renameSync(tmpMeta, meta);
      } catch (e) {
        for (const t of [tmpText, tmpMeta]) rmSync(t, { force: true });
        throw e;
      }
    }
    return { url, text, sha256: sha256Hex(text), fetchedAt: new Date(), fromCache: false, ...(lastModified ? { lastModified } : {}) };
  } finally {
    clearTimeout(timer);
  }
}
