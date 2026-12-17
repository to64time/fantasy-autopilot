import { Why } from "@/components/Why";
import { DYNASTY_PLAN_KIND, type DynastyPlan, PHASE_LABEL } from "@fa/planner/nba-dynasty-plan";
import { latestSnapshot, leagueOr404 } from "@/lib/data";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

const M = (x: number | undefined) => (x === undefined ? "—" : `${x < 0 ? "−" : ""}$${(Math.abs(x) / 1e6).toFixed(1)}M`);
const pts = (x: number) => x.toLocaleString("en-US");
const ord = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
const STATUS: Record<DynastyPlan["flip"]["status"], string> = { ahead: "AHEAD", "on-track": "ON TRACK", behind: "BEHIND" };
const CALL: Record<string, string> = { "re-sign": "Re-sign", qualify: "Qualify", renounce: "Renounce", sell: "Sell" };

/**
 * The living dynasty plan (Kyle, Dec 7 2026; docs/DYNASTY-PLAN.md): the road to 2029-30 by season, the Bird-rights
 * calls, the picks and when to flip, rebuilt after every sweep, trade refresh and salary read. Read-only.
 */
export default async function Plan({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  if (l.sport !== "nba") return <p className="empty">The dynasty plan is built for the Hawks&apos; league only.</p>;
  const snap = await latestSnapshot<DynastyPlan & { generatedAt: string }>(l.id, DYNASTY_PLAN_KIND);
  const p = snap?.payload;
  if (!snap || !p) return <p className="empty">No dynasty plan yet. It is built after each night&apos;s league sweep, once the worker runs the version that has it.</p>;
  const summers = [...new Set(p.bird.map((b) => b.season))];
  return (
    <>
      <section className="card stack-sm" aria-labelledby="flip">
        <h2 id="flip" className="eyebrow">The road to {p.competeSeason}</h2>
        <p style={{ margin: 0, fontWeight: 600 }}>{p.headline}</p>
        <div className="tiles">
          <div className="tile"><div className="lbl">THE FLIP</div><div className="val">{STATUS[p.flip.status]}</div><div className="txt">compete {p.flip.plan}{p.flip.reached ? ` · line reached ${p.flip.reached}` : ""}</div></div>
          {p.tank ? <div className="tile"><div className="lbl">THIS SEASON</div><div className="val">{Math.round(p.tank.pBottomThree * 100)}%</div><div className="txt">bottom 3{p.tank.record ? ` · ${p.tank.record}` : ""}</div></div> : null}
        </div>
        <p style={{ margin: 0 }}>{p.flip.text}</p>
      </section>

      <section className="card stack-sm" aria-labelledby="seasons">
        <h2 id="seasons" className="eyebrow">Season by season</h2>
        <div style={{ overflowX: "auto" }}>
          <table style={{ minWidth: 520, fontSize: 14 }}>
            <thead>
              <tr><th style={{ textAlign: "left" }}>Season</th><th style={{ textAlign: "left" }}>Phase</th><th>Rank</th><th>Vs line</th><th>Payroll</th><th>Room</th></tr>
            </thead>
            <tbody>
              {p.seasons.map((s) => (
                <tr key={s.season}>
                  <td style={{ textAlign: "left" }}>{s.season}</td>
                  <td style={{ textAlign: "left" }}>{PHASE_LABEL[s.phase]}</td>
                  <td>{ord(s.rank)}</td>
                  <td><Why note={`Strength ${pts(s.strength)} (picks ${pts(s.fromPicks)}), line ${pts(s.line)}, room buys about ${pts(s.roomPoints)}`}><span>{s.gap > 0 ? `−${pts(s.gap)}` : `+${pts(-s.gap)}`}</span></Why></td>
                  <td>{M(s.payroll)}</td>
                  <td>{s.room ? `${M(s.room.flat)} / ${M(s.room.grown)}` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="stack-sm" style={{ margin: 0, paddingLeft: 18 }}>
          {p.seasons.map((s) => (
            <li key={s.season}><b>{s.season}</b> · {s.goal}{s.leaving.length ? ` Off the books after it: ${s.leaving.join(", ")}.` : ""}</li>
          ))}
        </ul>
        <p className="notes">Rank: strength among the 30 (players under contract or kept, plus the picks once rookies, lineup-weighted). Vs line: points above or below the 10th-best team. Room under the soft cap on this season&apos;s lines / grown 7% a season.</p>
      </section>

      <section className="card stack-sm" aria-labelledby="bird">
        <h2 id="bird" className="eyebrow">Bird rights, summer by summer</h2>
        {summers.length ? (
          summers.map((season) => (
            <div key={season} className="stack-sm">
              <p style={{ margin: 0 }}><b>Summer {season.slice(0, 4)}</b></p>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {p.bird.filter((b) => b.season === season).map((b) => (
                  <li key={b.name}>
                    <b>{CALL[b.call] ?? b.call}</b> {b.name}{b.age !== undefined ? ` (${b.age})` : ""} · {b.status}{b.amount ? ` ${M(b.amount)}` : ""}{b.competeValue !== undefined ? ` · ${pts(b.competeValue)} pts in ${p.competeSeason}` : ""}. {b.text}
                  </li>
                ))}
              </ul>
            </div>
          ))
        ) : (
          <p className="empty">No deal ends inside the window.</p>
        )}
      </section>

      <section className="card stack-sm" aria-labelledby="picks">
        <h2 id="picks" className="eyebrow">Picks by draft</h2>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {p.picks.map((y) => (
            <li key={y.year}>
              <b>{y.year}</b> · 1sts {y.firsts.length ? y.firsts.join(", ") : "none"}{y.seconds.length ? ` · 2nds ${y.seconds.join(", ")}` : ""}. {y.text}
            </li>
          ))}
        </ul>
      </section>

      <section className="card stack-sm" aria-labelledby="core">
        <h2 id="core" className="eyebrow">The core for {p.competeSeason}</h2>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {p.core.map((c) => (
            <li key={c.name}>
              <b>{c.name}</b>{c.age !== undefined ? ` (${c.age})` : ""}{c.untouchable ? " · untouchable" : ""} · signed through {c.through ?? "—"} · {pts(c.competeValue)} pts in {p.competeSeason}
            </li>
          ))}
        </ul>
      </section>

      <section className="card stack-sm" aria-labelledby="log">
        <h2 id="log" className="eyebrow">What moved the plan</h2>
        {p.log.length ? (
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {p.log.map((e) => (
              <li key={e.at + e.lines[0]}><b>{e.at}</b> · {e.lines.join(" ")}</li>
            ))}
          </ul>
        ) : (
          <p className="empty">Nothing yet: each sweep, trade refresh and salary read compares the plan with the last one and lists what moved.</p>
        )}
      </section>

      <section className="stack-sm">
        <p className="notes">Built {when(snap.fetchedAt)} · {p.version} on tonight&apos;s league map, contracts board, draft board and offseason plan. Nothing here is a move.</p>
        {p.notes.map((n) => (
          <p key={n} className="notes">{n}</p>
        ))}
      </section>
    </>
  );
}
