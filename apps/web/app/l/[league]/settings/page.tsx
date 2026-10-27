import { eq } from "drizzle-orm";
import { type LeagueSettings, WEEKDAYS, leagues, settingsInForce } from "@fa/db";
import { leagueOr404 } from "@/lib/data";
import { db } from "@/lib/db";
import { actionLabel, when } from "@/lib/format";
import { saveLeagueSettings } from "./actions";

export const dynamic = "force-dynamic";

const LEVELS: Record<string, string> = { off: "off", observe: "observe (record only)", recommend: "recommend (you approve each)", approve: "approve", auto: "automatic" };

export default async function Settings({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<{ saved?: string; error?: string }> }) {
  const { league } = await params;
  const sp = await searchParams;
  const l = await leagueOr404(league);
  const [row] = await db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, l.id));
  const stored = (row?.settings ?? {}) as LeagueSettings;
  // The levels in force: the after-first-save block applies once a lineup the executor saved reads confirmed.
  const { settings: s, firstSave } = await settingsInForce(db(), l.id, stored);
  const after = Object.entries(stored.automationAfterFirstSave ?? {});
  const r = l.registry;
  const teams = Object.entries(r?.teamNames ?? {}).sort((a, b) => Number(a[0]) - Number(b[0]));
  const alert = r?.waivers?.alert;
  return (
    <>
      {sp.saved === "1" ? <p className="flash good" role="status">Saved. The jobs use it from their next run.</p> : sp.saved === "none" ? <p className="flash good" role="status">Nothing changed.</p> : null}
      {sp.error ? <p className="flash bad" role="alert">{sp.error}</p> : null}
      {!r ? (
        <section className="card"><p className="ink2">This league&apos;s registry is not in the database yet. Run GitHub → Actions → <b>Set up database</b> once; until then the jobs read <code>leagues/leagues.json</code> and nothing here can be edited.</p></section>
      ) : (
        <form action={saveLeagueSettings} className="stack">
          <input type="hidden" name="league" value={l.id} />
          <section className="card stack-sm" aria-labelledby="league">
            <h2 id="league" className="eyebrow">League</h2>
            <div className="formgrid">
              <label className="field">Name on the site<input name="name" defaultValue={l.name} maxLength={60} required /></label>
            </div>
            <ul className="plain">
              <li><b>Mode:</b> {r.mode === "recommend" ? "recommend: every move the ladder allows comes to you as an alert with Approve" : "observe: plans are recorded, nothing is alerted"}</li>
              <li><b>Platform:</b> {l.platform}{l.platformLeagueId ? ` league ${l.platformLeagueId}` : ""}{r.myTeam ? `, my team ${r.myTeam}` : l.platformTeamId ? `, my team ${l.platformTeamId}` : ""}</li>
              <li><b>Rules:</b> <code>{r.rulesetPath}</code>{r.fitPath ? <> · model <code>{r.fitPath}</code></> : null}</li>
            </ul>
            <p className="notes">Mode, team number, rules and the schedule come from <code>leagues/leagues.json</code> on every Set up database run. Changing them here comes with build item 4.</p>
          </section>

          {l.sport === "nfl" ? (
            <section className="card stack-sm" aria-labelledby="waivers">
              <h2 id="waivers" className="eyebrow">Waiver claims alert</h2>
              <p className="ink2">The evening alert that lists the pickups to file before the site processes claims.</p>
              <div className="formgrid">
                <label className="field">Day
                  <select name="waiver-day" defaultValue={alert?.day ?? "Tue"}>{WEEKDAYS.map((d) => <option key={d} value={d}>{d}</option>)}</select>
                </label>
                <label className="field">Time (Pacific)<input type="time" name="waiver-time" defaultValue={alert?.time ?? "18:00"} step={60} /></label>
                <label className="field" style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, alignSelf: "end" }}>
                  <input type="checkbox" name="waiver-off" defaultChecked={!alert} style={{ minHeight: 0, width: 20, height: 20 }} /> No waiver alert
                </label>
              </div>
            </section>
          ) : null}

          <section className="card stack-sm" aria-labelledby="teams">
            <h2 id="teams" className="eyebrow">Team names</h2>
            {teams.length === 0 ? <p className="empty">No team names in the registry for this league.</p> : (
              <div className="formgrid">
                {teams.map(([n, name]) => (
                  <label key={n} className="field">Team {n}{r.myTeam === Number(n) ? " (you)" : ""}<input name={`team-${n}`} defaultValue={name} maxLength={60} required /></label>
                ))}
              </div>
            )}
          </section>

          <div className="row">
            <button type="submit" className="btn go">Save</button>
            <span className="notes">{r.editedAt ? `Last changed on the site ${when(r.editedAt)}.` : r.seededAt ? `From leagues.json, ${when(r.seededAt)}.` : ""} A re-seed keeps these unless you tick &quot;registry_from_file&quot;.</span>
          </div>
        </form>
      )}

      <section className="card stack-sm" aria-labelledby="ladder">
        <h2 id="ladder" className="eyebrow">Automation ladder</h2>
        {Object.keys(s.automation ?? {}).length === 0 ? <p className="empty">Nothing set: every move type is off.</p> : (
          <ul className="plain">{Object.entries(s.automation ?? {}).map(([type, level]) => <li key={type} className="row" style={{ justifyContent: "space-between" }}><span>{actionLabel(type)}</span><span className="muted">{LEVELS[level as string] ?? level}</span></li>)}</ul>
        )}
        {after.length ? (
          <>
            <p className="ink2">{firstSave ? <>In force since the first confirmed lineup save, {when(firstSave.at)}:</> : <>Waiting for the first lineup the executor saves and confirms on the platform; then:</>}</p>
            <ul className="plain">{after.map(([type, level]) => <li key={type} className="row" style={{ justifyContent: "space-between" }}><span>{actionLabel(type)}</span><span className="muted">{LEVELS[level as string] ?? level}</span></li>)}</ul>
          </>
        ) : null}
        <p className="notes">Set in <code>leagues/leagues.json</code> (automation{after.length ? ", automationAfterFirstSave" : ""}) and written by Set up database. Trades are never on the ladder: every send is yours.</p>
      </section>

      <section className="card stack-sm" aria-labelledby="prefs">
        <h2 id="prefs" className="eyebrow">Preferences</h2>
        <ul className="plain">
          <li><b>Protected:</b> {s.protectedPlayers?.length ? s.protectedPlayers.map((p) => p.name).join(", ") : "nobody"}</li>
          <li><b>No pickup suggestions at:</b> {s.hiddenPickupPositions?.length ? s.hiddenPickupPositions.join(", ") : "none"}</li>
          <li><b>Declined trades remembered:</b> {s.declinedTrades?.length ?? 0} · <b>pending:</b> {s.pendingTrades?.length ?? 0}</li>
          <li><b>Valuable margin:</b> {s.valuableMargin ?? 10} pts · <b>stash margin:</b> {s.stashMargin ?? 8} pts</li>
          {s.injuryOverrides?.length ? <li><b>Injury timelines:</b> {s.injuryOverrides.map((o) => `${o.name} out through week ${o.outThrough}`).join("; ")}</li> : null}
        </ul>
        <p className="notes">Editing these on the site comes with build item 4; today they come from <code>leagues/leagues.json</code>.</p>
      </section>
    </>
  );
}
