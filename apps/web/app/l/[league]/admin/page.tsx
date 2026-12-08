import { money } from "@fa/rules";
import { Flash } from "@/components/Flash";
import { actUrl } from "@/lib/act";
import { adminView, askTier } from "@/lib/admin-desk";
import { leagueOr404 } from "@/lib/data";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

const day = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const pacificDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(d);
const STATUS_TAG: Record<string, { text: string; tone: string }> = { open: { text: "Not asked", tone: "warn" }, asked: { text: "Asked", tone: "" }, settled: { text: "Settled", tone: "good" }, dropped: { text: "Dropped", tone: "" } };

/**
 * The league admin desk (Kyle, Dec 8 2026: "start building the league admin desk"; docs/ADMIN-DESK.md): the
 * commissioner's rulings, the questions still open for him, Possible rulings from his Slack posts (Confirm / Not a
 * ruling), fees owed, deadlines in the next 30 days and requests waiting on him. Ask Memphis drafts one short DM;
 * nothing on this page posts anything or changes a rule.
 */
export default async function Admin({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  if (l.id !== "hawks") return <p className="empty">This league has no admin desk.</p>;
  const today = pacificDay(new Date());
  const { board, drafts, candidatesAt } = await adminView(db(), l.id, today);
  const sends = askTier() === "approve";
  const qText = (id: string) => board.open.find((q) => q.id === id)?.question ?? id;
  return (
    <>
      <Flash sp={await searchParams} />
      <section className="card stack-sm" aria-labelledby="desk">
        <h2 id="desk" className="eyebrow">League admin desk</h2>
        <div className="tiles">
          <div className="tile"><div className="lbl">OPEN QUESTIONS</div><div className="val">{board.open.length}</div><div className="txt">for the commissioner</div></div>
          <div className="tile"><div className="lbl">TO CONFIRM</div><div className="val">{board.possible.length}</div><div className="txt">possible rulings</div></div>
          <div className="tile"><div className="lbl">FEES</div><div className="val">{board.fees.length}</div><div className="txt">unpaid</div></div>
          <div className="tile"><div className="lbl">NEXT DEADLINE</div><div className="val">{board.deadlines[0] ? `${board.deadlines[0].daysLeft}d` : "none"}</div><div className="txt">{board.deadlines[0] ? day(board.deadlines[0].date) : "in 30 days"}</div></div>
        </div>
      </section>

      <section id="possible" className="card stack-sm" aria-labelledby="possible-h">
        <h2 id="possible-h" className="eyebrow">Possible rulings · {board.possible.length}</h2>
        {board.possible.length ? board.possible.map((c) => (
          <div key={c.postId} className="stack-sm">
            <div className="muted">{c.where} · {when(new Date(c.at))}{c.permalink ? <> · <a href={c.permalink}>Slack</a></> : null}</div>
            <p style={{ margin: 0, padding: 8, background: "var(--chip)", borderRadius: 8 }}>{c.text}</p>
            <div className="muted">May answer: {c.questionIds.map(qText).join(" / ")}</div>
            <form action={actUrl("saveDeskDecision")} method="post" className="row" style={{ gap: 6 }}>
              <input type="hidden" name="league" value={l.id} />
              <input type="hidden" name="post" value={c.postId} />
              <button type="submit" name="status" value="confirmed" className="btn">Confirm</button>
              <button type="submit" name="status" value="rejected" className="btn">Not a ruling</button>
            </form>
          </div>
        )) : <p className="ink2">None. The hourly Slack read flags any post by the commissioner, in his channels or your DMs, that touches an open question.{candidatesAt ? ` Last found ${when(candidatesAt)}.` : ""}</p>}
        {board.confirmed.length ? (
          <div className="stack-sm">
            <p className="notes"><b>Confirmed, waiting to go into the rules ({board.confirmed.length}):</b> the next chat on this repo writes each into the desk and the ruleset with its source, in a PR.</p>
            <ul>{board.confirmed.map((c) => <li key={c.postId}>{c.questionIds.map(qText).join(" / ")}: &quot;{c.text}&quot;</li>)}</ul>
          </div>
        ) : null}
      </section>

      <section id="ask" className="card stack-sm" aria-labelledby="ask-h">
        <h2 id="ask-h" className="eyebrow">Open questions · {board.open.length}</h2>
        {board.open.length ? (
          <form action={actUrl("askMemphisAction")} method="post" className="stack-sm">
            <input type="hidden" name="league" value={l.id} />
            {board.open.map((q) => (
              <label key={q.id} className="row" style={{ gap: 8, alignItems: "flex-start" }}>
                <input type="checkbox" name="q" value={q.id} defaultChecked={q.status === "open"} />
                <span><b>{q.question}</b> <span className={`tag ${STATUS_TAG[q.status]?.tone ?? ""}`}>{STATUS_TAG[q.status]?.text ?? q.status}{q.askedAt ? ` ${day(q.askedAt)}` : ""}</span><br /><span className="muted">{q.why} Source: {q.source.locator}.</span></span>
              </label>
            ))}
            <div><button type="submit" className="btn">Ask Memphis</button></div>
            <p className="notes">{sends ? "Drafts one short DM with the ticked questions; Approve on your to-do sends it from your Slack, as you." : "Drafts one short DM with the ticked questions on your to-do. You send it yourself in Slack, then tap Done."}</p>
          </form>
        ) : <p className="ink2">No open questions.</p>}
        {drafts.length ? (
          <div className="stack-sm">
            <p className="notes"><b>Drafted, not sent yet:</b></p>
            {drafts.map((d) => <pre key={d.id} style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: 0, padding: 8, background: "var(--chip)", borderRadius: 8 }}>{d.text}</pre>)}
          </div>
        ) : null}
      </section>

      <section className="card stack-sm" aria-labelledby="due-h">
        <h2 id="due-h" className="eyebrow">Fees and deadlines</h2>
        {board.fees.length ? <ul>{board.fees.map((f) => <li key={f.id}><b>{f.summary}</b>{f.due ? <span className="muted"> · due {when(new Date(f.due))}</span> : null}</li>)}</ul> : <p className="ink2">No fee unpaid on the ledger.</p>}
        {board.deadlines.length ? (
          <ul>{board.deadlines.map((d) => <li key={d.id}><b>{day(d.date)}</b> <span className="muted">({d.daysLeft === 0 ? "today" : `in ${d.daysLeft} day${d.daysLeft === 1 ? "" : "s"}`})</span>: {d.title}</li>)}</ul>
        ) : <p className="ink2">No deadline in the next 30 days.</p>}
        {board.applications.length ? <ul>{board.applications.map((a) => <li key={a.what}><b>{a.what}</b>{a.amount !== undefined ? ` (${money(a.amount)})` : ""}: {a.status}{a.until ? `, until ${day(a.until)}` : ""}</li>)}</ul> : null}
      </section>

      <section className="card tight" aria-labelledby="rulings-h">
        <h2 id="rulings-h" className="eyebrow" style={{ margin: "0 8px 8px" }}>Rulings · {board.rulings.length}</h2>
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Date</th><th scope="col">Ruling</th><th scope="col">Source</th></tr></thead>
            <tbody>{board.rulings.map((r) => (
              <tr key={r.id}>
                <td className="nw">{day(r.date)}</td>
                <td>{r.text}{r.topic ? <span className="muted"> · {r.topic}</span> : null}</td>
                <td>{r.source.url ? <a href={r.source.url}>{r.source.locator}</a> : r.source.locator}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </section>

      {board.closed.length ? <p className="notes">Settled or dropped without a ruling: {board.closed.map((q) => `${q.question} (${q.note ?? q.status})`).join(" ")}</p> : null}
      <p className="notes">Rulings and questions live in leagues/hawks/admin-desk.json, every row with its source; a confirmed ruling changes the rules only in a PR. Nothing on this page posts to the league.</p>
    </>
  );
}
