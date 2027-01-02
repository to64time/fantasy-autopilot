import { eq } from "drizzle-orm";
import { Why } from "@/components/Why";
import { type LeagueSettings, leagues } from "@fa/db";
import type { LeagueIdea } from "@fa/planner/nba-league";
import { lotteryIdeaLine } from "@fa/planner/nba-finish-odds";
import { teamShortName } from "@fa/planner/nba-trade-offers";
import { whenText } from "@fa/planner/nba-calendar";
import { Flash } from "@/components/Flash";
import { FreeAgents } from "@/components/FreeAgents";
import { LeagueTalk } from "@/components/LeagueTalk";
import { type LeagueTalk as LeagueTalkSnapshot, saysText } from "@/lib/league-talk";
import { type HawksFreeAgentsSnapshot, likedFreeAgents, signingDrafts } from "@/lib/free-agents";
import { latestSnapshot, latestSnapshotFields, leagueOr404 } from "@/lib/data";
import { db } from "@/lib/db";
import { signed, when } from "@/lib/format";
import { type HawksLeagueSnapshot, IDEA_TIMELINES, LEAGUE_SHAPES, type LeagueFilters, deadlinesFrom, hawksTradeRows, leagueFilterQuery, openLeagueIdeas, parseLeagueFilters, picksCheckLine, talkIdeas } from "@/lib/hawks-league";
import { actUrl } from "@/lib/act";
import { type HawksOffseasonSnapshot, nextSummerLine, nextSummerPlan } from "@/lib/offseason";
import { pacificDay } from "@fa/core";

export const dynamic = "force-dynamic";

const TIMELINE_LABEL: Record<string, string> = { contender: "Contender", middle: "Middle", rebuilder: "Rebuilder" };

/**
 * The Hawks' League tab (Kyle, Oct 27 2026; League Intelligence, the Trade Desk and Operations in
 * docs/HAWKS-FRONT-OFFICE.md): the deadlines, tonight's trade ideas with a thumbs-up that drafts the WordPress post and
 * a thumbs-down, the drafted posts waiting for Kyle, and the map of all 30 teams. From the nightly snapshot only.
 */
