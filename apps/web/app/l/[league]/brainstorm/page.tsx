import { Why } from "@/components/Why";
import { CAP_BAND_LABEL } from "@fa/rules";
import type { BrainstormIdea, BrainstormTag } from "@fa/planner/nba-brainstorm";
import { lotteryIdeaLine } from "@fa/planner/nba-finish-odds";
import { teamShortName } from "@fa/planner/nba-trade-offers";
import { HAWKS_ALIGNMENT } from "@fa/planner/nba-race";
import { Flash } from "@/components/Flash";
import { type BrainstormSnapshot, REASON_LABEL } from "@/lib/brainstorm";
import { latestSnapshot, latestSnapshotFields, leagueOr404 } from "@/lib/data";
import { signed, when } from "@/lib/format";
import { actUrl } from "@/lib/act";
import { type HawksOffseasonSnapshot, type NextSummerPlan, nextSummerLine, nextSummerPlan } from "@/lib/offseason";

export const dynamic = "force-dynamic";

/** The league's 30 names, so "Los Angeles" never stands for two teams in a short name. */
const TEAM_NAMES = HAWKS_ALIGNMENT.conferences.flatMap((c) => c.divisions.flatMap((d) => d.teams.map((t) => ({ name: t.name }))));
const KIND_LABEL: Record<BrainstormIdea["kind"], string> = { sell: "Sell", buy: "Buy", absorb: "Absorb" };
const TAG_LABEL: Record<BrainstormTag, string> = { "trade-block": "On the trade block", "apron-2": "Over apron 2", contender: "Contender for our vets", "sells-for-picks": "Our vets for picks" };
const VERSION_LABEL: Record<string, string> = { ask: "Ask", expected: "Expected", "walk-away": "Walk-away" };
const SALARY_TONE: Record<string, string> = { legal: "good", illegal: "bad", unclear: "warn", unknown: "warn", unchecked: "" };
const money = (x: number) => `$${(x / 1e6).toFixed(1)}M`;
const PICK = "pick:";
/** A protected pick or a swap ("pick:2028|1|PHI~top5~else:none", "pick:2028|1|PHI~swap:ATL"): not on the Trades page. */
const isTerm = (id: string) => id.startsWith(PICK) && id.includes("~");
/**
 * The Trades page with a version's players and picks (pick ids are `pick:<year>|<round>|<from>`, the page's pick key).
 * A protected pick or a swap is left off (the Trades page grades plain picks only): the row says so.
 */
function gradeHref(league: string, teamId: string, v: BrainstormIdea["versions"][number]): string {
  const players = (ids: readonly string[]) => ids.filter((id) => !id.startsWith(PICK)).join(",");
  const picks = (ids: readonly string[]) => ids.filter((id) => id.startsWith(PICK) && !isTerm(id)).map((id) => encodeURIComponent(id.slice(PICK.length))).join(",");
  return `/l/${league}/trades?team=${teamId}&give=${players(v.give)}&get=${players(v.get)}&picks=${picks(v.give)}&tpicks=${picks(v.get)}`;
}

/**
 * The Hawks' Brainstorm page (Kyle, Oct 31 2026; docs/TRADE-BRAINSTORM.md): last night's trade ideas built the way
 * Kyle wants trades thought about, each in three versions, with the salary check and the Red Team's case against. A
 * thumbs-up drafts the WordPress post and the Slack message (on the to-do); a thumbs-down asks one reason that
 * tomorrow's ideas follow. From the nightly snapshot only; nothing is sent from here.
 */
