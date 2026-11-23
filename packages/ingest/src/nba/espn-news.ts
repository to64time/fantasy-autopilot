/**
 * ESPN's per-player news (the athlete overview's `news`: ESPN's own headline news, full headline and description), for
 * the Hawks' real-NBA contract news (Kyle, Nov 22 2026: "Add ESPN nightly"). It carried "Thunder decline option for
 * oft-injured ex-lottery pick Nikola Topic" (Nov 1 2026), which Fantrax's news lines and ESPN's fantasy feed never
 * showed. Read only through the Browserless browser from Trigger.dev (`SOURCES.espnNbaAthleteOverview`).
 */

export interface EspnAthleteNews {
  id: string;
  /** "HeadlineNews", "Story", "Recap", ... */
  type?: string;
  headline: string;
  description?: string;
  /** ISO time ESPN published it. */
  published: string;
  url?: string;
}

/** The overview of one athlete (ESPN athlete id). */
export const espnAthleteOverviewUrl = (athleteId: string) => `https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${encodeURIComponent(athleteId)}/overview`;

/** The overview's news items, newest first; undefined when the answer has no `news` list (an unrecognized shape). */
export function parseEspnAthleteNews(json: unknown): EspnAthleteNews[] | undefined {
  const news = (json as { news?: unknown })?.news;
  if (!Array.isArray(news)) return undefined;
  const out: EspnAthleteNews[] = [];
  for (const a of news as Array<Record<string, unknown>>) {
    const headline = typeof a.headline === "string" ? a.headline.trim() : "";
    const published = typeof a.published === "string" ? a.published : typeof a.lastModified === "string" ? a.lastModified : "";
    if (!headline || Number.isNaN(Date.parse(published))) continue;
    const href = ((a.links as { web?: { href?: unknown } } | undefined)?.web?.href);
    out.push({
      id: String(a.id ?? `${published}|${headline}`),
      ...(typeof a.type === "string" ? { type: a.type } : {}),
      headline,
      ...(typeof a.description === "string" && a.description.trim() ? { description: a.description.trim() } : {}),
      published: new Date(published).toISOString(),
      ...(typeof href === "string" ? { url: href } : {}),
    });
  }
  return out.sort((x, y) => y.published.localeCompare(x.published));
}
