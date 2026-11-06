import type { FreeAgentPick } from "@fa/planner/nba-free-agents";
import { likeFreeAgentAction } from "@/app/l/[league]/league/actions";
import { signed, when } from "@/lib/format";
import { type HawksFreeAgentsSnapshot, ROUTE_LABEL, draftableRoutes } from "@/lib/free-agents";
import { actUrl } from "@/lib/act";

const pts = (v: number) => Math.round(v).toLocaleString("en-US");
const OPEN_TONE: Record<string, string> = { yes: "good", check: "warn", no: "bad" };

/**
 * The Hawks' free agents (Kyle, Oct 28 2026): "Help now" and "Stash for 2029-30", 10 each, from the nightly sweep;
 * every route the CBA allows with what is open; 👍 drafts the post for the route picked (Operations; Kyle signs).
 */
export function FreeAgents({ snap, at, league, liked }: { snap: HawksFreeAgentsSnapshot; at: Date; league: string; liked: ReadonlySet<string> }) {
  const l = snap.lists;
  const compete = `${snap.competeSeason - 1}-${String(snap.competeSeason).slice(2)}`;
  const table = (picks: FreeAgentPick[], kind: "now" | "stash") =>
    picks.length === 0 ? (
      <p className="empty">{kind === "now" ? "No free agent adds lineup points tonight." : "No young free agent with a projected value tonight."}</p>
    ) : (
      <div className="scroll">
        <table>
          <thead><tr><th scope="col">Player</th><th scope="col" className="r">Pts/g</th><th scope="col" className="r">{kind === "now" ? "For you /g" : `${compete}`}</th><th scope="col">Routes</th><th scope="col"><span className="sr-only">Draft the post</span></th></tr></thead>
          <tbody>{picks.map((p) => (
            <tr key={p.id}>
              <td>
                {p.name}{p.age !== undefined ? <span className="muted"> ({p.age})</span> : null}
                <div className="muted" style={{ fontSize: 13 }}>{[p.nbaTeam, p.positions.join("/"), p.tag].filter(Boolean).join(" · ")}</div>
                {kind === "now" && p.wouldStart ? <span className="tag good">Would start</span> : null}
                {kind === "stash" && p.aboveLine ? <span className="tag good">Above the {compete} line</span> : null}
                {p.flags.length ? <div className="warn" style={{ fontSize: 13 }}>{p.flags.join("; ")}</div> : null}
              </td>
              <td className="r num">{p.perGame.toFixed(1)}</td>
              <td className="r num">{kind === "now" ? signed(p.nowGain, 2) : p.competeValue !== undefined ? pts(p.competeValue) : "–"}{p.replaces ? <div className="muted" style={{ fontSize: 13 }}>for {p.replaces}</div> : null}</td>
              <td style={{ fontSize: 14 }}>
                {p.best ? <b>{ROUTE_LABEL[p.best]}</b> : <span className="bad">No route open</span>}
                <details><summary className="muted">every route</summary><ul style={{ margin: 0, paddingLeft: 18 }}>{p.routes.map((r) => <li key={r.route} className={OPEN_TONE[r.open]}>{r.text} <span className="muted">({r.cite})</span></li>)}</ul></details>
              </td>
              <td>
                {liked.has(p.id) ? <span className="muted">on your to-do</span> : draftableRoutes(p).length ? (
                  <form action={actUrl("likeFreeAgentAction")} method="post" className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                    <input type="hidden" name="league" value={league} />
                    <input type="hidden" name="date" value={snap.date} />
                    <input type="hidden" name="player" value={p.id} />
                    <select name="route" aria-label={`Route for ${p.name}`} defaultValue={draftableRoutes(p)[0]}>{draftableRoutes(p).map((r) => <option key={r} value={r}>{ROUTE_LABEL[r]}</option>)}</select>
                    <button className="btn go" type="submit" title="Draft the post (it goes on your to-do)" aria-label={`Like: draft the post for ${p.name}`}>👍</button>
                  </form>
                ) : null}
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    );
  return (
    <section className="card stack-sm" id="free-agents" aria-labelledby="fa">
      <h2 id="fa" className="eyebrow">Free agents (Points & Lineups · Scouting)</h2>
      <p className="notes">{snap.sourceNote}; {l.considered} valued, read {when(at)}.{l.feePerMillion !== undefined ? ` A standard contract costs about $${l.feePerMillion.toFixed(2)} in league fees per $1M at your payroll${l.taxRoom !== undefined && l.taxRoom > 0 ? `; ${`$${(l.taxRoom / 1e6).toFixed(2)}M`} more crosses the luxury tax line` : ""}.` : ""}</p>
      <h3 className="eyebrow" style={{ fontSize: 13 }}>Help now: lineup points a game for the rest of the season</h3>
      {table(l.helpNow, "now")}
      <h3 className="eyebrow" style={{ fontSize: 13 }}>Stash for {compete}: 25 or under, by projected {compete} points{snap.starterLine !== undefined ? ` (the starter line: ${pts(snap.starterLine)})` : ""}</h3>
      {table(l.stash, "stash")}
      <ul className="notes">
        {l.notes.map((n) => <li key={n}>{n}</li>)}
        <li>Routes (CBA Pg. 3-4, 7-8): a two-way (fewer than 82 NBA games, not drafted in this league, off the payroll, announced by Jan 1), a G-League claim (the same eligibility, bids from $1k; open in season, your word of Oct 28), or a standard contract through his agent. Green is open, amber needs a check (above all: was he drafted in this league?), red is closed.</li>
        <li>👍 drafts the post for the route you pick and puts it on your to-do (Done / Skip). A free agent who would start for you comes as a push at the 9 AM plan run, once.</li>
      </ul>
    </section>
  );
}