export default async function BrainstormPage({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  const q = await searchParams;
  if (l.sport !== "nba") return <p className="empty">The trade brainstorm is built for the Hawks.</p>;
  const [snap, offseasonRead] = await Promise.all([latestSnapshot<BrainstormSnapshot>(l.id, "hawks-brainstorm"), latestSnapshotFields<HawksOffseasonSnapshot, "scenarios" | "season">(l.id, "hawks-offseason", ["scenarios", "season"])]);
  const offseason = nextSummerPlan(offseasonRead?.payload);
  if (!snap) {
    return (
      <>
        <Flash sp={q as { flash?: string; tone?: string }} />
        <p className="empty">No brainstorm yet: it is built every night with the league map, after the salary read (10:40 PM Pacific).</p>
      </>
    );
  }
  const s = snap.payload;
  const byKey = new Map(s.ideas.map((i) => [i.key, i]));
  return (
    <div className="stack">
      <Flash sp={q as { flash?: string; tone?: string }} />
      <section className="card stack-sm" aria-labelledby="rules">
        <h2 id="rules" className="eyebrow">How these ideas think (your Oct 31 answers)</h2>
        <p className="muted">
          Built {when(s.generatedAt)}. Seasons weighted {s.rules.weights.map((w) => w.toFixed(1)).join(" / ")} from this season (today&apos;s × 0.9 shown as &quot;today&quot;); untouchable: {s.rules.untouchable.join(", ") || "nobody"}; up to {Math.round(s.rules.withhold.maxShare * 100)}% of a player&apos;s year-1 salary withheld when it saves a deal, always flagged to ask the commissioner; up to {s.rules.maxPerSide}-for-{s.rules.maxPerSide}. {s.salaries}.
        </p>
        {s.notes.map((n, k) => <p key={k} className="muted">{n}</p>)}
        <p className="muted">👍 on a version puts its WordPress post and Slack message on your to-do and under &quot;Drafted posts&quot; on the <a href={`/l/${l.id}/league#drafts`}>League tab</a>; you send, post and make the trade yourself. 👎 asks one reason; tomorrow&apos;s ideas follow it. &quot;Grade&quot; opens a version on the Trades page with every season and the contracts.</p>
      </section>
      <section className="card stack-sm" aria-labelledby="groups">
        <h2 id="groups" className="eyebrow">The best per group (the Monday digest)</h2>
        {(Object.keys(TAG_LABEL) as BrainstormTag[]).map((tag) => {
          const ideas = (s.groups[tag] ?? []).map((k) => byKey.get(k)).filter((i): i is BrainstormIdea => !!i);
          return (
            <div key={tag}>
              <b>{TAG_LABEL[tag]}</b>
              {ideas.length ? <ul>{ideas.map((i) => <li key={i.key}><a href={`#${encodeURIComponent(i.key)}`}>{KIND_LABEL[i.kind]} {i.focus.name} · {i.teamName}</a> <span className="muted">{signed(i.versions.find((v) => v.label === "expected")?.mePerGame ?? 0, 2)} a game</span></li>)}</ul> : <p className="muted">None tonight.</p>}
            </div>
          );
        })}
      </section>
      {s.ideas.length === 0 ? <p className="empty">No idea cleared your rules tonight.</p> : s.ideas.map((i) => <IdeaCard key={i.key} idea={i} league={l.id} date={s.date} offseason={offseason} />)}
      {s.snoozed.length ? <p className="muted">Hidden by &quot;Not now&quot;: {s.snoozed.map((x) => `${x.key.split(":")[1]} (${byKey.get(x.key)?.teamName ?? x.key.split(":")[2]}) until ${x.until}`).join("; ")}.</p> : null}
    </div>
  );
}

function IdeaCard({ idea, league, date, offseason }: { idea: BrainstormIdea; league: string; date: string; offseason?: NextSummerPlan }) {
  const named = [...new Set(idea.versions.flatMap((v) => (idea.kind === "buy" ? v.giveNames : v.getNames)).filter((n) => !n.includes("(")))];
  return (
    <section id={idea.key} className="card stack-sm" aria-labelledby={`h-${idea.key}`}>
      <h2 id={`h-${idea.key}`} style={{ fontSize: 18 }}>
        {KIND_LABEL[idea.kind]} {idea.focus.name} · {idea.teamName} <span className="muted" style={{ fontSize: 14 }}>({idea.timeline})</span>
      </h2>
      {idea.tags.length ? <div>{idea.tags.map((t) => <span key={t} className="tag good" style={{ marginRight: 6 }}>{TAG_LABEL[t]}</span>)}</div> : null}
      {idea.keepHalf ? (
        <p className="notes">
          If you keep half ({money(idea.keepHalf.amount)} this season): he costs them {money(idea.keepHalf.theirSalary)}, their payroll is {money(idea.keepHalf.payrollHalf)} instead of {money(idea.keepHalf.payrollFull)}
          {idea.keepHalf.feeSaved > 0 ? `, about $${idea.keepHalf.feeSaved.toFixed(2)} less in league fees` : ", no league fees either way"}
          {idea.keepHalf.bandFull !== idea.keepHalf.bandHalf ? `, and they are ${CAP_BAND_LABEL[idea.keepHalf.bandHalf].toLowerCase()} instead of ${CAP_BAND_LABEL[idea.keepHalf.bandFull].toLowerCase()}` : ""}. The kept half stays on your books as dead money this season; later seasons go to them in full. A fact for the pitch, not in the grade.
        </p>
      ) : null}
      {idea.lottery ? <p className="notes">Lottery, the expected version: {lotteryIdeaLine(idea.lottery, teamShortName(idea.teamName, TEAM_NAMES))}. Played out on tonight&apos;s finish odds (the Odds tab), with and without it; a fact beside the grade, not in it.</p> : null}
      <div className="scroll">
        <table>
          <thead><tr><th scope="col">Version</th><th scope="col">I give</th><th scope="col">I get</th><th scope="col" className="r">Me /g</th><th scope="col" className="r">Them /g</th><th scope="col">Salaries</th><th scope="col"><span className="sr-only">Like</span></th></tr></thead>
          <tbody>{idea.versions.map((v) => (
            <tr key={v.label} className={v.label === "expected" ? "me" : undefined}>
              <td>{VERSION_LABEL[v.label]}</td>
              <td>{v.giveNames.join(" + ")}{v.withheld ? <div className="warn" style={{ fontSize: 13 }}>keep {money(v.withheld.amount)} of {v.withheld.name}&apos;s salary (ask the commissioner)</div> : null}</td>
              <td>{v.getNames.join(" + ")}</td>
              <td className="r">
                {signed(v.mePerGame, 2)}
                <div><Why note="By today's weights: each season × 0.9 of the one before."><span className="muted">today {signed(v.mePerGameToday, 2)}</span></Why></div>
                {v.mePerGameNet !== undefined ? (
                  <div><Why note={`Salary weighed at the league's going rate, each season by your trade weights (${v.salaryBySeason?.map((d) => `${d >= 0 ? "+" : "−"}$${(Math.abs(d) / 1e6).toFixed(1)}M`).join(" / ") ?? ""})${v.salaryUnknown?.length ? `; not known: ${v.salaryUnknown.join(", ")}` : ""}`}><span className={v.mePerGameNet >= 0 ? "good" : "warn"}>after salary {signed(v.mePerGameNet, 2)}</span></Why></div>
                ) : null}
                {nextSummerLine(offseason, v.salaryBySeason) ? <div className="muted" style={{ fontSize: 13, maxWidth: 260 }}>{nextSummerLine(offseason, v.salaryBySeason)}</div> : null}
              </td>
              <td className="r">{signed(v.themPerGame, 2)}</td>
              <td className={SALARY_TONE[v.salary.verdict]}>{v.salary.verdict}{v.salary.note ? <div className="muted" style={{ fontSize: 13 }}>{v.salary.note}</div> : null}</td>
              <td className="nw">
                <a href={gradeHref(league, idea.teamId, v)}>Grade</a>{" "}
                {[...v.give, ...v.get].some(isTerm) ? <Why note="A protected pick or a swap is graded here, not on the Trades page: Grade opens the rest of the deal without it."><span className="muted">terms</span></Why> : null}{" "}
                <form action={actUrl("likeBrainstormAction")} method="post" style={{ display: "inline" }}>
                  <input type="hidden" name="league" value={league} />
                  <input type="hidden" name="date" value={date} />
                  <input type="hidden" name="key" value={idea.key} />
                  <input type="hidden" name="label" value={v.label} />
                  <button className="btn go" type="submit" title="Draft the WordPress post and the Slack message (they go on your to-do)" aria-label={`Like the ${v.label} version: ${v.giveNames.join(" + ")} for ${v.getNames.join(" + ")}`}>👍</button>
                </form>
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div>
        <b>Red Team</b>
        <ul>{idea.redTeam.map((r, k) => <li key={k}>{r}</li>)}</ul>
        <b>GM</b> <span>{idea.rebuttal}</span>
      </div>
      {idea.notes.length ? <p className="muted">{idea.notes.join(" · ")}</p> : null}
      <form action={actUrl("dislikeBrainstormAction")} method="post" className="row" style={{ gap: 6, alignItems: "flex-end", flexWrap: "wrap" }}>
        <input type="hidden" name="league" value={league} />
        <input type="hidden" name="date" value={date} />
        <input type="hidden" name="key" value={idea.key} />
        <label className="field">👎 Why?
          <select name="reason" defaultValue="" required>
            <option value="" disabled>Pick one</option>
            {(Object.keys(REASON_LABEL) as Array<keyof typeof REASON_LABEL>).map((r) => <option key={r} value={r}>{REASON_LABEL[r]}</option>)}
          </select>
        </label>
        {named.length ? (
          <label className="field">Wrong player (if that&apos;s why)
            <select name="player" defaultValue="">
              <option value="">—</option>
              {named.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        ) : null}
        <button className="btn" type="submit">Send</button>
      </form>
    </section>
  );
}
