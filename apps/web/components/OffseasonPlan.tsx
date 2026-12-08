import { money } from "@fa/rules";
import { when } from "@/lib/format";
import { type HawksOffseasonSnapshot, STATUS_LABEL, actionLabel, actionTone, growthLabel } from "@/lib/offseason";

const KIND_LABEL: Record<string, string> = { standard: "standard", "rookie-scale": "rookie scale", "second-round": "2nd round", "two-way": "two-way" };
const UNIT_LABEL: Record<string, string> = { active: "15-man", "g-league": "G-League", "two-way": "two-way", ir: "IR", other: "" };
const pts = (v: number | undefined) => (v === undefined ? "—" : Math.round(v).toLocaleString("en-US"));
const FITS: Record<string, [string, string]> = { room: ["cap room", "good"], mle: ["the MLE", "good"], no: ["no", "muted"], unknown: ["no rate", "muted"] };

/**
 * The 2027 offseason plan (Kyle, Nov 23 2026; docs/OFFSEASON-PLANNER.md): next season's books under three scenarios,
 * against this season's lines and lines grown 7%; each contract's call; the 2027 picks; the league's free agents. From
 * the `hawks-offseason` snapshot; nothing here is a move.
 */
export function OffseasonPlan({ plan }: { plan: HawksOffseasonSnapshot }) {
  const rows = [...plan.rows, ...plan.gLeague];
  return (
    <>
      <section id="offseason" className="card stack-sm" aria-labelledby="off">
        <h2 id="off" className="eyebrow">{plan.season.slice(0, 4)} offseason · the books for {plan.season}</h2>
        <p style={{ fontSize: 18 }}><b>{plan.summary}</b></p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Scenario</th>
                <th scope="col" className="r">Before picks</th>
                {plan.growth.map((g) => <th key={`r${g}`} scope="col" className="r">Cap room · {growthLabel(g)}</th>)}
                {plan.growth.map((g) => <th key={`a${g}`} scope="col">After picks · {growthLabel(g)}</th>)}
              </tr>
            </thead>
            <tbody>{plan.scenarios.map((s) => (
              <tr key={s.id}>
                <td><b>{s.label}</b><div className="muted" style={{ fontSize: 13, maxWidth: 260 }}>{s.note}</div></td>
                <td className="r num">{money(s.beforePicks)}</td>
                {s.cases.map((c) => <td key={`r${c.growth}`} className={`r num ${c.capRoomBeforePicks < 0 ? "bad" : "good"}`}>{money(c.capRoomBeforePicks)}</td>)}
                {s.cases.map((c) => (
                  <td key={`a${c.growth}`}>
                    <span className="num">{money(c.payroll)}</span> <span className="muted">{c.bandLabel}</span>
                    <div className="muted" style={{ fontSize: 13, maxWidth: 240 }}>{c.exceptions.join("; ")}</div>
                  </td>
                ))}
              </tr>
            ))}</tbody>
          </table>
        </div>
        <ul className="notes" style={{ margin: 0, paddingLeft: 18 }}>{plan.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      </section>

      <section className="card tight" aria-labelledby="off-calls">
        <h2 id="off-calls" className="eyebrow" style={{ margin: "0 8px 8px" }}>{plan.season} calls · {rows.length} contracts</h2>
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Player</th><th scope="col">{plan.season} on FODS</th><th scope="col">Call</th><th scope="col" className="r">Cost</th><th scope="col">Why</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td>{r.name}<div className="muted" style={{ fontSize: 13 }}>{[UNIT_LABEL[r.unit], KIND_LABEL[r.kind]].filter(Boolean).join(" · ")}</div></td>
                <td>{STATUS_LABEL[r.status]}{r.listed ? <div className="muted num">{money(r.listed)}</div> : null}</td>
                <td><span className={`tag ${actionTone(r)}`}>{actionLabel(r.action)}</span>{r.decided ? <div className="muted" style={{ fontSize: 13 }}>your call</div> : null}</td>
                <td className="r num">{money(r.cost)}{r.priced ? <div className="muted" style={{ fontSize: 13 }}>at the rate</div> : null}</td>
                <td className="muted" style={{ fontSize: 13, maxWidth: 320 }}>{r.why}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p className="notes" style={{ margin: "8px 8px 0" }}>G-League contracts are shown but not counted in the payroll (FODS leaves them out; ruleset provision g-league-salaries); two-way contracts are left out too, except a third-year cap hold. Every option, QO, renouncement and re-signing is yours to make and post on WordPress, through the player&apos;s agent where the CBA says so.</p>
      </section>

      <section className="card tight" aria-labelledby="off-picks">
        <h2 id="off-picks" className="eyebrow" style={{ margin: "0 8px 8px" }}>{plan.season.slice(0, 4)} draft picks · {plan.picks.length}</h2>
        {plan.picks.length ? (
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Pick</th><th scope="col" className="r">Slot</th>{plan.growth.map((g) => <th key={g} scope="col" className="r">Salary · {growthLabel(g)}</th>)}<th scope="col">How</th></tr></thead>
              <tbody>{plan.picks.map((p, i) => (
                <tr key={i}>
                  <td>{p.year} {p.round === 1 ? "1st" : "2nd"} ({p.from})</td>
                  <td className="r num">{p.slot ?? "—"}</td>
                  {p.salary.map((s, k) => <td key={k} className="r num">{s ? money(s) : "—"}</td>)}
                  <td className="muted" style={{ fontSize: 13, maxWidth: 320 }}>{p.note}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="empty" style={{ margin: "0 8px" }}>No {plan.season.slice(0, 4)} picks on the league map.</p>}
        {plan.rookieScale ? <p className="notes" style={{ margin: "8px 8px 0" }}>The rookie scale: {plan.rookieScale.note} (CBA Pg. 11: the real scale at 120%). {plan.picks.some((p) => p.expectedSlot !== undefined) ? "The slot is the draft board's expected slot (the finish odds and the lottery, the Draft tab); a pick it lacks takes today's standings, worst first." : "The slot is today's standings, worst first; the lottery is not modelled."}</p> : null}
      </section>

      <section className="card tight" aria-labelledby="off-qo">
        <h2 id="off-qo" className="eyebrow" style={{ margin: "0 8px 8px" }}>Qualifying offers · {plan.qualifyingOffers?.length ?? 0}</h2>
        {plan.qualifyingOffers?.length ? (
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Player</th><th scope="col">Due</th><th scope="col" className="r">QO</th><th scope="col" className="r">Worth then</th><th scope="col">Call</th><th scope="col" className="r">Match up to</th></tr></thead>
              <tbody>{plan.qualifyingOffers.map((q) => (
                <tr key={`${q.id}|${q.season}`}>
                  <td>{q.name}{q.keeper ? <div className="muted" style={{ fontSize: 13 }}>keeper</div> : null}</td>
                  <td className="num">summer {q.summer}<div className="muted" style={{ fontSize: 13 }}>for {q.season}</div></td>
                  <td className="r num">{money(q.amount)}</td>
                  <td className="r num">{q.worth !== undefined ? money(q.worth) : "—"}{q.value !== undefined ? <div className="muted" style={{ fontSize: 13 }}>{Math.round(q.value)} pts</div> : null}</td>
                  <td><span className={`tag ${q.call === "qualify" ? "good" : "warn"}`}>{q.call === "qualify" ? "Make the QO" : "No QO"}</span><div className="muted" style={{ fontSize: 13, maxWidth: 320 }}>{q.why}</div></td>
                  <td className="r num">{q.matchUpTo !== undefined ? money(q.matchUpTo) : "—"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="empty" style={{ margin: "0 8px" }}>No qualifying offer on your deals in the window.</p>}
        <p className="notes" style={{ margin: "8px 8px 0" }}>The QO is FODS&apos;s amount for that season (the rookie scale&apos;s, CBA Pg. 11), made by the date the league announces on Slack (Pg. 8); his agent may take it for one season. Making it keeps the right to match an offer sheet within 48 hours (Pg. 9), worth matching up to his worth at the going rate on that season&apos;s value, at most the max an RFA can get (25% of the soft cap). Worth then is a projection: the call is re-made every night.</p>
      </section>

      <section className="card tight" aria-labelledby="off-fa">
        <h2 id="off-fa" className="eyebrow" style={{ margin: "0 8px 8px" }}>{plan.season.slice(0, 4)} free agents · {plan.freeAgents.length} of {plan.freeAgentCount}</h2>
        {plan.freeAgents.length ? (
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Player</th><th scope="col">Now with</th><th scope="col" className="r">{plan.season} → {plan.competeSeason}</th><th scope="col" className="r">Worth</th><th scope="col">Fits</th></tr></thead>
              <tbody>{plan.freeAgents.map((f) => (
                <tr key={`${f.team}|${f.name}`}>
                  <td>{f.name}{f.age !== undefined ? <span className="muted"> ({f.age})</span> : null}<div className="muted" style={{ fontSize: 13 }}>{f.status} · {money(f.salary)} now</div></td>
                  <td className="muted" style={{ fontSize: 13, maxWidth: 200 }}>{f.team}<div>{f.note}</div></td>
                  <td className="r num">{pts(f.next)} → {pts(f.compete)}</td>
                  <td className="r num">{f.worth !== undefined ? money(f.worth) : "—"}</td>
                  <td className={FITS[f.fits]![1]}>{FITS[f.fits]![0]}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : plan.teamsRead ? <p className="empty" style={{ margin: "0 8px" }}>No contract in the league ends this season with a hold or a QO.</p>
          : plan.sources.capTablesAt ? (
            // Cap tables were read, but no team could be valued (the league map had no values): the plan's notes say why.
            <div className="empty" style={{ margin: "0 8px" }}>No free agent could be valued from the cap tables read {when(new Date(plan.sources.capTablesAt))}:<ul className="notes" style={{ margin: 0, paddingLeft: 18 }}>{plan.notes.map((n) => <li key={n}>{n}</li>)}</ul></div>
          ) : <p className="empty" style={{ margin: "0 8px" }}>No cap tables read yet: the free-agent class comes from every team&apos;s cap table (monthly).</p>}
        <p className="notes" style={{ margin: "8px 8px 0" }}>From {plan.teamsRead} teams&apos; cap tables; the price is his worth at the league&apos;s going rate, the fit against the plan&apos;s cap room on this season&apos;s lines, else the MLE. Plan built {when(new Date(plan.generatedAt))}.</p>
      </section>
    </>
  );
}
