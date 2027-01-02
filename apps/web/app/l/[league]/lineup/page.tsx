import { and, desc, eq } from "drizzle-orm";
import { type LeagueSettings, actions, leagues } from "@fa/db";
import { Flash } from "@/components/Flash";
import { RoleChanges, latestBreakouts } from "@/lib/breakouts";
import { db } from "@/lib/db";
import { latestSnapshot, leagueOr404, snapshotsOf } from "@/lib/data";
import { periodLabel, signed, when } from "@/lib/format";
import { type HawksPlanPayload, injuriesAsOf, latestHawksPlan, lockCheckLine } from "@/lib/hawks";
import { type HawksGradePayload, playerRecords, rosterRows } from "@/lib/hawks-team";
import { siteClock, siteStamp } from "@/lib/site-time";
import { type HawksPlanRow, dayFlag, hawksPlanView, lineupState, storedRuleset } from "@/lib/today";
import { type NflPlan, sortLineup } from "@/lib/nfl";
import { type OwnMovesPlan, freeAgentList, rosterFromPlan, slotOptions, LINEUP_CHOICES_PARAM, parseLineupChoices } from "@/lib/own-moves-form";
import { actUrl } from "@/lib/act";
import { GwinnettLineup } from "@/components/GwinnettLineup";
import { Why } from "@/components/Why";
import { GwinnettPitching } from "@/components/GwinnettPitching";

export const dynamic = "force-dynamic";

