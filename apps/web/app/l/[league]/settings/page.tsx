import { eq } from "drizzle-orm";
import { DEFAULT_RING, type LeagueSettings, PICKUP_POSITIONS, SCAN_KINDS, type Scan, type TradeNote, WEEKDAYS, activePauses, leagues, listScans, noticeGroups, settingsInForce } from "@fa/db";
import { SCAN_DEFAULT_PARAMS, SCAN_LABELS, describeParams, describeSchedule, nextSlot } from "@fa/planner/scans";
import { leagueOr404, myRoster } from "@/lib/data";
import { db } from "@/lib/db";
import { SITE_TZ, actionLabel, actorLabel, when } from "@/lib/format";
import { ladderTypes, levelOptions, pauseTypes } from "@/lib/ladder-form";
import { tradeNoteKey } from "@/lib/preferences-form";
import { actUrl } from "@/lib/act";
import { GROUP_HELP, groupLabel } from "@/lib/inbox";

export const dynamic = "force-dynamic";

const LEVELS: Record<string, string> = { off: "off", observe: "observe (record only)", recommend: "recommend (you approve each)", approve: "approve", auto: "automatic" };
const SAVED: Record<string, string> = {
  "1": "Saved. The jobs use it from their next run.",
  ladder: "Levels saved. The next plan run and executor pass use them.",
  paused: "Paused. Nothing it covers is alerted or made until you unpause it.",
  unpaused: "Unpaused.",
  prefs: "Preferences saved. The next plan run uses them.",
  notify: "Notifications saved. Every push from now on follows them.",
  scan: "Scan added. It runs at its next time (within 15 minutes of it).",
  "scan-on": "Scan on.",
  "scan-off": "Scan off: it does not run until you turn it on.",
  "scan-deleted": "Scan deleted, with its lines on the to-do.",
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
  // Read together (audit P-08): five reads in a row were five round trips.
  // The scans table arrives with migration 0008 (Set up database); a page read before that shows the note instead.
  const [[row], paused, scans, roster] = await Promise.all([
    db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, l.id)),
    activePauses(db(), l.id),
    l.sport === "nfl" ? listScans(db(), l.id).catch((): Scan[] | undefined => undefined) : Promise.resolve<Scan[] | undefined>(undefined),
    l.sport === "nfl" ? myRoster(l.id, l.registry?.myTeam) : Promise.resolve([]),
  ]);
  const stored = (row?.settings ?? {}) as LeagueSettings;
  // The levels in force: the after-first-save block applies once a lineup the executor saved reads confirmed.
  const { settings: s, firstSave } = await settingsInForce(db(), l.id, stored);
  const after = Object.entries(stored.automationAfterFirstSave ?? {});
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
        <form action={actUrl("saveLeagueSettings")} method="post" className="stack">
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
        <form action={actUrl("saveLadder")} method="post" className="stack-sm">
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

      <section className="card stack-sm" aria-labelledby="notify">
        <h2 id="notify" className="eyebrow">Notifications</h2>
        <form action={actUrl("saveNotifications")} method="post" className="stack-sm">
          <input type="hidden" name="league" value={l.id} />
          <ul className="plain">
            {GROUP_HELP.map(({ group, help }) => {
              const ring = noticeGroups(stored)[group];
              return (
                <li key={group} className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                  <label htmlFor={`notify-${group}`} className="stack-sm" style={{ gap: 0, flex: 1, minWidth: 180 }}>
                    <span>{groupLabel(group)}</span>
                    <small className="muted">{help}</small>
                  </label>
                  <select id={`notify-${group}`} name={`notify-${group}`} defaultValue={ring}>
                    <option value="ring">Rings{DEFAULT_RING[group] === "ring" ? " (default)" : ""}</option>
                    <option value="inbox">Inbox only{DEFAULT_RING[group] === "inbox" ? " (default)" : ""}</option>
                  </select>
                </li>
              );
            })}
          </ul>
          <div className="row"><button type="submit" className="btn go">Save notifications</button></div>
        </form>
        <p className="notes">
          Everything lands in the <a href={`/inbox/${l.id}`}>inbox</a>. A group that rings goes to Slack and ntfy; inbox only sends nothing. Quiet hours 11 PM to 7 AM Pacific: a ringing alert made then waits for 7 AM, except one due before then (a decision, or a lineup about to lock). The test push always rings.
        </p>
      </section>

      <section className="card stack-sm" aria-labelledby="pauses">
        <h2 id="pauses" className="eyebrow">Pause</h2>
        {paused.length === 0 ? <p className="empty">Nothing is paused.</p> : (
          <ul className="plain">
            {paused.map((p) => (
              <li key={p.id} className="row" style={{ justifyContent: "space-between" }}>
                <span><b>{p.leagueId === null ? "Every league" : p.actionType ? actionLabel(p.actionType) : "Everything in this league"}</b> · {p.reason} · {actorLabel(p.createdBy)}, {when(p.createdAt)}</span>
                <form action={actUrl("unpauseMoves")} method="post">
                  <input type="hidden" name="league" value={l.id} />
                  <input type="hidden" name="pause" value={p.id} />
                  <button type="submit" className="btn">Unpause</button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <form action={actUrl("pauseMoves")} method="post" className="formgrid">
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
        <p className="notes">A paused move is neither alerted nor made. Pausing lineups also stops the plan runs for this league{l.sport === "nfl" ? ", and with them the pickup alerts" : ""}.{l.sport === "nfl" ? " Everything in this league is the offseason switch: nothing is booked for it, no Yahoo page is read, its scans do not run, the Tuesday grade sends nothing and the Sunday report leaves it out until you Unpause. An Unpause during the day books that day's runs within 15 minutes." : ""}</p>
      </section>

      {l.sport === "nfl" ? <ScansSection leagueId={l.id} scans={scans} /> : null}

      {l.sport === "nfl" ? (
        <form action={actUrl("savePreferences")} method="post" className="card stack-sm" aria-labelledby="prefs">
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
                        <label className="row muted" style={{ gap: 6 }}><input type="checkbox" name={`remove-${list}`} value={tradeNoteKey(n)} style={{ width: 20, height: 20 }} /> remove</label>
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

const small = { width: 20, height: 20, minHeight: 0 } as const;

/** The NFL custom scans (Kyle, Oct 29 2026): each with its times, threshold, next and last run; add one below. */
function ScansSection({ leagueId, scans }: { leagueId: string; scans: Scan[] | undefined }) {
  const now = new Date();
  return (
    <section className="card stack-sm" aria-labelledby="scans">
      <h2 id="scans" className="eyebrow">Scans</h2>
      <p className="ink2">Your own &quot;tell me when&quot; checks. Each run plans from your latest roster read and fresh injury and projection feeds (no Yahoo visit); what it finds comes as a push and a line on the to-do until you clear it. Times are Pacific; a scan runs within 15 minutes of its time.</p>
      {scans === undefined ? (
        <p className="empty">Scans need the database update in this release: run GitHub → Actions → <b>Set up database</b> once.</p>
      ) : scans.length === 0 ? (
        <p className="empty">No scans yet.</p>
      ) : (
        <ul className="plain">
          {scans.map((s) => {
            const next = s.enabled ? nextSlot(s.schedule, now, SITE_TZ) : undefined;
            return (
              <li key={s.id} className="stack-sm">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <span><b>{SCAN_LABELS[s.kind]}</b>{s.enabled ? "" : <span className="tag">off</span>} · {describeSchedule(s.schedule)} · {describeParams(s.kind, s.params)}</span>
                  <form action={actUrl("changeScan")} method="post" className="row" style={{ gap: 8 }}>
                    <input type="hidden" name="league" value={leagueId} />
                    <input type="hidden" name="scan" value={s.id} />
                    <button type="submit" name="what" value={s.enabled ? "off" : "on"} className="btn">{s.enabled ? "Turn off" : "Turn on"}</button>
                    <button type="submit" name="what" value="delete" className="btn">Delete</button>
                  </form>
                </div>
                <small className="muted">{next ? `Next ${when(next, now)}` : s.enabled ? "No time in the next week" : "Off"} · last run {s.lastRunAt ? `${when(s.lastRunAt, now)}: ${s.lastNote ?? ""}` : "never"}</small>
              </li>
            );
          })}
        </ul>
      )}
      {scans !== undefined ? (
        <form action={actUrl("addScan")} method="post" className="stack-sm">
          <input type="hidden" name="league" value={leagueId} />
          <h3 className="eyebrow">Add a scan</h3>
          <div className="formgrid">
            <label className="field">What it checks
              <select name="scan-kind" defaultValue="starter-trouble">{SCAN_KINDS.map((k) => <option key={k} value={k}>{SCAN_LABELS[k]}</option>)}</select>
            </label>
            <label className="field">Times (Pacific, comma separated)<input name="scan-times" defaultValue="09:00" placeholder="09:00, 15:30" maxLength={60} /></label>
          </div>
          <fieldset className="row" style={{ border: 0, padding: 0, margin: 0, flexWrap: "wrap" }}>
            <legend><b>Days</b></legend>
            {WEEKDAYS.map((d) => <label key={d} className="row" style={{ gap: 6 }}><input type="checkbox" name="scan-day" value={d} defaultChecked={d === "Sun"} style={small} /> {d}</label>)}
          </fieldset>
          <fieldset className="formgrid" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend><b>Or every few hours</b></legend>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" name="scan-when" value="every" style={small} /> Every N hours instead of the times</label>
            <label className="field">Every (hours)<input name="scan-every" type="number" min={1} max={24} defaultValue={3} /></label>
            <label className="field">From<input name="scan-from" type="time" defaultValue="08:00" step={60} /></label>
            <label className="field">To<input name="scan-to" type="time" defaultValue="22:00" step={60} /></label>
          </fieldset>
          <fieldset className="formgrid" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend><b>Threshold</b> (only the one for its kind is used)</legend>
            <label className="field">Waiver gem: points a week better<input name="scan-margin" type="number" min={0} max={30} step="0.5" defaultValue={SCAN_DEFAULT_PARAMS["waiver-gem"].margin} /></label>
            <label className="field">Trade watch: ideas worth (pts a week)<input name="scan-mingain" type="number" min={0} max={30} step="0.5" defaultValue={SCAN_DEFAULT_PARAMS["trade-watch"].minGain} /></label>
            <label className="field">Matchup: win chance under (%)<input name="scan-below" type="number" min={1} max={99} step={1} defaultValue={Math.round(100 * (SCAN_DEFAULT_PARAMS["matchup-check"].below ?? 0.4))} /></label>
            <label className="row" style={{ gap: 6, alignSelf: "end", minHeight: 44 }}><input type="checkbox" name="scan-preview" style={small} /> Matchup: a preview each run</label>
          </fieldset>
          <div className="row"><button type="submit" className="btn go">Add scan</button></div>
          <p className="notes">Starter in trouble: a starter in your saved lineup is Out, Doubtful, on bye or not playing, before his game. Waiver gem: the best free agent at a position beats your weakest player there (kicker and defense: this week). Trade watch: every offer waiting on Yahoo, and Tuesday&apos;s trade ideas worth the gain. Matchup check: the win chance under your line (once a week), and/or a preview.</p>
        </form>
      ) : null}
    </section>
  );
}
