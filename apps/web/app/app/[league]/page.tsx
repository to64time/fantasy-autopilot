import { and, desc, eq } from "drizzle-orm";
import type { FodsCapPage } from "@fa/connector-fods";
import type { TradeIdea } from "@fa/decisions";
import { type LeagueSettings, type RegisteredLeague, actions, leagues } from "@fa/db";
import { whenText } from "@fa/planner/nba-calendar";
import type { LeagueTalk } from "@fa/planner/nba-league-talk";
import { money, requireRuleset } from "@fa/rules";
import { type HawksContractsSnapshot, boardSummary } from "@/lib/contracts";
import { latestSnapshot, leagueOr404, teamName, todo } from "@/lib/data";
import { db } from "@/lib/db";
import { pct, periodLabel, pts, signed, when } from "@/lib/format";
import { latestHawksPlan } from "@/lib/hawks";
import { type HawksLeagueSnapshot, deadlinesFrom, hawksTradeRows, openLeagueIdeas } from "@/lib/hawks-league";
import { KIND_LABEL } from "@/lib/league-talk";
import { type NflPlan, opponentOf, playoffTable, recordText, sortLineup } from "@/lib/nfl";
import { siteClock, siteDay, siteStamp } from "@/lib/site-time";
import { headline } from "@/lib/todo";
import { type HawksPlanRow, type InjuryRow, NFL_STATUS, capSummary, dayFlag, daysTo, myInjuries, nflInjuries, plainSlack, standingsAround, talkForMe, teamLabel, wl, lineupState, shortDate, PLAN_STALE_MS } from "@/lib/today";
import { sameTrade, tradeNoteFor, tradeRows } from "@/lib/trade-center";

export const dynamic = "force-dynamic";

/**
 * A team's page in the app (Kyle, Nov 21 2026; docs/NOTIFICATIONS-APP.md → Step 4): what waits on him, then "front
 * office on top", the lineup and matchup, injuries and league news, standings and the season. Read-only: every button
 * stays on the league's own pages, linked from each section.
 */