export default async function Lineup({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  const q = await searchParams;
  return (
    <>
      <Flash sp={q as { flash?: string; tone?: string }} />
      {l.sport === "mlb" ? (
        <>
          <GwinnettLineup leagueId={l.id} />
          <GwinnettPitching leagueId={l.id} />
        </>
      ) : l.sport === "nba" ? <HawksLineup leagueId={l.id} /> : <NflLineup leagueId={l.id} faPosition={typeof q.fapos === "string" ? q.fapos : undefined} choices={parseLineupChoices(q[LINEUP_CHOICES_PARAM])} />}
    </>
  );
}

async function NflLineup({ leagueId, faPosition, choices }: { leagueId: string; faPosition?: string; choices: ReadonlyMap<string, string> }) {
  const [snap, breakouts] = await Promise.all([latestSnapshot<NflPlan & OwnMovesPlan>(leagueId, "plan"), latestBreakouts(leagueId)]);
  const plan = snap?.payload;
  if (!plan) return <p className="empty">No plan recorded yet.</p>;
  const moved = new Map((plan.changes ?? []).map((c) => [c.playerId, c.from]));
  return (
    <>
      <section className="stack-sm" aria-labelledby="lineup">
        <h2 id="lineup" className="sec-h">Best lineup · {periodLabel(plan.periodKey)}</h2>
        <p className="notes">Planned {when(snap!.fetchedAt)}. Range: the likely low to high if he plays.</p>
        <ul className="prows">
          {sortLineup(plan).map(({ slot, playerId, f }) => {
            if (!f) return null;
            const lo = Math.max(0, f.meanIfPlays - 1.28 * f.sdIfPlays), hi = f.meanIfPlays + 1.28 * f.sdIfPlays;
            const from = moved.get(playerId);
            const sub = [f.position + (f.team ? ` · ${f.team}` : ""), f.onBye ? "bye" : f.kickoff ? when(f.kickoff) : undefined, f.onBye ? undefined : `${lo.toFixed(0)}–${hi.toFixed(0)}`, f.rank ? `#${f.rank.toFixed(0)}` : undefined, f.locked ? "locked" : undefined, f.pPlay < 0.95 && !f.onBye ? `plays ${(100 * f.pPlay).toFixed(0)}%` : undefined].filter(Boolean).join(" · ");
            return (
              <li key={playerId} className={`prow ${slot === "BN" || slot === "IR" ? "dim" : ""}`}>
                <span className="slot">{slot}</span>
                <span className="who"><b>{f.name}</b><span>{sub}{from ? <span className="warn"> · from {from}</span> : null}</span></span>
                {f.status ? <span className={`flag ${f.status === "O" ? "bad" : ""}`}>{f.status === "O" ? "OUT" : f.status}</span> : null}
                <span className="proj">{f.expected.toFixed(1)}</span>
              </li>
            );
          })}
        </ul>
        {moved.size ? <p className="notes">&quot;From&quot; marks a player the plan moves from the slot Yahoo had at the last roster read.</p> : null}
        {plan.held ? <p className="notes">Your own lineup (set {when(plan.held.at)}) holds for {periodLabel(plan.periodKey)}{plan.held.swaps.length ? `; ${plan.held.swaps.map((w) => w.reason).join("; ")}` : ""}.{plan.held.bestExpected - plan.held.heldExpected >= 0.5 ? ` The plan's own best would project +${(plan.held.bestExpected - plan.held.heldExpected).toFixed(1)}.` : ""}</p> : null}
      </section>
      <OwnLineup leagueId={leagueId} plan={plan} choices={choices} />
      <PickupPicker leagueId={leagueId} plan={plan} position={faPosition} />
      <section className="card stack-sm" aria-labelledby="streaming">
        <h2 id="streaming" className="eyebrow">Streaming</h2>
        <ul className="plain">{plan.streaming.map((s) => <li key={s.position}><b>{s.position}</b>: {s.reason}{s.recommend ? <span className="tag good" style={{ marginLeft: 8 }}>recommended</span> : null}</li>)}</ul>
      </section>
      {plan.scratches.length > 0 && (
        <section className="card stack-sm"><h2 className="eyebrow">Late scratches</h2><ul className="plain">{plan.scratches.map((s, i) => <li key={i}>{s.reason}</li>)}</ul></section>
      )}
      <RoleChanges snap={breakouts} />
    </>
  );
}

/** Kyle's own lineup (item 8): every player with the slots he may take; checked by the rules before anything is queued. */
function OwnLineup({ leagueId, plan, choices }: { leagueId: string; plan: NflPlan & OwnMovesPlan; choices: ReadonlyMap<string, string> }) {
  // The plan's stored rules, never thrown on (audit section 5, item 9): rules that no longer load mean no editor.
  const rs = plan.ruleset ? storedRuleset(plan.ruleset, "plan") : undefined;
  if (!rs || !plan.previousLineup?.length) return <section className="card"><h2 className="eyebrow">Set my lineup</h2><p className="empty">The next plan run brings the editor (this plan carries no rules to check against).</p></section>;
  const roster = rosterFromPlan(plan);
  const slotOf = new Map(plan.lineup.map((a) => [a.playerId, a.slot]));
  const rows = sortLineup({ lineup: plan.previousLineup.map((a) => ({ slot: slotOf.get(a.playerId) ?? a.slot, playerId: a.playerId })), forecasts: plan.forecasts });
  return (
    <section className="card stack-sm" aria-labelledby="own-lineup">
      <h2 id="own-lineup" className="eyebrow">Set my lineup</h2>
      <form action={actUrl("saveOwnLineup")} method="post" className="stack-sm">
        <input type="hidden" name="league" value={leagueId} />
        <input type="hidden" name="period" value={plan.periodKey} />
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Player</th><th scope="col" className="r">Proj</th><th scope="col">Slot</th><th scope="col">On Yahoo</th></tr></thead>
            <tbody>{rows.map(({ playerId, slot, f }) => {
              const p = roster.find((r) => r.id === playerId)!;
              const yahoo = plan.previousLineup.find((a) => a.playerId === playerId)?.slot;
              return (
                <tr key={playerId}>
                  <td>{f?.name ?? playerId} <span className="muted">{f?.position}{f?.status ? ` · ${f.status}` : ""}{f?.onBye ? " · bye" : ""}{p.locked ? " · locked" : ""}</span></td>
                  <td className="r">{f ? f.expected.toFixed(1) : ""}</td>
                  <td>
                    <label className="sr-only" htmlFor={`slot-${playerId}`}>Slot for {f?.name ?? playerId}</label>
                    {/* A refused save's own choice, when it is still one of his slots (audit U-06); else the plan's best. */}
                    <select id={`slot-${playerId}`} name={`slot:${playerId}`} defaultValue={!p.locked && choices.has(playerId) && slotOptions(rs, p).includes(choices.get(playerId)!) ? choices.get(playerId) : slot} disabled={p.locked}>{slotOptions(rs, p).map((o) => <option key={o} value={o}>{o}</option>)}</select>
                    {p.locked ? <input type="hidden" name={`slot:${playerId}`} value={yahoo ?? slot} /> : null}
                  </td>
                  <td className="muted">{yahoo}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        <div className="row"><button className="btn go" type="submit">Save my lineup</button></div>
      </form>
      <p className="notes">Starts from the plan&apos;s best. The league&apos;s rules check it before anything is queued; then it goes to the executor at once (your PC&apos;s loop saves it and confirms it from Yahoo&apos;s re-read). It holds for the week: later plans only swap out a starter ruled out (out, inactive, IR, a bye). Locked players stay where Yahoo has them.</p>
    </section>
  );
}

/** Add / drop (item 8): a free agent from the plan's list, a player of mine, or both. */
async function PickupPicker({ leagueId, plan, position }: { leagueId: string; plan: NflPlan & OwnMovesPlan; position?: string }) {
  const fas = freeAgentList(plan, position);
  const [row] = await db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId));
  const protectedIds = new Set(((row?.settings ?? {}) as LeagueSettings).protectedPlayerIds ?? []);
  const valuable = new Map((plan.valuable ?? []).map((v) => [v.id, v.reason]));
  const mine = sortLineup({ lineup: plan.previousLineup ?? [], forecasts: plan.forecasts }).filter((r) => r.f).sort((a, b) => a.f!.expected - b.f!.expected);
  const positions = ["QB", "RB", "WR", "TE", "K", "DEF"];
  return (
    <section className="card stack-sm" aria-labelledby="pickups">
      <h2 id="pickups" className="eyebrow">Add / drop</h2>
      {!plan.freeAgents ? <p className="empty">The next plan run brings the free-agent list.</p> : (
        <>
          <form method="get" action={`/l/${leagueId}/lineup`} className="row" style={{ alignItems: "flex-end" }}>
            <label className="field">Position
              <select name="fapos" defaultValue={position ?? ""}><option value="">All</option>{positions.map((p) => <option key={p} value={p}>{p}</option>)}</select>
            </label>
            <button className="btn" type="submit">Show</button>
          </form>
          <form action={actUrl("pickUpPlayer")} method="post" className="formgrid">
            <input type="hidden" name="league" value={leagueId} />
            <label className="field">Add
              <select name="add" defaultValue=""><option value="">Nobody</option>{fas.map((f) => <option key={f.id} value={f.id}>{f.name} ({f.position}{f.team ? ` ${f.team}` : ""}) · this week {f.week.toFixed(1)}{f.ros ? ` · rest of season ${f.ros.toFixed(0)}` : ""}</option>)}</select>
            </label>
            <label className="field">Drop
              <select name="drop" defaultValue=""><option value="">Nobody</option>{mine.map(({ playerId, f }) => <option key={playerId} value={playerId} disabled={protectedIds.has(playerId)}>{f!.name} ({f!.position}) · this week {f!.expected.toFixed(1)}{protectedIds.has(playerId) ? " · protected" : valuable.has(playerId) ? " · valuable: needs your Approve" : ""}</option>)}</select>
            </label>
            <div className="row" style={{ alignItems: "flex-end" }}><button className="btn go" type="submit">Queue it</button></div>
          </form>
          <p className="notes">Free agents at the plan&apos;s roster read ({periodLabel(plan.periodKey)}), best first. Until your first lineup save is confirmed, pickups are not on the ladder: the move goes on your to-do to make on Yahoo (Done / Skip). After it, the executor makes it (a player on waivers becomes a claim). Dropping a player the plan marks valuable always waits for one more Approve; protected players cannot be dropped.</p>
        </>
      )}
    </section>
  );
}

async function HawksLineup({ leagueId }: { leagueId: string }) {
  // Read together (audit P-08).
  const [latest, grades, ledger] = await Promise.all([
    latestHawksPlan(leagueId),
    snapshotsOf<HawksGradePayload>(leagueId, "hawks-grade", 60),
    db().select().from(actions).where(and(eq(actions.leagueId, leagueId), eq(actions.type, "set_lineup"))).orderBy(desc(actions.createdAt)).limit(14),
  ]);
  if (!latest) return <p className="empty">No daily plan recorded yet. The hawks-daily job writes one at 9 AM and 3 PM Pacific once the Fantrax cookie is in place (docs/SETUP.md §8).</p>;
  const plan: HawksPlanPayload = latest.plan;
  const rows = rosterRows(plan, playerRecords(grades));
  const ros = new Map((plan.ros ?? []).map((r) => [r.id, r]));
  // The redesign (docs/REDESIGN.md step 2, the mockup's lineup page): the save, the starting six as cards, the bench,
  // the G-League; the season detail table and the ledger below.
  const tip = new Map((plan.starters as HawksPlanRow[]).map((s) => [s.id ?? s.name, s.tipoff]));
  const starters = rows.filter((r) => r.recommendedSlot);
  const bench = rows.filter((r) => !r.recommendedSlot);
  const minors = (plan.roster ?? []).filter((p) => p.status === "minors");
  // Yesterday's plan is the last plan, never shown as today's save (audit BUG-167).
  const day = hawksPlanView(plan, latest.action, new Date());
  const saved = day.tone === "good";
  const today = day.stale ? "that day" : "today";
  const team = (note: string) => note.split(":")[0]!.trim();
  return (
    <>
      <div className="box" style={{ flexDirection: "row", alignItems: "center", background: saved ? "var(--go-soft)" : "var(--surface)" }}>
        <span style={{ flex: 1 }}>
          {day.stale ? <><b className="warn">{day.heading}</b><br /></> : null}
          <b>{latest.action ? `Lineup ${lineupState(latest.action.status, "Fantrax")}` : plan.moves.length ? "Lineup changes planned" : "No lineup change needed"}</b>
          {latest.action?.updatedAt ? ` at ${day.stale ? siteStamp(latest.action.updatedAt) : siteClock(latest.action.updatedAt)}` : ""} · {plan.games} NBA games · {plan.date}
        </span>
        <span className="num-l">{plan.expected.toFixed(1)}</span>
      </div>

      <section className="stack-sm" aria-labelledby="six">
        <h2 id="six" className="sec-h">Starting six</h2>
        <div className="tiles two">
          {starters.map((r) => {
            const flag = dayFlag({ note: r.note });
            const t = tip.get(r.id);
            return (
              <div key={r.id} className={`tile${flag === "no game" ? " dim" : ""}`} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="row" style={{ justifyContent: "space-between", gap: 6 }}>
                  <span className="slot-l">{r.recommendedSlot}</span>
                  {flag && flag !== "no game" ? <span className="flag">{flag}</span> : null}
                </div>
                <div style={{ fontWeight: 700, lineHeight: 1.2 }}>{r.name}</div>
                <div className="txt">{team(r.note)} · {flag === "no game" ? `no game ${today}` : t ? `tips ${day.stale ? siteStamp(t) : siteClock(t)}` : "–"}</div>
                <div className="num-l">{r.expected.toFixed(1)}</div>
                {r.recommendedSlot !== r.currentSlot ? <div className="note-line warn">moved from {r.currentSlot}</div> : null}
              </div>
            );
          })}
        </div>
        {plan.emptyValueSlots.length ? <p className="notes">Nobody worth starting at {plan.emptyValueSlots.join(", ")} {today}.</p> : null}
      </section>

      {bench.length ? (
        <section className="stack-sm" aria-labelledby="bench">
          <h2 id="bench" className="sec-h">Bench</h2>
          <ul className="prows">
            {bench.map((r) => {
              const flag = dayFlag({ note: r.note });
              const per = ros.get(r.id)?.perGame;
              return (
                <li key={r.id} className="prow">
                  <span className="who"><b>{r.name}</b><span>{flag === "no game" ? (r.note.startsWith("no ESPN") ? "not on ESPN's list · no game counted" : `${team(r.note)} · no game ${today}`) : r.note.split(";")[0]}</span></span>
                  {flag && flag !== "no game" ? <span className="flag">{flag}</span> : null}
                  <span style={{ textAlign: "right" }}><span className="proj" style={{ display: "block" }}>{per !== undefined ? per.toFixed(1) : "–"}</span><span className="muted" style={{ fontSize: 11 }}>a game</span></span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {minors.length ? (
        <section className="stack-sm" aria-labelledby="gl">
          <h2 id="gl" className="sec-h">G-League</h2>
          <div className="row" style={{ gap: 6 }}>{minors.map((p) => <span key={p.id} className="chip"><b style={{ color: "var(--ink)" }}>{p.name}</b>&nbsp;{p.positions.join("/")}</span>)}</div>
        </section>
      ) : null}

      <section className="card tight" aria-labelledby="roster">
        <h2 id="roster" className="eyebrow" style={{ margin: "0 8px 8px" }}>Season detail · {plan.date}{plan.record ? ` · ${plan.record}${plan.rank ? `, ${plan.rank}` : ""}` : ""}</h2>
        <div className="scroll">
          <table style={{ fontSize: 14 }}>
            <thead>
              <tr><th scope="col">Slot</th><th scope="col">Player</th><th scope="col">Pos</th><th scope="col" className="r">Proj</th><th scope="col">Why</th><th scope="col" className="r">Days</th><th scope="col" className="r">Avg proj</th><th scope="col" className="r">Avg actual</th><th scope="col">Last games</th><th scope="col" className="r">Next 7d</th><th scope="col" className="r">ROS</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={r.recommendedSlot ? undefined : "dim"}>
                  <td>{r.recommendedSlot ?? r.currentSlot}{r.recommendedSlot && r.recommendedSlot !== r.currentSlot ? <span className="warn"> ← {r.currentSlot}</span> : null}</td>
                  <td>{r.name}</td>
                  <td>{r.positions.join("/")}</td>
                  <td className="r">{r.expected.toFixed(1)}</td>
                  <td className="muted wrap-text" style={{ fontSize: 13 }}>{r.note}</td>
                  <td className="r">{r.record ? `${r.record.gamesPlayed}/${r.record.gamesProjected}` : "—"}</td>
                  <td className="r">{r.record ? r.record.meanExpected.toFixed(1) : "—"}</td>
                  <td className="r">{r.record ? r.record.meanActual.toFixed(1) : "—"}</td>
                  <td className="mono">{r.record ? r.record.recent.map((x) => x.toFixed(0)).join(" ") : ""}</td>
                  <td className="r">{ros.has(r.id) ? `${ros.get(r.id)!.horizon.toFixed(0)} (${ros.get(r.id)!.horizonGames}g)` : "—"}</td>
                  <td className="r">{ros.has(r.id) ? <Why note={ros.get(r.id)!.note}><span>{`${ros.get(r.id)!.ros.toFixed(0)} (${ros.get(r.id)!.gamesRemaining}g)`}</span></Why> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {plan.unmatched.length > 0 && <p className="notes" style={{ margin: "8px 8px 0" }}>No ESPN data (treated as no game): {plan.unmatched.join(", ")}</p>}
        {lockCheckLine(plan.lockCheck) && <p className="notes" style={{ margin: "8px 8px 0" }}>{lockCheckLine(plan.lockCheck)}</p>}
        <p className="notes" style={{ margin: "8px 8px 0" }}>
          {injuriesAsOf(plan.sourcesAsOf)}, depth charts {plan.sourcesAsOf.depth ?? "?"} · planned {when(latest.fetchedAt)} · &quot;Days&quot; = games played / graded days with a projection; &quot;Last games&quot; = actual points, oldest first; &quot;ROS&quot; = projection × remaining regular-season games (OUT misses 5; GTD: the next game at its P(plays) by ESPN&apos;s cue word, probable 0.95, questionable 0.56, doubtful 0.03, else 0.5; OFS 0: assumptions).
        </p>
      </section>
      <section className="stack-sm" aria-labelledby="ledger">
        <h2 id="ledger" className="sec-h">Lineup history</h2>
        {ledger.length === 0 ? <p className="empty">No lineup rows yet.</p> : (
          <ul className="prows">
            {ledger.map((a) => {
              const ex = a.explanation as { moves?: Array<{ name: string; from: string; to: string }>; expected?: number; currentExpected?: number } | null;
              return (
                <li key={a.id} className="prow">
                  <span className="who">
                    <b>{periodLabel(a.periodKey)}</b>
                    <span>{ex?.moves?.length ? ex.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join("; ") : "no change"}</span>
                  </span>
                  <span className={`chip ${a.status === "confirmed" ? "good" : a.status === "failed" ? "warn" : ""}`}>{lineupState(a.status, "Fantrax")}</span>
                  {ex?.expected !== undefined && ex.currentExpected !== undefined ? <span className="proj" style={{ fontSize: 18 }}>{signed(ex.expected - ex.currentExpected)}</span> : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
