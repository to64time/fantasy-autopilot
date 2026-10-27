import { eq } from "drizzle-orm";
import { type LeagueSettings, PICKUP_POSITIONS, type TradeNote, WEEKDAYS, activePauses, leagues, settingsInForce } from "@fa/db";
import { leagueOr404, myRoster } from "@/lib/data";
import { db } from "@/lib/db";
import { actionLabel, actorLabel, when } from "@/lib/format";
import { ladderTypes, levelOptions, pauseTypes } from "@/lib/ladder-form";
import { pauseMoves, saveLadder, saveLeagueSettings, savePreferences, unpauseMoves } from "./actions";

export const dynamic = "force-dynamic";

const LEVELS: Record<string, string> = { off: "off", observe: "observe (record only)", recommend: "recommend (you approve each)", approve: "approve", auto: "automatic" };
const SAVED: Record<string, string> = {
  "1": "Saved. The jobs use it from their next run.",
  ladder: "Levels saved. The next plan run and executor pass use them.",
  paused: "Paused. Nothing it covers is alerted or made until you unpause it.",
  unpaused: "Unpaused.",
  prefs: "Preferences saved. The next plan run uses them.",
  none: "Nothing changed.",
};

function tradeLine(n: TradeNote): string {
  const sides = [n.give?.length ? `give ${n.give.join(", ")}` : "", n.get?.length ? `get ${n.get.join(", ")}` : ""].filter(Boolean).join(" for ");
  return [n.team !== undefined ? `team ${n.team}` : "", sides, n.date ?? "", n.note ?? ""].filter(Boolean).join(" · ");
}

