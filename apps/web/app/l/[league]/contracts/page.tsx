import type { LeagueContractRow, LeagueContractsSnapshot } from "@fa/planner/nba-league-contracts";
import { GRADE_LINES } from "@fa/planner/nba-league-contracts";
import { latestSnapshot, latestSnapshotFields, leagueOr404 } from "@/lib/data";
import { when } from "@/lib/format";
import type { HawksLeagueSnapshot } from "@/lib/hawks-league";
import { CONTRACT_SORTS, ENDS, ENDS_LABEL, SORT_LABEL, UNITS, contractQuery, filterContracts, parseContractFilters, rowTeam } from "@/lib/league-contracts";

export const dynamic = "force-dynamic";

const M = (x: number | undefined) => (x === undefined ? "—" : `$${(x / 1e6).toFixed(1)}M`);
const S = (x: number | undefined) => (x === undefined ? "—" : `${x >= 0 ? "+" : "−"}$${(Math.abs(x) / 1e6).toFixed(1)}M`);
const tone = (x: number | undefined) => (x === undefined ? "" : x >= 0 ? "good" : "bad");
const KIND_LABEL: Record<string, string> = { standard: "standard", "rookie-scale": "rookie scale", "second-round": "2nd round", "two-way": "two-way" };
const YEAR_TAG: Record<string, string> = { "team-option": "TO", "player-option": "PO", "qualifying-offer": "QO", "qo-extended": "QO+", "cap-hold": "hold", "ufa-year": "UFA", delayed: "delayed" };
const GRADE_TONE: Record<string, string> = { A: "good", B: "good", C: "", D: "warn", F: "bad" };
const franchise = (s: string) => s.toLowerCase().replace(/^los angeles clippers$/, "la clippers").replace(/[^a-z0-9]/g, "");
const MY_TEAM = "Atlanta Hawks";

function Years({ r }: { r: LeagueContractRow }) {
  return (
    <span style={{ display: "inline-flex", gap: 3, flexWrap: "nowrap" }}>
      {r.years.slice(0, 6).map((y) => (
        <span key={y.season} className={`tag ${y.kind === "team-option" || y.kind === "player-option" ? "warn" : y.kind ? "" : "good"}`} style={{ fontSize: 12, padding: "2px 6px", fontWeight: 600 }} title={`${y.season}${y.kind ? ` ${y.kind}` : ""}`}>
          {y.season.slice(2)} {(y.salary / 1e6).toFixed(1)}{y.kind ? ` ${YEAR_TAG[y.kind] ?? y.kind}` : ""}
        </span>
      ))}
    </span>
  );
}

/**
 * Every contract in the league, graded (Kyle, Nov 30 2026: "League contracts page"): the nightly
 * `hawks-league-contracts` snapshot from FODS's monthly cap tables and the league map's values, priced at the
 * contracts board's going rate. Filters are a plain GET form. Nothing here is a move.
 */
