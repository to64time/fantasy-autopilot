import type { FodsCapPage } from "@fa/connector-fods";
import { pacificDay } from "@fa/core";
import { CAP_BAND_LABEL, feesUnpaid, money, waiverRows, waiverRuling } from "@fa/rules";
import { Flash } from "@/components/Flash";
import { ContractsBoard } from "@/components/ContractsBoard";
import { DpeCard } from "@/components/DpeCard";
import { OffseasonPlan } from "@/components/OffseasonPlan";
import { SummerPlan } from "@/components/SummerPlan";
import { ReadButton } from "@/components/ReadButton";
import type { HawksContractsSnapshot } from "@/lib/contracts";
import type { HawksOffseasonSnapshot } from "@/lib/offseason";
import { latestReadRequest, latestSnapshot, latestSnapshotFields, leagueOr404 } from "@/lib/data";
import { db } from "@/lib/db";
import { when } from "@/lib/format";
import { type HawksLeagueSnapshot, picksCheckLine } from "@/lib/hawks-league";
import { capFacts, capView } from "@/lib/hawks-trade";
import { type HawksSummerSnapshot, dpesFor, holdChoicesFor, summerView } from "@/lib/summer";
import { capRuleset } from "@/lib/rulesets";
import { millions } from "@/lib/today";

export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = { "team-option": "TO", "player-option": "PO", "qualifying-offer": "QO", "qo-extended": "QO ext", "cap-hold": "hold", "ufa-year": "UFA", delayed: "delayed" };
const UNIT_LABEL: Record<string, string> = { active: "15-man", "g-league": "G-League", "two-way": "two-way", ir: "IR", other: "" };

