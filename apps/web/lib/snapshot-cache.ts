/**
 * The site's cache of snapshot payloads (audit O-01). A snapshot row never changes once written, so its payload can be
 * kept by the row's id for as long as the server process lives: the newest-snapshot reads ask the database only which
 * row is newest (its id and times, a small indexed read) and download the payload when this cache does not hold that
 * id. A new snapshot has a new id, so nothing here can be stale. Only snapshots are kept: the to-do, the ledger and
 * everything a button acts on are read from the database every time.
 *
 * The payload is kept as the JSON text and parsed on each use, so every request gets its own object and a page that
 * sorts or edits what it was given cannot change what the next request sees. Sizes are counted in characters of that
 * text: the whole cache holds at most `maxChars`, one payload over `maxEntryChars` is not kept, and a group (one
 * league's kind) keeps its newest `perGroup` rows, the least recently used going first.
 */
export interface PayloadCacheLimits {
  maxChars: number;
  maxEntryChars: number;
  perGroup: number;
}

/** 24 MB of text in all, 6 MB for one payload (the league map is about 0.5 MB), two rows of a kind. */
export const PAYLOAD_CACHE_LIMITS: PayloadCacheLimits = { maxChars: 24_000_000, maxEntryChars: 6_000_000, perGroup: 2 };

export class PayloadCache {
  /** In order of use, least recent first (a Map keeps insertion order). */
  private readonly entries = new Map<string, { text: string; group: string }>();
  private chars = 0;
  hits = 0;
  misses = 0;

  constructor(private readonly limits: PayloadCacheLimits = PAYLOAD_CACHE_LIMITS) {}

  get(id: string): string | undefined {
    const e = this.entries.get(id);
    if (!e) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    this.entries.delete(id);
    this.entries.set(id, e);
    return e.text;
  }

  set(id: string, text: string, group: string): void {
    this.drop(id);
    if (text.length > this.limits.maxEntryChars) return;
    this.entries.set(id, { text, group });
    this.chars += text.length;
    // The group's oldest uses go first, then the whole cache's.
    const mine = [...this.entries].filter(([, e]) => e.group === group).map(([k]) => k);
    for (const k of mine.slice(0, Math.max(0, mine.length - this.limits.perGroup))) this.drop(k);
    for (const k of this.entries.keys()) {
      if (this.chars <= this.limits.maxChars) break;
      this.drop(k);
    }
  }

  private drop(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    this.entries.delete(id);
    this.chars -= e.text.length;
  }

  get size(): { entries: number; chars: number } {
    return { entries: this.entries.size, chars: this.chars };
  }
}

/** One cache per database handle: the site has one handle per server process, a test one per database. */
const caches = new WeakMap<object, PayloadCache>();
export function payloadCacheFor(handle: object): PayloadCache {
  let c = caches.get(handle);
  if (!c) caches.set(handle, (c = new PayloadCache()));
  return c;
}
