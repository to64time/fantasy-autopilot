import { latestSnapshot, leagueOr404, teamName } from "@/lib/data";
import { periodLabel, pct, pts, when } from "@/lib/format";
import { latestHawksPlan, matchupLine } from "@/lib/hawks";
import { type NflPlan, opponentOf, playoffTable, recordText, swingPlayers } from "@/lib/nfl";

export const dynamic = "force-dynamic";

export default async function Matchup({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  if (l.sport === "nba") {
    const hawks = await latestHawksPlan(l.id);
    const m = hawks?.plan.matchup;
    return (
      <section className="card stack-sm">
        <h2 className="eyebrow">Matchup</h2>
        {!hawks ? <p className="empty">No daily plan yet, so no matchup odds.</p> : m ? (
          <>
            <div className="versus num">
              <div><div style={{ fontWeight: 700 }}>{l.name}</div><div className="big">{m.expected.toFixed(0)}</div><div className="muted" style={{ fontSize: 14 }}>likely {m.p10.toFixed(0)} to {m.p90.toFixed(0)}</div></div>
              <div style={{ textAlign: "right" }}><div style={{ fontWeight: 700 }}>{m.opponentName ?? m.opponentTeamId}</div><div className="big muted">{m.theirExpected.toFixed(0)}</div></div>
            </div>
            <div className="row" style={{ gap: 10 }}>
              <div className="meter" role="img" aria-label={`Chance to win: ${pct(m.pWin)}`}><span style={{ width: `${Math.round(100 * m.pWin)}%` }} /></div>
              <span className="num good" style={{ fontWeight: 700 }}>{pct(m.pWin)} to win</span>
            </div>
            <p className="muted">{matchupLine(m)} · planned {when(hawks.fetchedAt)}</p>
            {(hawks.plan.moreMatchups ?? []).map((o) => (
              <div key={o.opponentTeamId} className="stack-sm" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <span><span className="muted">Also this period vs</span> <strong>{o.opponentName ?? o.opponentTeamId}</strong></span>
                  <span className="num">{o.expected.toFixed(0)} – {o.theirExpected.toFixed(0)}</span>
                </div>
                <div className="row" style={{ gap: 10 }}>
                  <div className="meter" role="img" aria-label={`Chance to win: ${pct(o.pWin)}`}><span style={{ width: `${Math.round(100 * o.pWin)}%` }} /></div>
                  <span className="num good" style={{ fontWeight: 700 }}>{pct(o.pWin)} to win</span>
                </div>
              </div>
            ))}
          </>
        ) : <p className="muted">Matchup odds: {hawks.plan.matchupNote ?? "not computed for this plan"}.</p>}
      </section>
    );
  }
  const snap = await latestSnapshot<NflPlan>(l.id, "plan");
  const plan = snap?.payload;
  if (!plan) return <p className="empty">No plan recorded yet.</p>;
  const myTeam = l.registry?.myTeam ?? null;
  const opp = opponentOf(l.registry, plan.period.week);
  const table = plan.playoffs ? playoffTable(plan.playoffs, myTeam) : undefined;
  return (
    <>
      <section className="card stack-sm" aria-labelledby="week">
        <h2 id="week" className="eyebrow">{periodLabel(plan.periodKey)} · planned {when(snap!.fetchedAt)}</h2>
        <div className="versus num">
          <div><div style={{ fontWeight: 700 }}>{teamName(l, myTeam ?? undefined)}</div><div className="big">{pts(plan.myTotal.mean)}</div><div className="muted" style={{ fontSize: 14 }}>likely {plan.myTotal.p10.toFixed(0)} to {plan.myTotal.p90.toFixed(0)}</div></div>
          <div style={{ textAlign: "right" }}><div style={{ fontWeight: 700 }}>{opp !== undefined ? teamName(l, opp) : "Opponent"}</div><div className="big muted">{plan.opponentTotal ? pts(plan.opponentTotal.mean) : "—"}</div><div className="muted" style={{ fontSize: 14 }}>{plan.opponentTotal ? `likely ${plan.opponentTotal.p10.toFixed(0)} to ${plan.opponentTotal.p90.toFixed(0)}` : ""}</div></div>
        </div>
        {plan.winProbability !== undefined ? (
          <div className="row" style={{ gap: 10 }}>
            <div className="meter" role="img" aria-label={`Chance to win: ${pct(plan.winProbability)}`}><span style={{ width: `${Math.round(100 * plan.winProbability)}%` }} /></div>
            <span className="num good" style={{ fontWeight: 700 }}>{pct(plan.winProbability)} to win</span>
          </div>
        ) : null}
      </section>
      <section className="card tight" aria-labelledby="swing">
        <h2 id="swing" className="eyebrow" style={{ margin: "0 8px 8px" }}>Swing players</h2>
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Player</th><th scope="col" className="r">Proj</th><th scope="col" className="r">Spread</th><th scope="col" className="r">Plays</th></tr></thead>
            <tbody>{swingPlayers(plan).map((s) => <tr key={s.name}><td>{s.name} <span className="muted">{s.slot}</span></td><td className="r">{s.expected.toFixed(1)}</td><td className="r">± {s.sdIfPlays.toFixed(1)}</td><td className="r">{pct(s.pPlay)}</td></tr>)}</tbody>
          </table>
        </div>
        <p className="notes" style={{ margin: "8px 8px 0" }}>The starters whose spread matters most (spread × chance to play). The opponent&apos;s lineup detail arrives with a later plan version; the odds already include their roster.</p>
      </section>
      {plan.playoffs && table ? (
        <section className="card tight" aria-labelledby="playoffs">
          <h2 id="playoffs" className="eyebrow" style={{ margin: "0 8px 8px" }}>Playoffs</h2>
          <p style={{ margin: "0 8px 10px" }}>Make the playoffs: <b>{pct(plan.playoffs.mine.playoff)}</b> · with a win this week {pct(plan.playoffs.mine.ifWinThisWeek)}, with a loss {pct(plan.playoffs.mine.ifLoseThisWeek)} · {plan.playoffs.mine.expectedWins.toFixed(1)} expected wins · {plan.playoffs.spots} spots</p>
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Team</th><th scope="col">Record</th><th scope="col" className="r">Exp wins</th><th scope="col" className="r">PPG</th><th scope="col" className="r">Playoffs</th><th scope="col" className="r">Title</th></tr></thead>
              <tbody>{table.rows.map((t) => (
                <tr key={t.team} className={t.team === myTeam ? "me" : undefined}><td>{teamName(l, t.team)}</td><td className="nw">{recordText(t.record) ?? "0-0"}</td><td className="r">{t.expectedWins.toFixed(1)}</td><td className="r">{t.weeklyMean.toFixed(0)}</td><td className="r">{pct(t.playoff)}</td><td className="r">{pct(t.champion)}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <ul className="notes" style={{ margin: "8px 8px 0", paddingLeft: 18 }}>{plan.playoffs.notes.map((n, k) => <li key={k}>{n}</li>)}</ul>
        </section>
      ) : null}
    </>
  );
}
