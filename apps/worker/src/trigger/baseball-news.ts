/**
 * Gwinnett's news watch (Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct"; his card
 * "Yes, add ESPN's notes"; docs/BASEBALL-NEWS.md; lib/baseball-news.ts). A task of its own with no schedule: the Hawks
 * executor's pass starts the morning's read once the desk's read is in (or from 11 AM PT) and, in MLB's regular season,
 * the afternoon's from 3:30 PM PT, each with a key for the day and slot in the global scope and a stored-read guard.
 * One Browserless connection a read (about 1 unit), the Browserless queue shared with the other baseball reads. One
 * push when something loud is new (a Gwinnett player or a target hurt, moved, called up or sent down, a hitter's job);
 * the first read sends one summary. Also by hand: Trigger.dev → Tasks → baseball-news → Test with
 * `{ "force": true, "slot": "morning" }` reads again.
 */
import { logger, task } from "@trigger.dev/sdk";
import { openPostgres } from "@fa/db";
import { fetchJsonsInBrowser } from "../lib/browserless";
import { env } from "../lib/env";
import { tomorrowBy, withHeartbeat } from "../lib/watchdog";
import { GWINNETT } from "../lib/gwinnett";
import { push } from "../lib/push";
import { BASEBALL_NEWS_TASK, type NewsSlot, runBaseballNews } from "../lib/baseball-news";
import { hawksExecutorLimit } from "./hawks-execute";
import { notifyGwinnett } from "./gwinnett-lineup";

export const baseballNews = task({
  id: BASEBALL_NEWS_TASK,
  machine: "micro",
  concurrency: hawksExecutorLimit,
  retry: { maxAttempts: 2 },
  maxDuration: 180,
  run: async (payload: { reason?: string; slot?: NewsSlot; force?: boolean } | undefined) => 
    withHeartbeat(
      {
        task: BASEBALL_NEWS_TASK,
        leagueId: null,
        ...(payload?.reason ? { reason: payload.reason } : {}),
        databaseUrl: env.databaseUrl(),
        tz: env.timezone(),
        warn: (m, d) => logger.warn(m, d),
        // The watchdog's view (audit R-04): a run that throws leaves no heartbeat; the next morning read is due tomorrow.
        beat: () => ({ nextBy: tomorrowBy(new Date(), env.timezone(), "13:00").toISOString() }),
      },
      async () => {
      const { db, close } = openPostgres(env.databaseUrl());
      try {
        const r = await runBaseballNews(db, {
          now: new Date(),
          ...(payload?.slot ? { slot: payload.slot } : {}),
          fetchJsons: (urls) => fetchJsonsInBrowser(urls, { userAgent: env.fantraxUserAgent(), budgetMs: 75_000 }),
          notify: async (p) => {
            await push(
              db,
              { leagueId: GWINNETT, group: "intel", kind: "baseball-news", path: "/baseball/news" },
              { ntfy: { topic: env.ntfyTopic(), title: p.title, body: `${p.body}\nTap for the news page.`, priority: p.priority, tags: ["baseball"] } },
              { warn: (m, d) => logger.warn(m, d), noticeId: p.noticeId },
            );
          },
          // The season dates check (audit R-23) goes out as the lineup runs' alerts do, to the lineup page.
          alert: (p) => notifyGwinnett(db, { kind: "gwinnett-season-dates", title: p.title, body: p.body, mode: "info", priority: 4 }),
          warn: (m, d) => logger.warn(m, d ?? {}),
          ...(payload?.force ? { force: true } : {}),
        });
        logger.info("gwinnett news", { reason: payload?.reason, note: r.note, urls: r.urls, items: r.news?.items.length ?? 0 });
        return { note: r.note };
      } finally {
        await close();
      }
      },
    ),
});