export default async function Contracts({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  if (l.sport !== "nba") return <p className="empty">This league has no contracts.</p>;
  const snap = await latestSnapshot<LeagueContractsSnapshot>(l.id, "hawks-league-contracts");
  if (!snap) return <p className="empty">No league contracts yet. They are built with the contracts board once FODS&apos;s cap tables (read monthly) and the nightly league map are both in.</p>;
  const s = snap.payload;
  // Only the map's teams and standings (the timeline and record columns), not every team's values.
  const map = (await latestSnapshotFields<HawksLeagueSnapshot, "map" | "standings">(l.id, "hawks-league", ["map", "standings"]))?.payload;
  const timeline = new Map((map?.map ?? []).map((t) => [franchise(t.name), t.timeline]));
  const record = new Map((map?.standings ?? []).map((t) => [franchise(t.name), `${t.wins}-${t.losses}`]));
  const f = parseContractFilters(await searchParams);
  const k = s.starterLine ? Number(s.starterLine.season.slice(0, 4)) - Number(s.season.slice(0, 4)) : 3;
  const shown = filterContracts(s.rows, f, k);
  const teamNames = [...new Set(s.rows.map(rowTeam))].sort();
  const base = `/l/${l.id}/contracts`;
  const mine = s.teams.find((t) => t.name === MY_TEAM);
  const ranked = [...s.teams].sort((a, b) => b.surplusDeal - a.surplusDeal);
  return (
    <>
      <section className="card stack-sm" aria-labelledby="lc">
        <h2 id="lc" className="eyebrow">League contracts · {s.season}</h2>
        <div className="tiles">
          <div className="tile"><div className="lbl">CONTRACTS</div><div className="val">{s.totals.contracts}</div><div className="txt">{s.totals.main} main · {s.totals.gLeague} G-League · {s.totals.twoWay} two-way</div></div>
          <div className="tile"><div className="lbl">PAYROLL</div><div className="val">${(s.totals.payroll / 1e9).toFixed(2)}B</div><div className="txt">{s.teams.length} teams this season</div></div>
          <div className="tile"><div className="lbl">EXPIRING</div><div className="val">{s.totals.expiring.count}</div><div className="txt">{M(s.totals.expiring.salary)} ends this season</div></div>
        </div>
        {mine ? (
          <p>
            <b>Your Hawks:</b> {ranked.findIndex((t) => t.name === MY_TEAM) + 1} of {ranked.length} on contract value ({S(mine.surplusDeal)} over the deals), {mine.expiring.count} deals and {M(mine.expiring.salary)} ending this season. <a href={`${base}${contractQuery({ sort: "years" }, { team: MY_TEAM })}`}>Your contracts by length</a>
          </p>
        ) : null}
        <p className="notes">
          Worth is the league&apos;s going rate ({s.rate ? `$${(s.rate.intercept / 1e6).toFixed(2)}M + $${Math.round(s.rate.perPoint).toLocaleString("en-US")} a point, from ${s.rate.n} standard contracts` : "none tonight"}) for each season&apos;s projected points; surplus is worth less salary, this season and over the deal&apos;s own seasons (options in, cap holds and qualifying offers out). Grade, main roster only, by the average surplus a season: A ${GRADE_LINES.A / 1e6}M or more, B ${GRADE_LINES.B / 1e6}M, C within ${-GRADE_LINES.C / 1e6}M of even, D to −${-GRADE_LINES.D / 1e6}M, F below. A display rule, not a model: long star deals grade harshly because the aging curve pulls every player toward the middle.
          {s.starterLine ? ` The starter line in ${s.starterLine.season} is ${Math.round(s.starterLine.value).toLocaleString("en-US")} points.` : ""}
        </p>
        <p className="notes">Contracts from FODS&apos;s cap tables read {when(new Date(s.sources.capTablesAt))} ({s.sources.teams} of {s.sources.of} checked out; each later season cut down to the $0.1M); values from the league map of {when(new Date(s.sources.valuesAt))}. A player traded since shows under his new team. {s.notes.join(" ")}</p>
      </section>

      <section className="card tight" aria-labelledby="teams">
        <h2 id="teams" className="eyebrow" style={{ margin: "0 8px 8px" }}>Teams by contract value</h2>
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Team</th><th scope="col">Record</th><th scope="col">Timeline</th><th scope="col" className="r">Payroll</th><th scope="col" className="r">Dead money</th><th scope="col" className="r">Expiring</th><th scope="col" className="r">Surplus now</th><th scope="col" className="r">Over the deals</th><th scope="col">A/B/C/D/F</th><th scope="col">Best</th><th scope="col">Worst</th></tr></thead>
            <tbody>{ranked.map((t) => (
              <tr key={t.name} className={t.name === MY_TEAM ? "me" : undefined}>
                <td><a href={`${base}${contractQuery(f, { team: t.name })}#all`}>{t.name}</a></td>
                <td className="num">{record.get(franchise(t.name)) ?? "—"}</td>
                <td>{timeline.get(franchise(t.name)) ?? ""}</td>
                <td className="r num">{M(t.payroll)}</td>
                <td className="r num">{t.deadThisSeason ? M(t.deadThisSeason) : "—"}{t.deadLater ? <span className="muted"> +{M(t.deadLater)} later</span> : null}</td>
                <td className="r num">{t.expiring.count} · {M(t.expiring.salary)}</td>
                <td className={`r num ${tone(t.surplusNow)}`}>{S(t.surplusNow)}</td>
                <td className={`r num ${tone(t.surplusDeal)}`}>{S(t.surplusDeal)}</td>
                <td className="num">{t.grades.A}/{t.grades.B}/{t.grades.C}/{t.grades.D}/{t.grades.F}</td>
                <td>{t.best ?? ""}</td>
                <td>{t.worst ?? ""}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </section>

      <section className="card tight" aria-labelledby="fa">
        <h2 id="fa" className="eyebrow" style={{ margin: "0 8px 8px" }}>Next summer&apos;s free agents · standard deals ending this season</h2>
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Player</th><th scope="col">Team</th><th scope="col" className="r">Age</th><th scope="col" className="r">Salary now</th><th scope="col" className="r">Points next season</th><th scope="col" className="r">{s.starterLine?.season ?? "Compete season"}</th></tr></thead>
            <tbody>{s.freeAgentClass.map((p) => (
              <tr key={p.name} className={p.team === MY_TEAM ? "me" : undefined}><td>{p.name}</td><td>{p.team}</td><td className="r num">{p.age ?? "—"}</td><td className="r num">{M(p.salary)}</td><td className="r num">{p.next.toLocaleString("en-US")}</td><td className="r num">{p.compete?.toLocaleString("en-US") ?? "—"}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </section>

      <section id="all" className="card tight" aria-labelledby="all-h">
        <h2 id="all-h" className="eyebrow" style={{ margin: "0 8px 8px" }}>Every contract · {shown.length} of {s.rows.length}</h2>
        <form method="get" action={`${base}#all`} className="row" style={{ gap: 8, margin: "0 8px 8px", flexWrap: "wrap" }}>
          <input id="lc-q" name="q" type="search" placeholder="Player" defaultValue={f.q ?? ""} aria-label="Player" style={{ flex: "1 1 140px", minWidth: 0 }} />
          <select id="lc-team" name="team" defaultValue={f.team ?? ""} aria-label="Team"><option value="">All teams</option>{teamNames.map((n) => <option key={n} value={n}>{n}</option>)}</select>
          <select id="lc-unit" name="unit" defaultValue={f.unit ?? ""} aria-label="Roster"><option value="">Every roster</option>{Object.entries(UNITS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <select id="lc-kind" name="kind" defaultValue={f.kind ?? ""} aria-label="Contract type"><option value="">Every type</option>{Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <select id="lc-grade" name="grade" defaultValue={f.grade ?? ""} aria-label="Grade"><option value="">Every grade</option>{["A", "B", "C", "D", "F"].map((g) => <option key={g} value={g}>{g}</option>)}</select>
          <select id="lc-ends" name="ends" defaultValue={f.ends ?? ""} aria-label="Length"><option value="">Any length</option>{ENDS.map((e) => <option key={e} value={e}>{ENDS_LABEL[e]}</option>)}</select>
          <select id="lc-sort" name="sort" defaultValue={f.sort} aria-label="Sort">{CONTRACT_SORTS.map((x) => <option key={x} value={x}>{SORT_LABEL[x]}</option>)}</select>
          <label className="row" style={{ gap: 4 }}><input id="lc-asc" name="asc" type="checkbox" value="1" defaultChecked={!!f.asc} /> reverse</label>
          <button type="submit" className="btn">Show</button>
          {contractQuery(f) ? <a href={`${base}#all`} className="muted">Clear</a> : null}
        </form>
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Player</th><th scope="col">Team</th><th scope="col" className="r">Age</th><th scope="col">Type</th><th scope="col">Year by year, $M</th><th scope="col">Through</th><th scope="col" className="r">Owed</th><th scope="col" className="r">Pts now</th><th scope="col" className="r">{s.starterLine?.season ?? "Compete"}</th><th scope="col" className="r">Worth now</th><th scope="col" className="r">Surplus now</th><th scope="col" className="r">Over the deal</th><th scope="col">Grade</th></tr></thead>
            <tbody>{shown.map((r) => (
              <tr key={`${r.team}:${r.name}`} className={rowTeam(r) === MY_TEAM ? "me" : undefined}>
                <td>{r.name} <span className="muted">{r.position ?? ""}{r.unit === "g-league" ? " · G-League" : r.unit === "two-way" ? " · two-way" : ""}</span></td>
                <td>{rowTeam(r)}{r.teamNow ? <span className="muted"> (from {r.team})</span> : null}</td>
                <td className="r num">{r.age ?? "—"}</td>
                <td>{KIND_LABEL[r.kind] ?? r.kind}</td>
                <td><Years r={r} /></td>
                <td className="nw">{r.through ?? "—"} <span className="muted">{r.after}</span></td>
                <td className="r num">{M(r.owed)} <span className="muted">{r.seasonsLeft}y</span></td>
                <td className="r num">{r.values?.[0]?.toLocaleString("en-US") ?? "—"}</td>
                <td className={`r num ${r.starter ? "good" : ""}`}>{r.values?.[k]?.toLocaleString("en-US") ?? "—"}</td>
                <td className="r num">{M(r.worthNow)}</td>
                <td className={`r num ${tone(r.surplusNow)}`}>{S(r.surplusNow)}</td>
                <td className={`r num ${tone(r.surplusDeal)}`}>{S(r.surplusDeal)}</td>
                <td>{r.grade ? <span className={`tag ${GRADE_TONE[r.grade]}`}>{r.grade}</span> : <span className="muted">—</span>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p className="notes" style={{ margin: "8px 8px 0" }}>TO team option · PO player option · QO qualifying offer, then a restricted free agent · hold cap hold, a free-agent year with Bird rights. The compete-season figure is green at or above the starter line. Nothing here is a move.</p>
      </section>
    </>
  );
}
