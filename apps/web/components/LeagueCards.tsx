import type { RegisteredLeague } from "@fa/db";
import { latestSnapshotFields, teamName } from "@/lib/data";
import { periodLabel, pct, pts, when } from "@/lib/format";
import { latestHawksPlanFields } from "@/lib/hawks";
import { type NflPlan, opponentOf, ordinal, playoffTable } from "@/lib/nfl";
import { hawksPlanView, shortDate, teamColor, teamLabel } from "@/lib/today";

const PLATFORM: Record<string, string> = { yahoo: "Yahoo", fantrax: "Fantrax", fods: "FODS", manual: "manual" };

function Meter({ p, label }: { p: number; label: string }) {
  return (
    <div className="row" style={{ gap: 10 }}>
      <div className="meter" role="img" aria-label={`${label}: ${pct(p)}`}><span style={{ width: `${Math.round(100 * p)}%` }} /></div>
      <span className="num good" style={{ fontWeight: 700 }}>{pct(p)} {label}</span>
    </div>
  );
}

function Head({ l, waiting, sub }: { l: RegisteredLeague; waiting: number; sub: string }) {
  return (
    <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
      <div>
        <div className="disp" style={{ fontSize: 24 }}>{teamLabel(l.name)}</div>
        <div className="muted" style={{ fontSize: 14 }}>{sub}</div>
      </div>
      {waiting > 0 ? <span className="tag warn">{waiting} need{waiting === 1 ? "s" : ""} you</span> : <span className="tag good">All clear</span>}
    </div>
  );
}

/** The fields of each plan the cards show (audit P-06). */
const NFL_CARD_FIELDS = ["period", "periodKey", "myTotal", "opponentTotal", "winProbability", "playoffs"] as const;
const HAWKS_CARD_FIELDS = ["date", "games", "moves", "expected", "currentExpected", "matchup", "record", "rank"] as const;

async function NflCard({ l, waiting }: { l: RegisteredLeague; waiting: number }) {
  // Only what the card shows (audit P-06): the whole plan carries every forecast, the free agents and the ruleset.
  const snap = await latestSnapshotFields<NflPlan, (typeof NFL_CARD_FIELDS)[number]>(l.id, "plan", NFL_CARD_FIELDS);
  const plan = snap?.payload as Pick<NflPlan, (typeof NFL_CARD_FIELDS)[number]> | undefined;
  const teams = Object.keys(l.registry?.teamNames ?? {}).length;
  const myTeam = l.registry?.myTeam ?? null;
  const sub = [l.sport.toUpperCase(), PLATFORM[l.platform] ?? l.platform, myTeam ? `team ${myTeam}${teams ? ` of ${teams}` : ""}` : undefined].filter(Boolean).join(" · ");
  const opp = opponentOf(l.registry, plan?.period.week);
  const table = plan?.playoffs ? playoffTable(plan.playoffs, myTeam) : undefined;
  return (
    <a className="leaguecard" href={`/app/${l.id}`} style={{ borderTop: `6px solid ${teamColor(l.id)}` }}>
      <Head l={l} waiting={waiting} sub={sub} />
      {!plan ? <div className="section muted">No plan recorded yet. The first one follows the first roster read.</div> : (
        <>
          <div className="section">
            <div className="muted" style={{ fontSize: 14 }}>{periodLabel(plan.periodKey)}{opp !== undefined ? ` vs ${teamName(l, opp)}` : ""} · planned {when(snap!.fetchedAt)}</div>
            <div className="disp num" style={{ fontSize: 30, marginTop: 2 }}>
              {pts(plan.myTotal.mean)}{plan.opponentTotal ? <> <span className="muted" style={{ fontWeight: 500, fontSize: 20 }}>to</span> {pts(plan.opponentTotal.mean)}</> : null}
            </div>
            {plan.winProbability !== undefined ? <div style={{ marginTop: 8 }}><Meter p={plan.winProbability} label="to win" /></div> : null}
          </div>
          {plan.playoffs ? (
            <div className="section stats num">
              <div className="stat"><div className="eyebrow" style={{ fontSize: 11 }}>Playoffs</div><div style={{ fontWeight: 700, fontSize: 18 }}>{pct(plan.playoffs.mine.playoff)}</div><div className="label">{plan.playoffs.spots} of {plan.playoffs.teams.length} go</div></div>
              <div className="stat"><div className="eyebrow" style={{ fontSize: 11 }}>Title</div><div style={{ fontWeight: 700, fontSize: 18 }}>{pct(plan.playoffs.mine.champion)}</div><div className="label">{table?.myTitleRank ? `${ordinal(table.myTitleRank)} best odds` : ""}</div></div>
              <div className="stat"><div className="eyebrow" style={{ fontSize: 11 }}>Exp. wins</div><div style={{ fontWeight: 700, fontSize: 18 }}>{plan.playoffs.mine.expectedWins.toFixed(1)}</div><div className="label">rest of season</div></div>
            </div>
          ) : null}
        </>
      )}
    </a>
  );
}