export default async function Settings({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<{ saved?: string; error?: string }> }) {
  const { league } = await params;
  const sp = await searchParams;
  const l = await leagueOr404(league);
  const [row] = await db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, l.id));
  const stored = (row?.settings ?? {}) as LeagueSettings;
  // The levels in force: the after-first-save block applies once a lineup the executor saved reads confirmed.
  const { settings: s, firstSave } = await settingsInForce(db(), l.id, stored);
  const after = Object.entries(stored.automationAfterFirstSave ?? {});
  const paused = await activePauses(db(), l.id);
  const roster = l.sport === "nfl" ? await myRoster(l.id, l.registry?.myTeam) : [];
  const protectedIds = new Set(stored.protectedPlayerIds ?? []);
  const protectable = [...(stored.protectedPlayers ?? []).filter((p) => !roster.some((x) => x.id === p.id)).map((p) => ({ id: p.id, name: p.name, position: undefined as string | undefined })), ...roster];
  const siteEdited = [...(stored.siteEdits?.automation ?? []).map(actionLabel), ...(stored.siteEdits?.preferences ?? [])];
  const r = l.registry;
  const teams = Object.entries(r?.teamNames ?? {}).sort((a, b) => Number(a[0]) - Number(b[0]));
  const alert = r?.waivers?.alert;
  return (
    <>
      {sp.saved && SAVED[sp.saved] ? <p className="flash good" role="status">{SAVED[sp.saved]}</p> : null}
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
            <p className="notes">Mode, team number, rules and the schedule come from <code>leagues/leagues.json</code> on every Set up database run.</p>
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
        <form action={saveLadder} className="stack-sm">
          <input type="hidden" name="league" value={l.id} />
          <ul className="plain">
            {ladderTypes(l.sport).map((type) => {
              const level = s.automation?.[type as keyof NonNullable<LeagueSettings["automation"]>] ?? "off";
              return (
                <li key={type} className="row" style={{ justifyContent: "space-between" }}>
                  <label htmlFor={`level-${type}`}>{actionLabel(type)}</label>
                  <select id={`level-${type}`} name={`level-${type}`} defaultValue={level}>
                    {levelOptions(level).map((v) => <option key={v} value={v}>{v === "auto" ? "automatic (set in a chat)" : (LEVELS[v] ?? v)}</option>)}
                  </select>
                </li>
              );
            })}
          </ul>
          <div className="row"><button type="submit" className="btn go">Save levels</button></div>
        </form>
        {after.length ? (
          <>
            <p className="ink2">{firstSave ? <>In force since the first confirmed lineup save, {when(firstSave.at)}:</> : <>Waiting for the first lineup the executor saves and confirms on the platform; then:</>}</p>
            <ul className="plain">{after.map(([type, level]) => <li key={type} className="row" style={{ justifyContent: "space-between" }}><span>{actionLabel(type)}</span><span className="muted">{LEVELS[level as string] ?? level}</span></li>)}</ul>
          </>
        ) : null}
        <p className="notes">
          The site sets levels up to recommend (you approve each move) and can lower an automatic one; making a move type automatic is decided in a chat. Changing a level here also cancels its after-first-save level. Trades are never on the ladder: every send is yours.
          {siteEdited.length ? <> Changed on the site ({siteEdited.join(", ")}), so Set up database keeps them unless registry_from_file is ticked.</> : null}
        </p>
      </section>

      <section className="card stack-sm" aria-labelledby="pauses">
        <h2 id="pauses" className="eyebrow">Pause</h2>
        {paused.length === 0 ? <p className="empty">Nothing is paused.</p> : (
          <ul className="plain">
            {paused.map((p) => (
              <li key={p.id} className="row" style={{ justifyContent: "space-between" }}>
                <span><b>{p.leagueId === null ? "Every league" : p.actionType ? actionLabel(p.actionType) : "Everything in this league"}</b> · {p.reason} · {actorLabel(p.createdBy)}, {when(p.createdAt)}</span>
                <form action={unpauseMoves}>
                  <input type="hidden" name="league" value={l.id} />
                  <input type="hidden" name="pause" value={p.id} />
                  <button type="submit" className="btn">Unpause</button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <form action={pauseMoves} className="formgrid">
          <input type="hidden" name="league" value={l.id} />
          <label className="field">What
            <select name="scope" defaultValue="">
              <option value="">Everything in this league</option>
              {pauseTypes(l.sport).map((t) => <option key={t} value={t}>{actionLabel(t)}</option>)}
            </select>
          </label>
          <label className="field">Why (optional)<input name="reason" maxLength={200} placeholder="paused on the site" /></label>
          <div className="row" style={{ alignSelf: "end" }}><button type="submit" className="btn">Pause</button></div>
        </form>
        <p className="notes">A paused move is neither alerted nor made. Pausing lineups also stops the plan runs for this league{l.sport === "nfl" ? ", and with them the pickup alerts" : ""}.</p>
      </section>

      {l.sport === "nfl" ? (
        <form action={savePreferences} className="card stack-sm" aria-labelledby="prefs">
          <h2 id="prefs" className="eyebrow">Preferences</h2>
          <input type="hidden" name="league" value={l.id} />
          <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend><b>Protected</b>: never dropped, never offered in a trade</legend>
            {protectable.length === 0 ? <p className="empty">No roster read yet: the next Yahoo import lists your players here.</p> : (
              <div className="formgrid">
                {protectable.map((p) => (
                  <label key={p.id} className="row" style={{ gap: 8 }}>
                    <input type="checkbox" name="protect" value={p.id} defaultChecked={protectedIds.has(p.id)} style={{ width: 20, height: 20 }} />
                    {p.name}{p.position ? <span className="muted"> {p.position}</span> : null}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <fieldset className="row" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend><b>No pickup suggestions at</b></legend>
            {PICKUP_POSITIONS.map((pos) => (
              <label key={pos} className="row" style={{ gap: 6 }}>
                <input type="checkbox" name="hide" value={pos} defaultChecked={(stored.hiddenPickupPositions ?? []).includes(pos)} style={{ width: 20, height: 20 }} /> {pos}
              </label>
            ))}
          </fieldset>
          <div className="formgrid">
            <label className="field">Valuable margin (pts; blank = 10)<input name="valuable-margin" type="number" min={0} max={100} step="0.5" defaultValue={stored.valuableMargin ?? ""} /></label>
            <label className="field">Stash margin (pts; blank = 8)<input name="stash-margin" type="number" min={0} max={100} step="0.5" defaultValue={stored.stashMargin ?? ""} /></label>
          </div>
          {(["declined", "pending"] as const).map((list) => {
            const notes = (list === "declined" ? stored.declinedTrades : stored.pendingTrades) ?? [];
            return (
              <fieldset key={list} className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend><b>{list === "declined" ? "Declined trades" : "Pending trades"}</b> ({notes.length}): never proposed again{list === "declined" ? ", an offer like it is rejected" : ""}</legend>
                {notes.length === 0 ? <p className="empty">None.</p> : (
                  <ul className="plain">
                    {notes.map((n, i) => (
                      <li key={`${list}-${i}`} className="row" style={{ justifyContent: "space-between" }}>
                        <span style={{ overflowWrap: "anywhere" }}>{tradeLine(n)}</span>
                        <label className="row muted" style={{ gap: 6 }}><input type="checkbox" name={`remove-${list}`} value={i} style={{ width: 20, height: 20 }} /> remove</label>
                      </li>
                    ))}
                  </ul>
                )}
              </fieldset>
            );
          })}
          <fieldset className="formgrid" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend><b>Add a trade note</b></legend>
            <label className="field">List
              <select name="new-list" defaultValue="declined"><option value="declined">declined</option><option value="pending">pending</option></select>
            </label>
            <label className="field">Their team number<input name="new-team" type="number" min={1} max={40} /></label>
            <label className="field">I give (names, comma separated)<input name="new-give" maxLength={300} /></label>
            <label className="field">I get (names, comma separated)<input name="new-get" maxLength={300} /></label>
            <label className="field">Note<input name="new-note" maxLength={200} /></label>
          </fieldset>
          <div className="row"><button type="submit" className="btn go">Save preferences</button></div>
          {stored.injuryOverrides?.length ? <p className="notes">Injury timelines (from leagues.json): {stored.injuryOverrides.map((o) => `${o.name} out through week ${o.outThrough}`).join("; ")}</p> : null}
        </form>
      ) : null}
    </>
  );
}
