import { eq } from "drizzle-orm";
import { knownPlayers, moveShowsOnRoster } from "@fa/connector-manual/roster-check";
import { gradeTrade, type SideWeights, type TradeGrade, type TradeIdea, type TradePlayer } from "@fa/decisions";
import { type LeagueSettings, type RegisteredLeague, leagues } from "@fa/db";
import { requireRuleset } from "@fa/rules";
import { DecisionButtons } from "@/components/DecisionButtons";
import { Flash } from "@/components/Flash";
import { HawksTrades } from "@/components/HawksTrades";
import { latestSnapshot, latestSnapshotFields, leagueOr404, teamName } from "@/lib/data";
import { db } from "@/lib/db";
import { ladderCheck } from "@/lib/decide";
import { signed, statusLabel, when } from "@/lib/format";
import { moveTitle } from "@/lib/todo";
import { IDEA_POSITIONS, IDEA_SHAPES, type IdeaFilters, OPEN_STATUSES, THEY_GAIN_PER_WEEK, type TradeRow, filterIdeas, filterQuery, myRosterImports, parseIdeaFilters, positionsById, sameTrade, tradeNoteFor, tradeOutcome, tradeRows } from "@/lib/trade-center";
import { actUrl } from "@/lib/act";
import { siteDay } from "@/lib/site-time";

export const dynamic = "force-dynamic";
// A Hawks grade plays the season out twice for its lottery effect (about 2-4 s; the Hobby default is 10 s).
export const maxDuration = 30;

type MarketPlayer = { market: number; ownValue: number; prePosRank?: number; curPosRank?: number };
type Valuation = { kind: "expected" | "simulated"; draws: number; seedKey: string; firstWeek: number };
type Snapshot = { leagueId: string; periodKey: string; generatedAt: string; myTeam: number; weeks: number[]; weights?: number[]; weeksEquivalent?: number; ideas: TradeIdea[]; teams: Record<string, TradePlayer[]>; protectedPlayerIds: string[]; ruleset: unknown; market?: { version: string; source: string; fetchedAt: string; week: number; players: Record<string, MarketPlayer> }; valuation?: Valuation; notes: string[]; teamWeights?: Record<string, SideWeights> };
type Incoming = {
  offer: { id: string; otherTeam?: number; otherTeamName?: string; give: string[]; get: string[]; names?: Record<string, string> };
  graded?: { giveNames: string[]; getNames: string[]; grade: TradeGrade };
  decision?: "accept" | "reject";
  hold?: string;
  matched?: { kind: "declined" | "pending"; note: { date?: string; note?: string } };
};
type PlanSnap = { generatedAt: string; tradeOffers?: Incoming[] };
const list = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

