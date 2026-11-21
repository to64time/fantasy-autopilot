import { and, desc, eq } from "drizzle-orm";
import type { FodsCapPage } from "@fa/connector-fods";
import type { TradeIdea } from "@fa/decisions";
import { type LeagueSettings, type RegisteredLeague, actions, leagues } from "@fa/db";
import type { LeagueTalk } from "@fa/planner/nba-league-talk";
import { requireRuleset } from "@fa/rules";
import type { HawksContractsSnapshot } from "@/lib/contracts";
import { latestSnapshot, leagueOr404, teamName, todo } from "@/lib/data";
import { db } from "@/lib/db";
import { pct, periodLabel, pts, signed, when } from "@/lib/format";
import { latestHawksPlan } from "@/lib/hawks";
import { type HawksLeagueSnapshot, deadlinesFrom, hawksTradeRows, openLeagueIdeas } from "@/lib/hawks-league";
import { KIND_LABEL } from "@/lib/league-talk";
import { type NflPlan, opponentOf, playoffTable, sortLineup } from "@/lib/nfl";
import { siteClock, siteDay, siteStamp } from "@/lib/site-time";
import type { TodoItem } from "@/lib/todo";
import {
  type HawksPlanRow,
  type InjuryRow,
  NEUTRAL_TEAM,
  NFL_STATUS,
  PLAN_STALE_MS,
  abbrev,
  callSegments,
  capSummary,
  dayFlag,
  daysTo,
  millions,
  lastName,
  lineupState,
  myInjuries,
  nflInjuries,
  plainSlack,
  shortDate,
  shortTitle,
  standingsAround,
  talkForMe,
  teamColor,
  teamLabel,
  wl,
} from "@/lib/today";
import { sameTrade, tradeNoteFor, tradeRows } from "@/lib/trade-center";

export const dynamic = "force-dynamic";

/**
 * A team's page in the app (Kyle, Nov 21 2026; the redesign, docs/REDESIGN.md): the ticker, what waits on him, the
 * front office (A's layout), then the scorebug and the lineup, the injury report and the league's talk, the standings.
 * Read-only: every button stays on the league's own pages; a trade idea opens the Trades page with it loaded.
 */
export default async function TeamToday({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  const items = await todo(l.id);
  return l.sport === "nba" ? <HawksTeam l={l} needs={items.needsYou} /> : <NflTeam l={l} needs={items.needsYou} />;
}

const today = () => siteDay(new Date());
const chevron = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
);

function Ticker({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="ticker" role="note" aria-label="Live desk">
      <span className="live">LIVE DESK</span>
      <span className="items">{items.join(" · ")}</span>
    </div>
  );
}

function NeedsStrip({ l, needs }: { l: RegisteredLeague; needs: TodoItem[] }) {
  if (!needs.length) return null;
  return (
    <a className="needs-strip" href={`/inbox/${l.id}`}>
      <span className="k">{needs.length === 1 ? "Needs you" : `${needs.length} need you`}</span>
      <span style={{ flex: 1 }}>{needs.slice(0, 2).map((i) => i.title).join(" · ")}</span>
      {chevron}
    </a>
  );
}

function More({ links }: { links: Array<[string, string]> }) {
  return <div className="more">{links.map(([href, label]) => <a key={href} href={href}>{label} →</a>)}</div>;
}

function Scorebug({ me, them, foot }: { me: { abbr: string; name: string; score: string; color: string }; them: { abbr: string; name: string; score: string; color: string }; foot: [React.ReactNode, React.ReactNode] }) {
  return (
    <div className="scorebug">
      <div className="sb-row"><span className="sb-abbr" style={{ background: me.color }}>{me.abbr}</span><span className="sb-name">{me.name}</span><span className="sb-score">{me.score}</span></div>
      <div className="sb-row"><span className="sb-abbr" style={{ background: them.color }}>{them.abbr}</span><span className="sb-name">{them.name}</span><span className="sb-score muted">{them.score}</span></div>
      <div className="sb-foot"><span className="good">{foot[0]}</span><span>{foot[1]}</span></div>
    </div>
  );
}

