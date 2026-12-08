import type { GmSessionRecord } from "@fa/planner";
import { when } from "@/lib/format";

const ACTION: Record<string, string> = { reply: "Reply drafted", wait: "Wait", none: "Nothing to answer", kyle: "Yours to answer" };
const STATUS: Record<string, { label: string; tone?: string }> = {
  drafted: { label: "Waiting for your tap", tone: "good" },
  refused: { label: "Stopped by the checks", tone: "bad" },
  duplicate: { label: "Already drafted" },
};

/**
 * The daily GM session on the Autopilot page (Kyle, Dec 8 2026; docs/GM-SESSION.md): the newest session's summary, its
 * read of each conversation, every reply with what the checks made of it, the rulings it found; the week's runs under.
 */
export function GmDesk({ records, now }: { records: readonly GmSessionRecord[]; now: Date }) {
  const latest = records[0];
  return (
    <section className="card stack-sm" aria-labelledby="gm" id="gm">
      <h2 id="gm" className="eyebrow">GM desk</h2>
      {!latest ? (
        <p className="empty">No GM session yet: it runs each morning about 9:15 AM PT, reads your DMs and drafts replies for your tap.</p>
      ) : (
        <>
          <p>
            <b>{when(latest.intakeAt, now)}</b>: {latest.session.summary}
          </p>
          <p className="muted">DMs read through {when(latest.session.readThrough, now)}.</p>
          {latest.session.conversations.length ? (
            <ul className="plain stack-sm">
              {latest.session.conversations.map((c) => {
                const r = latest.replies.find((x) => x.conv === c.conv);
                const st = r ? STATUS[r.status] : undefined;
                return (
                  <li key={c.conv}>
                    <b>{c.team ?? r?.team ?? c.conv}</b> <span className="tag">{ACTION[c.action] ?? c.action}</span>
                    {st ? <span className={`tag${st.tone ? ` ${st.tone}` : ""}`} style={{ marginLeft: 6 }}>{st.label}</span> : null}
                    <br />
                    <span>{c.read}</span>
                    {c.reply ? (
                      <>
                        <br />
                        <span className="muted">Draft: "{c.reply.text}"</span>
                      </>
                    ) : null}
                    {r?.grade ? (
                      <>
                        <br />
                        <span className="muted">
                          Grade: {r.grade.mePerGame >= 0 ? "+" : ""}
                          {r.grade.mePerGame.toFixed(2)}/g you, {r.grade.themPerGame >= 0 ? "+" : ""}
                          {r.grade.themPerGame.toFixed(2)}/g them; salary {r.grade.salary}.
                        </span>
                      </>
                    ) : null}
                    {r && r.status !== "drafted" && r.reasons.length ? (
                      <>
                        <br />
                        <span className="muted">Why: {r.reasons.join("; ")}</span>
                      </>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="empty">No conversation needed a read.</p>
          )}
          {latest.rulings.length ? (
            <p>
              Possible rulings: {latest.rulings.filter((r) => r.status === "added").length} added to the <a href="/l/hawks/admin#possible">Admin tab</a>
              {latest.rulings.some((r) => r.status === "refused") ? `; ${latest.rulings.filter((r) => r.status === "refused").length} not taken (${latest.rulings.filter((r) => r.status === "refused").flatMap((r) => r.reasons).join("; ")})` : ""}.
            </p>
          ) : null}
          {latest.session.rulingPrs.length ? (
            <ul className="plain">
              {latest.session.rulingPrs.map((p) => (
                <li key={p.url}>
                  Ruling PR (draft): <a href={p.url}>{p.url}</a>
                </li>
              ))}
            </ul>
          ) : null}
          {records.length > 1 ? (
            <>
              <h3 className="eyebrow">Earlier this week</h3>
              <ul className="plain">
                {records.slice(1).map((r) => (
                  <li key={r.draftId}>
                    <b>{when(r.intakeAt, now)}</b>: {r.session.summary.length > 160 ? `${r.session.summary.slice(0, 159).trimEnd()}…` : r.session.summary}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
