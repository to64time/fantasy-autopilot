import { chance } from "@fa/planner/nba-finish-odds";
import { TANK_FLOOR, TANK_KIND, type TankGame, type TankSnapshot, type TankTrendPoint, cushionText, tankSummary } from "@fa/planner/nba-tank";
import { latestSnapshot, latestSnapshotField, leagueOr404, openTankMoves } from "@/lib/data";
import { statusLabel, when } from "@/lib/format";
import { moveTitle, movePath } from "@/lib/todo";

export const dynamic = "force-dynamic";

const ord = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
const span = (r: { from: number; to: number }) => (r.from === r.to ? ord(r.from) : `${ord(r.from)}-${ord(r.to)}`);
const pct = (x: number | undefined) => (x === undefined ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(Math.round(100 * x))}%`);
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * The tank tracker (Kyle, Dec 10 2026: "ok lets start with 1", the tank tracker; docs/TANK-TRACKER.md): the Hawks
 * against the line between the 3rd- and the 4th-worst record, the race for the 3 worst, the trend, the day's game and
 * what each move on the table would cost the tank. Built each night after the finish odds (`hawks-tank`). Read-only:
 * lineups stay the best available (Kyle, Dec 6 2026: "Keep best lineups on auto").
 */
export default async function Tank({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  if (l.sport !== "nba") return <p className="empty">The tank tracker is built for the Hawks&apos; league only.</p>;
  const [snap, game, moves] = await Promise.all([latestSnapshot<TankSnapshot>(l.id, TANK_KIND), latestSnapshotField<TankGame>(l.id, "hawks-plan", "tankGame"), openTankMoves(l.id)]);
  if (!snap) return <p className="empty">No tank tracker yet. It is built each night after the finish odds, once the worker runs the version that has it.</p>;
  const s = snap.payload;
  const me = s.me;
  const line = s.line;
  const g = game?.value && game.value.date >= s.date ? game.value : undefined;
  const losing = me.pBottomThree < 0.5 || line?.status === "out";
  return (
    <>
      <section className="card stack-sm" aria-labelledby="tank">
        <h2 id="tank" className="eyebrow">{me.name} · {me.wins}-{me.losses} now, about {Math.round(me.expectedWins)}-{Math.round(me.expectedLosses)} at the end</h2>
        <div className="tiles">
          <div className={`tile${losing ? " alert" : ""}`}><div className="lbl">BOTTOM 3</div><div className="val">{chance(me.pBottomThree)}</div><div className="txt">2 balls, no pick lower than {ord(TANK_FLOOR)}</div></div>
          {line ? (
            <>
              <div className={`tile${line.status === "out" ? " alert" : ""}`}><div className="lbl">BY RECORD</div><div className="val">{line.rank.text.replace(/ worst$/, "")}</div><div className="txt">{cushionText(line.cushion, "games")} vs {line.line.name} ({line.line.wins}-{line.line.losses})</div></div>
              <div className="tile"><div className="lbl">PROJECTED</div><div className="val">{line.projectedCushion >= 0 ? "+" : "−"}{Math.abs(line.projectedCushion).toFixed(1)}</div><div className="txt">final wins under {line.line.name} ({line.line.expectedWins.toFixed(1)})</div></div>
              <div className="tile"><div className="lbl">MAGIC NUMBER</div><div className="val">{line.magic === 0 ? "CLINCHED" : line.magic}</div><div className="txt">{line.magic === 0 ? "the 3 worst are locked" : `Hawks losses + ${line.line.name} wins to lock it; ${line.gamesLeft} games left`}</div></div>
            </>
          ) : null}
          <div className="tile"><div className="lbl">#1 PICK</div><div className="val">{chance(me.pFirstPick)}</div><div className="txt">{me.avgPick !== undefined ? `average pick ${me.avgPick.toFixed(1)}; top 4 ${chance(me.pTop4)}` : "balls ÷ 37"}</div></div>
          {me.ifBottomThree ? <div className="tile"><div className="lbl">IF BOTTOM 3</div><div className="val">#{me.ifBottomThree.avgPick.toFixed(1)}</div><div className="txt">average pick; top 4 {chance(me.ifBottomThree.pTop4)}, worst #{me.ifBottomThree.worst}{me.ifThreeBalls ? ` · with 3 balls #${me.ifThreeBalls.avgPick.toFixed(1)}, worst #${me.ifThreeBalls.worst}` : ""}</div></div> : null}
        </div>
        <p className="note-line">{tankSummary(s)}.</p>
      </section>

      {g ? (
        <section className="card stack-sm" aria-labelledby="game">
          <h2 id="game" className="eyebrow">This matchup · {day(g.date)}{g.rival ? " · a rival for the 3 worst" : ""}</h2>
          <p style={{ margin: 0 }}>{g.line}</p>
          <p className="notes" style={{ margin: 0 }}>Your lineups stay the best available (your Dec 6 call, &quot;Keep best lineups on auto&quot;): this only says what the game is worth to the tank.</p>
        </section>
      ) : null}

      <section className="card stack-sm" aria-labelledby="trend">
        <h2 id="trend" className="eyebrow">Bottom-3 chance by night</h2>
        <Trend points={s.trend} />
      </section>

      <section className="card stack-sm" aria-labelledby="race">
        <h2 id="race" className="eyebrow">The race for the 3 worst</h2>
        <div style={{ overflowX: "auto" }}>
          <table style={{ minWidth: 560, fontSize: 14 }}>
            <thead>
              <tr><th style={{ textAlign: "left" }}>Team</th><th>Now</th><th>From bottom</th><th>Proj. wins</th><th>Bottom 3</th><th>Strength</th><th>vs week ago</th><th>Last week</th></tr>
            </thead>
            <tbody>
              {s.race.map((r) => (
                <tr key={r.teamId} style={{ fontWeight: r.me ? 700 : 400 }}>
                  <td style={{ textAlign: "left" }}>{r.name}</td>
                  <td>{r.wins}-{r.losses}</td>
                  <td>{span(r.rank)}</td>
                  <td>{r.expectedWins.toFixed(1)}</td>
                  <td>{chance(r.pBottomThree)}</td>
                  <td>{r.strength !== undefined ? Math.round(100 * r.strength) : "—"}</td>
                  <td>{pct(r.strengthChange)}</td>
                  <td>{r.recent ? `${r.recent.wins}-${r.recent.losses}` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="notes" style={{ margin: 0 }}>Strength: the lineup&apos;s projected points for the rest of the season, 100 = league average. A rival getting weaker (selling, resting players) is tanking harder; the Hawks getting stronger costs the tank.</p>
      </section>

      <section className="card stack-sm" aria-labelledby="cost">
        <h2 id="cost" className="eyebrow">What would cost the tank</h2>
        <h3 style={{ margin: 0, fontSize: 15 }}>Calling up a G-League player</h3>
        {s.callUps.length ? (
          <ul className="notes" style={{ margin: 0, paddingLeft: 18 }}>
            {s.callUps.map((c) => (
              <li key={c.id}><b>{c.name}</b>{c.nbaTeam ? ` (${c.nbaTeam}, ${c.perGame.toFixed(1)} FP/g)` : ""}: {c.cost.line}</li>
            ))}
          </ul>
        ) : (
          <p className="empty" style={{ margin: 0 }}>No G-League player with an NBA projection tonight.</p>
        )}
        <p className="notes" style={{ margin: 0 }}>The system never calls anyone up; each line is what it would do to this season if you did.</p>

        <h3 style={{ margin: 0, fontSize: 15 }}>Moves on the table</h3>
        {moves.length ? (
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {moves.map((m) => {
              const tank = (m.explanation as { tank?: { line?: string; hurts?: boolean } } | null)?.tank;
              return (
                <li key={m.id}>
                  <a href={movePath(m)}>{moveTitle(m)}</a> <span className={`tag${tank?.hurts ? " bad" : ""}`}>{statusLabel(m.status)}</span>
                  {tank?.line ? <div className="notes">{tank.line}</div> : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="empty" style={{ margin: 0 }}>No pitch, counter or offer waiting with a tank cost.</p>
        )}

        <h3 style={{ margin: 0, fontSize: 15 }}>Tonight&apos;s trade ideas</h3>
        {s.ideaCounts ? <p className="notes" style={{ margin: 0 }}>Of tonight&apos;s ideas with a lottery effect: {s.ideaCounts.hurts} would hurt the tank, {s.ideaCounts.helps} help, {s.ideaCounts.same} about the same. The trade agent pitches the ones that hurt last.</p> : null}
        {s.ideas.length ? (
          <ul className="notes" style={{ margin: 0, paddingLeft: 18 }}>
            {s.ideas.map((i) => (
              <li key={i.key}><b>{i.team}</b>: {i.trade}. {i.cost.line}</li>
            ))}
          </ul>
        ) : (
          <p className="empty" style={{ margin: 0 }}>None of tonight&apos;s ideas would cost the tank.</p>
        )}
        <p className="notes" style={{ margin: 0 }}>
          The guard: any move the autopilot would make or send that costs {Math.round(100 * s.guard.bottomThreeDrop)} points of bottom-3 chance or adds {s.guard.winsAdded} win{s.guard.winsAdded === 1 ? "" : "s"} waits for your Approve, with the cost in the push.
        </p>
      </section>

      <section className="stack-sm">
        <p className="notes">
          Built {when(s.generatedAt)} from the finish odds of {day(s.date)} · {s.model} on {s.finishModel}, {s.sims.toLocaleString("en-US")} seasons · {s.periodsLeft} periods left{s.seasonEnds ? `, season ends ${day(s.seasonEnds)}` : ""}.
        </p>
        <p className="notes">The 3 worst records each draw 2 balls and pick no lower than {ord(TANK_FLOOR)} (CBA Pg. 10), so only the line between the 3rd- and the 4th-worst record matters. A tie across it is split at random here; the CBA does not say.</p>
        {s.notes.map((n) => (
          <p key={n} className="notes">{n}</p>
        ))}
      </section>
    </>
  );
}

/**
 * The Hawks' bottom-3 chance each night as one line on a fixed 0-100% scale (a chance, so never a zoomed axis), the
 * latest value labelled at its end, each night's value on hover, and the same numbers as a table for a screen reader.
 */
function Trend({ points }: { points: readonly TankTrendPoint[] }) {
  if (points.length < 2) return <p className="empty" style={{ margin: 0 }}>The trend starts after a second night of odds.</p>;
  const W = 320;
  const H = 96;
  const left = 30;
  const right = 44;
  const top = 8;
  const bottom = 18;
  const n = points.length;
  const x = (i: number) => left + ((W - left - right) * i) / (n - 1);
  const y = (p: number) => top + (H - top - bottom) * (1 - p);
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.pBottomThree).toFixed(1)}`).join(" ");
  const last = points[n - 1]!;
  const first = points[0]!;
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Bottom-3 chance from ${day(first.date)} (${chance(first.pBottomThree)}) to ${day(last.date)} (${chance(last.pBottomThree)})`} style={{ width: "100%", maxWidth: 480, height: "auto", display: "block" }}>
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line x1={left} x2={W - right} y1={y(t)} y2={y(t)} stroke="var(--line-soft)" strokeWidth={1} />
            <text x={left - 4} y={y(t) + 3} textAnchor="end" fontSize={9} fill="var(--muted)">{Math.round(100 * t)}%</text>
          </g>
        ))}
        <path d={path} fill="none" stroke="var(--go)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={x(n - 1)} cy={y(last.pBottomThree)} r={4} fill="var(--go)" stroke="var(--surface)" strokeWidth={2} />
        <text x={x(n - 1) + 8} y={y(last.pBottomThree) + 3} fontSize={11} fontWeight={700} fill="var(--ink)">{chance(last.pBottomThree)}</text>
        <text x={left} y={H - 4} fontSize={9} fill="var(--muted)">{day(first.date)}</text>
        <text x={W - right} y={H - 4} fontSize={9} fill="var(--muted)" textAnchor="end">{day(last.date)}</text>
        {points.map((p, i) => (
          <rect key={p.date} x={x(i) - (W - left - right) / (2 * (n - 1))} y={top} width={(W - left - right) / (n - 1)} height={H - top - bottom} fill="transparent">
            <title>{`${day(p.date)}: bottom 3 ${chance(p.pBottomThree)}, ${p.wins}-${p.losses}, ${p.expectedWins.toFixed(1)} projected wins`}</title>
          </rect>
        ))}
      </svg>
      <details>
        <summary className="notes">Each night</summary>
        <table style={{ fontSize: 13 }}>
          <thead>
            <tr><th style={{ textAlign: "left" }}>Night</th><th>Record</th><th>Proj. wins</th><th>Bottom 3</th></tr>
          </thead>
          <tbody>
            {[...points].reverse().map((p) => (
              <tr key={p.date}><td style={{ textAlign: "left" }}>{day(p.date)}</td><td>{p.wins}-{p.losses}</td><td>{p.expectedWins.toFixed(1)}</td><td>{chance(p.pBottomThree)}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}
