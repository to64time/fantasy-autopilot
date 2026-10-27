import type { FodsCapPage, FodsRostersPage } from "@fa/connector-fods";
import type { RegisteredLeague } from "@fa/db";
import type { RosPlayerValue } from "@fa/planner/nba-trade";
import { CAP_BAND_LABEL, money, pickLabel, requireRuleset } from "@fa/rules";
import { ReadButton } from "@/components/ReadButton";
import { latestReadRequest, latestSnapshot, latestTeamSnapshot } from "@/lib/data";
import { signed, when } from "@/lib/format";
import { latestHawksPlan } from "@/lib/hawks";
import { type TradeTeamInput, gradeHawksTrade, pickKey, verdictTone } from "@/lib/hawks-trade";

type Status = TradeTeamInput["players"][number]["status"];
type TeamValues = { teamId: string; teamName: string; date: string; model: string; ros: RosPlayerValue[]; players: Array<{ id: string; name: string; positions: string[]; status: Status }>; unmatched: string[]; generatedAt: string };
const list = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
const easternToday = (now: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
const HAWKS_FANTRAX_ID = "ey8ec4urmo1jpsti";

/**
 * The Hawks' Trades page (BUILD-QUEUE item 6): pick a team, read its roster from Fantrax on demand, give and get,
 * then the rest-of-season grade (`gradeNbaTrade`, as `pnpm hawks:trade`) and the CBA salary check from FODS's
 * salaries. All from snapshots; nothing is sent anywhere.
 */
export async function HawksTrades({ l, q }: { l: RegisteredLeague; q: Record<string, string | string[] | undefined> }) {
  const base = `/l/${l.id}/trades`;
  const hawks = await latestHawksPlan(l.id);
  const plan = hawks?.plan;
  if (!plan?.ros?.length) return <p className="empty">No rest-of-season values yet: the Hawks plan run (9 AM Pacific) makes them.</p>;
  const myRos = plan.ros;
  const myId = plan.teamId ?? l.platformTeamId ?? HAWKS_FANTRAX_ID;
  const myName = plan.teams?.find((t) => t.id === myId)?.name ?? l.name;
  const teams = (plan.teams ?? []).filter((t) => t.id !== myId).sort((a, b) => a.name.localeCompare(b.name));
  const asked = typeof q.team === "string" ? q.team : undefined;
  const team = teams.find((t) => t.id === asked) ?? (asked ? undefined : teams.find((t) => t.id === plan.matchup?.opponentTeamId));
  const [values, last, capSnap, rostersSnap] = await Promise.all([
    team ? latestTeamSnapshot<TeamValues>(l.id, "hawks-team-values", team.id) : undefined,
    team ? latestReadRequest(l.id, "fantrax-team", team.id) : undefined,
    latestSnapshot<{ page: FodsCapPage; ruleset: unknown }>(l.id, "fods-my-team"),
    latestSnapshot<{ page?: FodsRostersPage; error?: string }>(l.id, "fods-rosters"),
  ]);
  const minePlayers: TradeTeamInput["players"] = plan.roster ?? [...plan.starters.map((s) => ({ id: s.id ?? s.name, name: s.name, status: "active" as Status })), ...plan.bench.map((b) => ({ id: b.id ?? b.name, name: b.name, status: (b.slot === "IR" ? "ir" : "reserve") as Status }))];
  const give = list(q.give), get = list(q.get), givePicks = list(q.picks);
  const rosOf = (ros: readonly RosPlayerValue[], id: string) => ros.find((r) => r.id === id);
  const option = (p: { id: string; name: string; status: Status }, ros: readonly RosPlayerValue[]) => {
    const v = rosOf(ros, p.id);
    return `${p.name}${p.status === "minors" ? " (G-League)" : p.status === "ir" ? " (IR)" : ""} · ${v ? `ROS ${v.ros.toFixed(0)}, next 7 days ${v.horizon.toFixed(0)}` : "no value"}`;
  };
  const byRos = (ros: readonly RosPlayerValue[]) => (a: { id: string }, b: { id: string }) => (rosOf(ros, b.id)?.ros ?? -1) - (rosOf(ros, a.id)?.ros ?? -1);
  const ruleset = capSnap ? requireRuleset(capSnap.payload.ruleset) : undefined;
  const result =
    values && (give.length || get.length || givePicks.length)
      ? gradeHawksTrade({
          date: easternToday(new Date()),
          me: { name: myName, players: minePlayers, ros: myRos, cap: capSnap?.payload.page },
          them: { name: values.payload.teamName, players: values.payload.players, ros: values.payload.ros, rosters: rostersSnap?.payload.page },
          give,
          get,
          givePicks,
          ruleset,
        })
      : undefined;
  const back = team ? `${base}` : base;
  return (
    <>
      <p className="notes">Rest-of-season values from the Hawks plan of {when(hawks!.fetchedAt)} ({plan.model}); salaries from FODS {capSnap ? `read ${when(capSnap.fetchedAt)}` : "not read yet"}. Nothing here sends anything: you post a trade on WordPress and make it on Fantrax yourself.</p>
      <section className="card stack-sm" aria-labelledby="grade">
        <h2 id="grade" className="eyebrow">Grade a trade</h2>
        <form method="get" action={base} className="row" style={{ alignItems: "flex-end" }}>
          <label className="field">Other team
            <select name="team" defaultValue={team?.id ?? ""}>
              <option value="" disabled>Pick a team</option>
              {teams.map((t) => <option key={t.id} value={t.id}>{t.name}{t.id === plan.matchup?.opponentTeamId ? " (this matchup)" : ""}</option>)}
            </select>
          </label>
          <button className="btn" type="submit">Switch team</button>
        </form>
        {team ? (
          <>
            <ReadButton kind="fantrax-team" target={team.id} label={team.name} back={back} last={last} cta={values ? `Read ${team.name} again` : `Read ${team.name} from Fantrax`} />
            {values ? <p className="notes">{team.name}&apos;s roster read {when(values.fetchedAt)}{values.payload.unmatched.length ? `; no ESPN match (valued at 0): ${values.payload.unmatched.join(", ")}` : ""}.</p> : <p className="empty">{team.name}&apos;s roster has not been read yet: the button reads it from Fantrax (about a minute; one Browserless connection).</p>}
          </>
        ) : null}
        {team && values ? (
          <form method="get" action={base} className="formgrid">
            <input type="hidden" name="team" value={team.id} />
            <label className="field">I give
              <select name="give" multiple size={10} defaultValue={give}>{[...minePlayers].sort(byRos(myRos)).map((p) => <option key={p.id} value={p.id}>{option(p, myRos)}</option>)}</select>
            </label>
            <label className="field">I get
              <select name="get" multiple size={10} defaultValue={get}>{[...values.payload.players].sort(byRos(values.payload.ros)).map((p) => <option key={p.id} value={p.id}>{option(p, values.payload.ros)}</option>)}</select>
            </label>
            {capSnap?.payload.page.picks.length ? (
              <label className="field">My picks I give
                <select name="picks" multiple size={10} defaultValue={givePicks}>{capSnap.payload.page.picks.map((p) => <option key={pickKey(p)} value={pickKey(p)}>{pickLabel(p)}{p.tradeable === false ? " · locked (Stepien)" : ""}</option>)}</select>
              </label>
            ) : null}
            <div className="row" style={{ alignItems: "flex-end" }}><button className="btn go" type="submit">Grade</button></div>
          </form>
        ) : null}
        {result ? <TradeResult result={result} theirName={values!.payload.teamName} /> : null}
      </section>
      <ul className="notes">
        <li>The grade is lineup-weighted rest-of-season points (the top 6 in full, the rest × 0.3; ±40 for accept / reject), the same numbers as <code>pnpm hawks:trade</code>. Age, contracts and picks are not in it; the salary check is.</li>
        <li>Their picks are not read yet, so picks coming to you are not in the form; the Stepien rule is checked for the picks you send.</li>
        {rostersSnap?.payload.error ? <li className="warn">FODS&apos;s Rosters page: {rostersSnap.payload.error}</li> : null}
      </ul>
    </>
  );
}

function TradeResult({ result, theirName }: { result: ReturnType<typeof gradeHawksTrade>; theirName: string }) {
  const { grade, check } = result;
  return (
    <div className="card stack-sm" style={{ borderColor: "var(--ink)" }}>
      <div style={{ fontSize: 18 }}><b className={verdictTone(grade.verdict)}>{grade.verdict.toUpperCase()}</b> · {grade.reasons.join("; ")}</div>
      <div className="num">Me: {grade.my.before.toFixed(0)} → {grade.my.after.toFixed(0)} ({signed(grade.my.delta)}; next 7 days {signed(grade.my.horizonDelta)})</div>
      <div className="num">{theirName}: {grade.their.before.toFixed(0)} → {grade.their.after.toFixed(0)} ({signed(grade.their.delta)}; next 7 days {signed(grade.their.horizonDelta)})</div>
      {check ? (
        <>
          <div style={{ fontSize: 18 }}>Salaries: <b className={verdictTone(check.verdict)}>{check.verdict.toUpperCase()}</b></div>
          {check.sides.map((s) => (
            <div key={s.team} className="num">
              {s.team}: {s.payrollBefore !== undefined ? `${money(s.payrollBefore)} → ${money(s.payrollAfter!)} (${CAP_BAND_LABEL[s.band!]})` : "payroll not known"} · <span className={verdictTone(s.verdict)}>{s.rule}</span>{s.cite ? <span className="muted"> ({s.cite})</span> : null}
            </div>
          ))}
          {check.findings.filter((f) => !f.team || !check.sides.some((s) => s.team === f.team && f.text.endsWith(s.rule))).map((f, k) => (
            <div key={k} className={f.level === "illegal" ? "bad" : f.level === "note" ? "muted" : "warn"}>{f.text}{f.cite ? <span className="muted"> ({f.cite})</span> : null}</div>
          ))}
        </>
      ) : null}
      {result.salaryNotes.map((n, k) => <div key={k} className="muted">{n}</div>)}
    </div>
  );
}
