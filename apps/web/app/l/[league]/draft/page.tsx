import { type BoardPick, type BoardSlotStats } from "@fa/planner/nba-draft-board";
import { FINISH_KIND, type FinishSnapshot, chance } from "@fa/planner/nba-finish-odds";
import { slotChances } from "@/lib/finish-odds";
import { latestSnapshot, leagueOr404 } from "@/lib/data";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

const money = (x: number | undefined) => (x === undefined ? "—" : `$${(x / 1e6).toFixed(1)}M`);
const ord = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
const pickName = (p: BoardPick) => `${p.fromName ?? p.from} ${p.round === 1 ? "1st" : "2nd"}`;

function Dist({ p }: { p: BoardPick }) {
  const top = Math.max(0.0001, ...p.dist);
  const base = (p.round - 1) * 30;
  return (
    <div role="img" aria-label={`Chance of each slot for the ${pickName(p)}`} style={{ display: "grid", gridTemplateColumns: "repeat(30, minmax(0, 1fr))", gap: 1, alignItems: "end", height: 56 }}>
      {p.dist.map((x, i) => (
        <div key={i} title={`#${base + i + 1}: ${chance(x)}`} style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", height: "100%" }}>
          <div style={{ height: `${Math.round((40 * x) / top)}px`, background: base + i < 5 ? "var(--go)" : "var(--muted)", borderRadius: 2 }} />
          <div style={{ fontSize: 9, textAlign: "center", color: "var(--muted)" }}>{(i + 1) % 5 === 0 || i === 0 ? base + i + 1 : ""}</div>
        </div>
      ))}
    </div>
  );
}

function Line({ s }: { s: BoardSlotStats }) {
  return (
    <>
      about <b>#{s.expectedSlot.toFixed(1)}</b> (likeliest #{s.likelySlot}; 8 in 10 between #{s.range[0]} and #{s.range[1]}) · top 3 {chance(s.pTop3)}, top 5 {chance(s.pTop5)}, top 10 {chance(s.pTop10)} · <b>{s.value.toLocaleString("en-US")}</b> pts over 4 years
      {s.salary !== undefined ? ` · ${money(s.salary)} a year to start` : ""}
    </>
  );
}

/**
 * The rookie draft board, part 1 (Kyle, Dec 6 2026: "Picks now, prospect model next"; docs/DRAFT-BOARD.md): where each
 * 2027 pick lands and what the slot is worth, from the nightly finish odds. Read-only. The class itself is ranked once
 * the prospect model passes its study.
 */
