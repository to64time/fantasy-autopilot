import { type AgentSnapshot, BASEBALL_TRADE_AGENT_KIND, BASEBALL_TRADE_TALKS_KIND, type Talk, type TalksSnapshot, talkStatusWords } from "@fa/planner/mlb-trade-agent";
import { snapshots } from "@fa/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

async function latest<T>(kind: string): Promise<{ payload: T; fetchedAt: Date } | undefined> {
  const [row] = await db()
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, kind)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  return row ? { payload: row.payload as T, fetchedAt: new Date(row.fetchedAt) } : undefined;
}

const TONE: Record<Talk["status"], "good" | "bad" | "warn" | undefined> = { yes: "good", traded: "good", pass: "bad", quiet: undefined, counter: "warn", question: "warn", other: undefined, waiting: undefined };

/**
 * Gwinnett's trade agent (Kyle, Dec 11 2026: "all of them if you can", and his card "Slack DM as you";
 * docs/BASEBALL-TRADE-AGENT.md): the talks (each pitch sent from his AAA Slack and their answer), today's picks waiting
 * for his Approve, and why each other offer on the trade finder's sheet waits. A yes is his to make on FODS.
 */
export default async function BaseballTrades() {
  const [talks, agent] = await Promise.all([latest<TalksSnapshot>(BASEBALL_TRADE_TALKS_KIND), latest<AgentSnapshot>(BASEBALL_TRADE_AGENT_KIND)]);
  const list = [...(talks?.payload.talks ?? [])].sort((a, b) => Number(b.open) - Number(a.open) || b.lastAt.localeCompare(a.lastAt));
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Gwinnett trade talks</h1>
      <p className="muted">
        Each pitch goes from your AAA Slack only after your Approve. A yes is yours to make on{" "}
        <a href="https://frontofficedynastysports.com/baseball">FODS</a>. <a href="/baseball">The desk</a>
      </p>

      <section className="card stack-sm" aria-labelledby="t-talks">
        <h2 id="t-talks" className="eyebrow">Talks</h2>
        {!list.length ? (
          <p className="empty">No pitch sent yet.</p>
        ) : (
          <ul className="plain stack-sm">
            {list.map((t) => (
              <li key={t.actionId}>
                <b>{t.team}</b> <span className={`tag${TONE[t.status] ? ` ${TONE[t.status]}` : ""}`}>{talkStatusWords(t.status)}</span>
                <div>{t.text}</div>
                <div className="muted">
                  Sent {when(new Date(t.sentAt))}
                  {t.replies.length ? `, last word ${when(new Date(t.lastAt))}` : ""}
                  {t.open ? "" : ", closed"} · <a href={`/l/gwinnett/activity/${t.actionId}`}>the move</a>
                </div>
                {t.replies.filter((r) => !r.mine).slice(-2).map((r) => (
                  <blockquote key={r.id} className="muted" style={{ margin: "4px 0 0 12px" }}>
                    “{r.text}”{r.permalink ? <> · <a href={r.permalink}>in Slack</a></> : null}
                  </blockquote>
                ))}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card stack-sm" aria-labelledby="t-today">
        <h2 id="t-today" className="eyebrow">Today&apos;s picks</h2>
        {!agent ? (
          <p className="empty">The agent has not run yet (each hour from 9 AM to 7 PM Pacific).</p>
        ) : agent.payload.stop ? (
          <p>{agent.payload.stop}</p>
        ) : !agent.payload.picks.length ? (
          <p className="empty">No new pitch at {when(agent.fetchedAt)}.</p>
        ) : (
          <ul className="plain">
            {agent.payload.picks.map((p) => (
              <li key={p.key}>
                <b>{p.team}</b>: {p.text} <span className="tag">{p.outcome === "ask" ? "waits for your Approve" : p.outcome}</span>
              </li>
            ))}
          </ul>
        )}
        {agent ? <p className="muted">From the trade finder&apos;s sheet of {agent.payload.sheetAsOf}; checked {when(agent.fetchedAt)}.</p> : null}
      </section>

      {agent?.payload.skipped.length ? (
        <section className="card stack-sm" aria-labelledby="t-wait">
          <h2 id="t-wait" className="eyebrow">Offers that wait ({agent.payload.skipped.length})</h2>
          <details>
            <summary>Why each one is not pitched</summary>
            <ul className="plain">
              {agent.payload.skipped.map((s) => (
                <li key={s.key}>
                  {s.line}: <span className="muted">{s.why}</span>
                </li>
              ))}
            </ul>
          </details>
        </section>
      ) : null}
    </main>
  );
}
