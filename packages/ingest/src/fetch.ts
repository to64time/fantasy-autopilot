/**
 * Fetch a source file with a content hash and timestamp, so every input is a point-in-time record.
 * An on-disk cache (data/raw by default) avoids re-downloading inside its max age.
 */
import { sha256Hex } from "@fa/core";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { csvHeader } from "./csv";
import { type SourceKey, type SourceSpec, assertTermsChecked, redactUrl } from "./sources";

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
  /**
   * True when the download failed and this is the cached copy from before, older than `maxAgeMs` asked for but inside
   * the stale limit (audit R-26). `fetchedAt` is that copy's own time, so every freshness gate still measures its real
   * age; `staleReason` is why the download failed.
   */
  stale?: boolean;
  staleReason?: string;
}

export interface FetchOptions {
  cacheDir?: string;
  cacheName?: string;
  /** Reuse a cached copy younger than this. 0 = always refetch. */
  maxAgeMs?: number;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** The declared source, for a URL its pattern cannot show; otherwise the URL is matched against `SOURCES`. */
  source?: SourceKey;
  /**
   * When the download fails, how old a cached copy may be and still be returned, marked `stale`. Default: the source's
   * own `maxAgeMs` (past it the data could not drive a move anyway), and none for a caller whose `maxAgeMs` is 0 (it
   * asked for a fresh download every time). 0 = never fall back.
   */
  staleLimitMs?: number;
  /** The wait before the one retry of a network error, a 5xx or a 429. Default 1.5 s. */
  retryDelayMs?: number;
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

/**
 * What is wrong with a body as this source's data (audit R-26), or undefined when it can be used. Never data: an empty
 * body, an HTML page where a CSV or JSON file is expected (BUG-214), a JSON or plain-text error where a CSV is expected
 * (its header lacks the source's columns, or it is a JSON document), a JSON file that does not parse, and whatever the
 * source's own check refuses.
 */
export function bodyProblem(text: string, format: "CSV" | "JSON" | undefined, spec?: Pick<SourceSpec, "columns" | "validate">): string | undefined {
  if (text.trim() === "") return "the body is empty";
  if (isHtmlFor(format, text)) return `the body is an HTML page, not the ${format} file`;
  if (format === "JSON") {
    try {
      JSON.parse(text);
    } catch {
      return "the body is not JSON";
    }
  }
  if (format === "CSV") {
    const start = text.replace(/^\uFEFF/, "").trimStart();
    if (start.startsWith("{") || start.startsWith("[")) return "the body is a JSON document, not the CSV file";
    if (spec?.columns) {
      const header = new Set(csvHeader(text));
      const missing = spec.columns.filter((c) => (typeof c === "string" ? !header.has(c) : !c.some((x) => header.has(x)))).map((c) => (typeof c === "string" ? c : c.join(" or ")));
      if (missing.length) return `the CSV's header lacks ${missing.join(", ")}`;
    }
  }
  return spec?.validate?.(text);
}

/** A download that may be tried once more: the network failed, or the server said 5xx or 429. */
class RetryableFetchError extends Error {}

/**
 * A download the server answered with a status that is not retried (a 4xx but 429): the status is kept, so a caller can
 * tell a file that is not there (404: a new season's file not published yet, audit BUG-047) from any other failure.
 */
export class HttpStatusError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "HttpStatusError";
    this.status = status;
  }
}

/** The server said the file is not there (404). */
export const isNotFound = (e: unknown): boolean => e instanceof HttpStatusError && e.status === 404;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A temp file beside `path`, renamed over it once whole (audit BUG-214: a crash mid-write left a truncated cache). */
const tempPath = (path: string) => `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;

export async function fetchText(url: string, opts: FetchOptions = {}): Promise<Fetched> {
  const { spec } = assertTermsChecked(url, opts.source);
  const cachePath = opts.cacheDir && opts.cacheName ? join(opts.cacheDir, opts.cacheName) : undefined;
  const format = expectedFormat(url, opts.cacheName);
  const shown = redactUrl(url);
  /** The cached copy when it is sound data and younger than `limitMs`. */
  const cached = (limitMs: number): Fetched | undefined => {
    if (!cachePath || !(limitMs > 0) || !existsSync(cachePath)) return undefined;
    const st = statSync(cachePath);
    if (Date.now() - st.mtimeMs >= limitMs) return undefined;
    const text = readFileSync(cachePath, "utf8");
    // An error page, an empty file or a wrong-shape body cached before these checks existed is a miss, not data.
    if (bodyProblem(text, format, spec)) return undefined;
    return { url, text, sha256: sha256Hex(text), fetchedAt: st.mtime, fromCache: true, ...readMeta(cachePath) };
  };
  const hit = cached(opts.maxAgeMs ?? 0);
  if (hit) return hit;

  const once = async (): Promise<{ text: string; lastModified?: Date }> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 120_000);
    try {
      let res: Response;
      try {
        res = await fetch(url, { headers: { "user-agent": "fantasy-autopilot/0.1 (personal, non-commercial)", ...opts.headers }, signal: ctrl.signal, redirect: "follow" });
      } catch (e) {
        throw new RetryableFetchError(`GET ${shown} failed: ${(e as Error).message}`);
      }
      if (res.status >= 500 || res.status === 429) throw new RetryableFetchError(`GET ${shown} -> ${res.status} ${res.statusText}`);
      if (!res.ok) throw new HttpStatusError(`GET ${shown} -> ${res.status} ${res.statusText}`, res.status);
      const text = await res.text();
      // A 200 that is not the source's data (an error page or message, an empty body, a renamed header) is refused,
      // never cached (audits BUG-214, R-26). A page source (no .csv / .json) is checked only for being empty.
      const problem = bodyProblem(text, format, spec);
      if (problem) throw new Error(`GET ${shown} -> ${res.status}, but ${problem}: not used, not cached`);
      const lastModified = parseLastModified(res.headers.get("last-modified"));
      return { text, ...(lastModified ? { lastModified } : {}) };
    } finally {
      clearTimeout(timer);
    }
  };

  let got: { text: string; lastModified?: Date };
  try {
    try {
      got = await once();
    } catch (e) {
      // One retry, after a short wait, for what a second try can cure (audit R-26); a 4xx or a bad body is not retried.
      if (!(e instanceof RetryableFetchError)) throw e;
      await sleep(opts.retryDelayMs ?? 1_500);
      got = await once();
    }
  } catch (e) {
    // The copy from before, when one exists inside the stale limit: marked stale, with its own time, so the freshness
    // gates still hold a plan on data that is too old. Nothing is written.
    // A caller that asked for a fresh download every time (`maxAgeMs` 0) gets no old copy unless it names a limit.
    const old = cached(opts.staleLimitMs ?? (opts.maxAgeMs ? spec.maxAgeMs : 0));
    if (old) return { ...old, stale: true, staleReason: (e as Error).message };
    throw e;
  }
  const { text, lastModified } = got;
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
}
