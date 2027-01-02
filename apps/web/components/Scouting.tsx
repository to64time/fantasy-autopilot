import { CAP_BAND_LABEL } from "@fa/rules";
import { type OfferOutcome, type ScoutReport, type Scouting, type TradeRole, ordinal, scoutDay, tradeLine } from "@fa/planner/nba-scouting";
import { when } from "@/lib/format";

/**
 * The scouting reports on the other 29 GMs (Kyle, Dec 27 2026: "One page per owner: what they buy, what they turn down
 * and what they need, used to aim your trade pitches"; docs/GM-SCOUTING.md). From the nightly `hawks-scouting`
 * snapshot only: owners' words from Slack are in it, so these pages are behind the site's sign-in like every other
 * (proxy.ts) and nothing of them is in the repository. Nothing here is sent anywhere.
 */

const TONE_LABEL: Record<ScoutReport["aim"]["tone"], string> = { warm: "warm", maybe: "maybe", cold: "cold", unknown: "no read" };
const TONE_TAG: Record<ScoutReport["aim"]["tone"], string> = { warm: "good", maybe: "", cold: "bad", unknown: "" };
const ROLE_LABEL: Record<TradeRole, string> = { bought: "bought", sold: "sold", swap: "swap", dumped: "paid to move", absorbed: "took on" };
const ROLE_TAG: Record<TradeRole, string> = { bought: "good", sold: "warn", swap: "", dumped: "bad", absorbed: "" };
const OUTCOME_LABEL: Record<OfferOutcome, string> = { passed: "passed", countered: "countered", answered: "answered", "no-answer": "no answer", waiting: "waiting", done: "done", dead: "dead" };
const OUTCOME_TAG: Record<OfferOutcome, string> = { passed: "bad", countered: "warn", answered: "", "no-answer": "bad", waiting: "", done: "good", dead: "bad" };
const TIMELINE_LABEL: Record<string, string> = { contender: "Contender", middle: "Middle", rebuilder: "Rebuilder" };

const pts = (n: number) => Math.round(n).toLocaleString("en-US");
const money = (x: number) => `$${(x / 1e6).toFixed(1)}M`;

/** The address of one team's report. */
export const scoutingHref = (league: string, teamId: string) => `/l/${league}/league/gms/${encodeURIComponent(teamId)}`;

/** The report of one team, by its Fantrax id. */
export function reportFor(s: Pick<Scouting, "reports">, teamId: string): ScoutReport | undefined {
  return s.reports.find((r) => r.teamId === teamId);
}

function Tone({ r }: { r: ScoutReport }) {
  return <span className={`tag ${TONE_TAG[r.aim.tone]}`}>{TONE_LABEL[r.aim.tone]}</span>;
}

function Built({ s, at }: { s: Scouting; at: Date }) {
  return (
    <p className="notes">
      Built {when(at)} Pacific with the league sweep, from {s.trades} league trade{s.trades === 1 ? "" : "s"} in the feed{s.tradesSince ? ` since ${scoutDay(s.tradesSince)}` : ""}
      {s.talkSince ? `, Slack since ${scoutDay(s.talkSince)}` : ""}, the open offers list, the buyer screen and the deadline plan. Your talks with each team are kept from night to night. Nothing here is sent anywhere; the trade agent only uses it to order its ideas a little and to add one line to each pitch you approve.
    </p>
  );
}