/** The Hawks' cap sheet (BUILD-QUEUE item 5): FODS's salaries against the CBA's bands, as of the latest read; then the contracts board (Oct 28). */
export default async function Cap({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<{ flash?: string; tone?: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  const base = `/l/${l.id}/cap`;
  if (l.sport !== "nba") return <p className="empty">This league has no salary cap.</p>;
  const [snap, last] = await Promise.all([latestSnapshot<{ page: FodsCapPage; ruleset: unknown; from?: "cap-table"; problem?: string; picksFrom?: string }>(l.id, "fods-my-team"), latestReadRequest(l.id, "fods-cap")]);
  const read = <ReadButton kind="fods-cap" label="the salaries from FODS" back={base} last={last} cta="Read from FODS now" />;
  if (!snap) {
    return (
      <>
        <Flash sp={await searchParams} />
        <section className="card stack-sm">
          <h2 className="eyebrow">Cap sheet</h2>
          <p className="ink2">No salaries yet. They come from FODS (your My Team page and the league&apos;s Rosters page), read every night through Browserless once your FODS cookie is on Trigger.dev as FODS_COOKIE (docs/SETUP.md §10).</p>
          {read}
        </section>
      </>
    );
  }
  // Together, and only the league map's one field this page shows (the map is about 500 KB).
  const [board, offseason, mapPicks, summer, choices, dpes] = await Promise.all([
    latestSnapshot<HawksContractsSnapshot>(l.id, "hawks-contracts"),
    latestSnapshot<HawksOffseasonSnapshot>(l.id, "hawks-offseason"),
    latestSnapshotFields<HawksLeagueSnapshot, "picksCheck">(l.id, "hawks-league", ["picksCheck"]),
    latestSnapshot<HawksSummerSnapshot>(l.id, "hawks-summer"),
    holdChoicesFor(db(), l.id),
    dpesFor(db(), l.id, undefined),
  ]);
  const picksCheck = mapPicks?.payload.picksCheck;
  const page = snap.payload.page;
  // The rules deployed with the site for the read's season, else the read's stored rules, never thrown on (audit section
  // 5, item 9): without them the contracts still show.
  const rs = capRuleset(snap.payload.ruleset, "fods-my-team read");
  // Today's Stepien horizon: a draft later from June 1 of the next draft's year (audit BUG-058).
  const today = pacificDay(new Date());
  const view = rs?.cap ? capView(page, rs.cap, today) : undefined;
  // The contracts and the Stepien check stand without FODS's payroll total (audit BUG-179).
  const facts = capFacts(page, rs?.cap, today);
  const seasons = page.seasons;
  // The waiver table: only under a ruleset that carries the ruling, and only for the 15-man unit (the cap's payroll).
  const ruling = rs ? waiverRuling(rs) : undefined;
  const waivers = ruling && view && rs?.cap ? waiverRows(rs.cap, view.sheet.payroll, page.units.filter((u) => u.unit === "active").flatMap((u) => u.contracts)) : [];
  // The sheet is on FODS's own count of the payroll (its space to the lines), as the fee pushes count it; My Team's unit
  // total can differ (Wed Dec 2 2026: $204,908,100 against FODS's $201,578,270; Kyle's "Payroll fix", Dec 3 2026).
  // Summer 2027 in order (build F): the plan, tonight's grades and Kyle's switches, put in order on each view.
  const exceptions = { ...(page.mle ? { mle: (page.mle.used ?? 0) + (page.mle.remaining ?? 0) } : {}), ...(page.bae ? { bae: (page.bae.used ?? 0) + (page.bae.remaining ?? 0), baeUsed: (page.bae.used ?? 0) > 0 } : {}) };
  const summerPlan = summerView({ plan: offseason?.payload, uses: summer?.payload, cap: rs?.cap, choices, exceptions });
  const unpaid = view && rs?.cap && page.paidUpTo !== undefined ? feesUnpaid(rs.cap, view.sheet.payroll, page.paidUpTo) : undefined;
  return (
    <>
      <Flash sp={await searchParams} />
      <section className="card stack-sm" aria-labelledby="sheet">
        <h2 id="sheet" className="eyebrow">Cap sheet · {page.season ?? rs?.cap?.season}</h2>
        {view ? (
          <>
            <div className="row" style={{ alignItems: "baseline", gap: 10 }}>
              <span className="num-xl">{millions(view.sheet.payroll)}</span>
              <span className="chip warn">{CAP_BAND_LABEL[view.sheet.band].toUpperCase()}</span>
            </div>
            {view.unitTotal !== undefined ? <p className="notes">FODS&apos;s own count, from its space to each line (the League Index shows the same). My Team&apos;s 15-man total reads {millions(view.unitTotal)}.</p> : null}
            <div className="row">
              {page.needBilling ? <span className="tag bad">Needs billing: an unpaid roster scores no points (CBA Pg. 4)</span> : page.needBilling === false ? <span className="tag good">Billing paid</span> : null}
              {unpaid !== undefined && page.paidUpTo !== undefined ? <span className={`tag ${unpaid > 0 ? "bad" : "good"}`}>{unpaid > 0 ? `Paid up to ${millions(page.paidUpTo)} on FODS: about $${unpaid.toFixed(2)} of fees not paid yet` :`Paid up to ${millions(page.paidUpTo)} on FODS: nothing owed`}</span> : null}
              <span className="tag">League fee over the cap ≈ ${view.sheet.fee.toFixed(2)} (estimate: the league&apos;s Salary Calculator decides)</span>
            </div>
            <div className="tiles">
              {view.sheet.lines.map((x) => (
                <div key={x.id} className="tile">
                  <div className="lbl">{x.label.toUpperCase()} · {millions(x.at)}</div>
                  <div className={`val ${x.room < 0 ? "bad" : ""}`}>{millions(x.room)}</div>
                  <div className="txt">room under it</div>
                </div>
              ))}
            </div>
            {view.disagreements.length ? <p className="warn">FODS shows different room: {view.disagreements.map((d) => `${d.line} ${money(d.fods)} on FODS, ${money(d.cba)} from the CBA's line`).join("; ")}.</p> : <p className="notes">FODS&apos;s own space to each line agrees with the CBA&apos;s bands.</p>}
            <details>
              <summary className="muted">League fee by tier</summary>
              <table>
                <thead><tr><th scope="col">Tier from</th><th scope="col" className="r">$ per $1M</th><th scope="col" className="r">Payroll in it</th><th scope="col" className="r">Fee</th></tr></thead>
                <tbody>{view.sheet.tiers.map((t) => <tr key={t.above}><td className="num">{money(t.above)}</td><td className="r num">{t.perMillion.toFixed(2)}</td><td className="r num">{money(t.dollarsIn)}</td><td className="r num">${t.fee.toFixed(2)}</td></tr>)}</tbody>
              </table>
            </details>
          </>
        ) : <p className="warn">{!rs ? "The rules stored with this read no longer load (the next salary read stores them again), so the sheet cannot be drawn." : rs.cap ? "FODS showed no payroll total on My Team, so the sheet cannot be drawn." : "The ruleset this read was made with has no cap block, so the sheet cannot be drawn."}</p>}
        <div className="row muted" style={{ fontSize: 14 }}>
          {page.mle ? <span>MLE used {money(page.mle.used ?? 0)}, left {money(page.mle.remaining ?? 0)}</span> : null}
          {page.bae ? <span>BAE {page.bae.status ? `(${page.bae.status}) ` : ""}used {money(page.bae.used ?? 0)}, left {money(page.bae.remaining ?? 0)}</span> : null}
          {Object.entries(page.capacity).map(([k, v]) => <span key={k}>{k.toLowerCase()} {v.used}/{v.max}</span>)}
        </div>
        {page.tradeRestrictions.length ? <p className="notes">FODS: {page.tradeRestrictions.join("; ")}</p> : null}
        {snap.payload.from === "cap-table" ? <p className="warn">FODS&apos;s My Team page did not list every contract ({snap.payload.problem}), so the contracts below are from the {page.team ?? "team"} cap table on FODS: amounts there are cut down to the $0.1M.</p> : null}
        {/* The worker carries the newest listed picks whenever a read lists none, not only from the cap table. */}
        {snap.payload.picksFrom ? <p className="notes">The picks are from the My Team read of {when(new Date(snap.payload.picksFrom))}: the newest read listed none.</p> : null}
        <p className="notes">Read from FODS {when(snap.fetchedAt)}. Nothing here is a move: every signing, release, extension and trade is yours to post on WordPress.</p>
        {read}
      </section>
      <DpeCard records={dpes.filter((d) => !rs?.cap || d.season === rs.cap.season)} league={l.id} today={new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date())} />
      {ruling && view && waivers.length ? (
        <section className="card tight" aria-labelledby="waive">
          <h2 id="waive" className="eyebrow" style={{ margin: "0 8px 8px" }}>If you waive him · {waivers.length}</h2>
          <p className="notes" style={{ margin: "0 8px 8px" }}>A plain waiver changes nothing on the books: the whole contract stays as dead money and cannot be traded. These are the three ways to move the money. Payroll today {millions(view.sheet.payroll)}.</p>
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Player</th><th scope="col" className="r">Owed after this season</th><th scope="col" className="r">Pulled into this season: payroll</th><th scope="col" className="r">Fees added</th><th scope="col" className="r">Shed first for no fee</th><th scope="col" className="r">Stretched, a season</th><th scope="col" className="r">Waived next offseason</th></tr></thead>
              <tbody>{waivers.map((w) => (
                <tr key={w.name}>
                  <td>{w.name} <span className="muted">{w.later.length} more {w.later.length === 1 ? "season" : "seasons"}</span></td>
                  <td className="r num">{millions(w.laterTotal)}</td>
                  <td className="r num">{millions(w.pullForward.payroll)} <span className={w.pullForward.band === "apron1" || w.pullForward.band === "apron2" ? "bad" : "muted"}>{CAP_BAND_LABEL[w.pullForward.band]}</span></td>
                  <td className="r num">${w.pullForward.feeAdded.toFixed(2)}</td>
                  <td className="r num">{millions(w.pullForward.shedForNoFee)}</td>
                  <td className="r num">{millions(w.stretch.perSeason)} <span className="muted">to {w.stretch.through}</span></td>
                  <td className="r num">{w.nextOffseason ? <>{millions(w.nextOffseason.dead)} <span className="muted">all in {w.nextOffseason.season}</span></> : "—"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <p className="notes" style={{ margin: "8px 8px 0" }}>Pulled into this season: every later season, options included, counts now and nothing after; possible until the end of the regular season, so after the trade deadline too. Fees added is the league fee on that payroll less today&apos;s; it falls to $0 once the salary in the next column has left in trades with none coming back. Stretched: the later money in five even parts from {waivers[0]!.stretch.from}, if his agent agrees (CBA Pg. 10); a buyout can make the total smaller. Waived next offseason: the seasons after next pulled into next season. Source: {ruling.cite}. Nothing here is a move.</p>
        </section>
      ) : null}
      {board ? <ContractsBoard board={board.payload} league={l.id} /> : <p className="empty">No contracts board yet: it is built with the next salary read and the nightly league map.</p>}
      {offseason ? <OffseasonPlan plan={offseason.payload} /> : board ? <p className="empty">No offseason plan yet: it is built with the next contracts board.</p> : null}
      {summerPlan ? <SummerPlan view={summerPlan} uses={summer?.payload.uses ?? []} league={l.id} {...(summer ? { gradedAt: summer.fetchedAt } : {})} signAndTradesGraded={summer?.payload.looked?.signAndTrades !== undefined} notes={summer?.payload.notes ?? []} /> : null}
      <section className="card tight" aria-labelledby="contracts">
        <h2 id="contracts" className="eyebrow" style={{ margin: "0 8px 8px" }}>Contracts by season · {facts.contracts.length}</h2>
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Player</th><th scope="col">Unit</th>{seasons.map((s) => <th key={s} scope="col" className="r">{s}</th>)}</tr></thead>
            <tbody>{facts.contracts.map((c) => (
              <tr key={c.id}>
                <td>{c.name} <span className="muted">{c.position} {c.nbaTeam}</span>{c.tags.length ? <span className="muted"> · {c.tags.join(", ")}</span> : null}</td>
                <td>{UNIT_LABEL[c.unit]}</td>
                {c.years.map((y) => <td key={y.season} className="r num">{y.salary === null ? "—" : money(y.salary)}{y.kind ? <span className="muted"> {KIND_LABEL[y.kind]}</span> : null}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p className="notes" style={{ margin: "8px 8px 0" }}>TO team option · PO player option · QO qualifying offer / RFA · hold cap hold · UFA the year he becomes a free agent (FODS&apos;s colour key). FODS counts the 15-man unit as payroll; whether G-League contracts count is a question for the commissioner (ruleset provision g-league-salaries).</p>
      </section>
      <section className="card tight" aria-labelledby="picks">
        <h2 id="picks" className="eyebrow" style={{ margin: "0 8px 8px" }}>Draft picks · {page.picks.length}</h2>
        {!facts.stepien ? <p className="notes" style={{ margin: "0 8px 8px" }}>Stepien rule not checked: {rs ? "the ruleset this read was made with has no cap block that applies it" : "the rules stored with this read no longer load"}.</p> : facts.stepien.gaps.length ? <p className="bad" style={{ margin: "0 8px" }}>Stepien: no 1st-round pick in {facts.stepien.gaps.map((g) => g.join(" or ")).join("; ")}.</p> : <p className="notes" style={{ margin: "0 8px 8px" }}>Stepien rule met: a 1st-round pick in every two consecutive drafts through {facts.stepien.through}.</p>}
        {picksCheck ? <p className={picksCheckLine(picksCheck).tone} style={{ margin: "0 8px 8px" }}>{picksCheckLine(picksCheck).text}</p> : null}
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Draft</th><th scope="col">Round</th><th scope="col">From</th><th scope="col">Stepien (FODS)</th></tr></thead>
            <tbody>{page.picks.map((p, k) => <tr key={k}><td className="num">{p.year}</td><td>{p.round === 1 ? "1st" : "2nd"}</td><td>{p.from}</td><td className={p.tradeable === false ? "bad" : "muted"}>{p.stepien ?? ""}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
    </>
  );
}