export default async function Trades({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  const q = await searchParams;
  if (l.sport === "nba") return <><Flash sp={q as { flash?: string; tone?: string }} /><HawksTrades l={l} q={q} /></>;
  // Read together (audit P-08), and of the plan only the two fields this page shows (audit P-06).
  // A reply row still waiting on Kyle gets Approve only while trade replies are on the ladder (audit BUG-012: the waiver
  // run leaves the plan's replies `proposed`, and an Approve while trades were off the ladder held the league).
  const [ideasSnap, planSnap, rows, canRun, [row]] = await Promise.all([
    latestSnapshot<Snapshot>(l.id, "trade-ideas"),
    latestSnapshotFields<PlanSnap, "generatedAt" | "tradeOffers">(l.id, "plan", ["generatedAt", "tradeOffers"]),
    tradeRows(db(), l.id),
    ladderCheck(db(), [l.id]),
    db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, l.id)),
  ]);
  const snap = ideasSnap?.payload;
  const plan = planSnap?.payload as PlanSnap | undefined;
  const flash = <Flash sp={q as { flash?: string; tone?: string }} />;
  const repliesRun = canRun(l.id, "trade_respond");
  const incoming = <IncomingOffers plan={plan} l={l} rows={rows} repliesRun={repliesRun} />;
  const past = <TradeHistory l={l} rows={rows} />;
  if (!snap) return <>{flash}{incoming}<p className="empty">No trade ideas yet: the Tuesday job stores them once the worker runs.</p>{past}</>;
  const settings = (row?.settings ?? {}) as LeagueSettings;
  const protectedIds = settings.protectedPlayerIds ?? snap.protectedPlayerIds;
  // The trade center (item 7): every idea not liked or declined since the snapshot, then the filters.
  const names = new Map<string, string>();
  for (const ps of Object.values(snap.teams)) for (const p of ps) names.set(p.id, p.name);
  const nameOf = (id: string) => names.get(id);
  const tradeOf = (i: TradeIdea) => ({ team: i.team, give: i.offer.give, get: i.offer.get });
  const queued = (i: TradeIdea) => rows.some((r) => r.type === "trade_propose" && r.periodKey === snap.periodKey && sameTrade(r.payload, tradeOf(i)));
  const openIdeas = snap.ideas.filter((i) => !queued(i) && !tradeNoteFor(tradeOf(i), settings, nameOf));
  const filters = parseIdeaFilters(q);
  const shown = filterIdeas(openIdeas, filters, positionsById(snap.teams));
  const ideaTeams = [...new Set(openIdeas.map((i) => i.team))].sort((a, b) => a - b);
  const mine = snap.teams[String(snap.myTeam)] ?? [];
  const otherTeams = Object.keys(snap.teams).map(Number).filter((t) => t !== snap.myTeam).sort((a, b) => a - b);
  const team = Number(q.team) || otherTeams[0]!;
  const theirs = snap.teams[String(team)] ?? [];
  const give = list(q.give), get = list(q.get);
  let graded: TradeGrade | undefined;
  let gradeError: string | undefined;
  if (give.length || get.length) {
    try {
      // The snapshot's valuation (v1.3/v1.4: the seeded availability simulation) so the page grades exactly as the worker did.
      const v = snap.valuation;
      // The other side by its own playoff weights when the snapshot has them, as the ideas were graded (audit BUG-032).
      const theirWeights = snap.teamWeights?.[String(team)];
      graded = gradeTrade(requireRuleset(snap.ruleset), mine, theirs, { give, get }, { protectedIds, weeksEquivalent: snap.weeksEquivalent, ...(theirWeights ? { theirs: theirWeights } : {}), ...(v ? { valuation: v.kind, draws: v.draws, seedKey: v.seedKey, firstWeek: v.firstWeek, weights: snap.weights } : {}) });
    } catch (e) {
      gradeError = (e as Error).message;
    }
  }
  const weeksLabel = `${snap.weeks[0]}–${snap.weeks[snap.weeks.length - 1]}`;
  const market = snap.market;
  const mv = (id: string) => market?.players[id];
  const mvLabel = (p: TradePlayer) => {
    const m = mv(p.id);
    return m ? ` · mkt ${m.market.toFixed(0)}${m.curPosRank !== undefined ? ` (${p.positions[0]}${m.curPosRank}, pre ${m.prePosRank})` : ""}` : "";
  };
  const marketOf = (ids: string[]) => ids.reduce((a, id) => a + (mv(id)?.market ?? 0), 0);
  const withMarket = snap.ideas.some((i) => i.acceptance);
  const base = `/l/${l.id}/trades`;
  return (
    <>
      {flash}
      <p className="notes">
        Rest-of-season values for weeks {weeksLabel}{snap.weights?.some((w) => w !== 1) ? ` (playoff weeks weighted by the odds of playing them: ${snap.weeks.map((w, i) => (snap.weights![i] !== 1 ? `wk${w} ×${snap.weights![i]!.toFixed(2)}` : "")).filter(Boolean).join(", ")})` : ""}, computed {when(snap.generatedAt)}{snap.valuation?.kind === "simulated" ? `; values are the best lineup over ${snap.valuation.draws} availability draws per week (seeded, so a grade here equals the worker's)` : ""}. Nothing here sends anything: 👍 and Accept / Reject put the move on your to-do, to make on Yahoo yourself while trades are off the ladder (Done / Skip), and once they are on it nothing goes to Yahoo before your Approve.
      </p>
      {incoming}
      <section className="card stack-sm" aria-labelledby="grade">
        <h2 id="grade" className="eyebrow">Grade an offer</h2>
        <form method="get" action={base} className="formgrid">
          <label className="field">Other team
            <select name="team" defaultValue={team}>{otherTeams.map((t) => <option key={t} value={t}>{teamName(l, t)}</option>)}</select>
          </label>
          <div className="row" style={{ alignItems: "flex-end" }}><button className="btn" type="submit" name="pick" value="1">Switch team</button></div>
          <label className="field">I give
            <select name="give" multiple size={10} defaultValue={give}>{[...mine].sort((a, b) => sum(b.weekly) - sum(a.weekly)).map((p) => <option key={p.id} value={p.id} disabled={protectedIds.includes(p.id)}>{p.name} ({p.positions[0]}) {sum(p.weekly).toFixed(0)}{mvLabel(p)}{protectedIds.includes(p.id) ? " · protected" : ""}</option>)}</select>
          </label>
          <label className="field">I get
            <select name="get" multiple size={10} defaultValue={get}>{[...theirs].sort((a, b) => sum(b.weekly) - sum(a.weekly)).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.positions[0]}) {sum(p.weekly).toFixed(0)}{mvLabel(p)}</option>)}</select>
          </label>
          <div className="row" style={{ alignItems: "flex-end" }}><button className="btn go" type="submit">Grade</button></div>
        </form>
        {gradeError ? <p className="flash bad">{gradeError}</p> : null}
        {graded ? (
          <div className="card stack-sm" style={{ borderColor: "var(--ink)" }}>
            <div style={{ fontSize: 18 }}><b className={graded.verdict === "accept" ? "good" : graded.verdict === "reject" ? "bad" : "warn"}>{graded.verdict.toUpperCase()}</b> · {graded.reason}</div>
            <div className="num">Me: {signed(graded.mine.delta)} over {graded.weeks} weeks ({signed(graded.mine.perWeek)}/week), roster {graded.mine.rosterAfter}</div>
            <div className="num">{teamName(l, team)}: {signed(graded.theirs.delta)} ({signed(graded.theirs.perWeek)}/week), roster {graded.theirs.rosterAfter}</div>
            {market ? <div className="muted">Market: I give {marketOf(give).toFixed(1)}, get {marketOf(get).toFixed(1)} (Yahoo&apos;s ranks on the rest-of-season curve, {market.version}, read {siteDay(market.fetchedAt)})</div> : null}
            {graded.issues.map((i, k) => <div key={k} className="warn">{i}</div>)}
            <form action={actUrl("proposeBuiltTrade")} method="post" className="row">
              <input type="hidden" name="league" value={l.id} />
              <input type="hidden" name="team" value={team} />
              <input type="hidden" name="give" value={give.join(",")} />
              <input type="hidden" name="get" value={get.join(",")} />
              <button className="btn go" type="submit">Propose it</button>
              <span className="muted" style={{ fontSize: 14 }}>Your own proposal: on your to-do to make on Yahoo while trades are off the ladder; once they are on it, sent on this tap.</span>
            </form>
          </div>
        ) : null}
      </section>
      <section className="card tight" aria-labelledby="ideas">
        <h2 id="ideas" className="eyebrow" style={{ margin: "0 8px 8px" }}>Ideas · {shown.length}{shown.length !== openIdeas.length ? ` of ${openIdeas.length}` : ""}</h2>
        <form method="get" action={base} className="row" style={{ margin: "0 8px 10px", alignItems: "flex-end" }}>
          <label className="field">Team
            <select name="fteam" defaultValue={filters.team ?? ""}><option value="">All</option>{ideaTeams.map((t) => <option key={t} value={t}>{teamName(l, t)}</option>)}</select>
          </label>
          <label className="field">Position
            <select name="fpos" defaultValue={filters.position ?? ""}><option value="">Any</option>{IDEA_POSITIONS.map((p) => <option key={p} value={p}>{p}</option>)}</select>
          </label>
          <label className="field">Shape
            <select name="fshape" defaultValue={filters.shape ?? ""}><option value="">Any</option>{IDEA_SHAPES.map((x) => <option key={x} value={x}>{x}</option>)}</select>
          </label>
          <label className="row" style={{ gap: 6 }}><input type="checkbox" name="fgain" value="1" defaultChecked={!!filters.theyGain} /> They gain +{THEY_GAIN_PER_WEEK}/week or more</label>
          <button className="btn" type="submit">Filter</button>
          {filterQuery(filters) ? <a className="btn" href={base}>Clear</a> : null}
        </form>
        {snap.ideas.length === 0 ? <p className="empty" style={{ margin: "0 8px" }}>None clear the bar (helps me by 1.5+ points a week without hurting the other side; one-for-one and two-for-one).</p> : shown.length === 0 ? <p className="empty" style={{ margin: "0 8px" }}>No idea matches these filters.</p> : (
          <ul className="prows">
            {shown.map((i, k) => (
              <li key={k} className="idea-card">
                <div className="top"><a href={`${base}?team=${i.team}&give=${i.offer.give.join(",")}&get=${i.offer.get.join(",")}`}>{teamName(l, i.team).toUpperCase()} · {(i.shape ?? "1-for-1").toUpperCase()}</a><span className="good">{signed(i.grade.mine.perWeek)} A WEEK</span></div>
                <div className="cols">
                  <div><div className="side">YOU GIVE</div>{i.giveNames.map((n) => <div key={n} style={{ fontWeight: 600 }}>{n}</div>)}</div>
                  <div><div className="side">YOU GET</div>{i.getNames.map((n) => <div key={n} className="good" style={{ fontWeight: 600 }}>{n}</div>)}</div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <span className="chip">them {signed(i.grade.theirs.perWeek)} a week</span>
                  {withMarket && i.acceptance ? <>
                    <span className="chip">market {i.acceptance.marketGive.toFixed(0)} for {i.acceptance.marketGet.toFixed(0)}</span>
                    <span className="chip good">P(accept) {Math.round(100 * i.acceptance.pAccept)}%</span>
                    <span className="chip">EV {i.acceptance.ev.toFixed(2)}</span>
                  </> : null}
                  {i.tags?.map((t) => <span key={t} className="chip warn">{t}</span>)}
                </div>
                <IdeaButtons idea={i} period={snap.periodKey} league={l.id} filters={filters} />
              </li>
            ))}
          </ul>
        )}
        <ul className="notes" style={{ margin: "8px 8px 0", paddingLeft: 18 }}>
          <li>👍 puts the proposal on your to-do and stops it coming back (a pending trade note); 👎 adds a declined note so it is never suggested again. Both notes are on Settings, where you can remove them.{snap.ideas.length > openIdeas.length ? ` ${snap.ideas.length - openIdeas.length} of this week's ideas are hidden: liked or declined since Tuesday.` : ""}</li>
          {withMarket ? null : <li>P(accept) and the market tags need Yahoo&apos;s market ranks, which come with a roster read from your PC; this week&apos;s list has none.</li>}
          <li>One-for-one and two-for-one ideas (two of my depth players for one of theirs) are ranked in one list. A two-for-one leaves the other side one over the roster limit: they drop someone before it can go through.</li>
          {withMarket ? <li>Ideas are ordered by my gain × P(accept). P(accept) is the pre-registered prior (docs/MODEL.md item B): it orders ideas and removes none until it is refit from logged outcomes. Ideas where the other side would lose over 35% of market value are not listed (league-vote risk); 15-35% is tagged parity-band.</li> : null}
          {snap.notes.map((n, k) => <li key={k}>{n}</li>)}
        </ul>
      </section>
      {past}
    </>
  );
}

