import type { RegisteredLeague } from "@fa/db";
import { Flash } from "@/components/Flash";
import { TodoList } from "@/components/TodoList";
import { latestSnapshot, leagueOr404, teamName, todo } from "@/lib/data";
import { periodLabel, pct, pts, when } from "@/lib/format";
import { HawksToday, latestHawksPlan } from "@/lib/hawks";
import { type NflPlan, nextOpponents, opponentOf, playoffTable, recordText, swingPlayers } from "@/lib/nfl";

export const dynamic = "force-dynamic";

export default async function ThisWeek({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<{ flash?: string; tone?: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  const items = await todo(l.id);
  const list = (
    <>
      <Flash sp={await searchParams} />
      <TodoList needsYou={items.needsYou} fyi={items.fyi} emptyText={`Nothing is waiting on you in ${l.name}.`} back={`/l/${l.id}`} />
    </>
  );
  if (l.sport === "mlb") {
    return (
      <>
        {list}
        <section className="card stack-sm">
          <h2 className="eyebrow">The desk</h2>
          <p>The morning read of Gwinnett, the AAA league and its Slack, and the offseason plan, are on the <a href="/baseball">Baseball page</a>.</p>
        </section>
      </>
    );
  }
  if (l.sport === "nba") {
    const hawks = await latestHawksPlan(l.id);
    return (
      <>
        {list}
        <HawksToday hawks={hawks} />
      </>
    );
  }
  return <NflWeek l={l} list={list} />;
}

const DAY_NAME: Record<string, string> = { Sun: "Sunday", Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday" };

function clock(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

async function NflWeek({ l, list }: { l: RegisteredLeague; list: React.ReactNode }) {
  const snap = await latestSnapshot<NflPlan>(l.id, "plan");
  const plan = snap?.payload;
  const week = plan?.period.week;
  const opp = opponentOf(l.registry, week);
  const myTeam = l.registry?.myTeam ?? null;
  const table = plan?.playoffs ? playoffTable(plan.playoffs, myTeam) : undefined;
  const alert = l.registry?.waivers?.alert;
  const upcoming = nextOpponents(l.registry, week);
  return (
    <div className="split">
      <div className="main stack">
        {list}
        {!plan ? <section className="card"><p className="empty">No plan recorded yet. The first plan follows the first roster read.</p></section> : (
          <section aria-labelledby="matchup" className="card stack-sm">
            <h2 id="matchup" className="eyebrow">{periodLabel(plan.periodKey)} matchup · planned {when(snap!.fetchedAt)}</h2>
            <div className="versus num">
              <div>
                <div style={{ fontWeight: 700 }}>{teamName(l, myTeam ?? undefined)}</div>
                <div className="big">{pts(plan.myTotal.mean)}</div>
                <div className="muted" style={{ fontSize: 14 }}>likely {plan.myTotal.p10.toFixed(0)} to {plan.myTotal.p90.toFixed(0)}</div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontWeight: 700 }}>{opp !== undefined ? teamName(l, opp) : "Opponent"}</div>
                <div className="big muted">{plan.opponentTotal ? pts(plan.opponentTotal.mean) : "—"}</div>
                <div className="muted" style={{ fontSize: 14 }}>{plan.opponentTotal ? `likely ${plan.opponentTotal.p10.toFixed(0)} to ${plan.opponentTotal.p90.toFixed(0)}` : "no projection"}</div>
              </div>
            </div>
            {plan.winProbability !== undefined ? (
              <div className="row" style={{ gap: 10 }}>
                <div className="meter" role="img" aria-label={`Chance to win: ${pct(plan.winProbability)}`}><span style={{ width: `${Math.round(100 * plan.winProbability)}%` }} /></div>
                <span className="num good" style={{ fontWeight: 700 }}>{pct(plan.winProbability)} to win</span>
              </div>
            ) : null}
            <div>
              <div style={{ fontWeight: 700, margin: "6px 0" }}>Swing players</div>
              <div className="scroll">
                <table>
                  <thead><tr><th scope="col">Player</th><th scope="col" className="r">Proj</th><th scope="col" className="r">Spread</th><th scope="col" className="r">Plays</th></tr></thead>
                  <tbody>
                    {swingPlayers(plan).map((s) => (
                      <tr key={s.name}><td>{s.name} <span className="muted">{s.slot}</span></td><td className="r">{s.expected.toFixed(1)}</td><td className="r">± {s.sdIfPlays.toFixed(1)}</td><td className="r">{pct(s.pPlay)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}
        <section aria-labelledby="next" className="card">
          <h2 id="next" className="eyebrow">Coming up</h2>
          <ul className="plain">
            <li className="row" style={{ justifyContent: "space-between" }}><span>Sunday 8:30 AM</span><span className="muted">Full plan before the early games</span></li>
            <li className="row" style={{ justifyContent: "space-between" }}><span>90 min before each of your games</span><span className="muted">Late-scratch check</span></li>
            {alert ? <li className="row" style={{ justifyContent: "space-between" }}><span>{DAY_NAME[alert.day] ?? alert.day} {clock(alert.time)}</span><span className="muted">Waiver claims alert (<a href={`/l/${l.id}/settings`}>change</a>)</span></li> : null}
            {upcoming.length ? <li className="row" style={{ justifyContent: "space-between" }}><span>{upcoming.map((u) => `Week ${u.week}`).join(" · ")}</span><span className="muted">{upcoming.map((u) => `vs ${teamName(l, u.team)}`).join(" · ")}</span></li> : null}
          </ul>
        </section>
      </div>
      <aside className="side stack">
        {plan?.playoffs ? (
          <section aria-labelledby="season" className="card stack-sm num">
            <h2 id="season" className="eyebrow">Season</h2>
            <div className="stats">
              <div className="stat"><div className="label">Make playoffs</div><div className="mid">{pct(plan.playoffs.mine.playoff)}</div></div>
              <div className="stat"><div className="label">Win the title</div><div className="mid">{pct(plan.playoffs.mine.champion)}</div></div>
              <div className="stat"><div className="label">Expected wins</div><div className="mid">{plan.playoffs.mine.expectedWins.toFixed(1)}</div></div>
            </div>
            {plan.playoffs.mine.ifWinThisWeek !== undefined && plan.playoffs.mine.ifLoseThisWeek !== undefined ? (
              <p className="ink2" style={{ fontSize: 14, borderTop: "1px solid var(--line-soft)", paddingTop: 10 }}>This week: playoffs <b>{pct(plan.playoffs.mine.ifWinThisWeek)}</b> with a win, <b>{pct(plan.playoffs.mine.ifLoseThisWeek)}</b> with a loss.</p>
            ) : null}
          </section>
        ) : null}
        {table ? (
          <section aria-labelledby="odds" className="card tight">
            <h2 id="odds" className="eyebrow" style={{ margin: "0 8px 8px" }}>Playoff odds</h2>
            <div className="scroll">
              <table style={{ fontSize: 15 }}>
                <thead><tr><th scope="col">Team</th><th scope="col">W-L</th><th scope="col" className="r">PPG</th><th scope="col" className="r">Playoffs</th></tr></thead>
                <tbody>
                  {table.rows.map((t) => (
                    <tr key={t.team} className={t.team === myTeam ? "me" : undefined}><td>{teamName(l, t.team)}</td><td className="nw">{recordText(t.record) ?? "0-0"}</td><td className="r">{t.weeklyMean.toFixed(0)}</td><td className="r">{pct(t.playoff)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="notes" style={{ margin: "8px 8px 0", paddingLeft: 18 }}>{plan!.playoffs!.notes.map((n, k) => <li key={k}>{n}</li>)}</ul>
          </section>
        ) : null}
      </aside>
    </div>
  );
}
