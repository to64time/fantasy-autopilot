/**
 * Reading a cursor-paged list to a page limit, saying when the limit cut it short (audit BUG-142: `pnpm trigger:runs`
 * stopped at 10 pages of 100 with no word, so a busy day's counts and cost read as complete).
 */
export interface Paged<T> {
  items: T[];
  /** True when the last page read still pointed to a next one: `items` is the newest part only. */
  truncated: boolean;
}

export async function readPages<T>(
  firstPath: string,
  getPage: (path: string) => Promise<{ data: T[]; pagination: { next?: string } }>,
  maxPages = 10,
): Promise<Paged<T>> {
  const items: T[] = [];
  let path = firstPath;
  for (let page = 0; page < maxPages; page++) {
    const res = await getPage(path);
    items.push(...res.data);
    if (!res.pagination.next) return { items, truncated: false };
    path = `${path.replace(/&page\[after\]=[^&]*/, "")}&page[after]=${res.pagination.next}`;
  }
  return { items, truncated: true };
}

/** The line to print under a truncated list; undefined when the list is complete. */
export function truncatedLine(p: Paged<unknown>, what: string, hint: string): string | undefined {
  return p.truncated ? `TRUNCATED: only the newest ${p.items.length} ${what} were read (there are more); the counts and the cost below are partial. ${hint}` : undefined;
}
