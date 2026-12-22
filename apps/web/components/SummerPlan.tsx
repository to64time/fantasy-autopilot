import { money } from "@fa/rules";
import type { SummerPlan as Plan, SummerHoldRow } from "@fa/planner/nba-summer-plan";
import type { SummerUse } from "@fa/planner/nba-summer";
import { actUrl } from "@/lib/act";
import { when } from "@/lib/format";
import { growthLabel } from "@/lib/offseason";

const SOURCE: Record<SummerHoldRow["source"], string> = { switch: "your switch", "your-call": "your earlier call", board: "the board's call" };
const KIND: Record<SummerUse["kind"], string> = { absorb: "for picks", "free-agent": "free agent", "re-sign": "re-sign", "sign-and-trade": "sign-and-trade" };
const CHOICE: Record<SummerHoldRow["choice"], { text: string; tone: string }> = { keep: { text: "Keep", tone: "good" }, renounce: { text: "Renounce", tone: "bad" }, "sign-and-trade": { text: "Sign-and-trade", tone: "warn" } };
const PRICED: Record<NonNullable<SummerHoldRow["priced"]>, string> = { quote: "his agent's quote", rate: "the going rate", plan: "the plan's rate" };
const g2 = (v: number | undefined) => (v === undefined ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}`);
const sal = (u: SummerUse) => u.salaryBySeason.map((s, i) => ({ s, i })).filter((x) => x.i > 0 && x.s > 0).map((x) => money(x.s)).join(" / ");

/**
 * Summer 2027 (Kyle's build F, Dec 5 2026; docs/OFFSEASON-PLANNER.md → Summer 2027): Keep / Renounce / Sign-and-trade on
 * each cap hold (his switch, saved at once; the sign-and-trade since Dec 5: "Checker + summer plan"), the summer's steps in order with the payroll and the room after each, the WordPress post
 * for each renouncement, and tonight's grades of every use of the room. Nothing here is a move.
 */
export function SummerPlan({ view, uses, league, gradedAt, signAndTradesGraded = true, notes = [] }: { view: { plan: Plan; stale: boolean }; uses: SummerUse[]; league: string; gradedAt?: Date; signAndTradesGraded?: boolean; notes?: string[] }) {
  const { plan, stale } = view;
  const graded = [...uses].sort((a, b) => b.me - a.me).slice(0, 12);
  const takenKeys = new Set(plan.taken.map((u) => u.key));
  return (
    <>
      <section id="summer" className="card stack-sm" aria-labelledby="summer-h">
        <h2 id="summer-h" className="eyebrow">Summer {plan.season.slice(0, 4)} · in order</h2>
        <p style={{ fontSize: 18 }}><b>{plan.summary}</b></p>
        {stale ? <p className="warn">You changed a switch since tonight&apos;s grades: the room below follows it now, the grades of each use at the next nightly run.</p> : null}
        <p className="notes">FODS&apos;s books for {plan.season} as listed: {money(plan.start)}. Room is under the soft cap; {plan.growth.map(growthLabel).join(" / ")}.</p>
        <ol style={{ margin: 0, paddingLeft: 20 }} className="stack-sm">
          {plan.steps.map((s) => (
            <li key={s.id}>
              <b>{s.title}</b> <span className="muted" style={{ fontSize: 13 }}>{s.when}</span>
              <ul style={{ margin: "4px 0", paddingLeft: 18 }}>
                {s.items.map((it, k) => (
                  <li key={k}>
                    {it.text}{it.change ? <span className="muted num"> ({it.change > 0 ? "+" : ""}{money(it.change)})</span> : null}
                    {it.draft ? (
                      <details>
                        <summary className="muted">WordPress post (you post it)</summary>
                        <p style={{ margin: "4px 0", padding: 8, background: "var(--chip)", borderRadius: 8 }}>{it.draft}</p>
                      </details>
                    ) : null}
                  </li>
                ))}
              </ul>
              <div className="muted num" style={{ fontSize: 13 }}>
                after: {s.payroll.map((p, i) => `${money(p)} (${growthLabel(plan.growth[i] ?? 0)}: ${s.room[i]! >= 0 ? `${money(s.room[i]!)} room` : `${money(-s.room[i]!)} over the cap`})`).join(" · ")}
              </div>
              {s.note ? <div className="notes">{s.note}</div> : null}
            </li>
          ))}
        </ol>
        <div className="row">
          {plan.final.map((f) => <span key={f.growth} className={`tag ${f.band === "apron1" || f.band === "apron2" ? "bad" : f.band === "tax" ? "warn" : "good"}`}>{growthLabel(f.growth)}: {money(f.payroll)}, {f.bandLabel}</span>)}
        </div>
        <ul className="notes" style={{ margin: 0, paddingLeft: 18 }}>{plan.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      </section>

      <section className="card tight" aria-labelledby="summer-holds">
        <h2 id="summer-holds" className="eyebrow" style={{ margin: "0 8px 8px" }}>Cap holds · keep, renounce or sign-and-trade · {plan.holds.length}</h2>
        {plan.holds.length ? (
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Player · switch</th><th scope="col" className="r">Hold</th><th scope="col">Now</th><th scope="col" className="r">Re-signed at</th><th scope="col" className="r">Gain a game</th><th scope="col">Sign-and-trade tonight</th></tr></thead>
              <tbody>{plan.holds.map((h) => (
                <tr key={h.id}>
                  <td>
                    {h.name}{h.keeper ? <div className="muted" style={{ fontSize: 13 }}>keeper</div> : null}
                    {/* Under his name, not in a last column: on a phone that column was a sideways scroll away from the name (Dec 5 2026). */}
                    <form action={actUrl("saveHoldChoice")} method="post" className="row" style={{ gap: 6, marginTop: 6 }}>
                      <input type="hidden" name="league" value={league} />
                      <input type="hidden" name="name" value={h.name} />
                      {h.choice !== "keep" ? <button type="submit" name="choice" value="keep" className="btn" aria-label={`Keep ${h.name}'s hold`}>Keep</button> : null}
                      {h.choice !== "renounce" ? <button type="submit" name="choice" value="renounce" className="btn" aria-label={`Renounce ${h.name}`}>Renounce</button> : null}
                      {h.choice !== "sign-and-trade" ? <button type="submit" name="choice" value="sign-and-trade" className="btn" aria-label={`Sign-and-trade ${h.name}`}>Sign-and-trade</button> : null}
                      {h.source === "switch" ? <button type="submit" name="choice" value="default" className="btn" aria-label={`Back to the board's call for ${h.name}`}>Board&apos;s call</button> : null}
                    </form>
                  </td>
                  <td className="r num">{money(h.hold)}</td>
                  <td>
                    <span className={`tag ${CHOICE[h.choice].tone}`}>{CHOICE[h.choice].text}</span>
                    <div className="muted" style={{ fontSize: 13 }}>{SOURCE[h.source]}{h.source === "switch" && h.defaultChoice !== h.choice ? ` (the board: ${h.defaultChoice})` : ""}</div>
                  </td>
                  <td className="r num">{h.price !== undefined ? money(h.price) : "—"}{h.priced ? <div className="muted" style={{ fontSize: 13 }}>{PRICED[h.priced]}</div> : null}</td>
                  <td className={`r num ${h.me === undefined ? "" : h.me > 0 ? "good" : "bad"}`}>{g2(h.me)}</td>
                  <td style={{ fontSize: 13 }}>{h.signAndTrade ? <>{h.signAndTrade.teamName}{h.signAndTrade.picks.length ? ` for ${h.signAndTrade.picks.join(", ")}` : ""} <span className={`num ${h.signAndTrade.me > 0 ? "good" : "bad"}`}>{g2(h.signAndTrade.me)}</span><div className="muted">at {money(h.signAndTrade.newSalary)} · {h.signAndTrade.partners} team{h.signAndTrade.partners === 1 ? "" : "s"} fit</div></> : <span className="muted">{signAndTradesGraded ? "no partner gains you anything" : "graded from the next nightly run"}</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="empty">No cap holds next season.</p>}
        <p className="notes" style={{ margin: "8px 8px 0" }}>A switch is yours and saved at once: the room above follows it on this page, and the trade ideas and tonight&apos;s grades use it from the next nightly run. Gain a game: his value re-signed over 2026-31 (weighted 0.5 / 0.7 / 0.9 / 1.0 / 1.0) after his salary at the going rate. Sign-and-trade tonight: the team that gives the most picks for him signed at the same price while still coming out even, among those that take him into their room and end below apron #1 (CBA Pg. 5-6); the gain is the picks&apos; against him walking. Renouncing is posted on WordPress by you (CBA Pg. 8), and a sign-and-trade is made through his agent, the partner and a commissioner; nothing here posts or sends either.</p>
      </section>

      <section className="card tight" aria-labelledby="summer-uses">
        <h2 id="summer-uses" className="eyebrow" style={{ margin: "0 8px 8px" }}>Uses of the room · graded{gradedAt ? ` ${when(gradedAt)}` : ""}</h2>
        {graded.length ? (
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Use</th><th scope="col">Salary</th><th scope="col" className="r">Gain a game</th><th scope="col" className="r">Points</th><th scope="col" className="r">Salary cost</th><th scope="col" className="r">Them</th><th scope="col">In the plan</th></tr></thead>
              <tbody>{graded.map((u) => {
                const why = plan.passed.find((p) => p.use.key === u.key)?.why;
                return (
                  <tr key={u.key}>
                    <td>
                      {u.name} <span className="muted">{KIND[u.kind]}{u.teamName ? ` · ${u.teamName}` : ""}</span>
                      {u.picks.length ? <div className="muted" style={{ fontSize: 13 }}>with {u.picks.map((p) => p.name).join(", ")}</div> : null}
                    </td>
                    <td className="num" style={{ fontSize: 13 }}>
                      {sal(u) || "—"}<div className="muted">through {u.through}</div>
                      {u.kind === "free-agent" || (u.kind === "re-sign" && u.contract) ? <div className="muted">{u.most !== undefined ? `gains up to ${money(u.most)} in year 1` : "no gain even at the minimum"}</div> : null}
                      {u.contract?.capped ? <div className="muted">{u.contract.capped === "max" ? "held to his max" : "at his minimum"}</div> : null}
                      {u.restricted ? <span className="tag warn">RFA · QO {money(u.restricted.qo)}</span> : null}
                    </td>
                    <td className={`r num ${u.me > 0 ? "good" : "bad"}`}>{g2(u.me)}</td>
                    <td className="r num">{g2(u.gross)}</td>
                    <td className="r num">{g2(-u.cost)}</td>
                    <td className="r num">{u.them === undefined ? "—" : g2(u.them)}{u.feeSaved ? <div className="muted" style={{ fontSize: 13 }}>saves ${u.feeSaved.toFixed(2)} fee</div> : null}</td>
                    <td className="muted" style={{ fontSize: 13, maxWidth: 220 }}>{u.kind === "re-sign" || u.kind === "sign-and-trade" ? "the holds above" : takenKeys.has(u.key) ? <span className="tag good">taken</span> : why ?? (u.me > 0 ? "not reached" : "no gain")}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        ) : <p className="empty">No graded uses yet: they come with the nightly league map.</p>}
        {notes.length ? <ul className="notes" style={{ margin: "8px 8px 0", paddingLeft: 18 }}>{notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
        <p className="notes" style={{ margin: "8px 8px 0" }}>Your values over the window after salary, best first. A free agent is a real contract: year 1 at his worth at the going rate, then the same deal each season with its raises, so a riser comes cheap later and a decliner dear; &quot;gains up to&quot; is the most year 1 that still gains, for the agent talk. A contract taken for picks runs through 2028-29 at most (your call of Dec 5), so 2029-30, the compete season, keeps its room; the other team must come out even or better by its own timeline, and since Dec 22 it is only a player his team would really pay to move: never a star a first would buy, only from a team over the luxury tax line, with firsts only as many as a team here has paid (none so far). A free agent costs at least what this league pays players of his value, and an RFA is not counted on. Them: their side, in the same units. Nothing here is a move: every trade and signing is yours to make and post on WordPress.</p>
      </section>
    </>
  );
}