async function HawksCard({ l, waiting }: { l: RegisteredLeague; waiting: number }) {
  const hawks = await latestHawksPlanFields(l.id, HAWKS_CARD_FIELDS);
  const sub = [l.sport.toUpperCase(), PLATFORM[l.platform] ?? l.platform, "dynasty · H2H points"].join(" · ");
  if (!hawks) {
    return (
      <a className="leaguecard" href={`/app/${l.id}`} style={{ borderTop: `6px solid ${teamColor(l.id)}` }}>
        <Head l={l} waiting={waiting} sub={sub} />
        <div className="section ink2">No daily plan yet. The 9 AM and 3 PM plans start once the Fantrax cookie and the Browserless token are saved on Trigger.dev (SETUP §8).</div>
      </a>
    );
  }
  const p = hawks.plan;
  const gain = p.expected - p.currentExpected;
  // Yesterday's plan is the last plan, not today's (audit BUG-167).
  const day = hawksPlanView(p, hawks.action, new Date());
  return (
    <a className="leaguecard" href={`/app/${l.id}`} style={{ borderTop: `6px solid ${teamColor(l.id)}` }}>
      <Head l={l} waiting={waiting} sub={sub} />
      <div className="section">
        {day.stale ? <div className="warn" style={{ fontSize: 14, fontWeight: 600 }}>{day.heading}</div> : null}
        <div className="muted" style={{ fontSize: 14 }}>{p.matchup ? `vs ${p.matchup.opponentName ?? p.matchup.opponentTeamId}` : periodLabel(p.date)} · planned {when(hawks.fetchedAt)}</div>
        {p.matchup ? (
          <>
            <div className="disp num" style={{ fontSize: 30, marginTop: 2 }}>{p.matchup.expected.toFixed(0)} <span className="muted" style={{ fontWeight: 500, fontSize: 20 }}>to</span> {p.matchup.theirExpected.toFixed(0)}</div>
            <div style={{ marginTop: 8 }}><Meter p={p.matchup.pWin} label="to win" /></div>
          </>
        ) : <div className="disp num" style={{ fontSize: 30, marginTop: 2 }}>{p.games} games {day.stale ? shortDate(p.date) : "today"}</div>}
      </div>
      <div className="section stats num">
        <div className="stat"><div className="eyebrow" style={{ fontSize: 11 }}>{day.stale ? shortDate(p.date) : "Today"}</div><div style={{ fontWeight: 700, fontSize: 18 }}>{p.expected.toFixed(1)}</div><div className="label">best lineup</div></div>
        <div className="stat"><div className="eyebrow" style={{ fontSize: 11 }}>Gain</div><div style={{ fontWeight: 700, fontSize: 18 }}>{gain >= 0 ? "+" : ""}{gain.toFixed(1)}</div><div className="label">{p.moves.length} move{p.moves.length === 1 ? "" : "s"}</div></div>
        <div className="stat"><div className="eyebrow" style={{ fontSize: 11 }}>Record</div><div style={{ fontWeight: 700, fontSize: 18 }}>{p.record ?? "—"}</div><div className="label">{p.rank ?? ""}</div></div>
      </div>
    </a>
  );
}

/**
 * The baseball team (Gwinnett Stripers, AAA on FODS; registered Dec 11 2026 for its autopilots). Its desk, plan and
 * moves live on the Baseball page; this card says what waits on Kyle and links there.
 */
function BaseballCard({ l, waiting }: { l: RegisteredLeague; waiting: number }) {
  const sub = [l.sport.toUpperCase(), PLATFORM[l.platform] ?? l.platform, "dynasty · H2H points"].join(" · ");
  return (
    <a className="leaguecard" href="/baseball" style={{ borderTop: `6px solid ${teamColor(l.id)}` }}>
      <Head l={l} waiting={waiting} sub={sub} />
      <div className="section ink2">The morning desk, the offseason plan and the moves waiting on you.</div>
    </a>
  );
}

/** One card per league, the to-do count on each. */
export function LeagueCards({ leagues, waiting }: { leagues: RegisteredLeague[]; waiting: ReadonlyMap<string, number> }) {
  return (
    <div className="cards">
      {leagues.map((l) => (l.sport === "nba" ? <HawksCard key={l.id} l={l} waiting={waiting.get(l.id) ?? 0} /> : l.sport === "mlb" ? <BaseballCard key={l.id} l={l} waiting={waiting.get(l.id) ?? 0} /> : <NflCard key={l.id} l={l} waiting={waiting.get(l.id) ?? 0} />))}
    </div>
  );
}