function IdeaCard({ href, team, gain, give, get }: { href: string; team: string; gain: string; give: string[]; get: string[] }) {
  return (
    <a className="idea" href={href}>
      <div className="top"><span>TRADE DESK · {team.toUpperCase()}</span><span className="good">{gain}</span></div>
      <div className="cols">
        <div><div className="side">YOU GIVE</div>{give.map((n) => <div key={n} style={{ fontWeight: 600 }}>{n}</div>)}</div>
        <div><div className="side">YOU GET</div>{get.map((n) => <div key={n} className="good" style={{ fontWeight: 600 }}>{n}</div>)}</div>
      </div>
    </a>
  );
}

// ---------------------------------------------------------------- the Hawks

async function HawksTeam({ l, needs }: { l: RegisteredLeague; needs: TodoItem[] }) {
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

  const cap = capSnap ? capSummary({ page: capSnap.payload.page, cap: requireRuleset(capSnap.payload.ruleset).cap, fetchedAt: capSnap.fetchedAt, now }) : undefined;
  const deadlines = [...deadlinesFrom(s?.calendar, today())].sort((a, b) => a.date.localeCompare(b.date));
  const segs = board ? callSegments(board.payload.cards) : [];
  let ideas: NonNullable<typeof s>["ideas"] = [];
  if (s) {
    const [row] = await db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, l.id));
    const settings = (row?.settings ?? {}) as LeagueSettings;
    const names = new Map<string, string>();
    for (const v of Object.values(s.values)) for (const p of v.players) names.set(p.id, p.name);
    ideas = openLeagueIdeas(s.ideas, await hawksTradeRows(db(), l.id), settings.declinedTrades, {}, (id) => names.get(id));
  }
  const top = ideas[0];

  const hurt = injuries ? myInjuries([...starters, ...bench], injuries.payload.rows) : [];
  const myIds = new Set<string>([...(plan?.roster ?? []).map((p) => p.id), ...starters.flatMap((p) => (p.id ? [p.id] : [])), ...bench.flatMap((p) => (p.id ? [p.id] : []))]);
  const news = talk ? talkForMe(talk.payload, myTeamId, myIds, 2) : undefined;
  const table = s?.standings?.length ? standingsAround(s.standings, myTeamId) : undefined;
  const m = plan?.matchup;
  const short = (id: string | undefined) => plan?.teams?.find((t) => t.id === id)?.shortName;

  const ticker = [
    ...deadlines.filter((d) => d.daysLeft <= 14).map((d) => `${shortDate(d.date)} ${shortTitle(d.title)}`),
    ...hurt.filter((h) => h.slot !== "BN").map((h) => `${lastName(h.name)} ${h.fantasyStatus ?? h.status}`),
    ...deadlines.filter((d) => d.daysLeft > 14).slice(0, 1).map((d) => `${shortDate(d.date)} ${shortTitle(d.title)}`),
  ];

  return (
    <>
      <Ticker items={ticker} />
      <NeedsStrip l={l} needs={needs} />

      <section className="box" aria-labelledby="fo">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 id="fo" className="sec-h">Front office</h2>
          {cap ? <span className={`note-line ${cap.stale ? "warn" : "muted"}`}>Salaries {cap.stale ? "from" : "read"} {cap.stale ? shortDate(siteDay(cap.asOf)) : when(cap.asOf)}</span> : null}
        </div>
        {cap ? (
          <>
            <div className="row" style={{ alignItems: "baseline", gap: 10 }}>
              <span className="num-xl">{millions(cap.payroll)}</span>
              <span className="chip warn">{cap.band.toUpperCase()}</span>
            </div>
            <div className="tiles">
              {cap.lines.slice(1).map((x) => (
                <div key={x.label} className="tile"><div className="lbl">{x.label.toUpperCase()}</div><div className={`val ${x.room < 0 ? "bad" : ""}`}>{millions(x.room)}</div></div>
              ))}
            </div>
            {cap.stale ? <p className="note-line warn">FODS has not been read since: its cookie needs a refresh.</p> : null}
          </>
        ) : <p className="empty">No salaries yet: they come from FODS once its cookie is on Trigger.dev.</p>}
        {segs.length ? (
          <div>
            <div className="segbar" role="img" aria-label={`Contracts board: ${segs.map((x) => `${x.count} ${x.words}`).join(", ")}`}>
              {segs.map((x) => <span key={x.call} style={{ flex: x.count, background: x.color }} />)}
            </div>
            <div className="legend">{segs.map((x) => <span key={x.call}><b style={{ color: x.color }}>{x.count}</b> {x.words}</span>)}</div>
          </div>
        ) : null}
        {deadlines.length ? (
          <div className="tiles two">
            {deadlines.slice(0, 2).map((d) => (
              <div key={d.id} className={`tile ${d.daysLeft <= 14 ? "alert" : ""}`}>
                <div className={`num-l ${d.daysLeft <= 14 ? "bad" : ""}`}>{d.daysLeft === 0 ? "TODAY" : `${d.daysLeft} DAY${d.daysLeft === 1 ? "" : "S"}`}</div>
                <div className="txt">{shortTitle(d.title)} ({shortDate(d.date)})</div>
              </div>
            ))}
          </div>
        ) : null}
        {top ? (
          <IdeaCard href={`${base}/trades?team=${top.teamId}&give=${top.give.join(",")}&get=${top.get.join(",")}`} team={top.teamName} gain={`${signed(top.mePerGame, 1)} A GAME`} give={top.giveNames} get={top.getNames} />
        ) : <p className="empty">{s ? "No trade idea clears the bar tonight." : "No league map yet."}</p>}
        <More links={[[`${base}/trades`, ideas.length > 1 ? `${ideas.length - 1} more trade ideas` : "Trades"], [`${base}/cap`, "Cap and contracts"], [`${base}/league`, "Deadlines and league"]]} />
      </section>

      <section className="stack-sm" aria-labelledby="tonight">
        <h2 id="tonight" className="sec-h">Tonight</h2>
        {!plan ? <p className="empty">No daily plan yet: the 9 AM run writes one.</p> : (
          <>
            {m ? (
              <Scorebug
                me={{ abbr: abbrev(l.name, short(myTeamId)), name: tabLabelOf(l.name), score: m.expected.toFixed(0), color: teamColor(l.id) }}
                them={{ abbr: abbrev(m.opponentName ?? "Opponent", short(m.opponentTeamId)), name: tabLabelOf(m.opponentName ?? "Opponent"), score: m.theirExpected.toFixed(0), color: NEUTRAL_TEAM }}
                foot={[`WIN ${pct(m.pWin)}`, `${m.periodLabel ? `PERIOD ${m.periodLabel.toUpperCase()}` : m.dates.join(" + ")} · PROJECTED`]}
              />
            ) : plan.matchupNote ? <p className="muted">Matchup odds: {plan.matchupNote}</p> : null}
            <p className={`note-line ${hawks?.action?.status === "confirmed" ? "good" : hawks?.action?.status === "failed" ? "bad" : "muted"}`}>
              {hawks?.action ? `Lineup ${lineupState(hawks.action.status, "Fantrax")}${hawks.action.updatedAt ? ` at ${siteClock(hawks.action.updatedAt)}` : ""}` : plan.moves.length ? "Lineup changes planned" : "No lineup change needed"} · {plan.games} NBA games today
            </p>
            <ul className="prows">
              {starters.map((p) => {
                const flag = dayFlag(p);
                return (
                  <li key={`${p.slot}-${p.name}`} className={`prow ${flag === "no game" ? "dim" : ""}`}>
                    <span className="slot">{p.slot}</span>
                    <span className="who"><b>{p.name}</b><span>{p.note.split(":")[0]} · {flag === "no game" ? "no game today" : p.tipoff ? `tips ${siteClock(p.tipoff)}` : "–"}</span></span>
                    {flag && flag !== "no game" ? <span className="flag">{flag}</span> : null}
                    <span className="proj">{p.expected.toFixed(1)}</span>
                  </li>
                );
              })}
            </ul>
            {bench.length ? <p className="notes">Bench: {bench.map((b) => `${b.name}${dayFlag(b) ? ` (${dayFlag(b)})` : ` ${b.expected.toFixed(1)}`}`).join(", ")}</p> : null}
            <p className="notes">Planned {siteStamp(hawks!.fetchedAt)}</p>
          </>
        )}
        <More links={[[`${base}/lineup`, "Full lineup and roster"], [`${base}/matchup`, "Matchup"]]} />
      </section>

      <section className="stack-sm" aria-labelledby="news">
        <h2 id="news" className="sec-h">Injury report</h2>
        {hurt.length ? (
          <ul className="prows">
            {hurt.map((r) => (
              <li key={r.athleteId ?? r.name} className="prow">
                <span className="flag">{r.fantasyStatus ?? r.status}</span>
                <span className="who"><b>{r.name}</b><span>{[r.slot === "BN" ? "bench" : r.slot, r.injury, r.returnDate ? `back about ${shortDate(r.returnDate)}` : undefined].filter(Boolean).join(" · ")}</span></span>
              </li>
            ))}
          </ul>
        ) : <p className="empty">{injuries ? "None of your players is on ESPN's injury list." : "ESPN's injury list has not been read yet."}</p>}
        {plan?.unmatched.length ? <p className="notes">Not on ESPN's list to check: {plan.unmatched.join(", ")}.</p> : null}
        {news?.posts.length ? news.posts.map((p) => {
          const t = plainSlack(p.text);
          return (
            <div key={p.id} className="box" style={{ gap: 6, padding: 12 }}>
              <div className="note-line good">{(news.aboutMe ? KIND_LABEL[p.kind] : `Latest · ${KIND_LABEL[p.kind]}`).toUpperCase()} · {(p.teamName ?? p.author).toUpperCase()} · {when(p.at).toUpperCase()}</div>
              <div>{t.length > 240 ? `${t.slice(0, 239)}…` : t}{p.permalink ? <> <a href={p.permalink}>open</a></> : null}</div>
            </div>
          );
        }) : null}
        <More links={[[`${base}/league#talk`, "All league talk"]]} />
      </section>

      <section className="stack-sm" aria-labelledby="season">
        <h2 id="season" className="sec-h">Standings</h2>
        {table ? (
          <ul className="prows">
            {table.rows.map((r) => (
              <li key={r.teamId} className="prow" style={{ background: r.me ? teamColor(l.id) : undefined, marginTop: r.gapBefore ? 8 : 0, fontWeight: r.me ? 700 : 400 }}>
                <span className="slot" style={{ color: r.me ? "#FFFFFF" : undefined, width: 28 }}>{r.rank}</span>
                <span className="who"><b style={{ fontWeight: r.me ? 700 : 500 }}>{r.name}</b></span>
                <span style={{ width: 52, textAlign: "right" }}>{wl(r)}</span>
                <span style={{ width: 48, textAlign: "right", color: r.me ? "#FFFFFF" : "var(--muted)" }}>{r.pointsFor.toFixed(0)}</span>
              </li>
            ))}
          </ul>
        ) : plan?.record ? <p>{plan.record}{plan.rank ? ` · ${plan.rank}` : ""}</p> : <p className="empty">No standings read yet.</p>}
        {leagueSnap ? <p className="notes">Fantrax standings read {when(leagueSnap.fetchedAt)}. Fantrax&apos;s playoff % is left out: its numbers do not fit the records (the 32-3 leader at 54%).</p> : null}
        <More links={[[`${base}/league#map`, "League map"]]} />
      </section>
    </>
  );
}

