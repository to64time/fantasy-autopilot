import { BASEBALL_DRAFT_KIND, type BoardPlayer, type DraftBoard, draftSummary } from "@fa/planner/mlb-draft-day";
import { snapshots } from "@fa/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

const money = (x: number) => (Math.abs(x) >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : `$${Math.round(x / 1e3).toLocaleString("en-US")}K`);
const pct = (x: number | undefined) => (x === undefined ? "" : `${Math.round(x * 100)}%`);

function PlayerRow({ p, mark }: { p: BoardPlayer; mark?: string }) {
  return (
    <tr>
      <td>
        {mark ? <b>{mark} </b> : null}
        {p.name} <span className="muted">{p.pos}, {p.kind === "HS" ? "HS" : "college"}{p.club ? `, ${p.club}` : ""}</span>
      </td>
      <td className="r">#{p.pick}</td>
      <td className="r">{money(p.bonus)}</td>
      <td className="r">${p.valueM.toFixed(1)}M</td>
      <td className="r">{p.totalM !== undefined ? `$${p.totalM.toFixed(1)}M` : ""}</td>
      <td className="r">{pct(p.there)}</td>
      <td>{p.fits ? "" : <span className="tag bad">pool</span>}</td>
    </tr>
  );
}

/**
 * Gwinnett's rookie draft day board (Kyle, Dec 16 2026: "lets do all of them. take your time and build them correct";
 * docs/BASEBALL-DRAFT-DAY.md): the newest `baseball-draft` snapshot. Before the draft, a plan for each slot Gwinnett can
 * have inside its pool; once FODS's draft room opens, who is gone, Gwinnett's picks and pool, the pick to make (the
 * most value over simulated drafts, never one the pool cannot pay), the chance each player lasts, and the only trades
 * the CBA allows (another team's competitive-balance pick). Read only: Kyle makes each pick on FODS; a trade offer
 * goes out on his Approve through the trade agent.
 */