/** 👍 / 👎 on one idea: the players come back from the week's snapshot on the server, never from the form alone. */
function IdeaButtons({ idea, period, league, filters }: { idea: TradeIdea; period: string; league: string; filters: IdeaFilters }) {
  const fields = (
    <>
      <input type="hidden" name="league" value={league} />
      <input type="hidden" name="period" value={period} />
      <input type="hidden" name="team" value={idea.team} />
      <input type="hidden" name="give" value={idea.offer.give.join(",")} />
      <input type="hidden" name="get" value={idea.offer.get.join(",")} />
      {filters.team !== undefined ? <input type="hidden" name="fteam" value={filters.team} /> : null}
      {filters.position ? <input type="hidden" name="fpos" value={filters.position} /> : null}
      {filters.shape ? <input type="hidden" name="fshape" value={filters.shape} /> : null}
      {filters.theyGain ? <input type="hidden" name="fgain" value="1" /> : null}
    </>
  );
  return (
    <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
      <form action={actUrl("likeTradeIdea")} method="post">{fields}<button className="btn go" type="submit" title="Propose it (it goes on your to-do)" aria-label={`Like: propose ${idea.giveNames.join(" + ")} for ${idea.getNames.join(" + ")}`}>👍</button></form>
      <form action={actUrl("dislikeTradeIdea")} method="post">{fields}<button className="btn" type="submit" title="Never suggest it again" aria-label={`Decline: ${idea.giveNames.join(" + ")} for ${idea.getNames.join(" + ")}`}>👎</button></form>
    </div>
  );
}