/** A team's short display name in the scorebug: "Atlanta Hawks" → "Hawks". */
function tabLabelOf(name: string): string {
  const words = teamLabel(name).split(/\s+/);
  return words.length > 1 ? words.slice(1).join(" ") : words[0]!;
}

// ---------------------------------------------------------------- HypeSeason (NFL)

type IdeasSnapshot = { periodKey: string; ideas: TradeIdea[]; teams: Record<string, Array<{ id: string; name: string }>> };

async function NflTeam({ l, needs }: { l: RegisteredLeague; needs: TodoItem[] }) {
  const base = `/l/${l.id}`;
  const [snap, ideasSnap] = await Promise.all([latestSnapshot<NflPlan & { ruleset?: unknown }>(l.id, "plan"), latestSnapshot<IdeasSnapshot>(l.id, "trade-ideas")]);
  const plan = snap?.payload;
  const week = plan?.period.week;
  const myTeam = l.registry?.myTeam ?? null;
  const opp = opponentOf(l.registry, week);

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
    ideas = s.ideas.filter((i) => !rows.some((r) => r.type === "trade_propose" && r.periodKey === s.periodKey && sameTrade(r.payload, tradeOf(i))) && !tradeNoteFor(tradeOf(i), settings, (id) => names.get(id)));
  }
  const top = ideas[0];

  const [lineupRow] = plan
    ? await db().select({ status: actions.status, updatedAt: actions.updatedAt }).from(actions).where(and(eq(actions.leagueId, l.id), eq(actions.type, "set_lineup"), eq(actions.periodKey, plan.periodKey))).orderBy(desc(actions.updatedAt)).limit(1)
    : [];
  const lineup = plan ? sortLineup(plan) : [];
  const starters = lineup.filter((x) => x.slot !== "BN" && x.slot !== "IR");
  const bench = lineup.filter((x) => x.slot === "BN" || x.slot === "IR");
  const hurt = plan ? nflInjuries(plan) : [];
  const odds = plan?.playoffs;
  const race = odds ? playoffTable(odds, myTeam).rows.slice(0, 8) : [];
  const stale = snap ? Date.now() - snap.fetchedAt.getTime() > PLAN_STALE_MS : false;
  const myName = teamName(l, myTeam ?? undefined);
  const oppName = opp !== undefined ? teamName(l, opp) : "Opponent";

  const ticker = [
    ...(deadline && left !== undefined && left >= 0 ? [`${shortDate(deadline)} trade deadline`] : []),
    ...hurt.map((h) => `${lastName(h.name)} ${h.status === "O" ? "out" : h.status}`),
  ];

  return (
    <>
      <Ticker items={ticker} />
      <NeedsStrip l={l} needs={needs} />

      <section className="box" aria-labelledby="fo">
        <h2 id="fo" className="sec-h">Front office</h2>
        <div className="tiles two">
          {deadline && left !== undefined ? (
            <div className={`tile ${left >= 0 && left <= 7 ? "alert" : ""}`}>
              <div className={`num-l ${left >= 0 && left <= 7 ? "bad" : ""}`}>{left < 0 ? "PASSED" : left === 0 ? "TODAY" : `${left} DAY${left === 1 ? "" : "S"}`}</div>
              <div className="txt">Trade deadline ({shortDate(deadline)})</div>
            </div>
          ) : null}
          {odds ? (
            <div className="tile"><div className="num-l">{pct(odds.mine.playoff)}</div><div className="txt">to make the playoffs ({odds.spots} of {odds.teams.length})</div></div>
          ) : null}
        </div>
        {top ? (
          <IdeaCard href={`${base}/trades?team=${top.team}&give=${top.offer.give.join(",")}&get=${top.offer.get.join(",")}`} team={teamName(l, top.team)} gain={`${signed(top.grade.mine.perWeek)} A WEEK`} give={top.giveNames} get={top.getNames} />
        ) : <p className="empty">{ideasSnap ? "No trade idea open this week." : "No trade ideas yet: the Tuesday job writes them."}</p>}
        <More links={[[`${base}/trades`, ideas.length > 1 ? `${ideas.length - 1} more trade ideas` : "Trades"], [`${base}/lineup#pickups`, "Add / drop"]]} />
      </section>

      <section className="stack-sm" aria-labelledby="week">
        <h2 id="week" className="sec-h">This week</h2>
        {!plan ? <p className="empty">No plan yet: the first plan follows the first roster read.</p> : (
          <>
            <Scorebug
              me={{ abbr: abbrev(myName), name: myName, score: pts(plan.myTotal.mean, 0), color: teamColor(l.id) }}
              them={{ abbr: abbrev(oppName), name: oppName, score: plan.opponentTotal ? pts(plan.opponentTotal.mean, 0) : "—", color: NEUTRAL_TEAM }}
              foot={[plan.winProbability !== undefined ? `WIN ${pct(plan.winProbability)}` : "", `${periodLabel(plan.periodKey).toUpperCase()} · PROJECTED`]}
            />
            <p className={`note-line ${stale ? "warn" : lineupRow?.status === "awaiting_approval" ? "bad" : "muted"}`}>
              {lineupRow ? `Lineup ${lineupState(lineupRow.status, "Yahoo")}` : "No lineup move planned"}{stale ? ` · plan from ${siteStamp(snap!.fetchedAt)}: no newer plan has run` : ""}
            </p>
            <ul className="prows">
              {starters.map(({ slot, playerId, f }) => f ? (
                <li key={playerId} className="prow">
                  <span className="slot">{slot}</span>
                  <span className="who"><b>{f.name}</b><span>{[f.team, f.onBye ? "bye" : f.kickoff ? when(f.kickoff) : undefined].filter(Boolean).join(" · ")}</span></span>
                  {f.status ? <span className={`flag ${f.status === "O" ? "bad" : ""}`}>{f.status}</span> : null}
                  <span className="proj">{f.expected.toFixed(1)}</span>
                </li>
              ) : null)}
            </ul>
            {bench.length ? <p className="notes">Bench: {bench.filter((x) => x.f).map((x) => `${x.f!.name}${x.slot === "IR" ? " (IR)" : ` ${x.f!.expected.toFixed(1)}`}`).join(", ")}</p> : null}
            <p className="notes">Planned {siteStamp(snap!.fetchedAt)}</p>
          </>
        )}
        <More links={[[`${base}/lineup`, "Lineup"], [`${base}/matchup`, "Matchup"]]} />
      </section>

      <section className="stack-sm" aria-labelledby="news">
        <h2 id="news" className="sec-h">Injury report</h2>
        {!plan ? <p className="empty">No plan yet.</p> : hurt.length ? (
          <ul className="prows">
            {hurt.map((h) => (
              <li key={`${h.slot}-${h.name}`} className="prow">
                <span className={`flag ${h.status === "O" ? "bad" : ""}`}>{h.status === "O" ? "OUT" : h.status}</span>
                <span className="who"><b>{h.name}</b><span>{[h.position, h.team, h.slot === "BN" ? "bench" : h.slot, NFL_STATUS[h.status]].filter(Boolean).join(" · ")}</span></span>
              </li>
            ))}
          </ul>
        ) : <p className="empty">Nobody on your roster carries an injury status.</p>}
        {plan?.scratches.length ? <ul className="plain">{plan.scratches.map((x, i) => <li key={i}>{x.reason}</li>)}</ul> : null}
        {plan ? <p className="notes">Statuses as of the plan, {siteStamp(snap!.fetchedAt)}.</p> : null}
      </section>

      <section className="stack-sm" aria-labelledby="season">
        <h2 id="season" className="sec-h">Playoff race</h2>
        {odds ? (
          <>
            {odds.mine.ifWinThisWeek !== undefined && odds.mine.ifLoseThisWeek !== undefined ? (
              <div className="tiles two">
                <div className="tile"><div className="num-l good">{pct(odds.mine.ifWinThisWeek)}</div><div className="txt">playoffs with a win this week</div></div>
                <div className="tile"><div className="num-l bad">{pct(odds.mine.ifLoseThisWeek)}</div><div className="txt">with a loss</div></div>
              </div>
            ) : null}
            <ul className="prows">
              {race.map((t) => (
                <li key={t.team} className={`prow ${t.team === myTeam ? "me" : ""}`} style={{ background: t.team === myTeam ? "var(--surface-2)" : undefined }}>
                  <span className="who"><b style={{ fontWeight: t.team === myTeam ? 700 : 500 }}>{teamName(l, t.team)}</b></span>
                  <span className="bar" aria-hidden="true"><span style={{ width: `${Math.round(100 * t.playoff)}%` }} /></span>
                  <span style={{ width: 44, textAlign: "right", fontWeight: t.team === myTeam ? 700 : 400 }}>{pct(t.playoff)}</span>
                </li>
              ))}
            </ul>
            <p className="notes">{odds.spots} of {odds.teams.length} make it · title odds {pct(odds.mine.champion)} · simulated in the plan, {siteStamp(snap!.fetchedAt)}.</p>
          </>
        ) : <p className="empty">No playoff odds in the latest plan.</p>}
        <More links={[[`${base}/matchup#playoffs`, "Playoffs"], [`${base}/scorecard`, "Scorecard"]]} />
      </section>
    </>
  );
}