/** Every other team, best aim first: the one line to lead a pitch with. */
export function ScoutingIndex({ s, at, league }: { s: Scouting; at: Date; league: string }) {
  const warm = s.reports.filter((r) => r.aim.tone === "warm").length;
  const cold = s.reports.filter((r) => r.aim.tone === "cold").length;
  const pending = s.reports.reduce((n, r) => n + r.withYou.pending.length, 0);
  return (
    <>
      <section className="card stack-sm" aria-labelledby="gms">
        <h2 id="gms" className="eyebrow">Scouting reports · the other {s.reports.length} GMs</h2>
        <div className="tiles">
          <div className="tile"><div className="lbl">WARM</div><div className="val">{warm}</div><div className="txt">{cold} cold</div></div>
          <div className="tile"><div className="lbl">LEAGUE TRADES</div><div className="val">{s.trades}</div><div className="txt">{s.tradesSince ? `since ${scoutDay(s.tradesSince)}` : "in the feed"}</div></div>
          <div className="tile"><div className="lbl">PITCHES</div><div className="val">{pending}</div><div className="txt">waiting for your Approve</div></div>
        </div>
        <p className="notes">Warm: they asked about one of your players, buy players for picks, fit your sellers or answer your offers. Cold: recent passes or offers left unanswered. Tap a team for what they buy, what they turned down and what they need.</p>
        {s.notes.map((n) => <p key={n} className="notes"><b>{n}</b></p>)}
      </section>
      <section className="card tight" aria-labelledby="gms-list">
        <h2 id="gms-list" className="eyebrow" style={{ margin: "0 8px 8px" }}>Who to aim at</h2>
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Team</th><th scope="col">Read</th><th scope="col">What they buy</th><th scope="col">Lead with</th></tr></thead>
            <tbody>{s.reports.map((r) => (
              <tr key={r.teamId}>
                <td><a href={scoutingHref(league, r.teamId)}><b>{r.name}</b></a>{r.owners.length ? <div className="muted" style={{ fontSize: 13 }}>{r.owners.join(", ")}</div> : null}{r.needs.timeline ? <div className="muted" style={{ fontSize: 13 }}>{TIMELINE_LABEL[r.needs.timeline] ?? r.needs.timeline}</div> : null}</td>
                <td className="nw"><Tone r={r} /></td>
                <td>{r.buys.headline}</td>
                <td>{r.aim.angle}{r.reachable ? null : <div className="muted" style={{ fontSize: 13 }}>No DM or Slack member on record: a pitch can't reach them yet.</div>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </section>
      <Built s={s} at={at} />
    </>
  );
}

/** One team's page: the aim, what they buy, their talks with you and what they need. */
export function ScoutingReportView({ s, r, at, league }: { s: Scouting; r: ScoutReport; at: Date; league: string }) {
  const b = r.buys;
  const y = r.withYou;
  const n = r.needs;
  return (
    <>
      <p className="notes"><a href={`/l/${league}/league/gms`}>All 29 GMs</a></p>
      <section className="card stack-sm" aria-labelledby="gm-aim">
        <h2 id="gm-aim" className="eyebrow">{r.name}{r.owners.length ? ` · ${r.owners.join(", ")}` : ""}</h2>
        <p><Tone r={r} /> <b>{r.aim.angle}</b></p>
        <p>{r.aim.priceNote}</p>
        {r.aim.reasons.length ? <ul className="notes">{r.aim.reasons.map((x) => <li key={x}>{x}</li>)}</ul> : null}
        {r.aim.deals.length ? (
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Your player</th><th scope="col">Deal</th><th scope="col">From</th></tr></thead>
              <tbody>{r.aim.deals.map((d) => (
                <tr key={`${d.source}|${d.player}|${d.deal}`}>
                  <td className="nw">{d.player}</td>
                  <td>{d.deal}</td>
                  <td className="muted" style={{ fontSize: 13 }}>{d.source === "deadline" ? `deadline plan${d.state ? ` (${d.state})` : ""}` : `buyer screen${d.rank ? `, their ${d.rank === 1 ? "best" : `no. ${d.rank}`} buyer` : ""}${d.kind === "best-for-you" ? ", best for you" : ""}`}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : null}
        {r.aim.fits.length ? <p className="notes">Your players who fill a slot they need: {r.aim.fits.map((f) => `${f.player} (${f.slots.join("/")})`).join(", ")}.</p> : null}
        {r.reachable ? null : <p className="notes"><b>No DM with them and no Slack member named for the team: a pitch can't reach them yet.</b></p>}
      </section>

      <section className="card stack-sm" aria-labelledby="gm-buys">
        <h2 id="gm-buys" className="eyebrow">What they buy</h2>
        <p>{b.headline}</p>
        <div className="tiles">
          <div className="tile"><div className="lbl">TRADES</div><div className="val">{b.trades.length}</div><div className="txt">{b.roles.bought} bought, {b.roles.sold} sold</div></div>
          <div className="tile"><div className="lbl">FIRSTS</div><div className="val">{b.firstsSent} out</div><div className="txt">{b.firstsGot} in</div></div>
          <div className="tile"><div className="lbl">SECONDS</div><div className="val">{b.secondsSent} out</div><div className="txt">{b.secondsGot} in</div></div>
        </div>
        {b.trades.length ? (
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Day</th><th scope="col">Trade</th><th scope="col">Best each way</th></tr></thead>
              <tbody>{b.trades.map((t) => (
                <tr key={t.line}>
                  <td className="nw">{scoutDay(t.at)}</td>
                  <td><span className={`tag ${ROLE_TAG[t.role]}`}>{ROLE_LABEL[t.role]}</span> {tradeLine(t)}{t.withHawks ? <span className="muted"> (with you)</span> : null}</td>
                  <td className="muted" style={{ fontSize: 13 }}>{t.bestGot ? `got ${t.bestGot.name} ${pts(t.bestGot.value)}` : ""}{t.bestGot && t.bestSent ? "; " : ""}{t.bestSent ? `sent ${t.bestSent.name} ${pts(t.bestSent.value)}` : ""}{t.valued ? "" : " (a player left the league's rosters: read by the picks)"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : null}
        <p className="notes">Values are market points a season (this season's pace and next season's, averaged), as on the Brainstorm.</p>
      </section>

      <section className="card stack-sm" aria-labelledby="gm-you">
        <h2 id="gm-you" className="eyebrow">What they turn down · talks with you</h2>
        {y.lines.length ? <ul>{y.lines.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="empty">No talks with you on record.</p>}
        {y.sent.length ? (
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Day</th><th scope="col">Your offer</th><th scope="col">What happened</th></tr></thead>
              <tbody>{y.sent.map((o) => (
                <tr key={o.id}>
                  <td className="nw">{scoutDay(o.at)}</td>
                  <td>{o.summary}</td>
                  <td><span className={`tag ${OUTCOME_TAG[o.outcome]}`}>{OUTCOME_LABEL[o.outcome]}</span>{o.hours !== undefined ? <span className="muted"> in {o.hours < 1 ? "under an hour" : `${Math.round(o.hours)} h`}</span> : null}{o.answer ? <div className="muted" style={{ fontSize: 13 }}>“{o.answer.text}”</div> : null}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : null}
        {y.passes.length ? <p className="notes">Passes the price rules count: {y.passes.map((p) => `${p.player} ×${p.n}`).join(", ")} (one lowers the price a step, two stop the pitches).</p> : null}
        {y.pending.length ? <p className="notes">Waiting for your Approve: {y.pending.map((p) => `${p.line} (${scoutDay(p.at)})`).join("; ")}.</p> : null}
      </section>

      <section className="card stack-sm" aria-labelledby="gm-needs">
        <h2 id="gm-needs" className="eyebrow">What they need</h2>
        <div className="tiles">
          <div className="tile"><div className="lbl">TIMELINE</div><div className="val">{n.timeline ? (TIMELINE_LABEL[n.timeline] ?? n.timeline) : "?"}</div><div className="txt">{n.standing ? `${n.standing.wins}-${n.standing.losses}, ${ordinal(n.standing.rank)} in the standings` : ""}</div></div>
          <div className="tile"><div className="lbl">PAYROLL</div><div className="val">{n.payroll !== undefined ? money(n.payroll) : "?"}</div><div className="txt">{n.band ? CAP_BAND_LABEL[n.band] : ""}</div></div>
          <div className="tile"><div className="lbl">PICKS TO TRADE</div><div className="val">{n.firsts} 1st{n.firsts === 1 ? "" : "s"}</div><div className="txt">{n.seconds} 2nd{n.seconds === 1 ? "" : "s"}{n.lockedFirsts ? `; ${n.lockedFirsts} locked` : ""}</div></div>
        </div>
        {n.lines.length ? <ul>{n.lines.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="empty">Nothing read about their needs yet.</p>}
      </section>

      <Built s={s} at={at} />
    </>
  );
}