/** Every proposal and reply on the ledger, newest first, with how it ended (a later roster import shows a trade that went through). */
async function TradeHistory({ l, rows }: { l: RegisteredLeague; rows: TradeRow[] }) {
  if (!rows.length) return null;
  const myTeam = l.registry?.myTeam;
  const imports = myTeam ? await myRosterImports(db(), l.id, myTeam, rows.at(-1)!.createdAt) : [];
  const known = knownPlayers(imports.map((i) => i.roster));
  return (
    <section className="card tight" aria-labelledby="history">
      <h2 id="history" className="eyebrow" style={{ margin: "0 8px 8px" }}>Proposals and replies · {rows.length}</h2>
      <div className="scroll">
        <table>
          <thead><tr><th scope="col">When</th><th scope="col">Move</th><th scope="col">Where it stands</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td>{when(r.createdAt)}</td>
              <td className="wrap-text"><a href={`/l/${l.id}/activity/${r.id}`}>{moveTitle(r)}</a></td>
              <td>{tradeOutcome(r, imports, moveShowsOnRoster, known)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}

/** The offers pending on Yahoo at the latest import, as the latest plan graded them. */
function IncomingOffers({ plan, l, rows, repliesRun }: { plan: PlanSnap | undefined; l: RegisteredLeague; rows: TradeRow[]; repliesRun: boolean }) {
  if (!plan) return null;
  const offers = plan.tradeOffers ?? [];
  const tone = (d: Incoming["decision"]) => (d === "accept" ? "good" : d === "reject" ? "bad" : "warn");
  return (
    <section className="card tight" aria-labelledby="offers">
      <h2 id="offers" className="eyebrow" style={{ margin: "0 8px 8px" }}>Offers pending on Yahoo · {offers.length}</h2>
      {offers.length === 0 ? <p className="empty" style={{ margin: "0 8px" }}>None at the latest plan ({when(plan.generatedAt)}).</p> : (
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">From</th><th scope="col">I give</th><th scope="col">I get</th><th scope="col">Verdict</th><th scope="col" className="r">Me /wk</th><th scope="col" className="r">Them /wk</th><th scope="col">My answer</th></tr></thead>
            <tbody>{offers.map((o, k) => {
              const name = (id: string) => o.offer.names?.[id] ?? id;
              const give = o.graded?.giveNames ?? o.offer.give.map(name);
              const get = o.graded?.getNames ?? o.offer.get.map(name);
              const verdict = o.decision ? o.decision.toUpperCase() : o.graded ? "YOUR CALL" : "HOLD";
              return (
                <tr key={k}>
                  <td>{o.offer.otherTeamName ?? teamName(l, o.offer.otherTeam)}</td>
                  <td>{give.join(", ") || "nobody"}</td><td>{get.join(", ") || "nobody"}</td>
                  <td className="wrap-text"><b className={tone(o.decision)}>{verdict}</b>{o.matched ? ` · ${o.matched.kind} before${o.matched.note.date ? ` (${o.matched.note.date})` : ""}` : ""}<div className="muted" style={{ fontSize: 13 }}>{o.graded?.grade.reason ?? o.hold}</div>{o.graded?.grade.issues.map((i, j) => <div key={j} className="warn" style={{ fontSize: 13 }}>{i}</div>)}</td>
                  <td className="r">{o.graded ? signed(o.graded.grade.mine.perWeek) : "–"}</td><td className="r">{o.graded ? signed(o.graded.grade.theirs.perWeek) : "–"}</td>
                  <td><OfferAnswer o={o} l={l} rows={rows} repliesRun={repliesRun} /></td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
      <p className="notes" style={{ margin: "8px 8px 0" }}>REJECT and ACCEPT are what the plan recorded as a trade reply; YOUR CALL is inside the ±2 / +1.5 band; HOLD could not be graded. Accept / Reject records your own answer: on your to-do to make on Yahoo yourself while trades are off the ladder (Done / Skip); an accept is only ever sent after your Approve. To overrule the plan&apos;s answer, Skip it, then answer.</p>
    </section>
  );
}

/** The ledger row answering this offer, with its buttons, or Accept / Reject to record one. */
function OfferAnswer({ o, l, rows, repliesRun }: { o: Incoming; l: RegisteredLeague; rows: TradeRow[]; repliesRun: boolean }) {
  const team = o.offer.otherTeam;
  if (team === undefined) return <span className="muted">answer it on Yahoo (the page did not name the team)</span>;
  const trade = { team, give: o.offer.give, get: o.offer.get };
  const open = rows.find((r) => r.type === "trade_respond" && OPEN_STATUSES.has(r.status) && sameTrade(r.payload, trade));
  if (open) {
    const decision = (open.payload as { decision?: string }).decision;
    return (
      <div className="stack-sm">
        <span className="muted" style={{ fontSize: 13 }}>{decision === "accept" ? "Accept" : "Reject"} · {statusLabel(open.status)}</span>
        <DecisionButtons actionId={open.id} status={open.status} type={open.type} executable={repliesRun} back={`/l/${l.id}/trades`} />
      </div>
    );
  }
  return (
    <form action={actUrl("answerTradeOffer")} method="post" className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
      <input type="hidden" name="league" value={l.id} />
      <input type="hidden" name="offer" value={o.offer.id} />
      <button className="btn go" type="submit" name="decision" value="accept">Accept</button>
      <button className="btn" type="submit" name="decision" value="reject">Reject</button>
    </form>
  );
}