export default async function TeamToday({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  const items = await todo(l.id);
  return (
    <>
      {items.needsYou.length ? (
        <a className="card needs" href={`/inbox/${l.id}`}>
          <span className="tag bad">{headline(items.needsYou.length)}</span>
          <span className="ink2">{items.needsYou.slice(0, 2).map((i) => i.title).join(" · ")}{items.needsYou.length > 2 ? " …" : ""}</span>
        </a>
      ) : null}
      {l.sport === "nba" ? <HawksTeam l={l} /> : <NflTeam l={l} />}
    </>
  );
}

function More({ links }: { links: Array<[string, string]> }) {
  return (
    <div className="more">
      {links.map(([href, label]) => <a key={href} href={href}>{label} →</a>)}
    </div>
  );
}

const today = () => siteDay(new Date());

// ---------------------------------------------------------------- the Hawks

async function HawksTeam({ l }: { l: RegisteredLeague }) {
  const now = new Date();
  const base = `/l/${l.id}`;
  const [hawks, capSnap, board, leagueSnap, injuries, talk] = await Promise.all([
    latestHawksPlan(l.id),
    latestSnapshot<{ page: FodsCapPage; ruleset: unknown }>(l.id, "fods-my-team"),
    latestSnapshot<HawksContractsSnapshot>(l.id, "hawks-contracts"),
    latestSnapshot<HawksLeagueSnapshot>(l.id, "hawks-league"),
    latestSnapshot<{ rows: InjuryRow[] }>(l.id, "nba-injuries-live"),
    latestSnapshot<LeagueTalk>(l.id, "hawks-league-talk"),
  ]);
  const plan = hawks?.plan;
  const starters = (plan?.starters ?? []) as HawksPlanRow[];
  const bench = (plan?.bench ?? []) as HawksPlanRow[];
  const s = leagueSnap?.payload;
  const myTeamId = plan?.teamId ?? s?.myTeamId ?? l.platformTeamId ?? undefined;

  // Front office: the cap, the contracts board, the deadlines, the night's open trade ideas.
  const cap = capSnap ? capSummary({ page: capSnap.payload.page, cap: requireRuleset(capSnap.payload.ruleset).cap, fetchedAt: capSnap.fetchedAt, now }) : undefined;
  const deadlines = deadlinesFrom(s?.calendar, today()).slice(0, 3);
  let ideas: NonNullable<typeof s>["ideas"] = [];
  if (s) {
    const [row] = await db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, l.id));
    const settings = (row?.settings ?? {}) as LeagueSettings;
    const names = new Map<string, string>();
    for (const v of Object.values(s.values)) for (const p of v.players) names.set(p.id, p.name);
    ideas = openLeagueIdeas(s.ideas, await hawksTradeRows(db(), l.id), settings.declinedTrades, {}, (id) => names.get(id)).slice(0, 3);
  }

  // News: my players on ESPN's list; the league's talk about my team or players.
  const hurt = injuries ? myInjuries([...starters, ...bench], injuries.payload.rows) : [];
  const myIds = new Set<string>([...(plan?.roster ?? []).map((p) => p.id), ...starters.flatMap((p) => (p.id ? [p.id] : [])), ...bench.flatMap((p) => (p.id ? [p.id] : []))]);
  const news = talk ? talkForMe(talk.payload, myTeamId, myIds) : undefined;

  // Season: the standings around mine.
  const table = s?.standings?.length ? standingsAround(s.standings, myTeamId) : undefined;
  const mine = table?.mine;

  const m = plan?.matchup;
  return (
    <>
      <section className="card stack-sm" aria-labelledby="fo">
        <h2 id="fo" className="eyebrow">Front office</h2>
        {cap ? (
          <div className="stack-sm">
            <div className="num" style={{ fontSize: 20 }}><b>{money(cap.payroll)}</b> payroll · {cap.band}</div>
            <div className="stats num">
              {cap.lines.map((x) => (
                <div key={x.label} className="stat"><div className="label">Room under {x.label.toLowerCase()}</div><div className={x.room < 0 ? "bad" : ""} style={{ fontWeight: 700 }}>{money(x.room)}</div></div>
              ))}
            </div>
            {cap.stale ? <p className="tag warn" style={{ whiteSpace: "normal" }}>Salaries as of {siteStamp(cap.asOf)}: FODS has not been read since (its cookie needs a refresh).</p> : <p className="notes">Salaries read from FODS {when(cap.asOf)}.</p>}
          </div>
        ) : <p className="empty">No salaries yet: they come from FODS once its cookie is on Trigger.dev.</p>}
        {board ? <p><b>Contracts:</b> {boardSummary(board.payload) || "no calls yet"}</p> : null}
        {deadlines.length ? (
          <div>
            <div style={{ fontWeight: 700 }}>Deadlines</div>
            <ul className="plain">{deadlines.map((d) => <li key={d.id} className={d.daysLeft <= 14 ? "warn" : undefined}><b>{whenText(d)}</b>: {d.title}</li>)}</ul>
          </div>
        ) : null}
        <div>
          <div style={{ fontWeight: 700 }}>Trade ideas tonight</div>
          {ideas.length ? (
            <ul className="plain">{ideas.map((i) => (
              <li key={`${i.teamId}|${i.give.join(",")}|${i.get.join(",")}`}>
                <a href={`${base}/trades?team=${i.teamId}&give=${i.give.join(",")}&get=${i.get.join(",")}`}>{i.giveNames.join(" + ")} for {i.getNames.join(" + ")}</a>
                <div className="muted" style={{ fontSize: 14 }}>{i.teamName} · {signed(i.mePerGame, 2)} a game for you, {signed(i.themPerGame, 2)} for them</div>
              </li>
            ))}</ul>
          ) : <p className="empty">{s ? "None clear the bar tonight." : "No league map yet."}</p>}
        </div>
        <More links={[[`${base}/cap`, "Cap and contracts"], [`${base}/league`, "Deadlines and ideas"], [`${base}/brainstorm`, "Brainstorm"]]} />
      </section>

      <section className="card stack-sm" aria-labelledby="today">
        <h2 id="today" className="eyebrow">Today{plan ? ` · ${shortDate(plan.date)}` : ""}</h2>
        {!plan ? <p className="empty">No daily plan yet: the 9 AM run writes one.</p> : (
          <>
            {m ? (
              <div className="stack-sm">
                <div className="versus num">
                  <div><div style={{ fontWeight: 700 }}>{teamLabel(l.name)}</div><div className="big">{m.expected.toFixed(0)}</div></div>
                  <div style={{ textAlign: "right" }}><div style={{ fontWeight: 700 }}>{m.opponentName ?? "Opponent"}</div><div className="big muted">{m.theirExpected.toFixed(0)}</div></div>
                </div>
                <div className="row" style={{ gap: 10 }}>
                  <div className="meter" role="img" aria-label={`Chance to win: ${pct(m.pWin)}`}><span style={{ width: `${Math.round(100 * m.pWin)}%` }} /></div>
                  <span className={`num ${m.pWin >= 0.5 ? "good" : "warn"}`} style={{ fontWeight: 700 }}>{pct(m.pWin)} to win</span>
                </div>
                <p className="notes">{m.periodLabel ? `Period ${m.periodLabel}` : m.dates.join(" + ")}{m.daysPlayed ? `, ${m.daysPlayed} day${m.daysPlayed === 1 ? "" : "s"} played` : ""} · expected points, likely {m.p10.toFixed(0)} to {m.p90.toFixed(0)}</p>
              </div>
            ) : plan.matchupNote ? <p className="muted">Matchup odds: {plan.matchupNote}</p> : null}
            <p>
              {hawks?.action ? <span className={`tag ${hawks.action.status === "confirmed" ? "good" : hawks.action.status === "failed" ? "bad" : ""}`}>Lineup {lineupState(hawks.action.status, "Fantrax")}{hawks.action.updatedAt ? ` · ${siteClock(hawks.action.updatedAt)}` : ""}</span> : <span className="tag">{plan.moves.length ? "Lineup changes planned" : "No lineup change needed"}</span>}
              <span className="muted" style={{ marginLeft: 8, fontSize: 14 }}>{plan.games} NBA games today</span>
            </p>
            <div className="scroll">
              <table>
                <thead><tr><th scope="col">Slot</th><th scope="col">Player</th><th scope="col">Tip-off</th><th scope="col" className="r">Proj</th></tr></thead>
                <tbody>{starters.map((p) => {
                  const flag = dayFlag(p);
                  return (
                    <tr key={`${p.slot}-${p.name}`} className={flag === "no game" ? "dim" : undefined}>
                      <td>{p.slot}</td>
                      <td>{p.name}{flag ? <span className={`tag ${flag === "no game" ? "" : "warn"}`} style={{ marginLeft: 6 }}>{flag}</span> : null}</td>
                      <td className="nw">{p.tipoff ? siteClock(p.tipoff) : "–"}</td>
                      <td className="r">{p.expected.toFixed(1)}</td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
            {bench.length ? <p className="notes">Bench: {bench.map((b) => `${b.name}${dayFlag(b) ? ` (${dayFlag(b)})` : ` ${b.expected.toFixed(1)}`}`).join(", ")}</p> : null}
            <p className="notes">Planned {siteStamp(hawks!.fetchedAt)}{plan.record ? ` · ${plan.record}` : ""}</p>
          </>
        )}
        <More links={[[`${base}/lineup`, "Lineup and roster"], [`${base}/matchup`, "Matchup"]]} />
      </section>

      <section className="card stack-sm" aria-labelledby="news">
        <h2 id="news" className="eyebrow">Injuries and league news</h2>
        <div>
          <div style={{ fontWeight: 700 }}>Injuries</div>
          {hurt.length ? (
            <ul className="plain">{hurt.map((r) => (
              <li key={r.athleteId ?? r.name}>
                <b>{r.name}</b> <span className="muted">{r.slot === "BN" ? "bench" : r.slot}</span> <span className="tag warn">{r.fantasyStatus ?? r.status}</span>
                <div className="ink2" style={{ fontSize: 14 }}>{[r.injury, r.status !== (r.fantasyStatus ?? r.status) ? r.status : undefined, r.returnDate ? `back about ${shortDate(r.returnDate)}` : undefined].filter(Boolean).join(" · ")}</div>
                {r.comment ? <div className="muted" style={{ fontSize: 14 }}>{r.comment}</div> : null}
              </li>
            ))}</ul>
          ) : <p className="empty">{injuries ? "None of your players is on ESPN's injury list." : "ESPN's injury list has not been read yet."}</p>}
          {plan?.unmatched.length ? <p className="notes">Not on ESPN's list to check: {plan.unmatched.join(", ")}.</p> : null}
          {injuries ? <p className="notes">ESPN read {when(injuries.fetchedAt)}.</p> : null}
        </div>
        <div>
          <div style={{ fontWeight: 700 }}>League talk</div>
          {!news ? <p className="empty">The league&apos;s Slack has not been read yet.</p> : news.posts.length === 0 ? <p className="empty">Nothing new on the league&apos;s Slack.</p> : (
            <>
              {!news.aboutMe ? <p className="notes">Nobody named your team or your players lately. The newest posts:</p> : null}
              <ul className="plain">{news.posts.map((p) => {
                const t = plainSlack(p.text);
                return (
                  <li key={p.id}>
                    <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                      <span><span className="tag">{KIND_LABEL[p.kind]}</span> <b>{p.teamName ?? p.author}</b></span>
                      <span className="muted nw" style={{ fontSize: 14 }}>{when(p.at)}{p.permalink ? <> · <a href={p.permalink}>open</a></> : null}</span>
                    </div>
                    <div style={{ marginTop: 4 }}>{t.length > 220 ? `${t.slice(0, 219)}…` : t}</div>
                  </li>
                );
              })}</ul>
            </>
          )}
        </div>
        <More links={[[`${base}/league#talk`, "All league talk"]]} />
      </section>

      <section className="card stack-sm" aria-labelledby="season">
        <h2 id="season" className="eyebrow">Standings and season</h2>
        {mine ? (
          <div className="stats num">
            <div className="stat"><div className="label">Record</div><div className="mid">{wl(mine)}</div></div>
            <div className="stat"><div className="label">Rank</div><div className="mid">{mine.rank}<span className="muted" style={{ fontSize: 16 }}> of {s!.standings!.length}</span></div></div>
            <div className="stat"><div className="label">Points for</div><div className="mid">{mine.pointsFor.toFixed(0)}</div></div>
            {mine.pointsAgainst !== undefined ? <div className="stat"><div className="label">Points against</div><div className="mid">{mine.pointsAgainst.toFixed(0)}</div></div> : null}
          </div>
        ) : plan?.record ? <p>{plan.record}{plan.rank ? ` · ${plan.rank}` : ""}</p> : <p className="empty">No standings read yet.</p>}
        {table ? (
          <div className="scroll">
            <table>
              <thead><tr><th scope="col" className="r">#</th><th scope="col">Team</th><th scope="col" className="r">W-L</th><th scope="col" className="r">PF</th></tr></thead>
              <tbody>{table.rows.map((r) => (
                <tr key={r.teamId} className={r.me ? "me" : undefined} style={r.gapBefore ? { borderTop: "2px dashed var(--line)" } : undefined}>
                  <td className="r">{r.rank}</td><td>{r.name}</td><td className="r">{wl(r)}</td><td className="r">{r.pointsFor.toFixed(0)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : null}
        {leagueSnap ? <p className="notes">Fantrax standings read {when(leagueSnap.fetchedAt)}. Fantrax&apos;s playoff % is left out: its numbers do not fit the records (the 32-3 leader at 54%).</p> : null}
        <More links={[[`${base}/league#map`, "League map"]]} />
      </section>
    </>
  );
}

// ---------------------------------------------------------------- HypeSeason (NFL)

type IdeasSnapshot = { periodKey: string; ideas: TradeIdea[]; teams: Record<string, Array<{ id: string; name: string }>> };

async function NflTeam({ l }: { l: RegisteredLeague }) {
  const base = `/l/${l.id}`;
  const [snap, ideasSnap] = await Promise.all([latestSnapshot<NflPlan & { ruleset?: unknown }>(l.id, "plan"), latestSnapshot<IdeasSnapshot>(l.id, "trade-ideas")]);
  const plan = snap?.payload;
  const week = plan?.period.week;
  const myTeam = l.registry?.myTeam ?? null;
  const opp = opponentOf(l.registry, week);

  // Front office: the trade deadline and the week's open ideas (not liked or declined since).
  const deadline = plan?.ruleset ? requireRuleset(plan.ruleset).trades?.deadline ?? undefined : undefined;
  const left = deadline ? daysTo(today(), deadline) : undefined;
  let ideas: TradeIdea[] = [];
  if (ideasSnap) {
    const s = ideasSnap.payload;
    const [row] = await db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, l.id));
    const settings = (row?.settings ?? {}) as LeagueSettings;
    const names = new Map<string, string>();
    for (const ps of Object.values(s.teams)) for (const p of ps) names.set(p.id, p.name);
    const rows = await tradeRows(db(), l.id);
    const tradeOf = (i: TradeIdea) => ({ team: i.team, give: i.offer.give, get: i.offer.get });
    ideas = s.ideas.filter((i) => !rows.some((r) => r.type === "trade_propose" && r.periodKey === s.periodKey && sameTrade(r.payload, tradeOf(i))) && !tradeNoteFor(tradeOf(i), settings, (id) => names.get(id))).slice(0, 3);
  }

  // This week: the lineup row's state.
  const [lineupRow] = plan
    ? await db().select({ status: actions.status, updatedAt: actions.updatedAt }).from(actions).where(and(eq(actions.leagueId, l.id), eq(actions.type, "set_lineup"), eq(actions.periodKey, plan.periodKey))).orderBy(desc(actions.updatedAt)).limit(1)
    : [];
  const lineup = plan ? sortLineup(plan) : [];
  const starters = lineup.filter((x) => x.slot !== "BN" && x.slot !== "IR");
  const bench = lineup.filter((x) => x.slot === "BN" || x.slot === "IR");
  const hurt = plan ? nflInjuries(plan) : [];
  const odds = plan?.playoffs;
  const table = odds ? playoffTable(odds, myTeam) : undefined;
  const records = !!odds?.teams.some((t) => recordText(t.record));

  return (
    <>
      <section className="card stack-sm" aria-labelledby="fo">
        <h2 id="fo" className="eyebrow">Front office</h2>
        {deadline && left !== undefined ? (
          <p className={left >= 0 && left <= 7 ? "warn" : undefined}><b>Trade deadline:</b> {left < 0 ? `passed (${deadline})` : left === 0 ? "today" : `${new Date(`${deadline}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })} (in ${left} day${left === 1 ? "" : "s"})`}</p>
        ) : null}
        <div>
          <div style={{ fontWeight: 700 }}>Trade ideas this week</div>
          {ideas.length ? (
            <ul className="plain">{ideas.map((i, k) => (
              <li key={k}>
                <a href={`${base}/trades?team=${i.team}&give=${i.offer.give.join(",")}&get=${i.offer.get.join(",")}`}>{i.giveNames.join(" + ")} for {i.getNames.join(" + ")}</a>
                <div className="muted" style={{ fontSize: 14 }}>{teamName(l, i.team)} · {signed(i.grade.mine.perWeek)} a week for you, {signed(i.grade.theirs.perWeek)} for them</div>
              </li>
            ))}</ul>
          ) : <p className="empty">{ideasSnap ? "None open this week." : "No trade ideas yet: the Tuesday job writes them."}</p>}
        </div>
        <More links={[[`${base}/trades`, "Trades"], [`${base}/lineup#pickups`, "Add / drop"]]} />
      </section>

      <section className="card stack-sm" aria-labelledby="week">
        <h2 id="week" className="eyebrow">{plan ? periodLabel(plan.periodKey) : "This week"}</h2>
        {!plan ? <p className="empty">No plan yet: the first plan follows the first roster read.</p> : (
          <>
            <div className="versus num">
              <div><div style={{ fontWeight: 700 }}>{teamName(l, myTeam ?? undefined)}</div><div className="big">{pts(plan.myTotal.mean, 0)}</div><div className="muted" style={{ fontSize: 14 }}>likely {plan.myTotal.p10.toFixed(0)} to {plan.myTotal.p90.toFixed(0)}</div></div>
              <div style={{ textAlign: "right" }}><div style={{ fontWeight: 700 }}>{opp !== undefined ? teamName(l, opp) : "Opponent"}</div><div className="big muted">{plan.opponentTotal ? pts(plan.opponentTotal.mean, 0) : "—"}</div><div className="muted" style={{ fontSize: 14 }}>{plan.opponentTotal ? `likely ${plan.opponentTotal.p10.toFixed(0)} to ${plan.opponentTotal.p90.toFixed(0)}` : "no projection"}</div></div>
            </div>
            {plan.winProbability !== undefined ? (
              <div className="row" style={{ gap: 10 }}>
                <div className="meter" role="img" aria-label={`Chance to win: ${pct(plan.winProbability)}`}><span style={{ width: `${Math.round(100 * plan.winProbability)}%` }} /></div>
                <span className={`num ${plan.winProbability >= 0.5 ? "good" : "warn"}`} style={{ fontWeight: 700 }}>{pct(plan.winProbability)} to win</span>
              </div>
            ) : null}
            <p>
              {lineupRow ? <span className={`tag ${lineupRow.status === "confirmed" ? "good" : lineupRow.status === "awaiting_approval" ? "bad" : ""}`}>Lineup {lineupState(lineupRow.status, "Yahoo")}</span> : <span className="tag">No lineup move planned</span>}
              {Date.now() - snap!.fetchedAt.getTime() > PLAN_STALE_MS ? <span className="tag warn" style={{ marginLeft: 8, whiteSpace: "normal" }}>Plan from {siteStamp(snap!.fetchedAt)}: no newer plan has run</span> : null}
            </p>
            <div className="scroll">
              <table>
                <thead><tr><th scope="col">Slot</th><th scope="col">Player</th><th scope="col">Kickoff</th><th scope="col" className="r">Proj</th></tr></thead>
                <tbody>{starters.map(({ slot, playerId, f }) => f ? (
                  <tr key={playerId}>
                    <td>{slot}</td>
                    <td>{f.name} <span className="muted">{f.position}{f.team ? ` · ${f.team}` : ""}</span>{f.status ? <span className="tag warn" style={{ marginLeft: 6 }}>{f.status}</span> : null}</td>
                    <td className="nw">{f.onBye ? "bye" : f.kickoff ? when(f.kickoff) : "–"}</td>
                    <td className="r">{f.expected.toFixed(1)}</td>
                  </tr>
                ) : null)}</tbody>
              </table>
            </div>
            {bench.length ? <p className="notes">Bench: {bench.filter((x) => x.f).map((x) => `${x.f!.name}${x.slot === "IR" ? " (IR)" : ` ${x.f!.expected.toFixed(1)}`}`).join(", ")}</p> : null}
            <p className="notes">Planned {siteStamp(snap!.fetchedAt)}</p>
          </>
        )}
        <More links={[[`${base}/lineup`, "Lineup"], [`${base}/matchup`, "Matchup"]]} />
      </section>

      <section className="card stack-sm" aria-labelledby="news">
        <h2 id="news" className="eyebrow">Injuries and news</h2>
        {!plan ? <p className="empty">No plan yet.</p> : hurt.length ? (
          <ul className="plain">{hurt.map((h) => (
            <li key={`${h.slot}-${h.name}`}><b>{h.name}</b> <span className="muted">{h.position}{h.team ? ` · ${h.team}` : ""} · {h.slot === "BN" ? "bench" : h.slot}</span> <span className="tag warn">{NFL_STATUS[h.status] ?? h.status}</span></li>
          ))}</ul>
        ) : <p className="empty">Nobody on your roster carries an injury status.</p>}
        {plan?.scratches.length ? <ul className="plain">{plan.scratches.map((x, i) => <li key={i}>{x.reason}</li>)}</ul> : null}
        {plan ? <p className="notes">Statuses as of the plan, {siteStamp(snap!.fetchedAt)}.</p> : null}
      </section>

      <section className="card stack-sm" aria-labelledby="season">
        <h2 id="season" className="eyebrow">Standings and season</h2>
        {odds ? (
          <>
            <div className="stats num">
              <div className="stat"><div className="label">Make playoffs</div><div className="mid">{pct(odds.mine.playoff)}</div></div>
              <div className="stat"><div className="label">Win the title</div><div className="mid">{pct(odds.mine.champion)}</div></div>
              <div className="stat"><div className="label">Expected wins left</div><div className="mid">{odds.mine.expectedWins.toFixed(1)}</div></div>
            </div>
            {odds.mine.ifWinThisWeek !== undefined && odds.mine.ifLoseThisWeek !== undefined ? <p className="ink2">This week: playoffs <b>{pct(odds.mine.ifWinThisWeek)}</b> with a win, <b>{pct(odds.mine.ifLoseThisWeek)}</b> with a loss.</p> : null}
            <div className="scroll">
              <table>
                <thead><tr><th scope="col">Team</th>{records ? <th scope="col" className="r">W-L</th> : null}<th scope="col" className="r">Playoffs</th><th scope="col" className="r">Title</th></tr></thead>
                <tbody>{table!.rows.map((t) => (
                  <tr key={t.team} className={t.team === myTeam ? "me" : undefined}><td>{teamName(l, t.team)}</td>{records ? <td className="r">{recordText(t.record) ?? "—"}</td> : null}<td className="r">{pct(t.playoff)}</td><td className="r">{pct(t.champion)}</td></tr>
                ))}</tbody>
              </table>
            </div>
            <p className="notes">{odds.spots} playoff spots; odds simulated in the plan, {siteStamp(snap!.fetchedAt)}.</p>
          </>
        ) : <p className="empty">No playoff odds in the latest plan.</p>}
        <More links={[[`${base}/matchup#playoffs`, "Playoffs"], [`${base}/scorecard`, "Scorecard"]]} />
      </section>
    </>
  );
}
