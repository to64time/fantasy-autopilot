import { FINISH_KIND, type FinishSnapshot } from "@fa/planner/nba-finish-odds";
import { latestSnapshot, leagueOr404 } from "@/lib/data";
import { chance, finishLine, oddsByConference, oddsNotes, pickSummary, slotChances } from "@/lib/finish-odds";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * The finish odds and lottery chances (Kyle, Nov 30 2026: "Build the playoff-chance model", "Every finish zone", "also
 * build it out for lottery chances"; docs/NBA-FINISH-ODDS.md): the nightly `hawks-finish-odds` snapshot. Read-only.
 */
export default async function Odds({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  if (l.sport !== "nba") return <p className="empty">Finish odds are built for the Hawks&apos; league only.</p>;
  const snap = await latestSnapshot<FinishSnapshot>(l.id, FINISH_KIND);
  if (!snap) return <p className="empty">No finish odds yet. They are built each night with the league map, once the worker runs the version that has them.</p>;
  const s = snap.payload;
  const me = s.odds.find((o) => o.teamId === s.myTeamId);
  const tables = oddsByConference(s);
  return (
    <>
      {me ? (
        <section className="card stack-sm" aria-labelledby="mine">
          <h2 id="mine" className="eyebrow">{me.name} · {me.wins}-{me.losses} now, about {me.expectedWins.toFixed(0)}-{me.expectedLosses.toFixed(0)} at the end</h2>
          <div className="tiles">
            <div className="tile"><div className="lbl">TOP 6 SEED</div><div className="val">{chance(me.pTop6)}</div><div className="txt">a playoff seed outright</div></div>
            <div className="tile"><div className="lbl">PLAY-IN</div><div className="val">{chance(me.pPlayIn)}</div><div className="txt">seeds 7-10; playoffs {chance(me.pPlayoffs)}</div></div>
            <div className="tile"><div className="lbl">LOTTERY</div><div className="val">{chance(me.pLottery)}</div><div className="txt">{me.expectedBalls.toFixed(1)} balls on average</div></div>
            <div className="tile"><div className="lbl">3 BALLS</div><div className="val">{chance(me.pThreeBalls)}</div><div className="txt">outside the play-in, not bottom 3</div></div>
            <div className="tile"><div className="lbl">BOTTOM 3</div><div className="val">{chance(me.pBottomThree)}</div><div className="txt">2 balls, no lower than 12th</div></div>
            <div className="tile"><div className="lbl">#1 PICK</div><div className="val">{chance(me.pFirstPick)}</div><div className="txt">balls ÷ 37</div></div>
          </div>
          <p className="note-line">{finishLine(me)}</p>
        </section>
      ) : null}

      <section className="card stack-sm" aria-labelledby="picks">
        <h2 id="picks" className="eyebrow">Your 2027 firsts in the lottery</h2>
        {s.picks.length ? (
          s.picks.map((p) => {
            const sum = pickSummary(p);
            const dist = p.pickDist ?? [];
            const top = Math.max(0.0001, ...dist);
            return (
              <div key={`${p.year}-${p.from}`} className="stack-sm">
                <p style={{ margin: 0 }}><b>{p.fromName ?? p.from}</b> · {sum.text}</p>
                {(p.pLottery ?? 0) > 0 ? (
                  <div role="img" aria-label={`Chance of each pick 1 to 16 for ${p.fromName ?? p.from}'s first`} style={{ display: "grid", gridTemplateColumns: "repeat(16, minmax(0, 1fr))", gap: 2, alignItems: "end", height: 64 }}>
                    {dist.map((x, i) => (
                      <div key={i} title={`#${i + 1}: ${chance(x)}`} style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", height: "100%" }}>
                        <div style={{ height: `${Math.round((48 * x) / top)}px`, background: i < 4 ? "var(--go)" : "var(--muted)", borderRadius: 2 }} />
                        <div style={{ fontSize: 10, textAlign: "center", color: "var(--muted)" }}>{i + 1}</div>
                      </div>
                    ))}
                  </div>
                ) : null}
                {(p.pLottery ?? 0) > 0 ? <details><summary className="muted" style={{ fontSize: 13 }}>Each pick&apos;s chance</summary><p className="notes">{slotChances(dist)}</p></details> : null}
              </div>
            );
          })
        ) : (
          <p className="empty">No 2027 first on the Hawks&apos; Fantrax roster tonight.</p>
        )}
      </section>

      {tables.map((t) => (
        <section key={t.conference} className="card stack-sm" aria-labelledby={`c-${t.conference}`}>
          <h2 id={`c-${t.conference}`} className="eyebrow">{t.conference}</h2>
          <div style={{ overflowX: "auto" }}>
            <table style={{ minWidth: 560, fontSize: 14 }}>
              <thead>
                <tr><th style={{ textAlign: "left" }}>Team</th><th>Now</th><th>Wins</th><th>Top 6</th><th>Play-in</th><th>Playoffs</th><th>3 balls</th><th>Bottom 3</th><th>#1 pick</th></tr>
              </thead>
              <tbody>
                {t.rows.map((r) => (
                  <tr key={r.teamId} style={{ fontWeight: r.me ? 700 : 400 }}>
                    <td style={{ textAlign: "left" }}>{r.name}</td>
                    <td>{r.wins}-{r.losses}</td>
                    <td>{r.expectedWins.toFixed(1)}</td>
                    <td>{chance(r.pTop6)}</td>
                    <td>{chance(r.pPlayIn)}</td>
                    <td>{chance(r.pPlayoffs)}</td>
                    <td>{chance(r.pThreeBalls)}</td>
                    <td>{chance(r.pBottomThree)}</td>
                    <td>{chance(r.pFirstPick)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}

      <section className="stack-sm">
        <p className="notes">Built {when(snap.fetchedAt)} · {s.model}.</p>
        {oddsNotes(s).map((n) => (
          <p key={n} className="notes">{n}</p>
        ))}
      </section>
    </>
  );
}
