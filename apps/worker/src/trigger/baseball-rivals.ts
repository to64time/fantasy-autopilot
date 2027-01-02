/**
 * The NL East rival tracker, once a morning (Kyle, Dec 16 2026: "lets start all of these"; docs/BASEBALL-RIVALS.md;
 * lib/baseball-rivals.ts). A task of its own, started by the Hawks executor's first pass that finds today's desk read,
 * with a key for the day in the global scope, and a stored-tracker guard. No schedule of its own, no Browserless unit:
 * it reads only what the desk stored and the repo's own files. One push when something matters (a rival's lineup
 * moving, a new division leader, a rival leading a bid, a rival trade or signing, a trade pitch that would help a rival
 * past the plan); the first run sends one summary. Also by hand: Trigger.dev → Tasks → baseball-rivals → Test with
 * `{ "force": true }` builds it again.
 *
 * The same run builds Gwinnett's 2027 trade deadline plan after the tracker (lib/baseball-deadline.ts,
 * docs/BASEBALL-DEADLINE.md: the same stored reads), saved for /baseball/deadline and the trade agent, with its own push
 * when something matters; a failure there leaves the tracker's run standing, raises one non-blocking exception, and
 * the executor's pass starts this run again (each hour, for three hours), which then builds only the plan. Then
 * Gwinnett's money plan beyond 2027 (lib/baseball-money.ts, docs/BASEBALL-MONEY.md: the desk's read of Gwinnett's
 * roster and the model's plan, against Kyle's ceiling in force), saved for /baseball/money with its own push, once a
 * day; a failure there leaves the rest standing too. Last, Gwinnett's Rule V draft plan (lib/baseball-rule5.ts,
 * docs/BASEBALL-RULE5.md), saved for /baseball/rule5 with its own push, once a day.
 */
import { logger, task } from "@trigger.dev/sdk";
import { openPostgres } from "@fa/db";
import { env } from "../lib/env";
import { push } from "../lib/push";
import { BASEBALL_RIVALS_TASK, runBaseballRivals } from "../lib/baseball-rivals";
import { baseballDeadlineFailed, runBaseballDeadline } from "../lib/baseball-deadline";
import { runBaseballMoney } from "../lib/baseball-money";
import { runBaseballRule5 } from "../lib/baseball-rule5";

export const baseballRivals = task({
  id: BASEBALL_RIVALS_TASK,
  machine: "micro",
  retry: { maxAttempts: 2 },
  maxDuration: 120,
  run: async (payload: { reason?: string; force?: boolean } | undefined) => {
    const { db, close } = openPostgres(env.databaseUrl());
    try {
      const r = await runBaseballRivals(db, {
        now: new Date(),
        notify: async (p) => {
          await push(
            db,
            { leagueId: null, group: "intel", kind: "baseball-rivals", path: "/baseball/rivals" },
            { ntfy: { topic: env.ntfyTopic(), title: p.title, body: `${p.body}\nTap for the rivals page.`, priority: 3, tags: ["baseball"] } },
            { warn: (m, d) => logger.warn(m, d), noticeId: p.noticeId },
          );
        },
        warn: (m, d) => logger.warn(m, d),
        ...(payload?.force ? { force: true } : {}),
      });
      logger.info("nl east rivals", { reason: payload?.reason, note: r.note, matters: r.tracker?.matters });
      let deadline: string;
      const notifyDeadline = async (p: { title: string; body: string; noticeId: string }) => {
        await push(
          db,
          { leagueId: null, group: "intel", kind: "baseball-deadline", path: "/baseball/deadline" },
          { ntfy: { topic: env.ntfyTopic(), title: p.title, body: `${p.body}\nTap for the deadline plan.`, priority: 3, tags: ["baseball"] } },
          { warn: (m, d) => logger.warn(m, d), noticeId: p.noticeId },
        );
      };
      try {
        const d = await runBaseballDeadline(db, {
          now: new Date(),
          notify: notifyDeadline,
          warn: (m, d) => logger.warn(m, d),
          ...(payload?.force ? { force: true } : {}),
        });
        deadline = d.note;
        logger.info("gwinnett deadline plan", { note: d.note, matters: d.plan?.matters });
      } catch (e) {
        deadline = `failed: ${(e as Error).message}`;
        logger.error("gwinnett deadline plan failed", { error: (e as Error).message });
        // One exception and one push while it lasts (audit R-13); the executor's pass starts this run again.
        await baseballDeadlineFailed(db, e, { notify: notifyDeadline, now: new Date() }).catch((x: unknown) => logger.warn("gwinnett deadline plan: the exception was not raised", { error: (x as Error).message }));
      }
      let money: string;
      try {
        const m = await runBaseballMoney(db, {
          now: new Date(),
          notify: async (p) => {
            await push(
              db,
              { leagueId: null, group: "intel", kind: "baseball-money", path: "/baseball/money" },
              { ntfy: { topic: env.ntfyTopic(), title: p.title, body: `${p.body}\nTap for the money plan.`, priority: 3, tags: ["baseball"] } },
              { warn: (m, d) => logger.warn(m, d), noticeId: p.noticeId },
            );
          },
          warn: (m, d) => logger.warn(m, d),
          ...(payload?.force ? { force: true } : {}),
        });
        money = m.note;
        logger.info("gwinnett money plan", { note: m.note, matters: m.plan?.matters });
      } catch (e) {
        money = `failed: ${(e as Error).message}`;
        logger.error("gwinnett money plan failed", { error: (e as Error).message });
      }
      // Gwinnett's Rule V draft plan (lib/baseball-rule5.ts, docs/BASEBALL-RULE5.md), after the deadline plan whose money
      // it reads: the same stored reads, once a day, its own push; a failure leaves the rest standing.
      let rule5: string;
      try {
        const x = await runBaseballRule5(db, {
          now: new Date(),
          notify: async (p) => {
            await push(
              db,
              { leagueId: null, group: "intel", kind: "baseball-rule5", path: "/baseball/rule5" },
              { ntfy: { topic: env.ntfyTopic(), title: p.title, body: `${p.body}\nTap for the Rule V plan.`, priority: 3, tags: ["baseball"] } },
              { warn: (m, d) => logger.warn(m, d), noticeId: p.noticeId },
            );
          },
          warn: (m, d) => logger.warn(m, d),
          ...(payload?.force ? { force: true } : {}),
        });
        rule5 = x.note;
        logger.info("gwinnett rule v plan", { note: x.note, matters: x.plan?.matters });
      } catch (e) {
        rule5 = `failed: ${(e as Error).message}`;
        logger.error("gwinnett rule v plan failed", { error: (e as Error).message });
      }
      return { note: r.note, deadline, money, rule5 };
    } finally {
      await close();
    }
  },
});
