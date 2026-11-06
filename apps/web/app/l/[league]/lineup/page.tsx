import { and, desc, eq } from "drizzle-orm";
import { type LeagueSettings, actions, leagues } from "@fa/db";
import { requireRuleset } from "@fa/rules";
import { Flash } from "@/components/Flash";
import { RoleChanges, latestBreakouts } from "@/lib/breakouts";
import { db } from "@/lib/db";
import { latestSnapshot, leagueOr404, snapshotsOf } from "@/lib/data";
import { periodLabel, signed, statusLabel, when } from "@/lib/format";
import { type HawksPlanPayload, latestHawksPlan, lockCheckLine } from "@/lib/hawks";
import { type HawksGradePayload, playerRecords, rosterRows } from "@/lib/hawks-team";
import { type NflPlan, sortLineup } from "@/lib/nfl";
import { type OwnMovesPlan, freeAgentList, rosterFromPlan, slotOptions } from "@/lib/own-moves-form";
import { actUrl } from "@/lib/act";

export const dynamic = "force-dynamic";

export default async function Lineup({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  const q = await searchParams;
  return (
    <>
      <Flash sp={q as { flash?: string; tone?: string }} />
      {l.sport === "nba" ? <HawksLineup leagueId={l.id} /> : <NflLineup leagueId={l.id} faPosition={typeof q.fapos === "string" ? q.fapos : undefined} />}
    </>
  );
}

async function NflLineup({ leagueId, faPosition }: { leagueId: string; faPosition?: string }) {
  const snap = await latestSnapshot<NflPlan & OwnMovesPlan>(leagueId, "plan");
  const breakouts = await latestBreakouts(leagueId);
  const plan = snap?.payload;
  if (!plan) return <p className="empty">No plan recorded yet.</p>;
  const moved = new Map((plan.changes ?? []).map((c) => [c.playerId, c.from]));
  return (
    <>
      <section className="card tight" aria-labelledby="lineup">
        <h2 id="lineup" className="eyebrow" style={{ margin: "0 8px 8px" }}>Best lineup · {periodLabel(plan.periodKey)} · planned {when(snap!.fetchedAt)}</h2>
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Slot</th><th scope="col">Player</th><th scope="col" className="r">Proj</th><th scope="col" className="r">Range</th><th scope="col" className="r">Rank</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {sortLineup(plan).map(({ slot, playerId, f }) => {
                if (!f) return null;
                const lo = Math.max(0, f.meanIfPlays - 1.28 * f.sdIfPlays), hi = f.meanIfPlays + 1.28 * f.sdIfPlays;
                const from = moved.get(playerId);
                return (
                  <tr key={playerId} className={slot === "BN" || slot === "IR" ? "dim" : undefined}>
                    <td>{slot}{from ? <span className="warn"> ← {from}</span> : null}</td>
                    <td>{f.name} <span className="muted">{f.position}{f.team ? ` · ${f.team}` : ""}</span></td>
                    <td className="r">{f.expected.toFixed(1)}</td>
                    <td className="r">{f.onBye ? "bye" : `${lo.toFixed(0)}–${hi.toFixed(0)}`}</td>
                    <td className="r">{f.rank ? `#${f.rank.toFixed(0)}` : ""}</td>
                    <td>{f.onBye ? "BYE" : f.status}{f.locked ? " · locked" : ""}{f.pPlay < 0.95 && !f.onBye ? ` · plays ${(100 * f.pPlay).toFixed(0)}%` : ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {moved.size ? <p className="notes" style={{ margin: "8px 8px 0" }}>← marks a player the plan moves from the slot Yahoo had at the last roster read.</p> : null}
        {plan.held ? <p className="notes" style={{ margin: "8px 8px 0" }}>Your own lineup (set {when(plan.held.at)}) holds for {periodLabel(plan.periodKey)}{plan.held.swaps.length ? `; ${plan.held.swaps.map((w) => w.reason).join("; ")}` : ""}.{plan.held.bestExpected - plan.held.heldExpected >= 0.5 ? ` The plan's own best would project +${(plan.held.bestExpected - plan.held.heldExpected).toFixed(1)}.` : ""}</p> : null}
      </section>
      <OwnLineup leagueId={leagueId} plan={plan} />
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
function OwnLineup({ leagueId, plan }: { leagueId: string; plan: NflPlan & OwnMovesPlan }) {
  if (!plan.ruleset || !plan.previousLineup?.length) return <section className="card"><h2 className="eyebrow">Set my lineup</h2><p className="empty">The next plan run brings the editor (this plan carries no rules to check against).</p></section>;
  const rs = requireRuleset(plan.ruleset);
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
                  <td>{f?.name ?? playerId} <span className="muted">{f?.position}{f?.status ? ` · ${f.status}` : ""}{f?.onBye ? " · bye" : ""}{f?.locked ? " · locked" : ""}</span></td>
                  <td className="r">{f ? f.expected.toFixed(1) : ""}</td>
                  <td>
                    <label className="sr-only" htmlFor={`slot-${playerId}`}>Slot for {f?.name ?? playerId}</label>
                    <select id={`slot-${playerId}`} name={`slot:${playerId}`} defaultValue={slot} disabled={p.locked}>{slotOptions(rs, p).map((o) => <option key={o} value={o}>{o}</option>)}</select>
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
  const latest = await latestHawksPlan(leagueId);
  if (!latest) return <p className="empty">No daily plan recorded yet. The hawks-daily job writes one at 9 AM and 3 PM Pacific once the Fantrax cookie is in place (docs/SETUP.md §8).</p>;
  const grades = await snapshotsOf<HawksGradePayload>(leagueId, "hawks-grade", 60);
  const ledger = await db().select().from(actions).where(and(eq(actions.leagueId, leagueId), eq(actions.type, "set_lineup"))).orderBy(desc(actions.createdAt)).limit(14);
  const plan: HawksPlanPayload = latest.plan;
  const rows = rosterRows(plan, playerRecords(grades));
  const ros = new Map((plan.ros ?? []).map((r) => [r.id, r]));
  return (
    <>
      <section className="card tight" aria-labelledby="roster">
        <h2 id="roster" className="eyebrow" style={{ margin: "0 8px 8px" }}>Roster · {plan.date}{plan.record ? ` · ${plan.record}${plan.rank ? `, ${plan.rank}` : ""}` : ""}</h2>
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
                  <td className="r" title={ros.get(r.id)?.note}>{ros.has(r.id) ? `${ros.get(r.id)!.horizon.toFixed(0)} (${ros.get(r.id)!.horizonGames}g)` : "—"}</td>
                  <td className="r" title={ros.get(r.id)?.note}>{ros.has(r.id) ? `${ros.get(r.id)!.ros.toFixed(0)} (${ros.get(r.id)!.gamesRemaining}g)` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {plan.unmatched.length > 0 && <p className="notes" style={{ margin: "8px 8px 0" }}>No ESPN data (treated as no game): {plan.unmatched.join(", ")}</p>}
        {lockCheckLine(plan.lockCheck) && <p className="notes" style={{ margin: "8px 8px 0" }}>{lockCheckLine(plan.lockCheck)}</p>}
        <p className="notes" style={{ margin: "8px 8px 0" }}>
          Injuries as of {plan.sourcesAsOf.injuries ?? "?"}, depth charts {plan.sourcesAsOf.depth ?? "?"} · planned {when(latest.fetchedAt)} · &quot;Days&quot; = games played / graded days with a projection; &quot;Last games&quot; = actual points, oldest first; &quot;ROS&quot; = projection × remaining regular-season games (OUT misses 5, GTD half a game, OFS 0: assumptions).
        </p>
      </section>
      <section className="card stack-sm" aria-labelledby="ledger">
        <h2 id="ledger" className="eyebrow">Lineup ledger</h2>
        {ledger.length === 0 ? <p className="empty">No lineup rows yet.</p> : (
          <ul className="plain">
            {ledger.map((a) => {
              const ex = a.explanation as { moves?: Array<{ name: string; from: string; to: string }>; expected?: number; currentExpected?: number } | null;
              return (
                <li key={a.id}>
                  <b>{periodLabel(a.periodKey)}</b> · {statusLabel(a.status)}
                  {ex?.expected !== undefined && ex.currentExpected !== undefined ? ` · ${signed(ex.expected - ex.currentExpected)}` : ""}
                  {ex?.moves?.length ? <div className="muted">{ex.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join("; ")}</div> : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