export default async function Draft({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  if (l.sport !== "nba") return <p className="empty">The draft board is built for the Hawks&apos; league only.</p>;
  const snap = await latestSnapshot<FinishSnapshot>(l.id, FINISH_KIND);
  const b = snap?.payload.board;
  if (!snap || !b) return <p className="empty">No draft board yet. It is built each night with the finish odds, once the worker runs the version that has it.</p>;
  const t = b.tank;
  const w = b.watch;
  const totalValue = b.picks.reduce((s, p) => s + p.value, 0);
  const firsts = b.picks.filter((p) => p.round === 1);
  return (
    <>
      <section className="card stack-sm" aria-labelledby="picks">
        <h2 id="picks" className="eyebrow">Your {b.year} picks · {firsts.length} firsts, {b.picks.length - firsts.length} seconds · {totalValue.toLocaleString("en-US")} pts over 4 years</h2>
        {b.picks.length ? (
          b.picks.map((p) => (
            <div key={`${p.round}-${p.from}`} className="stack-sm">
              <p style={{ margin: 0 }}>
                <b>{pickName(p)}</b> · <Line s={p} />
              </p>
              <Dist p={p} />
              <details><summary className="muted" style={{ fontSize: 13 }}>Each slot&apos;s chance</summary><p className="notes">{slotChances(p.dist, (p.round - 1) * 30)}</p></details>
            </div>
          ))
        ) : (
          <p className="empty">No {b.year} pick on the Hawks&apos; Fantrax roster tonight.</p>
        )}
      </section>

      {t ? (
        <section className="card stack-sm" aria-labelledby="tank">
          <h2 id="tank" className="eyebrow">Your own first: bottom 3 or 4th-10th worst</h2>
          <div className="tiles">
            <div className="tile"><div className="lbl">BOTTOM 3</div><div className="val">{chance(t.pBottomThree)}</div><div className="txt">2 balls, never below 12th</div></div>
            <div className="tile"><div className="lbl">4TH-10TH WORST</div><div className="val">{chance(t.pThreeBalls)}</div><div className="txt">3 balls, as low as 16th</div></div>
          </div>
          {t.bottomThree ? <p style={{ margin: 0 }}><b>If bottom 3:</b> <Line s={t.bottomThree} /></p> : null}
          {t.threeBalls ? <p style={{ margin: 0 }}><b>If 4th-10th:</b> <Line s={t.threeBalls} /></p> : null}
          {t.gain !== undefined ? (
            <p className="note-line">
              {t.gain >= 0 ? `Bottom 3 is worth about ${t.gain.toLocaleString("en-US")} pts more over 4 years.` : `Bottom 3 is worth about ${(-t.gain).toLocaleString("en-US")} pts less on average (one ball fewer) but never falls below 12th.`} Both rest on the reading that every pick is drawn by the balls (asked of the commissioner).
            </p>
          ) : null}
        </section>
      ) : null}

      <section className="card stack-sm" aria-labelledby="curve">
        <h2 id="curve" className="eyebrow">What a slot is worth (4 years, league points)</h2>
        <div style={{ overflowX: "auto" }}>
          <table style={{ fontSize: 14 }}>
            <thead>
              <tr><th style={{ textAlign: "left" }}>Slot</th>{[1, 3, 5, 8, 10, 12, 14, 16, 20, 30, 45, 60].map((n) => <th key={n}>{ord(n)}</th>)}</tr>
            </thead>
            <tbody>
              <tr><td style={{ textAlign: "left" }}>Points</td>{[1, 3, 5, 8, 10, 12, 14, 16, 20, 30, 45, 60].map((n) => <td key={n}>{b.curve[n - 1]?.toLocaleString("en-US")}</td>)}</tr>
              {b.scale ? <tr><td style={{ textAlign: "left" }}>Salary</td>{[1, 3, 5, 8, 10, 12, 14, 16, 20, 30, 45, 60].map((n) => <td key={n}>{n <= 30 ? money(b.scale![Math.min(n, b.scale!.length) - 1]) : money(2_000_000)}</td>)}</tr> : null}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card stack-sm" aria-labelledby="class">
        <h2 id="class" className="eyebrow">College watch list · the {b.year} class</h2>
        {w?.rows.length ? (
          <div style={{ overflowX: "auto" }}>
            <table style={{ minWidth: 560, fontSize: 14 }}>
              <thead>
                <tr><th>#</th><th style={{ textAlign: "left" }}>Player</th><th style={{ textAlign: "left" }}>School</th><th>Yr</th><th>G</th><th>MPG</th><th>Pts/40</th><th>Reb/40</th><th>Ast/40</th><th>Score</th></tr>
              </thead>
              <tbody>
                {w.rows.map((r) => (
                  <tr key={r.athleteId}>
                    <td>{r.rank}</td>
                    <td style={{ textAlign: "left" }}>{r.name}</td>
                    <td style={{ textAlign: "left" }}>{r.team ?? ""}</td>
                    <td>{r.seasonsSoFar >= 4 ? "4+" : r.seasonsSoFar}</td>
                    <td>{r.games}</td>
                    <td>{r.mpg.toFixed(1)}</td>
                    <td>{r.pts40.toFixed(1)}</td>
                    <td>{r.reb40.toFixed(1)}</td>
                    <td>{r.ast40.toFixed(1)}</td>
                    <td>{r.score.toLocaleString("en-US")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">{w ? `Not shown yet: ${w.note}.` : "Not read tonight. The list starts once college players have 15 games, around mid-January."}</p>
        )}
        <p className="notes">
          {w?.rows.length ? `${w.note}. ` : ""}Score: the watch model&apos;s expected league points over a player&apos;s next four NBA seasons (it beat a simple read in all 5 test seasons; it leans to productive bigs). Yr: college seasons in the data. The June board ranks the class by real NBA slot: college stats added nothing once slots were known (docs/PROSPECT-RATING.md).
        </p>
      </section>

      <section className="stack-sm">
        <p className="notes">Built {when(snap.fetchedAt)} · {b.version} on {snap.payload.model} and the dynasty slot curve.</p>
        {b.notes.map((n) => (
          <p key={n} className="notes">{n}</p>
        ))}
      </section>
    </>
  );
}
