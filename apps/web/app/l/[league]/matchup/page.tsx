import { More, Scorebug } from "@/components/Broadcast";
import { latestSnapshot, leagueOr404, teamName } from "@/lib/data";
import { periodLabel, pct, pts, when } from "@/lib/format";
import { latestHawksPlanFields, matchupLine } from "@/lib/hawks";
import { type NflPlan, opponentOf, playoffTable, recordText, swingPlayers } from "@/lib/nfl";
import { NEUTRAL_TEAM, abbrev, shortDate, teamColor, teamLabel } from "@/lib/today";

export const dynamic = "force-dynamic";

/** The matchup page in the redesign's pieces (docs/REDESIGN.md step 2): the scorebug, then the detail. */
export default async function Matchup({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  const base = `/l/${l.id}`;
  if (l.sport === "nba") {
    // Only the matchup's fields (audit P-06), not the roster, the values and the dynasty payload.
    const hawks = await latestHawksPlanFields(l.id, ["teamId", "teams", "matchup", "moreMatchups", "matchupNote"]);
    const plan = hawks?.plan;
    const m = plan?.matchup as (NonNullable<NonNullable<typeof plan>["matchup"]> & { theirStarters?: Array<{ date: string; names: string[] }> }) | undefined;
    const short = (id: string | undefined) => plan?.teams?.find((t) => t.id === id)?.shortName;
    return (
      <section className="stack-sm" aria-labelledby="mu">
        <h2 id="mu" className="sec-h">Matchup</h2>
        {!hawks ? <p className="empty">No daily plan yet, so no matchup odds.</p> : m ? (
          <>
            <Scorebug
              me={{ abbr: abbrev(l.name, short(plan!.teamId)), name: teamLabel(l.name), score: m.expected.toFixed(0), color: teamColor(l.id) }}
              them={{ abbr: abbrev(m.opponentName ?? "Opponent", short(m.opponentTeamId)), name: teamLabel(m.opponentName ?? m.opponentTeamId), score: m.theirExpected.toFixed(0), color: NEUTRAL_TEAM }}
              foot={[`WIN ${pct(m.pWin)}`, `${m.periodLabel ? `PERIOD ${m.periodLabel.toUpperCase()}` : m.dates.join(" + ")} · PROJECTED`]}
            />
            <div className="tiles">
              <div className="tile"><div className="lbl">LIKELY LOW</div><div className="val">{m.p10.toFixed(0)}</div></div>
              <div className="tile"><div className="lbl">EXPECTED</div><div className="val">{m.expected.toFixed(0)}</div></div>
              <div className="tile"><div className="lbl">LIKELY HIGH</div><div className="val">{m.p90.toFixed(0)}</div></div>
            </div>
            {m.theirStarters?.length ? (
              <div className="box" style={{ gap: 6, padding: 12 }}>
                <div className="note-line muted">THEIR STARTERS</div>
                {m.theirStarters.map((d) => <div key={d.date}><b>{shortDate(d.date)}:</b> {d.names.join(", ") || "nobody"}</div>)}
              </div>
            ) : null}
            {(plan!.moreMatchups ?? []).map((o) => (
              <div key={o.opponentTeamId} className="stack-sm">
                <div className="note-line muted">ALSO THIS PERIOD</div>
                <Scorebug
                  me={{ abbr: abbrev(l.name, short(plan!.teamId)), name: teamLabel(l.name), score: o.expected.toFixed(0), color: teamColor(l.id) }}
                  them={{ abbr: abbrev(o.opponentName ?? "Opponent", short(o.opponentTeamId)), name: teamLabel(o.opponentName ?? o.opponentTeamId), score: o.theirExpected.toFixed(0), color: NEUTRAL_TEAM }}
                  foot={[`WIN ${pct(o.pWin)}`, "PROJECTED"]}
                />
              </div>
            ))}
            <p className="notes">{matchupLine(m)} · planned {when(hawks.fetchedAt)}</p>
          </>
        ) : <p className="muted">Matchup odds: {plan?.matchupNote ?? "not computed for this plan"}.</p>}
        <More links={[[`${base}/lineup`, "Lineup and roster"], [`/app/${l.id}`, "Today"]]} />
      </section>
    );
  }
  const snap = await latestSnapshot<NflPlan>(l.id, "plan");
  const plan = snap?.payload;
  if (!plan) return <p className="empty">No plan recorded yet.</p>;
  const myTeam = l.registry?.myTeam ?? null;
  const opp = opponentOf(l.registry, plan.period.week);
  const table = plan.playoffs ? playoffTable(plan.playoffs, myTeam) : undefined;
  const myName = teamName(l, myTeam ?? undefined);
  const oppName = opp !== undefined ? teamName(l, opp) : "Opponent";
  return (
    <>
      <section className="stack-sm" aria-labelledby="week">
        <h2 id="week" className="sec-h">{periodLabel(plan.periodKey)}</h2>
        <Scorebug
          me={{ abbr: abbrev(myName), name: myName, score: pts(plan.myTotal.mean, 0), color: teamColor(l.id) }}
          them={{ abbr: abbrev(oppName), name: oppName, score: plan.opponentTotal ? pts(plan.opponentTotal.mean, 0) : "—", color: NEUTRAL_TEAM }}
          foot={[plan.winProbability !== undefined ? `WIN ${pct(plan.winProbability)}` : "", "PROJECTED"]}
        />
        <div className="tiles two">
          <div className="tile"><div className="lbl">YOU, LIKELY</div><div className="val">{plan.myTotal.p10.toFixed(0)}–{plan.myTotal.p90.toFixed(0)}</div></div>
          <div className="tile"><div className="lbl">THEM, LIKELY</div><div className="val">{plan.opponentTotal ? `${plan.opponentTotal.p10.toFixed(0)}–${plan.opponentTotal.p90.toFixed(0)}` : "—"}</div></div>
        </div>
        <p className="notes">Planned {when(snap!.fetchedAt)}.</p>
      </section>

      <section className="stack-sm" aria-labelledby="swing">
        <h2 id="swing" className="sec-h">Swing players</h2>
        <ul className="prows">
          {swingPlayers(plan).map((s) => (
            <li key={s.name} className="prow">
              <span className="slot">{s.slot}</span>
              <span className="who"><b>{s.name}</b><span>± {s.sdIfPlays.toFixed(1)} · plays {pct(s.pPlay)}</span></span>
              <span className="proj">{s.expected.toFixed(1)}</span>
            </li>
          ))}
        </ul>
        <p className="notes">The starters whose spread matters most (spread × chance to play). The odds already include the opponent&apos;s roster.</p>
      </section>

      {plan.playoffs && table ? (
        <section className="stack-sm" aria-labelledby="playoffs" id="playoffs">
          <h2 className="sec-h">Playoffs</h2>
          <div className="tiles">
            <div className="tile"><div className="lbl">MAKE IT</div><div className="val">{pct(plan.playoffs.mine.playoff)}</div></div>
            <div className="tile"><div className="lbl">WITH A WIN</div><div className="val good">{pct(plan.playoffs.mine.ifWinThisWeek)}</div></div>
            <div className="tile"><div className="lbl">WITH A LOSS</div><div className="val bad">{pct(plan.playoffs.mine.ifLoseThisWeek)}</div></div>
          </div>
          <ul className="prows">
            {table.rows.map((t) => (
              <li key={t.team} className={`prow ${t.team === myTeam ? "me" : ""}`} style={{ background: t.team === myTeam ? "var(--surface-2)" : undefined }}>
                <span className="who"><b style={{ fontWeight: t.team === myTeam ? 700 : 500 }}>{teamName(l, t.team)}</b><span>{recordText(t.record) ?? "no games read"} · {t.expectedWins.toFixed(1)} exp wins · {t.weeklyMean.toFixed(0)} a week · title {pct(t.champion)}</span></span>
                <span className="bar" aria-hidden="true"><span style={{ width: `${Math.round(100 * t.playoff)}%` }} /></span>
                <span style={{ width: 44, textAlign: "right", fontWeight: t.team === myTeam ? 700 : 400 }}>{pct(t.playoff)}</span>
              </li>
            ))}
          </ul>
          <p className="notes">{plan.playoffs.spots} spots · {plan.playoffs.mine.expectedWins.toFixed(1)} expected wins left.</p>
          {plan.playoffs.notes.length ? <ul className="notes" style={{ margin: 0, paddingLeft: 18 }}>{plan.playoffs.notes.map((n, k) => <li key={k}>{n}</li>)}</ul> : null}
        </section>
      ) : null}
    </>
  );
}