export default async function League({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  const q = await searchParams;
  if (l.sport !== "nba") return <p className="empty">The league map is built for the Hawks.</p>;
  const snap = await latestSnapshot<HawksLeagueSnapshot>(l.id, "hawks-league");
  if (!snap) {
    return (
      <>
        <Flash sp={q as { flash?: string; tone?: string }} />
        <p className="empty">No league map yet: it is read every night after the salary read (10:40 PM Pacific), all 30 teams from Fantrax in one Browserless session.</p>
      </>
    );
  }
  const s = snap.payload;
  const f = parseLeagueFilters(q);
  // The page's other reads are independent of each other: together (they ran one after another; audit, Dec 1 2026).
  const [[row], rows, signings, fa, talk, offseasonRead] = await Promise.all([
    db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, l.id)),
    hawksTradeRows(db(), l.id),
    signingDrafts(db(), l.id),
    latestSnapshot<HawksFreeAgentsSnapshot>(l.id, "hawks-free-agents"),
    latestSnapshot<LeagueTalkSnapshot>(l.id, "hawks-league-talk"),
    latestSnapshotFields<HawksOffseasonSnapshot, "scenarios" | "season">(l.id, "hawks-offseason", ["scenarios", "season"]),
  ]);
  const settings = (row?.settings ?? {}) as LeagueSettings;
  const names = new Map<string, string>();
  for (const v of Object.values(s.values)) for (const p of v.players) names.set(p.id, p.name);
  const ideas = openLeagueIdeas(s.ideas, rows, settings.declinedTrades, f, (id) => names.get(id));
  const hidden = openLeagueIdeas(s.ideas, rows, settings.declinedTrades, {}, (id) => names.get(id)).length;
  const deadlines = deadlinesFrom(s.calendar, pacificDay(new Date()));
  const drafts = [...rows.filter((r) => r.status === "alerted" && (r.explanation as { draft?: string } | null)?.draft), ...signings];
  const base = `/l/${l.id}/league`;
  const myTeam = s.map.find((t) => t.teamId === s.myTeamId);
  const liked = fa ? await likedFreeAgents(db(), l.id) : new Set<string>();
  const sell = new Set(s.sell ?? []);
  const offseason = nextSummerPlan(offseasonRead?.payload);
  const talkTeams = new Map((talk?.payload.teams ?? []).map((t) => [t.teamId, t]));
  const likedIdeas = new Set(rows.map((r) => { const p = r.payload as { teamId?: string; give?: string[]; get?: string[] }; return `${p.teamId}|${[...(p.give ?? [])].sort().join(",")}|${[...(p.get ?? [])].sort().join(",")}`; }));
  const mine = [...(s.values[s.myTeamId]?.players ?? [])].sort((a, b) => Number(sell.has(b.id)) - Number(sell.has(a.id)) || a.name.localeCompare(b.name));
  return (
    <>
      <Flash sp={q as { flash?: string; tone?: string }} />
      <p className="notes">Read {when(snap.fetchedAt)} Pacific ({s.model}{s.dynastyModel ? ` + ${s.dynastyModel}` : ""}). {s.failures.length ? `Not read tonight: ${s.failures.map((x) => x.name).join(", ")}.` : "All 30 rosters read."} Nothing here is sent anywhere.</p>

      <p><a href={`${base}/gms`}><b>Scouting reports on the other 29 GMs</b></a> <span className="muted">what each buys, turns down and needs, and the line to lead a pitch with.</span></p>

      <section className="card stack-sm" aria-labelledby="deadlines">
        <h2 id="deadlines" className="eyebrow">Deadlines (Operations)</h2>
        {deadlines.length ? (
          <div className="tiles two">
            {[...deadlines].sort((a, b) => a.date.localeCompare(b.date)).map((d) => (
              <div key={d.id} className={`tile ${d.daysLeft <= 14 ? "alert" : ""}`}>
                <div className={`num-l ${d.daysLeft <= 14 ? "bad" : ""}`}>{d.daysLeft === 0 ? "TODAY" : `${d.daysLeft} DAY${d.daysLeft === 1 ? "" : "S"}`}</div>
                <div style={{ fontSize: 13, marginTop: 4 }}><b>{whenText(d)}</b>: {d.title}</div>
                <div className="lbl" style={{ marginTop: 4 }}>{d.owner ?? "Operations"} · {d.source.locator}</div>
              </div>
            ))}
          </div>
        ) : <p className="empty">No dated deadline left this season.</p>}
        {s.calendar.undated.length ? <p className="notes">Announced later on Slack: {s.calendar.undated.map((u) => u.title).join("; ")}.</p> : null}
      </section>

      <section className="card stack-sm" aria-labelledby="ideas">
        <h2 id="ideas" className="eyebrow">Trade ideas (Trade Desk)</h2>
        <form method="get" action={base} className="row" style={{ alignItems: "flex-end" }}>
          <label className="field">Team
            <select name="fteam" defaultValue={f.team ?? ""}>
              <option value="">Any</option>
              {[...s.map].filter((t) => t.teamId !== s.myTeamId).sort((a, b) => a.name.localeCompare(b.name)).map((t) => <option key={t.teamId} value={t.teamId}>{t.name}</option>)}
            </select>
          </label>
          <label className="field">Their timeline
            <select name="ftimeline" defaultValue={f.timeline ?? ""}>
              <option value="">Any</option>
              {IDEA_TIMELINES.map((t) => <option key={t} value={t}>{TIMELINE_LABEL[t]}</option>)}
            </select>
          </label>
          <label className="field">Shape
            <select name="fshape" defaultValue={f.shape ?? ""}>
              <option value="">Any</option>
              {LEAGUE_SHAPES.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
          </label>
          <label className="field">Gives
            <select name="fgive" defaultValue={f.give ?? ""}>
              <option value="">Anyone</option>
              <option value="sell">A player to sell (contracts board)</option>
              {mine.map((p) => <option key={p.id} value={p.id}>{p.name}{sell.has(p.id) ? " (to sell)" : ""}</option>)}
            </select>
          </label>
          <button className="btn" type="submit">Filter</button>
          {leagueFilterQuery(f) ? <a className="btn" href={base}>Clear</a> : null}
        </form>
        {ideas.length === 0 ? (
          <p className="empty">{s.ideas.length === 0 ? "None clear the bar tonight (+0.5 lineup points a game for you across five seasons, nothing lost for them across their window)." : "No idea matches these filters."}</p>
        ) : (
          <ul className="prows">
            {ideas.map((i) => (
              <li key={`${i.teamId}|${i.give.join(",")}|${i.get.join(",")}`} className="idea-card">
                <div className="top"><span>{i.teamName.toUpperCase()} · {(TIMELINE_LABEL[i.timeline] ?? i.timeline).toUpperCase()} · {i.shape}</span><span className="good">{signed(i.mePerGame, 2)} A GAME</span></div>
                <div className="cols">
                  <div>
                    <div className="side">YOU GIVE</div>
                    {i.giveNames.map((n) => <div key={n} style={{ fontWeight: 600 }}>{n}</div>)}
                    {i.sells?.length ? <span className="tag bad">sells {i.sells.map((id) => names.get(id) ?? id).join(" + ")} (the contracts board says sell)</span> : null}
                  </div>
                  <div>
                    <div className="side">YOU GET</div>
                    {i.getNames.map((n) => <div key={n} className="good" style={{ fontWeight: 600 }}>{n}</div>)}
                    {i.talk?.shopping.length ? <span className="tag good">they are shopping {i.talk.shopping.join(" + ")} (their Slack post)</span> : i.talk?.needs.length ? <span className="tag">they want {i.talk.needs.join(", ")} (their Slack post)</span> : null}
                  </div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <span className="chip">them {signed(i.themPerGame, 2)} a game</span>
                  {i.mePerGameToday !== undefined ? <Why note="By today's weights: each season × 0.9 of the one before."><span className="chip">you today {signed(i.mePerGameToday, 2)}</span></Why> : null}
                  <Why note={i.salary.note}><span className={`chip ${i.salary.verdict === "legal" ? "good" : i.salary.verdict === "illegal" ? "warn" : ""}`}>salaries {i.salary.verdict}</span></Why>
                  {i.salaryPerGame !== undefined && i.mePerGameNet !== undefined ? (
                    <Why note={`Salary weighed at the league's going rate, each season by your trade weights (${i.salaryBySeason?.map((d) => `${d >= 0 ? "+" : "−"}$${(Math.abs(d) / 1e6).toFixed(1)}M`).join(" / ") ?? ""})${i.salaryUnknown?.length ? `; not known: ${i.salaryUnknown.join(", ")}` : ""}`}>
                      <span className={`chip ${i.mePerGameNet >= 0 ? "good" : "warn"}`}>after salary {signed(i.mePerGameNet, 2)}</span>
                    </Why>
                  ) : null}
                </div>
                {nextSummerLine(offseason, i.salaryBySeason) ? <p className="note-line muted" style={{ margin: 0 }}>{nextSummerLine(offseason, i.salaryBySeason)}</p> : null}
                {i.lottery ? <p className="note-line muted" style={{ margin: 0 }}>Lottery: {lotteryIdeaLine(i.lottery, teamShortName(i.teamName, s.map))}</p> : null}
                <IdeaButtons idea={i} date={s.date} league={l.id} filters={f} />
              </li>
            ))}
          </ul>
        )}
        <ul className="notes">
          <li>Each idea gains you at least 0.5 lineup points a game across your five seasons (weighted 0.5 / 0.7 / 0.9 / 1.0 / 1.0 from this season, your Oct 31 choice; &quot;today&quot; under it is the old × 0.9 each), and costs the other team nothing across theirs: contenders judged on a win-now window (× 0.5), the middle × 0.8, rebuilders × 0.9 with this season at half (your Nov 5 choice: a rebuilding team does not pay for this season&apos;s points), except that what their rising young players (25 or under, worth their pace in 2029-30) add counts at the league&apos;s × 0.9, since a contender can flip them (since Nov 5 2026, as the Brainstorm and the Trades page count it, so all three show the same figure for them). Up to 2-for-2, the best three per team with different players to get. &quot;Grade&quot; opens it on the Trades page with every season and the contracts.</li>
          <li>{s.sell?.length ? `Ideas selling a player the contracts board marks to sell (${s.sell.map((id) => names.get(id) ?? id).join(", ")}) come first; each team keeps its best one beyond the three (the Cap tab has the board).` : s.contractsNote ? `No sell list tonight: ${s.contractsNote}.` : "The contracts board's sell list leads these ideas once FODS's salaries are read."}</li>
          <li>👍 drafts the WordPress post with the reasoning and puts &quot;post it&quot; on your to-do (Done / Skip); you post it and make the trade on Fantrax yourself. 👎 hides it for good.{s.ideas.length > hidden ? ` ${s.ideas.length - hidden} of tonight's ideas are hidden: liked or declined.` : ""}</li>
          <li>Lottery: the season played out with and without each idea on tonight&apos;s finish odds (2,000 seasons each way, the same draws; the Odds tab), your wins and chances, theirs, and any 2027 first that changes hands. A fact beside the grade, not in it. The 3 worst records get 2 balls, not 3, so losing more does not always help your pick.</li>
          <li>Slack: {s.talkNote ?? "not read for this map"}. An idea with a team that is shopping a player you would get comes first.</li>
          <li>Salaries: {s.salaries.mine && s.salaries.rosters ? `${s.salaries.mine}; ${s.salaries.rosters}. An illegal trade is never listed.` : "not checked yet: FODS has not been read (FODS_COOKIE on Trigger.dev, docs/SETUP.md §10). Check any idea on the Trades page before you post it."}</li>
        </ul>
      </section>

      {fa ? <FreeAgents snap={fa.payload} at={fa.fetchedAt} league={l.id} liked={liked} /> : <p className="empty" id="free-agents">No free-agent lists yet: they come with the nightly league map{s.freeAgentsNote ? ` (last night: ${s.freeAgentsNote})` : ""}.</p>}

      {talk ? <LeagueTalk talk={talk.payload} at={talk.fetchedAt} league={l.id} myTeamId={s.myTeamId} team={f.team} openIdeas={talkIdeas(s.ideas, rows, settings.declinedTrades, f.team, (id) => names.get(id))} liked={likedIdeas} /> : <p className="empty" id="talk">League talk: Slack is not read yet. It needs your Slack user token on Trigger.dev (SLACK_USER_TOKEN, docs/SETUP.md §11); then every channel and your DMs with the other owners are read every hour.</p>}

      {drafts.length ? (
        <section className="card stack-sm" aria-labelledby="drafts">
          <h2 id="drafts" className="eyebrow">Drafted posts (Operations)</h2>
          {drafts.map((d) => (
            <details key={d.id}>
              <summary>{(d.explanation as { summary?: string }).summary} <span className="muted">· {when(d.createdAt)}</span> · <a href={`/l/${l.id}/activity/${d.id}`}>history</a></summary>
              <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit" }}>{(d.explanation as { draft: string }).draft}</pre>
              {(d.explanation as { slackDraft?: string }).slackDraft ? <><div className="eyebrow">Slack message (you send it)</div><pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit" }}>{(d.explanation as { slackDraft: string }).slackDraft}</pre></> : null}
            </details>
          ))}
        </section>
      ) : null}

      <section className="card stack-sm" aria-labelledby="map">
        <h2 id="map" className="eyebrow">League map (League Intelligence)</h2>
        {myTeam ? <p className="ink2">The Hawks: {TIMELINE_LABEL[myTeam.timeline]}, {ordinal(myTeam.nowRank)} this season by lineup value, {ordinal(myTeam.laterRank)} over the next four{myTeam.needs.length ? `; thin at ${myTeam.needs.join(", ")}` : ""}.</p> : null}
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Team</th><th scope="col">Record</th><th scope="col">Timeline</th><th scope="col" className="r">Now</th><th scope="col" className="r">Later</th><th scope="col" className="r">Age (top 8)</th><th scope="col">Roster</th><th scope="col">Needs</th><th scope="col">Picks</th><th scope="col">Says (Slack)</th><th scope="col">Best asset</th></tr></thead>
            <tbody>{[...s.map].sort((a, b) => a.nowRank - b.nowRank).map((t) => (
              <tr key={t.teamId} className={t.teamId === s.myTeamId ? "me" : undefined}>
                <td>{t.teamId === s.myTeamId ? t.name : <a href={`/l/${l.id}/trades?team=${t.teamId}`}>{t.name}</a>}</td>
                <td className="nw">{t.standing ? `${t.standing.wins}-${t.standing.losses}${t.standing.ties ? `-${t.standing.ties}` : ""}` : "–"}</td>
                <td>{TIMELINE_LABEL[t.timeline]}</td>
                <td className="r">{t.nowRank}</td>
                <td className="r">{t.laterRank}</td>
                <td className="r">{t.ageTop8 !== undefined ? t.ageTop8.toFixed(1) : "–"}</td>
                <td className="nw">{t.roster.main} + {t.roster.ir} IR + {t.roster.minors} G</td>
                <td>{t.needs.join(", ") || "–"}</td>
                <td className="nw" style={{ fontSize: 13 }}>{t.picks ? <Why note={t.picks.byYear.map((y) => `${y.year}: ${[...y.firsts.map((f) => `1st ${f}`), ...y.seconds.map((f) => `2nd ${f}`)].join(", ") || "none"}`).join("; ")}><span>{t.picks.firsts} × 1st, {t.picks.seconds} × 2nd <span className="muted">#{t.picks.valueRank}</span>{t.picks.stepienGaps.length ? <span className="bad"> · Stepien {t.picks.stepienGaps.map((g) => g.join("/")).join(", ")}</span> : null}</span></Why> : "–"}</td>
                <td style={{ fontSize: 13 }}>{saysText(talkTeams.get(t.teamId)) || "–"}</td>
                <td>{t.top[0] ? `${t.top[0].name}${t.top[0].kind === "pick" ? " (pick)" : t.top[0].age !== undefined ? ` (${t.top[0].age})` : ""}` : "–"}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <ul className="notes">
          <li>Now / Later: the rank of each team&apos;s lineup-weighted value this season (rest of season) and over the next four (weighted 0.7 / 0.9 / 1.0 / 1.0, the same season weights as your trade grades; the aging and draft-slot curves, docs/NBA-DYNASTY.md). Timeline: the top 10 now are contenders, the bottom 10 rebuilders (a rule of thumb, not fitted).</li>
          <li>Needs: the slots (2 G, 2 F, C) where a team&apos;s best players this season rank in the league&apos;s bottom 8. Payroll and aprons come with FODS&apos;s Rosters page. Says: what the owner posted on the league&apos;s Slack in the last 30 days (League talk below).</li>
          <li>Picks: every pick the team owns seven drafts out, as Fantrax lists them (the same list as FODS&apos;s My Team for the Hawks, Oct 20-21); #n ranks the league by the picks&apos; window value by round (the round&apos;s outcome spread since Nov 5 2026, nba-dynasty-v1.2; the original team&apos;s timeline is a note on the Trades page, never a change to the value). Hover for each draft&apos;s origins. &quot;Stepien&quot; marks two consecutive drafts with no 1st. A pick appears as the best asset when it beats every player on the roster.{s.picksCheck ? ` ${picksCheckLine(s.picksCheck).text}` : ""}</li>
          {s.standingsError ? <li className="warn">Standings not read: {s.standingsError}</li> : null}
        </ul>
      </section>
    </>
  );
}

const ordinal = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;

function IdeaButtons({ idea, date, league, filters }: { idea: LeagueIdea; date: string; league: string; filters: LeagueFilters }) {
  const fields = (
    <>
      <input type="hidden" name="league" value={league} />
      <input type="hidden" name="date" value={date} />
      <input type="hidden" name="teamId" value={idea.teamId} />
      <input type="hidden" name="give" value={idea.give.join(",")} />
      <input type="hidden" name="get" value={idea.get.join(",")} />
      {filters.team ? <input type="hidden" name="fteam" value={filters.team} /> : null}
      {filters.timeline ? <input type="hidden" name="ftimeline" value={filters.timeline} /> : null}
      {filters.shape ? <input type="hidden" name="fshape" value={filters.shape} /> : null}
      {filters.give ? <input type="hidden" name="fgive" value={filters.give} /> : null}
    </>
  );
  const grade = `/l/${league}/trades?team=${idea.teamId}&give=${idea.give.join(",")}&get=${idea.get.join(",")}`;
  return (
    <div className="row" style={{ gap: 6, flexWrap: "nowrap", alignItems: "center" }}>
      {/* A full-size button with room before the thumbs (audit U-09): a near miss on the bare word declined the idea. */}
      <a className="btn" href={grade} style={{ marginRight: 10 }}>Grade</a>
      <form action={actUrl("likeLeagueTradeIdea")} method="post">{fields}<button className="btn go" type="submit" title="Draft the WordPress post (it goes on your to-do)" aria-label={`Like: draft the post for ${idea.giveNames.join(" + ")} for ${idea.getNames.join(" + ")}`}>👍</button></form>
      <form action={actUrl("dislikeLeagueTradeIdea")} method="post">{fields}<button className="btn" type="submit" title="Never suggest it again" aria-label={`Decline: ${idea.giveNames.join(" + ")} for ${idea.getNames.join(" + ")}`}>👎</button></form>
    </div>
  );
}