export default async function DraftDay() {
  const [row] = await db()
    .select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt })
    .from(snapshots)
    .where(and(isNull(snapshots.leagueId), eq(snapshots.kind, BASEBALL_DRAFT_KIND)))
    .orderBy(desc(snapshots.fetchedAt))
    .limit(1);
  const b = row?.payload as DraftBoard | undefined;
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Draft day</h1>
      {!b ? (
        <p className="empty">No board yet: the first one comes the morning after the desk&apos;s next read.</p>
      ) : (
        <>
          <p>{draftSummary(b)}</p>
          <p className="muted">
            Built {when(row!.fetchedAt)} from {b.source === "room" ? "a read of FODS's draft room" : b.source === "desk" ? "the desk's morning read of the draft room" : "no read of the room yet"}. While the room is open it is read hourly, every 15
            minutes when you are 3 picks away. Picks are yours to make on <a href="https://frontofficedynastysports.com/baseball/draft-room">FODS</a>. <a href="/baseball">The desk</a> ·{" "}
            <a href="/baseball/trades">trade talks</a>
          </p>

          {b.recommend ? (
            <section className="card stack-sm" aria-labelledby="d-pick">
              <h2 id="d-pick" className="eyebrow">Pick No. {b.recommend.overall}</h2>
              <p>
                Take <b>{b.recommend.player.name}</b> ({b.recommend.player.pos}, #{b.recommend.player.pick} in the real draft, {money(b.recommend.player.bonus)}){b.recommend.player.there !== undefined && b.recommend.player.there < 0.995 ? `, ${pct(b.recommend.player.there)} he lasts` : ""}. Why: {b.recommend.why}.
              </p>
              {b.recommend.alternatives.length ? (
                <p className="muted">
                  If he&apos;s gone, in order: {b.recommend.alternatives.map((a) => `${a.name} (${money(a.bonus)}${a.there !== undefined && a.there < 0.995 ? `, ${pct(a.there)}` : ""})`).join(", ")}.
                </p>
              ) : null}
            </section>
          ) : null}

          <section className="card stack-sm" aria-labelledby="d-mine">
            <h2 id="d-mine" className="eyebrow">Gwinnett&apos;s picks and pool</h2>
            <p>{b.order.note}</p>
            <ul className="plain">
              {b.mine.map((m) => (
                <li key={m.overall}>
                  No. {m.overall}: {m.player ? `${m.player}${m.bonus !== undefined ? ` (${money(m.bonus)})` : ""}` : <span className="muted">to come</span>}
                </li>
              ))}
            </ul>
            <p>
              Pool: {money(b.pool.left)} left of {money(b.pool.total)}
              {b.pool.source === "slots" ? " (assumed from the real draft's slot values)" : b.pool.source === "config" ? " (by hand)" : " (FODS)"}; spent {money(b.pool.spent)}.
            </p>
          </section>

          {b.plans.length ? (
            <section className="card stack-sm" aria-labelledby="d-plans">
              <h2 id="d-plans" className="eyebrow">The plan for each slot you can have</h2>
              <p className="muted">If the league took players in the real draft&apos;s order: the six picks with the most value the slot&apos;s pool can pay.</p>
              <div className="scroll">
                <table>
                  <thead>
                    <tr><th scope="col">Slot</th><th scope="col" className="r">Pool</th><th scope="col" className="r">Value</th><th scope="col">Picks</th></tr>
                  </thead>
                  <tbody>
                    {b.plans.map((p) => (
                      <tr key={p.slot}>
                        <td>{p.slot}</td>
                        <td className="r">${p.poolM.toFixed(2)}M</td>
                        <td className="r">${p.valueM.toFixed(1)}M</td>
                        <td>{p.picks.map((x) => `${x.overall}: ${x.name} (#${x.pick}, $${x.bonusM.toFixed(2)}M)`).join(" · ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          <section className="card stack-sm" aria-labelledby="d-avail">
            <h2 id="d-avail" className="eyebrow">Best available</h2>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Player</th><th scope="col" className="r">Real pick</th><th scope="col" className="r">Bonus</th><th scope="col" className="r">Value</th><th scope="col" className="r">With the rest</th><th scope="col" className="r">Lasts</th><th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {b.available.map((p) => (
                    <PlayerRow key={p.mlbamId} p={p} {...(b.recommend?.player.mlbamId === p.mlbamId ? { mark: "→" } : {})} />
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted">Value: the league&apos;s dollars for the next nine MLB seasons. &quot;With the rest&quot;: his value plus what your later picks add with the pool he leaves. &quot;Lasts&quot;: the chance he is still there at your next pick.</p>
          </section>

          {b.made.length ? (
            <section className="card stack-sm" aria-labelledby="d-made">
              <h2 id="d-made" className="eyebrow">Picks made ({b.made.length})</h2>
              <details>
                <summary>Every pick so far</summary>
                <ul className="plain">
                  {b.made.map((m, i) => (
                    <li key={`${m.overall ?? i}-${m.player}`}>
                      {m.overall ? `No. ${m.overall}` : "—"} {m.team ? <span className="muted">{m.team}</span> : null}: {m.mine ? <b>{m.player}</b> : m.player}
                      {m.unmatched ? <span className="tag warn">not in the class file</span> : null}
                    </li>
                  ))}
                </ul>
              </details>
            </section>
          ) : null}

          <section className="card stack-sm" aria-labelledby="d-trades">
            <h2 id="d-trades" className="eyebrow">Trading up or down</h2>
            <p>{b.trades.note}</p>
            {b.trades.ideas.length ? (
              <ul className="plain">
                {b.trades.ideas.map((t) => (
                  <li key={t.key}>
                    <b>{t.team}</b>: {t.text} <span className="muted">Gwinnett +${t.gwinnettGainM.toFixed(1)}M, {t.team} +${t.partnerGainM.toFixed(1)}M</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <section className="card stack-sm" aria-labelledby="d-notes">
            <h2 id="d-notes" className="eyebrow">How the board reads it</h2>
            <ul className="plain">{b.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
            {b.questions.length ? (
              <>
                <h3 className="eyebrow">Open questions for the commissioner</h3>
                <ul className="plain">{b.questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
              </>
            ) : null}
          </section>
        </>
      )}
    </main>
  );
}
