import { money } from "@fa/rules";
import { when } from "@/lib/format";
import { CALL_TONE, type HawksContractsSnapshot, afterText, boardSummary, callLabel, surplus } from "@/lib/contracts";

const KIND_LABEL: Record<string, string> = { standard: "standard", "rookie-scale": "rookie scale", "second-round": "2nd round", "two-way": "two-way" };
const UNIT_LABEL: Record<string, string> = { active: "15-man", "g-league": "G-League", "two-way": "two-way", ir: "IR", other: "" };
const pts = (v: number) => Math.round(v).toLocaleString("en-US");
const season = (y: number) => `${y - 1}-${String(y).slice(2)}`;
const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** A real team giving up on him (an option declined, a waiver, a move overseas) reads as a warning. */
const NEWS_WARN = new Set(["option-declined", "waived", "overseas"]);

/**
 * The contracts board (Contracts & Development; Kyle, Oct 28 2026): every contract's call against the 2029-30 starter
 * line, its next decision and date, the league's going rate, the deadlines and next season's books. From the
 * `hawks-contracts` snapshot; nothing here is a move.
 */
export function ContractsBoard({ board, league }: { board: HawksContractsSnapshot; league: string }) {
  const compete = season(board.competeSeason);
  const o = board.outlook;
  return (
    <>
      <section className="card stack-sm" aria-labelledby="board">
        <h2 id="board" className="eyebrow">Contracts board · compete in {compete}</h2>
        <p style={{ fontSize: 18 }}><b>{boardSummary(board) || "No contracts"}</b></p>
        <div className="row muted" style={{ fontSize: 14 }}>
          <span>{board.starterLine ? `Starter line ${compete}: ${pts(board.starterLine.value)} points (the ${board.starterLine.rank}th-best of ${board.starterLine.players} players valued)` : board.starterNote}</span>
          <span>{board.rate ? `League rate: ${money(Math.round(board.rate.perPoint))} a point (${board.rate.n} contracts, R² ${board.rate.r2.toFixed(2)})` : board.rateNote}</span>
        </div>
        {board.rate && board.rateNote ? <p className="notes warn">{board.rateNote}.</p> : null}
        {board.deadlines.length ? (
          <ul className="stack-sm" style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {board.deadlines.map((d) => (
              <li key={d.id}>
                <b className={d.daysLeft <= 14 ? "warn" : undefined}>{new Date(`${d.date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}</b> ({d.daysLeft} days from the board&apos;s read): {d.title}
                <ul className="muted" style={{ margin: "4px 0 0", fontSize: 14 }}>{d.items.map((i) => <li key={i.cardId}>{i.text}</li>)}</ul>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="card tight" aria-labelledby="calls">
        <h2 id="calls" className="eyebrow" style={{ margin: "0 8px 8px" }}>The calls · {board.cards.length} contracts</h2>
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Player</th><th scope="col">Call</th><th scope="col">Deal</th><th scope="col" className="r">Now → {compete}</th><th scope="col" className="r">Salary · worth</th><th scope="col">Next decision</th></tr></thead>
            <tbody>{board.cards.map((c) => {
              const s = surplus(c);
              const next = c.decisions[0];
              return (
                <tr key={c.id}>
                  <td>
                    {c.name}{c.age !== undefined ? <span className="muted"> ({c.age})</span> : null}
                    <div className="muted" style={{ fontSize: 13 }}>{[UNIT_LABEL[c.unit], KIND_LABEL[c.kind], c.position, c.nbaTeam].filter(Boolean).join(" · ")}</div>
                    {c.nbaNews?.map((n) => (
                      <div key={`${n.source ?? "fantrax"}|${n.stamp}|${n.text}`} className={NEWS_WARN.has(n.kind) ? "warn" : "muted"} style={{ fontSize: 13, maxWidth: 280 }} title={n.source === "espn" ? "ESPN's headline news" : "Fantrax's news line (the first words only)"}>
                        Real NBA, {day(n.date)}{n.source === "espn" ? " (ESPN)" : ""}: {n.url ? <a href={n.url} target="_blank" rel="noreferrer">{n.text}</a> : n.text}
                      </div>
                    ))}
                  </td>
                  <td>
                    <span className={`tag ${CALL_TONE[c.call]}`}>{callLabel(c.call)}</span>
                    <div className="muted" style={{ fontSize: 13, maxWidth: 360 }}>{c.why}</div>
                    {(c.call === "sell-by-deadline" || c.call === "sell-high") && c.fantraxId ? <a href={`/l/${league}/league?fgive=${encodeURIComponent(c.fantraxId)}`} style={{ fontSize: 13 }}>Trade ideas with him</a> : null}
                    {c.flags.length ? <div className="warn" style={{ fontSize: 13 }}>{c.flags.join("; ")}</div> : null}
                  </td>
                  <td className="nw">{c.through ? `through ${c.through}` : "–"}<div className="muted" style={{ fontSize: 13 }}>{afterText(c)}</div></td>
                  <td className="r num nw">{c.values ? `${pts(c.values[0] ?? 0)} → ${pts(c.competeValue ?? 0)}` : "–"}</td>
                  <td className="r num nw">
                    {c.salary === null ? "–" : money(c.salary)}
                    {c.worth ? <div className={`muted ${s !== undefined && s < 0 ? "bad" : ""}`} style={{ fontSize: 13 }}>worth {money(Math.round(c.worth.now))}</div> : null}
                  </td>
                  <td style={{ fontSize: 14 }}>
                    {next ? <>{next.text} <span className="muted">({next.cite})</span>{next.unclear ? <div className="warn" style={{ fontSize: 13 }}>Unclear: {next.unclear}</div> : null}</> : <span className="muted">none listed</span>}
                    {c.decisions.length > 1 ? (
                      <details><summary className="muted">{c.decisions.length - 1} more</summary><ul style={{ margin: 0, paddingLeft: 18 }}>{c.decisions.slice(1).map((d, k) => <li key={k}>{d.text} <span className="muted">({d.cite})</span></li>)}</ul></details>
                    ) : null}
                  </td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        {board.unmatched.length ? <p className="notes" style={{ margin: "8px 8px 0" }}>No value for {board.unmatched.join(", ")}: the FODS name matched no player in the values (an alias goes in leagues/hawks/name-aliases.json once confirmed).</p> : null}
      </section>

      {o ? (
        <section className="card stack-sm" aria-labelledby="outlook">
          <h2 id="outlook" className="eyebrow">Next season · {o.season}</h2>
          <p className="ink2">On the books: {money(o.guaranteed)} under contract, {money(o.teamOptions)} in team options, {money(o.holds)} in cap holds{o.qos ? `, ${money(o.qos)} in QOs` : ""}{o.fodsTotal !== undefined && o.fodsTotal !== o.total ? <span className="warn"> (FODS shows {money(o.fodsTotal)})</span> : null}. G-League unit: {money(o.gLeague)} more.</p>
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">If</th><th scope="col" className="r">Payroll</th>{o.scenarios[0]?.lines.map((l) => <th key={l.id} scope="col" className="r">Room: {l.label}</th>)}</tr></thead>
              <tbody>{o.scenarios.map((x) => (
                <tr key={x.label}><td>{x.label}</td><td className="r num">{money(x.payroll)}</td>{x.lines.map((l) => <td key={l.id} className={`r num ${l.room < 0 ? "bad" : ""}`}>{money(l.room)}</td>)}</tr>
              ))}</tbody>
            </table>
          </div>
          <p className="notes">{o.note}</p>
        </section>
      ) : null}

      <ul className="notes">
        <li>A keeper is projected at or above {compete}&apos;s starter line: the value of the {board.starterLine?.rank ?? 180}th-best player that season (6 starters × 30 teams), on the aging and draft-slot curves (docs/NBA-DYNASTY.md). Your compete season and the default for an expiring vet below it (sell by the trade deadline) are your choices of Oct 28 (leagues/hawks/front-office.json).</li>
        <li>Worth: the league&apos;s going rate for his value this season, a straight line through every standard contract in the league with a value (rookie and 2nd-round deals are set by the CBA, not the market).</li>
        <li>Reminders: 14 and 3 days before each deadline a push, and the decision on your to-do (Done / Skip). Built {when(board.generatedAt)} from FODS {when(board.sources.myTeamAt)}{board.sources.valuesAt ? ` and the league map ${when(board.sources.valuesAt)}` : board.sources.valuesFrom === "hawks-plan" ? " and the latest plan's values" : ""}. Every extension, option, QO and renouncement is yours to make and post on WordPress.</li>
      </ul>
    </>
  );
}
